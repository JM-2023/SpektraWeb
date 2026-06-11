FROM ubuntu:24.04 AS runtime
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        python3 libvulkan1 mesa-vulkan-drivers liblensfun1 liblensfun-data-v1 \
        fonts-urw-base35 fonts-liberation-sans-narrow fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o 10001 -g 10001 /home/spektra /home/spektra/runtime

# Select Mesa's CPU implementation even when the build host has hardware drivers.
# Mesa distributions use both lvp_icd.json and lvp_icd.<arch>.json.
RUN set -eu; set -- /usr/share/vulkan/icd.d/lvp_icd*.json; test "$#" -eq 1; \
    test -f "$1"; ln -s "$1" /etc/spektralab-lavapipe.json
ENV SPEKTRALAB_HOST_DIR=/opt/spektralab \
    VK_DRIVER_FILES=/etc/spektralab-lavapipe.json \
    PYTHONDONTWRITEBYTECODE=1

FROM runtime AS builder
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        build-essential ca-certificates cmake curl git glslang-tools \
        ninja-build pkg-config \
        libglib2.0-dev liblensfun-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY native/spektralab.tar.gz native/source.sha256 ./
RUN sha256sum -c source.sha256 && tar -xzf spektralab.tar.gz && engine/setup-deps.sh
RUN cmake -S . -B compiled -G Ninja -DCMAKE_BUILD_TYPE=Release \
        -DBUILD_TESTING=OFF -DSPEKTRALAB_REQUIRE_VULKAN=ON \
        -DSPEKTRALAB_BUILD_NATIVE_RAW=ON -DSPEKTRALAB_BUILD_HOST=ON \
        -DSPEKTRALAB_LENSFUN=ON -DSPEKTRALAB_STATIC_RUNTIME=ON \
        -DSPEKTRALAB_HOST_VERSION=2.4.3+cb4a6ef8 \
    && cmake --build compiled --target spektralab-host --parallel 4 \
    && engine/stage-host.sh compiled /opt/spektralab spektralab-host
# Exercise the staged host and the same libraries and fonts as the final image.
RUN python3 engine/tests/host_smoke.py --host /opt/spektralab/spektralab-host \
        --resources /opt/spektralab/engine

FROM builder AS exporter
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libheif-dev libpng-dev liblcms2-dev \
    && rm -rf /var/lib/apt/lists/*
# Build the Mac helper's verified snapshot before the app-specific patches so
# display or service changes reuse the compiled decoder.
COPY native/mac-raw.tar.gz native/raw-pin.patch /build/
COPY native/LibRaw-42f89c165763272a5482a254c446337f8048e0df.zip /build/build/deps/
RUN tar xzf mac-raw.tar.gz && engine/raw-helper/setup-libraw.sh /build/build/deps \
    && patch -p1 -i raw-pin.patch \
    && cmake -S . -B compiled -DSPEKTRALAB_LIBRAW_SOURCE=/build/build/deps/LibRaw-42f89c165763272a5482a254c446337f8048e0df \
    && cmake --build compiled --target spk_libraw --parallel 4
# Keep the unmodified build and its matching SPIR-V available for comparison.
COPY native/frame-geometry.hpp native/pair-prints.hpp native/pair-placement.hpp native/repair.hpp native/hdr-gain.hpp native/base-watermarks.hpp native/repair-find.hpp native/lcp.hpp /build/engine/host/
COPY native/write-color-space.patch native/extended-output.patch native/minilab-toe.patch native/frame-cut.patch native/pair-prints.patch native/pair-placement.patch native/edge-raster.patch native/decode-and-composition.patch native/film-bypass.patch native/neutral-pick.patch native/repair.patch native/base-watermarks.patch native/repair-find.patch native/lcp.patch /build/
COPY native/pair-meter.patch native/input-parity.patch /build/
COPY native/input-color.hpp /build/engine/host/
RUN patch -p1 -i write-color-space.patch \
    && patch -p1 -i frame-cut.patch \
    && patch -p1 -i pair-prints.patch \
    && patch -p1 -i pair-placement.patch \
    && patch -p1 -i edge-raster.patch \
    && patch -p1 -i decode-and-composition.patch \
    && patch -p1 -i film-bypass.patch \
    && patch -p1 -i neutral-pick.patch \
    && patch -p1 -i repair.patch \
    && patch -p1 -i base-watermarks.patch \
    && patch -p1 -i repair-find.patch \
    && patch -p1 -i extended-output.patch \
    && patch -p1 -i lcp.patch \
    && patch -p1 -i pair-meter.patch \
    && patch -p1 -i minilab-toe.patch \
    && patch -p1 -i input-parity.patch \
    && cp engine/raw-helper/shared/io/* engine/src/io/ \
    && cp engine/raw-helper/shared/white_balance.* engine/host/ \
    && cmake --build compiled --target spektralab-host --parallel 4 \
    && engine/stage-host.sh compiled /opt/spektralab spektralab-host
COPY server/heif_writer.cpp server/heif_reader.cpp /build/
RUN c++ -std=c++17 -O2 heif_writer.cpp -o /opt/spektralab/spektralab-heif \
        $(pkg-config --cflags --libs libheif libpng) \
    && c++ -std=c++17 -O2 heif_reader.cpp -o /opt/spektralab/spektralab-heif-read \
        $(pkg-config --cflags --libs libheif libpng lcms2)

FROM runtime AS packaged
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        python3-pil libheif-plugin-dav1d libimage-exiftool-perl libheif1 libheif-plugin-x265 libheif-plugin-libde265 liblcms2-2 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=exporter /opt/spektralab /opt/spektralab
COPY native/hdr-input/table-*.gz /opt/spektralab/hdr-input/
COPY server/*.py /app/server/
COPY server/reference/ /app/server/reference/
ENV HOME=/home/spektra XDG_RUNTIME_DIR=/home/spektra/runtime PORT=8080
USER 10001:10001
EXPOSE 8080
CMD ["python3", "/app/server/server.py"]

FROM packaged AS verification
USER root
COPY tests/fixtures/schema-fields.json /app/tests/fixtures/schema-fields.json
COPY --from=builder /opt/spektralab/spektralab-host /opt/desktop/spektralab-host
COPY --from=builder /opt/spektralab/engine /opt/desktop/engine
USER 10001:10001
RUN SPEKTRA_REFERENCE_DIR=/opt/desktop python3 /app/server/verify_native.py > /tmp/render-check.txt \
    && python3 /app/server/verify_pipeline.py >> /tmp/render-check.txt \
    && python3 /app/server/verify_catalog.py >> /tmp/render-check.txt \
    && cat /tmp/render-check.txt

FROM packaged AS application
COPY --from=verification /tmp/render-check.txt /opt/spektralab/render-check.txt

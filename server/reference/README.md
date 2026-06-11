# Apple Metal render reference

`m4-max-portra.rgba16.zlib` contains a 96 × 64 RGBA image, row-major, with four little-endian 16-bit channels per pixel. The uncompressed SHA-256 is `b29710f8bef9dcace9eb1af28011b63d512898747176638d2ecef6745091db2a`.

The reference was rendered from SpektraLab commit `cb4a6ef8c8041dfd54b3993c35f37f46c991ca22` on an Apple M4 Max using the original Metal backend and the resources in the 2.4.3 universal release. The release DMG SHA-256 is `0ee86cb55f952ee27ac3f1173c4193cfdcf540b6b76750181b0045b5857a8447`. The Metal library SHA-256 is `1fc6168fdad2e810dcce5353fb0d741b7891f351128df3392d9c4239aeaf1699`. The generated target uses linear ProPhoto RGB. Film and paper are Kodak Portra 400 and Kodak Portra Endura, with grain and glare off. The rest of the settings use the original engine defaults.

Using the original `engine/tests/render_fixture.cpp` compiled with its Metal engine, reproduce the measurement from the SpektraWeb folder. Set `FIXTURE_RUNNER` to that program and `METAL_RESOURCES` to the staged engine resources containing `spektralab.metallib`, profiles and print LUTs.

```sh
fixture_dir="$(mktemp -d)"
python3 server/verify_native.py --fixture "$fixture_dir"
"$FIXTURE_RUNNER" "$METAL_RESOURCES" "$fixture_dir/target.f32" 96 64 \
  "$fixture_dir/params.json" "$fixture_dir/metal.rgba16" "$fixture_dir/report.json"
shasum -a 256 "$fixture_dir/metal.rgba16"
```

The container build separately compares full RGBA16 against this reference and checks exact bytes for the HTTP and native host paths. The fixed reference has an acceptance limit of two RGB codes (out of 65,535), with exact alpha. The tested Apple M4 Max and ARM64 Linux llvmpipe differed by at most one RGB code on this target after porting the original Metal optical toe guard.


`iso-gain-map.heic` is a synthetic 64 × 64 grey square with a constant 8-bit gain plane and 4× alternate headroom. Apple ImageIO encoded it using the original app's ISO 21496-1 metadata and returned the gain map on a fresh read with `kCGImageAuxiliaryDataTypeISOGainMap`. Both the `tmap` file brand and the derived image item identify this file's HDR content.

`input-grey.avif` and `input-grey.webp` encode a uniform 32 × 24 sRGB image at code 128. The two 80 × 16 Rec.2020 AVIFs contain ten neutral strips at full-range 10-bit codes 0, 64, 128, 256, 384, 512, 640, 768, 896 and 1023. Their H.273 transfer characteristics are 16 (PQ) and 18 (HLG). The comparison levels in `verify_input.py` are linear ProPhoto samples measured from the compressed files through Core Image with the original Mac decoder's working format and output colour space.

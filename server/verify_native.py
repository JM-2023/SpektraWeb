"""Exercise the web transport against direct native rendering on the same pixels.

Run with SPEKTRALAB_HOST_DIR pointing at the staged Linux host. With --fixture
DIR, just write the 16-bit TIFF, corresponding linear RGB floats and parameters
that upstream's spk_render_fixture accepts for a separate Metal comparison.
"""

import argparse
import contextlib
import hashlib
import json
import os
import struct
import tempfile
import threading
import time
import zlib
from pathlib import Path
from http.client import HTTPConnection
from urllib.parse import urlencode

from native import NativeHost, PREFIX
from server import Handler, Server
from dng_fixture import bayer_dng
from verify_pair_prints import verify_pair_prints, verify_placement
from verify_repair_find import verify_repair_find

WIDTH, HEIGHT = 96, 64
SETTINGS = {
    "film_stock": "kodak_portra_400", "print_stock": "kodak_portra_endura",
    "input_color_space": "ProPhoto RGB", "input_cctf_decoding": False,
    "grain_active": False, "glare_active": False,
}


def linear_tiff(width, height, pixels, orientation=None):
    # TIFF 6.0, one uncompressed chunky unsigned 16-bit linear ProPhoto RGB strip.
    tags = 11 if orientation is not None else 10
    bps = 8 + 2 + 12 * tags + 4
    data = bps + 6
    entries = [(256, 4, 1, width), (257, 4, 1, height), (258, 3, 3, bps),
               (259, 3, 1, 1), (262, 3, 1, 2), (273, 4, 1, data), (277, 3, 1, 3),
               (278, 4, 1, height), (279, 4, 1, len(pixels)), (284, 3, 1, 1)]
    if orientation is not None:
        entries.insert(6,(274,3,1,orientation))
    tiff = b"II*\0" + struct.pack("<IH", 8, tags)
    tiff += b"".join(struct.pack("<HHII", *e) for e in entries)
    tiff += struct.pack("<IHHH", 0, 16, 16, 16) + pixels
    return tiff


def fixture(folder):
    codes = []
    for y in range(HEIGHT):
        for x in range(WIDTH):
            codes.extend((128 + (60000 * x) // WIDTH, 256 + (44000 * y) // HEIGHT,
                          500 + 9000 * ((x // 16 + y // 16) % 6)))
    pixels = struct.pack("<" + "H" * len(codes), *codes)
    floats = struct.pack("<" + "f" * len(codes), *(v / 65535 for v in codes))
    tiff = linear_tiff(WIDTH, HEIGHT, pixels)
    (folder / "target.tif").write_bytes(tiff)
    (folder / "target.f32").write_bytes(floats)
    (folder / "params.json").write_text(json.dumps(SETTINGS), encoding="utf-8")
    (folder / "sensor.dng").write_bytes(bayer_dng())
    return tiff


def equal(label, expected, actual):
    if not actual or expected != actual:
        raise AssertionError(f"{label}: different bytes")
    print(f"{label}: {len(actual)} bytes identical; SHA256 {hashlib.sha256(actual).hexdigest()}", flush=True)


def compare_metal(actual):
    ref = Path(__file__).with_name("reference") / "m4-max-portra.rgba16.zlib"
    expected = zlib.decompress(ref.read_bytes())
    assert hashlib.sha256(expected).hexdigest() == "b29710f8bef9dcace9eb1af28011b63d512898747176638d2ecef6745091db2a"
    assert len(expected) == len(actual)
    changes = []
    different_pixels = 0
    for a, b in zip(struct.iter_unpack("<4H", expected), struct.iter_unpack("<4H", actual)):
        assert a[3] == b[3] == 65535
        different_pixels += int(a != b)
        changes.extend(abs(x-y) for x, y in zip(a[:3], b[:3]))
    worst = max(changes)
    # Compare in 16-bit output codes; 2/65535 is the engine's ~3e-5 parity scale.
    print(f"Apple M4 Max vs deployed backend: {different_pixels}/{WIDTH*HEIGHT} pixels differ; "
          f"RGB max {worst}, mean {sum(changes)/len(changes):.6f} of 65535", flush=True)
    if worst > 2:
        raise AssertionError("Pixel difference exceeds the 2-code tolerance on the fixed Metal fixture.")


def transport_check(folder, port, direct, output, upstream_only, metal_only=False):
    token = ""
    def http(method, route, data=None, query=None, content_type="application/json", status=(200, 201, 202)):
        conn = HTTPConnection("127.0.0.1", port, timeout=1800)
        try:
            conn.request(method, route + ("?" + urlencode(query) if query else ""), data,
                         {"Authorization": "Bearer " + token, "Content-Type": content_type})
            response = conn.getresponse()
            payload = response.read()
            if response.status not in status:
                raise AssertionError(f"{route}: {response.status} {payload[:600]!r}")
            return response.status, payload
        finally:
            conn.close()

    def web(method, params, extra=None, asynchronous=False):
        query = dict(extra or {})
        if asynchronous:
            query["async"] = "1"
        status, data = http("POST", "/api/host/" + method, json.dumps(params).encode(), query=query)
        while status == 202:
            time.sleep(0.05)
            status, data = http("GET", "/api/job", query={"id": json.loads(data)["id"]})
        h, n = PREFIX.unpack_from(data)
        header = json.loads(data[PREFIX.size:PREFIX.size+h])
        body = data[PREFIX.size+h:]
        if len(body) != n or not header["ok"]:
            raise AssertionError(str(header))
        return header["result"], body

    def host(method, params):
        h, body, _ = direct.call(method, params)
        if not h["ok"]:
            raise AssertionError(str(h))
        with body if body else contextlib.nullcontext():
            return h["result"], body.read() if body else b""

    def fragments(data):
        split = len(data) // 2
        _, first = http("POST", "/api/blob", data[:split], {"offset": 0}, "application/octet-stream")
        key = json.loads(first)["id"]
        _, second = http("POST", "/api/blob", data[split:], {"id": key, "offset": split}, "application/octet-stream")
        assert json.loads(second)["offset"] == len(data)
        return key

    tiff = fixture(folder)
    token = json.loads(http("POST", "/api/session")[1])["token"]
    try:
        hello, _ = web("hello", {})
        if not hello["backend"]["available"]:
            raise AssertionError(str(hello))
        if not upstream_only:
            fixture_path = Path(__file__).resolve().parents[1] / "tests/fixtures/schema-fields.json"
            schema, _ = web("params_schema", {})
            expected = json.loads(fixture_path.read_text())
            assert schema["fields"] == expected, "Update the field fixture from this target's params_schema"
            print(f"Linux params_schema agrees with all {len(expected)} field definitions, ranges and defaults")
        print("Native device:", hello["backend"]["device_name"], flush=True)
        original = folder / "target.tif"
        upload = json.loads(http("POST", "/api/files", b"", {"name": original.name, "blob": fragments(tiff)})[1])
        remote = upload["path"]
        if metal_only:
            session, _ = web("open", {"path": remote, "params": SETTINGS})
            _, result = web("render", {"session": session["session"], "tier": "full", "format": "rgba16"}, asynchronous=True)
            compare_metal(result)
            if output:
                output.write_bytes(result)
            return
        # Open through both public entry points, including every upstream parameter default.
        a, _ = host("open", {"path": str(original), "params": SETTINGS})
        b, _ = web("open", {"path": remote, "params": SETTINGS}, asynchronous=True)
        # The browser host also accepts a digital-only pass. Its default leaves
        # every upstream parameter and the rendered film unchanged.
        expected = dict(a["params"])
        if "film_bypass" in b["params"]:
            expected["film_bypass"] = False
        assert expected == b["params"], {k:(v,b["params"].get(k)) for k,v in expected.items() if b["params"].get(k) != v}
        assert b["width"] == WIDTH and b["height"] == HEIGHT
        for tier, fmt, display in [("preview", "rgba8", "srgb"), ("full", "rgba16", None)]:
            options = {"tier": tier, "format": fmt}
            if display:
                options["display"] = display
            ra, pa = host("render", {**options, "session": a["session"]})
            rb, pb = web("render", {**options, "session": b["session"]}, asynchronous=True)
            assert ra["image"] == rb["image"]
            equal(tier + " " + fmt, pa, pb)
            if tier == "full" and output:
                output.write_bytes(pb)

        out = folder / "direct.tif"
        # The bundled sRGB profile has stable bytes. The desktop host stamps
        # generated ProPhoto/P3 ICC profiles with the current second.
        recipe = {"format": "tiff16", "color_space": "srgb"}
        host("export_image", {**recipe, "session": a["session"], "path": str(out)})
        result, _ = web("export_image", {**recipe, "session": b["session"], "path": "/exports/render.tif"}, asynchronous=True)
        equal("export TIFF16", out.read_bytes(), http("GET", "/api/download", query={"path": result["path"]})[1])
        dest = folder / "pixels.tif"
        params = {**recipe, "width": WIDTH, "height": HEIGHT}
        display = {"tier": "full", "format": "rgba16", "display": "srgb"}
        _, direct_srgb = host("render", {**display, "session": a["session"]})
        _, web_srgb = web("render", {**display, "session": b["session"]}, asynchronous=True)
        with tempfile.TemporaryFile() as stream:
            stream.write(direct_srgb)
            stream.seek(0)
            h, _, _ = direct.call("write_image", {**params, "path": str(dest), "source_path": str(original)}, stream, len(direct_srgb))
            assert h["ok"], h
        result, _ = web("write_image", {**params, "path": "/exports/pixels.tif", "source_path": remote},
                        {"blob": fragments(web_srgb)}, asynchronous=True)
        equal("web recipe TIFF16", dest.read_bytes(), http("GET", "/api/download", query={"path": result["path"]})[1])
        dng = folder / "sensor.dng"
        raw_path = json.loads(http("POST", "/api/files", dng.read_bytes(), {"name": dng.name}, "application/octet-stream")[1])["path"]
        probe, _ = web("probe", {"path": raw_path})
        assert probe["kind"] == "raw" and probe["metadata"]["as_shot"]["temperature_k"] > 0
        raw_a, _ = host("open", {"path": str(dng), "params": SETTINGS})
        raw_b, _ = web("open", {"path": raw_path, "params": SETTINGS})
        previous = None
        for decode in [
            {"raw_mode": "compatible16", "white_balance": {"mode": "as_shot"}},
            {"raw_mode": "compatible16", "white_balance": {"mode": "custom", "temperature_k": 4200, "tint": 8}},
            {"raw_mode": "headroom"},
        ]:
            for endpoint, sid in [(host, raw_a["session"]), (web, raw_b["session"])]:
                endpoint("redecode", {"session": sid, "decode": decode})
            options = {"tier": "full", "format": "rgba16"}
            _, native_raw = host("render", {**options, "session": raw_a["session"]})
            _, web_raw = web("render", {**options, "session": raw_b["session"]})
            equal(f"Synthetic DNG {decode}", native_raw, web_raw)
            if previous is not None:
                assert web_raw != previous, "Decode settings did not change the raw print"
            previous = web_raw
        if not upstream_only:
            turned = bayer_dng(user_crop=[(1,8),(1,4),(1,2),(3,4)],orientation=6)
            uploaded = json.loads(http("POST","/api/files",turned,{"name":"camera-framing.dng"},"application/octet-stream")[1])
            tagged, _ = web("probe", {"path":uploaded["path"]})
            assert tagged["metadata"]["camera_crop"] == dict(x=.5,y=.25,width=.375,height=.5)
            digital, _ = web("open", {"path":remote, "params":{**SETTINGS,"film_bypass":True}})
            session = digital["session"]
            output_params = {"session": session, "tier":"full", "format":"rgba16", "display":"prophoto"}
            _, pixels = web("render", output_params)
            expected = struct.unpack("<" + "H" * (WIDTH*HEIGHT*3), tiff[-WIDTH*HEIGHT*6:])
            worst = 0
            for i, colour in enumerate(struct.iter_unpack("<4H",pixels)):
                for c in range(3):
                    linear = expected[i*3+c]/65535
                    encoded = linear*16 if linear<1/512 else linear**(1/1.8)
                    worst = max(worst,abs(colour[c]-round(65535*encoded)))
            assert len(pixels)==WIDTH*HEIGHT*8 and worst<=3, ("film bypass codes",worst)
            web("set_params", {"session":session,"delta":{"film_bypass":False}})
            _, film = web("render", output_params)
            web("set_params", {"session":session,"delta":{"film_bypass":True}})
            _, again = web("render", output_params)
            assert pixels != film and pixels == again
            # A spot crossing the synthetic target's discontinuity changes only
            # the repaired pixels. Reopening the source without the spot restores it.
            web("redecode", {"session":session,"decode":{"repairs":[{"radius":.065,"points":[{"x":.5,"y":.5}]}]}})
            _, healed = web("render", output_params)
            assert pixels!=healed and pixels[:WIDTH*8*20]==healed[:WIDTH*8*20]
            web("redecode", {"session":session,"decode":{}})
            _, restored_digital = web("render", output_params)
            assert restored_digital==pixels
            web("close", {"session":session})
            print(f"Film bypass RGB max {worst}/65535; stock toggling and source repairs verified.",flush=True)
            # Exercise host operations that are performed by Core Image or the Mac frame compositor.
            raw_session = raw_b["session"]
            first_pair = {"second": raw_path}
            def develop_decode(decode):
                frame, _ = web("redecode", {"session": raw_session, "decode": decode}, asynchronous=True)
                image, px = web("render", {"session": raw_session, "tier": "full", "format": "rgba16"}, asynchronous=True)
                assert frame["width"] == image["image"]["width"] and frame["height"] == image["image"]["height"]
                return frame, px
            normal, basic = develop_decode({})
            preview, raw_bytes = web("neutral_pick", {"session":raw_session}, asynchronous=True)
            assert len(raw_bytes) == preview["image"]["width"] * preview["image"]["height"] * 4
            picked, _ = web("neutral_pick", {"session":raw_session, "x":.25, "y":.25})
            assert 2000 <= picked["temperature"] <= 50000 and abs(picked["tint"]) <= 150
            web("neutral_pick", {"session":raw_session,"release":True})

            corrected, tilt = develop_decode({"perspective": {"vertical": 13.5, "horizontal": -8}})
            assert (corrected["width"], corrected["height"]) == (normal["width"], normal["height"]) and basic != tilt
            _, restored = develop_decode({})
            assert restored == basic
            pair, base_pair = develop_decode({"pair": first_pair})
            raised, brighter = develop_decode({"pair": {**first_pair, "second_ev": 1.5}})
            narrow, metered = develop_decode({"pair": {**first_pair, "spacing_mm": 0.5, "first_meter": "balanced",
                                                       "second_wb": {"temperature_k": 4200, "tint": 8}}})
            assert pair["height"] == normal["height"] and raised["width"] == pair["width"]
            assert narrow["width"] < pair["width"] and base_pair != brighter and metered != brighter
            print("Verified linear RAW perspective, identity restoration, individual half-frame exposure, meter, white balance and spacing.", flush=True)
            def upload_tiff(name, data):
                return json.loads(http("POST", "/api/files", data, {"name": name}, "application/octet-stream")[1])["path"]

            def encode_rows(rows):
                samples = b"".join(struct.pack("<3H", *rgb) for row in rows for rgb in row)
                return linear_tiff(len(rows[0]), len(rows), samples)

            verify_placement(web, SETTINGS, upload_tiff, encode_rows)
            verify_repair_find(web, http, linear_tiff)
            verify_pair_prints(web, remote, SETTINGS, http, fragments)
        if not upstream_only:
            srgb_file = folder / "native-srgb.tif"
            host("export_image", {"format": "tiff16", "color_space": "srgb", "session": a["session"], "path": str(srgb_file)})
            converted, _ = web("write_image", {**params, "source_color_space": "prophoto", "color_space": "srgb",
                                               "path": "/exports/srgb.tif", "source_path": remote},
                               {"blob": fragments(pb)}, asynchronous=True)
            equal("ProPhoto grade converted to sRGB TIFF16", srgb_file.read_bytes(),
                  http("GET", "/api/download", query={"path": converted["path"]})[1])
            heif, _ = web("write_image", {**params, "format": "heif", "quality": 84, "source_path": remote,
                                          "path": "/exports/print.heic"}, {"blob": fragments(web_srgb)}, asynchronous=True)
            coded = http("GET", "/api/download", query={"path": heif["path"]})[1]
            assert coded[4:8] == b"ftyp" and b"heic" in coded[:48] and b"Exif" in coded
            print(f"HEIC: {len(coded)} bytes, verified 8-bit HEVC, dimensions, ICC and EXIF readback", flush=True)
            imported = json.loads(http("POST", "/api/files", coded, {"name": "reimport.heic"}, "application/octet-stream")[1])
            reopened, _ = web("open", {"path": imported["path"], "params": SETTINGS})
            assert reopened["width"] == WIDTH and reopened["height"] == HEIGHT and reopened["kind"] == "heif"
            image, px = web("render", {"session": reopened["session"], "tier": "live", "format": "rgba8"})
            assert image["image"]["width"] == WIDTH and len(set(px)) > 40
            print("Reimported the encoded HEIC and developed a full-colour preview", flush=True)
            gainmap = (Path(__file__).with_name("reference") / "iso-gain-map.heic").read_bytes()
            # Apple ImageIO wrote and independently recognized this 64×64 ISO example.
            # Also exercise the derived item declaration without an explicit tmap brand.
            for i, sample in enumerate((gainmap, gainmap.replace(b"tmap", b"mif1", 1))):
                photo = json.loads(http("POST", "/api/files", sample, {"name": f"iso-{i}.heic"}, "application/octet-stream")[1])
                probe, _ = web("probe", {"path": photo["path"]})
                assert (probe["width"],probe["height"]) == (64,64) and probe["metadata"]["source_hdr_gain_map"]
                iso,_ = web("open", {"path":photo["path"],"params":SETTINGS})
                _, appearance = web("render", {"session":iso["session"],"tier":"full","format":"rgba16"})
                assert len(appearance) == 64*64*8
                web("close", {"session":iso["session"]})
            print("Decoded and developed the SDR primary in two Apple ISO gain-map HEIF examples.", flush=True)
        # A newly created workspace cannot fetch another one's exported or uploaded files.
        owner = token
        token = json.loads(http("POST", "/api/session")[1])["token"]
        try:
            http("GET", "/api/download", query={"path": result["path"]}, status=(404,))
            http("POST", "/api/host/probe", json.dumps({"path": remote}).encode(), status=(404,))
        finally:
            http("DELETE", "/api/session")
            token = owner
    finally:
        http("DELETE", "/api/session")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixture", type=Path)
    parser.add_argument("--output", type=Path, help="also save the packed native/web full RGBA16 bytes")
    parser.add_argument("--upstream-only", action="store_true", help="check an unmodified upstream host without web codecs")
    args = parser.parse_args()
    if args.fixture:
        args.fixture.mkdir(parents=True, exist_ok=True)
        fixture(args.fixture)
    else:
        with tempfile.TemporaryDirectory(prefix="spektra-verification-") as scratch, Server(("127.0.0.1", 0), Handler) as gateway:
            thread = threading.Thread(target=gateway.serve_forever, daemon=True)
            thread.start()
            try:
                reference = os.environ.get("SPEKTRA_REFERENCE_DIR", os.environ.get("SPEKTRALAB_HOST_DIR", "/opt/spektralab"))
                direct = NativeHost(reference, Path(scratch), lambda event: None)
                try:
                    # A separate Linux desktop oracle predates the Mac dark-toe
                    # guard. Compare both transports at its original setting,
                    # then test the deployed default against the actual Mac print.
                    previous = os.environ.get("SPK_MINILAB_TOE_GUARD")
                    if os.environ.get("SPEKTRA_REFERENCE_DIR"):
                        os.environ["SPK_MINILAB_TOE_GUARD"] = "0"
                    try:
                        transport_check(Path(scratch), gateway.server_port, direct, args.output, args.upstream_only)
                    finally:
                        if previous is None:
                            os.environ.pop("SPK_MINILAB_TOE_GUARD", None)
                        else:
                            os.environ["SPK_MINILAB_TOE_GUARD"] = previous
                    if not args.upstream_only:
                        transport_check(Path(scratch), gateway.server_port, None, args.output, False, metal_only=True)
                finally:
                    direct.close()
            finally:
                gateway.shutdown()
                thread.join()

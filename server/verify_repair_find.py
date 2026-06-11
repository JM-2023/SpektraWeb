"""Regression for the automatic repair finder on known spots, scratches and clean texture."""
import array
import json
import math


def verify_repair_find(web, http, linear_tiff):
    width, height = 512, 384
    clean = array.array("H")
    damaged = array.array("H")
    for y in range(height):
        for x in range(width):
            base = 0.38 + x * 0.0002 + y * 0.0001
            value = base
            for cx, cy, gain in [(60, 50, 0.38), (324, 284, 2.0), (321, 73, 0.2)]:
                value *= 1 + (gain - 1) * max(0, min(1, 3 - math.hypot(x - cx, y - cy)))
            if 72 <= x <= 210 and abs(y - (161 + (x - 72) // 20)) <= 1:
                value *= 0.27
            if 238 <= y <= 331 and abs(x - (160 + (y - 238) // 20)) <= 1:
                value *= 1.8
            clean.extend([round(base * 65535)] * 3)
            damaged.extend([round(value * 65535)] * 3)

    def open_frame(name, raster):
        tiff = linear_tiff(width, height, raster.tobytes())
        upload = http("POST", "/api/files", tiff, {"name": name}, "application/octet-stream")
        path = json.loads(upload[1])["path"]
        return web("open", {"path": path, "params": {"film_stock":"kodak_portra_400", "print_stock":"kodak_portra_endura",
                                          "grain_active": False, "glare_active": False, "auto_exposure": False}})[0]["session"]

    def read_pixels(session):
        _, data = web("render", {"session": session, "tier": "full", "format": "rgba16", "display": "srgb"})
        return memoryview(data).cast("H")

    session = open_frame("repair-damaged.tif", damaged)
    try:
        before = read_pixels(session)
        stroke = {"points": [{"x": 60.5 / width, "y": 50.5 / height}], "radius": 0.004}
        retained = {"points": [{"x": 321.5 / width, "y": 73.5 / height}], "radius": 0.004}
        manual, _ = web("find_repairs", {"session": session, "kind": "dust", "stroke": stroke, "occupied": [retained]})
        assert manual["placed"] and len(manual["items"]) == 1 and manual["items"][0]["points"] == stroke["points"]
        assert "shift" in manual["items"][0] and manual["patches"][0]["index"] == 0, manual
        web("redecode", {"session": session, "decode": {"repairs": manual["items"]}})
        manual_pixels = read_pixels(session)
        web("redecode", {"session": session, "decode": {"repairs": []}})
        repairs = []
        for kind, count in (("dust", 3), ("scratches", 2)):
            found, _ = web("find_repairs", {"session": session, "kind": kind, "sensitivity": 50, "occupied": repairs})
            assert found["capped"] == 0 and len(found["items"]) == count
            assert all("shift" in fix for fix in found["items"])
            if kind == "dust":
                centres = [(round(r["points"][0]["x"]*width-0.5), round(r["points"][0]["y"]*height-0.5)) for r in found["items"]]
                assert set(centres) == {(60, 50), (324, 284), (321, 73)}
            repairs.extend(found["items"])
        web("redecode", {"session": session, "decode": {"repairs": repairs}})
        after = read_pixels(session)
    finally:
        web("close", {"session": session})
    reference = open_frame("repair-clean.tif", clean)
    try:
        target = read_pixels(reference)
        locations = [(60, 50), (324, 284), (321, 73), (120, 163), (162, 285)]
        indices = [(y*width+x)*4 for x, y in locations]
        i = indices[0]
        assert abs(manual_pixels[i]-target[i]) < 0.1 * abs(before[i]-target[i]), "Hand-placed dust repair"
        initial = sum(abs(before[i]-target[i]) for i in indices)
        final = sum(abs(after[i]-target[i]) for i in indices)
        assert initial > 1000 and final < 0.1 * initial, (initial, final)
        print(f"Found 3 dust spots and 2 scratches; total centre error against the clean image {initial} -> {final}.", flush=True)
    finally:
        web("close", {"session": reference})

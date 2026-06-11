"""Verify colour declarations, still codecs, and the planned input size through a workspace."""
import io
import struct
import zlib
from pathlib import Path
from verify_native import linear_tiff


def chunk(tag, body):
    return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))


def grey_png(tag, body):
    header = struct.pack(">IIBBBBB", 32, 24, 16, 2, 0, 0, 0)
    pixels = (b"\x00" + struct.pack(">H", 32768) * (32 * 3)) * 24
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(tag, body)
            + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


def verify_inputs(ws, send, bypass):
    def put(name, data):
        return ws.upload(name, None, None, io.BytesIO(data), len(data))["path"]

    def render(name, data, kind, decode=None, dimensions=(32, 24)):
        path = put(name, data)
        probe, _ = send("probe", {"path": path})
        assert (probe["kind"], probe["width"], probe["height"]) == (kind, *dimensions), probe
        opened, _ = send("open", {"path": path, "params": bypass, "decode": decode or {}})
        try:
            assert opened["kind"] == kind
            image, pixels = send("render", {"session": opened["session"], "tier": "full", "format": "rgba16", "display": "srgb"})
            return (image["image"]["width"], image["image"]["height"]), pixels
        finally:
            send("close", {"session": opened["session"]})

    def first_pixel(data):
        return struct.unpack_from("<4H", data)

    # The host returns the 16-bit encoded sRGB display value after its input was
    # linearized. Compare with equally bright, explicitly scene-linear TIFFs.
    for tag, word, level in [(b"sRGB", b"\x00", ((32768/65535 + .055)/1.055)**2.4),
                             (b"gAMA", struct.pack(">I", 100000), 32768/65535)]:
        expected = linear_tiff(32, 24, struct.pack("<H", round(level*65535))*(32*24*3))
        size, linear_sample = render(tag.decode()+".tif", expected, "tiff")
        png_size, sample = render(tag.decode()+".png", grey_png(tag, word), "png")
        assert size == png_size == (32, 24) and max(abs(x-y) for x,y in zip(first_pixel(sample),first_pixel(linear_sample))) <= 16, (tag,first_pixel(sample),first_pixel(linear_sample))
    reference = Path(__file__).with_name("reference")
    for extension in ("webp", "avif"):
        size, sample = render("input-grey."+extension, (reference/("input-grey."+extension)).read_bytes(), extension)
        assert size == (32,24) and all(abs(ch - 128*257) <= 257 for ch in first_pixel(sample)[:3]), (extension,size,first_pixel(sample))

    # Ten neutral strips encoded at full range in 10-bit Rec.2020 AVIF.
    # Linear light at each strip centre was measured with FrameDecoder's
    # Core Image context and its calibrated ProPhoto output space on the Mac.
    curves = {
        "pq": (0, .000497, .002934, .025480, .121530, .456140, .907137, 1, 1, 1),
        "hlg": (0, .001919, .007082, .026135, .056100, .096456, .161222, .287242, .531709, 1)
    }
    for transfer, levels in curves.items():
        name = "rec2020-" + transfer
        avif = (reference / (name + ".avif")).read_bytes()
        row = b"".join(struct.pack("<3H", *(3 * [round(level * 65535)])) * 8 for level in levels)
        _, actual = render(name + ".avif", avif, "avif", dimensions=(80, 16))
        _, expected = render(name + ".tif", linear_tiff(80, 16, row * 16), "tiff", dimensions=(80, 16))
        for x in range(4, 80, 8):
            offset = 8 * (8 * 80 + x)
            rgb = struct.unpack_from("<3H", actual, offset)
            match = struct.unpack_from("<3H", expected, offset)
            assert max(abs(a-b) for a,b in zip(rgb, match)) < 400, (name, x, rgb, match)

    # Decode 2x2 cells before the film. For a checkerboard, area resampling
    # leaves a uniform 0.5 scene-linear image.
    checker = b"".join(struct.pack("<3H", *((65535*((x+y)%2),)*3)) for y in range(24) for x in range(32))
    size, sample = render("cells.tif", linear_tiff(32,24,checker), "tiff", {"export_long_edge":16})
    assert size == (16,12) and max(abs(x-y) for x,y in zip(first_pixel(sample),first_pixel(linear_sample))) <= 4, (size,first_pixel(sample))
    # With a 2x output reduction each exposure still receives the pixels its
    # own placement needs. The zoomed checker must retain texture, while the
    # unzoomed one is averaged to grey. Exercise redecode on the same session.
    black = put("black.tif", linear_tiff(64, 64, bytes(64 * 64 * 6)))
    stripe = b"".join(struct.pack("<3H", *([65535 * (x % 2)] * 3)) for x in range(64))
    stripes = put("stripes.tif", linear_tiff(64, 64, stripe * 64))
    # The top's smaller crop limits the shared frame even when zoomed. Fit the
    # gate to that frame after sizing, retaining the physical film direction.
    top = put("top.tif", linear_tiff(48, 32, bytes(48 * 32 * 6)))
    for edge, ratio, expected in [(0, 0, (32, 32)), (24, 1.5, (24, 16)), (24, 2/3, (16, 24))]:
        setup = {"double":{"second": top, "second_placement":{"scale":2}}}
        if edge:
            setup.update(export_long_edge=edge, cut={"gate_ratio":ratio})
        opened, _ = send("open", {"path": black, "params": bypass, "decode": setup})
        try:
            frame, _ = send("render", {"session":opened["session"], "tier":"full", "format":"rgba16", "display":"srgb"})
            assert (frame["image"]["width"], frame["image"]["height"]) == expected, frame["image"]
        finally:
            send("close", {"session":opened["session"]})
    for kind in ("double", "pair"):
        layers = {"second": stripes, "first_placement": {"scale": 1}, "second_placement": {"scale": 4}}
        setup = {"export_long_edge": 32, kind: layers}
        opened, _ = send("open", {"path": black, "params": bypass, "decode": setup})
        session = opened["session"]
        try:
            def variation():
                frame, image = send("render", {"session":session, "tier":"full", "format":"rgba16", "display":"srgb"})
                width, height = frame["image"]["width"], frame["image"]["height"]
                row = (struct.unpack_from("<H", image, 8 * (height // 2 * width + x))[0]
                       for x in range(3 * width // 4 - 3, 3 * width // 4 + 3))
                values = list(row)
                return (width, height), max(values) - min(values)
            size, zoom = variation()
            layers["second_placement"] = {"scale":1}
            send("redecode", {"session":session, "decode":setup})
            plain_size, fit = variation()
            assert size == plain_size and zoom > 3000 and zoom > fit + 1000, (kind, size, zoom, fit)
        finally:
            send("close", {"session":session})
    print("Input: sRGB and gamma-tagged 16-bit PNG matched linear TIFF, WebP/AVIF opened, Rec.2020 PQ/HLG AVIF matched Mac reference, planned 2x2 area decode verified", flush=True)

"""Compare native pair prints with four-channel cuts of separately printed whole negatives."""

import json
import math
import struct


def reference_cut(base, layers, rects, width, height):
    samples = list(struct.unpack("<" + "H" * (len(base) // 2), base))
    for pixels, (x0, y0, x1, y1) in zip(layers, rects):
        print_codes = tuple(struct.iter_unpack("<4H", pixels))
        for y in range(height):
            for x in range(width):
                d = min(x + .5 - x0 * width, x1 * width - x - .5,
                        y + .5 - y0 * height, y1 * height - y - .5)
                part = min(1, max(0, d / 1.5 + .5))
                pixel = y * width + x
                if part:
                    for channel, value in enumerate(print_codes[pixel]):
                        i = pixel * 4 + channel
                        samples[i] = math.floor(samples[i] + (value - samples[i]) * part + .5)
    return struct.pack("<" + "H" * len(samples), *samples)


def verify_pair_prints(web, path, settings, http, fragments):
    first = {"print_exposure": 1.65, "y_filter_shift": .1, "m_filter_shift": -.06, "preflash_exposure": .17}
    second = {"print_exposure": .70, "y_filter_shift": -.15, "m_filter_shift": .05, "preflash_exposure": .02}
    word = json.dumps({"first": first, "second": second})
    ways = (("preview", False, False, False), ("full", True, True, False),
            ("preview", False, False, True), ("full", True, True, True))
    for tier, swap, strip, vertical in ways:
        spacing = 1 if strip else 1.5
        params = {**settings, "pair_print_layers": word, "overscan_pair": strip,
                  "overscan_active": strip, "overscan_format": "135_half", "film_format_mm": 36 + spacing}
        opened, _ = web("open", {"path": path, "params": params,
                                 "decode": {"pair": {"second": path, "swap": swap, "spacing_mm": spacing,
                                                     **({"turned": True} if vertical else {})}}})
        sid = opened["session"]

        def update(delta):
            web("set_params", {"session": sid, "delta": delta})

        def render(reprint=True):
            return web("render", {"session": sid, "tier": tier, "format": "rgba16", "reprint": reprint})

        try:
            assert opened["params"]["overscan_pair"] is strip
            assert json.loads(opened["params"]["pair_print_layers"]) == {"first": first, "second": second}
            film_rows = {k: opened["params"][k] for k in first}
            meta, observed = render(False)
            width, height = meta["image"]["width"], meta["image"]["height"]
            if strip:
                geometry, _ = web("overscan_geometry", {"session": sid})
                assert geometry["valid"] and len(geometry["gates"]) == 2
                rects = [(min(g[::2]), min(g[1::2]), max(g[::2]), max(g[1::2])) for g in geometry["gates"]]
                a, b = rects
                across = abs(a[0] + a[2] - b[0] - b[2]) >= abs(a[1] + a[3] - b[1] - b[3])
                rects.sort(key=lambda r: r[0 if across else 1])
            else:
                geometry,_ = web("overscan_geometry", {"session":sid})
                assert not geometry["valid"]
                fraction = 18 / (36 + spacing)
                rects = ([(0, 0, 1, fraction), (0, 1 - fraction, 1, 1)] if vertical else
                         [(0, 0, fraction, 1), (1 - fraction, 0, 1, 1)])
            live, _ = web("get_params", {"session": sid})
            assert all(live["params"][k] == v for k, v in film_rows.items())
            update({"pair_print_layers": ""})
            _, base = render()
            prints = []
            for rows in ((second, first) if swap else (first, second)):
                update(rows)
                prints.append(render()[1])
            assert base != prints[0] and base != prints[1] and prints[0] != prints[1]
            expected = reference_cut(base, prints, rects, width, height)
            assert observed == expected, f"{tier} pair differs from independent gate cut"
            update({**film_rows, "pair_print_layers": word})
            assert render()[1] == expected
            if tier == "full":
                recipe = {"format": "tiff16", "color_space": "srgb"}
                exported, _ = web("export_image", {"session": sid, "path": f"/exports/pair-{vertical}.tif", **recipe})
                reference, _ = web("write_image", {"path": f"/exports/pair-reference-{vertical}.tif", "source_path": path,
                                                   "source_color_space": "prophoto", "width": width, "height": height,
                                                   **recipe}, {"blob": fragments(expected)})
                def download(result):
                    return http("GET", "/api/download", query={"path": result["path"]})[1]
                assert download(exported) == download(reference)
            print(f"Verified {tier} per-frame optical prints, swapped={swap}, strip gates={strip}, turned={vertical}, "
                  f"1.5 pixel feather, common print restored, {width}x{height}.", flush=True)
        finally:
            web("close", {"session": sid})


def verify_placement(web, settings, upload, encode):
    """Render a pair and an independently cropped, rotated and assembled TIFF on the same host."""
    width, height = 74, 48
    source = [[(400 + x * 450, 1200 + y * 800, 1000 + x * 70 + y * 230)
               for x in range(width)] for y in range(height)]
    path = upload("placement.tif", encode(source))

    def rotate(image, turns):
        for _ in range(turns):
            image = list(zip(*image[::-1]))
        return image

    def rendered(file, pair=None, readings=None):
        args = {"path": file, "params": {**settings, "auto_exposure": False}}
        if pair is not None:
            args["decode"] = {"pair": pair}
        frame, _ = web("open", args)
        if readings is not None:
            readings.update(frame["pair"])
        sid = frame["session"]
        try:
            _, pixels = web("render", {"session": sid, "tier": "full", "format": "rgba16"})
            return (frame["width"], frame["height"]), pixels
        finally:
            web("close", {"session": sid})

    # At 74x48 the Swift fit gives 48 pixels across each 24 mm hole and 36 along.
    # These placements land on exact source pixels, so the ready-made TIFF can
    # be constructed just by array rotations and slices, without a resampler.
    for vertical in (False, True):
        w, h = (48, 36) if vertical else (36, 48)
        if vertical:
            first = {"quarter_turns": 1, "scale": 1, "x": -1, "y": 1}
            second = {"quarter_turns": 2, "scale": 4/3, "x": 1, "y": -1}
        else:
            first = {"quarter_turns": 3, "scale": 4/3, "x": -1, "y": 1}
            second = {"quarter_turns": 0, "scale": 1, "x": 1, "y": -1}
        pair = {"second": path, "first_placement": first, "second_placement": second,
                "turned": vertical, "swap": vertical, "spacing_mm": 1}
        def crop(image, placement):
            turned = rotate(image, placement["quarter_turns"])
            x = 0 if placement["x"] == -1 else len(turned[0]) - w
            y = 0 if placement["y"] == -1 else len(turned) - h
            return [list(row[x:x+w]) for row in turned[y:y+h]]

        a, b = crop(source, first), crop(source, second)
        black = (0, 0, 0)
        expected = (b + [[black] * w] * 2 + a if vertical else
                    [left + [black] * 2 + right for left, right in zip(a, b)])
        ready = upload(f"placed-{vertical}.tif", encode(expected))
        actual_size, actual = rendered(path, pair)
        assert actual_size == (len(expected[0]), len(expected)) and rendered(ready)[1] == actual
        # Only the first source changes. Paint every pixel outside the selected
        # window white, leaving its rays and the second source exactly as before.
        coords = [[(x, y) for x in range(width)] for y in range(height)]
        shown = {pt for row in crop(coords, first) for pt in row}
        altered = [[source[y][x] if (x, y) in shown else (65535, 65535, 65535)
                    for x in range(width)] for y in range(height)]
        other = upload(f"outside-{vertical}.tif", encode(altered))
        metered = {**pair, "first_meter": "balanced"}
        reading = {}
        _, measured = rendered(path, metered, reading)
        assert measured != actual and rendered(other, metered)[1] == measured
        moved = {**metered, "first_placement": {**first, "x": -first["x"], "y": -first["y"]}}
        fresh, held = {}, {}
        _, fresh_pixels = rendered(path, moved, fresh)
        _, held_pixels = rendered(path, {**moved, "first_reading_ev": reading["first_reading_ev"]}, held)
        delta = fresh["first_reading_ev"] - reading["first_reading_ev"]
        assert held["first_reading_ev"] == reading["first_reading_ev"] and abs(delta) > .05
        assert held_pixels != fresh_pixels and held_pixels != measured
        print(f"Pair {vertical=}: first reading {reading['first_reading_ev']:.6f} EV, "
              f"fresh after move {fresh['first_reading_ev']:.6f} EV; held drift 0 EV.", flush=True)
        print(f"Verified placed pair {actual_size[0]}x{actual_size[1]} versus precomposed TIFF, "
              f"turned={vertical}, clockwise turns, shifted crop, zoom and metering only its window.", flush=True)

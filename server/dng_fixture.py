"""Construct an uncompressed test DNG with a synthetic 12-bit RGGB exposure.

Its model selects LibRaw's three-channel D850 calibration for the white-balance
path. The samples are generated coordinates, not a camera photograph.
"""
import struct


def bayer_dng(width=96, height=64, user_crop=None, orientation=1):
    tags = []

    def numbers(tag, type_id, unit, values):
        count = len(values) // 2 if type_id in (5, 10) else len(values)
        tags.append((tag, type_id, count, struct.pack("<" + unit * len(values), *values)))

    def string(tag, value):
        data = value.encode("ascii") + b"\x00"
        tags.append((tag, 2, len(data), data))

    # One uncompressed TIFF strip, full-size raw CFA, unsigned 16-bit container.
    for tag, value in [(254, 0), (256, width), (257, height), (273, 0), (278, height),
                       (279, width * height * 2), (50717, 4095)]:
        numbers(tag, 4, "I", [value])
    for tag, value in [(258, 16), (259, 1), (262, 32803), (274, orientation), (277, 1), (284, 1),
                       (50711, 1), (50778, 21)]:
        numbers(tag, 3, "H", [value])
    string(271, "Nikon")
    if user_crop:
        numbers(0xc7b5, 5, "I", [v for pair in user_crop for v in pair])
    string(272, "D850")
    string(50708, "Nikon D850")
    numbers(33421, 3, "H", [2, 2])
    numbers(33422, 1, "B", [0, 1, 1, 2])
    numbers(50706, 1, "B", [1, 4, 0, 0])
    numbers(50707, 1, "B", [1, 1, 0, 0])
    numbers(50710, 1, "B", [0, 1, 2])
    numbers(50721, 10, "i", [item for i in range(9) for item in (int(i % 4 == 0), 1)])
    numbers(50728, 5, "I", [1, 2, 1, 1, 2, 3])
    numbers(50714, 5, "I", [32, 1])
    start = 8 + 2 + 12 * len(tags) + 4
    strip_offset = start + sum(len(v) + len(v) % 2 for _, _, _, v in tags if len(v) > 4)
    entries, extra = bytearray(), bytearray()
    for tag, type_id, count, data in sorted(tags):
        if tag == 273:
            data = struct.pack("<I", strip_offset)
        if len(data) <= 4:
            field = data.ljust(4, b"\x00")
        else:
            field = struct.pack("<I", start + len(extra))
            extra.extend(data)
            extra.extend(b"\x00" * (len(extra) % 2))
        entries.extend(struct.pack("<HHI", tag, type_id, count) + field)
    pixels = struct.pack("<" + "H" * (width * height),
                         *(32 + (3283 * x // width + 777 * y // height) % 4000
                           for y in range(height) for x in range(width)))
    return b"II*\x00" + struct.pack("<IH", 8, len(tags)) + entries + b"\x00" * 4 + extra + pixels

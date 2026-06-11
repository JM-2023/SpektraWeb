"""Recognize ISO gain-map HEIF items that libheif 1.17 ignores during SDR decode."""

import os
import struct

from native import Failure


def has_iso_gain(path):
    def invalid():
        raise Failure(422, "decode_failed", "Invalid HEIF container metadata.")

    with path.open("rb") as stream:
        def read_at(start, size):
            stream.seek(start)
            data = stream.read(size)
            if len(data) != size:
                invalid()
            return data

        count = 0
        def boxes(start, end):
            nonlocal count
            while start < end:
                count += 1
                if count > 65536 or end - start < 8:
                    invalid()
                size, kind = struct.unpack(">I4s", read_at(start, 8))
                header = 8
                if size == 1:
                    if end - start < 16:
                        invalid()
                    size, = struct.unpack(">Q", read_at(start + 8, 8))
                    header = 16
                elif size == 0:
                    size = end - start
                if size < header or size > end - start:
                    invalid()
                yield kind, start + header, start + size
                start += size

        for kind, data, end in boxes(0, os.fstat(stream.fileno()).st_size):
            if kind == b"ftyp":
                if end - data < 8 or end - data > 65536 or (end - data) % 4:
                    invalid()
                brands = read_at(data, end - data)
                if brands[:4] == b"tmap" or any(v == (b"tmap",) for v in struct.iter_unpack("4s", brands[8:])):
                    return True
            elif kind == b"meta":
                if end - data < 4:
                    invalid()
                for child, payload, stop in boxes(data + 4, end):
                    if child != b"iinf":
                        continue
                    if stop - payload < 6:
                        invalid()
                    count_size = 2 if read_at(payload, 1) == b"\0" else 4
                    for item, info, limit in boxes(payload + 4 + count_size, stop):
                        if item != b"infe" or limit - info < 4:
                            continue
                        version = read_at(info, 1)[0]
                        # FullBox flags, 16/32-bit item ID, 16-bit protection index.
                        offset = {2: 8, 3: 10}.get(version)
                        if offset and limit - info >= offset + 4 and read_at(info + offset, 4) == b"tmap":
                            return True
    return False

"""Camera-style shared gain map declarations from SpektraLab's HDRContainer."""
from fractions import Fraction
from functools import lru_cache
from math import log2
from struct import pack, unpack_from


@lru_cache(maxsize=64)
def iso_gamma(stops):
    headroom = 2**stops
    codes = [i / 255 for i in range(256)]
    def linear(c):
        return c / 12.92 if c <= .04045 else ((c + .055) / 1.055)**2.4
    truth = [log2(1 + (headroom - 1) * linear(c)) for c in codes]
    def worst(inv):
        return max(abs(stops * c**inv - gain) for c, gain in zip(codes, truth))
    lo, hi = .5, 3.
    for _ in range(65):
        a, b = (2*lo + hi)/3, (lo + 2*hi)/3
        if worst(a) < worst(b):
            hi = b
        else:
            lo = a
    return 2/(lo + hi)


def iso_metadata(top, gamma=None):
    fields = (0, top, 0, top, iso_gamma(top) if gamma is None else gamma, 0, 0)
    rationals = [Fraction(v).limit_denominator(1000000) for v in fields]
    return bytes((0, 0, 0, 0, 0x40)) + b"".join(pack(">iI", v.numerator, v.denominator) for v in rationals)


def apple_tiff(tiff, top):
    """Append new IFDs in the encoder's byte order, keeping all existing data offsets."""
    data = bytearray(tiff or b"MM\0*\0\0\0\x08\0\0\0\0\0\0")
    endian = {b"MM": ">", b"II": "<"}[bytes(data[:2])]
    def read(fmt, at):
        return unpack_from(endian + fmt, data, at)[0]
    def ifd(at):
        if not at:
            return {}, 0
        count = read("H", at)
        entries = {read("H", p): data[p:p+12] for p in range(at+2, at+2+12*count, 12)}
        return entries, read("I", at+2+12*count)
    def append(chunk):
        if len(data) % 2:
            data.append(0)
        pos = len(data)
        data.extend(chunk)
        return pos
    def new_ifd(entries, after):
        return append(pack(endian+"H", len(entries)) + b"".join(entries[t] for t in sorted(entries)) + pack(endian+"I", after))
    root, following = ifd(read("I", 4))
    exif, tail = ifd(unpack_from(endian+"I", root[34665], 8)[0] if 34665 in root else 0)
    value = (3 - top)/70 if top > 2.3 else (2.303 - top)/.303
    ratio = Fraction(value).limit_denominator(1000000)
    maker = (b"Apple iOS\0\0\1MM" + pack(">H", 2)
             + pack(">HHIIHHII", 33, 10, 1, 44, 48, 10, 1, 52)
             + pack(">Iiiii", 0, 101, 100, ratio.numerator, ratio.denominator))
    exif[37500] = pack(endian+"HHII",37500,7,len(maker),append(maker))
    root[34665] = pack(endian+"HHII",34665,4,1,new_ifd(exif, tail))
    data[4:8] = pack(endian+"I", new_ifd(root, following))
    return bytes(data)


def apple_xmp(top):
    return (f'xmlns:HDRGainMap="http://ns.apple.com/HDRGainMap/1.0/" HDRGainMap:HDRGainMapVersion="131072" '
            f'HDRGainMap:HDRGainMapHeadroom="{2**top:.6f}"').encode()

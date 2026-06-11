"""Read the photographer's DNG DefaultUserCrop or Hasselblad 3FR framing."""
import mmap
import struct


class Directories:
    def __init__(self, data):
        self.data = data
        self.order = {b"II": "<", b"MM": ">"}[data[:2]]
        if self.numbers_at(2, "H")[0] != 42:
            raise ValueError("Not a classic TIFF")

    def numbers_at(self, offset, fmt):
        return struct.unpack_from(self.order + fmt, self.data, offset)

    def directory(self, offset):
        count, = self.numbers_at(offset, "H")
        if count > 512 or offset + 6 + count * 12 > len(self.data):
            raise ValueError("Invalid TIFF directory")
        entries = {}
        for index in range(count):
            at = offset + 2 + 12 * index
            tag, kind, length = self.numbers_at(at, "HHI")
            entries[tag] = kind, length, at + 8
        return entries

    def field(self, entry):
        kind, length, field = entry
        size = {1:1, 2:1, 3:2, 4:4, 5:8, 7:1, 13:4}[kind] * length
        offset = self.numbers_at(field, "I")[0] if size > 4 else field
        if length > 1 << 24 or offset + size > len(self.data):
            raise ValueError("Invalid TIFF field")
        return offset, size

    def numbers(self, directory, tag):
        if tag not in directory:
            return ()
        entry = directory[tag]
        kind, count, _ = entry
        if count > 64 or kind not in (1,3,4,5,13):
            return ()
        offset, _ = self.field(entry)
        if kind == 5:
            pairs = self.numbers_at(offset, "II" * count)
            return tuple(a/b for a,b in zip(pairs[::2],pairs[1::2]))
        return self.numbers_at(offset, {1:"B",3:"H",4:"I",13:"I"}[kind] * count)


def oriented(bounds, orientation):
    if len(bounds) != 4 or any(not (-1e-6 <= n <= 1+1e-6) for n in bounds):
        return None
    t,l,b,r = (min(1,max(0,n)) for n in bounds)
    if b-t <= 1e-4 or r-l <= 1e-4 or max(t,l,1-b,1-r) <= 1e-4:
        return None
    def turn(x,y):
        return {2:(1-x,y), 3:(1-x,1-y), 4:(x,1-y), 5:(y,x),
                6:(1-y,x), 7:(1-y,1-x), 8:(y,1-x)}.get(orientation,(x,y))
    x,y = turn(l,t)
    a,b = turn(r,b)
    return dict(x=min(x,a),y=min(y,b),width=abs(a-x),height=abs(b-y))


def read_crop(path, width, height):
    if path.suffix not in {".dng", ".3fr"}:
        return None
    try:
        with path.open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as data:
            tree = Directories(data)
            first = tree.directory(tree.numbers_at(4,"I")[0])
            orientation = (tree.numbers(first,274) or (1,))[0]
            subs = [tree.directory(offset) for offset in tree.numbers(first,330)]
            if path.suffix == ".dng":
                bounds = next((tree.numbers(d,0xc7b5) for d in [first,*subs] if 0xc7b5 in d), ())
            else:
                start, size = tree.field(first[271])
                if b"hasselblad" not in data[start:start+min(size,128)].lower():
                    return None
                exif = tree.directory(tree.numbers(first,0x8769)[0])
                maker = tree.directory(tree.field(exif[0x927c])[0])
                mode,x,y,w,h = tree.numbers(maker,0x59)
                default = next(d for d in subs if 0xc61f in d and 0xc620 in d)
                dx,dy = tree.numbers(default,0xc61f)
                dw,dh = tree.numbers(default,0xc620)
                if orientation in (5,6,7,8):
                    width,height = height,width
                if mode <= 1 or not (0 < dw <= width and 0 < dh <= height and
                        dx <= x < x+w <= dx+dw and dy <= y < y+h <= dy+dh):
                    return None
                l = (x-dx+(width-dw)/2)/width
                t = (y-dy+(height-dh)/2)/height
                bounds = (t,l,t+h/height,l+w/width)
            return oriented(bounds, orientation)
    except (ValueError, IndexError, KeyError, StopIteration, struct.error, ZeroDivisionError):
        return None

#!/bin/sh
# Regenerate the Mac decoder's six transfer/primaries tables on the current OS.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
clang -fobjc-arc -framework Foundation -framework CoreGraphics -framework CoreImage -framework Metal "$here/sample.m" -o "$scratch/sample"
"$scratch/sample" 65 "$scratch"
python3 - "$scratch" "$here" <<'PY'
from array import array
import gzip
from pathlib import Path
import sys

for path in Path(sys.argv[1]).glob("table-65-*.linear"):
    source = array("f")
    source.frombytes(path.read_bytes())
    codes = array("H", (round((v + .01) * 63000) for i, v in enumerate(source) if i % 4 != 3))
    if sys.byteorder != "little":
        codes.byteswap()
    dest = Path(sys.argv[2], path.stem + ".gz")
    with dest.open("wb") as sink, gzip.GzipFile(filename="", fileobj=sink, mode="wb", mtime=0) as output:
        output.write(codes.tobytes())
PY

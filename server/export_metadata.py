"""Add the original's location and editorial information after encoding the print."""
import json
import math
import subprocess
from native import Failure

# Preserve camera and editorial fields by name. The rendered file owns its pixels,
# orientation, colour profile and resolution; never copy previews or maker notes.
COPY_TAGS = (
    "GPS:all", "IPTC:all", "XMP-dc:Title", "XMP-dc:Description", "XMP-dc:Subject",
    "IFD0:Artist", "IFD0:Copyright", "IFD0:ImageDescription",
    "ExifIFD:DateTimeOriginal", "ExifIFD:CreateDate", "ExifIFD:OffsetTimeOriginal",
    "ExifIFD:SubSecTimeOriginal", "ExifIFD:ExposureProgram", "ExifIFD:MeteringMode",
    "ExifIFD:Flash", "ExifIFD:ExposureCompensation", "ExifIFD:LightSource",
    "ExifIFD:LensInfo", "ExifIFD:LensMake", "ExifIFD:LensModel",
    "ExifIFD:LensSerialNumber", "ExifIFD:BodySerialNumber", "ExifIFD:OwnerName",
)

def execute(args):
    try:
        result = subprocess.run(["exiftool", *args], capture_output=True, timeout=120)
    except FileNotFoundError as exc:
        raise Failure(503, "unsupported", "ExifTool is required to write print metadata.") from exc
    except subprocess.TimeoutExpired as exc:
        raise Failure(504, "timeout", "Writing print metadata timed out.") from exc
    if result.returncode:
        raise Failure(422, "metadata_failed", "Could not read or write the photograph’s metadata.")
    return result.stdout

def lens_metadata(source):
    # Read these optional EXIF facts only when selecting an imported lens profile.
    try:
        result = subprocess.run(["exiftool", "-j", "-n", "-FocalLengthIn35mmFormat", "-FocusDistance",
                                 "-SubjectDistance", str(source)], capture_output=True, timeout=15, check=True)
        values = json.loads(result.stdout)[0]
    except (OSError, subprocess.SubprocessError, ValueError, IndexError, KeyError):
        return {}
    facts = {"focal_35mm": values.get("FocalLengthIn35mmFormat"),
             "focus_distance_m": values.get("FocusDistance", values.get("SubjectDistance"))}
    return {name: value for name, value in facts.items()
            if isinstance(value, (int, float)) and 0 < value < 1e9}


def attach_metadata(image, source, fmt, ppi):
    if ppi is not None and (type(ppi) is not int or not 1 <= ppi <= 1200):
        raise Failure(400, "bad_request", "Invalid print resolution.")
    args = []
    if source:
        tags = ["-" + key for key in COPY_TAGS]
        props = json.loads(execute(["-j", "-s", *tags, str(source)]))[0]
        if any(key != "SourceFile" for key in props):
            args.extend(["-TagsFromFile", str(source)])
            if fmt == "heif":
                # HEIF has no native IPTC-IIM container. Map its editorial fields to XMP,
                # then apply existing XMP values if the original carries both versions.
                args.extend(["-XMP-dc:Description<IPTC:Caption-Abstract", "-XMP-dc:Title<IPTC:ObjectName",
                             "-XMP-dc:Subject<IPTC:Keywords", "-XMP-dc:Creator<IPTC:By-line",
                             "-XMP-dc:Rights<IPTC:CopyrightNotice"])
            args.extend(tags)
    if ppi:
        args.extend([f"-IFD0:XResolution={ppi}", f"-IFD0:YResolution={ppi}", "-IFD0:ResolutionUnit#=2"])
        if fmt == "png":
            per_metre = math.floor(ppi / 0.0254 + 0.5)
            args.extend([f"-PNG:PixelsPerUnitX={per_metre}", f"-PNG:PixelsPerUnitY={per_metre}", "-PNG:PixelUnits#=1"])
        if fmt == "jpeg":
            args.extend([f"-JFIF:XResolution={ppi}", f"-JFIF:YResolution={ppi}", "-JFIF:ResolutionUnit#=1"])
    if args:
        execute(["-overwrite_original", *args, str(image)])

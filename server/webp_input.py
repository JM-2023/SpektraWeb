"""Decode the first WebP picture into the host's lossless raster transport."""
from PIL import Image
from native import MAX_PIXELS, Failure


def decode_webp(source, destination):
    try:
        with Image.open(source, formats=("WEBP",)) as image:
            if image.width * image.height > MAX_PIXELS:
                raise Failure(413, "image_too_large", "WebP exceeds the engine pixel limit.")
            # Orientation is applied by the common host after reading PNG eXIf.
            exif = image.getexif()
            tags = {"exif": exif.tobytes()} if exif else {}
            if image.info.get("icc_profile"):
                tags["icc_profile"] = image.info["icc_profile"]
            rgb = image.convert("RGB")
            rgb.save(destination, "PNG", compress_level=1, **tags)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise Failure(422, "decode_failed", f"WebP decoding failed: {exc}") from exc

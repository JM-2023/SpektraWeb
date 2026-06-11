"""Store the session's single-channel gain map beside its unchanged SDR JPEG."""
import struct
from apple_gain import apple_tiff, apple_xmp, iso_gamma, iso_metadata
from native import Failure

XMP = b"http://ns.adobe.com/xap/1.0/\0"
HDR = 'http://ns.adobe.com/hdr-gain-map/1.0/'
SOI = b"\xff\xd8"


def marker(code, data):
    if len(data) + 2 > 65535:
        raise Failure(422, "metadata_failed", "The JPEG metadata exceeds one segment.")
    return bytes((255, code)) + struct.pack(">H", len(data) + 2) + data


def segments(jpeg):
    if jpeg[:2] != SOI:
        raise Failure(422, "encode_failed", "The HDR writer expected a JPEG.")
    at = 2
    while at + 1 < len(jpeg) and jpeg[at] == 0xFF and jpeg[at+1] not in (0xDA, 0xD9):
        size = int.from_bytes(jpeg[at+2:at+4], "big")
        end = at + size + 2
        if size < 2 or end > len(jpeg):
            raise Failure(422, "encode_failed", "Invalid encoded JPEG segment.")
        yield at, end, jpeg[at+1], jpeg[at+4:end]
        at = end


def with_xmp(jpeg, description):
    for at, end, code, data in segments(jpeg):
        if code == 0xE1 and data.startswith(XMP):
            close = data.rfind(b"</rdf:RDF>")
            if close == -1:
                raise Failure(422, "metadata_failed", "The print's XMP has no RDF packet.")
            return jpeg[:at] + marker(0xE1, data[:close] + description + data[close:]) + jpeg[end:]
    packet = (b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
              + description + b'</rdf:RDF></x:xmpmeta>')
    return jpeg[:2] + marker(0xE1, XMP + packet) + jpeg[2:]


def index(primary_len, gain_len, tiff_offset):
    # CIPA MPF index: 2 entries, sized from each image's own SOI. Offsets are from the TIFF header.
    tiff = b"MM\0*\0\0\0\x08" + struct.pack(">H", 3)
    tiff += struct.pack(">HHI4s", 0xB000, 7, 4, b"0100")
    tiff += struct.pack(">HHII", 0xB001, 4, 1, 2) + struct.pack(">HHII", 0xB002, 7, 32, 50)
    tiff += b"\0" * 4 + struct.pack(">IIIHH", 0x030000, primary_len, 0, 0, 0)
    tiff += struct.pack(">IIIHH", 0, gain_len, primary_len - tiff_offset, 0, 0)
    return marker(0xE2, b"MPF\0" + tiff)


def camera_exif(primary, top):
    for at, end, code, data in segments(primary):
        if code == 0xe1 and data.startswith(b"Exif\0\0"):
            exif = apple_tiff(data[6:], top)
            return primary[:at] + marker(0xe1, b"Exif\0\0" + exif) + primary[end:]
    return SOI + marker(0xe1, b"Exif\0\0" + apple_tiff(None, top)) + primary[2:]


def camera_jfif(primary):
    # ImageIO keeps the JPEG type after reading a gain map when the leading
    # JFIF carries AMPF. Move the encoder's header with its original density.
    for at, end, code, data in segments(primary):
        if code == 0xe0 and data.startswith(b"JFIF\0"):
            if not data.endswith(b"AMPF"):
                data += b"AMPF"
            return marker(0xe0, data), primary[:at] + primary[end:]
    # JFIF 1.01, square pixels, no physical density or thumbnail.
    return marker(0xe0, b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0AMPF"), primary


def attach_gain(path, encoded_gain, top, camera_style=True):
    iso = b"urn:iso:std:iso:ts:21496:-1\0"
    primary = path.read_bytes()
    gamma = iso_gamma(top) if camera_style else 1.0
    # ImageIO includes the pixel-data type on both camera maps and ISO-only previews.
    aux_fields = (b' xmlns:apdi="http://ns.apple.com/pixeldatainfo/1.0/"'
                  b' apdi:NativeFormat="1278226488" apdi:StoredFormat="1278226488"'
                  b' apdi:AuxiliaryImageType="urn:com:apple:photo:2020:aux:hdrgainmap"')
    if camera_style:
        primary = camera_exif(primary, top)
        aux_fields += b" " + apple_xmp(top)
    headroom = f'{top:.6f}'
    gain_description = (
        f'<rdf:Description rdf:about="" xmlns:hdrgm="{HDR}" hdrgm:Version="1.0" '
        f'hdrgm:GainMapMin="0.000000" hdrgm:GainMapMax="{headroom}" hdrgm:Gamma="{gamma:.6f}" '
        f'hdrgm:OffsetSDR="0.000000" hdrgm:OffsetHDR="0.000000" hdrgm:HDRCapacityMin="0.000000" '
        f'hdrgm:HDRCapacityMax="{headroom}" hdrgm:BaseRenditionIsHDR="False"'
    ).encode() + aux_fields + b'/>'
    encoded_gain = encoded_gain[:2] + marker(0xe2, iso + iso_metadata(top, gamma)) + encoded_gain[2:]
    gain = with_xmp(encoded_gain, gain_description)
    directory = (
        f'<rdf:Description rdf:about="" xmlns:hdrgm="{HDR}" hdrgm:Version="1.0" '
        'xmlns:Container="http://ns.google.com/photos/1.0/container/" xmlns:Item="http://ns.google.com/photos/1.0/container/item/">'
        '<Container:Directory><rdf:Seq><rdf:li rdf:parseType="Resource">'
        '<Container:Item Item:Semantic="Primary" Item:Mime="image/jpeg"/></rdf:li><rdf:li rdf:parseType="Resource">'
        f'<Container:Item Item:Semantic="GainMap" Item:Mime="image/jpeg" Item:Length="{len(gain)}"/>'
        '</rdf:li></rdf:Seq></Container:Directory></rdf:Description>'
    ).encode()
    primary = with_xmp(primary[:2]+marker(0xe2, iso+bytes(4))+primary[2:], directory)
    jfif, primary = camera_jfif(primary)
    tiff_offset = len(SOI) + len(jfif) + 8  # APP2 header and MPF identifier
    size = len(primary) + len(jfif) + len(index(0, 0, 0))
    mpf = index(size, len(gain), tiff_offset)
    with path.open("wb") as output:
        output.write(SOI)
        output.write(jfif)
        output.write(mpf)
        output.write(primary[2:])
        output.write(gain)

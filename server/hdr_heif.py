"""ISO 21496-1 HEIF writer for the HEVC still picture produced by our own encoder."""
from apple_gain import apple_tiff, apple_xmp, iso_metadata
from struct import pack, unpack_from
from native import Failure


def atom(kind, payload):
    return pack(">I4s", len(payload)+8, kind) + payload


def boxes(data):
    at = 0
    while at < len(data):
        size, kind = unpack_from(">I4s", data, at)
        header = 8
        if size == 1:
            size, = unpack_from(">Q", data, at+8)
            header = 16
        if size == 0:
            size = len(data) - at
        if size < header or at + size > len(data):
            raise Failure(422, "encode_failed", "Invalid box in the encoded HEIF.")
        yield kind, data[at+header:at+size]
        at += size


def packed(children):
    return b"".join(atom(k,v) for k,v in children)


def read_items(heif, iloc, idat):
    version = iloc[0]
    if version > 1:
        raise Failure(422, "encode_failed", "Unsupported item-location version in the encoded HEIF.")
    w_offset, w_length = iloc[4] >> 4, iloc[4] & 15
    w_base, w_index = iloc[5] >> 4, (iloc[5] & 15 if version else 0)
    at = 6
    def integer(n):
        nonlocal at
        if at+n > len(iloc):
            raise Failure(422, "encode_failed", "Invalid HEIF item extent.")
        value = int.from_bytes(iloc[at:at+n], "big")
        at += n
        return value
    result = {}
    for _ in range(integer(2)):
        key = integer(2)
        mode = integer(2) & 15 if version else 0
        external = integer(2)
        base = integer(w_base)
        if external or mode not in (0,1):
            raise Failure(422, "encode_failed", "Unexpected external HEIF item.")
        source = idat if mode else heif
        item = []
        for _ in range(integer(2)):
            integer(w_index)
            pos, length = base+integer(w_offset), integer(w_length)
            if pos+length > len(source):
                raise Failure(422, "encode_failed", "HEIF item points beyond its image file.")
            item.append(source[pos:pos+length])
        result[key] = b"".join(item)
    return result


def attach_heif_gain(path, gain, top, width, height):
    # Rebuild iloc from the encoder's extents so adding metadata cannot move its ICC, EXIF, XMP or picture data apart.
    encoded = path.read_bytes()
    root = dict(boxes(encoded))
    meta = dict(boxes(root[b"meta"][4:]))
    items = read_items(encoded, meta[b"iloc"], meta.get(b"idat", b""))
    primary = int.from_bytes(meta[b"pitm"][4:], "big")
    if primary not in items:
        raise Failure(422, "encode_failed", "The encoded HEIF lost its primary item.")
    gain_id, tone_id = max(items)+1, max(items)+2
    items[gain_id] = gain
    # tmap begins with its own one-byte version before gain_map_metadata.
    items[tone_id] = b"\0" + iso_metadata(top)
    iinf = meta[b"iinf"]
    count_length = 2 if iinf[0] == 0 else 4
    count = int.from_bytes(iinf[4:4+count_length],"big")
    additions = []
    refs = []
    def infe(i, type_, hidden, extra=b""):
        return atom(b"infe",pack(">IHH4sB",0x02000000+hidden,i,0,type_,0)+extra)
    additions.extend([infe(gain_id,b"jpeg",1),infe(tone_id,b"tmap",0)])
    existing = next((int.from_bytes(entry[4:6],"big") for kind,entry in boxes(iinf[4+count_length:])
                     if kind==b"infe" and entry[0]==2 and entry[8:12]==b"Exif"),None)
    if existing is not None:
        exif = items[existing]
        prefix = 4 + int.from_bytes(exif[:4],"big")
        items[existing] = exif[:prefix] + apple_tiff(exif[prefix:],top)
    else:
        existing = max(items)+1
        items[existing] = bytes(4)+apple_tiff(None,top)
        additions.append(infe(existing,b"Exif",1))
        refs.append(atom(b"cdsc",pack(">HHH",existing,1,primary)))
    xml = max(items)+1
    items[xml] = (b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
                  b'<rdf:Description rdf:about="" '+apple_xmp(top)+b'/></rdf:RDF></x:xmpmeta>')
    additions.append(infe(xml,b"mime",1,b"application/rdf+xml\0"))
    refs.append(atom(b"cdsc",pack(">HHH",xml,1,gain_id)))
    refs.append(atom(b"auxl",pack(">HHH",gain_id,1,primary)))
    meta[b"iinf"] = iinf[:4]+(count+len(additions)).to_bytes(count_length,"big")+iinf[4+count_length:]+b"".join(additions)
    iprp = dict(boxes(meta[b"iprp"]))
    properties = list(boxes(iprp[b"ipco"]))
    def property_index(kind,payload):
        entry = (kind, payload)
        if entry not in properties:
            properties.append(entry)
        return properties.index(entry)+1
    size = property_index(b"ispe",pack(">III",0,width,height))
    gray = property_index(b"pixi",b"\0\0\0\0\x01\x08")
    output_depth = property_index(b"pixi",b"\0\0\0\0\x03\x0a\x0a\x0a")
    gain_color = property_index(b"colr",b"nclx"+pack(">HHHB",2,2,2,128))
    hdr_color = property_index(b"colr",b"nclx"+pack(">HHHB",9,16,9,128))
    aux = property_index(b"auxC",bytes(4)+b"urn:com:apple:photo:2020:aux:hdrgainmap\0")
    iprp[b"ipco"] = packed(properties)
    ipma = iprp[b"ipma"]
    flags = int.from_bytes(ipma[:4],"big")
    if flags != 0 or len(properties)>127:
        raise Failure(422, "encode_failed", "Unsupported HEIF property index in the encoded print.")
    def associations(i, attributes):
        return pack(">HB",i,len(attributes))+bytes(attributes)
    iprp[b"ipma"] = (ipma[:4]+pack(">I",int.from_bytes(ipma[4:8],"big")+2)+ipma[8:]
                     + associations(gain_id,[size,gray,gain_color|128,aux])
                     + associations(tone_id,[hdr_color|128,size,output_depth]))
    meta[b"iprp"] = packed(iprp.items())
    iref = meta.get(b"iref",bytes(4))
    if iref[:4] != bytes(4):
        raise Failure(422, "encode_failed", "Unsupported HEIF item references.")
    meta[b"iref"] = iref + b"".join(refs) + atom(b"dimg",pack(">HHHH",tone_id,2,primary,gain_id))
    group = atom(b"altr",pack(">IIIII",0,max(items)+1,2,tone_id,primary))
    meta[b"grpl"] = meta.get(b"grpl",b"") + group
    meta[b"idat"] = items.pop(tone_id)
    ftyp = atom(b"ftyp",root[b"ftyp"]+b"tmap")
    def locations(first):
        buf = bytearray(pack(">IHH",1 << 24,0x4400,len(items)+1))
        pos = first
        for i,data in items.items():
            buf.extend(pack(">HHHHII",i,0,0,1,pos,len(data)))
            pos += len(data)
        buf.extend(pack(">HHHHII",tone_id,1,0,1,0,len(meta[b"idat"])))
        return bytes(buf)
    def metadata(offset):
        meta[b"iloc"] = locations(offset)
        return atom(b"meta",bytes(4)+packed(meta.items()))
    made = metadata(len(ftyp)+len(metadata(0))+8)
    total = sum(len(chunk) for chunk in items.values())
    with path.open("wb") as output:
        output.write(ftyp); output.write(made); output.write(pack(">I4s",total+8,b"mdat"))
        for data in items.values():
            output.write(data)

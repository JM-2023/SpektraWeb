"""Read only user-selected catalog snapshots. Schema reference: spklib v0.4.0
(src/library.cpp, src/capture_one.cpp) and SpektraLab 2.4.3 LibraryPersistence.swift.
Stored photograph paths are hints for the browser and are never opened here.
"""

import contextlib
import datetime
import json
import math
import re
import sqlite3
import tempfile
import time
import zlib
from pathlib import Path
from urllib.parse import unquote, urlsplit

from native import Failure

MAX_DATABASE = 512 * 1024**2
MAX_MANIFEST = 32 * 1024**2
MAX_ROWS = 200_000

# Only identifiers from these constants appear in queries. Exclude generated columns,
# views and virtual tables. Missing optional metadata maps to a literal NULL.
FIELDS = {
    "meta": "key value",
    "path_location": "id base root path relinked_dir",
    "image": "id uuid location_id file_name origin_state trashed origin_trashed width height captured_local imported_at added_at camera_make camera_model lens iso aperture shutter focal_length",
    "variant": "id uuid image_id position rating origin_rating color_tag origin_color_tag origin_state origin_geometry",
    "edit": "variant_id json",
    "variant_keyword": "variant_id keyword",
    "history_frame": "frame cursor earlier",
    "history_step": "frame seq at label state",
    "collection": "id uuid name kind origin_state parent_id folder_location_id",
    "collection_image": "collection_id image_id position",
    "zentities": "z_ent zname",
    "zpathlocation": "z_pk zisrelative zmacroot zrelativepath zwinroot",
    "zimage": "z_pk zimageuuid zimagefilename zimagelocation zistrashed",
    "zvariant": "z_pk zvariantuuid zimage zindex zcombinedsettings zadjustmentlayer",
    "zvariantlayer": "z_pk zcrop zrotation zflip zcropaspectrationame",
    "zvariantmetadata": "zlayer zbasic_rating zcolor_tag_index zcontent_keywords",
    "zcollection": "z_pk z_ent zuuid zname zparent",
    "zimageincollection": "z_pk zcollection zimage",
}
REQUIRED = {
    "variant_keyword": "variant_id keyword",
    "history_frame": "frame cursor earlier", "history_step": "frame seq at label state",
    "meta": "key value", "path_location": "id base root path", "image": "id uuid location_id file_name",
    "variant": "id uuid image_id position", "edit": "variant_id json", "collection": "id uuid name kind",
    "collection_image": "collection_id image_id", "zentities": "z_ent zname",
    "zpathlocation": "z_pk zisrelative zmacroot zrelativepath", "zimage": "z_pk zimageuuid zimagefilename zimagelocation",
    "zvariant": "z_pk zvariantuuid zimage zindex zcombinedsettings", "zvariantlayer": "z_pk",
    "zvariantmetadata": "zlayer zbasic_rating", "zcollection": "z_pk z_ent zname",
    "zimageincollection": "z_pk zcollection zimage",
}


def invalid(message):
    return Failure(422, "invalid_catalog", message)


def parse_json(value):
    def invalid_number(_):
        raise ValueError("Invalid JSON number")
    result = json.loads(value, parse_constant=invalid_number)
    # JSON accepts exponents outside IEEE 754 even with parse_constant.
    json.dumps(result, allow_nan=False).encode()
    return result


def path_hint(*parts):
    # Catalogs can contain POSIX and Windows locations. Keep the spelling of
    # volume names, including trailing spaces, and only join separator characters.
    text = [str(p).replace("\\", "/") for p in parts if p]
    if not text:
        return ""
    if len(text) == 1:
        return text[0]
    return "/".join([text[0].rstrip("/"), *(p.strip("/") for p in text[1:])])


def row_id(value):
    if not isinstance(value, str) or not value or len(value) > 256:
        raise invalid("A catalog record has an invalid identifier.")
    return value


def new_image(uuid, name, path):
    if not isinstance(name, str) or not name or len(name) > 2048:
        raise invalid("A photograph in this catalog has an invalid name.")
    return dict(id=row_id(uuid), name=name, path=path, rating=None, color=None, variants=[])


def add_variant(image, uuid, position, rating, color, edit=None, geometry=None):
    def label(value, maximum):
        return value if type(value) is int and 0 <= value <= maximum else None
    rating = label(rating, 5)
    color = label(color, 7)
    variant = dict(id=row_id(uuid), position=position, rating=rating, color=color)
    if isinstance(edit, dict):
        variant["edit"] = edit
    if isinstance(geometry, dict) and geometry:
        variant["geometry"] = geometry
    if not image["variants"]:
        image.update(rating=rating, color=color)
    image["variants"].append(variant)


class Snapshot:
    def __init__(self, connection):
        self.db = connection
        self.count = 0
        self.bytes = 0
        deadline = time.monotonic() + 20
        self.db.set_progress_handler(lambda: int(time.monotonic() > deadline), 10000)
        self.db.row_factory = sqlite3.Row
        if hasattr(self.db, "setlimit"):
            self.db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 4 * 1024**2)
        self.db.execute("PRAGMA trusted_schema=OFF")
        self.db.execute("PRAGMA query_only=ON")
        self.db.execute("PRAGMA temp_store=FILE")
        allowed = set(FIELDS) | {"sqlite_master", "sqlite_schema"}
        def allow(action, a, b, name, source):
            if action == sqlite3.SQLITE_SELECT or (action == sqlite3.SQLITE_READ and a.lower() in allowed and not source):
                return sqlite3.SQLITE_OK
            if action == sqlite3.SQLITE_PRAGMA and a == "table_info" and b in FIELDS:
                return sqlite3.SQLITE_OK
            return sqlite3.SQLITE_DENY
        self.db.set_authorizer(allow)
        self.physical = set()
        for row in self.db.execute("SELECT name,sql FROM sqlite_master WHERE type='table'"):
            name, definition = row
            if isinstance(name, str) and name.lower() in FIELDS and re.match(r'^CREATE\s+TABLE\s', definition or "", re.I):
                self.physical.add(name.lower())

    def rows(self, table, order=""):
        if table not in self.physical:
            raise invalid(f"The catalog does not contain the expected {table} table.")
        names = {r[1].lower() for r in self.db.execute(f'PRAGMA table_info("{table}")')}
        if not set(REQUIRED[table].split()).issubset(names):
            raise invalid(f"This version of the {table} table is unsupported.")
        select = ", ".join(f'"{col}"' if col in names else f'NULL AS "{col}"' for col in FIELDS[table].split())
        statement = f'SELECT {select} FROM "{table}"'
        if order:
            statement += " ORDER BY " + order
        for row in self.db.execute(statement):
            self.count += 1
            self.bytes += sum(len(v) for v in row if isinstance(v, (str, bytes)))
            if self.count > MAX_ROWS or self.bytes > MAX_MANIFEST:
                raise Failure(413, "catalog_too_large", "This catalog exceeds the import manifest limit.")
            if any(isinstance(v, bytes) and not (table == "history_step" and col == "state")
                   or isinstance(v, float) and not math.isfinite(v) for col, v in zip(row.keys(), row)):
                raise invalid("The catalog contains invalid metadata.")
            yield row


def manifest(kind, name, images, albums, warnings):
    image_ids = [i["id"] for i in images.values()]
    if len(image_ids) != len(set(image_ids)):
        raise invalid("The catalog contains duplicate photograph identifiers.")
    return dict(kind=kind, name=name, images=list(images.values()), albums=list(albums.values()), warnings=warnings)


def read_spektra(db, name, include_trash=False):
    meta = {key: value for key, value in db.rows("meta") if key in ("name", "origin_path", "copied_from")}
    origin = meta.get("origin_path")
    if not origin and meta.get("copied_from"):
        origin = parse_json(meta["copied_from"]).get("path")
    dirs = {}
    for key, base, root, path, relinked in db.rows("path_location"):
        if base == "absolute":
            dirs[key] = relinked or path_hint(root or "/", path)
        else:
            dirs[key] = path_hint(origin if base == "origin" else "", path)
    images = {}
    by_location = {}
    for row in db.rows("image", "id"):
        key, uuid, loc, file, state, trash, origin_trash = row[:7]
        trashed = bool(trash if trash is not None else origin_trash)
        if state in (None, "present") and (include_trash or not trashed):
            image = new_image(uuid, file, path_hint(dirs.get(loc), file))
            if trashed:
                image["trashed"] = True
            keys = "width height captured imported added make model lens iso aperture shutter_s focal_mm".split()
            image["info"] = {k: v for k, v in zip(keys, row[7:]) if v is not None}
            images[key] = image
            by_location.setdefault(loc, []).append(image["id"])
    edits = {key: parse_json(raw) for key, raw in db.rows("edit")}
    keywords = {}
    if "variant_keyword" in db.physical:
        for variant, word in db.rows("variant_keyword", "variant_id,keyword"):
            if isinstance(word, str) and word:
                keywords.setdefault(variant, []).append(word)
    for key, uuid, image, pos, rating, base_rating, tag, base_tag, state, geometry in db.rows("variant", "image_id,position,id"):
        if image in images and state in (None, "present"):
            add_variant(images[image], uuid, pos, base_rating if rating is None else rating,
                        base_tag if tag is None else tag, edits.get(key), parse_json(geometry) if geometry else None)
            if key in keywords:
                images[image]["variants"][-1]["keywords"] = sorted(set(keywords[key]))
    supported = {"album", "variant_album", "group", "project", "folder", "recent_imports", "recent_captures"}
    tree = [r for r in db.rows("collection", "id") if r[3] in supported and r[4] in (None, "present")]
    ids = {r[0]: row_id(r[1]) for r in tree}
    albums = {key: dict(id=ids[key], name=label, images=list(by_location.get(loc, [])) if kind == "folder" else [],
                        **({"parent": ids[parent]} if parent in ids else {}))
              for key, _, label, kind, _, parent, loc in tree}
    for album, image, pos in db.rows("collection_image", "collection_id,position,image_id"):
        if album in albums and image in images:
            albums[album]["images"].append(images[image]["id"])
    return manifest("spektralab", meta.get("name") or name, images, albums, [])


def read_capture(db, name):
    dirs = {}
    for key, relative, mac, rel, win in db.rows("zpathlocation"):
        dirs[key] = path_hint("" if relative else (mac or win or "/"), (rel or "").lstrip("/"))
    images = {}
    for key, uuid, file, loc, trashed in db.rows("zimage", "z_pk"):
        if uuid and not trashed:
            images[key] = new_image(uuid, file, path_hint(dirs.get(loc), file))
    layers = {}
    for key, crop, rotation, flip, aspect in db.rows("zvariantlayer"):
        layers[key] = {k: v for k, v in (("crop", crop), ("rotation", rotation), ("flip", flip), ("aspect_name", aspect))
                       if v is not None and v != ""}
    labels = {}
    for layer, rating, tag, words in db.rows("zvariantmetadata"):
        labels.setdefault(layer, (rating, tag or None, words))
    for key, uuid, image, pos, combined, adjust in db.rows("zvariant", "zimage,zindex,z_pk"):
        if image in images and uuid:
            layer = adjust if combined is None else combined
            rating, tag, words = labels.get(layer, (None, None, None))
            add_variant(images[image], uuid, len(images[image]["variants"])+1, rating, tag, geometry=layers.get(layer))
            if isinstance(words, str):
                images[image]["variants"][-1]["keywords"] = list(dict.fromkeys(w.strip() for w in re.split(r"[,;\n]", words) if w.strip()))
    entity = dict(db.rows("zentities"))
    tree = [r for r in db.rows("zcollection", "z_pk") if entity.get(r[1]) in
            ("AlbumCollection", "VariantCollection", "ProjectCollection", "VirtualFolderCollection", "SessionFolderCollection", "CatalogFolderCollection")]
    ids = {r[0]: row_id(r[2] or f"c1-collection-{r[0]}") for r in tree}
    albums = {key: dict(id=ids[key], name=label, images=[], **({"parent":ids[parent]} if parent in ids else {}))
              for key, _, _, label, parent in tree}
    for key, album, image in db.rows("zimageincollection", "z_pk"):
        if album in albums and image in images:
            albums[album]["images"].append(images[image]["id"])
    warnings = ["Capture One adjustments are stored by Capture One. Recorded crop, rotation and flip values are retained as metadata."]
    if name.lower().endswith(".cosessiondb"):
        warnings.append("Only photographs indexed in this session database are included. External session folders and .cos sidecars require separate access.")
    return manifest("capture-one", name, images, albums, warnings)


def read_history(db):
    frames = {str(frame).lower(): {"cursor": cursor, "earlier": bool(earlier), "steps": []}
              for frame, cursor, earlier in db.rows("history_frame")}
    for frame, seq, at, label, compressed in db.rows("history_step", "frame,seq"):
        history = frames.get(str(frame).lower())
        if not history or not isinstance(compressed, bytes):
            raise invalid("Invalid edit history step.")
        for window in (-15, 15):
            decoder = zlib.decompressobj(window)
            try:
                data = decoder.decompress(compressed, min(4 * 1024**2, MAX_MANIFEST - db.bytes) + 1)
            except zlib.error:
                continue
            if not decoder.eof or decoder.unused_data or len(data) > 4 * 1024**2:
                raise invalid("The edit history step is incomplete or too large.")
            break
        else:
            raise invalid("Could not decode the edit history.")
        db.bytes += len(data)
        if db.bytes > MAX_MANIFEST:
            raise Failure(413, "catalog_too_large", "The edit history exceeds the manifest limit.")
        history["steps"].append({"seq": seq, "time": at, "label": parse_json(label), "revision": parse_json(data)})
    return {"history": frames}


def read_library_json(path, name):
    if path.stat().st_size > MAX_MANIFEST:
        raise Failure(413, "catalog_too_large", "The library exceeds the import manifest limit.")
    doc = parse_json(path.read_bytes())
    if not isinstance(doc, dict) or doc.get("schemaVersion") != 1 or not isinstance(doc.get("frames"), list):
        raise invalid("Choose a SpektraLab library.json with schemaVersion 1.")
    images = {}
    composites = []
    for frame in doc["frames"]:
        if not isinstance(frame, dict):
            raise invalid("The library contains an invalid frame.")
        if isinstance(frame.get("edit"), dict):
            if frame.get("developed"):
                frame["edit"].setdefault("state", {"processed": {}})
            for key in ("cameraCropRead", "cameraCropReadVersion"):
                if key in frame:
                    frame["edit"][key] = frame[key]
        if frame.get("double") or frame.get("pair"):
            composites.append({key: frame[key] for key in ("id", "fileName", "pair", "double", "edit", "isFavourite") if key in frame})
            continue
        ref = frame.get("picture") or frame.get("originalPicture") or {}
        # A developed photo may have a separate original. Match the photo's own
        # filename before falling back to its primary picture reference.
        for candidate in (frame.get("originalPicture"), frame.get("picture")):
            if isinstance(candidate, dict) and any(isinstance(v, dict) and isinstance(v.get("_0"), str)
                    and unquote(v["_0"]).replace("\\", "/").split("/")[-1] == frame.get("fileName") for v in candidate.values()):
                ref = candidate
                break
        path = ""
        for key in ("absolute", "relative", "sample"):
            part = ref.get(key) or {}
            if isinstance(part, dict) and isinstance(part.get("_0"), str):
                path = part["_0"]
                if key == "absolute" and path.startswith("file:"):
                    path = unquote(urlsplit(path).path)
                break
        file = frame["fileName"]
        uuid = row_id(frame["id"])
        image = images.setdefault(path or uuid, new_image(uuid, file, path or file))
        size = frame.get("originalSize") if isinstance(frame.get("originalSize"), dict) else {}
        info = image.setdefault("info", {})
        for key in ("width", "height"):
            if type(size.get(key)) is int and size[key] > 0:
                info[key] = size[key]
        if isinstance(frame.get("camera"), str):
            info["model"] = frame["camera"]
        for source, key in (("captureDate", "captured"), ("importedAt", "imported")):
            stamp = frame.get(source)
            if isinstance(stamp, str):
                try:
                    info[key] = datetime.datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp()
                except (ValueError, OverflowError, OSError):
                    pass
        add_variant(image, frame.get("variant") or uuid, len(image["variants"])+1, None, None, frame.get("edit"))
        image["variants"][-1].update(frameId=uuid, favourite=frame.get("isFavourite") is True)
        image["favourite"] = image.get("favourite", False) or frame.get("isFavourite") is True
    result = manifest("spektralab", name, images, {}, [])
    result["composites"] = composites
    return result


def import_catalog(workspace, request):
    name = request.get("name")
    if not isinstance(name, str) or not name or len(name) > 512 or any(c in name for c in "/\\\x00"):
        raise invalid("Choose a catalog database file.")
    ext = Path(name).suffix.lower()
    if ext not in {".spkdb", ".spksession", ".cocatalogdb", ".cosessiondb"} and name.lower() not in ("library.json", "history.sqlite"):
        raise invalid("Choose Library.spkdb, a SpektraLab session, a Capture One database or library.json.")
    db_id = request.get("database")
    wal_id = request.get("wal")
    if not isinstance(db_id, str) or (wal_id is not None and (not isinstance(wal_id, str) or wal_id == db_id)):
        raise invalid("Select separately uploaded database and journal files.")
    with tempfile.TemporaryDirectory(dir=workspace.root) as scratch:
        path = Path(scratch) / "catalog"
        with workspace.lock:
            files = [(db_id, path)]
            if wal_id:
                files.append((wal_id, Path(scratch) / "catalog-wal"))
            sources = [(workspace.get_blob(k), dest, k) for k, dest in files]
            if sum(file.stat().st_size for file, _, _ in sources) > MAX_DATABASE:
                raise Failure(413, "catalog_too_large", "The catalog and its journal exceed 512 MiB.")
            for file, dest, k in sources:
                file.rename(dest)
                del workspace.blobs[k]
        try:
            if name.lower() == "library.json":
                return read_library_json(path, name)
            with path.open("rb") as f:
                if f.read(16) != b"SQLite format 3\x00":
                    raise invalid("The selected file is not a SQLite catalog.")
            if wal_id:
                with (Path(scratch) / "catalog-wal").open("rb") as f:
                    if f.read(4) not in (b"\x37\x7f\x06\x82", b"\x37\x7f\x06\x83"):
                        raise invalid("The selected journal is not a SQLite write-ahead log.")
            uri = path.as_uri() + ("?mode=ro" if wal_id else "?mode=ro&immutable=1")
            with contextlib.closing(sqlite3.connect(uri, uri=True, timeout=1)) as conn:
                if name.lower() == "history.sqlite":
                    if conn.execute("PRAGMA user_version").fetchone()[0] not in (1, 2):
                        raise invalid("This history database version is unsupported.")
                    return read_history(Snapshot(conn))
                db = Snapshot(conn)
                return read_spektra(db, name, request.get("includeTrash") is True) if ext in (".spkdb", ".spksession") else read_capture(db, name)
        except (sqlite3.Error, ValueError, TypeError, KeyError, AttributeError, RecursionError) as exc:
            raise invalid("This catalog is damaged or its schema is unsupported.") from exc

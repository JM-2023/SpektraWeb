"""Exercise uploads and read-only catalog import against the public HTTP entry point."""

import argparse
import hashlib
import json
import sqlite3
import tempfile
import zlib
import threading
from http.client import HTTPConnection
from pathlib import Path

from server import Handler, Server

# The columns queried here are from spklib's library.cpp and the 16.8 schema
# fixture published with SpektraLab_library v0.4.0. Checks below cover null
# metadata, overrides, combined vs. adjustment layers and album membership.
SPK = """
CREATE TABLE meta(key TEXT, value TEXT);
INSERT INTO meta VALUES('name','Test roll');
CREATE TABLE path_location(id INTEGER PRIMARY KEY,base TEXT,root TEXT,path TEXT,relinked_dir TEXT);
INSERT INTO path_location VALUES(1,'absolute','/Volumes/Studio ','Photos',NULL);
CREATE TABLE image(id INTEGER PRIMARY KEY,uuid TEXT,location_id INTEGER,file_name TEXT,origin_state TEXT,origin_trashed INT);
INSERT INTO image VALUES(1,'image-1',1,'portrait.tif','present',0),(2,'trash',1,'deleted.jpg','present',1);
CREATE TABLE variant(id INTEGER PRIMARY KEY,uuid TEXT,image_id INT,position INT,rating INT,origin_rating INT,color_tag INT,origin_color_tag INT);
INSERT INTO variant VALUES(2,'variant-2',1,4,0,4,6,2),(1,'variant-1',1,1,NULL,5,NULL,7);
CREATE TABLE edit(variant_id INT,json TEXT);
INSERT INTO edit VALUES(2,'{"params":{"filmStock":"kodak_portra_400"}}');
CREATE TABLE variant_keyword(variant_id INTEGER,keyword TEXT);
INSERT INTO variant_keyword VALUES(1,'Street'),(2,'Landscape');
CREATE TABLE collection(id INTEGER PRIMARY KEY,uuid TEXT,kind TEXT,name TEXT,parent_id INTEGER);
INSERT INTO collection VALUES(1,'album-1','album','Portraits',3),(2,'smart','smart_album','Rated',NULL),(3,'group','group','Nested',NULL);
CREATE TABLE collection_image(collection_id INT,image_id INT,position INT);
INSERT INTO collection_image VALUES(1,1,1),(1,2,2);
"""
C1 = """
CREATE TABLE ZENTITIES(Z_ENT INTEGER, ZNAME TEXT);
INSERT INTO ZENTITIES VALUES(12,'AlbumCollection'),(13,'CatalogAllImagesCollection');
CREATE TABLE ZPATHLOCATION(Z_PK INTEGER PRIMARY KEY, ZISRELATIVE INT,ZMACROOT TEXT,ZRELATIVEPATH TEXT);
INSERT INTO ZPATHLOCATION VALUES(1,1,'','/Originals/2025/01/02/100');
CREATE TABLE ZIMAGE(Z_PK INTEGER PRIMARY KEY,ZIMAGEUUID TEXT,ZIMAGEFILENAME TEXT,ZIMAGELOCATION INT,ZISTRASHED INT);
INSERT INTO ZIMAGE VALUES(1,'image-1','portrait.tif',1,0),(2,'trash','deleted.jpg',1,1);
CREATE TABLE ZVARIANT(Z_PK INTEGER PRIMARY KEY,ZVARIANTUUID TEXT,ZIMAGE INT,ZINDEX INT,ZCOMBINEDSETTINGS INT,ZADJUSTMENTLAYER INT);
INSERT INTO ZVARIANT VALUES(2,'variant-2',1,4,NULL,4),(1,'variant-1',1,1,5,4);
CREATE TABLE ZVARIANTLAYER(Z_PK INTEGER PRIMARY KEY,ZCROP TEXT,ZROTATION REAL,ZFLIP INTEGER);
INSERT INTO ZVARIANTLAYER VALUES(4,NULL,0,0),(5,'crop',2.5,1);
CREATE TABLE ZVARIANTMETADATA(ZLAYER INT,ZBASIC_RATING INT,ZCOLOR_TAG_INDEX INT);
INSERT INTO ZVARIANTMETADATA VALUES(5,5,7),(4,2,6);
CREATE TABLE ZCOLLECTION(Z_PK INTEGER PRIMARY KEY,Z_ENT INT,ZNAME TEXT);
INSERT INTO ZCOLLECTION VALUES(1,12,'Portraits'),(2,13,'All Images');
CREATE TABLE ZIMAGEINCOLLECTION(Z_PK INTEGER PRIMARY KEY,ZCOLLECTION INT,ZIMAGE INT);
INSERT INTO ZIMAGEINCOLLECTION VALUES(3,1,1),(4,1,2),(5,2,1);
"""


def run(folder, port):
    token = ""
    def http(method, route, data=b"", expected=200):
        conn = HTTPConnection("127.0.0.1", port)
        try:
            conn.request(method, route, data, {"Authorization": "Bearer " + token})
            response = conn.getresponse()
            body = json.loads(response.read())
            assert response.status == expected, body
            return body
        finally:
            conn.close()

    def catalog(path, wal=None, status=200, name=None):
        def upload(file):
            return http("POST", "/api/blob?offset=0", file.read_bytes(), 201)["id"]
        req = {"database": upload(path), "name": name or path.name}
        if wal:
            req["wal"] = upload(wal)
        return http("POST", "/api/catalog", json.dumps(req), status)

    token = http("POST", "/api/session", expected=201)["token"]
    try:
        for name, ddl in (("Library.spkdb", SPK), ("Capture.cocatalogdb", C1)):
            path = folder / name
            with sqlite3.connect(path) as db:
                db.executescript(ddl)
            db.close()
            before = hashlib.sha256(path.read_bytes()).digest()
            data = catalog(path)
            assert hashlib.sha256(path.read_bytes()).digest() == before
            image, = data["images"]
            assert image["name"] == "portrait.tif" and image["rating"] == 5 and image["color"] == 7
            first, second = image["variants"]
            assert first["id"] == "variant-1" and second["id"] == "variant-2" and second["color"] == 6
            assert data["albums"][0]["images"] == ["image-1"]
            if name.endswith(".spkdb"):
                assert first["keywords"] == ["Street"] and second["keywords"] == ["Landscape"]
                assert data["albums"][0]["parent"] == "group"
                assert data["name"] == "Test roll" and image["path"] == "/Volumes/Studio /Photos/portrait.tif"
                assert second["rating"] == 0 and second["edit"]["params"]["filmStock"] == "kodak_portra_400"
                with sqlite3.connect(path) as writer:
                    writer.execute("PRAGMA journal_mode=WAL")
                    writer.execute("UPDATE meta SET value='WAL snapshot' WHERE key='name'")
                    writer.commit()
                    assert catalog(path, Path(str(path) + "-wal"))["name"] == "WAL snapshot"
                writer.close()
            else:
                assert image["path"] == "Originals/2025/01/02/100/portrait.tif"
                assert first["geometry"]["rotation"] == 2.5 and second["rating"] == 2
                assert len(catalog(path, name="shoot.cosessiondb")["warnings"]) == 2
        path = folder / "library.json"
        path.write_text(json.dumps({"schemaVersion": 1, "frames": [
            {"id": "frame-1", "fileName": "A B.jpg", "originalPicture": {"absolute": {"_0": "file:///Users/example/A%20B.jpg"}},
             "isFavourite": True, "edit": {"settings": {"grain": 1}}}]}))
        image, = catalog(path)["images"]
        assert image["path"] == "/Users/example/A B.jpg" and image["favourite"] and image["variants"][0]["edit"]
        history = folder / "history.sqlite"
        with sqlite3.connect(history) as conn:
            conn.executescript("""PRAGMA user_version=2;
                CREATE TABLE history_frame(frame TEXT,cursor INT,earlier INT);
                INSERT INTO history_frame VALUES('ID',11,1);
                CREATE TABLE history_step(frame TEXT,seq INT,at REAL,label TEXT,state BLOB);""")
            for seq in (10, 11, 12):
                record = json.dumps({"edit":{"schemaVersion":5, "params":{"exposureEV":seq-11}}}).encode()
                codec = zlib.compressobj(wbits=-15)
                conn.execute("INSERT INTO history_step VALUES('ID',?,?,?,?)",
                             (seq, 1700000000+seq, '{"key":"Exposure"}', codec.compress(record)+codec.flush()))
        timeline = catalog(history)["history"]["id"]
        assert timeline["cursor"] == 11 and timeline["earlier"]
        assert [s["revision"]["edit"]["params"]["exposureEV"] for s in timeline["steps"]] == [-1,0,1]
        unsafe = folder / "Bad.spkdb"
        with sqlite3.connect(unsafe) as db:
            db.execute("CREATE VIEW meta AS SELECT 'name' AS key,'wrong' AS value")
        db.close()
        assert catalog(unsafe, status=422)["error"]["code"] == "invalid_catalog"
        print("Catalog HTTP checks passed: SpektraLab, Capture One, desktop JSON, read-only snapshots, WAL, variants, color tags and albums.")
    finally:
        http("DELETE", "/api/session")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixtures", type=Path, help="Keep generated database fixtures for browser import testing.")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp, Server(("127.0.0.1", 0), Handler) as server:
        folder = args.fixtures or Path(tmp)
        folder.mkdir(parents=True, exist_ok=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            run(folder, server.server_port)
        finally:
            server.shutdown()

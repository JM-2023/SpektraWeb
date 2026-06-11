"""One browser workspace owns its native engine, inputs, results, and upload fragments."""

import hashlib
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
from collections import deque
from contextlib import ExitStack
from concurrent.futures import Future
from pathlib import Path

from export_metadata import attach_metadata
from heif_input import has_iso_gain
from hdr_jpeg import attach_gain
from hdr_heif import attach_heif_gain
from native import Failure, NativeHost, MAX_BINARY, MAX_PIXELS

WRITERS = {"write_image", "export_image", "export_cube", "export_di"}
READERS = {"open", "probe", "thumbnail"}
METHODS = WRITERS | READERS | {
    "hello", "ping", "params_schema", "print_lut_catalog", "memory_report", "lenses",
    "scene_layers", "redecode", "close", "set_params", "get_params", "solve", "neutral_pick", "find_repairs", "render",
    "scene_latitude", "hdr_curve", "hdr_preview", "overscan_geometry", "preview_stock_lut", "cancel", "progress",
}
MAX_STORAGE = int(os.environ.get("SPEKTRA_WORKSPACE_BYTES", 4 * 1024**3))
MAX_OPEN = int(os.environ.get("SPEKTRA_OPEN_FRAMES", 8))


def identifier():
    return secrets.token_urlsafe(24)


def logical_path(value):
    if (not isinstance(value, str) or not value or len(value) > 2048
            or "\\" in value or any(ord(c) < 32 or ord(c) == 127 for c in value)
            or any(part in {"", ".", ".."} for part in value.lstrip("/").split("/"))
            or value.startswith("//")):
        raise Failure(400, "bad_request", "Invalid workspace filename.")
    return value


def basename(value):
    value = logical_path(value)
    if "/" in value or len(value.encode()) > 255:
        raise Failure(400, "bad_request", "Supply a filename without directory components.")
    return value


def bounded_pixels(width, height):
    if type(width) is not int or type(height) is not int or min(width, height) < 1:
        raise Failure(400, "bad_request", "The image has invalid dimensions.")
    if width * height > MAX_PIXELS:
        raise Failure(413, "image_too_large", f"The image exceeds the engine limit of {MAX_PIXELS:,} pixels.")


class Workspace:
    def __init__(self):
        self.directory = tempfile.TemporaryDirectory(prefix="spektra-web-")
        self.root = Path(self.directory.name)
        self.last_used = time.monotonic()
        self.leases = 0
        self.lock = threading.RLock()
        self.render_lock = threading.Lock()
        self.sources = {}
        self.decoded = {}
        self.session_sources = {}
        self.session_dependencies = {}
        self.working_limit = min(2 * 1024**3, MAX_STORAGE)
        self.outputs = {}
        self.staged_outputs = {}
        self.stage_started = {}
        self.blobs = {}
        self.probes = {}
        self.sessions = set()
        self.events = deque(maxlen=128)
        self.event_id = 0
        self.engine = None
        self.jobs = {}
        self.closed = False
        self.slots = threading.BoundedSemaphore(32)

    def native(self):
        with self.lock:
            if self.closed:
                raise Failure(401, "workspace_expired", "This workspace has closed.")
            if not self.engine:
                self.engine = NativeHost(os.environ.get("SPEKTRALAB_HOST_DIR", "/opt/spektralab"),
                                         self.root, self.add_event)
            return self.engine

    def add_event(self, event):
        with self.lock:
            self.event_id += 1
            self.events.append({**event, "seq": self.event_id})

    def events_after(self, after):
        with self.lock:
            return {"events": [e for e in self.events if e["seq"] > after], "next": self.event_id}

    def shutdown(self):
        with self.lock:
            self.closed = True
            engine = self.engine
        if engine:
            engine.close()
        for _, f in self.jobs.values():
            if f.done() and not f.exception():
                _, body, _ = f.result()
                if body:
                    body.close()
        self.directory.cleanup()

    def check_quota(self, additional=0, more_files=0):
        files = [*self.sources.values(), *self.decoded.values(), *self.outputs.values(), *self.blobs.values()]
        size = sum(p.stat().st_size for p in files if p.exists())
        if size + additional > MAX_STORAGE or len(files) + more_files > 4096:
            raise Failure(413, "workspace_full", "This workspace is full. Open a new workspace for the next roll.")

    def source(self, path):
        path = logical_path(path)
        with self.lock:
            if path not in self.sources:
                raise Failure(404, "not_found", "Import the source photograph in this workspace first.")
            return self.sources[path]

    def get_blob(self, key):
        if key not in self.blobs:
            raise Failure(404, "not_found", "The upload fragment was not found in this workspace.")
        return self.blobs[key]

    def append_blob(self, key, offset, body, length):
        with self.lock:
            self.check_quota(length, int(not key))
            if not key:
                if offset != 0:
                    raise Failure(409, "offset_mismatch", "Begin the upload at byte zero.")
                key = identifier()
                path = self.root / ("blob-" + key)
                path.touch()
                self.blobs[key] = path
            path = self.get_blob(key)
            if path.stat().st_size != offset:
                raise Failure(409, "offset_mismatch", "The upload offset differs from the received file size.")
            if offset + length > MAX_BINARY:
                raise Failure(413, "too_large", "The file exceeds the maximum upload size.")
            with path.open("ab") as out:
                try:
                    shutil.copyfileobj(body, out)
                except BaseException:
                    out.truncate(offset)
                    raise
            return {"id": key, "offset": offset + length}

    def upload(self, name, logical, blob, body, length):
        name = basename(name)
        path = logical_path(logical or "/imports/" + identifier() + "/" + name)
        if path.rsplit("/", 1)[-1] != name:
            raise Failure(400, "bad_request", "The path and filename must refer to the same image.")
        with self.lock:
            if path in self.sources or path in self.outputs:
                raise Failure(409, "exists", "A file with this path already exists in this workspace.")
            self.check_quota(0 if blob else length, 0 if blob else 1)
            suffix = Path(name).suffix.lower()
            if not re.fullmatch(r"\.[a-z0-9]{1,12}", suffix):
                suffix = ".image"
            dest = self.root / ("image-" + identifier() + suffix)
            if blob:
                self.get_blob(blob).rename(dest)
                del self.blobs[blob]
            else:
                try:
                    with dest.open("xb") as out:
                        shutil.copyfileobj(body, out)
                except BaseException:
                    dest.unlink(missing_ok=True)
                    raise
            self.sources[path] = dest
            return {"path": path, "name": name, "size": dest.stat().st_size}

    def export_stage(self, request):
        with self.lock:
            action = request.get("action")
            if action == "begin":
                target = logical_path(request.get("target"))
                if not target.startswith("/exports/") or target.startswith("/exports/.pending-") or target in self.sources:
                    raise Failure(400, "bad_request", "Invalid export target.")
                if len(self.staged_outputs) >= 32:
                    raise Failure(429, "busy", "Too many pending exports.")
                if any(t == target for t, _ in self.staged_outputs.values()):
                    raise Failure(409, "exists", "An export is writing that name.")
                overwrite = request.get("overwrite") is True
                if target in self.outputs and not overwrite:
                    raise Failure(409, "exists", "The export already exists.")
                stage = "/exports/.pending-" + identifier()
                self.staged_outputs[stage] = (target, overwrite)
                self.stage_started[stage] = time.monotonic()
                return {"stage": stage}
            stage = request.get("stage")
            if not isinstance(stage, str) or stage not in self.staged_outputs:
                if action == "discard":
                    return {}
                raise Failure(404, "not_found", "The export is no longer pending.")
            target, overwrite = self.staged_outputs[stage]
            file = self.outputs.get(stage)
            if action == "commit":
                if not file:
                    raise Failure(409, "busy", "The export has not been encoded.")
                if target in self.outputs and not overwrite:
                    raise Failure(409, "exists", "The export already exists.")
                dest = self.root / ("out-" + hashlib.sha256(target.encode()).hexdigest())
                file.replace(dest)
                self.outputs[target] = dest
            elif action == "discard":
                if file:
                    file.unlink(missing_ok=True)
            else:
                raise Failure(400, "bad_request", "Unknown export operation.")
            self.outputs.pop(stage, None)
            del self.staged_outputs[stage]
            self.stage_started.pop(stage, None)
            return {}

    def working_storage(self, limit=None, clear=False):
        with self.render_lock, self.lock:
            if limit is not None:
                if type(limit) is not int or limit not in (2, 5, 10, 20, 50):
                    raise Failure(400, "bad_request", "Invalid working copy budget.")
                self.working_limit = min(limit * 1024**3, MAX_STORAGE)
            self.trim_working(0 if clear else self.working_limit)
            return {"bytes": sum(f.stat().st_size for f in self.decoded.values()),
                    "limit": self.working_limit, "workspace_limit": MAX_STORAGE}

    def trim_working(self, limit, extra_pins=()):
        # Engine sessions keep the path for redecode, including the other negative.
        pinned = set(extra_pins)
        for paths in self.session_dependencies.values():
            pinned.update(paths)
        sizes = {p: f.stat().st_size for p, f in self.decoded.items()}
        used = sum(sizes.values())
        for path, size in sizes.items():
            if used <= limit:
                break
            if path not in pinned:
                self.decoded.pop(path).unlink(missing_ok=True)
                used -= size

    def prepare_source(self, path, pinned=()):
        actual = self.source(path)
        source_gain = False
        source_kind = {"heic": "heif", "hif": "heif"}.get(actual.suffix[1:], actual.suffix[1:])
        if source_kind in {"heif", "avif", "webp"}:
            if path not in self.decoded:
                output = self.root / ("decoded-" + identifier() + ".png")
                try:
                    if source_kind == "webp":
                        from webp_input import decode_webp
                        decode_webp(actual, output)
                    else:
                        source_gain = has_iso_gain(actual)
                        helper = Path(os.environ.get("SPEKTRALAB_HOST_DIR", "/opt/spektralab")) / "spektralab-heif-read"
                        if not helper.is_file():
                            raise Failure(503, "unsupported", "This host does not have the HEIF/AVIF decoder installed.")
                        result = subprocess.run([str(helper), str(actual), str(output)], stdout=subprocess.PIPE,
                                                stderr=subprocess.PIPE, timeout=240)
                        if result.returncode:
                            lines = result.stderr.decode("utf-8", "replace").splitlines()
                            raise Failure(422, "decode_failed", lines[-1][:500] if lines else "HEIF/AVIF decoding failed.")
                        source_gain = source_gain or b"gain-map" in result.stdout
                    with self.lock:
                        self.trim_working(max(0,self.working_limit-output.stat().st_size), pinned)
                        self.check_quota(output.stat().st_size, 1)
                        self.decoded[path] = output
                except BaseException:
                    output.unlink(missing_ok=True)
                    raise
            actual = self.decoded[path] = self.decoded.pop(path)
        if path not in self.probes:
            header, _, _ = self.native().call("probe", {"path": str(actual)})
            if not header["ok"]:
                error = header["error"]
                raise Failure(422, error["code"], error["message"].replace(str(actual), path))
            probe = header["result"]
            bounded_pixels(probe["width"], probe["height"])
            if path in self.decoded:
                probe["kind"] = source_kind
                if source_gain:
                    probe.setdefault("metadata", {})["source_hdr_gain_map"] = True
            if actual.suffix in {".dng",".3fr"}:
                from camera_crop import read_crop
                probe.setdefault("metadata", {})["camera_crop"] = read_crop(actual, probe["width"], probe["height"])
            self.probes[path] = probe
        return str(actual)

    def run(self, method, params, body, length):
        if method == "cancel" or method == "ping":
            return self.native().call(method, params)
        with self.render_lock, ExitStack() as cleanup:
            preview = method == "hdr_preview"
            if preview:
                method = "write_image"
                params = {**params,"format":"jpeg","path":"/exports/preview-"+identifier()+".jpg","export_metadata": False}
            logical = params.get("path")
            decode = params.get("decode")
            dependencies = {logical} if isinstance(logical, str) else set()
            if isinstance(decode, dict):
                for key in ("pair", "double"):
                    other = decode.get(key)
                    if isinstance(other, dict) and isinstance(other.get("second"), str):
                        dependencies.add(other["second"])
            metadata_source = None
            output_mark = None
            if method != "write_image" and "watermark_patch" in params:
                raise Failure(400, "bad_request", "Unexpected output watermark.")
            if method in READERS:
                params["path"] = self.prepare_source(logical,dependencies)
                if method == "probe":
                    if params.get("lens_metadata") is True:
                        metadata = self.probes[logical].setdefault("metadata", {})
                        if not metadata.get("lens_metadata_read"):
                            from export_metadata import lens_metadata
                            metadata.update(lens_metadata(self.source(logical)), lens_metadata_read=True)
                    return {"id": 0, "ok": True, "result": self.probes[logical]}, None, 0
            if method == "open" and len(self.sessions) >= MAX_OPEN:
                raise Failure(429, "too_many_frames", "Close another image before opening this one.")
            if method in {"open", "redecode"} and isinstance(params.get("decode"), dict):
                marks = params["decode"].get("base_marks")
                if marks is not None:
                    items = marks.get("items") if isinstance(marks, dict) else None
                    if not isinstance(items, list) or not 1 <= len(items) <= 4:
                        raise Failure(400, "bad_request", "Expected one to four base watermarks.")
                    for item in items:
                        if not isinstance(item, dict) or not isinstance(item.get("blob"), str):
                            raise Failure(400, "bad_request", "Expected a workspace watermark upload.")
                        file = self.get_blob(item.pop("blob"))
                        if file.stat().st_size > 50 * 1024**2:
                            raise Failure(413, "bad_request", "This watermark is too large.")
                        with file.open("rb") as png:
                            hdr = png.read(24)
                        if len(hdr) < 24 or hdr[:8] != b"\x89PNG\r\n\x1a\n" or not all(0 < int.from_bytes(hdr[i:i+4],"big") <= 8192 for i in (16,20)):
                            raise Failure(400, "bad_request", "Expected a PNG watermark up to 8192 pixels.")
                        item["path"] = str(file)
                for kind in ("pair", "double"):
                    second = params["decode"].get(kind)
                    if isinstance(second, dict):
                        second["second"] = self.prepare_source(second.get("second"),dependencies)
            if method == "thumbnail":
                edge = params.get("long_edge", 256)
                if type(edge) is not int or not 1 <= edge <= 8192:
                    raise Failure(400, "bad_request", "Thumbnail long edge must be between 1 and 8192 pixels.")
            hdr_session = params.pop("hdr_session", None) if method == "write_image" else None
            if hdr_session is not None and (not isinstance(hdr_session, str) or hdr_session not in self.sessions or params.get("format") not in {"jpeg","heif"}):
                raise Failure(400, "bad_request", "An HDR gain map requires an open film session in this workspace.")
            if method in WRITERS:
                logical = logical_path(logical)
                if logical.startswith("/exports/.pending-") and logical not in self.staged_outputs:
                    raise Failure(409, "cancelled", "Export cancelled.")
                if logical in self.sources:
                    raise Failure(409, "exists", "Choose a different name to preserve the source photograph.")
                if method == "write_image":
                    bounded_pixels(params.get("width"), params.get("height"))
                    mark = params.get("watermark_patch")
                    if mark is not None:
                        if not isinstance(mark, dict) or not isinstance(mark.get("blob"), str):
                            raise Failure(400, "bad_request", "Expected a watermark patch in this workspace.")
                        if any(type(mark.get(k)) is not int for k in ("x","y","width","height")):
                            raise Failure(400, "bad_request", "Invalid watermark rectangle.")
                        bounded_pixels(mark["width"],mark["height"])
                        if mark["x"] < 0 or mark["y"] < 0 or mark["x"]+mark["width"]>params["width"] or mark["y"]+mark["height"]>params["height"]:
                            raise Failure(400, "bad_request", "Watermark rectangle exceeds the page.")
                        key = mark.pop("blob")
                        file = self.get_blob(key)
                        with file.open("rb") as png:
                            hdr = png.read(24)
                        if (len(hdr)!=24 or hdr[:8]!=b"\x89PNG\r\n\x1a\n" or int.from_bytes(hdr[16:20],"big")!=mark["width"]
                                or int.from_bytes(hdr[20:24],"big")!=mark["height"]):
                            raise Failure(400, "bad_request", "Watermark PNG dimensions do not match the rectangle.")
                        mark["path"] = str(file)
                        output_mark = key
                    pixel_format = params.get("source_format", "rgba16")
                    if pixel_format not in ("rgba16", "rgbf32"):
                        raise Failure(400, "bad_request", "Unknown source pixel format.")
                    stride = 12 if pixel_format == "rgbf32" else 8
                    if length != params["width"] * params["height"] * stride:
                        raise Failure(400, "bad_request", "Pixel data does not match the image dimensions.")
                    if params.get("source_path"):
                        metadata_source = self.source(params["source_path"])
                        params["source_path"] = self.prepare_source(params["source_path"])
                digest = hashlib.sha256(logical.encode()).hexdigest()
                destination = self.root / ("out-" + digest)
                candidate = self.root / ("encoding-" + identifier())
                with self.lock:
                    if logical in self.outputs and not params.get("overwrite"):
                        raise Failure(409, "io_error", "The export already exists. Choose another filename.")
                    self.check_quota(more_files=int(logical not in self.outputs))
                params["path"] = str(candidate)
            if output_mark:
                def release_mark():
                    with self.lock:
                        file = self.blobs.pop(output_mark, None)
                        if file:
                            file.unlink(missing_ok=True)
                cleanup.callback(release_mark)
            if method in {"write_image", "export_image"} and params.get("format") == "heif":
                header, pixels, pixel_bytes = self.heif(method, params, body, length)
            else:
                header, pixels, pixel_bytes = self.native().call(method, params, body, length)
            if header["ok"]:
                result = header["result"]
                if method in {"open", "redecode"}:
                    sid = result["session"]
                    source = logical if method == "open" else self.session_sources.get(sid)
                    self.session_dependencies[sid] = dependencies | ({source} if source else set())
                if method == "open":
                    self.sessions.add(result["session"])
                    self.session_sources[result["session"]] = logical
                    metadata = self.probes[logical].get("metadata", {})
                    if "camera_crop" in metadata:
                        result.setdefault("metadata", {})["camera_crop"] = metadata["camera_crop"]
                    if metadata.get("source_hdr_gain_map"):
                        result.setdefault("metadata", {})["source_hdr_gain_map"] = True
                elif method == "close":
                    self.sessions.discard(params.get("session"))
                    self.session_sources.pop(params.get("session"), None)
                    self.session_dependencies.pop(params.get("session"), None)
                    with self.lock:
                        self.trim_working(self.working_limit)
                elif method == "hello":
                    result.pop("resources_dir", None)
                    result["methods"] = [m for m in result.get("methods", []) if m in METHODS]
                if method in {"open", "redecode"} and self.session_sources.get(result["session"]) in self.decoded:
                    result["kind"] = self.probes[self.session_sources[result["session"]]]["kind"]
                if method in {"open", "redecode"} and isinstance(result.get("pair"), dict):
                    pair = result["pair"]
                    with self.lock:
                        for path, native in self.sources.items():
                            if pair.get("second") == str(self.decoded.get(path, native)):
                                pair["second"] = path
                                break
                if method in WRITERS:
                    try:
                        if method == "write_image" and params.get("export_metadata") is True:
                            attach_metadata(candidate, metadata_source, params.get("format"), params.get("resolution_ppi"))
                            result["bytes"] = candidate.stat().st_size
                        if hdr_session is not None:
                            # Compute the map on the final crop and adjustments. ExifTool must finish before MPF offsets exist.
                            body.seek(0)
                            request = {"session": hdr_session, "width": params["width"], "height": params["height"],
                                       "color_space": params.get("source_color_space", params["color_space"]),
                                       "source_format":params.get("source_format","rgba16"),
                                       "target_color_space":params["color_space"],
                                       "headroom": params.get("hdr_headroom", 4), "slide": params.get("hdr_slide") is True,
                                       "preview": preview, "histogram": preview, "crop":params.get("hdr_crop"), "watermark_patch":params.get("watermark_patch")}
                            gain, encoded, _ = self.native().call("hdr_gain", request, body, length)
                            if gain["ok"] and encoded:
                                with encoded:
                                    top = gain["result"]["top"]
                                    if preview:
                                        for key in ("histogram", "histogram_stops", "sdr_white_crossing", "gain_map_layout", "top"):
                                            if key in gain["result"]:
                                                result[key] = gain["result"][key]
                                    if params["format"] == "heif":
                                        attach_heif_gain(candidate, encoded.read(), top, params["width"], params["height"])
                                        result["hdr"] = "ISO HDR HEIF"
                                    else:
                                        attach_gain(candidate, encoded.read(), top, camera_style=gain["result"]["gain_map_layout"] == "camera")
                                        result["hdr"] = "Ultra HDR JPEG"
                                result["bytes"] = candidate.stat().st_size
                            else:
                                result["hdr_why"] = gain.get("result", {}).get("why") or gain.get("error", {}).get("message", "No session gain curve.")
                        if preview:
                            result.pop("path",None)
                            return header,candidate.open("rb"),candidate.stat().st_size
                        with self.lock:
                            if logical.startswith("/exports/.pending-") and logical not in self.staged_outputs:
                                raise Failure(409, "cancelled", "Export cancelled.")
                            if any(t == logical for t, _ in self.staged_outputs.values()):
                                raise Failure(409, "exists", "An export is writing that name.")
                            previous = destination.stat().st_size if destination.exists() else 0
                            self.check_quota(candidate.stat().st_size - previous, int(logical not in self.outputs))
                            candidate.replace(destination)
                            self.outputs[logical] = destination
                    finally:
                        candidate.unlink(missing_ok=True)
                    result["path"] = logical
            else:
                message = header["error"]["message"]
                if logical and isinstance(params.get("path"), str):
                    message = message.replace(params["path"], logical)
                header["error"]["message"] = message.replace(str(self.root) + "/", "")
            return header, pixels, pixel_bytes

    def heif(self, method, params, body, length):
        quality = params.get("quality", 92)
        if type(quality) is not int or not 1 <= quality <= 100:
            raise Failure(400, "bad_request", "HEIF quality must be an integer from 1 to 100.")
        helper = Path(os.environ.get("SPEKTRALAB_HOST_DIR", "/opt/spektralab")) / "spektralab-heif"
        if not helper.is_file():
            raise Failure(503, "unsupported", "This host does not have the HEIF encoder installed.")
        destination = Path(params["path"])
        temporary = self.root / ("print-" + identifier() + ".png")
        try:
            # Reuse native quantisation, colour management and rebuilt source EXIF.
            png_params = {**params, "format": "png", "path": str(temporary)}
            header, _, _ = self.native().call(method, png_params, body, length)
            if header["ok"]:
                with tempfile.TemporaryFile(dir=self.root) as log:
                    result = subprocess.run([str(helper), str(temporary), str(destination), str(quality)],
                                            stdout=subprocess.DEVNULL, stderr=log, timeout=600)
                    if result.returncode:
                        log.seek(max(0, log.tell() - 400))
                        message = log.read().decode("utf-8", "replace").strip().splitlines()
                        raise Failure(422, "encode_failed", message[-1] if message else "HEIF encoding failed.")
                header["result"]["bytes"] = destination.stat().st_size
                header["result"]["path"] = str(destination)
            return header, None, 0
        except subprocess.TimeoutExpired:
            destination.unlink(missing_ok=True)
            raise Failure(504, "timeout", "HEIF encoding exceeded its time limit.")
        except BaseException:
            destination.unlink(missing_ok=True)
            raise
        finally:
            temporary.unlink(missing_ok=True)

    def start_job(self, fn):
        with self.lock:
            self.trim_jobs()
            if len(self.jobs) >= 32:
                raise Failure(429, "busy", "Collect finished renders before starting more.")
            key, future = identifier(), Future()
            self.jobs[key] = time.monotonic(), future
        def run():
            try:
                future.set_result(fn())
            except Exception as exc:
                future.set_exception(exc)
            finally:
                with self.lock:
                    if key in self.jobs:
                        self.jobs[key] = time.monotonic(), future
        threading.Thread(target=run, daemon=True).start()
        return key

    def trim_jobs(self):
        # A closed tab may never send its discard. Never expire a running encoder.
        if not any(not f.done() for _, f in self.jobs.values()):
            for stage, started in list(self.stage_started.items()):
                if time.monotonic() - started > 3600:
                    self.export_stage({"action":"discard","stage":stage})
        threshold = time.monotonic() - 300
        for key, (when, future) in list(self.jobs.items()):
            if future.done() and when < threshold:
                del self.jobs[key]
                if not future.exception():
                    _, body, _ = future.result()
                    if body:
                        body.close()

"""HTTP bridge to the native SpektraLab host. Start with python3 server/server.py."""

import contextlib
import io
import json
import os
import re
import secrets
import shutil
import socket
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit

from catalog import import_catalog
from native import CHUNK, PREFIX, Failure, copy_exact, encoded, read_exact
from workspace import METHODS, Workspace, identifier

MIB = 1024**2
MAX_CHUNK = 16 * MIB
MAX_REQUEST = 96 * MIB
LEASE_SECONDS = int(os.environ.get("SPEKTRA_IDLE_SECONDS", 1800))
MAX_WORKSPACES = int(os.environ.get("SPEKTRA_WORKSPACES", 4))
JSON_LIMIT = MIB

workspace_lock = threading.Lock()
workspaces = {}


def expire():
    while True:
        time.sleep(30)
        with workspace_lock:
            deadline = time.monotonic() - LEASE_SECONDS
            expired = []
            for key, ws in list(workspaces.items()):
                with ws.lock:
                    ws.trim_jobs()
                    if ws.leases == 0 and ws.last_used <= deadline:
                        expired.append(workspaces.pop(key))
        for ws in expired:
            ws.shutdown()


@contextlib.contextmanager
def lease(ws):
    with workspace_lock:
        ws.leases += 1
    try:
        yield
    finally:
        with workspace_lock:
            ws.leases -= 1
            ws.last_used = time.monotonic()


def object_json(data):
    try:
        value = json.loads(data, parse_constant=lambda x: (_ for _ in ()).throw(ValueError(x)))
        if not isinstance(value, dict):
            raise ValueError()
        # Reject escaped unpaired surrogates or numbers outside the native JSON range.
        encoded(value)
        return value
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise Failure(400, "bad_request", "A JSON object with finite values is required.")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "SpektraWeb"
    sys_version = ""
    timeout = 180

    def log_message(self, fmt, *args):
        # Query strings hold file names and transient download IDs.
        pass

    def respond(self, status, kind, length, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Connection", "close")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.close_connection = True

    def send_json(self, status, data):
        body = encoded(data)
        self.respond(status, "application/json; charset=utf-8", len(body))
        self.wfile.write(body)

    def send_frame(self, frame):
        header, body, length = frame
        try:
            h = encoded(header)
            self.respond(200, "application/octet-stream", PREFIX.size + len(h) + length)
            self.wfile.write(PREFIX.pack(len(h), length))
            self.wfile.write(h)
            if length:
                copy_exact(body, self.wfile, length)
        finally:
            if body:
                body.close()

    def read_body(self, out, limit):
        transfer = self.headers.get("Transfer-Encoding", "").lower()
        sizes = self.headers.get_all("Content-Length", [])
        if transfer:
            if transfer != "chunked" or sizes:
                raise Failure(400, "bad_request", "Unsupported request framing.")
            total = 0
            while True:
                line = self.rfile.readline(128)
                if not re.fullmatch(rb"[0-9a-fA-F]{1,16}(?:;[^\r\n]*)?\r\n", line):
                    raise Failure(400, "bad_request", "Malformed upload chunk.")
                n = int(line.split(b";", 1)[0], 16)
                if not n:
                    # Browsers do not send trailers; refuse ambiguous framing.
                    if self.rfile.readline(8192) != b"\r\n":
                        raise Failure(400, "bad_request", "Upload trailers are unsupported.")
                    return total
                total += n
                if total > limit:
                    raise Failure(413, "too_large", "Split this upload into smaller chunks.")
                copy_exact(self.rfile, out, n)
                if read_exact(self.rfile, 2) != b"\r\n":
                    raise Failure(400, "bad_request", "Malformed upload chunk.")
        if len(sizes) > 1 or not re.fullmatch(r"[0-9]{1,16}", sizes[0] if sizes else "0"):
            raise Failure(400, "bad_request", "Invalid request length.")
        length = int(sizes[0]) if sizes else 0
        if length > limit:
            raise Failure(413, "too_large", "Split this upload into smaller chunks.")
        copy_exact(self.rfile, out, length)
        return length

    def handle_request(self):
        try:
            url = urlsplit(self.path)
            query = {k: v[-1] for k, v in parse_qs(url.query, keep_blank_values=True, max_num_fields=12).items()}
            if self.command == "GET" and url.path in {"/health", "/api/health"}:
                self.send_json(200, {"service": "SpektraWeb", "protocol": 1})
                return
            if self.command == "POST" and url.path == "/api/session":
                with workspace_lock:
                    if len(workspaces) >= MAX_WORKSPACES:
                        raise Failure(503, "busy", "The render container is handling other workspaces.")
                    token = secrets.token_urlsafe(32)
                    workspaces[token] = Workspace()
                self.send_json(201, {"token": token, "expiresIn": LEASE_SECONDS})
                return
            token = self.headers.get("Authorization", "").removeprefix("Bearer ")
            with workspace_lock:
                ws = workspaces.get(token)
                if not ws:
                    raise Failure(401, "workspace_expired", "The render workspace has expired. Reopen the photograph.")
                if self.command == "DELETE" and url.path == "/api/session":
                    if ws.leases:
                        raise Failure(409, "busy", "Wait for the current operation to finish.")
                    del workspaces[token]
                    closing = True
                else:
                    closing = False
                    ws.leases += 1
            if closing:
                ws.shutdown()
                self.send_json(200, {"closed": True})
                return
            try:
                self.dispatch(ws, url.path, query)
            finally:
                with workspace_lock:
                    ws.leases -= 1
                    ws.last_used = time.monotonic()
        except Failure as exc:
            self.send_json(exc.status, {"error": {"code": exc.code, "message": str(exc)}})
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except (ValueError, EOFError, socket.timeout):
            self.send_json(400, {"error": {"code": "bad_request", "message": "The request was incomplete or invalid."}})
        except Exception as exc:
            print("SpektraWeb request failed:", type(exc).__name__, file=sys.stderr, flush=True)
            self.send_json(500, {"error": {"code": "internal", "message": "The render service could not complete the request."}})

    do_GET = do_POST = do_DELETE = handle_request

    def dispatch(self, ws, route, q):
        if self.command == "GET":
            if route == "/api/storage":
                self.send_json(200, ws.working_storage())
            elif route == "/api/events":
                self.send_json(200, ws.events_after(int(q.get("after", 0))))
            elif route == "/api/exists":
                key = q.get("path")
                with ws.lock:
                    exists = key in ws.outputs or key in ws.sources
                self.send_json(200, {"exists": exists})
            elif route == "/api/job":
                key = q.get("id")
                with ws.lock:
                    if key not in ws.jobs:
                        raise Failure(404, "not_found", "This job is no longer available.")
                    _, future = ws.jobs[key]
                    if future.done():
                        del ws.jobs[key]
                        complete = True
                    else:
                        complete = False
                if complete:
                    self.send_frame(future.result())
                else:
                    self.send_json(202, {"id": key})
            elif route == "/api/download":
                key = q.get("path")
                with ws.lock:
                    if key not in ws.outputs:
                        raise Failure(404, "not_found", "The exported file was not found.")
                    file = ws.outputs[key].open("rb")
                with file:
                    name = key.rsplit("/", 1)[-1]
                    self.respond(200, "application/octet-stream", os.fstat(file.fileno()).st_size, {
                        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(name, safe=""),
                    })
                    shutil.copyfileobj(file, self.wfile, CHUNK)
            else:
                raise Failure(404, "not_found", "Unknown route.")
            return

        if self.command != "POST":
            raise Failure(405, "bad_request", "Unsupported method.")
        if route == "/api/drop-blob":
            with ws.lock:
                key = q.get("id")
                file = ws.blobs.pop(key, None)
                if file:
                    file.unlink(missing_ok=True)
            self.send_json(200, {})
            return
        if route == "/api/export-stage":
            incoming = io.BytesIO()
            self.read_body(incoming, JSON_LIMIT)
            self.send_json(200, ws.export_stage(object_json(incoming.getvalue())))
            return
        if route == "/api/storage":
            incoming = io.BytesIO()
            self.read_body(incoming, JSON_LIMIT)
            request = object_json(incoming.getvalue())
            self.send_json(200, ws.working_storage(request.get("limit_gb"),request.get("clear") is True))
            return
        if route == "/api/catalog":
            incoming = io.BytesIO()
            self.read_body(incoming, JSON_LIMIT)
            self.send_json(200, import_catalog(ws, object_json(incoming.getvalue())))
            return
        if route in {"/api/blob", "/api/files"}:
            with tempfile.SpooledTemporaryFile(max_size=MIB, dir=ws.root) as incoming:
                length = self.read_body(incoming, MAX_CHUNK if route == "/api/blob" else MAX_REQUEST)
                incoming.seek(0)
                if route == "/api/blob":
                    result = ws.append_blob(q.get("id"), int(q.get("offset", 0)), incoming, length)
                else:
                    result = ws.upload(q.get("name"), q.get("path"), q.get("blob"), incoming, length)
            self.send_json(201, result)
            return
        method = route.removeprefix("/api/host/")
        if not route.startswith("/api/host/") or method not in METHODS:
            raise Failure(404, "unsupported", "Unknown engine method.")
        self.rpc(ws, method, q)

    def rpc(self, ws, method, q):
        binary = self.headers.get_content_type() == "application/octet-stream"
        reader = tempfile.SpooledTemporaryFile(max_size=MIB, dir=ws.root)
        payload = reader
        owned_by_job = False
        if not ws.slots.acquire(blocking=False):
            reader.close()
            raise Failure(429, "busy", "The workspace request queue is full.")
        try:
            n = self.read_body(reader, MAX_REQUEST if binary else JSON_LIMIT)
            reader.seek(0)
            if binary:
                if n < PREFIX.size:
                    raise Failure(400, "bad_request", "Missing frame header.")
                h, length = PREFIX.unpack(read_exact(reader, PREFIX.size))
                if h > JSON_LIMIT or n != PREFIX.size + h + length:
                    raise Failure(400, "bad_request", "Invalid binary frame length.")
                header = object_json(read_exact(reader, h))
                params = header.get("params", {})
                if header.get("method", method) != method or not isinstance(params, dict):
                    raise Failure(400, "bad_request", "Invalid binary frame parameters.")
            else:
                params = object_json(reader.read() or b"{}")
                length = 0
            blob = q.get("blob")
            if blob:
                if binary or method not in {"write_image", "hdr_preview", "scene_layers"}:
                    raise Failure(400, "bad_request", "Unexpected binary upload.")
                with ws.lock:
                    source = ws.get_blob(blob)
                    payload = source.open("rb")
                    length = source.stat().st_size
                    source.unlink()
                    del ws.blobs[blob]
            if length and method not in {"write_image", "hdr_preview", "scene_layers"}:
                raise Failure(400, "bad_request", "This method does not accept binary data.")

            def run():
                try:
                    return ws.run(method, params, payload, length)
                finally:
                    if payload is not reader:
                        payload.close()
                    reader.close()
                    ws.slots.release()

            if q.get("async") == "1":
                # Keep the workspace alive between returning 202 and completing native work.
                keep = lease(ws)
                keep.__enter__()
                def background():
                    try:
                        return run()
                    finally:
                        keep.__exit__(None, None, None)
                try:
                    key = ws.start_job(background)
                except BaseException:
                    keep.__exit__(None, None, None)
                    raise
                owned_by_job = True
                self.send_json(202, {"id": key})
            else:
                owned_by_job = True
                self.send_frame(run())
        finally:
            if not owned_by_job:
                if payload is not reader:
                    payload.close()
                reader.close()
                ws.slots.release()


class Server(ThreadingHTTPServer):
    daemon_threads = True


if __name__ == "__main__":
    address = os.environ.get("BIND", "0.0.0.0"), int(os.environ.get("PORT", 8080))
    threading.Thread(target=expire, daemon=True).start()
    with Server(address, Handler) as server:
        print(f"SpektraWeb listening on {address[0]}:{address[1]}", flush=True)
        server.serve_forever()

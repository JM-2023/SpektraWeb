"""SpektraLab's native framed transport. Pixel payloads are streamed to disk."""

import json
import os
import struct
import subprocess
import tempfile
import threading
from concurrent.futures import Future, TimeoutError
from pathlib import Path

PREFIX = struct.Struct("<II")
CHUNK = 256 * 1024
MAX_PIXELS = 14204 * 10652  # The engine's own full-frame limit.
MAX_BINARY = 2 * 1024**3


class Failure(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code


def read_exact(source, length):
    data = source.read(length)
    if len(data) != length:
        raise EOFError("Incomplete frame")
    return data


def copy_exact(source, destination, length):
    while length:
        data = source.read(min(length, CHUNK))
        if not data:
            raise EOFError("Incomplete payload")
        destination.write(data)
        length -= len(data)


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


class NativeHost:
    def __init__(self, directory, scratch, on_event):
        self.on_event = on_event
        self.scratch = scratch
        self.lock = threading.Lock()
        self.write_lock = threading.Lock()
        self.pending = {}
        self.next_id = 0
        self.dead = False
        self.exit_reason = "The render engine stopped. Reopen the workspace to continue."
        directory = Path(directory).resolve()
        binary = directory / "spektralab-host"
        try:
            self.process = subprocess.Popen(
                [str(binary), "--resources", str(directory / "engine"), "--log-level", "error"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=scratch,
                env={**os.environ, "TMPDIR": str(scratch), "TEMP": str(scratch), "TMP": str(scratch)},
            )
        except OSError as exc:
            raise Failure(503, "host_unavailable", "The native SpektraLab host could not start. Check SPEKTRALAB_HOST_DIR.") from exc
        threading.Thread(target=self._receive, daemon=True).start()

    def _receive(self):
        try:
            source = self.process.stdout
            while True:
                h, p = PREFIX.unpack(read_exact(source, PREFIX.size))
                if h > 64 << 20 or p > MAX_BINARY:
                    raise ValueError("Native response exceeds protocol limit")
                header = json.loads(read_exact(source, h))
                body = None
                if p:
                    body = tempfile.TemporaryFile(dir=self.scratch)
                    try:
                        copy_exact(source, body, p)
                        body.seek(0)
                    except BaseException:
                        body.close()
                        raise
                if "event" in header:
                    self.on_event(header)
                    if body:
                        body.close()
                    continue
                with self.lock:
                    future = self.pending.pop(header["id"], None)
                if future:
                    future.set_result((header, body, p))
                elif body:
                    body.close()
        except (OSError, EOFError, ValueError, KeyError, struct.error):
            pass
        finally:
            self.close()

    def call(self, method, params, body=None, length=0):
        future = Future()
        with self.lock:
            if self.dead:
                raise Failure(503, "host_exited", self.exit_reason)
            self.next_id += 1
            request_id = self.next_id
            self.pending[request_id] = future
        header = encoded({"id": request_id, "method": method, "params": params})
        try:
            with self.write_lock:
                self.process.stdin.write(PREFIX.pack(len(header), length))
                self.process.stdin.write(header)
                if length:
                    copy_exact(body, self.process.stdin, length)
                self.process.stdin.flush()
            return future.result(timeout=1800)
        except TimeoutError:
            self.close()
            raise Failure(504, "timeout", "The native engine exceeded the 30 minute render limit.")
        except (OSError, ValueError, EOFError):
            self.close()
            raise Failure(503, "host_exited", self.exit_reason)

    def close(self):
        with self.lock:
            if self.dead:
                return
            self.dead = True
            pending = list(self.pending.values())
            self.pending.clear()
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait()
        for f in pending:
            f.set_exception(Failure(503, "host_exited", self.exit_reason))
        self.process.stdin.close()
        self.process.stdout.close()

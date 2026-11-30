"""Copy the app's own data off the app every night: the newest database backup, and the photos and files.

Goes in /Users/willmchugh/estimate-sender next to run_backup.py (copied there from the app's
scripts/office-mac/). The backup key comes from the Mac Keychain (service "oe-app-backup", account
"live"), put there by Will from Settings -> Your data -> Nightly backup key; it is never printed or
logged. The key can only download; it can't sign in or change anything in the app.

1. The newest good database backup (the app makes one every night after 2 AM) is saved into
   ~/Business Backups/<today>/app/ under the app's own file name (crewtavo-backup-....dump),
   checked for its size and that it really is a database backup. run_backup.py then copies the
   dated folder to Google Drive with the rest.
2. The photos and files (visit photos, proposal pictures, documents, receipts...) are kept as ONE
   rolling copy in ~/Business Backups/app-files/: each night only new or changed files are
   downloaded (by path, size and MD5), each one checked. Files deleted in the app are kept here.
   A first night with a lot to copy stops after --max-minutes and carries on the next night.

Run:  ~/.local/bin/uv run python app_backup.py [--out DIR] [--files-dir DIR] [--no-files] [--url URL]
Prints one JSON result: status ok / partial / no_key / error.
"""
import argparse
import concurrent.futures
import datetime as dt
import hashlib
import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from runlog import get_logger

log = get_logger()
BACKUP_ROOT = Path.home() / "Business Backups"
FILES_DIR = BACKUP_ROOT / "app-files"
MANIFEST = ".manifest.json"
APP_URL = os.environ.get("APP_URL", "https://crewtavo-live.up.railway.app")
KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT = "oe-app-backup", "live"
USER_AGENT = "oe-app-backup/1.0"
PARALLEL = 4
CHUNK = 1024 * 1024


def get_key() -> str | None:
    """The backup key from the Keychain, or None when there isn't one. Never printed.

    A key copied by selecting it with the mouse can bring a line break or space along. The Keychain
    then hands it back as hex instead of text, so that's turned back into text and trimmed.
    """
    r = subprocess.run(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"],
                       capture_output=True, text=True)
    value = r.stdout.strip()
    if value and len(value) % 2 == 0 and all(ch in "0123456789abcdefABCDEF" for ch in value):
        try:
            value = bytes.fromhex(value).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            pass
    value = value.strip()
    return value or None


def has_key() -> bool:
    """Whether the Keychain has a backup key (without reading it)."""
    r = subprocess.run(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT],
                       capture_output=True, text=True)
    return r.returncode == 0


def notify(message: str):
    subprocess.run(["osascript", "-e",
                    f'display notification {json.dumps(message)} with title "App backup" sound name "Basso"'])


class AppError(RuntimeError):
    def __init__(self, message: str, code: int = 0):
        super().__init__(message)
        self.code = code


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follows a redirect: Python would send the key along to wherever it pointed."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise AppError(f"the app answered {code}, sending us somewhere else ({newurl}); nothing was copied from there", code)


_opener = urllib.request.build_opener(_NoRedirect)


class App:
    def __init__(self, url: str, key: str):
        self.base = url.rstrip("/") + "/api/off-site"
        self._key = key

    def _open(self, path: str, timeout: int = 120):
        req = urllib.request.Request(self.base + path, headers={
            "Authorization": f"Bearer {self._key}", "Accept": "application/json, application/octet-stream",
            "User-Agent": USER_AGENT})
        try:
            return _opener.open(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            try:
                message = json.load(e).get("error", "")
            except ValueError:
                message = ""
            raise AppError(f"the app answered {e.code}: {message or e.reason}", e.code) from None

    def json(self, path: str) -> dict:
        with self._open(path) as r:
            return json.load(r)

    def save(self, path: str, dest: Path, timeout: int = 600) -> tuple[int, str, bytes]:
        """Streams a download into dest (via a .part file); returns its size, MD5 and first bytes."""
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_name(dest.name + ".part")
        md5 = hashlib.md5()
        size = 0
        head = b""
        try:
            with self._open(path, timeout) as r, open(part, "wb") as f:
                while chunk := r.read(CHUNK):
                    if len(head) < 8:
                        head += chunk[:8 - len(head)]
                    md5.update(chunk)
                    f.write(chunk)
                    size += len(chunk)
        except BaseException:
            part.unlink(missing_ok=True)
            raise
        return size, md5.hexdigest(), head


def _finish(dest: Path):
    dest.with_name(dest.name + ".part").replace(dest)


def _drop(dest: Path):
    dest.with_name(dest.name + ".part").unlink(missing_ok=True)


# ------------------------------------------------------------------------------------------------
# 1. The database backup
# ------------------------------------------------------------------------------------------------

def copy_backup(app: App, out: Path) -> dict:
    backups = app.json("/backups").get("backups") or []
    if not backups:
        raise AppError("the app has no good database backup yet")
    newest = backups[0]
    name = Path(newest["name"]).name  # the app's own file name, never a path
    expected = int(newest["bytes"])
    dest = out / name
    if dest.is_file() and dest.stat().st_size == expected:
        log.info("app_backup: %s already here (%s bytes)", name, expected)
        return {"name": name, "bytes": expected, "path": str(dest), "already_here": True, "made": newest["started_at"]}
    started = time.time()
    size, _md5, head = app.save(f"/backups/{urllib.parse.quote(newest['id'])}", dest, timeout=1800)
    if size != expected or size == 0:
        _drop(dest)
        raise AppError(f"the backup came down at {size} bytes, not {expected}")
    if not head.startswith(b"PGDMP"):
        _drop(dest)
        raise AppError("the downloaded file isn't a database backup")
    _finish(dest)
    log.info("app_backup: saved %s (%s bytes, %.1f s)", dest, size, time.time() - started)
    return {"name": name, "bytes": size, "path": str(dest), "already_here": False, "made": newest["started_at"]}


# ------------------------------------------------------------------------------------------------
# 2. The photos and files, one rolling copy
# ------------------------------------------------------------------------------------------------

def list_files(app: App) -> list[dict]:
    files, after = [], ""
    while True:
        page = app.json("/files?" + urllib.parse.urlencode({"after": after, "limit": 1000}))
        files += page.get("files") or []
        after = page.get("next")
        if not after:
            return files


def local_path(root: Path, app_path: str) -> Path | None:
    """Where an app file goes in the copy: its path without the business's id folder, never outside root."""
    rel = app_path.split("/", 1)[1] if "/" in app_path else ""
    parts = rel.split("/")
    if not rel or any(p in ("", ".", "..") for p in parts):
        return None
    dest = (root / rel).resolve()
    return dest if dest.is_relative_to(root.resolve()) else None


def mirror_files(app: App, root: Path, max_seconds: float) -> dict:
    root.mkdir(parents=True, exist_ok=True)
    manifest_file = root / MANIFEST
    try:
        manifest = json.loads(manifest_file.read_text())
    except (OSError, ValueError):
        manifest = {}
    known: dict = manifest.get("files", {})
    listed = list_files(app)
    if listed:
        manifest["business"] = listed[0]["path"].split("/", 1)[0]

    todo, unchanged = [], 0
    for f in listed:
        dest = local_path(root, f["path"])
        if dest is None:
            continue
        was = known.get(f["path"])
        same = was and was.get("bytes") == f["bytes"] and was.get("etag") == f.get("etag")
        if same and dest.is_file() and dest.stat().st_size == f["bytes"]:
            unchanged += 1
        else:
            todo.append((f, dest))

    lock = threading.Lock()
    stop = threading.Event()
    deadline = time.time() + max_seconds
    counts = {"downloaded": 0, "bytes_downloaded": 0, "failed": 0}
    problems: list[str] = []

    def save_manifest():
        manifest["files"] = known
        manifest["updated"] = dt.datetime.now().isoformat(timespec="seconds")
        tmp = manifest_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(manifest, indent=0))
        tmp.replace(manifest_file)

    def one(item):
        f, dest = item
        if stop.is_set() or time.time() > deadline:
            stop.set()
            return
        try:
            size, md5, _ = app.save("/files/download?" + urllib.parse.urlencode({"path": f["path"]}), dest)
            if size != f["bytes"] or (f.get("md5") and md5 != f["md5"]):
                _drop(dest)
                raise AppError(f"came down at {size} bytes / MD5 {md5[:8]}, not {f['bytes']} / {(f.get('md5') or '')[:8]}")
            _finish(dest)
            with lock:
                known[f["path"]] = {"bytes": f["bytes"], "etag": f.get("etag"), "updated_at": f.get("updated_at")}
                counts["downloaded"] += 1
                counts["bytes_downloaded"] += size
                if counts["downloaded"] % 200 == 0:
                    save_manifest()
        except AppError as e:
            if e.code == 429:
                stop.set()
            with lock:
                counts["failed"] += 1
                problems.append(f"{f['path']}: {e}")
        except Exception as e:  # the network, the disk
            with lock:
                counts["failed"] += 1
                problems.append(f"{f['path']}: {e}")

    with concurrent.futures.ThreadPoolExecutor(PARALLEL) as pool:
        list(pool.map(one, todo))
    save_manifest()

    in_app = {f["path"] for f in listed}
    left = len(todo) - counts["downloaded"] - counts["failed"]
    for p in problems[:50]:
        log.info("app_backup file problem: %s", p)
    return {"folder": str(root), "in_app": len(listed), "unchanged": unchanged, **counts,
            "left_for_next_time": max(left, 0), "only_here_now": len([p for p in known if p not in in_app]),
            "problems": problems[:10]}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", help="folder for the database backup (default ~/Business Backups/<today>/app)")
    ap.add_argument("--files-dir", default=str(FILES_DIR), help=f"the rolling copy of photos and files (default {FILES_DIR})")
    ap.add_argument("--no-files", action="store_true", help="only the database backup")
    ap.add_argument("--max-minutes", type=float, default=45, help="stop copying files after this long; the rest come next time")
    ap.add_argument("--url", default=APP_URL, help=f"the app's address (default {APP_URL})")
    ap.add_argument("--no-notify", action="store_true", help="no Mac notification on a problem (run_backup.py pops its own)")
    args = ap.parse_args(argv)
    started = time.time()

    def done(result: dict, code: int) -> int:
        result["seconds"] = round(time.time() - started, 1)
        print(json.dumps(result, indent=1))
        return code

    key = get_key()
    if not key:
        log.info("app_backup: no backup key in the Keychain (service %s), skipped", KEYCHAIN_SERVICE)
        return done({"status": "no_key", "message": f"No backup key in the Keychain (service {KEYCHAIN_SERVICE}, account {KEYCHAIN_ACCOUNT})."}, 2)
    app = App(args.url, key)
    out = Path(args.out) if args.out else BACKUP_ROOT / dt.date.today().isoformat() / "app"
    out.mkdir(parents=True, exist_ok=True)
    log.info("app_backup: starting -> %s", out)

    result: dict = {"status": "ok"}
    problems = []
    try:
        result["backup"] = copy_backup(app, out)
    except Exception as e:
        log.error("app_backup: database backup failed: %s", e)
        problems.append(f"database backup: {e}")
        result["backup"] = None
    if not args.no_files:
        try:
            result["files"] = mirror_files(app, Path(args.files_dir), args.max_minutes * 60)
            if result["files"]["failed"]:
                problems.append(f"{result['files']['failed']} files didn't copy (see the log)")
        except Exception as e:
            log.error("app_backup: files failed: %s", e)
            problems.append(f"files: {e}")
            result["files"] = None

    if problems:
        result["status"] = "error" if result["backup"] is None else "partial"
        result["problems"] = problems
        if not args.no_notify:
            notify(f"App backup: {problems[0][:120]}")
    log.info("app_backup: %s", json.dumps({k: v for k, v in result.items() if k != "files"} | {"files": {k: v for k, v in (result.get("files") or {}).items() if k != "problems"}}))
    return done(result, 0 if not problems else 1)


if __name__ == "__main__":
    sys.exit(main())

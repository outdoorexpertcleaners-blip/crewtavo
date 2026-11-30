"""Bring the night's Customer Factor + GoHighLevel backup into the app, as a copy to look at.

Goes in /Users/willmchugh/estimate-sender next to run_backup.py (copied there from the app's
scripts/office-mac/). Reads the newest ~/Business Backups/<date>/ folder (what run_backup.py saved)
and sends its files to the app's import (Settings -> Your data -> "Bring in Customer Factor +
GoHighLevel"). The app texts and emails nobody for it. The import key comes from the Mac Keychain
(service "oe-app-import", account "live"), put there by Will from Settings -> Your data -> Nightly
import key; it is never printed or logged.

Run:  ~/.local/bin/uv run python app_import.py [--dry-run] [--folder PATH] [--url URL]
Prints one JSON result: status ok / no_key / no_folder / error, plus what came in.
"""
import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

from runlog import get_logger

log = get_logger()
BACKUP_ROOT = Path.home() / "Business Backups"
APP_URL = os.environ.get("APP_URL", "https://crewtavo-live.up.railway.app")
KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT = "oe-app-import", "live"
FILES = ["cf-customers.csv", "cf-customers-jobs-estimates.csv", "cf-prospects.csv", "cf-customers-archived.csv",
         "cf-prospects-archived.csv", "ghl-contacts.json", "ghl-opportunities.json", "ghl-opportunities.csv"]


def get_key() -> str | None:
    """The import key from the Keychain, or None when there isn't one. Never printed.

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
    """Whether the Keychain has an import key (without reading it)."""
    r = subprocess.run(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT],
                       capture_output=True, text=True)
    return r.returncode == 0


def newest_folder() -> Path | None:
    """The newest dated backup folder that has the CF customers file."""
    if not BACKUP_ROOT.is_dir():
        return None
    for d in sorted((p for p in BACKUP_ROOT.iterdir() if p.is_dir()), reverse=True):
        if (d / "cf-customers.csv").is_file():
            return d
    return None


def notify(message: str):
    subprocess.run(["osascript", "-e",
                    f'display notification {json.dumps(message)} with title "App import" sound name "Basso"'])


def send(url: str, key: str, files: dict, dry_run: bool) -> dict:
    body = json.dumps({"files": files, "dry_run": dry_run}).encode()
    req = urllib.request.Request(url.rstrip("/") + "/api/import/cf-ghl", data=body, method="POST", headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json", "Accept": "application/json",
        "User-Agent": "oe-app-import/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            message = json.load(e).get("error", "")
        except ValueError:
            message = ""
        raise RuntimeError(f"the app answered {e.code}: {message or e.reason}") from None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="say what would come in, change nothing")
    ap.add_argument("--folder", help="backup folder to use (default: the newest in ~/Business Backups)")
    ap.add_argument("--url", default=APP_URL, help=f"the app's address (default {APP_URL})")
    args = ap.parse_args(argv)

    def done(result: dict, code: int) -> int:
        print(json.dumps(result, indent=1))
        return code

    folder = Path(args.folder) if args.folder else newest_folder()
    if not folder or not folder.is_dir():
        log.error("app_import: no backup folder found")
        notify("App import: no backup folder found")
        return done({"status": "no_folder", "message": "No backup folder found in Business Backups."}, 1)
    key = get_key()
    if not key:
        log.info("app_import: no import key in the Keychain (service %s), skipped", KEYCHAIN_SERVICE)
        return done({"status": "no_key", "message": f"No import key in the Keychain (service {KEYCHAIN_SERVICE}, account {KEYCHAIN_ACCOUNT})."}, 2)

    files = {name: (folder / name).read_text(encoding="utf-8", errors="replace") for name in FILES if (folder / name).is_file()}
    log.info("app_import: %s files from %s -> %s%s", len(files), folder, args.url, " (dry run)" if args.dry_run else "")
    try:
        result = send(args.url, key, files, args.dry_run)
    except Exception as e:  # the app down, the network, a refused key
        log.error("app_import failed: %s", e)
        notify(f"App import failed: {str(e)[:120]}")
        return done({"status": "error", "folder": str(folder), "message": str(e)}, 1)

    counts = {k: result.get(k) for k in ("clients", "quotes", "jobs", "requests")}
    problems = result.get("problems") or []
    log.info("app_import: %s %s, %s problems", "would bring in" if args.dry_run else "brought in", json.dumps(counts), len(problems))
    for p in problems[:50]:
        log.info("app_import problem: %s", p)
    failed = sum((c or {}).get("failed", 0) for c in counts.values())
    if failed:
        notify(f"App import: {failed} records didn't come in. See the log.")
    return done({"status": "ok", "folder": str(folder), "dry_run": args.dry_run, **counts,
                 "left_out": result.get("left_out"), "problems": len(problems), "seconds": result.get("seconds")}, 0)


if __name__ == "__main__":
    sys.exit(main())

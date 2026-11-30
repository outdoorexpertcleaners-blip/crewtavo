"""Nightly business backup: Customer Factor + GHL -> Mac -> Google Drive.

Runs automatically every night at 10 PM (launchd job com.outdoorexpert.backup,
see BACKUPS.md). Run by hand any time:
    ~/.local/bin/uv run python run_backup.py

1. Saves everything into ~/Business Backups/<date>/ on the Mac
   (Time Machine then copies that to the 2TB drive every hour).
2. Copies the same folder into Google Drive -> "Business Backups" (off-site).
3. Writes SUMMARY.txt in the folder; if anything failed, pops up a Mac notification.
4. Optional: brings the folder into the app (app_import.py), only when the app's import key is in
   the Keychain (service oe-app-import). With no key it's skipped, with a line in the log.
5. Optional: copies the app's own data off the app (app_backup.py), only when the app's backup key
   is in the Keychain (service oe-app-backup): the newest database backup into <date>/app/ (so it
   goes to Google Drive with the rest), and the photos and files into one rolling copy,
   ~/Business Backups/app-files/, which is also kept in Google Drive (only new files are copied).
"""
import datetime as dt
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

from runlog import get_logger

log = get_logger()
HERE = Path(__file__).parent
BACKUP_ROOT = Path.home() / "Business Backups"


def google_drive_folder() -> Path | None:
    """The 'My Drive' folder that Google Drive for desktop puts on the Mac."""
    for d in sorted((Path.home() / "Library" / "CloudStorage").glob("GoogleDrive-*")):
        for name in ("My Drive", "Mi unidad"):
            if (d / name).is_dir():
                return d / name
    return None


def run(script: str, out: Path) -> dict:
    r = subprocess.run([sys.executable, str(HERE / script), "--out", str(out)],
                       cwd=HERE, capture_output=True, text=True, timeout=1800)
    try:
        return json.loads(r.stdout[r.stdout.index("{"):])
    except ValueError:
        return {"status": "error", "message": (r.stderr or r.stdout)[-500:]}


def app_backup_step(out: Path, lines: list, problems: list):
    """The app's database backup and files (app_backup.py), when its key is in the Keychain.

    Whatever goes wrong here (even the app step hanging) is only noted as a problem, so the rest of
    the night's backup still reaches Google Drive and SUMMARY.txt is still written. app_backup.py
    stops starting new files after 40 minutes; the 2-hour limit leaves room for the downloads still
    going then and a slow database download.
    """
    try:
        import app_backup
        if not app_backup.has_key():
            log.info("run_backup: no app backup key in the Keychain, app backup skipped")
            return
        r = subprocess.run([sys.executable, str(HERE / "app_backup.py"), "--out", str(out / "app"),
                            "--max-minutes", "40", "--no-notify"],
                           cwd=HERE, capture_output=True, text=True, timeout=7200)
        try:
            res = json.loads(r.stdout[r.stdout.index("{"):])
        except ValueError:
            res = {"status": "error", "problems": [(r.stderr or r.stdout)[-300:]]}
    except Exception as e:  # subprocess.TimeoutExpired included
        log.error("run_backup: app backup failed: %s", e)
        problems.append(f"App backup FAILED: {e}")
        return
    b, f = res.get("backup"), res.get("files")
    if b:
        lines.append(f"App database     {b['name']}  {b['bytes'] / 1_000_000:.1f} MB")
    if f:
        more = f", {f['left_for_next_time']} more next time" if f.get("left_for_next_time") else ""
        lines.append(f"App files        {f['in_app']} in the app, {f['downloaded']} new or changed copied{more}")
    for p in res.get("problems", []) if res.get("status") != "ok" else []:
        problems.append(f"App backup: {p}")


def copy_new_files(src: Path, dest: Path) -> int:
    """Copies files that are new or changed into dest (the rolling copy of the app's files).

    Changed = a different size or a different modified time: app_backup.py writes a changed file
    afresh, so one replaced in the app by another of the same size still gets a new time. copy2 keeps
    the time on the Drive copy, so an unchanged file matches (to within 2 seconds, for Drive's rounding).
    """
    copied = 0
    for f in src.rglob("*"):
        if not f.is_file() or f.name.endswith(".part"):
            continue
        d = dest / f.relative_to(src)
        if d.is_file() and f.name != ".manifest.json":
            fs, ds = f.stat(), d.stat()
            if ds.st_size == fs.st_size and abs(ds.st_mtime - fs.st_mtime) <= 2:
                continue
        d.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, d)
        copied += 1
    return copied


def notify(message: str):
    subprocess.run(["osascript", "-e",
                    f'display notification {json.dumps(message)} with title "Business backup" sound name "Basso"'])


def main():
    today = dt.date.today().isoformat()
    out = BACKUP_ROOT / today
    out.mkdir(parents=True, exist_ok=True)
    log.info("run_backup: starting -> %s", out)

    cf = run("cf_backup.py", out)
    ghl = run("ghl_backup.py", out)

    lines = [f"Business backup {today}", ""]
    problems = []
    if cf.get("status") == "ok":
        for name, f in cf["files"].items():
            lines.append(f"Customer Factor  {name:34} {f['rows']:>6} rows")
        problems += [f"Customer Factor: {p}" for p in cf.get("problems", [])]
    else:
        problems.append(f"Customer Factor backup FAILED: {cf.get('status')} {cf.get('message', cf.get('problems', ''))}")
    if ghl.get("status") == "ok":
        lines.append(f"GoHighLevel      contacts {ghl['contacts']}, deals {ghl['opportunities']}")
    else:
        problems.append(f"GHL backup FAILED: {ghl.get('status')} {ghl.get('message', '')}")

    # Before the Google Drive copy, so the app's database backup goes there with the rest.
    app_backup_step(out, lines, problems)

    drive = google_drive_folder()
    if drive:
        dest = drive / "Business Backups" / today
        # Google Drive answers "Resource deadlock avoided" while it's busy
        # (seen right after it was installed), so wait and retry.
        for attempt in range(6):
            try:
                shutil.copytree(out, dest, dirs_exist_ok=True)
                lines.append(f"\nCopied to Google Drive: {dest}")
                break
            except OSError as e:
                if attempt == 5:
                    problems.append(f"Google Drive copy FAILED: {e}")
                else:
                    time.sleep(30)
        app_files = BACKUP_ROOT / "app-files"
        if app_files.is_dir():
            try:
                n = copy_new_files(app_files, drive / "Business Backups" / "app-files")
                lines.append(f"App files copied to Google Drive: {n} new or changed")
            except OSError as e:
                problems.append(f"Google Drive copy of the app's files FAILED: {e}")
    else:
        problems.append("Google Drive for desktop is not installed/signed in, so no off-site copy was made.")

    # The app's copy of CF + GHL: only once the import key is in the Keychain, and only on a night
    # both backups worked. With only some of the files (CF signed out, say), GHL's contacts would
    # stand in for CF's records and every open lead would look closed; the app refuses that too.
    import app_import
    if cf.get("status") != "ok" or ghl.get("status") != "ok":
        problems.append("App import skipped: the Customer Factor or GHL backup failed tonight, so the app keeps last night's copy.")
        log.info("run_backup: CF or GHL backup failed, app import skipped")
    elif app_import.has_key():
        r = subprocess.run([sys.executable, str(HERE / "app_import.py"), "--folder", str(out)],
                           cwd=HERE, capture_output=True, text=True, timeout=1800)
        try:
            imp = json.loads(r.stdout[r.stdout.index("{"):])
        except ValueError:
            imp = {"status": "error", "message": (r.stderr or r.stdout)[-300:]}
        if imp.get("status") == "ok":
            c = imp.get("clients") or {}
            lines.append(f"App import       clients new {c.get('new', 0)}, updated {c.get('updated', 0)}")
        else:
            problems.append(f"App import FAILED: {imp.get('status')} {imp.get('message', '')}")
    else:
        log.info("run_backup: no app import key in the Keychain, app import skipped")

    lines += ["", "Problems:" if problems else "No problems."] + [f"  - {p}" for p in problems]
    summary = "\n".join(lines)
    (out / "SUMMARY.txt").write_text(summary + "\n")
    if drive and (drive / "Business Backups" / today).is_dir():
        shutil.copy2(out / "SUMMARY.txt", drive / "Business Backups" / today / "SUMMARY.txt")
    log.info("run_backup: done\n%s", summary)
    print(summary)

    if problems:
        notify(f"Backup had {len(problems)} problem(s): {problems[0][:120]}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

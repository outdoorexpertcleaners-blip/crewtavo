# Office Mac scripts

Copies of three scripts that live in the office Mac's estimate-sender folder, next to `runlog.py`:

- `app_import.py` brings the newest `~/Business Backups/<date>/` folder into the app (Settings → Your data →
  "Bring in Customer Factor + GoHighLevel"). Run `~/.local/bin/uv run python app_import.py --dry-run` first.
- `app_backup.py` keeps an off-site copy of the app's own data with the nightly backup key (Settings → Your
  data → Nightly backup key; Keychain service `oe-app-backup`, account `live`). It saves the newest database
  backup into `~/Business Backups/<date>/app/` under the app's file name (checked for its size and that it's
  a `pg_dump` file), and keeps one rolling copy of the business's photos and files in
  `~/Business Backups/app-files/`: each night only new or changed files come down (by path, size and MD5,
  remembered in `app-files/.manifest.json`), each one checked, and files deleted in the app stay in the copy.
  A first night with a lot of files stops after 45 minutes and carries on the next night. The key can only
  list and download (`/api/off-site/…`, apps/api/src/routes/backupKey.ts); it can't sign in, import or change
  anything.
- `run_backup.py` is the nightly backup with two optional steps. Before the Google Drive copy it runs
  `app_backup.py` when the backup key is in the Keychain, so `<date>/app/` goes to Drive with the rest, and
  then copies new files from `app-files/` to Drive's `Business Backups/app-files/`. Its last optional step: it calls `app_import.py` only when the
  import key is in the Keychain (service `oe-app-import`, account `live`) and both the Customer Factor and
  GHL backups worked that night. With no key it skips, with a log line; after a failed backup it skips and
  says so in the summary, and the app keeps the night before's copy. (The app also refuses a real import
  that's missing `cf-customers.csv`, `cf-customers-jobs-estimates.csv`, `cf-prospects.csv` or `ghl-contacts.json`.)

Each key is made by the owner in Settings → Your data (Nightly import key, Nightly backup key), shown once,
and added to the Keychain by the owner. Neither is ever printed or logged, and neither opens the other's
routes. To restore from the copies, see docs/deploy.md ("Restoring a backup").

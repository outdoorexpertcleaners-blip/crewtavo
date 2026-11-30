# Office Mac scripts

Copies of two scripts that live in the office Mac's estimate-sender folder, next to `runlog.py`:

- `app_import.py` brings the newest `~/Business Backups/<date>/` folder into the app (Settings → Your data →
  "Bring in Customer Factor + GoHighLevel"). Run `~/.local/bin/uv run python app_import.py --dry-run` first.
- `run_backup.py` is the nightly backup with one optional last step: it calls `app_import.py` only when the
  import key is in the Keychain (service `oe-app-import`, account `live`) and both the Customer Factor and
  GHL backups worked that night. With no key it skips, with a log line; after a failed backup it skips and
  says so in the summary, and the app keeps the night before's copy. (The app also refuses a real import
  that's missing `cf-customers.csv`, `cf-customers-jobs-estimates.csv`, `cf-prospects.csv` or `ghl-contacts.json`.)

The key is made by the owner in Settings → Your data → Nightly import key, shown once, and added to the
Keychain by the owner. It's never printed or logged.

# Deploying NEO Sales MIS

For Ubuntu 24.04, on the same kind of server as BuildTrack and the IT Asset Engine.
Users reach the app at `https://neocrm.ambujaneotia.com`.

```
Browser --HTTPS :443--> nginx --> /var/www/neocrm (static files)
                          |
                          +-- /api --> waitress 127.0.0.1:8020 --> PostgreSQL
                                             |
                                             +-- reads /srv/neocrm/data (SAP CSV exports)
```

The app is added to the server's existing nginx as one extra site, chosen by its name.
Other sites stay as they are: the installer tests the config before reloading, removes
its site if the test fails, and never restarts nginx.

**Port 8020** is internal and is never opened in any firewall. The IT Asset Engine uses 8018
and BuildTrack 8019, so all three can share one server. The installer stops if 8020 is
already taken; pick another with `--api-port` (`update.sh` remembers it). Do not use 8000:
that is the development port.

## What the server needs

- Python 3.10+, Node.js 20.19+, Git, curl, nginx and PostgreSQL with `pg_dump` / `pg_restore`
- `sudo` access
- A DNS record for `neocrm.ambujaneotia.com` pointing at this server
- A TLS certificate for that name:

```bash
sudo certbot certonly --nginx -d neocrm.ambujaneotia.com
```

- Outbound HTTPS to `api.anthropic.com` and/or `generativelanguage.googleapis.com`, for
  BRS Reconciliation

## First install

**1. Get the code**

```bash
cd ~
git clone https://github.com/adit244496/neocrm.git neocrm
cd neocrm
```

**2. Create the database and its user.** This prompts for a new password. Choose a
strong one and keep it for step 5.

```bash
sudo -u postgres createuser --pwprompt neocrm_app
sudo -u postgres createdb --owner=neocrm_app neocrm
```

**3. Bring the current data across (optional).** The datasets are rebuilt from the CSV files, so
this is only needed to keep existing users, roles, dashboard layouts and BRS prompts. On the
development PC:

```bash
pg_dump -U postgres -h localhost -Fc -f neocrm.dump neo_sales_mis
```

Copy `neocrm.dump` to the server's `/tmp`, then restore it **before** step 4, into the
still-empty database, owned by the app's user:

```bash
sudo -u postgres pg_restore --no-owner --role=neocrm_app -d neocrm /tmp/neocrm.dump
rm /tmp/neocrm.dump
```

**4. Run the installer.** The first run creates `backend/.env` and stops.

```bash
sudo env "PATH=$PATH" bash deploy/install.sh \
    --server-name neocrm.ambujaneotia.com \
    --cert /etc/letsencrypt/live/neocrm.ambujaneotia.com/fullchain.pem \
    --key /etc/letsencrypt/live/neocrm.ambujaneotia.com/privkey.pem
```

`env "PATH=$PATH"` is needed so `sudo` can find Node.js if it was installed with `nvm`.

**5. Edit `backend/.env`** (`nano backend/.env`), replacing all three `CHANGE_ME` values:

- `DATABASE_URL`: the password from step 2. Percent-encode `@ : / ? # %` (for example `@` becomes `%40`).
- `ADMIN_PASSWORD`: the first admin's password, at least 10 characters.
- `NEW_USER_DEFAULT_PASSWORD`: the starting password for accounts an admin creates.

Leave `SECRET_KEY` as generated. Do not copy the `.env` from a development machine.

**6. Run the same installer command again.** It finishes with `Installed: https://...`. The API
creates its tables and the admin account when it starts.

**7. Copy the CSV exports to the server.** See the next section.

**8. Finish in the browser**

- Sign in as `admin` and change the password.
- Press **Refresh Data**, then check **Data Sources**: every file should be listed without an error.
- Under **AI Settings**, enter the API keys for BRS Reconciliation.
- If you did step 3:
  - The accounts and passwords are the development ones. `ADMIN_PASSWORD` is not applied, because
    it is only used when there are no users. Change those passwords and deactivate accounts
    nobody needs.
  - If **Data Sources** shows a Windows path, click **Use .env default**.
  - Saved AI keys cannot be read with the new `SECRET_KEY`, so enter them again.

## Getting the CSV files to the server

The API reads the SAP exports from `/srv/neocrm/data` on **this server**. It cannot see the
OneDrive folder on a Windows PC, so the files, including `Master.CSV`, must be copied here
whenever they change. Put them directly in the folder: subfolders are not read.

**By hand**, from the Windows PC, signing in as the account that owns the code:

```powershell
scp "<OneDrive folder>\NEO_SALES_MIS\*.CSV" <user>@<server>:/srv/neocrm/data/
```

**Automatically**, with [rclone](https://rclone.org/onedrive/) on the server. Run `rclone config`
once, as the account that owns the code, to add the OneDrive account as a remote named `onedrive`
(the organisation's Microsoft 365 administrator may have to approve it). Then add this to that
account's `crontab -e`:

```
*/15 * * * * rclone copy onedrive:NEO_SALES_MIS /srv/neocrm/data --include "*.csv" --ignore-case --max-depth 1
```

New files appear in the app after someone presses **Refresh Data**, or when the API restarts. A
file missing from the folder at that moment is hidden in the app until it returns. `rclone copy`
never deletes, so remove retired files from `/srv/neocrm/data` by hand.

## Releasing an update

```bash
cd ~/neocrm
sudo env "PATH=$PATH" bash deploy/update.sh
```

It pulls, builds, backs up the database, then restarts. The restart ends any BRS
reconciliation in progress. If you changed `nginx.conf.template` or the certificate path,
run `install.sh` again. It keeps the existing `.env` and data.

## What gets installed

| Item | Name | Purpose |
|---|---|---|
| Service | `neocrm-api` | The backend (waitress, one process, 127.0.0.1:8020) |
| Timer | `neocrm-backup.timer` | Database backup at 03:00, kept for 30 days |
| nginx site | `/etc/nginx/sites-available/neocrm` | HTTPS on 443, the `/api` proxy |
| Web files | `/var/www/neocrm` | The built frontend |
| Data folder | `/srv/neocrm/data` | The SAP CSV exports. The app only reads it |
| Backups | `/var/backups/neocrm` | Copy these off the server as well |
| Settings | `/etc/default/neocrm` | Server name and API port, read by `update.sh` |

## Everyday commands

```bash
systemctl status neocrm-api
journalctl -u neocrm-api -f            # backend log
sudo systemctl restart neocrm-api
systemctl list-timers neocrm-backup.timer
sudo systemctl start neocrm-backup.service   # back up now
```

## Restoring a backup

Restore into an empty database and check it before switching over:

```bash
sudo -u postgres createdb --owner=neocrm_app neocrm_restore
sudo -u postgres pg_restore --no-owner --role=neocrm_app -d neocrm_restore <file>.dump
```

The `postgres` user must be able to read the file, so copy it to `/tmp` first.
Keep `backend/.env` backed up securely as well: a new `SECRET_KEY` signs everyone out and
makes the saved AI keys unreadable.

## Troubleshooting

| Symptom | Check |
|---|---|
| `The API did not become healthy` | `journalctl -u neocrm-api`: usually a wrong `DATABASE_URL` or an unencoded password |
| No datasets after Refresh | `ls -l /srv/neocrm/data`: the files must be there and readable by the account that owns the code. Then check the path on **Data Sources** |
| `npm not found` | Include `env "PATH=$PATH"` in the `sudo` command |
| `nginx rejected the new site` | The error above it, usually a certificate path or a key that does not match |
| Another app or a certificate warning | The nginx site is missing: `ls /etc/nginx/sites-enabled/` |
| 502 from `/api` | `systemctl status neocrm-api` |
| Port already in use | `sudo ss -tlnp \| grep ':8020\b'`, then `install.sh --api-port <free port>` |
| `pg_restore` errors about existing tables | The database was not empty: restore before the installer's second run |

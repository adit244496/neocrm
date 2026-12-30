"""Nightly database backup: a pg_dump of the whole database, kept N days.

    backend/.venv/bin/python backend/scripts/backup_db.py --out /var/backups/neocrm [--keep 30]

Reads DATABASE_URL from the environment / backend/.env, so the password is never on a command
line (it reaches pg_dump through PGPASSWORD, in this process's environment only). Writes
neocrm-YYYY-MM-DD_HHMMSS.dump in pg_dump's custom format: users, roles, dashboard
layouts, BRS prompts, settings and the ingested datasets. Then deletes this script's own dumps older
than --keep days, and exits non-zero on any failure so the systemd unit shows as failed.

Restore into an EMPTY database (test it -- a backup never restored is a hope, not a plan):
    sudo -u postgres createdb neocrm_restore
    sudo -u postgres pg_restore -d neocrm_restore --no-owner <file>.dump
"""
import argparse, os, shutil, subprocess, sys, time
from datetime import datetime
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
import app.core.config  # noqa: E402,F401  (loads backend/.env)
from sqlalchemy.engine import make_url  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", required=True, help="folder for the dumps")
    ap.add_argument("--keep", type=int, default=30, help="days of dumps to keep (default 30)")
    a = ap.parse_args()
    url = os.getenv("DATABASE_URL")
    if not url:
        sys.exit("DATABASE_URL is not set (backend/.env).")
    u = make_url(url)
    pg_dump = shutil.which("pg_dump") or sys.exit("pg_dump not found: install postgresql-client.")
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    target = out / f"neocrm-{datetime.now():%Y-%m-%d_%H%M%S}.dump"
    env = {**os.environ, "PGPASSWORD": u.password or ""}
    cmd = [pg_dump, "-Fc", "-h", u.host or "localhost", "-p", str(u.port or 5432), "-U", u.username, "-f", str(target), u.database]
    r = subprocess.run(cmd, env=env)
    if r.returncode or not target.exists() or target.stat().st_size == 0:
        target.unlink(missing_ok=True)
        sys.exit("pg_dump failed.")
    print(f"Backup written: {target} ({target.stat().st_size / 1e6:.1f} MB)")
    cutoff = time.time() - a.keep * 86400
    for f in out.glob("neocrm-*.dump"):
        if f.stat().st_mtime < cutoff:
            f.unlink(); print(f"Removed old backup {f.name}")


if __name__ == "__main__":
    main()

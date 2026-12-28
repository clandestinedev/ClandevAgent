#!/usr/bin/env bash
set -euo pipefail
mobile=$(realpath "$(dirname "$0")/../apps/mobile")
apk=$(realpath "${1:-$mobile/android/app/build/outputs/apk/release/app-release.apk}")
cd "$mobile"
npm run apk:verify -- "$apk" >&2
cd ../backend
umask 077
.venv/bin/python - "$apk" <<'PY'
import secrets
import shutil
import sys

from app.api.routes.android import update_path

ticket = secrets.token_urlsafe(32)
path = update_path(ticket)
path.parent.mkdir(parents=True, exist_ok=True)
with open(sys.argv[1], "rb") as source, path.open("xb") as output:
    shutil.copyfileobj(source, output)
print(f"https://agent-api.clandev.id/api/v1/android/ClandevAgent.apk?ticket={ticket}")
PY

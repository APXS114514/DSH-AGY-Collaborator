#!/usr/bin/env sh
# usage: ./install.sh [--all] [--uninstall] [--dry-run]
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "[agy-dsh-collab] Node.js >= 18 is required: https://nodejs.org"; exit 1; }
exec node ./install.mjs "$@"

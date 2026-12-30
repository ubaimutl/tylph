#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
glib-compile-schemas --strict --dry-run tylph/schemas
gjs -m tests/regression.js
LANGUAGE=fr_FR gjs -m tests/packs.js
mkdir -p dist
gnome-extensions pack --force --out-dir=dist --extra-source=prefs --extra-source=engine --extra-source=shell \
    --extra-source=data --extra-source=COPYING tylph
unzip -tq dist/tylph@ubai.dev.shell-extension.zip

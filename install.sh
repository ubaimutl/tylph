#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_UUID="tylph@ubai.dev"
ARCHIVE="$SCRIPT_DIR/dist/$EXT_UUID.shell-extension.zip"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
EXT_DIR="$DATA_DIR/gnome-shell/extensions/$EXT_UUID"

mkdir -p "$DATA_DIR/gnome-shell/extensions"
STAGE="$(mktemp -d "$DATA_DIR/gnome-shell/.tylph-install.XXXXXX")"

if [ -f "$ARCHIVE" ]; then
    unzip -q "$ARCHIVE" -d "$STAGE"
else
    cp -a "$SCRIPT_DIR/tylph/." "$STAGE/"
fi

test -s "$STAGE/extension.js"
test -s "$STAGE/metadata.json"
glib-compile-schemas --strict "$STAGE/schemas"
BACKUP=''
if [ -e "$EXT_DIR" ]; then
    BACKUP="$(mktemp -d "$DATA_DIR/gnome-shell/.tylph-backup.XXXXXX")"
    mv "$EXT_DIR" "$BACKUP/$EXT_UUID"
    echo "Saved previous version in $BACKUP/$EXT_UUID"
fi
if ! mv "$STAGE" "$EXT_DIR"; then
    if [ -n "$BACKUP" ]; then
        mv "$BACKUP/$EXT_UUID" "$EXT_DIR"
    fi
    exit 1
fi
echo "Installed $EXT_UUID in $EXT_DIR"

if command -v gnome-extensions >/dev/null 2>&1; then
    gnome-extensions enable "$EXT_UUID" || echo "Enable Tylph in Extensions after signing in."
fi

echo "Done! Log out and log back in so GNOME Shell loads Tylph."

#!/usr/bin/env bash
# Builds the one-file installer attached to each release: deploy/install.sh with the updater, the
# systemd units and the README packed inside it (NM_BUNDLE), so a server needs only this one file:
#
#   curl -fsSL https://github.com/<owner>/<repo>/releases/latest/download/install.sh | sudo bash
#
# Usage: .github/scripts/bundle-installer.sh <output file>
set -euo pipefail

out=${1:?usage: bundle-installer.sh <output file>}
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
marker="NM_BUNDLE='' # bundle"

grep -qxF "$marker" "$root/deploy/install.sh" || { echo "bundle-installer: the NM_BUNDLE line isn't in deploy/install.sh" >&2; exit 1; }
payload=$(tar -czf - --owner=0 --group=0 --numeric-owner -C "$root/deploy" network-monitor systemd README.md | base64 -w0)
# base64 has no characters that are special to awk's plain string output.
awk -v marker="$marker" -v line="NM_BUNDLE='$payload'" '$0 == marker { print line; next } { print }' "$root/deploy/install.sh" >"$out"
chmod 0755 "$out"
bash -n "$out"
echo "bundle-installer: wrote $out ($(wc -c <"$out") bytes)"

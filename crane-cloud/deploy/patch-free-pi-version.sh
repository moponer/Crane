#!/bin/sh
# magpie-free-pi vendors free-pi's client version (0.6.16) while the free-pi
# gateway now rejects anything below 0.6.28. Keep every installed copy of
# free-pi-core.mjs at the gateway's current "latest" before magpie starts.
set -eu

LATEST=$(curl -fsS --max-time 10 https://api.freepi.ai/client-version 2>/dev/null \
  | python3 -c 'import json,sys; print(json.load(sys.stdin).get("latest",""))' 2>/dev/null || true)
if [ -z "$LATEST" ]; then
  LATEST=0.6.32
fi

find /var/lib/magpie -maxdepth 9 -name 'free-pi-core.mjs' -not -name '*.bak-*' 2>/dev/null | while read -r file; do
  CURRENT=$(sed -n 's/^export const FREEPI_CLIENT_VERSION = "\([^"]*\)";$/\1/p' "$file" | head -n 1)
  if [ -z "$CURRENT" ]; then
    continue
  fi
  if [ "$CURRENT" = "$LATEST" ]; then
    continue
  fi
  python3 - "$file" "$LATEST" <<'PY'
import re, sys
path, latest = sys.argv[1], sys.argv[2]
text = open(path, encoding="utf-8").read()
patched = re.sub(r'(export const FREEPI_CLIENT_VERSION = ")[^"]+(";)', r'\g<1>' + latest + r'\g<2>', text, count=1)
if patched != text:
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(patched)
    print(f"patched {path} -> {latest}")
PY
done

#!/bin/sh
# Runs the Vite dev server with `/api` proxied to the running daemon, so UI
# work doesn't need `silt` rebuilt. `SILT` names the binary to ask, by
# default the one on PATH.
set -eu
cd "$(dirname "$0")/.."
url=$("${SILT:-silt}" open --no-browser)
fragment=${url#*#}
if [ "$fragment" = "$url" ] || [ -z "$fragment" ]; then
  printf 'silt: daemon URL is missing its authentication fragment\n' >&2
  exit 1
fi
authority=${url#*://}
SILT_DAEMON_URL="${url%%://*}://${authority%%[/?#]*}"
export SILT_DAEMON_URL
port="${PORT:-5173}"
printf 'silt: open http://localhost:%s%s#%s\n' "$port" "${1:-/}" "$fragment"
exec npx vite --port "$port" --strictPort

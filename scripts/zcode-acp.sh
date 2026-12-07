#!/bin/sh
set -eu
ZCODE_INSTALL="${ZCODE_INSTALL:-$HOME/.local/share/zcode}"
export ZCODE_SOURCE="${ZCODE_SOURCE:-$ZCODE_INSTALL/source}"
supports_node24() {
  [ -x "$1" ] && "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' >/dev/null 2>&1
}
if [ -n "${ZCODE_NODE:-}" ]; then
  supports_node24 "$ZCODE_NODE" || { echo "ZCODE_NODE must point to an executable Node.js 24+ binary" >&2; exit 1; }
else
  ZCODE_NODE="$(command -v node || true)"
  if ! supports_node24 "$ZCODE_NODE"; then
    ZCODE_NODE=""
    for candidate in "$ZCODE_INSTALL"/toolchain/node-*/bin/node; do
      if supports_node24 "$candidate"; then ZCODE_NODE="$candidate"; break; fi
    done
  fi
  [ -n "$ZCODE_NODE" ] || { echo "ZCode requires Node.js 24+; install it on PATH or set ZCODE_NODE to its absolute path" >&2; exit 1; }
fi
export PATH="$(dirname "$ZCODE_NODE"):$PATH"
exec "$ZCODE_NODE" "$(dirname "$0")/zcode-acp.mjs"

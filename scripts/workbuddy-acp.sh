#!/bin/bash
# Keep credentials out of registry data, command arguments, and transcripts.
set +x
set -eu
cli="${WORKBUDDY_CLI:?WORKBUDDY_CLI must point to the packaged CodeBuddy executable}"
if [ ! -x "$cli" ]; then
  echo "WorkBuddy CLI not found: $cli" >&2
  exit 1
fi
# The CLI authenticates only via CODEBUDDY_AUTH_TOKEN; CODEBUDDY_API_KEY is ignored.
# Accept a legacy CODEBUDDY_API_KEY value, then fall back to the key file.
if [ -z "${CODEBUDDY_AUTH_TOKEN:-}" ] && [ -n "${CODEBUDDY_API_KEY:-}" ]; then
  CODEBUDDY_AUTH_TOKEN="$CODEBUDDY_API_KEY"
fi
if [ -z "${CODEBUDDY_AUTH_TOKEN:-}" ]; then
  key_file="${WORKBUDDY_API_KEY_FILE:-$HOME/.config/workbuddy/api-key}"
  if [ -r "$key_file" ]; then
    CODEBUDDY_AUTH_TOKEN="$(cat "$key_file")"
  fi
fi
if [ -n "${CODEBUDDY_AUTH_TOKEN:-}" ]; then
  export CODEBUDDY_AUTH_TOKEN
fi
export CODEBUDDY_FORCE_LITE_WB_BUNDLE=1
# exec keeps the ACP child PID stable, so close_task also stops its local server.
exec "$cli" "$@"

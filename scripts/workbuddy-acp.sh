#!/bin/bash
# Keep credentials out of registry data, command arguments, and transcripts.
set +x
set -eu
cli="${WORKBUDDY_CLI:?WORKBUDDY_CLI must point to the packaged CodeBuddy executable}"
if [ ! -x "$cli" ]; then
  echo "WorkBuddy CLI not found: $cli" >&2
  exit 1
fi
if [ -z "${CODEBUDDY_API_KEY:-}" ]; then
  key_file="${WORKBUDDY_API_KEY_FILE:-$HOME/.config/workbuddy/api-key}"
  if [ -r "$key_file" ]; then
    CODEBUDDY_API_KEY="$(cat "$key_file")"
    export CODEBUDDY_API_KEY
  fi
fi
export CODEBUDDY_FORCE_LITE_WB_BUNDLE=1
# exec keeps the ACP child PID stable, so close_task also stops its local server.
exec "$cli" "$@"

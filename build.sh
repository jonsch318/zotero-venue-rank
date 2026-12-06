#!/usr/bin/env bash
# Compatibility entry point for the portable build command.
set -euo pipefail
exec python3 "$(dirname "$0")/build.py" "$@"

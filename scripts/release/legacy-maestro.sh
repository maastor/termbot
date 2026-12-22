#!/bin/sh
# Pre-multicall updaters restart the server through this path after installing the new app.
set -eu
cd "$(dirname "$0")"
export MAESTRO_PACKAGE_ROOT="$PWD"
if [ -x ../app/bin/termbot ]; then
  exec ../app/bin/termbot __maestro-server "$@"
fi
exec ../bin/termbot __maestro-server "$@"

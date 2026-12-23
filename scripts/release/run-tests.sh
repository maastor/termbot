#!/bin/sh
set -eu
suite=$1
shift
report="${RUNNER_TEMP:?}/$suite.json"
: >"$report"
status=0
"$@" --reporter=json --outputFile="$report" >"$RUNNER_TEMP/$suite.log" 2>&1 || status=$?

# A failed runner may still have written a useful report. Never publish its raw output.
check=0
node "$(dirname "$0")/check-tests.mjs" "$suite" "$report" "$status" || check=$?
if [ "$status" -ne 0 ]; then exit "$status"; fi
exit "$check"

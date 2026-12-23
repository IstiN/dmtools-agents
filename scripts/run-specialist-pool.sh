#!/usr/bin/env bash
# run-specialist-pool.sh — parallel specialist reviewer launcher (#1627).
#
# Invoked as a flat, metacharacter-free command via cli_execute_command:
#   bash <packPrefix>scripts/run-specialist-pool.sh <roundBudgetSec> <specialistTimeoutSec> <runAgentScript> <promptPath...>
set -u

BUDGET="${1:-1800}"
SPEC_TIMEOUT="${2:-900}"
RUN_AGENT="${3:-agents/scripts/run-agent.sh}"
shift 3 || exit 1

if [ "$#" -eq 0 ]; then
    exit 0
fi

INNER=""
for p in "$@"; do
    INNER="${INNER}timeout -k 60 ${SPEC_TIMEOUT} bash \"${RUN_AGENT}\" \"${p}\" &"$'\n'
done
INNER="${INNER}wait"

exec timeout -k 60 "$BUDGET" bash -c "$INNER"

#!/usr/bin/env bash
# review-verdict.sh — pure decision logic for the ai-teammate review loop
# (gh-71: cap auto-rework rounds. gh-1419: the gh-71 approve-with-suggestions
# DOWNGRADE is removed — REQUEST_CHANGES is rework, always).
#
# ONE SOURCE OF TRUTH (gh-1419): the JS finisher js/factory/review_verdict.js
# is the canonical verdict resolver — it reads the machine verdict record
# (the dmtools:review-verdict marker, js/common/reviewVerdicts.js) as its
# primary input and consumes this script's key=value contract as the FALLBACK
# parser only. This script is updated in the same commit so the two cannot
# drift; an un-upgraded pack that still emits the old override=true downgrade
# key is neutralized by the JS (it classifies rework, never approve).
#
# The workflow step (factory-teammate.yml → "Apply the review verdict")
# is a thin wrapper around this script: gh/network calls stay there, every
# decision lives here so it can be unit-tested (dmtools-dart
# test/machine_kit/review_verdict_test.dart + dmtools-agents
# js/unit-tests/test_reviewVerdict.js).
#
# Usage:
#   review-verdict.sh decide
#       Env inputs:
#         PR_REVIEW_JSON      outputs/pr_review.json from this review run
#         PR_REVIEW_JSON_ALT  ticket-scoped variant (outputs/gh-<n>/pr_review.json)
#         RUN_OUTPUT          dmtools run output (token-grep fallback)
#         PR_COMMENTS_JSON    gh payload of the reviewed PR's comments +
#                             review bodies ({author, body}[] — machine-
#                             written comments only, gh-305 fallback)
#         ISSUE_COMMENTS_JSON gh payload of the anchor issue's comments,
#                             same shape (gh-305 fallback)
#         MACHINE_AUTHOR      the deployment's agent login — trusted as a
#                             comment author beside *[bot] accounts
#                             (optional; empty = bots only)
#         ISSUE_LABELS        space-separated issue label names
#         MAX_ROUNDS          auto-rework cap (default 2)
#       Emits one `key=value` assignment per line (eval-safe):
#         decision=approve|rework|unknown
#         source=pr_review_json|run_output|pr_comments|issue_comments|none
#         override=false         always false — gh-1419 removed the gh-71
#                                downgrade of REQUEST_CHANGES with zero
#                                blocking (approve-with-suggestions is
#                                expressed through reviewPolicy, not a
#                                heuristic); the key stays for parser
#                                compatibility
#         blocking_markers=<int> inline comments carrying a BLOCKING marker
#                                (diagnosis only — gates nothing since gh-1419)
#         rounds_done=<int>     completed auto-rework rounds (from labels)
#         next_round=<int>      round this rework verdict would start
#         escalate=true|false   cap reached → needs-human instead of rework
#         round_labels=<%q>     the rework-round-* labels (quoted, may be empty)
#         diagnosis=<%q>        per-source outcome (gh-305): absent / missing /
#                               malformed / no-verdict-tokens / hit:<REC> —
#                               the WHY when no verdict is found anywhere
#
#   review-verdict.sh threads <graphql-response.json>
#       Renders unresolved PR review threads (GitHub GraphQL
#       reviewThreads payload) as markdown bullets for the escalation
#       comment. Empty output = nothing unresolved / no PR.
#
# Verdict resolution order (gh-305 hardened — a silent skip strands the
# cycle post-review: no REQUEST_CHANGES → rework, no approval → merge):
#   1. pr_review.json `recommendation` (or `verdict`) — authoritative;
#      REQUEST_CHANGES/BLOCK → rework, always. gh-1419 removed the gh-71
#      zero-blocking downgrade: the effective verdict is recomputed from the
#      severity census + the resolved reviewPolicy upstream (gh-1351), and a
#      hardcoded blocking===0 heuristic here must never override it.
#   2. Token-grep of the run output — legacy fallback when no JSON was
#      written; changes/BLOCK tokens win over approve tokens.
#   3. Token-grep of the PR's comments + review bodies — recovers the
#      verdict when the leg crashed after commenting but before writing
#      its artifacts; machine-written comments only (a human "LGTM,
#      approve" must never auto-merge).
#   4. Token-grep of the issue's comments — last resort, same trust rule.
#   5. Nothing found → decision=unknown; the workflow fails LOUDLY
#      (::error:: + needs-human + per-source `diagnosis`) instead of the
#      old silent `::warning:: ... skipping labeling` (gh-305, run
#      36771349323).
set -euo pipefail

# Normalizes a recommendation token (stdin → stdout): APPROVED → APPROVE,
# CHANGES_REQUESTED → REQUEST_CHANGES (GitHub's native review-state spelling
# — the token-grep fallback accepts it, so the JSON path must too),
# upper-cased, empty when absent.
normalize_recommendation() {
    tr '[:lower:]' '[:upper:]' < /dev/stdin \
        | sed -e 's/^APPROVED$/APPROVE/' \
              -e 's/^CHANGES_REQUESTED$/REQUEST_CHANGES/'
}

# Reads recommendation + blocking count from one pr_review.json candidate.
# Emits "<rec>|<blocking>" or nothing when unreadable/unparseable.
read_review_json() {
    local file="$1"
    [ -n "$file" ] && [ -r "$file" ] || return 0
    local rec blocking
    rec="$(jq -r '((.recommendation // .verdict) // "")' "$file" 2>/dev/null \
        | normalize_recommendation || true)"
    [ -n "$rec" ] || return 0
    blocking="$(jq -r '.issueCounts.blocking // 0' "$file" 2>/dev/null || echo 0)"
    printf '%s|%s\n' "$rec" "$blocking"
}

# Counts inline comments that are blocking regardless of the issueCounts
# counter (gh-1419: DIAGNOSIS ONLY — the decision no longer depends on it;
# the old gh-71 self-consistency override gate is gone with the downgrade):
#   1. a `severity` field of "BLOCKING" (the protocol's structured marker), or
#   2. a referenced comment file carrying the 🚨 marker (the protocol's
#      every-BLOCKING-comment prefix).
# Comment paths resolve repo-root-relative first (the schema's
# "outputs/pr_review_comments/…" form), then relative to the JSON's dir.
inline_blocking_markers() {
    local file="$1"
    [ -n "$file" ] && [ -r "$file" ] || { echo 0; return 0; }
    local markers
    markers="$(jq -r '
        [(.inlineComments // [])[]
        | select((.severity // "") | ascii_upcase == "BLOCKING")]
        | length' "$file" 2>/dev/null || echo 0)"
    [ "${markers:-0}" -gt 0 ] 2>/dev/null || markers=0
    local base hits=0 severity path candidate
    base="$(dirname "$file")"
    while IFS="$(printf '\t')" read -r severity path; do
        [ -n "$path" ] || continue
        for candidate in "$path" "$base/$path"; do
            if [ -r "$candidate" ] && grep -q "🚨" "$candidate" 2>/dev/null; then
                hits=$((hits + 1))
                break
            fi
        done
    done < <(jq -r '(.inlineComments // [])[] | [.severity // "", .comment // ""] | @tsv' \
        "$file" 2>/dev/null)
    echo "$((markers + hits))"
}

# Token-greps the run output (stricter tokens first). Emits the normalized
# recommendation or nothing.
read_run_output_verdict() {
    local file="$1"
    [ -n "$file" ] && [ -r "$file" ] || return 0
    local response
    response="$(jq -r '.results[0].response // .response // empty' "$file" \
        2>/dev/null || true)"
    [ -n "$response" ] || response="$(cat "$file" 2>/dev/null || true)"
    if printf '%s' "$response" \
        | grep -qE 'CHANGES[_ ]REQUESTED|REQUEST_CHANGES|\bBLOCK(ED)?\b'; then
        echo "REQUEST_CHANGES"
    elif printf '%s' "$response" | grep -qE '\bAPPROVE(D)?\b'; then
        echo "APPROVE"
    fi
}

# Token-greps comment bodies from a gh comments payload — the workflow
# passes `[{author, body}]`-shaped JSON (the PR source carries comments +
# review bodies). TRUST RULE (gh-305 hardening): only machine-written
# comments count. Trusted authors: any `*[bot]` account (CI-posted
# comments) plus MACHINE_AUTHOR when set (the deployment's agent login —
# it posts through a PAT, not a bot token). Entries without a trusted
# author or without a body are skipped. Precedence matches the run-output
# grep: a changes token anywhere wins over an approve token. Emits the
# normalized recommendation or nothing.
read_comments_verdict() {
    local file="$1"
    [ -n "$file" ] && [ -r "$file" ] || return 0
    local bodies
    bodies="$(jq -r --arg ma "${MACHINE_AUTHOR:-}" '
        ([($ma | split(",")[] | gsub("^\\s+|\\s+$"; "") | select(. != ""))] | unique) as $exact_mas
        | ([$exact_mas[] | select(test("\\[bot\\]$")) | sub("\\[bot\\]$"; "")] | unique) as $bot_bare_mas
        | (if type == "array" then .[] else . end)
        | . as $item
        | (($item.author // "") | if type == "object" then (.login // "") else tostring end) as $login
        | (($item.type // "")
           | if . != "" then tostring
             elif (($item.author // null) | type == "object") then ($item.author.__typename // $item.author.type // "")
             else "" end) as $atype
        | select(($login | test("\\[bot\\]$"))
                 or ($login != "" and ($exact_mas | index($login) != null))
                 or ($atype == "Bot" and $login != "" and ($bot_bare_mas | index($login) != null)))
        | ($item.body // "")' "$file" 2>/dev/null || true)"
    [ -n "$bodies" ] || return 0
    local marker_verdict
    marker_verdict="$(printf '%s\n' "$bodies" \
        | sed -nE 's/.*<!-- dmtools:review-verdict (\{.*\}) -->.*/\1/p' \
        | tail -1 \
        | jq -r '.verdict // empty' 2>/dev/null \
        | normalize_recommendation || true)"
    if [ -n "$marker_verdict" ]; then
        echo "$marker_verdict"
        return 0
    fi
    if printf '%s\n' "$bodies" \
        | grep -qE 'CHANGES[_ ]REQUESTED|REQUEST_CHANGES|\bBLOCK(ED)?\b'; then
        echo "REQUEST_CHANGES"
    elif printf '%s\n' "$bodies" | grep -qE '\bAPPROVE(D)?\b'; then
        echo "APPROVE"
    fi
}

decide() {
    local decision="unknown" source="none" override="false"
    local rec="" blocking="" review_json_file="" markers=0

    # Per-source outcome for the diagnosable marker (gh-305): absent (input
    # not provided) / missing (file not readable) / malformed (unreadable
    # by the reader or no recommendation) / no-verdict-tokens (read, but
    # no token matched) / hit:<REC>. Emitted as `diagnosis` at the end so
    # a stranded cycle says WHY each source came up empty.
    local d_json1="absent" d_json2="absent"
    local d_run="absent" d_prc="absent" d_isc="absent"

    # 1) pr_review.json is authoritative.
    local pair file i=0
    for file in "${PR_REVIEW_JSON:-}" "${PR_REVIEW_JSON_ALT:-}"; do
        i=$((i + 1))
        [ -n "$file" ] || continue
        if [ ! -r "$file" ]; then
            if [ "$i" -eq 1 ]; then d_json1="missing"; else d_json2="missing"; fi
            continue
        fi
        pair="$(read_review_json "$file")"
        if [ -n "$pair" ]; then
            rec="${pair%%|*}"
            blocking="${pair#*|}"
            source="pr_review_json"
            review_json_file="$file"
            if [ "$i" -eq 1 ]; then d_json1="hit:${rec}"; else d_json2="hit:${rec}"; fi
            break
        fi
        if [ "$i" -eq 1 ]; then d_json1="malformed"; else d_json2="malformed"; fi
    done

    # 2) Legacy fallback: grep the run output for verdict tokens.
    if [ -z "$rec" ]; then
        if [ -z "${RUN_OUTPUT:-}" ]; then
            d_run="absent"
        elif [ ! -r "$RUN_OUTPUT" ]; then
            d_run="missing"
        else
            rec="$(read_run_output_verdict "$RUN_OUTPUT")"
            if [ -n "$rec" ]; then
                source="run_output"
                blocking=""
                d_run="hit:${rec}"
            else
                d_run="no-verdict-tokens"
            fi
        fi
    fi

    # 3+4) Comments the leg itself wrote (gh-305): the PR's comments +
    # review bodies, then the issue's comments. A run output truncated by
    # a crash (or a lost pr_review.json) must not strand the cycle when
    # the agent did record its verdict in a comment (gh-1419: a verdict
    # found here is a plain token read — rework never downgrades).
    if [ -z "$rec" ]; then
        if [ -z "${PR_COMMENTS_JSON:-}" ]; then
            d_prc="absent"
        elif [ ! -r "$PR_COMMENTS_JSON" ]; then
            d_prc="missing"
        else
            rec="$(read_comments_verdict "$PR_COMMENTS_JSON")"
            if [ -n "$rec" ]; then
                source="pr_comments"
                blocking=""
                d_prc="hit:${rec}"
            else
                d_prc="no-verdict-tokens"
            fi
        fi
    fi
    if [ -z "$rec" ]; then
        if [ -z "${ISSUE_COMMENTS_JSON:-}" ]; then
            d_isc="absent"
        elif [ ! -r "$ISSUE_COMMENTS_JSON" ]; then
            d_isc="missing"
        else
            rec="$(read_comments_verdict "$ISSUE_COMMENTS_JSON")"
            if [ -n "$rec" ]; then
                source="issue_comments"
                blocking=""
                d_isc="hit:${rec}"
            else
                d_isc="no-verdict-tokens"
            fi
        fi
    fi

    case "$rec" in
        APPROVE)
            decision="approve"
            ;;
        REQUEST_CHANGES)
            # gh-1419: REQUEST_CHANGES is rework, ALWAYS. The legacy gh-71
            # zero-blocking downgrade is gone — approve-with-suggestions is
            # expressed through reviewPolicy (the recompute layer, gh-1351),
            # never a blocking===0 heuristic in the finisher. The inline
            # blocking markers stay in the emitted contract as diagnosis.
            markers="$(inline_blocking_markers "$review_json_file")"
            decision="rework"
            ;;
        BLOCK)
            decision="rework"
            ;;
    esac

    # Round cap: the highest rework-round-<n> label wins.
    # MAX_ROUNDS comes from a free-text repo variable — a non-integer would
    # make the `-ge` test below error INSIDE the `if` condition (which
    # `set -e` does not trap): the condition just evaluates false and the
    # cap never fires — the unbounded loop gh-71 caps, silently. Validate
    # once and default on garbage.
    local max_rounds="${MAX_ROUNDS:-2}"
    if ! [[ "$max_rounds" =~ ^[0-9]+$ ]]; then
        echo "WARNING: MAX_ROUNDS='$max_rounds' is not a non-negative integer — defaulting to 2" >&2
        max_rounds=2
    fi
    local rounds_done=0 next_round=0 escalate="false"
    local round_labels=() label n
    for label in ${ISSUE_LABELS:-}; do
        if [[ "$label" =~ ^rework-round-([0-9]+)$ ]]; then
            n="${BASH_REMATCH[1]}"
            if [ "$n" -gt "$rounds_done" ]; then
                rounds_done="$n"
            fi
            round_labels+=("$label")
        fi
    done
    next_round="$rounds_done"
    if [ "$decision" = "rework" ]; then
        if [ "$rounds_done" -ge "$max_rounds" ]; then
            escalate="true"
        else
            next_round=$((rounds_done + 1))
        fi
    fi

    printf 'decision=%s\n' "$decision"
    printf 'source=%s\n' "$source"
    printf 'override=%s\n' "$override"
    printf 'blocking_markers=%s\n' "${markers:-0}"
    printf 'rounds_done=%s\n' "$rounds_done"
    printf 'next_round=%s\n' "$next_round"
    printf 'escalate=%s\n' "$escalate"
    printf 'round_labels=%s\n' "$(printf '%q' "${round_labels[*]:-}")"
    # Diagnosable marker (gh-305): why each verdict source came up empty —
    # the workflow stamps it into the ::error:: annotation and the
    # needs-human comment, so a stranded cycle is explainable post-mortem.
    printf 'diagnosis=%s\n' "$(printf '%q' \
        "pr_review.json=${d_json1}; pr_review.json(alt)=${d_json2}; run_output=${d_run}; pr_comments=${d_prc}; issue_comments=${d_isc}")"
}

# Renders unresolved review threads as markdown bullets for the escalation
# comment: `- \`path:line\` — first body line (@author)`.
threads() {
    local file="$1"
    jq -r '
        ((.data.repository.pullRequest.reviewThreads.nodes // [])[]
        | select((.isResolved // false) | not)
        | "- `\(.path):\(.line // "?")` — \(
              (.comments.nodes[0].body // "(no comment text)")
              | gsub("\r"; "")
              | split("\n")[0]
              | if length > 180 then .[0:177] + "..." else . end
            ) (@\(.comments.nodes[0].author.login // "unknown"))")
    ' "$file"
}

case "${1:-}" in
    decide)
        decide
        ;;
    threads)
        [ -n "${2:-}" ] || {
            echo "usage: review-verdict.sh threads <graphql-response.json>" >&2
            exit 64
        }
        threads "$2"
        ;;
    *)
        echo "usage: review-verdict.sh decide|threads <file>" >&2
        exit 64
        ;;
esac

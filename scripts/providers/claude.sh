#!/bin/bash
# Claude Code provider for run-agent.sh
# Uses Anthropic Claude Code CLI (claude -p) via Bedrock proxy.
#
# Required env vars (all CLAUDE_CODE_ prefixed):
#   CLAUDE_CODE_API_KEY   - API key for the Bedrock proxy
#   CLAUDE_CODE_BASE_URL  - Base URL of the proxy (e.g. https://host/api/agent_name)
# Optional:
#   CLAUDE_CODE_MODEL     - Model ID (default: claude-sonnet-4-6)
#
# Bedrock mode: set CLAUDE_CODE_USE_BEDROCK=1 instead of API key and base URL.
#   The claude CLI then talks to AWS Bedrock directly. AWS credentials come from the
#   environment (AWS_PROFILE, AWS_REGION, ...). CLAUDE_CODE_MODEL (or ANTHROPIC_MODEL)
#   must be a Bedrock model ID or inference profile ARN; there is no default.
#   CLAUDE_CODE_MAX_TURNS - Max agentic turns (default: 10)
#
# Note: ANTHROPIC_* vars are set locally inside this script only (required by Claude Code SDK).
# They are never exported at the workflow level to avoid conflicts with DMTools ANTHROPIC_* vars.

run_claude_code() {
  local use_bedrock=false
  [ "${CLAUDE_CODE_USE_BEDROCK:-}" = "1" ] && use_bedrock=true

  local claude_code_model="${CLAUDE_CODE_MODEL:-}"
  if [ "${use_bedrock}" = "true" ]; then
    claude_code_model="${claude_code_model:-${ANTHROPIC_MODEL:-}}"
    if [ -z "${claude_code_model}" ]; then
      echo "Error: CLAUDE_CODE_MODEL (or ANTHROPIC_MODEL) is required when CLAUDE_CODE_USE_BEDROCK=1" >&2
      return 1
    fi
  else
    if [ -z "${CLAUDE_CODE_API_KEY:-}" ]; then
      echo "Error: CLAUDE_CODE_API_KEY environment variable is required for claude-code provider" >&2
      return 1
    fi

    if [ -z "${CLAUDE_CODE_BASE_URL:-}" ]; then
      echo "Error: CLAUDE_CODE_BASE_URL environment variable is required for claude-code provider" >&2
      return 1
    fi
    claude_code_model="${claude_code_model:-claude-sonnet-4-6}"
  fi
  local claude_code_max_turns="${CLAUDE_CODE_MAX_TURNS:-10}"
  # Headless -p mode has no prompt to approve tools. "all" is not a tool name, so Write/Edit were denied.
  local claude_allowed_tools="${CLAUDE_CODE_ALLOWED_TOOLS:-Bash,Read,Write,Edit,Glob,Grep,Skill,Task,WebFetch,WebSearch}"

  if ! command -v claude >/dev/null 2>&1; then
    echo "Error: claude CLI not found. Install with: npm install -g @anthropic-ai/claude-code" >&2
    return 1
  fi

  export ANTHROPIC_MODEL="${claude_code_model}"
  if [ "${use_bedrock}" = "true" ]; then
    export CLAUDE_CODE_USE_BEDROCK=1
  else
    # Map CLAUDE_CODE_* → ANTHROPIC_* required by Claude Code SDK (subprocess scope only).
    export ANTHROPIC_BASE_URL="${CLAUDE_CODE_BASE_URL}"
    export ANTHROPIC_API_KEY="${CLAUDE_CODE_API_KEY}"
  fi

  echo "Claude Code Configuration:"
  echo "  Model:       ${claude_code_model}"
  if [ "${use_bedrock}" = "true" ]; then
    echo "  Backend:     AWS Bedrock (profile: ${AWS_PROFILE:-default}, region: ${AWS_REGION:-${AWS_DEFAULT_REGION:-unset}})"
  else
    echo "  Base URL:    ${CLAUDE_CODE_BASE_URL}"
  fi
  echo "  Max turns:   ${claude_code_max_turns}"
  echo "Working directory: $(pwd)"
  echo ""

  local claude_code_exit_code=0
  local claude_code_log
  claude_code_log="$(new_agent_log_file "claude-code")"
  # Session resume: if .claude-session-id exists from a previous run, continue that session.
  local claude_resume_args=()
  local claude_is_resuming=false
  if [ -f ".claude-session-id" ]; then
    local prev_session_id
    prev_session_id="$(cat .claude-session-id | tr -d '[:space:]')"
    if [ -n "${prev_session_id}" ]; then
      claude_resume_args=(--resume "${prev_session_id}")
      claude_is_resuming=true
      echo "♻️  Resuming Claude session: ${prev_session_id}"
    fi
  fi

  # agents#898: resuming is an optimization. A session id from another machine (the file can travel through
  # git, CI runners are ephemeral) makes `claude --resume` fail with 0 turns; retry ONCE without it.
  local claude_attempt=1
  while true; do
    set +e
    if [ "${claude_is_resuming}" = "true" ]; then
      # On a genuine resume, don't paste the full prompt back into the message
      # body — a resumed model can pattern-match repeated text as "already
      # seen" and skim past it. Instead point it at the actual prompt file on
      # disk and require it to Read that file fresh. See ensure_prompt_file()
      # and resumed_session_reread_pointer_notice() in _common.sh.
      local claude_prompt_file claude_cleanup_prompt_file=false
      claude_prompt_file="$(ensure_prompt_file)"
      if [ ! -f "${PROMPT_ARG}" ]; then
        claude_cleanup_prompt_file=true
      fi
      local claude_prompt_stdin_file
      claude_prompt_stdin_file="$(mktemp)"
      resumed_session_reread_pointer_notice "${claude_prompt_file}" > "${claude_prompt_stdin_file}"
      echo "Running: claude --allowedTools ${claude_allowed_tools} --output-format stream-json --verbose --model ${claude_code_model} --max-turns ${claude_code_max_turns} -p (resumed session: pointer to ${claude_prompt_file})"
      echo ""
      claude --allowedTools "${claude_allowed_tools}" \
        --output-format stream-json \
        --verbose \
        --model "${claude_code_model}" \
        --max-turns "${claude_code_max_turns}" \
        ${claude_resume_args[@]+"${claude_resume_args[@]}"} \
        ${PASS_ARGS[@]+"${PASS_ARGS[@]}"} \
        -p < "${claude_prompt_stdin_file}" \
        2>&1 | tee "${claude_code_log}"
      claude_code_exit_code=${PIPESTATUS[0]}
      rm -f "${claude_prompt_stdin_file}"
      if [ "${claude_cleanup_prompt_file}" = "true" ]; then
        rm -f "${claude_prompt_file}"
      fi
    elif [ -f "${PROMPT_ARG}" ]; then
      echo "Running: claude --allowedTools ${claude_allowed_tools} --output-format stream-json --verbose --model ${claude_code_model} --max-turns ${claude_code_max_turns} -p (prompt: ${PROMPT_BYTES} bytes via stdin)"
      echo ""
      # Use stdin redirect to avoid "Argument list too long" for large prompts (E2BIG).
      claude --allowedTools "${claude_allowed_tools}" \
        --output-format stream-json \
        --verbose \
        --model "${claude_code_model}" \
        --max-turns "${claude_code_max_turns}" \
        ${claude_resume_args[@]+"${claude_resume_args[@]}"} \
        ${PASS_ARGS[@]+"${PASS_ARGS[@]}"} \
        -p < "${PROMPT_ARG}" \
        2>&1 | tee "${claude_code_log}"
      claude_code_exit_code=${PIPESTATUS[0]}
    else
      echo "Running: claude --allowedTools ${claude_allowed_tools} --output-format stream-json --verbose --model ${claude_code_model} --max-turns ${claude_code_max_turns} -p (inline prompt: ${PROMPT_BYTES} bytes)"
      echo ""
      claude --allowedTools "${claude_allowed_tools}" \
        --output-format stream-json \
        --verbose \
        --model "${claude_code_model}" \
        --max-turns "${claude_code_max_turns}" \
        ${claude_resume_args[@]+"${claude_resume_args[@]}"} \
        ${PASS_ARGS[@]+"${PASS_ARGS[@]}"} \
        -p "${PROMPT}" \
        2>&1 | tee "${claude_code_log}"
      claude_code_exit_code=${PIPESTATUS[0]}
    fi
    if [ "${claude_is_resuming}" = "true" ] && [ "${claude_code_exit_code}" -ne 0 ] \
       && grep -q "No conversation found with session ID" "${claude_code_log}" 2>/dev/null; then
      echo "⚠️  Stored Claude session ${prev_session_id} cannot be resumed here — starting a fresh session."
      rm -f .claude-session-id
      claude_resume_args=()
      claude_is_resuming=false
      claude_attempt=$((claude_attempt + 1))
      claude_code_log="$(new_agent_log_file "claude-code")"
      continue
    fi
    break
  done
  set -e

  record_codegraph_usage "${claude_code_log}"

  # Claude Code's stream-json output carries aggregate usage in the final
  # result.modelUsage object. Normalize it to the same provider-neutral JSON
  # schema used by the Jira token-usage comment helper. Reporting is strictly
  # best-effort and must never replace the Claude process exit code.
  local provider_script_dir usage_name usage_file usage_exit_code manifest_exit_code
  provider_script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  usage_name="${AI_AGENT_USAGE_NAME:-claude-code}"
  usage_file="outputs/${usage_name}_usage.json"
  rm -f "${usage_file}" 2>/dev/null || true
  usage_exit_code=0
  python3 "${provider_script_dir}/claude_usage.py" "${claude_code_log}" "${usage_file}" || usage_exit_code=$?
  if [ "${usage_exit_code}" -eq 0 ]; then
    manifest_exit_code=0
    record_usage_file "${usage_file}" || manifest_exit_code=$?
    if [ "${manifest_exit_code}" -ne 0 ]; then
      echo "⚠️  Claude token usage was extracted but could not be added to the manifest (exit ${manifest_exit_code}); continuing with agent exit ${claude_code_exit_code}."
    fi
  else
    echo "⚠️  Claude token usage could not be recorded (extractor exit ${usage_exit_code}); continuing with agent exit ${claude_code_exit_code}."
  fi

  # Save session ID for the next run to resume from.
  local saved_session_id
  saved_session_id="$(grep -o '"session_id":"[^"]*"' "${claude_code_log}" 2>/dev/null | head -1 | grep -o '"[^"]*"$' | tr -d '"')"
  if [ -n "${saved_session_id}" ]; then
    echo "${saved_session_id}" > .claude-session-id
    echo "💾 Claude session saved: ${saved_session_id}"
  fi

  echo "Full transcript saved to: ${claude_code_log}"

  echo ""
  echo "=== Agent completed with exit code: $claude_code_exit_code ==="
  return $claude_code_exit_code
}

#!/usr/bin/env bash
# Install the agent_memory CLI (IstiN/flutter_agent_memory) — git-friendly,
# tag-indexed agent memory with deduplication, tombstones, MEMORY.md
# consolidation, and MemoryRevisitPass curation.
#
# Primary source: GitHub Releases of IstiN/flutter_agent_memory — the
# platform bundle (agent_memory-<os>-<arch>.tar.gz / .zip) carries
# bin/agent_memory + lib/ (native sqlite3/litertlm shared libraries load from
# ../lib relative to the executable, zero Dart SDK required at runtime).
#
# Usage:
#   agent-memory.sh [version]        e.g. agent-memory.sh v0.4.1 (default: latest)
#   AGENT_MEMORY_VERSION=v0.4.1 agent-memory.sh
#   AGENT_MEMORY_INSTALL_DIR=... agent-memory.sh (default: ~/.flutter_agent_memory/app/bundle)
set -eu

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/_common.sh"

FAM_REPO="IstiN/flutter_agent_memory"
FAM_VERSION="${1:-${AGENT_MEMORY_VERSION:-latest}}"
FAM_BUNDLE_DIR="${AGENT_MEMORY_INSTALL_DIR:-${HOME}/.flutter_agent_memory/app/bundle}"
FAM_BIN_DIR="${FAM_BUNDLE_DIR}/bin"
FAM_VERSION_FILE="${FAM_BUNDLE_DIR}/version.txt"

echo "🧠 agent_memory CLI (${FAM_REPO})"

requested_fam_version() {
  local want="${FAM_VERSION}"
  if [ "${want}" = "latest" ] || [ -z "${want}" ]; then
    want="$(curl -fsSI "https://github.com/${FAM_REPO}/releases/latest" \
      | sed -n 's/^location: .*tag\/\([^[:space:]]*\).*/\1/ip' | tr -d '\r' || true)"
  fi
  echo "${want#v}"
}

installed_fam_version() {
  if [ -f "${FAM_VERSION_FILE}" ]; then
    tr -d '[:space:]' < "${FAM_VERSION_FILE}" | sed 's/^v//'
    return 0
  fi
  echo ""
}

if [ -x "${FAM_BIN_DIR}/agent_memory" ]; then
  HAVE="$(installed_fam_version)"
  WANT="$(requested_fam_version)"
  if [ -z "${WANT}" ] || [ "${HAVE}" = "${WANT}" ]; then
    register_path "${FAM_BIN_DIR}"
    echo "✅ agent_memory already installed: ${FAM_BIN_DIR}/agent_memory (${HAVE:-cached})"
    exit 0
  fi
  echo "🔄 agent_memory ${HAVE:-unknown} installed but ${WANT} requested — updating"
fi

echo "📥 Installing agent_memory (${FAM_VERSION})..."

install_from_github_release() {
  local os arch ext asset tmp tag url
  case "$(uname -s)" in
    Darwin) os="macos"; ext="tar.gz" ;;
    Linux)  os="linux"; ext="tar.gz" ;;
    MINGW*|MSYS*|CYGWIN*) os="windows"; ext="zip" ;;
    *) echo "  unsupported OS ($(uname -s)) for agent_memory bundle" >&2; return 1 ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64)  arch="x64" ;;
    *) echo "  unsupported arch ($(uname -m))" >&2; return 1 ;;
  esac
  asset="agent_memory-${os}-${arch}.${ext}"
  tmp="$(mktemp -d)"

  tag="${FAM_VERSION}"
  if [ "${tag}" = "latest" ] || [ -z "${tag}" ]; then
    url="https://github.com/${FAM_REPO}/releases/latest/download/${asset}"
  else
    case "${tag}" in v*) ;; *) tag="v${tag}" ;; esac
    url="https://github.com/${FAM_REPO}/releases/download/${tag}/${asset}"
  fi

  echo "  → ${url}"
  if ! curl -fsSL "${url}" -o "${tmp}/${asset}"; then
    rm -rf "${tmp}"
    echo "  release bundle download failed" >&2
    return 1
  fi

  rm -rf "${FAM_BUNDLE_DIR}"
  mkdir -p "${FAM_BUNDLE_DIR}"
  if [ "${ext}" = "zip" ]; then
    unzip -q "${tmp}/${asset}" -d "${FAM_BUNDLE_DIR}"
  else
    tar -xzf "${tmp}/${asset}" -C "${FAM_BUNDLE_DIR}"
  fi
  chmod +x "${FAM_BIN_DIR}/agent_memory" 2>/dev/null || true

  local resolved_ver
  resolved_ver="$(requested_fam_version)"
  if [ -n "${resolved_ver}" ]; then
    printf '%s\n' "${resolved_ver}" > "${FAM_VERSION_FILE}"
  fi
  rm -rf "${tmp}"
}

if install_from_github_release && [ -x "${FAM_BIN_DIR}/agent_memory" ]; then
  register_path "${FAM_BIN_DIR}"
  echo "✅ agent_memory installed: ${FAM_BIN_DIR}/agent_memory"
  exit 0
fi

echo "⚠️  agent_memory release bundle unavailable — falling back to upstream source installer..."
FAM_INSTALL_DIR="$(dirname "$(dirname "${FAM_BUNDLE_DIR}")")" \
  bash -c 'curl -fsSL "https://raw.githubusercontent.com/IstiN/flutter_agent_memory/main/install" | bash'

if command -v agent_memory >/dev/null 2>&1; then
  echo "✅ agent_memory installed: $(command -v agent_memory)"
elif [ -x "${FAM_BIN_DIR}/agent_memory" ]; then
  register_path "${FAM_BIN_DIR}"
  echo "✅ agent_memory installed: ${FAM_BIN_DIR}/agent_memory"
else
  echo "❌ agent_memory could not be installed." >&2
  exit 1
fi

#!/usr/bin/env bash
# Persist project agent memory (.fah/memory) onto the dedicated rolling branch
# (default: ai/memory-sync, zero open PRs) — unified across fa and agent_memory.
#
# Why a rolling branch instead of pushing straight to HEAD or main:
#   - Pushing to the PR branch mixed `.fah/memory` notes into product PR diffs,
#     causing cross-PR merge conflicts and risking loss if a PR was closed.
#   - Pushing straight to `main` fails on protected branches (`GH006` / rulesets)
#     OR moves `main` mid-flight, flipping open PRs to `BEHIND` and resetting CI.
#   - Staging deltas on `ai/memory-sync` (with atomic fetch + overlay retry)
#     makes fresh notes immediately visible to the next leg via pre-leg overlay,
#     while `smAgent` merges `ai/memory-sync` into `main` (under its bypass token)
#      ONLY right after a product PR merges or when 0 product PRs are open!
#
# Contract: invoke with `bash -e`; preserves extraheader security check and
# credential-helper trace from the stage-2 extraction.
  bash "${RUNNER_TEMP}/factory-kit/kit/install-source-git-credentials.sh" 2>/dev/null \
    || bash "${FACTORY_ROOT}/setup/install-source-git-credentials.sh"
  echo "── post-agent extraheader trace (must be empty) ──"
  git config --show-origin --get-all http.https://github.com/.extraheader | sed -E 's/^([^\t]*\t).*/\1<redacted>/; t; s/.+/<redacted> (unexpected line without origin)/' || true
  if git config --get-all http.https://github.com/.extraheader | grep -q .; then
    echo "::error::App-token extraheader reappeared after the agent session — a mid-run re-assertion would push as github-actions[bot]"
    exit 1
  fi

  MEMORY_DIR="${DMTOOLS_MEMORY_DIR:-.fah/memory}"
  MEMORY_SYNC_BRANCH="${DMTOOLS_MEMORY_SYNC_BRANCH:-ai/memory-sync}"
  BASE_BRANCH="${DMTOOLS_BASE_BRANCH:-}"
  if [ -z "${BASE_BRANCH}" ] && [ -f .dmtools/base-branch ]; then
    BASE_BRANCH="$(tr -d '[:space:]' < .dmtools/base-branch 2>/dev/null || true)"
  fi
  if [ -z "${BASE_BRANCH}" ]; then
    _def_ref="$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
    BASE_BRANCH="${_def_ref#origin/}"
  fi
  [ -n "${BASE_BRANCH}" ] || BASE_BRANCH="main"

  if [ -d "${MEMORY_DIR}" ] && [ -n "$(git status --porcelain -- "${MEMORY_DIR}")" ]; then
    MEM_SNAP="$(mktemp -d)"
    mkdir -p "${MEM_SNAP}/store"
    cp -a "${MEMORY_DIR}/." "${MEM_SNAP}/store/"
    # Collect any deleted tracked paths under MEMORY_DIR so tombstoned notes
    # are removed on the sync branch too.
    git status --porcelain -- "${MEMORY_DIR}" | awk '$1 == "D" || $2 == "D" { print $NF }' > "${MEM_SNAP}/deleted.txt" || true

    git config user.name "${GIT_AUTHOR_NAME:-dm.ai}"
    git config user.email "${GIT_AUTHOR_EMAIL:-dm.ai@epam.com}"

    PUSHED=0
    for attempt in 1 2 3; do
      MEM_WT="$(mktemp -d)"
      rm -rf "${MEM_WT}"
      git fetch --no-tags --depth 50 origin "+refs/heads/${BASE_BRANCH}:refs/remotes/origin/${BASE_BRANCH}" 2>/dev/null || true
      if git fetch --no-tags --depth 50 origin "+refs/heads/${MEMORY_SYNC_BRANCH}:refs/remotes/origin/${MEMORY_SYNC_BRANCH}" 2>/dev/null; then
        git worktree add --detach "${MEM_WT}" "refs/remotes/origin/${MEMORY_SYNC_BRANCH}" >/dev/null 2>&1
      elif git show-ref --verify --quiet "refs/remotes/origin/${BASE_BRANCH}"; then
        git worktree add --detach "${MEM_WT}" "refs/remotes/origin/${BASE_BRANCH}" >/dev/null 2>&1
      else
        git worktree add --detach "${MEM_WT}" HEAD >/dev/null 2>&1
      fi

      mkdir -p "${MEM_WT}/${MEMORY_DIR}"
      cp -a "${MEM_SNAP}/store/." "${MEM_WT}/${MEMORY_DIR}/"
      if [ -s "${MEM_SNAP}/deleted.txt" ]; then
        while IFS= read -r rel_del; do
          [ -n "${rel_del}" ] && rm -f "${MEM_WT}/${rel_del}"
        done < "${MEM_SNAP}/deleted.txt"
      fi

      git -C "${MEM_WT}" add -A -- "${MEMORY_DIR}"
      if git -C "${MEM_WT}" diff --cached --quiet; then
        echo "memory already in sync with ${MEMORY_SYNC_BRANCH}"
        git worktree remove --force "${MEM_WT}" 2>/dev/null || rm -rf "${MEM_WT}"
        PUSHED=1
        break
      fi

      git -C "${MEM_WT}" -c commit.gpgsign=false commit -m "chore(memory): sync agent project memory [skip ci]" >/dev/null
      if FA_GIT_GUARD_OFF=1 git -C "${MEM_WT}" push origin "HEAD:refs/heads/${MEMORY_SYNC_BRANCH}"; then
        echo "→ fa project memory synced to ${MEMORY_SYNC_BRANCH} (attempt ${attempt})"
        git worktree remove --force "${MEM_WT}" 2>/dev/null || rm -rf "${MEM_WT}"
        PUSHED=1
        break
      fi
      echo "memory push race on ${MEMORY_SYNC_BRANCH} (attempt ${attempt}/3) — retrying..."
      git worktree remove --force "${MEM_WT}" 2>/dev/null || rm -rf "${MEM_WT}"
    done
    rm -rf "${MEM_SNAP}"

    if [ "${PUSHED}" -ne 1 ]; then
      echo "::warning::memory push to ${MEMORY_SYNC_BRANCH} rejected after retries — kept in run only"
    fi
    # Clean local unstaged/untracked memory overlay deltas so post-run steps see a clean tree
    git checkout -- "${MEMORY_DIR}" 2>/dev/null || true
    git clean -fd -- "${MEMORY_DIR}" 2>/dev/null || true
  else
    echo "no new fa memory to persist"
  fi

  if [ -f .dmtools/credential-helper.log ]; then
    echo "── SOURCE_GITHUB_TOKEN helper invocations this run ──"
    cat .dmtools/credential-helper.log
  fi

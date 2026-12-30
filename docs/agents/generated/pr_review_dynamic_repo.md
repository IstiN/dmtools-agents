# Pr Review Dynamic Repo

PR review variant that resolves the target repository dynamically from the ticket instead of using a fixed project repository: the PR is looked up, checked out, reviewed and commented on in the repository named by the ticket.

It extends `pr_review.json` — all prompts, the review policy, the reviewer pool, the WIP / open-PR guards (`preJSAction` is inherited) and the verdict / label lifecycle are unchanged; only the pre-CLI setup and the post-action hooks are wrapped.

## How it works

Each JS hook is a separate GraalJS invocation in dmtools, so params mutations do not survive between hooks. The wrappers therefore run `resolveRepoFromTicket` and the base action in the same call:

- `preparePRForReviewDynamicRepo.js` — resolves the repo, writes the resolved `workingDir` to `.dmtools-target-workingdir`, then runs `preparePRForReview` (PR lookup, branch checkout, diff and input context) via the shared `js/common/dynamicRepoSetup.js` helper.
- `postPRReviewCommentsDynamicRepo.js` — re-resolves the repo, then runs `postPRReviewComments` (inline comments, general comment, verdict and ticket updates) against the resolved repository.

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `repoNameStrategy` — how the repository name is derived from the ticket (default `fromSummary`: the leading `[repo-name]` tag of the summary).
- `repositoriesFile` — path to the repository metadata file (default `.dmtools/repositories.json`), mapping repo name to `branch`, `gitlabGroup`/owner and optional `workingDir`.
- `dependenciesDir` — base directory for cloned repositories (default `./dependencies`); `workingDir` defaults to `{dependenciesDir}/{repo}` when the repositories file does not specify one.
- `targetRepository` — explicit repository override block (`owner`, `repo`, `baseBranch`, `workingDir`); when set, the resolver's result is applied on top of the project defaults via `configLoader`.
- `requireTargetRepo` — strict mode, **`true` in this variant**. The resolver is fail-open: a ticket whose summary carries no `[repo-name]` tag resolves no repository, and the project *default* repository would be used — the review would then be posted to a repository the ticket never named. With strict mode on, the leg aborts instead and posts a "Target Repository Not Resolved" comment on the ticket. Set it to `false` to fall back to the default repository (the behavior of the other dynamic-repo agents). PR-anchored runs (`pr-<n>`) are exempt — they are bound to the repository the job runs in.
- `checkOpenPR` — **`false` in this variant** (overrides the `pr_review` default `true`). The inherited `preJSAction` open-PR guard runs *before* the repository is resolved, so it would search the project default repository, find no PR and skip the ticket. The open PR is still verified against the resolved repository by `preparePRForReview`.

All other `pr_review` parameters (`responseTarget`, `reviewPolicy`, `autoStartRework`, `formalGithubReview`, `removeLabel`, …) apply unchanged.

## SM wiring

Add a rule to the project's SM config (`smRules` / `smRuleOverrides`) pointing `configFile` at `agents/pr_review_dynamic_repo.json`. Reuse the `pr_review` rule's idempotency pair — `skipIfLabel` and `addLabel` set to `sm_story_review_triggered`, the same value as the inherited `customParams.removeLabel` — so the rule re-arms after the review. Disable the default rule (`smRuleOverrides["agents/pr_review.json"].enabled: false`) so the two rules do not both pick up the same ticket. The WIP label is `pr_review_dynamic_repo_wip`.

_Human doc: [`agents/docs/agents/pr_review_dynamic_repo.md`](agents/docs/agents/pr_review_dynamic_repo.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `Teammate` |
| Config | `pr_review_dynamic_repo.json` |
| ContextId | `pr_review_dynamic_repo` |
| outputType | `—` |
| skipAIProcessing | `false` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/pr_review_dynamic_repo.md`](agents/snapshots/pr_review_dynamic_repo.md)

## Actions


### preCliJSAction: `preparePRForReviewDynamicRepo.js`

_Prepare PR for Review — Dynamic Repository variant (preCliJSAction)_

- Source: `agents/js/preparePRForReviewDynamicRepo.js`
- Parameters (customParams):
  - `allowApproveWithSuggestions`
  - `branchCreateFnPath`
  - `childQuestions`
  - `commentMarkup`
  - `contexts`
  - `dependenciesDir`
  - `dryRun`
  - `fields`
  - `importantBlocksApproval`
  - `jql`
  - `knowledgeRepoDir`
  - `maxReviewThreadsBeforeForceApprove`
  - `parentContextFetch`
  - `repoNameStrategy`
  - `repositoriesFile`
  - `requireTargetRepo`
  - `reviewPolicy`
  - `reviewPolicy.identity`
  - `targetRepository`


### postJSAction: `postPRReviewCommentsDynamicRepo.js`

_Post PR Review Comments — Dynamic Repository variant (postJSAction)_

- Source: `agents/js/postPRReviewCommentsDynamicRepo.js`
- Parameters (customParams):
  - `aiRepository`
  - `allowApproveWithSuggestions`
  - `autoStartRework`
  - `autoStartReworkConfigFile`
  - `branchCreateFnPath`
  - `commentMarkup`
  - `configPath`
  - `contentOutput`
  - `contentOutput.target`
  - `customStatuses`
  - `dependenciesDir`
  - `dryRun`
  - `formalGithubReview`
  - `importantBlocksApproval`
  - `knowledgeRepoDir`
  - `localTeammate`
  - `maxAutoReworkRounds`
  - `maxReviewThreadsBeforeForceApprove`
  - `onApproved`
  - `projectKey`
  - `removeLabel`
  - `repoNameStrategy`
  - `repositoriesFile`
  - `requireTargetRepo`
  - `reviewPolicy`
  - `reviewPolicy.identity`
  - `smFallback`
  - `targetRepository`
  - `trackerProvider`


## LLM step

- outputType: `none`
- Prompt snapshot: `agents/snapshots/pr_review_dynamic_repo.md`

## Custom params

- `checkOpenPR`: `false`
- `requireTargetRepo`: `true`
- `allowApproveWithSuggestions` _(used by JS action)_
- `branchCreateFnPath` _(used by JS action)_
- `childQuestions` _(used by JS action)_
- `commentMarkup` _(used by JS action)_
- `contexts` _(used by JS action)_
- `dependenciesDir` _(used by JS action)_
- `dryRun` _(used by JS action)_
- `fields` _(used by JS action)_
- `importantBlocksApproval` _(used by JS action)_
- `jql` _(used by JS action)_
- `knowledgeRepoDir` _(used by JS action)_
- `maxReviewThreadsBeforeForceApprove` _(used by JS action)_
- `parentContextFetch` _(used by JS action)_
- `repoNameStrategy` _(used by JS action)_
- `repositoriesFile` _(used by JS action)_
- `reviewPolicy` _(used by JS action)_
- `reviewPolicy.identity` _(used by JS action)_
- `targetRepository` _(used by JS action)_
- `aiRepository` _(used by JS action)_
- `autoStartRework` _(used by JS action)_
- `autoStartReworkConfigFile` _(used by JS action)_
- `configPath` _(used by JS action)_
- `contentOutput` _(used by JS action)_
- `contentOutput.target` _(used by JS action)_
- `customStatuses` _(used by JS action)_
- `formalGithubReview` _(used by JS action)_
- `localTeammate` _(used by JS action)_
- `maxAutoReworkRounds` _(used by JS action)_
- `onApproved` _(used by JS action)_
- `projectKey` _(used by JS action)_
- `removeLabel` _(used by JS action)_
- `smFallback` _(used by JS action)_
- `trackerProvider` _(used by JS action)_

---
_Generated by js/agentDocGenerator.js_
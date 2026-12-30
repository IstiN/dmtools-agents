# Story Development Dynamic Repo

Story development variant that resolves the target repository dynamically from the ticket instead of using a fixed project repository.

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `targetRepository` — repository override block (`owner`, `repo`, `baseBranch`, `workingDir`) — run the work against this repository instead of the project default.
- `requireTargetRepo` — strict mode, default `false` (fail-open): when the strategy resolves no repository from the ticket, the project default repository is used. Set `true` to stop the leg instead of acting on the default repository.

_Human doc: [`agents/docs/agents/story_development_dynamic_repo.md`](agents/docs/agents/story_development_dynamic_repo.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `Teammate` |
| Config | `story_development_dynamic_repo.json` |
| ContextId | `story_development_dynamic_repo` |
| outputType | `—` |
| skipAIProcessing | `false` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/story_development_dynamic_repo.md`](agents/snapshots/story_development_dynamic_repo.md)

## Actions


### preCliJSAction: `preCliDevelopmentSetupDynamicRepo.js`

_Pre-CLI Development Setup — Dynamic Repository variant_

- Source: `agents/js/preCliDevelopmentSetupDynamicRepo.js`
- Parameters (customParams):
  - `aiRepository`
  - `artefactRepository`
  - `branchCreateFnPath`
  - `childQuestions`
  - `commentMarkup`
  - `contexts`
  - `dependenciesDir`
  - `developmentMode`
  - `developmentModeConfig`
  - `developmentModeConfig.adaptive`
  - `developmentModeConfig.plan`
  - `dryRun`
  - `feedbackLoop`
  - `feedbackLoop.qualityGates.gates`
  - `fields`
  - `jql`
  - `knowledgeRepoDir`
  - `parentContextFetch`
  - `repoNameStrategy`
  - `repositoriesFile`
  - `requireTargetRepo`
  - `restoreFromReleases`
  - `scmProvider`
  - `setupCommands`
  - `squashReworkWip`
  - `targetRepository`
  - `targetRepository.workingDir`


### postJSAction: `postDevelopTicketDynamicRepo.js`

_Post-Action Development — Dynamic Repository variant_

- Source: `agents/js/postDevelopTicketDynamicRepo.js`
- Side effects:
  - git push
- Parameters (customParams):
  - `aiRepository`
  - `artefactRepository`
  - `autoStartReview`
  - `autoStartReviewConfigFile`
  - `cacheToReleases`
  - `commentMarkup`
  - `configPath`
  - `contentOutput`
  - `contentOutput.target`
  - `customStatuses`
  - `dependenciesDir`
  - `developmentMode`
  - `developmentModeConfig`
  - `developmentModeConfig.adaptive`
  - `developmentModeConfig.plan`
  - `dryRun`
  - `feedbackLoop`
  - `legResponseContract`
  - `localTeammate`
  - `managedSubmodules`
  - `projectKey`
  - `providerTransientBackoffSec`
  - `pushSubmodules`
  - `removeLabel`
  - `removeLabels`
  - `removeLabels.forEach`
  - `repoNameStrategy`
  - `repositoriesFile`
  - `scmProvider`
  - `smFallback`
  - `squashReworkWip`
  - `targetRepository`
  - `targetRepository.workingDir`
  - `trackerProvider`


## LLM step

- outputType: `none`
- Prompt snapshot: `agents/snapshots/story_development_dynamic_repo.md`

## Custom params

- `aiRepository` _(used by JS action)_
- `artefactRepository` _(used by JS action)_
- `branchCreateFnPath` _(used by JS action)_
- `childQuestions` _(used by JS action)_
- `commentMarkup` _(used by JS action)_
- `contexts` _(used by JS action)_
- `dependenciesDir` _(used by JS action)_
- `developmentMode` _(used by JS action)_
- `developmentModeConfig` _(used by JS action)_
- `developmentModeConfig.adaptive` _(used by JS action)_
- `developmentModeConfig.plan` _(used by JS action)_
- `dryRun` _(used by JS action)_
- `feedbackLoop` _(used by JS action)_
- `feedbackLoop.qualityGates.gates` _(used by JS action)_
- `fields` _(used by JS action)_
- `jql` _(used by JS action)_
- `knowledgeRepoDir` _(used by JS action)_
- `parentContextFetch` _(used by JS action)_
- `repoNameStrategy` _(used by JS action)_
- `repositoriesFile` _(used by JS action)_
- `requireTargetRepo` _(used by JS action)_
- `restoreFromReleases` _(used by JS action)_
- `scmProvider` _(used by JS action)_
- `setupCommands` _(used by JS action)_
- `squashReworkWip` _(used by JS action)_
- `targetRepository` _(used by JS action)_
- `targetRepository.workingDir` _(used by JS action)_
- `autoStartReview` _(used by JS action)_
- `autoStartReviewConfigFile` _(used by JS action)_
- `cacheToReleases` _(used by JS action)_
- `configPath` _(used by JS action)_
- `contentOutput` _(used by JS action)_
- `contentOutput.target` _(used by JS action)_
- `customStatuses` _(used by JS action)_
- `legResponseContract` _(used by JS action)_
- `localTeammate` _(used by JS action)_
- `managedSubmodules` _(used by JS action)_
- `projectKey` _(used by JS action)_
- `providerTransientBackoffSec` _(used by JS action)_
- `pushSubmodules` _(used by JS action)_
- `removeLabel` _(used by JS action)_
- `removeLabels` _(used by JS action)_
- `removeLabels.forEach` _(used by JS action)_
- `smFallback` _(used by JS action)_
- `trackerProvider` _(used by JS action)_

---
_Generated by js/agentDocGenerator.js_
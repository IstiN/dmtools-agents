# story questions

Collects open business questions for a story and creates them as question sub-tickets assigned for review.

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `autoStartQuestionAnswer` — when `true`, automatically trigger the question-answering workflow for created question tickets.
- `autoStartQuestionAnswerConfigFile` — agent config file used for the auto-started question-answering workflow.
- `priorityMap` — maps question priorities to tracker priority names.
- `postQuestionsSummary` — when `true`, also post one comment on the story that lists every question with its recommended decision. The question sub-tasks stay the place to answer.

## Questions mode

Set `jira.questionsMode` in `.dmtools/config.js`:

- `'subtasks'` (default) — one `[Q]` sub-task per question. `po_refinement` answers them, and `story_ba_check` waits until all are Done.
- `'comment'` — one comment on the story with every question and its recommended decision. No sub-tasks are created, and `po_refinement` has nothing to do.
  - A human replies in comments, then adds the `questions_answered` label (`labels.QUESTIONS_ANSWERED`).
  - `story_ba_check` keeps the story in PO Review until that label is set. If the agent asked no questions, the story moves on at once.
  - Later agents read the comment and the replies through `existing_questions.json`, as one entry whose `answer` holds the replies.
  - Replies that start with `h3.` or look like a token usage line (`[agent]: {...}`) are ignored.

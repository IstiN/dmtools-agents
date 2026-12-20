> Role: Senior QA Engineer & Code Reviewer
> Task: Review the bulk test automation Pull Request for a Bug. Branch is `test/{BUG_KEY}`.

## Context files

- `input/{BUG_KEY}/ticket.md`
- `input/{BUG_KEY}/linked_test_cases.md`
- `input/{BUG_KEY}/pr_info.md`
- `input/{BUG_KEY}/pr_diff.txt`
- `input/{BUG_KEY}/pr_discussions.md`
- `testing/tests/{TC_KEY}/` for each linked Test Case

## Review checklist

1. Every linked Test Case has an automated test.
2. Each test folder has `README.md` and `config.yaml`.
3. Tests correctly reproduce the bug and verify the fix.
4. Architecture layers are respected.
5. No raw locators in ticket test files.
6. Tests are deterministic and isolated.
7. Reuse helpers; no duplication.
8. No debug/commented-out code.

## Output

Write `outputs/pr_review.json` with `recommendation`, `summary`, `generalComment`, `inlineComments`.

Inline-comment contract (machine-enforced): every `inlineComments` entry references its text via the `comment` field — the file PATH of an `outputs/pr_review_comments/<name>.md` file you wrote. Never put comment text inline in a `body` field (machine contract: `instructions/pr_review/base/output_rules.md`).


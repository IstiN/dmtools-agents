# TDD Test Directory Rules

Write your failing test in the repository's existing test tree that matches the smallest test crossing the defect boundary:

- Default: the unit-test tree — discover it from the existing build and test configuration and from nearby tests for the code being changed.
- Follow the naming, layout, and test-runner conventions already established in that directory.
- Use a higher-level existing tree (for example, the integration-test tree) only when unit-level mocks cannot reproduce the defect — for example, a database constraint or a schema migration must actually execute to reproduce the failure.

❌ **Never** place development TDD tests under `testing/`.
`testing/` is owned by test-automation agents (regression probes, workflow observation tests, accessibility gates, etc.). If your production changes break existing tests there, leave them untouched and mention the breakage in `outputs/response.md` so the test-automation agent can update them.

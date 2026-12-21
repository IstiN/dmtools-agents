# TDD Test Directory Rules

Write your failing test in the repository's existing test tree that matches the defect boundary:

- Discover the test directory from the existing build and test configuration and from nearby tests for the code being changed.
- Follow the naming, layout, and test-runner conventions already established in that directory.
- The unit-test tree is the default; use a higher-level existing tree (e.g. integration tests) only when unit mocks cannot reproduce the defect.

❌ **Never** place development TDD tests under `testing/`.
`testing/` is owned by test-automation agents (regression probes, workflow observation tests, accessibility gates, etc.). If your production changes break existing tests there, leave them untouched and mention the breakage in `outputs/response.md` so the test-automation agent can update them.

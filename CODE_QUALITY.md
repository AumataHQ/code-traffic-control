# Code quality

These are the checks and review expectations for a CTC change. Run them from the repository root.

## Tests and regressions

- Run `npm test` for the Node tests and the Python suites run by `test/run.js`.
- Add or update tests for changed behavior. Reproduce a bug before fixing it when practical, and keep the regression test with the fix.
- Run `npm run test:page` after `npm ci && npx playwright install chromium` for page changes. It starts isolated towers and exercises the page in Chromium.
- Run `python3 test/reporter.py` and `python3 test/replay.py` on a machine with T3 Code history when the change affects the reporter or flight rules. These read local records; do not publish their raw output or private history.

Small, synthetic fixtures belong in tests. Tests should not depend on the details of a contributor's machine unless the command explicitly requires local history.

## Lint and responsive checks

- Run `npm run lint` and resolve findings in touched code. A passing test suite does not replace lint.
- For page changes, check the affected views at desktop and phone widths, including narrow screens and the wall or reduced-motion view when relevant. Confirm text is readable, controls remain usable, and there is no unintended overflow. Record what you checked in the pull request.

## Documentation

Update the README or relevant `docs/` page when a change alters behavior, commands, setup, configuration, or the data reported from a machine. Keep public documentation free of private hostnames, credentials, and operational details. Cross-check links and examples.

## Review and sensitive changes

Keep pull requests focused and explain verification evidence. Before merge, review the diff for unintended data exposure, error handling, access control, and backward compatibility with mixed tower and reporter versions.

Changes involving network access, authentication or viewer permissions, the content sent off a machine, cleanup actions, token handling, setup/install scripts, or database storage need an independent review by someone other than the author. Reviewers should check the trust boundary as well as the feature behavior. Resolve review findings and rerun the affected checks before merge.

Never include secrets, local databases, real session history, or unrelated refactoring in a change.

## Summary

What problem does this change solve, and how does it solve it?

Closes #

## Checks run

Tick each check you ran and note any relevant result:

- [ ] `npm test`
- [ ] `npm run test:page` (after installing the Playwright browser)
- [ ] `npm run lint`
- [ ] `python3 test/reporter.py`
- [ ] `python3 test/replay.py`
- [ ] Responsive or affected-layout checks (describe below)
- [ ] Documentation updated, if behavior or setup changed

Notes:

## Risk and review

- Does this change network access, authentication or viewer permissions, cleanup actions, token handling, setup/install scripts, or data sent from a machine?
- Which areas and paths changed, and who covers each area?
- Does this affect storage or CI and release permissions?
- Is independent review required? If exempt, explain why. Otherwise fill in the evidence below or mark it pending.
- Does this affect codetrafficcontrol.com? Note the affected website content (such as copy, screenshots, or links) or why no update is needed. Maintainers handle website updates and publication.
- Are any private paths, credentials, local databases, or real session records excluded from this pull request?

### Independent review evidence

Choose one route. No self-review. Keep evidence public-safe and refresh it after each new commit.

- Direct review — give the independent reviewer's GitHub handle and a permalink to their detailed review or signed-in comment for the full head SHA.
- Maintainer relay — give both the independent GitHub reviewer's handle and review permalink for the exact head SHA, and the independent agent's detailed report below for that same SHA. Name the agent as report author and the maintainer as relayer. Keep the GitHub review separate from the agent's report.

For direct review, link to the following details. For a relay, include them here.

- Report author and, if applicable, relaying maintainer
- Full reviewed head SHA and scope
- Checks, results and limitations
- Findings, resolution links and verdict

## Screenshots or examples

Add sanitized examples if they help explain the change.

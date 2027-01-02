# Contributing to CTC

Thanks for helping improve Code Traffic Control. CTC is maintained in [AumataHQ/code-traffic-control](https://github.com/AumataHQ/code-traffic-control).

Follow the [code of conduct](CODE_OF_CONDUCT.md) in all project spaces.

## Find the right reviewer

AumataHQ maintains CTC. Name the affected area and paths in your pull request. Check recent merged changes to those paths for active reviewers. If ownership is unclear, ask repository maintainers to route the change in the pull request.

- For tower, access or storage changes, include the server and data paths involved.
- For reporter, collector or setup changes, name the affected host roles and platforms.
- For the page and documentation, identify the view or command and the implementation it describes.
- For CI or release changes, involve a maintainer familiar with the affected workflow and its permissions.

For changes spanning areas, cover both sides of each interface. Past authorship alone grants no merge rights. Follow the [independent review procedure](CODE_QUALITY.md#independent-review-evidence) for sensitive changes.

## Before you start

- Check existing issues and pull requests before opening a new one.
- For bugs, describe what you expected, what happened, and a minimal reproduction. Remove private paths, prompts, tokens, database records, and other sensitive data from logs and screenshots.
- For security vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of filing a public issue.
- Keep changes focused. If you are planning a larger change, open an issue first so the approach can be discussed.

## Running tests and quality checks

Use Node 22.13 or newer and Python 3.9 or newer. Run commands from the repository root.

```sh
npm test
npm ci && npx playwright install chromium
npm run test:page
python3 -m pip install ruff==0.17.8
npm run lint
python3 .github/scripts/test-history.py
# Optional checks on a machine with local T3 history
python3 test/reporter.py
python3 test/replay.py
```

`npm test` needs no installed dependencies. `npm run test:page` uses the Playwright Chromium browser installed by the preceding command. `python3 test/reporter.py` and `python3 test/replay.py` read a local T3 Code history, so run them only on a machine with test-safe records and never attach its raw output or database to a pull request. `npm run lint` is a separate quality check; run it even if a previous command already passed.

When changing behavior, add or update tests and regression coverage. For page changes, check the affected layouts at desktop and phone sizes and include the checks you ran in the pull request. Keep documentation in sync when behavior, setup, or privacy-related data changes. Read [CODE_QUALITY.md](CODE_QUALITY.md) for the review expectations.

## Pull requests

Use [the pull request template](.github/pull_request_template.md). Explain the problem, the change, and the checks you ran. Link an issue when one exists. Call out changes to network access, authentication or viewer permissions, data sent off a machine, configuration, or other sensitive behavior so they receive independent review.

Security reports, credentials, private data, and unrelated cleanup belong outside the patch. Do not include generated databases or local state.

## License

By contributing, you agree that your contribution may be distributed under the repository's [MIT license](LICENSE).

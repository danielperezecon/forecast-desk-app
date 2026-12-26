# Contributing

Use a topic branch and one pull request per change. Describe the user decision you improved and include a reproducible example with synthetic data. For a bug fix, include a test that fails before the fix. For a UI change, show the affected view at desktop and mobile widths.

## Run the checks

Use Node.js 24.12 or later within 24.x, npm and GNU Make. Run these commands from the repository root in an isolated checkout with the system libraries Chromium needs.

```sh
npm ci --ignore-scripts
./node_modules/.bin/playwright install chromium
make verify
```

For packaging changes, review the [source inventory](docs/source.md), keep build inputs explicit, and verify both documented starts on a disposable runner. Do not upload layers, backups or raw inspection logs.

Report the tested commit, actual results and anything you could not run. Keep the original replay intact. Explain any change to pricing rules, event handling or approval behavior and add boundary tests. Commit the lockfile with dependency changes.

Keep local databases, secrets, session state and raw browser traces out of commits. Follow [the security policy](SECURITY.md) for sensitive reports.

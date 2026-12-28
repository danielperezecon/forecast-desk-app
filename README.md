# Forecast Desk

Forecast Desk lets revenue teams compare a usage forecast with the evidence behind a fixed offer.

https://github.com/user-attachments/assets/7c8b8b71-1095-4cb5-8b0f-6a078a4e5604

[Watch the Forecast Desk launch video (41 seconds)](https://github.com/user-attachments/assets/7c8b8b71-1095-4cb5-8b0f-6a078a4e5604)

**Synthetic example · authenticated workspace.** A late delivery raised projected usage from **180,000 to 195,000 units**. The approved price stayed at **$170,000**. Choose **View revision 3** to find `meter / late` in History.

[Try the simulation](#try-a-simulated-correction) · [Reproduce the approval](#reproduce-the-approval) · [Walkthrough](docs/walkthrough.md) · [Engineering case study](docs/case-study.md)

## Evaluate with Docker

Start in a clean source directory on **Linux x86-64** as an ordinary user. Use local Docker Engine 28+ (default context, BuildKit), Compose plugin 2.30+, Bash, GNU core utilities, `cmp` (GNU diffutils), awk, flock and a browser. The first build needs Docker Hub and npm registry access. No host Node, PostgreSQL or cloud account required. Keep everything on loopback. Use **separate browser profiles** for the demo, seller and reviewer: cookies ignore ports.

### Try a simulated correction

```sh
docker compose up --build --wait
```

Open [localhost:3417](http://localhost:3417). As **Seller**, choose **Submit for review**. Switch to **Reviewer** and choose **Record late event**. The forecast rises to 195,000 and the $170,000 proposal returns to draft v3. The correction reopens a pending decision, not an approved one.

Roles are simulated. `docker compose down` stops the demo and retains its SQLite volume. **Replay usage** works only in the browser tab.

### Reproduce the approval

Use a fresh installation. Prepare a regular file you own outside the checkout, **not a symlink**, mode `0600`. Supply two different synthetic passwords, seller then reviewer, each 16–96 printable non-space ASCII characters followed by a newline. Keep them securely for sign-in. Substitute the absolute file path below.

```sh
./bin/fd up
./bin/fd provision /absolute/path/to/protected-file
./bin/fd status
```

Remove the disposable input after provisioning. Open the printed **North** link on `http://127.0.0.1:3418` in two fresh profiles. Sign in as `seller@example.invalid` and `reviewer@example.invalid`. No public signup.

[Follow the two imports](docs/walkthrough.md): import [base.ndjson](docs/samples/base.ndjson), submit the proposal, approve independently, save the originals, then append [late.ndjson](docs/samples/late.ndjson). Use `./bin/fd backup` before `./bin/fd stop`. Stop retains the source volume. See [restore, restart and troubleshooting](docs/local-installation.md#backup-restore-and-upgrade).

Tested configuration: Linux x86-64, Docker Engine 28.0.4, Compose 2.38.2, Chromium 161.0.8219.4, Node 24.24.0 and PostgreSQL 18.7 in the Docker evaluation. Only protected-file provisioning was verified. Neither mode is for production.

[Operator guide](docs/local-installation.md) · [Source inventory](docs/source.md) · [Comparison brief](docs/next-issue.md) · [Policy experiment](lab/README.md) · [Checks](CONTRIBUTING.md) · [Limitations](SECURITY.md)

## Run locally

### Native developer workflow

Use Node.js 24.12 or newer within 24.x, npm and GNU Make. This local app uses synthetic data, client-selectable roles and a single SQLite review. No external API keys. Never expose it or use real records.

```sh
npm ci --ignore-scripts
make dev
```

Open [the app](http://127.0.0.1:3417). For compiled mode, stop the dev server and run `make production` then `make demo` instead. Each `make demo` session starts in a fresh ignored .demo-* directory. Development and `npm start` share .data/next-demo.sqlite. Stop any running instance before a new build.

## Reproduce the decision

1. Open a fresh demo in tab A. The next 30 days cost $200,000 at list for 200,000 units. The initial 15% discount gives a $170,000 fixed proposal.
2. Five delivered records contain 180,000 units over 20 days. Subtract a 36,000-unit retry and 24,000 sandbox units. A simple estimate falls from 270,000 to 180,000 units. The calculation projects a 20-day pace onto 30 days. It makes no claim about recognized revenue or future accuracy.
3. In A submit as Seller, then choose Reviewer. Keep the pending version 2 open. Open the same URL in tab B. As Reviewer, record the late 10,000-unit delivery for day 18.
4. In A approve against the old version. The server refuses with HTTP 409. Refresh to see the revised forecast of 195,000. Switch to Seller and resubmit. Refresh B and approve version 4. Replay the delivery in B. History still has five entries.
5. The hypothetical policy routes discounts over 10% or utilization under 80% to review. Here, any first late correction reopens a proposal. Nothing can be signed. The separate lab explores when a review would waste time.

## Compare usage without changing the review

Choose **Compare usage** or open [the comparison lab](http://127.0.0.1:3417/compare). The default shows two corrections against one approval. Use Tab and Enter to choose an independent case. For a direct link use `/compare/` followed by `retry`, `later`, `small`, `drift`, `threshold` or `signed`. Unknown paths return 404.

Each page is built from local versioned examples, not the current review or a discount preview. The low-usage example has its own approval. The signed example is hypothetical. The lab proposes actions but cannot take them: the running review still reopens on its first late correction and rejects stale writes.

## Replay imported history

Choose **Replay usage** or open [historical replay](http://127.0.0.1:3417/replay). Download the synthetic CSV or NDJSON sample and drop it back in. Compare Aster Labs at the end of day 20 and day 22, then choose **1 ms before receipt** and **At receipt** to isolate the first late arrival. Inspect whole-file quality separately from what was known at each cutoff, then export the selected comparison. Imports stay in the tab and never update the review. See the [v1 file contract, examples and benchmark](replay/README.md).

## Verify and record

```sh
make doctor
make check
./node_modules/.bin/playwright install chromium --only-shell
make verify
```

Use a machine with Chromium libraries. If a compatible browser is already installed, set FD_CHROMIUM to its executable path instead of downloading. Presence alone does not establish a working browser. See [contributing](CONTRIBUTING.md).

| Command | Evidence |
| --- | --- |
| make check | Dependency-free Node tests and a clean reference HTTP replay with restart |
| make verify | Previous checks, strict TypeScript, Next production build and live Playwright workflow in isolated contexts, including restart, all six read-only comparisons and local import/replay |
| make capture | Re-run the browser workflow after compiling and save PNGs under ignored artifacts/ |
| make reel | Re-run capture and turn the verified frames into a silent 48-second slideshow. Requires FFmpeg with libx264. |
| make demo | Start an already compiled copy on loopback with fresh synthetic state |
| make profile | A local calculation microbenchmark, independent of HTTP response times |
| make reference | Minimal pre-Next reference app on the same port. Stop Next first. |

## Boundaries

- The React app and reference server share core.ts and store.ts. Only the Next API is used by the React app. The older client remains under reference/ as a regression fixture.
- GET /api/v1/review accepts optional discountBps for a preview. POST /api/v1/actions accepts exactly action, version and discountBps. The caller chooses X-Demo-Role. No identity, tenant isolation or separation of duties is provided. A production service must derive permissions from authenticated membership.
- The saved review has one fictional account, one fixed late delivery, fixed terms and one policy. SQL transactions append snapshots. Each proposal binds its version to a decision. A real contract would need an immutable signed snapshot and linked follow-up.

MIT. Independent demonstration.

## Separate PostgreSQL proof

[Database boundary and recovery](docs/postgres.md) describes the isolated PostgreSQL 18 tests. The SQLite demo and in-tab replay require no database service. The [separate authenticated target](docs/postgres.md#authenticated-reads) signs in pre-provisioned synthetic users with Better Auth. Open the same offer in two workspace tabs: North shows the fixed offer, South only projected usage. North sellers can submit the offer for independent approval. Sellers can confirm [one synthetic usage import](docs/postgres.md#commercial-evidence) at a time. Reviewers can compare the approved snapshot with later evidence without changing the fixed offer.

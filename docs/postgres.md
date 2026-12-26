# Decision: a separate PostgreSQL boundary

Keep the local review, reference replay and in-tab importer on their existing paths.
None of them connects to PostgreSQL.
The separate database tests assume disposable PostgreSQL 18, Node 24.12+ on 24.x and pg 8.23.1.

## Bootstrap and repair

One database per installation, shared business tables. Provision roles and schemas
before migrating. The `postgres/fixture.ts` module's `provision` and `fresh` functions show the
bootstrap for an empty, disposable cluster. Never give these setup rights to a web
process. Revoke public database and public schema privileges, including temporary
object creation. Runtime roles get CONNECT, not CREATE. Use different credentials:

| Role | Boundary |
| --- | --- |
| `fd_fixture` | Disposable service administrator only; creates principals, seeds and inspects synthetic rows. |
| `fd_migrate` | Dedicated login owning `changes`; can explicitly assume the three non-login owners. |
| `fd_data_owner` | Owns `business`, including forced row security on every table. |
| `fd_access_owner` | Owns `permissions`, the membership resolver and a restricted usage view; can reference account keys and read scoped offer identifiers and period keys only. |
| `fd_identity_owner` | Owns the four Better Auth tables in `identity`. |
| `fd_identity` | Reads users and credential accounts and manages database sessions. Cannot provision accounts or read business data. |
| `fd_domain` | Executes the resolver, reads permitted business rows and can insert or update scoped synthetic offers as seller. No membership table access. |

Call `migrate` with a dedicated connected `pg.Client` as `fd_migrate`, never at
web startup. Append lexically ordered, numbered SQL files without transaction
control. One advisory lock serializes changes. Digests protect the applied history
against accidental edits. A failure rolls back the batch and history together:
repair the unapplied file or bootstrap problem and run again. For a committed change,
append a forward repair; do not rewrite history. Recovery here means replaying the
chain in a new database, restoring synthetic rows in parent order and comparing all
rows and scoped reads. It is not a production backup or disaster recovery drill.

## Request boundary

`inAccount` is for trusted server code only. Bind an opaque actor from a verified
session, not an HTTP field. A UUID identifies a workspace, not a customer account.
Lock the one matching membership for the requested workspace and account before
setting transaction-local scope. One client holds that lock until commit or rollback.
The callback must use that client, bind parameters, filter by scope and leave
transaction control to the wrapper. Settings protect against a missing filter,
not arbitrary SQL by someone with the server credential. Composite keys enforce
parent scope even where referential checks bypass row policies. Usage access sees
projected units but not the fixed offer price. A forecast is not revenue.

## Reproduction

Run `npm ci --ignore-scripts`, `make check` and `make verify` for the local demo.
The guarded `postgres/boundary.test.ts` fixture requires a disposable service. It tests policy enforcement, rollback and recovery. In the synthetic example FD-001 appears in both workspaces.
Expect zero matches updating a hidden row, 42501 for a row move or mismatched
insert, and 23503 for an offer pointing at February present only in the other
workspace. A separate closed-client probe must get a replacement backend.

## Authenticated reads

`npm run build:hosted` compiles only `apps/hosted`. Next resolves the shared
lockfile, driver and transaction module from the repository root. The root demo
has its own routes, TypeScript scope and build output. Neither target needs a
running database during compilation. Never put runtime settings into the build.

The `apps/hosted/tests/browser.mjs` fixture requires an isolated disposable hosted service. Do not bypass its environment checks. For local use, follow the [installation guide](local-installation.md).

For an already provisioned disposable database, `npm run start:hosted` listens on
127.0.0.1:3418. Supply `FD_ORIGIN` (exactly `http://127.0.0.1:3418` for preview),
`FD_SECRET` (at least 32 random bytes, hex encoded), `FD_DATABASE`,
`FD_DATABASE_PORT`, `FD_IDENTITY_PASSWORD` and `FD_DOMAIN_PASSWORD` at runtime.
For this native command the database must be on loopback. The [container installation](local-installation.md) instead uses the internal service name `db`. Startup rejects missing settings and malformed
secrets. It also checks that the identity login can select session tokens and
the domain login can select references from the usage view, without fetching rows.
Either failed probe stops startup. Keep this in a fresh browser profile isolated from the demo: cookie
scope does not include port numbers. Only HTTPS origins permit non-preview
configuration; those cookies require secure transport. This is not a deployment.

Open `/w/{workspace UUID}/{encoded account}/{reference}` and sign in. Links
come from the fixture, not a global workspace selection. For the same FD-001,
North has 180,000 projected units and a fixed $170,000 offer; South has 195,000
projected units and no pricing fields. The JSON path uses `/api/offers/` instead
of `/w/`. Adding `/pricing` requests price access explicitly. Expect 401 without
a database session, 403 for a usage member requesting that action and 404 for
an unknown or inaccessible resource. Refreshing rechecks membership. Revocation
does not retroactively erase data already seen. Sign out removes the database
session. No public registration, email delivery, OAuth or organization plugin.

Better Auth 1.7.32 and pg 8.23.1 use separate identity and domain pools. The
matching `auth@1.7.32` generator (`generateKyselySchema` from `auth/api`) produced
the empty PostgreSQL schema offline. Migration 002 qualifies those tables and
foreign keys in `identity`, adds runtime grants and exposes only offer keys and
periods through a security-barrier view for usage members. The view owner has
column grants and a scoped read policy, not access to prices. The browser test
checks Better Auth's migration diff against the real migrated schema. Review
future generator output into the same numbered SQL chain; never invoke a second
migration runner. The runtime cannot change credentials or create accounts.

Only cookies reach the session lookup. The server validates the host and origin,
requires a custom header and size-limited JSON for session changes, ignores proxy
identity headers and prevents private response caching. The pilot limits requests
and login attempts across one process, not a distributed deployment. A shared
rate limiter, real identity lifecycle and deployment security remain out of scope.

## Independent approval

On the authenticated offer page a seller submits the fixed proposal. A different
reviewer refreshes the same URL, inspects the terms, projected usage, evidence
revision and policy, then approves. Expand a history row to inspect its actor,
recorded time and frozen values. The demo remains separate. These decisions are
synthetic, not signatures. Workspace administration alone grants no pricing rights.

Migration 003 adds a policy version on the account, terms on the offer and two
append-only runtime tables. The migration derives discounts only for existing
prices exactly representable under the fixed $200,000 list and 0–25% discount.
Provision new offers with an explicit discount. Missing discounts preserve the existing read but
fail closed for commands; repair them with a reviewed forward migration. Issuing new terms
or policy rules requires advancing their versions. There is no editing endpoint.

`POST /api/offers/{workspace}/{account}/{reference}` takes only `command`
(`submit` or `approve`), a UUID `requestId` and the `expected` object from the
signed-in read. The latter includes the proposal, terms, evidence and policy
versions and a comparison digest of the actor, resource, latest decision identity and calculated inputs.
It is not a credential. The server verifies the database session and reuses the
account transaction. Lock order under READ COMMITTED:

1. Share-lock the actor's current membership for that workspace and account.
2. Share-lock the account policy, then the existing period for the offer.
3. Exclusively lock the offer, checking it still belongs to that period.
4. Check for an authorized receipt, then read the current versions and history
   in a fresh statement. Recalculate integer cents and utilization with the
   shared domain function. Reject inconsistent terms and stale data. A changed
   pending offer requires resubmission. Never approve the current submitter's
   own version, even if they now have reviewer access.

The narrow owner function locks rows without granting policy or period updates
to the web login. Forced row policies scope the locks and history. Each decision
row holds its own snapshot and audit facts. A second insert records the receipt
in the same transaction. Workspace, account, reference, actor, command and ID
identify a retry; JSONB comparison ignores object key order. The response names
the stored command and version with `applied` or `replayed`. Changed arguments
or stale versions return 409. Refresh before making a new decision. A lost
response can be retried in the same page; after a reload inspect history instead.

The isolation test observes blockers using `pg_blocking_pids`, forces receipt
failure and restores both tables in dependency order. The compiled browser test
drops an approval response after commit, checks the recovered result and reopens
history after restart. Each test runs ten rounds. Timings use Playwright's loopback
request dispatch through response JSON parsing, not browser rendering or a load
test. Each successful run reports nearest-rank p50 and p95 for first applications
only. Deliberate denials, retries and response loss after measurement are separate.

## Commercial evidence

Migration 004 adds forced-RLS `batch` and `follow_up` tables. No previous
snapshot is backfilled. A decision without source rows is **incomplete**: its
stored projection and price are authoritative, but its observations cannot be
inferred. The first file supplies a complete baseline, **not** a delta to an
unknown aggregate. A new review of aggregate-only terms remains possible and
is labelled as such. Later imports append to the same account-period ledger.
No signature or automatic approval is available. The read-only signed scenario
continues to require linked follow-up instead of reopening the signed record.

Open the intended workspace, account and offer. Only a seller can import.
Selection and preview use the local [v1 parser](../replay/README.md); the root
replay still sends nothing. Confirm one matching account-period. The hosted
endpoint rejects the entire file on any malformed row or mixed scope rather
than partially persisting a file. It retains valid but conflicting deliveries,
withholds recommendations and blocks decisions on disputed evidence. A void
needs an unambiguous production target; use a new ID for replacement usage.
Contradictory payloads require investigation, not last-write-wins repair.

`POST /api/evidence/{workspace}/{account}/{reference}/{csv|ndjson}` takes raw
`application/octet-stream`, the exact origin, `X-Desk-Request: 1`,
`X-Confirm-Import: yes`, `X-Period`, `X-Import-Mode` (`baseline` or `append`)
and a UUID `X-Request-Id`. The server
revalidates the file before taking locks. The transaction verifies the seller,
locks account policy, locks the period exclusively and locks all its offers in
reference order. An approval holds the same period in shared mode. The fresh
receipt lookup checks the actor, resource, mode and normalized delivery array.
A stale baseline confirmation returns 409 instead of silently appending.
Unsafe projections are unavailable, including for usage-only readers. A lost
acknowledgement can replay that key; changing the input returns 409. A new key
records another delivery revision, not another economic effect. Updated
projection, ingestion facts and any first follow-up commit together. Approval
first leaves its decision fixed; correction first requires refresh and resubmission.

Each batch stores normalized deliveries and the evaluated classification of each
row by immutable ledger position. Revision order under the period lock, **not**
ingestion wall time, defines committed knowledge. Event occurrence sets window
eligibility. The source cutoff includes all receipts available at that revision
through at least day 20. The reconstructed day-20 view filters receipts first;
a backdated event may change that view without changing what the reviewer saw.
The shared policy compares cumulatively to the approved projection, including
floor crossings and discount changes. The first material revision links once to
each affected approval. A follow-up is historical evidence, not a second decision.

Authorized sellers and reviewers can GET `original.json`, `original.csv`,
`current.json` or `current.csv` in place of the upload format. Original files
read the immutable decision and batches through its saved revision only. CSV
uses field paths and percent-encoded `text:` values for spreadsheet safety.
Usage-only members have no access. As before, runtime SQL credentials are
trusted server capabilities; they cannot update or delete snapshots or batches.
Restore batches after decisions and offers, then follow-ups; compare the exports
after a fresh migration. Repair forward, never delete an applied migration.

### 75-second synthetic walkthrough

Use [base.ndjson](samples/base.ndjson) and [late.ndjson](samples/late.ndjson), one at a time, in two signed-in browser profiles on the fresh North offer FD-001. See the [complete walkthrough](walkthrough.md).

1. **0–20 s:** As seller expand Import synthetic usage, preview the first file,
   choose the destination and confirm. **Cancel** clears a local preview without sending the file.
   File diagnostics do not predict the result against the saved ledger. Submit the 180,000-unit projection.
2. **20–35 s:** Refresh as reviewer. Approve at 90% utilization and save original JSON.
3. **35–55 s:** Refresh as seller and confirm the second file. Its January receipt
   predates the observation cutoff, not its application ingestion.
4. **55–75 s:** Refresh as reviewer. Compare 195,000 units and 97.5% to the
   unchanged $170,000 offer. Choose **View revision 3** to focus the linked batch in **History**.
   Use **Return to review**, then **Export evidence** to compare the latest reconciliation with the unchanged original.

The comparison is cumulative from approval. A follow-up links to the first
material revision, even if a newer batch changes the current advice. Deliveries
show the latest classification, not a reconstruction of past classifications.
The usage-only view omits commercial terms, decision history and downloads.

### Measurement and limits

The hosted browser test measures the same ten-event mix as local replay on a
fresh ledger per import. It reports environment and bytes, two warmups and 20
serial samples per size and format, nearest-rank p50/p95 and rows/s at p50.
Node local parsing is separate. Preview includes file construction, selection,
scope choice and two frames. Server-Timing separates parsing/validation from
the entire account transaction including commit. Confirmation includes reload
and two frames; total spans preview to visible completion. Errors fail the run.
This is not a throughput guarantee. Full-ledger resolution and retained
classifications grow with history. Before production, bound cumulative resource
use, test backup restoration under load, and define an audited dispute and
follow-up resolution workflow with real identity lifecycle controls.

## Operating the authenticated pilot

Next Pages runs one process on loopback. A page read or API handler starts a
request context, returns a fresh `X-Correlation-Id`, checks the request and
looks up the live session in the identity pool. Business work uses a separate
domain checkout and the [account transaction](#request-boundary). No session,
membership or decision cache sits between requests. The correlation UUID is
**not** the decision `requestId` or the import `X-Request-Id`. Keep those keys
and the exact payload for an authorized manual retry; never retry a write just
because the connection broke. A missing COMMIT acknowledgement proves neither
commit nor rollback. After a confirmed save, a failed read needs only a refresh,
not another submission.

### Reading the signals

The server emits one JSON line on response finish or premature close. Example
with a placeholder request ID:

```json
{"event":"request","request_id":"00000000-0000-4000-8000-000000000000","operation":"submit","http.route":"/api/offers/[...path]","http.response.status_code":504,"outcome":"error","error.type":"lock_timeout","duration_ms":2011.93,"db_wait_ms":0.24,"db_query_ms":2008.61}
```

Only fixed operation/route pairs, outcomes and error categories, server IDs,
numeric status and monotonic milliseconds, and optionally `import_records`
(parsed rows, **not** accepted rows) enter the request record. Never add raw
URLs, bodies, SQL, exceptions, headers, actors, prices or credentials. Pool
errors emit only `event: pool` and a fixed disconnect outcome. Better Auth's
logger and telemetry stay off. The HTTP attributes can feed a future
OpenTelemetry adapter; no exporter or external collector runs here.

Duration starts in the handler, not at the socket. `db_wait_ms` sums checkout
(including connection setup); `db_query_ms` sums driver calls including transfer
and decoding. Parallel probes overlap. Neither is pure SQL time. An aborted
transport uses synthetic status 499, not a response sent to the client. A 200
can still be lost downstream. Unmatched routes and failures before dispatch
are outside this instrumentation. Logs are diagnostic, not a durable audit.

| GET or HEAD | Meaning | Response |
| --- | --- | --- |
| `/api/live` | Process can answer; no database or session lookup | Empty 200 |
| `/api/ready` | Parallel runtime-role queries check schema access, session permissions, business INSERT grants and functions without reading rows | Empty 200 or 503 |

Both disable caching and bypass login quotas. Poll sparingly: readiness shares
real pool slots. It checks prerequisites, not every grant or a successful write.
It waits for both probes to settle. Allow roughly six seconds (one checkout plus
one driver deadline, excluding scheduling); a blocked event loop can take longer.
Startup still refuses invalid configuration or either failed startup query.

| Per process, each role | Budget | Trade-off |
| --- | --- | --- |
| Pool | 3 clients, 1 s checkout | Limit queues under pressure; a cold connection may fail early. |
| Lock | 2 s per wait | Release contention quickly; legitimate long writers can cause 504. |
| Statement | 4 s per statement | PostgreSQL cancels slow work; large histories may need a different design. |
| Driver | 5 s per query | Last resort if PostgreSQL cannot answer; close that connection rather than reuse it. |

These are not a total transaction deadline. Account work rolls back on error,
discards broken clients and releases in `finally`. Next stops accepting requests
on TERM/INT; the runtime refuses new work, lets active handlers finish and calls
`end()` on both pools. An abrupt kill cannot guarantee a final log or reply.

### Reproduce and diagnose a timeout

1. In
   `tests/operations.mjs` the fixture administrator holds the offer row with
   `FOR UPDATE`, submits from Chromium and observes `pg_blocking_pids` before
   releasing the lock. Faults exist only in the disposable test service.
2. Match the displayed support reference to `request_id`. In the example,
   `lock_timeout` and about two seconds in driver calls identify lock contention,
   not a slow checkout. Inspect blocking transactions in `pg_stat_activity`;
   coordinate with the owner rather than terminating an unknown writer.
3. The test compares all nine business and membership tables, releases the
   blocker, then presses **Retry request**. Expect 200, version 2, one receipt,
   no open transaction and a new correlation ID. Check the `Incident` lines
   and `A/B/E/F` summary. A 409 needs a refreshed review; a 403 or hidden 404
   requires checking live access, not reusing another person's session.

Other drills in the same run:

| Fault | What to check before resuming |
| --- | --- |
| A: refuse database connections from a maintenance connection and disconnect existing runtime sessions | Live 200, ready and signed-in page 503. Re-enable connections; same process, ready 200 and same offer. |
| C: raise after follow-up insertion, then sleep past statement timeout | Import 503 then 504. Nine tables and frozen exports unchanged; file and destination retained. |
| D: drop the successful import or approval response in Playwright | Server 200, browser cannot confirm. Same-key retry returns the saved result, no second mutation. Changed details conflict; revoked access fails. |
| E: terminate idle and blocked backends | Replacement backend IDs, a bounded failure for the interrupted read, then successful scoped reads. The isolation test also kills a client between statements. |
| F: lock the offer table, occupy three slots with two workspaces and queue two reads | Checkout timeouts precede lock timeouts; release, reoccupy all three slots and confirm correct visibility and no open transaction. Shutdown must finish an in-flight read. |

For installed evaluations follow [backup and recovery](local-installation.md#backup-restore-and-upgrade). For the disposable fixture see [Bootstrap and repair](#bootstrap-and-repair).
`postgres/boundary.test.ts` restores the ordered `fixture.ts` snapshot into
fresh migrations, checks scoped reads, then compares original JSON, CSV and
current reconciliation. This excludes credentials, sessions and point-in-time recovery.

### Reproduce the profile

The browser test prints `Browser fetch`, `Server p50/p95`, `Scoped plan`
and import timings. `tests/profile.mjs` resets decisions between first writes
on a 1,000-row baseline. A different user approves. Four later 1,000-row
batches make the current ledger five times the original. The browser consumes
JSON response bytes (not disk writes or page rendering); reads run in pairs,
writes serially. Two warmups precede 20 samples per case. Throughput divides
completed requests or rows by summed active wall windows, excluding fixture
setup and resets. Errors fail the check. Expected denials run separately.

The fixture runs `ANALYZE` then `EXPLAIN (ANALYZE, BUFFERS, SERIALIZE TEXT)`
under scoped reviewer access on the actual workspace and export SELECTs.
Nodes report type, rows, shared hits and reads. In one local PostgreSQL 18.7
sample, the five-batch scan and sort hit one shared block without a disk read;
text serialization took 7.37 of 7.63 ms, versus 1.61 of 1.66 ms for one batch.
The browser also transfers and decodes more bytes. This small, warm dataset
does not justify an index or cache. Separate import measurements include
local preview and reload; do not compare them to an isolated SQL plan.

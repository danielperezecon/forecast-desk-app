# A correction is not a new price

A usage correction can change the recommendation without changing the fixed offer or losing the evidence behind it. In this [synthetic review](walkthrough.md), the seller and reviewer agree on a 200,000-unit commitment. A 15% discount on $200,000 gives **17,000,000 cents**. That is the fixed offer, not usage multiplied by a rate.

## Two clocks, one decision

The meter reports usage on January 18 and receipt on January 19. Both fall inside the first 20 days. But the seller adds that delivery to Forecast Desk **after** approval. Filtering only by source dates would quietly give the reviewer knowledge they never had.

| Evidence | Eligible through day 20 | Projected to day 30 | Utilization |
| --- | ---: | ---: | ---: |
| r2 at approval | 120,000 | 180,000 | 90% |
| r3 after `meter / late` | 130,000 | 195,000 | 97.5% |

For nonnegative quantities, integer division of `(eligible × 30 + 10) / 20` rounds half up once. Here 10,000 extra observed units × 30 / 20 adds **15,000 projected units**. Divide that change by 200,000: **+7.5 percentage points**. The [policy](../lab/policy.ts) compares absolute movement since approval against **10,000 projected units** (5 points), not 10,000 observed units. The separate 80% floor was never crossed.

## Which write wins?

The [PostgreSQL race test](../apps/hosted/tests/corrections.mjs) holds one transaction, verifies the other actually waits for it, then releases the first. These are HTTP results in commit order, not a simulation of two sequential clicks.

| First commit | Result |
| --- | --- |
| Correction | Import succeeds (200). Approval on old evidence returns 409. No stale approval is saved. |
| Approval | Both succeed (200, 200). The original keeps 180,000 units and $170,000. Current usage reaches 195,000 with one linked follow-up. |

1. The [import control](../apps/hosted/Evidence.tsx) previews locally. Confirm sends the file, destination period, mode and request ID to the [evidence route](../apps/hosted/pages/api/evidence/%5B...path%5D.ts). The server verifies the session. The [account transaction](../postgres/transaction.ts) resolves live membership for that actor, workspace and account. A browser role is not authority.
2. [Proposal handling](../postgres/proposal.ts) checks the expected version and evidence. Approval v3 retains the snapshot at r2. [Ingestion](../postgres/evidence.ts) records the later batch at r3 and links the first material change to the decision. An identical request retry cannot add a second batch; changing its payload conflicts.
3. In the same evidence module, `dossier` limits original batches to the decision revision. Current reconciliation reads through the current revision. Both JSON and CSV derive from the selected evidence. Backdating a source event cannot move its batch into r2.

## Reproduce the boundary

After `npm ci --ignore-scripts`, run `make check` for [both walkthrough samples](../packaging/samples.test.mjs), [policy boundaries](../lab/policy.test.ts), [arrival history](../replay/history.test.ts) and the isolated reference replay. [Make verify](../CONTRIBUTING.md) also exercises the compiled SQLite demo. Neither proves authenticated locking.

The integration tests use real PostgreSQL 18 for isolation and authenticated races. The [disposable Docker check](../packaging/verify.sh) starts from extracted source. In the recovery exercise the original JSON and CSV matched byte-for-byte before correction, after correction and after fresh restore. Prior sessions returned 401. The current reconciliation includes the late row by design. This checks one synthetic recovery, not recovery time, a PostgreSQL major upgrade or production readiness.

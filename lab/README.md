# Which usage changes deserve a second review?

This offline experiment proposes advice for one fictional offer. The static `/compare` pages use `compare` in `scenarios.ts` to replay the six fictional cases. The policy has no database, network or signing integration. It never grants approval. The running app must still reject a stale write even if this experiment would retain the existing decision.

From the project root on Node 24.12+ in the 24.x line, run

```sh
node --test lab/policy.test.ts lab/scenarios.test.ts
node --input-type=module <<'JS'
import { replay } from './lab/policy.ts'
const row = { source: 'meter', id: 'a', day: 18, units: 120000, kind: 'production' }
const decision = { approvalId: 'A2', state: 'approved', reviewed: [row], discountBps: 1500 }
const late = { ...row, id: 'late', units: 10000 }
console.log(replay(decision, { arrivals: [late, late], voids: [], discountBps: 1500 }))
JS
```

## Assumptions

The 200,000-unit commitment has a $200,000 fixed list price. The reviewed 15% discount implies $170,000. Only production use on days 1–20 contributes to the projected 30 days. Round the aggregate projection once, half up. Day means occurrence day. The two input sets model what was known at approval and what arrived later.

Always supply the immutable reviewed rows and **all** subsequent arrivals and voids for the same deal and period. Identity is the pair of source and ID within that scope. Identical retries count once. Conflicting retries and missing void targets fail. To amend an event, explicitly void its key and supply a new ID. Each run reapplies the complete set of voids after deduplication.

A discount over 10% and projected utilization below 80% are separate risk flags. A change to any discount, movement across 80% in either direction, or movement of at least five percentage points of the commitment suggests another review. The last threshold is illustrative. Five points equals 10,000 projected units. Measuring against the approved baseline prevents many individually small updates from hiding large cumulative drift.

| Candidate evidence | Projected effect | Advice |
|---|---|---|
| A retry, sandbox usage or routine day 21 activity | None | Retain |
| One extra 4,000-unit day 18 event | +6,000 | Retain if no boundary crossed |
| Two distinct 4,000-unit events | +12,000 | Request review |
| Eligibility moves from 106,666 to 106,667 | 159,999 to 160,001 | Request review despite the small change |
| 10,000 late units arrive twice under one ID | 180,000 to 195,000 | Request review on the 15,000-unit change |
| Same material change after signature | Same forecast movement | Link follow-up to the original approval |

A signed decision stays intact. The caller would need to persist and deduplicate any follow-up. For validation, have operators independently label historical changes without seeing the rule. Compare missed material changes and unnecessary reviews against reviewing every update. Keep a later period separate when choosing thresholds. All examples here are synthetic.

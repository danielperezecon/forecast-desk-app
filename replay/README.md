# Local historical replay · v1

Open **Replay usage** from the review. Download either fictional sample, then choose it or drop it back into the import panel. No upload, persistence, approval or customer data. Reset or reload to clear the workspace. Replacing a file clears the old results even if the new file fails. Each account and period is independent.

## File contract

UTF-8 with optional initial BOM, LF or CRLF, one physical line per record. CSV has a header (any order), quoted commas and doubled embedded quotes. NDJSON has one flat JSON object per line. All eleven fields are required exactly once, with no extras. Numbers are unsigned decimal integers, not quoted in JSON; all other values are strings.

| Field | Rule |
| --- | --- |
| version | `1` |
| accountId, source, eventId | Case sensitive; 1–96 ASCII characters. Start with a letter or digit. Letters, digits, internal spaces and `._:,"/-` allowed. |
| periodStart | First UTC day, `YYYY-MM-DD` (years 1000–9998). |
| occurredAt, receivedAt | Real ISO instants `YYYY-MM-DDTHH:mm:ss[.SSS]` with `Z` or `±HH:MM`; 1–3 fractional digits if present. Receipt cannot precede occurrence. Comparisons use UTC milliseconds. |
| environment | `production` or `sandbox` |
| quantity | Nonnegative safe integer units. Unsafe projections withhold comparison and advice. |
| operation, target | `usage` and empty target, or `void` and the target production event ID in the same source, account and period. A void uses its own ID, `production`, zero quantity and an effective occurrence inside the window. To replace usage, send a void and separate usage with a fresh ID. |

Limits: one file up to 5 MiB, 10,000 data lines, 8 KiB per record, 16 fields, 128 characters per string. Limits, invalid UTF-8, broken framing (including unclosed CSV quotes) and invalid headers reject the file. Other bad lines stay in file quality with their line number and reason, never in the forecast. This is a bounded synchronous demonstration, not a bulk ingestion service.

## Replay rules

The clock starts at the end of day 22 relative to the selected period, not the last receipt. Original uses the earlier of the selected instant and day 20 at 23:59:59.999 UTC. Corrected uses the selected instant. Before day 20 closes, both show partial evidence, still scaled by 30/20, with no recommendation. No production baseline also withholds advice. File quality deliberately sees all scopes and future deliveries; it labels receipts after the selected time. The two evidence lists and exports never include them.

Within each snapshot, require occurrence and receipt at or before its instant. Only days 1–20 enter identity resolution. Group by account, period, source and event ID; receipt is delivery metadata. Count identical retries once. Reject all conflicting payloads, then reapply visible voids to visible targets. Withhold advice on any conflict or unresolved target in either snapshot. The ledger also explains sandbox, outside-window and voided records. Late means received after the observation window for an occurrence inside it.

The [advisory policy](../lab/README.md) compares resolved production sets against the same original, not successive batches. Project once, half up. Neither volume nor the assumed signed state changes the fixed proposal. A movement of at least 10,000 projected units or crossing 80% in either direction warrants another review, or linked follow-up if signed. Discount over 10% and utilization below 80% are separate risk flags. This does not validate a commercial threshold.

The Aster Labs January example has 120,000 eligible units. Compare `2026-01-22T11:59:59.999Z` to `2026-01-22T12:00:00.000Z`: day 18 adds 10,000 units, projection rises from 180,000 to 195,000 and utilization from 90% to 97.5%. The retry is inert. February illustrates a replacement. Birch Works illustrates a clean crossing and a disputed period.

JSON includes both snapshots and all selected evidence in canonical arrival order. CSV repeats comparison fields on each snapshot's evidence lines, or emits a summary line for an empty snapshot. Imported identifiers use `id:` plus percent encoding to prevent spreadsheet evaluation; the empty target stays blank. Money is in integer USD cents. Neither export includes file line numbers, raw invalid input or whole-file diagnostics.

## Measure locally

After `make production`, run `FD_BENCH=1 make browser`. With concurrency one, two warmups and 20 measured samples per case, this reports nearest-rank p50 and p95 milliseconds, median rows/second and errors. The Node path includes decode, validation, diagnostics, both snapshots and advice. Browser timing additionally includes Playwright file selection, transport, result checks and two animation frames, excluding reset. Each ten rows contain six on-time production events, one late production event, one retry, one sandbox event and one day-21 event, each 100 units. This is local synthetic performance, not a service-level guarantee.

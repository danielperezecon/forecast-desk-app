# Issue 01 · Which changes deserve another review?

Build a read-only comparison at /compare beside the working review. The pricing operator needs to tell a harmless correction from a decision that requires attention. This is a proposed policy experiment. It must not write to the real demo, weaken version checks or change pricing.

## Scope

- Keep the approved baseline of 120,000 eligible units through day 20, 200,000-unit commitment, 15% discount and $170,000 fixed price. Reuse lab/policy.ts. Keep every input fictional, local and versioned. Provide a separate low-usage boundary fixture.
- Provide a price operator with before and after utilization, absolute units, percentage-point movement, trigger reasons and evidence. Display offer lifecycle, cutoff, event day and arrival order. Keep the original proposal and actual running policy distinct from advice. A same-price change needs an explanation.
- Make the six specified independent scenarios selectable by URL. An unknown ID must return 404. Use browser-accessible labels, list controls, arrow or Tab navigation, a narrow layout and no external fonts.
- Deliver one typed, read-only scenario contract and an internal summary UI. Avoid adding dependencies. A second consumer for CS is a later task. The first screen needs to show the underlying numbers and what the operator can do.
- Preserve the original HTTP 409 and five-entry replay. Verify database records are unchanged when reading each scenario. Never wire advisory output into the mutation route.

| ID | Input compared to the same approval | Required advice |
| --- | --- | --- |
| retry | Exact retry of a prior event | retain |
| later | Regular day 21 use after cutoff | retain |
| small | Day 18 correction of 4,000 units | retain with +6,000 projected |
| drift | Two separate day 18 corrections of 4,000 each | request review with +12,000 projected |
| threshold | Change eligible 106,666 to 106,667 through a new event | request review on crossing 80% even though the discount flag remains |
| signed | Day 18 correction of 10,000 after signature | linked follow-up, preserve signature |

Treat contradictory payloads as errors. Add a negative case, an integration check for all six outputs and one Playwright flow on the compiled app. Add the tests to make verify. Record one before/after screenshot at 390 and 1400 pixels. Keep access local.

## Acceptance

An unfamiliar user can find the two harmless arrivals, explain cumulative drift and identify which case cannot be reopened. Ask an operator to rank the same scenarios without revealing the rule. Record disagreements before recommending a threshold. No operator data belongs in Git.

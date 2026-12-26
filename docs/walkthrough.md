# What did the reviewer know?

**Authenticated workspace · synthetic data.** Start with [two separate sign-ins](../README.md#reproduce-the-approval) on the fresh North offer: Aster Labs, FD-001, period starting 2026-01-01. Use the files as supplied, not a combined batch. The `production` field describes fictional usage, not a live system.

| Profile | Action | Check before continuing |
| --- | --- | --- |
| Seller | Expand **Import synthetic usage**. Choose [base.ndjson](samples/base.ndjson). Under **Account and period**, choose Aster Labs · 2026-01-01. | **Complete baseline**, one row, 120,000 units. The preview stays local. |
| Seller | **Confirm import**, then **Submit proposal**. | Evidence r2 projects 180,000 units against a 200,000-unit commitment. Submission saves proposal v2. |
| Reviewer | Refresh. **Approve proposal**. Open **Export evidence** and save **Original approval** JSON and CSV in `before/`. | Approval v3 fixes $170,000 on evidence r2. Keep these files for comparison. |
| Seller | Refresh. Import [late.ndjson](samples/late.ndjson) for the same destination. Check **Append**, then **Confirm import** once. | `meter / late` adds 10,000 eligible units on January 18. |
| Reviewer | Refresh. Choose **View revision 3**. | In History, find `meter / late` under the one linked follow-up. January 19 is the source receipt date, not the date the desk recorded the delivery. |
| Reviewer | **Return to review** → **Export evidence**. Save both **Original approval** files in `post-correction/` and both **Current reconciliation** files in `current/`. | **Original approval** still contains only `base`. **Current reconciliation** includes `late`. |

![Reviewer comparison: eligible units rose from 120,000 to 130,000; projected usage rose 15,000 and the fixed offer did not change.](comparison.png)

**Two different threes.** Offer v3 records who approved which terms. Evidence r3 explains why another look is warranted. Opening the follow-up does not reopen the offer.

## Check the recovery

Use the [backup and fresh restore procedure](local-installation.md#backup-restore-and-upgrade). Do not provision again. The old session cannot open the restored workspace. Sign in afresh and save both originals in `restored/`. From the parent of the download folders, compare each pair:

```sh
cmp before/original.json post-correction/original.json
cmp before/original.csv post-correction/original.csv
cmp before/original.json restored/original.json
cmp before/original.csv restored/original.csv
```

Each successful comparison is silent (exit 0). Compare within one installation lineage, not across unrelated runs with different decision identities.

Stop the restored copy before restarting the source. Stop the source when finished. [Why the original survives](case-study.md) · [Back to setup](../README.md#evaluate-with-docker)

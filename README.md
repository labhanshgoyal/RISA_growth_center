# CampusFest Growth Center

Command center for the sponsorship challenge (Challenge B): an analytics dashboard, a campaign and task manager, and an embedded AI analyst that answers from the live data.

## What it does
- **Measure**: funnel (brands to confirmed partnerships), targets vs actuals (two dated target versions), weekly trend, confirmed value, assumption-based projection.
- **Diagnose**: per-campaign KPIs with a rule-based verdict (scale, maintain, underperforming, stop or rework, small-sample warning), weakest funnel step, stale deals, owner load, industry cut.
- **Decide**: verdicts quote the numbers behind them; what-if on open deals.
- **Execute**: edit opportunity stage, value and owner, add opportunities, set brand qualification, change campaign status, owner and budget, revise targets, manage tasks. Every edit saves as a new dated version and all analytics recalculate.
- **Copilot**: chat panel that uses tools over the same data. It cannot save anything itself; tasks it drafts need your click on Confirm.

## Data rules (from the source guide)
Duplicate import rows are removed by ID; the latest version at or before the as-of date wins (history is never summed); nothing after the as-of date leaks into earlier views; a reply is not qualification; confirmed value is a reported amount, not cash received; campaign attribution is observational.

## Chatbot design
- Tools: `get_overview`, `get_campaigns`, `query_data` (filter, group, aggregate any resolved table), `calculate` (exact arithmetic), `simulate_confirm` (what-if), `data_availability`, `propose_task`.
- The model gets no data in its prompt. It must call tools, so answers change when data changes.
- All arithmetic goes through `calculate`. Unanswerable questions (cash received, real spend, attendee impact, loss reasons, other periods) are refused with what is missing.
- With `ANTHROPIC_API_KEY` set the live model runs the tool loop (`api/chat.js`, model from `MODEL`, default `claude-sonnet-5-5`). Without a key the app falls back to a rule-based analyst over the same tools, so it still works.

## Assumptions (editable in the app, never source data)
Campaign budgets, collection rate (90%), stale threshold (14 days), stage win rates (calibrated on the full 2025 history).

## Run and deploy
```
npm test            # engine, copilot and API tests
npm run dev         # http://localhost:3000
```
Deploy: push to GitHub, import the repo in Vercel (no build step), add `ANTHROPIC_API_KEY` in Project Settings, Environment Variables, then redeploy.

## Persistence
Edits and tasks are stored in the browser (localStorage) as an overlay on the untouched original data in `public/data.json`. Use Export / Import to move them, Reset to return to the original data. The original workbook is in `data/sponsor_original.xlsx`.

## One complete workflow to try
1. Overview: confirmed 24 of 28 goal.
2. Ask "Which campaign should we stop?", then "why is that one failing?" and "what about LinkedIn?".
3. Ask "Create a task for Kabir to rework the email campaign", click Confirm, see it under Tasks.
4. Pipeline: set a negotiating deal to partner_confirmed. Confirmed becomes 25 and the gap shrinks.
5. Ask "how many confirmed partnerships do we have?" and see the new number.
6. Ask "how much cash was received?" and see it refuse.

## Limits
Synthetic data; six campaigns and 58 opportunities, so rates from small campaigns are flagged as uncertain. Browser-local persistence means edits are per browser.

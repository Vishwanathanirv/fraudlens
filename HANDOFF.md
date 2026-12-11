# Handoff

Read this first on every run. Update it last.

## Loop
1. Do the next step below. One project at a time, in queue order.
2. `npm run lint && npm run typecheck && npm test` (and e2e where the repo has it) before every commit.
3. Commit and push to main. Vercel deploys on push. Confirm the live URL loads and the change shows.
4. Update Status and Next. Commit and push this file.
5. If a usage limit stops the run, stop. The next scheduled run continues.

## Rules
- Follow each repo's RULES.md. One dark theme, no italics, no personal details, no repo links in apps.
- Commit with `GIT_AUTHOR_EMAIL` and `GIT_COMMITTER_EMAIL` set to `150107806+Vishwanathanirv@users.noreply.github.com`. No co-author line.
- Authorship is the owner's alone. No co-author lines, no "Generated with" lines, no tool or AI names in commits, pull requests, branches, code, docs or workflows. Push straight to main; open no pull requests. Add no workflow files.
- Do not change an app's look. Add functions and fixes inside the existing layout.
- Never invent metrics. Label synthetic data.
- Never run prettier on this repo.
- Ask nothing. If blocked, write the blocker under Status and move to the next project.

## Queue (repo, live site)
1. fraudlens (this repo)
2. packeteye
3. redline
4. airlock
5. lamplight
6. rehearse
7. medvault

Each repo is `Vishwanathanirv/<name>`. Keep a HANDOFF.md in each; create it when starting that project.

## Status
- fraudlens: rules, labels, disputes, calibration, model comparison, drift, decision-record export and security policy are shipped. Live section shipped: browser GBDT (36 of 294 trees, 50 KB), two-stage gatekeeper, exact TreeSHAP, idempotent retries, on simulated INR traffic (scripts/export-browser-model.ts builds the model; every figure shown comes from its stats block).
- Others: shipped with security policy. Not yet audited this cycle.

## Next
1. fraudlens, from the 70-pillar spec (Downloads): Live engine and sliding-window store (15m to 7d velocity, spend baseline, travel speed, device and card rings, platform pace, idempotency) are done and shown in the Live section; they do not feed the model, which was trained without them. Four-zone router with Pareto frontier and Auto-optimise is done (evPolicyOptimizer.ts, router.tsx; hash keys t1,t2,t3 in basis points, mb, ap, rv, ss, sd, mg; INR is now the default currency). Step-up leak 20%, review catch 92% and wrong-decline 3% are assumptions, stated on the page. Chaos lab is done inside Live (chaosAttackInjector.ts, chaosFuzzer.ts, shapClusterer.ts, chaos.tsx; structuring watch is a rule in stream.ts). Measured: card testing 100% flagged, takeover 100%, travel flags every fraudulent payment, smurfing 7 of 29 by the model and 27 of 29 with the rule, but a flash sale of high-ticket electronics gets 30 to 70% of genuine buyers flagged: the model needs retraining on sale traffic. BIN-attack shield skipped: the data has no card BIN or decline codes. Rigor is done (scripts/audit-oot.ts writes apps/web/public/models/audit_v1.json; rigor.tsx has the audit table and the live PSI gauges; the browser model now carries training distributions). Measured on one simulated history: random split PR-AUC 0.849; out of time 0.870 to 0.873 under every label protocol, so on this generator the random split does not flatter the model and the label delay costs little (intervals overlap). Report delay is an assumption (mean 6 days). Fresh-start history makes is_new_merchant and is_new_category move in a short live window, so core drift.ts now treats them as history effects. Desk is done (analystDesk.ts, desk.tsx). Measured on one simulated day (2,960 payments, 74 sent to a person, 42 of them fraud): conformal at 90% covered 89.6% of fraud and 89.4% of genuine on a different seed. Queue order: exposure x disagreement (blueprint) is the worst at finding fraud here (11 of the first 25, 3.06L) against exposure (17, 3.57L) and probability (25 of 25, 1.10L), so the page shows all four and defaults to exposure. Shadow router: 6.0 chargebacks per 10,000 vs 11 live, 98.2% genuine approved, about 0.28L less profit on the day. Shadow pricing uses the full model for every payment: the gatekeeper partial score overstates risk against low cutoffs. Done since: Dependabot alerts cleared (lockfile only, 0 open). Gatekeeper amount cap lowered from 10,000 to 5,000 rupees: misses 0.00% of fraud money on validation and test, 0.03% on the first fresh seed (where the cap was chosen) and 0.00% on a second seed nobody looked at until then; it now clears about 88% of payments, not 93%. Flash-sale release (stream.ts SALE, merchant surge in slidingWindowStore.ts): holds about 20% of genuine sale buyers instead of about 30% across six seeds, and the fraud held is identical with the rule on and off; the first 25 buyers, new devices and cards active in the last hour are still held by design. The model itself was not retrained: the generator labels outsized amounts on a familiar device as fraud, so a sale cannot be told apart by the model. XLSX import is done with a dependency-free reader (engine/xlsx.ts, used by Your data and Disputes): verified on hand-built workbooks only, never on a file written by Excel; old .xls and Numbers still need CSV. Still open: BIN-attack shield (no BIN or decline codes in the data).

Audit pass (principal-reviewer and product-critic, run on 2f9428f..HEAD). Fixed: xlsx reader rewritten as a linear scan with caps (100 MB a part, 200 MB total, XFD columns, 1,048,576 rows, zip64 refused, truncation reported in words); the router's fallback no longer proposes blocking everyone when limits cannot be met; replay of a payment the sale rule let through now matches (rules live in engine/decisionRules.ts, shared by the stream and replay, signals stored in the flight record); failed model and audit loads are retried; Router, Live and Desk compute only when near the viewport while the model file is fetched at load (the own-file promise of no requests after opening depends on that); ledger rows built once per model; incident clustering deferred. Not fixed, known: the sliding-window store scans a card's and a merchant's window per payment and never evicts idle state (fine for the finite demo stream, not for a long-running service); optimise() allocates about 375k small objects per run; xlsx parsing still runs on the main thread; the xlsx reader has never opened a file written by Excel. Product critique, not acted on, needs a decision: five sections (Router, Rigor, Desk, Live, Chaos) run only on simulated traffic and ignore the user's file; the critic suggests a separate Lab page, folding the step-up zone into Thresholds, running the Rigor and Desk ideas on the user's own scored file, a current-policy baseline, a label-censoring switch, working-hours staffing and a policy export. It also called INR the default-currency bug; that is the owner's explicit instruction and stays.

Product-shape pass: Router, Rigor, Desk and Live now sit after Method under a plain Lab, simulated heading (nav group and #lab divider; anchors unchanged), because they run on the generator's simulated traffic and ignore the user's file. Cases now opens with a measured queue-order comparison on the user's own file (engine/queueOrder.ts): fraud and fraud money in the first N reviewed payments by score, amount, score x amount (probability scores only) and arrival. On the public data, of 124 reviewed (10 fraud), the first 20 by score hold 4 fraud (29,699 rupees) and by amount 3 fraud holding the most money (1,49,189). Still open from the critique: fold the step-up zone into Thresholds, a current-policy baseline, a label-censoring switch, working-hours staffing, a policy export, Rigor's time-split on the user's file.

Baseline pass: Overview now compares the recommended policy with the one the user runs today (engine/current.ts, Baseline in main.tsx). The baseline is the file's decision column (words read as block, review or approve; unread values listed) or two typed lines (hash cb, cr), priced with the same costs and review team. A censor switch (hash cn) leaves out payments the old policy blocked, because their fraud was never observed; it applies before every other section, so a retune follows. It needs a decision column: without one the app cannot tell what was blocked, and says nothing. Not done: reject inference (estimating the fraud among blocked payments), a score-direction or scale check on import, working-hours staffing, a policy export, Rigor's time-split on the user's file, folding the step-up zone into Thresholds.

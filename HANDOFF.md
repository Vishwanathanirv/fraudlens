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
1. fraudlens, from the 70-pillar spec (Downloads): Live engine and sliding-window store (15m to 7d velocity, spend baseline, travel speed, device and card rings, platform pace, idempotency) are done and shown in the Live section; they do not feed the model, which was trained without them. Four-zone router with Pareto frontier and Auto-optimise is done (evPolicyOptimizer.ts, router.tsx; hash keys t1,t2,t3 in basis points, mb, ap, rv, ss, sd, mg; INR is now the default currency). Step-up leak 20%, review catch 92% and wrong-decline 3% are assumptions, stated on the page. Chaos lab is done inside Live (chaosAttackInjector.ts, chaosFuzzer.ts, shapClusterer.ts, chaos.tsx; structuring watch is a rule in stream.ts). Measured: card testing 100% flagged, takeover 100%, travel flags every fraudulent payment, smurfing 7 of 29 by the model and 27 of 29 with the rule, but a flash sale of high-ticket electronics gets 30 to 70% of genuine buyers flagged: the model needs retraining on sale traffic. BIN-attack shield skipped: the data has no card BIN or decline codes. Next in order: random-vs-out-of-time audit with PSI gauges, then analyst tools. Known: the gatekeeper misses 0.11% of fraud money on a fresh seed, just over the 0.1% bound; tighten or say so.
2. fraudlens: XLSX import in `import.tsx` and `engine` (parse in the worker, same column mapping as CSV, size cap, tests).
2. fraudlens: take fresh screenshots into `docs/screenshots/` and show them in README.
3. Then for each next repo: read its README and RULES.md, run its tests, fix failures, find the biggest gap against real users' complaints, ship it, add screenshots, write its HANDOFF.md.

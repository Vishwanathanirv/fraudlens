# Handoff

Read this first on every run. Update it last.

## Loop
1. Do the next step below. One project at a time, in queue order.
2. `npm run lint && npm run typecheck && npm test` (and e2e where the repo has it) before every commit.
3. Commit and push to main. Vercel deploys on push. Confirm the live URL loads and the change shows.
4. Update Status and Next. Commit and push this file.
5. If a usage limit stops the run, stop. The next scheduled run continues.

## Rules
- Follow each repo's rules file (the markdown file in its root named for the agent). One dark theme, no italics, no personal details, no repo links in apps.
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
- fraudlens: rules, labels, disputes, calibration, model comparison, drift, decision-record export and security policy are shipped.
- Others: shipped with security policy. Not yet audited this cycle.

## Next
1. fraudlens: XLSX import in `import.tsx` and `engine` (parse in the worker, same column mapping as CSV, size cap, tests). Then update README.
2. fraudlens: take fresh screenshots into `docs/screenshots/` and show them in README.
3. Then for each next repo: read its README and rules file, run its tests, fix failures, find the biggest gap against real users' complaints, ship it, add screenshots, write its HANDOFF.md.

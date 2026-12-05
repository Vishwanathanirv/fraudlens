# Security

## Report a vulnerability

Use **Report a vulnerability** on the repository's Security tab (GitHub private reporting). Please do not open a public issue for a security problem.

## Scope

The browser app in `apps/web/` (file import, engine and hosting headers in `vercel.json`) and the scoring service in `apps/api/` with its shared code in `packages/core/`. Only the latest commit on `main` is supported.

## Threat model

FraudLens handles payment data, so the main question is where a file goes. In the hosted app it goes nowhere.

| Asset | Who might attack it | How | Defence |
| --- | --- | --- | --- |
| The user's transaction file | The site, a third party, or a script injected into the page | Uploading the file, or leaking it in a link or request | The file is parsed in a Web Worker in the browser and never sent; the page shows a request counter that stays at zero; settings go in the page address but data never does; the hosted site sends a Content Security Policy with `connect-src 'self'` and `script-src 'self'` |
| Card numbers | A careless export | A column of full card numbers in the CSV | A column of 13 to 19 digits that pass the Luhn check stops the import |
| The browser | A hostile CSV | Oversized files, odd encodings | Fields are read as text and shown as text, never as HTML; parsing happens off the main thread so a large file cannot freeze the page |
| The scoring service | Anyone who can reach it | Flooding it, spoofing the client address to dodge limits | Per-route rate limits (120 a minute on `/api/score`, 10 on batches); 2 MB bodies; every input checked with zod and bounded; `X-Forwarded-For` is believed only for the number of proxy hops in `TRUST_PROXY`; errors above 500 return a generic message |
| Analyst labels, rules, ring blocks and the simulator | Anyone who can reach the API | Changing decisions or poisoning the model | These routes need `Authorization: Bearer <ADMIN_TOKEN>`, compared in constant time |
| The model | A client that sends crafted payments | Learning from attacker-chosen labels | Labels only come through the admin-protected route; a retrained challenger is compared with the live model before it can be promoted, which also needs the admin token |

## What this does not protect against

- Running the API without `ADMIN_TOKEN`. With no token set, the label, rule, ring, simulator and promotion routes are open.
- Scoring and reading transactions through the API are not behind the token. Put the service on a trusted network or behind your own authentication.
- Any claim that the numbers are a fraud team's real performance. The public-data figures are for a 2013 European card dataset, and the API's model is trained on simulated traffic.
- A compromised host or a user who already controls the browser.

## Known limits

- `TRUST_PROXY` defaults to 1 hop. If the service is not behind a proxy, set it to 0, or a client can pick its own address through `X-Forwarded-For`.
- Transactions and analyst labels are stored in a local SQLite file, unencrypted.
- The saved column mapping is kept in the browser's local storage for files with the same header. It holds column names, not data.

## Dependencies

GitHub Dependabot alerts are on and none are open. The lockfile is committed.

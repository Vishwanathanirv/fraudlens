# FraudLens

A fraud-operations workbench that runs in your browser. Drop in a CSV or Excel (.xlsx) file of scored, labelled transactions and get the decisions fraud teams usually work out in spreadsheets: where to set the lines, how many analysts you need, where the fraud is, and what every choice costs.

[Open FraudLens](https://online-payment-fraud-detection-ruby.vercel.app)

![Overview: fraud stopped, fraud lost, genuine customers declined, reviews and total cost, with every payment plotted](docs/screenshots/overview.png)

Your file never leaves the browser, and the page shows the proof: a count of network requests since you opened it, which stays at zero. Without a file, it runs on 56,962 real card payments from the public ULB / Worldline dataset.

## What it answers

| Question | Module |
| --- | --- |
| Where should the block and review lines go? | **Thresholds.** The cheapest pair of lines given what fraud, a review and a declined customer cost you, with or without a cap on reviews |
| Can the team keep up? | **Staffing.** A queue simulation: analysts, minutes per review, auto-approve timeout, riskiest-first or oldest-first. Shows reviews done, reviews timed out and the fraud inside them, waits, and the cheapest team size |
| Where is the fraud? | **Segments.** By amount, hour, merchant, category, country, channel, device or decision, whichever your file has |
| What did the policy actually do? | **Cases.** Every blocked and reviewed payment, worst first, with its outcome. On the public data, each tree-scored case opens to its TreeSHAP explanation |
| Is this rule worth adding? | **Rules.** Write a rule (`amount > 500 and country in (NG, GH)`, `count_1h(device) >= 4`) and see, as you type, what it matches and what it adds on top of the policy: fraud newly stopped, genuine customers newly declined, reviews, and the net in money. Rules can join the policy, and every section then counts them |
| Are recent results flattered by fraud not reported yet? | **Labels.** From a reported-at column, or a disputes export joined by transaction id, the report-delay curve, the fraud each recent week still has to show, and a switch to judge everything on mature payments only |
| Are we near a card-network monitoring programme? | **Disputes.** Visa VAMP and Mastercard ECM / HECM ratios month by month, as recorded and under the policy on screen, with every threshold editable |
| Does a 20% score mean one in five? | **Calibration.** Score bands, finer at the top, with predicted against seen fraud and the expected calibration error |
| Is the challenger better? | **Models.** Every score column at its own cheapest lines with the same costs, team and rules, ranked by total cost; one click switches |
| Has anything moved? | **Drift.** Earlier half against later: population stability index of the score, fraud rate, amounts and what the policy did |
| Can it score one payment at a time and say why? | **Live**, in the simulated Lab. Simulated rupee traffic scored in the browser by a 36-tree model (50 KB). A 12-tree gatekeeper clears about 88% of payments, exact TreeSHAP explains the rest, and a retried payment returns its first answer without touching card history. Each payment shows the sliding-window state around it (velocity from 15 minutes to 7 days, spend against the card's baseline, travel speed, cards per device, the platform's own pace) and active card and device rings are listed. Held-out PR-AUC, gatekeeper misses and measured speed sit beside it |
| What should happen to each payment, and what does it cost? | **Router.** Four zones on the calibrated risk: approve, step-up, review, block, with three cutoffs you can move or have found for you. Auto-optimise searches every triple of cutoffs on a fine grid for the most profit that keeps chargebacks and genuine approval inside your limits, and draws the profit-against-chargebacks frontier. Priced in expectation on four simulated days the model never saw; the cutoffs, limits and costs travel in the link |
| How does it hold up when attacked? | **Chaos lab**, inside Live. One click injects a card-testing botnet, account takeovers, impossible travel, a smurfing ring or a genuine flash sale into the stream, and a table shows what was flagged, what was blocked and the money that got through. A structuring watch (three or more payments just under the ₹50,000 reporting cap from one device or merchant in a day) covers what the model misses, and a sale rule lets a review through during a genuine surge at one merchant when the card is known, on its usual device and quiet (it released no fraud in six seeds); a red-team probe asks how little a flagged payment must change to pass; flagged payments are clustered by what the model blamed, so a campaign reads as one incident |
| Would the headline number hold up? | **Rigor**. The same trees trained under a random split, out of time with every label final, and out of time with only the labels known on the training day (fraud not yet reported looks genuine), with 0, 7, 14 and 21-day quarantines, all scored on the same later days with bootstrap intervals. Live **drift gauges** under Live show the population stability index of the last 500 payments against the training distribution. Simulated traffic; the report delay is an assumption and is stated |
| Is the policy I run today any good? | **Overview.** Your current policy, read from the file's decision column or typed in as two lines, priced with the same costs and the same review team as the recommended one, so the saving is against what you run, not against no screening. If your file records fraud only for payments that went through, one switch leaves out what the old policy blocked, because a blocked payment never completes and its fraud label is not evidence |
| Is my score pointing the right way? | **On opening a file.** The score is checked against your own fraud labels: if lower values were riskier it is reversed and the page says so, if it ranks no better than chance the page warns, and a constant score is refused |
| Will it read my Excel export? | **On opening a file.** Dates written as 11/2/2026 9:14, 3.4.26 or with AM and PM are read; the order of day and month is worked out from the column (a first number above 12 can only be a day) and, when nothing settles it, read month first with a warning that shows both readings. A selector next to the column mapping sets it. A time with no zone is taken as written, so 09:14 is hour 9 on any machine |
| What did the policy do to each payment? | **Overview.** Download every payment with its action as CSV: id, time (UTC), amount, score, your fraud label, approve, review or block, whether a rule raised it, whether a review was done or timed out, and your descriptive columns. These are the columns you mapped, not the file's original columns; text that a spreadsheet could run as a formula is made inert |
| Can I paste the result into a ticket? | **Overview.** Copy the audit summary as Markdown: the data and what was left out, the policy, a comparison of no screening, your current policy and this one (cost, saved, fraud stopped, genuine declined, reviews done and timed out), the drift and score-quality checks, and the assumptions. No payment rows, no link |
| Does a score of 20% mean one in five? | **Calibration.** A plot of predicted against seen, band by band, on the line where they agree, with the expected calibration error and the Brier score. On the blocked-labels sample, leaving out the payments the old policy blocked takes the error from 0.0051 to 0.0030 |
| Where does the model earn its keep? | **Segments.** Amount in bands and in four near-equal quartiles, hour, weekday against weekend, and on shift against off shift (from the Staffing hours), plus every mapped descriptive column. Each slice shows payments, fraud rate, share of fraud stopped, genuine declined with its rate, and money saved. Below it, a lift chart: ten equal groups by score, with how much of the fraud the top tenth holds |
| What does the policy get wrong, in money? | **Regret.** Fraud stopped, fraud let through, genuine customers stopped (declines and reviews), genuine passed, with payments and money. The total cost is shown as the sum of its parts. Under it, what moving the block line down or up by 0.02 would change, in fraud, declines, reviews and overall cost |
| Is my change better than before? | **Compare.** Pin the current policy as A, then move the lines, costs, team or rules, or run Cheapest. A table shows A, B (now) and B minus A for saved, total cost, fraud stopped and let through, genuine declined, and reviews sent, done and timed out, with a line naming what you changed. Swap A and current, restore A, or unpin. A is dropped when other data is opened |
| Can I send one case to a colleague? | **Desk.** Copy a link to this case. It holds the payment, the decision, the reasons and the strongest TreeSHAP effects in the address fragment, so it opens in a fresh tab with nothing loaded and nothing sent, and a Close button takes you back. Only simulated cases can be linked: a payment from your own file is never put into an address |
| Can I work the queue from the keyboard? | **Desk.** J and K move through the queue, A, R and B mark the open case approve, review or block and move on, U clears, C copies the link, E downloads the case file, ? shows the help. Keys work only while the Desk is on screen, never inside a field and never with Ctrl, Cmd or Alt. A line shows how many you marked, how many match the model, and the fraud among them by the simulator's own label |
| What if my file is huge? | **Your data.** Reading and building run in a worker with a progress bar and a Cancel button. Past 150,000 rows or 35 MB a plain note says it will take longer; the lower sections build as you scroll to them and the scatter draws a sample of the ordinary payments, while every total counts every row. Past 500,000 rows or 100 MB the file is refused with what to do: sample it or split it |
| Can an incident become a rule? | **Live.** "Mine a rule from this incident" reads up to three cut points on the model's own features that describe the incident and little else. Two of every five payments are held back, and the table shows the rule on both parts, with what it would add that the model had approved. Applying it sends only matching approved payments to review: it never approves one and never overrides a block. Simulated payments only |
| I have no file to try. | **Your data.** Three synthetic files open in one click (checkout, digital goods, and one where fraud is recorded only for payments the old policy let through), made in the browser from a fixed seed, in rupees, and labelled synthetic on the page |
| What if my team works office hours? | **Staffing.** Set the hours, the zone and the days are every day: a review arriving after closing waits for the next opening and times out if that is later than your limit. Needs a file with real dates |
| Can the policy go into my rules engine? | **Overview.** Download the policy as JSON: the two lines, the rules, the team and costs, and what it measured. A payment is decided by its score band, raised by any matching rule |
| Is the score as good now as it was at the start? | **Drift.** Your file is cut into windows with equal numbers of fraud cases, each window gets a ranking quality and a 95% interval, and the first and last are compared: it only says better or worse when the intervals do not overlap |
| What would asking for a step-up before declining do? | **Thresholds, Step-up.** A four-zone policy priced on your file when its score is a probability, with the limits you set on chargebacks and genuine approval and an Auto-optimise. The step-up leak, review catch and wrong-decline rates are assumptions and the page says so |
| Which cases should the team open first? | **Cases.** For the payments your policy sends to review, how many fraud and how much fraud money the first N find when opened by score, by amount, by score × amount, or in arrival order: measured on your file's own labels. Score × amount is left out when the score is not a probability |
| What does an analyst do next? | **Desk**, in the simulated Lab. A review queue on simulated payments; a 90% split-conformal verdict (sure or unsure) calibrated on one simulated history and checked on another; the nearest single change that would clear a payment; a case file to download (JSON or text); a flight record that replays a decision from its recorded inputs; and a shadow four-zone router run beside the live policy |
| How do I sign this off? | **Decision record.** A text file of the data, model, lines, rules, team, costs and outcome, with a link that reopens the settings |
| What does it cost in my currency? | **Currency.** 30 currencies at European Central Bank reference rates, with the date shown |

Thresholds and staffing are connected: the review band is the team's workload, so a line that looks cheap on paper shows its real cost once reviews start timing out. No commercial fraud tool found during research links the two.

![Thresholds: total cost as the review line moves, with every review done and with the team you have](docs/screenshots/thresholds.png)

![Staffing: reviews in time, timeouts, waits and total cost by team size](docs/screenshots/staffing.png)

## Your data

| Field | Required | Recognised headers |
| --- | --- | --- |
| Time | yes | time, timestamp, date, created_at, trans_date_trans_time |
| Amount | yes | amount, amt, value, total (both 1,234.56 and 1.234,56 read) |
| Score | yes | score, risk, risk_score, probability, prediction |
| Fraud outcome | yes | fraud, is_fraud, label, class, chargeback (1/0, true/false, yes/no) |
| Reported at | no | reported_at, dispute_date, chargeback_date, report_date (empty where nothing was reported) |
| Card network | no | network, card_brand, scheme (Visa and Mastercard read in any spelling) |
| Transaction id, second score, merchant, category, country, channel, device, decision | no | common names for each |

A disputes export (transaction id, dispute date, optional reason code) can be joined to an open file. Fraud reason codes mark the payment as fraud: Visa 10.x; Mastercard 4837, 4840, 4849, 4863, 4870, 4871; American Express F24, F29, F30, F31; Discover UA01, UA02, UA05, UA06.

Comma, semicolon, tab or pipe separated. Columns are detected automatically and can be changed; the mapping is remembered in your browser for files with the same header. A column of full card numbers (13 to 19 digits passing the Luhn check) stops the import. Parsing runs in a background worker, so large files don't freeze the page.

![Column mapping for a semicolon-separated file with comma decimals](docs/screenshots/import.png)

![Segments by country on a sample file](docs/screenshots/segments.png)

The sample file in the two screenshots above uses real payments from the public data with made-up category, country and channel columns added, to show the segment views.

Settings (team, costs, currency, rules, programme thresholds) are kept in the page address, so a link reproduces the same view. Data is never put in the link.

## The public data

| | |
| --- | --- |
| Dataset | Credit Card Fraud Detection, ULB Machine Learning Group and Worldline |
| Contents | 284,807 card payments, September 2013, 492 fraud. Fields published as anonymous components V1–V28, plus time and amount |
| Licence | ODbL 1.0 (database), DbCL 1.0 (contents) |
| Shown | The last 20% by time: 56,962 payments, 75 fraud, €7,729. No model saw them while learning |

| Model | PR-AUC (95% interval) |
| --- | --- |
| Gradient-boosted trees | 0.766 (0.686–0.862) |
| Logistic regression | 0.796 (0.688–0.884) |
| Isolation forest, no labels | 0.029 (0.022–0.042) |

Protocol: [docs/benchmark.md](docs/benchmark.md). Reproduce with `npm run benchmark` (downloads the dataset once, checked by SHA-256).

<img src="docs/screenshots/phone.png" alt="FraudLens on a phone" width="300" />

## How it calculates

- Block at or above the block line, review between the lines, approve below.
- Reviews queue as they arrive; each analyst takes one at a time; a review not started before the timeout is approved.
- A reviewed fraud is stopped. Fraud let through costs its amount times the fraud cost multiple. A declined genuine payment costs the decline share of its amount.
- Cheapest lines: the lowest total cost over all pairs of cut points in the ranking (prefix sums, so it stays fast on millions of rows), assuming every review is done; the capacity version caps the review band at what the team can handle. Found on the score alone; rules in the policy apply on top.
- Rules are parsed into a tree and compiled; nothing is passed to `eval`. A rule's effect is the whole policy run with and without it, queue included, so a review rule that floods the queue is charged for the fraud that times out. Block rules win over review rules; neither lowers what the score decided.
- Report delays are measured on payments at least 120 days old, so slow reports have had time to arrive. Each reported fraud on a recent payment stands for 1 ÷ the share of reports in at its age. Mature: older than the 95th-percentile delay.
- Visa VAMP: fraud reports and disputes over card-not-present payments in the same month, one count per payment; excessive at 1.5% and 1,500 (from 1 April 2026 in Asia Pacific, Canada, Europe and the US). Mastercard: chargebacks over the previous month's payments; ECM at 1.5% and 100, HECM at 3% and 300. Under the policy, stopped fraud draws no dispute and blocked payments aren't settled. Programmes change; your acquirer's figures win.

## Run and test

```bash
npm install
npm run dev -w apps/web
npm run lint && npm run typecheck && npm test
npm run test:e2e
npx tsx scripts/export-browser-model.ts   # rebuilds apps/web/public/models/gbdt_v1.json
```

Engine tests include a brute-force check that the threshold optimiser finds the true cheapest policy, and a timing test for a 10,000-analyst team on 50,000 reviews.

`apps/api` is a separate real-time scoring service (Fastify): score a payment or a batch, stream decisions, record analyst labels, retrain a challenger. Its model uses behavioural features the public data doesn't have, so it is trained on a simulated payment history (`npm run train`).

## Limits

- The public-data results come from one 2013 European card dataset with 492 frauds in 284,807 payments. Another market, year or fraud mix will behave differently.
- The cost figures use the costs you enter. They are only as true as those inputs.
- The real-time service (`apps/api`) is trained on simulated traffic, because the public data has no behavioural features. Treat its scores as a demonstration of the method.
- Dispute reason codes cover Visa, Mastercard, American Express and Discover as listed above, and nothing else.
- The service has no sign-in. Without `ADMIN_TOKEN`, its write routes are open. See [SECURITY.md](SECURITY.md).

## Why TypeScript

The engine that picks thresholds, sizes teams and prices every choice runs the same code in the browser, in the tests and in the API, so a number on screen can be reproduced exactly by `npm test`. Strict types keep the transaction, score and cost shapes identical across the parser, the optimiser and the service, and the brute-force optimiser check in the tests would not be practical if the browser and the server used different implementations.

## Licence

Code: MIT. Payment data: © ULB Machine Learning Group and Worldline, ODbL 1.0 with DbCL 1.0 contents ([publisher](https://www.kaggle.com/datasets/mlg-ulb/creditcardfraud), [file used](https://storage.googleapis.com/download.tensorflow.org/data/creditcard.csv)); `apps/web/public/replay.json` is a derived database offered under the same licence. Exchange rates: European Central Bank.

# FraudLens

Drop in a CSV or Excel file of scored, labelled transactions and see where to set your block and review lines, how many analysts you need, and what each choice costs. The file stays in your browser.

Live: https://online-payment-fraud-detection-ruby.vercel.app

With no file it runs on 56,962 real card payments (ULB and Worldline). A simulated stream, clearly labelled, shows the live parts: tree-model scoring, attack injection, a review desk.

## What it does

- Finds the cheapest block and review lines for the costs you enter
- Sizes the review team and shows what slow reviews cost
- Backtests rules before you ship them
- Handles delayed fraud labels and Visa and Mastercard dispute ratios
- Checks calibration, compares models and watches for drift
- Shows where the fraud sits: slices, a lift chart and a regret matrix
- Pins one policy and compares it with another, then exports the policy or an annotated file
- Shows every amount in 30 currencies, rupees first
- Live section: a simulated stream scored by a tree model, with a reason for every decision, attack injection, a one-click simulated card-testing surge and a review desk
- Saves a one-page risk memo (HTML, no links, amounts in the chosen currency with the rate source and date) to print or send

## Run

```
npm install
npm run dev
npm test
```

Needs Node 22.13 or newer.

Set `ADMIN_TOKEN` when you run the API, or its write routes are open.

MIT. Payment data: ULB Machine Learning Group and Worldline, ODbL 1.0.

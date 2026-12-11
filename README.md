# FraudLens

Drop in a CSV or Excel file of scored, labelled transactions and see where to set your block and review lines, how many analysts you need, and what each choice costs. The file stays in your browser.

Live: https://online-payment-fraud-detection-ruby.vercel.app

With no file it runs on 56,962 real card payments (ULB and Worldline). A simulated stream, clearly labelled, shows the live parts: tree-model scoring, attack injection, a review desk.

## Run

```
npm install
npm run dev
npm test
```

Needs Node 22.13 or newer.

## Limits

- The public data is one 2013 European dataset, 492 frauds in 284,807 payments. Other markets will look different.
- Cost figures are only as good as the costs you enter.
- The live stream is simulated, because the public data has no behavioural features.
- The API has no sign-in. Without `ADMIN_TOKEN` its write routes are open.

MIT. Payment data: ULB Machine Learning Group and Worldline, ODbL 1.0.

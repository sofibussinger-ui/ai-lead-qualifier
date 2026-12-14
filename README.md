# AI Lead Qualifier (n8n)

![AI Lead Qualifier overview](docs/cover.png)

An n8n workflow that receives inbound leads from a web form, validates them, scores them with an LLM, stores them in Google Sheets and emails you when a lead is hot. If the LLM is down or answers garbage, a transparent rules-based score takes over, so no lead is ever lost.

Built to be reviewed: the business logic is plain JavaScript with unit tests, the workflow JSON is generated from it, and the whole flow runs offline against a mock LLM in a real n8n instance.

Open `docs/interactive-demo.html` in a browser to play with it: pick a lead, break the secret or the LLM, and watch each step run. It uses the real scoring code from `src/lead-logic.js`; the LLM and Google services are simulated.

## What it does

```
POST /webhook/lead-intake
  -> authenticate (shared secret) and validate the payload
  -> ask the LLM for score, intent, reasons, next step
  -> if the LLM fails after 3 retries or replies with unusable output, fall back to rules
  -> save to Google Sheets (one row per lead, updated if the same email comes again)
  -> respond with { lead_id, score, tier, method, needs_review }
  -> hot lead? email an alert
```

See [docs/architecture.md](docs/architecture.md) for the diagram and the design decisions.

## Example

```bash
curl -X POST http://localhost:5678/webhook/lead-intake \
  -H "content-type: application/json" \
  -H "x-webhook-secret: $WEBHOOK_SECRET" \
  -d '{"name":"Ana Torres","email":"ana@northwind-logistics.com","company":"Northwind Logistics","role":"COO","budget":"5k-20k","message":"We process about 400 invoices a month by hand. Can you send a quote and book a call this week?"}'
```

```json
{ "ok": true, "lead_id": "L-1x2y3z", "score": 85, "tier": "hot", "method": "llm", "needs_review": false }
```

| Tier | Score |
| --- | --- |
| hot | 70 and above |
| warm | 40 to 69 |
| cold | below 40 |

## Setup

1. Requirements: n8n 2.x (Node 24+). Copy `.env.example` to `.env`, fill it in, and load it into the environment where n8n runs.
2. Import `workflows/lead-qualifier.json` and `workflows/error-handler.json` into n8n.
3. In **Save lead** and **Alert hot lead**, choose your Google credentials. Create a sheet with a tab named `Leads` and this header row: `lead_id, received_at, name, email, company, role, country, source, budget, message, score, tier, method, needs_review, intent, reasons, next_step, llm_error`.
4. In the workflow settings, set **Error workflow** to *Lead qualifier - error handler*.
5. Activate the workflow and point your form at `/webhook/lead-intake` with the `x-webhook-secret` header.

## Tests

![Test run](docs/demo.gif)

The animation is a condensed re-creation of the real test output.

```bash
npm test                 # 12 unit tests, no dependencies
npm run test:integration # starts a mock LLM and a local n8n, runs 10 end-to-end checks
```

The integration test needs `n8n` on your PATH (or `N8N_BIN=/path/to/n8n`). It uses `workflows/lead-qualifier.test.json`, the same graph with the two Google nodes replaced by no-op stubs, so it needs no credentials or API keys. It covers: hot, warm and cold leads, invalid payloads (422), missing and wrong secret (401), a prompt-injection attempt, an LLM HTTP failure, an unusable LLM reply, and idempotency.

## What was verified, and what was not

- Verified on n8n 2.50.9: the unit tests (12) and the 10 end-to-end checks above, including retry and fallback behavior; both production workflow files import cleanly.
- Not executed in this repository: the Google Sheets and Gmail nodes (they need your credentials) and a call to the real LLM API (it needs your key). Their parameters follow the node definitions shipped with n8n 2.50.9. Do a first run with a test sheet and a test inbox.

## Security notes

- Authentication fails closed: with no `WEBHOOK_SECRET`, every request is rejected.
- The form message is untrusted. It is JSON-escaped, delimited in the prompt, and the model is told to treat it as data. Even so, the model's output is only a score: the tier is computed in code, and a large disagreement with the rules sets `needs_review`.
- n8n blocks `$env` access in nodes by default. This project reads its settings from environment variables, so `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` is required. If you prefer, move the API key and secret to n8n credentials instead.
- Successful executions are not stored (`saveDataSuccessExecution: none`) so lead data does not pile up in n8n's execution history. The sample data in this repo is synthetic.
- Leads contain personal data. Make sure your form tells people how it is used and that you can delete a lead on request.

## Project layout

```
src/lead-logic.js     pure functions: validation, scoring, prompt, parsing
test/                 unit tests (node:test)
mock/llm-mock.js      offline stand-in for the LLM API
scripts/              workflow generator, integration test runner
workflows/            generated n8n workflows (committed so you can import them directly)
sample-data/          synthetic leads
```

After changing `src/lead-logic.js`, run `npm run build` to regenerate the workflows. CI fails if they are out of date.

## License

MIT

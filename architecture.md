# Architecture

```mermaid
flowchart LR
  A[Webhook POST /lead-intake] --> B[Validate lead<br/>auth + schema + normalize]
  B -->|invalid| R1[Respond 401 / 422]
  B -->|valid| C[Build LLM request]
  C --> D[HTTP Request: LLM<br/>3 retries, continue on error]
  D --> E[Score lead<br/>LLM result or rules fallback]
  E --> F[Google Sheets<br/>append or update by lead_id]
  F --> R2[Respond 200 with score and tier]
  E --> G{Hot lead?}
  G -->|yes| H[Gmail alert]
  X[Any node fails] -.-> Y[Error workflow<br/>emails the failure]
```

## Design decisions

| Decision | Why |
| --- | --- |
| Logic lives in `src/lead-logic.js` as pure functions | It is unit tested outside n8n and inlined into the Code nodes by `npm run build`, so the workflow JSON is never edited by hand. |
| The LLM is optional, not a single point of failure | If the call fails after retries or returns something unusable, a transparent rules-based score is used and the row is marked `rules_fallback`. |
| The tier is derived from the score in code | The model can be wrong or manipulated; thresholds stay under your control. |
| Untrusted text is escaped and delimited in the prompt | A form message is attacker-controlled input. See the prompt-injection test case. |
| `lead_id` is a hash of the email and the sheet uses append-or-update | Replaying a webhook or a double submit updates one row instead of creating duplicates. |
| Fail closed on authentication | With no `WEBHOOK_SECRET` configured, every request is rejected. |
| `needs_review` flag | When the LLM and the rules disagree by 40+ points, a human should look. |

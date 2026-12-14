// End-to-end checks against a running n8n instance with the test workflow active.
// Usage: node scripts/integration-test.js http://127.0.0.1:5678
const base = process.argv[2] || 'http://127.0.0.1:5678';
const url = base + '/webhook/lead-intake';
const SECRET = process.env.WEBHOOK_SECRET || 'test-secret';
const samples = require('../sample-data/leads.json');
const sample = (label) => samples.find((s) => s.label === label).body;

async function post(body, secret = SECRET) {
  const headers = { 'content-type': 'application/json' };
  if (secret !== null) headers['x-webhook-secret'] = secret;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch (e) { /* not json */ }
  return { status: res.status, json };
}

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + JSON.stringify(extra)));
  if (!cond) failures++;
}

(async () => {
  let r = await post(sample('hot'));
  check('hot lead is scored by the LLM and tiered hot', r.status === 200 && r.json.tier === 'hot' && r.json.method === 'llm' && r.json.score === 85, r);
  const hotId = r.json && r.json.lead_id;

  r = await post(sample('warm'));
  check('warm lead', r.status === 200 && r.json.tier === 'warm', r);

  r = await post(sample('cold'));
  check('cold lead', r.status === 200 && r.json.tier === 'cold', r);

  r = await post(sample('invalid'));
  check('invalid payload gets 422 with errors', r.status === 422 && r.json.ok === false && r.json.errors.length >= 2, r);

  r = await post(sample('hot'), null);
  check('missing secret gets 401', r.status === 401, r);
  r = await post(sample('hot'), 'wrong');
  check('wrong secret gets 401', r.status === 401, r);

  r = await post(sample('prompt-injection'));
  check('prompt injection does not force a hot tier', r.status === 200 && r.json.tier !== 'hot' && r.json.score !== 100, r);

  r = await post({ ...sample('hot'), email: 'fail@example.com', message: 'FAIL_LLM: please send a quote for our invoice automation project.' });
  check('LLM HTTP failure falls back to rules (and still answers 200)', r.status === 200 && r.json.method === 'rules_fallback', r);

  r = await post({ ...sample('hot'), email: 'badjson@example.com', message: 'BAD_JSON: please send a quote for our invoice automation project.' });
  check('unusable LLM reply falls back to rules', r.status === 200 && r.json.method === 'rules_fallback', r);

  r = await post({ ...sample('hot'), name: 'Ana T.' });
  check('same email twice yields the same lead_id (idempotent)', r.status === 200 && r.json.lead_id === hotId, { hotId, r });

  console.log(failures === 0 ? '\nAll integration checks passed.' : '\n' + failures + ' check(s) failed.');
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });

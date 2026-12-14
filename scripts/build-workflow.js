// Generates the n8n workflow JSON files from src/lead-logic.js so the business logic
// is written once, unit tested, and never hand-edited inside the n8n UI.
//
//   node scripts/build-workflow.js
//
// Outputs (in ./workflows):
//   lead-qualifier.json        production workflow (Google Sheets + Gmail)
//   lead-qualifier.test.json   same graph with the two Google nodes replaced by no-op stubs,
//                              used by the integration test (no credentials needed)
//   error-handler.json         error workflow that emails any failure
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const logicSource = fs.readFileSync(path.join(root, 'src', 'lead-logic.js'), 'utf8').split('// --- exports')[0].trim();

const uid = (s) => {
  const h = crypto.createHash('sha1').update(s).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

const code = (name, position, wrapper) => ({
  parameters: { jsCode: `${logicSource}\n\n// ---- node logic ----\n${wrapper}\n` },
  id: uid(name), name, type: 'n8n-nodes-base.code', typeVersion: 2, position,
});

const SHEET_COLUMNS = ['lead_id', 'received_at', 'name', 'email', 'company', 'role', 'country', 'source', 'budget', 'message', 'score', 'tier', 'method', 'needs_review', 'intent', 'reasons', 'next_step', 'llm_error'];

function leadWorkflow({ stubs }) {
  const nodes = [];
  const add = (n) => nodes.push(n);

  add({
    parameters: { content: [
      '## AI lead qualifier',
      '1. Set the environment variables from `.env.example`.',
      '2. In **Save lead** and **Alert hot lead**, pick your Google credentials and set the Sheet.',
      '3. Create a sheet tab named **Leads** with the header row: ' + SHEET_COLUMNS.join(', ') + '.',
      '4. Settings > Error workflow: pick **Lead qualifier - error handler**.',
      '5. Activate, then POST to `/webhook/lead-intake` with header `x-webhook-secret`.',
    ].join('\n'), height: 260, width: 420 },
    id: uid('note'), name: 'Setup notes', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [0, -300],
  });

  add({
    parameters: { httpMethod: 'POST', path: 'lead-intake', responseMode: 'responseNode', options: {} },
    id: uid('Lead intake'), name: 'Lead intake', type: 'n8n-nodes-base.webhook', typeVersion: 2.2, position: [0, 0], webhookId: uid('webhook'),
  });

  add(code('Validate lead', [240, 0], [
    "const item = $input.first().json;",
    "const provided = (item.headers || {})['x-webhook-secret'];",
    "if (!isAuthorized(provided, $env.WEBHOOK_SECRET)) {",
    "  return [{ json: { ok: false, status: 401, errors: ['unauthorized'] } }];",
    "}",
    "const v = validateLead(item.body);",
    "return [{ json: { ok: v.ok, status: v.ok ? 200 : 422, errors: v.errors, lead: v.lead } }];",
  ].join('\n')));

  add({
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: uid('valid-cond'), leftValue: '={{ $json.ok }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and',
      },
      options: {},
    },
    id: uid('Valid?'), name: 'Valid?', type: 'n8n-nodes-base.if', typeVersion: 2.4, position: [480, 0],
  });

  add({
    parameters: { respondWith: 'json', responseBody: '={{ { ok: false, errors: $json.errors } }}', options: { responseCode: '={{ $json.status }}' } },
    id: uid('Respond rejected'), name: 'Respond rejected', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.5, position: [720, 200],
  });

  add(code('Build LLM request', [720, -60], [
    "const lead = $input.first().json.lead;",
    "const model = $env.LLM_MODEL || 'claude-sonnet-5-5';",
    "return [{ json: { llm_body: buildLlmRequest(lead, model, $env.ICP_DESCRIPTION || undefined) } }];",
  ].join('\n')));

  add({
    parameters: {
      method: 'POST',
      url: '={{ $env.LLM_API_URL || "https://api.anthropic.com/v1/messages" }}',
      sendHeaders: true,
      headerParameters: { parameters: [
        { name: 'x-api-key', value: '={{ $env.ANTHROPIC_API_KEY }}' },
        { name: 'anthropic-version', value: '2023-06-01' },
      ] },
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.llm_body) }}',
      options: { timeout: 20000 },
    },
    id: uid('Call LLM'), name: 'Call LLM', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.5, position: [960, -60],
    retryOnFail: true, maxTries: 3, waitBetweenTries: 1500, onError: 'continueRegularOutput',
  });

  add(code('Score lead', [1200, -60], [
    "const lead = $('Validate lead').first().json.lead;",
    "const llm = $input.first().json;",
    "return [{ json: finalizeLead(lead, llm, new Date().toISOString()) }];",
  ].join('\n')));

  if (stubs) {
    add({ parameters: {}, id: uid('Save lead'), name: 'Save lead', type: 'n8n-nodes-base.noOp', typeVersion: 1, position: [1440, -140] });
  } else {
    const schema = SHEET_COLUMNS.map((id) => ({ id, displayName: id, required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: id === 'lead_id' }));
    const value = Object.fromEntries(SHEET_COLUMNS.map((c) => [c, `={{ $json.${c} }}`]));
    add({
      parameters: {
        operation: 'appendOrUpdate',
        documentId: { __rl: true, value: '={{ $env.SHEET_ID }}', mode: 'id' },
        sheetName: { __rl: true, value: 'Leads', mode: 'name' },
        columns: { mappingMode: 'defineBelow', value, matchingColumns: ['lead_id'], schema },
        options: {},
      },
      id: uid('Save lead'), name: 'Save lead', type: 'n8n-nodes-base.googleSheets', typeVersion: 4.7, position: [1440, -140],
    });
  }

  add({
    parameters: {
      respondWith: 'json',
      responseBody: "={{ (() => { const r = $('Score lead').first().json; return { ok: true, lead_id: r.lead_id, score: r.score, tier: r.tier, method: r.method, needs_review: r.needs_review }; })() }}",
      options: {},
    },
    id: uid('Respond accepted'), name: 'Respond accepted', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.5, position: [1680, -140],
  });

  add({
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: uid('hot-cond'), leftValue: '={{ $json.tier }}', rightValue: 'hot', operator: { type: 'string', operation: 'equals' } }],
        combinator: 'and',
      },
      options: {},
    },
    id: uid('Hot lead?'), name: 'Hot lead?', type: 'n8n-nodes-base.if', typeVersion: 2.4, position: [1440, 100],
  });

  if (stubs) {
    add({ parameters: {}, id: uid('Alert hot lead'), name: 'Alert hot lead', type: 'n8n-nodes-base.noOp', typeVersion: 1, position: [1680, 60] });
  } else {
    add({
      parameters: {
        sendTo: '={{ $env.NOTIFY_EMAIL }}',
        subject: '={{ "Hot lead: " + $json.name + " (" + $json.score + "/100)" }}',
        emailType: 'text',
        message: '={{ [$json.name + " <" + $json.email + ">", $json.company, "Score: " + $json.score + " (" + $json.method + ")", "Why: " + $json.reasons, "Next step: " + $json.next_step, "Needs review: " + $json.needs_review, "", $json.message].join("\\n") }}',
        options: {},
      },
      id: uid('Alert hot lead'), name: 'Alert hot lead', type: 'n8n-nodes-base.gmail', typeVersion: 2.2, position: [1680, 60],
    });
  }

  const link = (to, index = 0) => ({ node: to, type: 'main', index });
  const connections = {
    'Lead intake': { main: [[link('Validate lead')]] },
    'Validate lead': { main: [[link('Valid?')]] },
    'Valid?': { main: [[link('Build LLM request')], [link('Respond rejected')]] },
    'Build LLM request': { main: [[link('Call LLM')]] },
    'Call LLM': { main: [[link('Score lead')]] },
    'Score lead': { main: [[link('Save lead'), link('Hot lead?')]] },
    'Save lead': { main: [[link('Respond accepted')]] },
    'Hot lead?': { main: [[link('Alert hot lead')], []] },
  };
  return {
    name: stubs ? 'Lead qualifier (test stubs)' : 'Lead qualifier',
    nodes, connections,
    settings: { executionOrder: 'v1', saveDataSuccessExecution: 'none' },
    active: false,
  };
}

function errorWorkflow() {
  const nodes = [
    { parameters: {}, id: uid('Error Trigger'), name: 'Error Trigger', type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, position: [0, 0] },
    code('Format error', [240, 0], [
      "const e = $input.first().json;",
      "const text = [",
      "  'Workflow: ' + (e.workflow && e.workflow.name),",
      "  'Failed node: ' + (e.execution && e.execution.lastNodeExecuted),",
      "  'Error: ' + (e.execution && e.execution.error && e.execution.error.message),",
      "  'Execution: ' + (e.execution && (e.execution.url || e.execution.id)),",
      "].join('\\n');",
      "return [{ json: { subject: 'n8n failure: ' + (e.workflow && e.workflow.name), text } }];",
    ].join('\n')),
    {
      parameters: { sendTo: '={{ $env.NOTIFY_EMAIL }}', subject: '={{ $json.subject }}', emailType: 'text', message: '={{ $json.text }}', options: {} },
      id: uid('Email failure'), name: 'Email failure', type: 'n8n-nodes-base.gmail', typeVersion: 2.2, position: [480, 0],
    },
  ];
  const link = (to) => ({ node: to, type: 'main', index: 0 });
  return {
    name: 'Lead qualifier - error handler', nodes,
    connections: { 'Error Trigger': { main: [[link('Format error')]] }, 'Format error': { main: [[link('Email failure')]] } },
    settings: { executionOrder: 'v1' }, active: false,
  };
}

const out = path.join(root, 'workflows');
fs.mkdirSync(out, { recursive: true });
const write = (file, wf) => fs.writeFileSync(path.join(out, file), JSON.stringify(wf, null, 2) + '\n');
write('lead-qualifier.json', leadWorkflow({ stubs: false }));
write('lead-qualifier.test.json', leadWorkflow({ stubs: true }));
write('error-handler.json', errorWorkflow());
console.log('workflows written to ' + out);

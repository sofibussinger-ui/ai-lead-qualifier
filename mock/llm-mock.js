// Tiny offline stand-in for the LLM API (Anthropic Messages response shape).
// Used by the integration test so it needs no API key and costs nothing.
//   message contains FAIL_LLM  -> HTTP 500
//   message contains BAD_JSON  -> 200 with text that is not JSON
//   otherwise                  -> deterministic score from simple keywords
const http = require('node:http');
const PORT = Number(process.env.MOCK_PORT || 4010);

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let content = '';
    try { content = JSON.parse(body).messages[0].content; } catch (e) { /* ignore */ }
    if (content.includes('FAIL_LLM')) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"mock failure"}'); }
    const text = content.includes('BAD_JSON')
      ? 'I think this is a good lead!'
      : JSON.stringify({
          score: /quote|pricing|proposal/i.test(content) ? 85 : /newsletter|just looking/i.test(content) ? 15 : 55,
          intent: 'mock',
          reasons: ['mock reason'],
          next_step: 'mock next step',
        });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'mock', type: 'message', role: 'assistant', content: [{ type: 'text', text }] }));
  });
}).listen(PORT, () => console.log('mock LLM listening on ' + PORT));

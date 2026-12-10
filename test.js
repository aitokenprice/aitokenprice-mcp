'use strict';
// Spawns the server against a local copy of models.json and checks the MCP handshake and every tool.
// Usage: AITOKENPRICE_DATA_URL=/path/to/models.json node test.js   (defaults to ../site-v2/dist/api/models.json)
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');

const data = process.env.AITOKENPRICE_DATA_URL || path.join(__dirname, '..', 'site-v2', 'dist', 'api', 'models.json');
const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], { env: Object.assign({}, process.env, { AITOKENPRICE_DATA_URL: data }) });
let buf = '';
const waiting = new Map();
child.stdout.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    const w = waiting.get(msg.id);
    if (w) { waiting.delete(msg.id); w(msg); }
  }
});
let next = 1;
const call = (method, params) => new Promise((resolve) => { const id = next++; waiting.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const tool = async (name, args) => { const r = await call('tools/call', { name, arguments: args }); return r.result.content[0].text; };

(async () => {
  const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.strictEqual(init.result.serverInfo.name, 'aitokenprice');
  assert.ok(init.result.capabilities.tools);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await call('tools/list', {});
  assert.deepStrictEqual(list.result.tools.map((t) => t.name).sort(), ['cheapest_model', 'estimate_cost', 'get_model_price', 'list_models']);

  const one = await tool('get_model_price', { model: 'claude sonnet 5.5' });
  assert.match(one, /Claude Sonnet 5\.5 \(Anthropic\)/);
  assert.match(one, /Input \$2 · output \$10/);
  assert.match(one, /CC BY 4\.0/);
  const byApi = await tool('get_model_price', { model: 'gpt-6.2-sol' });
  assert.match(byApi, /GPT-6\.2 Sol/);
  const missing = await call('tools/call', { name: 'get_model_price', arguments: { model: 'no such model xyz' } });
  assert.strictEqual(missing.result.isError, true);

  const listed = await tool('list_models', { provider: 'openai', tier: 'workhorse' });
  assert.match(listed, /GPT-6\.2 Sol/);
  assert.doesNotMatch(listed, /GPT-6\.1 Sol/, 'previous models are left out by default');

  const est = await tool('estimate_cost', { models: ['claude-sonnet-5-5'], input_tokens: 1e6, output_tokens: 1e6 });
  assert.match(est, /Claude Sonnet 5\.5: \$12\.00/, est);
  const cached = await tool('estimate_cost', { models: ['claude-sonnet-5-5'], input_tokens: 1e6, output_tokens: 0, cached_share: 1 });
  assert.match(cached, /\$0\.1/, cached);

  const cheap = await tool('cheapest_model', { min_capability: 160, limit: 3 });
  assert.match(cheap, /^1\. /);
  const unknown = await call('nope', {});
  assert.strictEqual(unknown.error.code, -32601);
  console.log('All MCP server checks passed.');
  child.kill();
})().catch((e) => { console.error(e); child.kill(); process.exit(1); });

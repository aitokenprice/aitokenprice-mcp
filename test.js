'use strict';
// Spawns the server against local copies of models.json and local.json and checks the MCP handshake and every tool.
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
  assert.strictEqual(init.result.serverInfo.version, '1.1.0');
  assert.ok(init.result.capabilities.tools);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await call('tools/list', {});
  assert.deepStrictEqual(list.result.tools.map((t) => t.name).sort(), [
    'cheapest_model', 'estimate_cost', 'estimate_local_speed', 'get_model_price', 'list_local_models', 'list_models'
  ]);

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

  // Open-weight local hardware/speed/intelligence tools
  const local4090 = await tool('list_local_models', { hardware: '24GB', context: 32768, fit_only: true });
  assert.match(local4090, /RTX 4090/);
  assert.match(local4090, /Inkling 2 Mini/);
  assert.match(local4090, /ECI 152/);
  assert.match(local4090, /1M ctx/);
  assert.match(local4090, /tok\/s/);

  const localQ8Kv = await tool('list_local_models', { hardware: 'RTX 4090', context: 32768, kv_quant: 'q8', fit_only: true });
  assert.match(localQ8Kv, /Q8_0 KV/);
  assert.match(localQ8Kv, /Qwen4 35B-A3B/, 'Qwen4 35B-A3B fits on RTX 4090 with Q8_0 KV cache');

  const localCustom = await tool('list_local_models', { hardware: 'M4 Max', vram_gb: 64, bandwidth_gbs: 546, fit_only: true });
  assert.match(localCustom, /M4 Max \(custom 64 GB, 546 GB\/s\)/);
  assert.match(localCustom, /Inkling 2 Mini/);

  const localMit = await tool('list_local_models', { hardware: 'M5 Ultra 512', license: 'mit', fit_only: true });
  assert.match(localMit, /DeepSeek V4\.1 Flash/);
  assert.match(localMit, /MIT/);

  const speedQ4 = await tool('estimate_local_speed', { model: 'qwen4 35b', kv_quant: 'q8' });
  assert.match(speedQ4, /Qwen4 35B-A3B/);
  assert.match(speedQ4, /Apache 2\.0/);
  assert.match(speedQ4, /Q8_0 KV/);
  assert.match(speedQ4, /huggingface\.co\/Qwen\/Qwen4-35B-A3B/);
  assert.match(speedQ4, /RTX 4090/);
  assert.match(speedQ4, /\$0\.03 \/ \$0\.18/);

  const unknown = await call('nope', {});
  assert.strictEqual(unknown.error.code, -32601);
  console.log('All MCP server checks passed.');
  child.kill();
})().catch((e) => { console.error(e); child.kill(); process.exit(1); });

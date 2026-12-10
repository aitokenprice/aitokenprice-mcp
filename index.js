#!/usr/bin/env node
'use strict';
// AI Token Price MCP server: live AI model API prices for coding assistants (Claude Code, Cursor, and any MCP client).
// Zero dependencies. Speaks MCP over stdio (newline-delimited JSON-RPC 2.0) and reads the free CC BY 4.0 data at
// https://aitokenprice.com/api/models.json, cached for an hour. Every answer names its source and check date.

const VERSION = '1.0.0';
const DATA_URL = process.env.AITOKENPRICE_DATA_URL || 'https://aitokenprice.com/api/models.json';
const CACHE_MS = 60 * 60 * 1000;
const CREDIT = 'Source: AI Token Price (https://aitokenprice.com), CC BY 4.0. Prices in US dollars per 1M tokens, checked on each provider’s own pricing page.';

let cache = { at: 0, data: null };
async function loadModels() {
  if (cache.data && Date.now() - cache.at < CACHE_MS) return cache.data;
  let json;
  if (/^https?:/.test(DATA_URL)) {
    const res = await fetch(DATA_URL, { headers: { 'User-Agent': `aitokenprice-mcp/${VERSION}` } });
    if (!res.ok) throw new Error(`Could not fetch prices (HTTP ${res.status})`);
    json = await res.json();
  } else {
    json = JSON.parse(require('fs').readFileSync(DATA_URL, 'utf8'));
  }
  cache = { at: Date.now(), data: json };
  return json;
}

// ---------- helpers ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const money = (v) => (v == null ? 'n/a' : '$' + (v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 1 ? v.toFixed(2) : v < 0.01 ? String(+v.toFixed(4)) : v.toFixed(3).replace(/0$/, '')));
const per1m = (v) => (v == null ? 'n/a' : '$' + (v % 1 === 0 ? String(v) : Math.abs(Math.round(v * 100) - v * 100) < 1e-9 ? v.toFixed(2) : String(+v.toFixed(4))));
const blended = (m) => (m.price ? (3 * m.price.input + m.price.output) / 4 : Infinity);

function findModel(models, query) {
  const q = norm(query);
  if (!q) return null;
  const exact = models.find((m) => norm(m.id) === q || norm(m.apiId) === q || norm(m.name) === q);
  if (exact) return exact;
  const partial = models.filter((m) => norm(m.name).includes(q) || norm(m.id).includes(q) || norm(m.apiId).includes(q));
  partial.sort((a, b) => (a.status === 'current' ? 0 : 1) - (b.status === 'current' ? 0 : 1) || a.name.length - b.name.length);
  return partial[0] || null;
}

function describe(m) {
  const p = m.price || {};
  const lines = [
    `${m.name} (${m.provider}), API ID ${m.apiId}, status: ${m.status}${m.retires ? `, retires ${m.retires}` : ''}`,
    `Input ${per1m(p.input)} · output ${per1m(p.output)} · cached input ${per1m(p.cacheRead)} per 1M tokens${p.batchDiscount ? ` · batch ${Math.round(p.batchDiscount * 100)}% off` : ''}`
  ];
  if (p.longContext) lines.push(p.longContext.inputMultiplier ? `Prompts over ${p.longContext.above.toLocaleString('en-US')} tokens: input ×${p.longContext.inputMultiplier}, output ×${p.longContext.outputMultiplier}` : `Prompts over ${p.longContext.above.toLocaleString('en-US')} tokens: ${per1m(p.longContext.input)} / ${per1m(p.longContext.output)}`);
  if (p.offPeak) lines.push(`Off-peak: ${per1m(p.offPeak.input)} / ${per1m(p.offPeak.output)}`);
  if (m.promo) lines.push(`Temporary price${m.promo.until ? ` until ${m.promo.until}` : ''}${m.promo.then ? `, then ${per1m(m.promo.then.input)} / ${per1m(m.promo.then.output)}` : ''}`);
  if (m.hostedVia) lines.push(`Open-weight model; price is the cheapest host we found (${m.hostedVia}).`);
  if (m.context) lines.push(`Context window ${m.context.toLocaleString('en-US')} tokens${m.maxOutput ? `, max output ${m.maxOutput.toLocaleString('en-US')}` : ''}`);
  if (m.capability) lines.push(`Epoch Capabilities Index ${m.capability.score} (range ${m.capability.low}–${m.capability.high}); scores from Epoch AI, CC BY 4.0`);
  lines.push(`Checked ${m.verified} · ${m.url}`);
  return lines.join('\n');
}

function cost(m, input, output, cachedShare) {
  const p = m.price;
  const share = Math.min(1, Math.max(0, cachedShare || 0));
  const cacheRate = p.cacheRead != null ? p.cacheRead : p.input;
  return (input * (1 - share) * p.input + input * share * cacheRate + output * p.output) / 1e6;
}

// ---------- tools ----------
const TOOLS = [
  {
    name: 'get_model_price',
    description: 'Current API price of one AI model (input, output and cached input per 1M tokens, batch discount, long-prompt rates, context window, check date and source). Accepts a name or API ID such as "claude sonnet 5.5" or "gpt-6.2-sol".',
    inputSchema: { type: 'object', properties: { model: { type: 'string', description: 'Model name or API ID' } }, required: ['model'] },
    run: async ({ model }) => {
      const { models } = await loadModels();
      const m = findModel(models, model);
      if (!m) return { text: `No model matching "${model}". Try list_models to see names.`, error: true };
      return { text: describe(m) };
    }
  },
  {
    name: 'list_models',
    description: 'List AI models with their API prices, filtered by provider, tier (frontier, workhorse, small) and status (current by default), sorted by price.',
    inputSchema: { type: 'object', properties: {
      provider: { type: 'string', description: 'Provider name, e.g. "Anthropic", "OpenAI", "Google"' },
      tier: { type: 'string', enum: ['frontier', 'workhorse', 'small'] },
      status: { type: 'string', enum: ['current', 'previous', 'all'], description: 'Default: current' },
      sort: { type: 'string', enum: ['blended', 'input', 'output'], description: 'Default: blended (3 input : 1 output)' },
      limit: { type: 'number', description: 'Default 25' }
    } },
    run: async (a) => {
      const { models } = await loadModels();
      const status = a.status || 'current';
      const key = a.sort || 'blended';
      const list = models.filter((m) => m.price && (status === 'all' || m.status === status) && (!a.provider || norm(m.provider).includes(norm(a.provider)) || norm(m.providerId) === norm(a.provider)) && (!a.tier || m.tier === a.tier))
        .sort((x, y) => (key === 'blended' ? blended(x) - blended(y) : x.price[key] - y.price[key]))
        .slice(0, Math.max(1, Math.min(100, a.limit || 25)));
      if (!list.length) return { text: 'No models match those filters.' };
      return { text: list.map((m) => `${m.name} (${m.provider}, ${m.tier}): ${per1m(m.price.input)} in / ${per1m(m.price.output)} out${m.price.cacheRead != null ? ` / ${per1m(m.price.cacheRead)} cached` : ''} per 1M · checked ${m.verified}`).join('\n') };
    }
  },
  {
    name: 'estimate_cost',
    description: 'Estimate what a workload costs on one or more models: input and output tokens (a month, a task or a request), and the share of input served from cache.',
    inputSchema: { type: 'object', properties: {
      models: { type: 'array', items: { type: 'string' }, description: 'Model names or API IDs' },
      input_tokens: { type: 'number' },
      output_tokens: { type: 'number' },
      cached_share: { type: 'number', description: 'Share of input tokens read from cache, 0 to 1. Default 0' }
    }, required: ['models', 'input_tokens', 'output_tokens'] },
    run: async (a) => {
      const { models } = await loadModels();
      const rows = (a.models || []).map((q) => [q, findModel(models, q)]);
      const out = rows.map(([q, m]) => (m && m.price ? `${m.name}: ${money(cost(m, a.input_tokens, a.output_tokens, a.cached_share))}` : `${q}: not found`));
      return { text: `${Number(a.input_tokens).toLocaleString('en-US')} input and ${Number(a.output_tokens).toLocaleString('en-US')} output tokens${a.cached_share ? `, ${Math.round(a.cached_share * 100)}% of input cached` : ''}, at standard rates (no batch, no long-prompt surcharge):\n${out.join('\n')}` };
    }
  },
  {
    name: 'cheapest_model',
    description: 'The cheapest current models, optionally within a tier and above an Epoch Capabilities Index score (e.g. 160), by blended price (3 input : 1 output).',
    inputSchema: { type: 'object', properties: {
      tier: { type: 'string', enum: ['frontier', 'workhorse', 'small'] },
      min_capability: { type: 'number', description: 'Minimum Epoch Capabilities Index score; models without a score are left out when set' },
      limit: { type: 'number', description: 'Default 5' }
    } },
    run: async (a) => {
      const { models } = await loadModels();
      const list = models.filter((m) => m.status === 'current' && m.price && !m.hostedVia && (!a.tier || m.tier === a.tier) && (a.min_capability == null || (m.capability && m.capability.score >= a.min_capability)))
        .sort((x, y) => blended(x) - blended(y)).slice(0, Math.max(1, Math.min(20, a.limit || 5)));
      if (!list.length) return { text: 'No current model matches.' };
      return { text: list.map((m, i) => `${i + 1}. ${m.name} (${m.provider}): ${per1m(m.price.input)} / ${per1m(m.price.output)} per 1M${m.capability ? `, capability ${m.capability.score}` : ''} · ${m.url}`).join('\n') + '\nFirst-party APIs only; open-weight models sold by other hosts are left out.' };
    }
  }
];

// ---------- MCP over stdio ----------
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }
function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function fail(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'aitokenprice', title: 'AI Token Price', version: VERSION },
      instructions: 'Live AI model API prices from aitokenprice.com. Use get_model_price for one model, list_models or cheapest_model to choose, estimate_cost to price a workload. Quote the check date and credit AI Token Price.'
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === (params && params.name));
    if (!tool) return fail(id, -32602, `Unknown tool ${params && params.name}`);
    try {
      const r = await tool.run((params && params.arguments) || {});
      return reply(id, { content: [{ type: 'text', text: `${r.text}\n\n${CREDIT}` }], isError: !!r.error });
    } catch (e) {
      return reply(id, { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
    }
  }
  if (id !== undefined && id !== null) return fail(id, -32601, `Method not found: ${method}`);
  // Notifications (initialized, cancelled) need no reply.
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    const job = handle(msg).catch((e) => { if (msg.id != null) fail(msg.id, -32603, e.message); });
    pending.add(job);
    job.finally(() => pending.delete(job));
  }
});
// When the client closes the input, finish any lookups still in flight before exiting.
const pending = new Set();
process.stdin.on('end', () => { Promise.allSettled([...pending]).then(() => process.exit(0)); });

module.exports = { findModel, cost, describe, TOOLS };

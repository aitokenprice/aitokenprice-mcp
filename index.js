#!/usr/bin/env node
'use strict';
// AI Token Price MCP server: live AI model API prices AND open-weight local hardware/speed/intelligence estimates
// for coding assistants (Claude Code, Cursor, and any MCP client).
// Zero dependencies. Speaks MCP over stdio (newline-delimited JSON-RPC 2.0) and reads the free CC BY 4.0 data at
// https://aitokenprice.com/api/models.json and https://aitokenprice.com/api/local.json, cached for an hour.

const fs = require('fs');
const path = require('path');

const VERSION = '1.1.0';
const DATA_URL = process.env.AITOKENPRICE_DATA_URL || 'https://aitokenprice.com/api/models.json';
const LOCAL_URL = process.env.AITOKENPRICE_LOCAL_URL || (/^https?:/.test(DATA_URL)
  ? DATA_URL.replace(/models\.json(\?.*)?$/, 'local.json$1')
  : path.join(path.dirname(DATA_URL), 'local.json'));
const CACHE_MS = 60 * 60 * 1000;
const CREDIT = 'Source: AI Token Price (https://aitokenprice.com), CC BY 4.0. API prices in USD per 1M tokens checked against provider pages or third-party host listings; local speeds are bandwidth estimates calibrated against llama.cpp; capability scores from Epoch AI (CC BY 4.0).';

const caches = new Map();
async function loadJson(url) {
  const hit = caches.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  let json;
  if (/^https?:/.test(url)) {
    const res = await fetch(url, { headers: { 'User-Agent': `aitokenprice-mcp/${VERSION}` } });
    if (!res.ok) throw new Error(`Could not fetch ${url} (HTTP ${res.status})`);
    json = await res.json();
  } else {
    json = JSON.parse(fs.readFileSync(url, 'utf8'));
  }
  caches.set(url, { at: Date.now(), data: json });
  return json;
}
const loadModels = () => loadJson(DATA_URL);
const loadLocal = () => loadJson(LOCAL_URL);

// ---------- helpers ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const money = (v) => (v == null ? 'n/a' : '$' + (v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 1 ? v.toFixed(2) : v < 0.01 ? String(+v.toFixed(4)) : v.toFixed(3).replace(/0$/, '')));
const per1m = (v) => (v == null ? 'n/a' : '$' + (v % 1 === 0 ? String(v) : Math.abs(Math.round(v * 100) - v * 100) < 1e-9 ? v.toFixed(2) : String(+v.toFixed(4))));
const blended = (m) => (m.price ? (3 * m.price.input + m.price.output) / 4 : Infinity);
const fmtTps = (t) => (t >= 20 ? String(Math.round(t)) : t.toFixed(1));
const fmtGb = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v))) + ' GB';
const fmtCtx = (n) => (n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1000 ? `${Math.round(n / 1024)}K` : String(n));
const FIT_LABEL = { ok: 'Fits', offload: 'Partly (RAM offload)', no: 'Won’t fit' };
const FIT_ORDER = { ok: 0, offload: 1, no: 2 };

// Exact parity with site-v2/src/assets/js/calc.js localEstimate()
const KV_SCALES = { fp16: 1, q8: 0.5, q80: 0.5, q4: 0.25, q40: 0.25 };
const KV_LABELS = { 1: 'FP16 KV', 0.5: 'Q8_0 KV', 0.25: 'Q4_0 KV' };
const CANONICAL_MEM = { 12: 'rtx-3060-12', 16: 'rtx-5060-ti-16', 24: 'rtx-4090', 32: 'rtx-5090', 128: 'm5-max-128', 512: 'm5-ultra-512' };

function localEstimate(model, quant, device, ctxTokens, sys, kvScale) {
  const scale = kvScale > 0 ? kvScale : 1;
  const weights = model.total * quant.bpw / 8;
  const kv = model.kv * 1024 * ctxTokens * scale / 1e9;
  const need = weights + kv + 1 + 0.02 * weights;
  const read = model.active * quant.bpw / 8 + (model.xb || 0);
  const t0 = ((device.t0 || 0) + (model.ov || 0)) / 1000;
  const r = { weightsGB: weights, kvGB: kv, needGB: need, fit: 'ok', offloadShare: 0, tps: 0 };
  if (need <= device.use) {
    r.tps = 1 / ((read + kv) / (device.eff * device.bw) + t0);
  } else if (device.kind === 'gpu' && sys && need <= device.use + sys.gb) {
    const f = Math.min(1, (need - device.use) / weights);
    r.fit = 'offload';
    r.offloadShare = f;
    r.tps = 1 / (((1 - f) * read + kv) / (device.eff * device.bw) + (f * read) / sys.effectiveGBs + t0 * 1.5);
  } else {
    r.fit = 'no';
  }
  return r;
}

function findModel(models, query) {
  const q = norm(query);
  if (!q) return null;
  const exact = models.find((m) => norm(m.id) === q || norm(m.apiId) === q || norm(m.name) === q);
  if (exact) return exact;
  const partial = models.filter((m) => norm(m.name).includes(q) || norm(m.id).includes(q) || norm(m.apiId).includes(q));
  partial.sort((a, b) => (a.status === 'current' ? 0 : 1) - (b.status === 'current' ? 0 : 1) || a.name.length - b.name.length);
  return partial[0] || null;
}

function findDevice(devices, query) {
  if (!query) return devices.find((d) => d.id === 'rtx-4090') || devices[0];
  const q = norm(query);
  const exact = devices.find((d) => norm(d.id) === q || norm(d.name) === q);
  if (exact) return exact;
  const memMatch = q.match(/^(\d+)gb$/);
  if (memMatch) {
    const gb = Number(memMatch[1]);
    const canon = CANONICAL_MEM[gb] && devices.find((d) => d.id === CANONICAL_MEM[gb]);
    if (canon) return canon;
    const byMem = devices.find((d) => d.mem === gb);
    if (byMem) return byMem;
  }
  const partial = devices.filter((d) => norm(d.name).includes(q) || norm(d.id).includes(q));
  partial.sort((a, b) => a.name.length - b.name.length);
  return partial[0] || null;
}

function resolveDevice(devices, a) {
  if (a.vram_gb != null && Number(a.vram_gb) > 0) {
    const mem = Number(a.vram_gb);
    const bw = Number(a.bandwidth_gbs) > 0 ? Number(a.bandwidth_gbs) : (mem >= 64 ? 400 : 500);
    const unified = mem >= 64;
    return {
      id: 'custom',
      name: a.hardware ? `${a.hardware} (custom ${mem} GB, ${bw} GB/s)` : `Custom ${mem} GB (${bw} GB/s)`,
      mem,
      use: unified ? Math.round(mem * 0.8) : Math.max(1, mem - 1),
      bw,
      eff: 0.82,
      t0: 0.8,
      kind: unified ? 'apple' : 'gpu'
    };
  }
  return findDevice(devices, a.hardware);
}

function resolveKvScale(kvQuant) {
  if (!kvQuant) return 1;
  const s = KV_SCALES[norm(kvQuant)];
  return s || null;
}

function findQuant(quants, query, fallbackId) {
  if (!query) return quants.find((x) => x.id === fallbackId) || quants[0];
  const q = norm(query);
  return quants.find((x) => norm(x.id) === q || norm(x.name).includes(q)) || null;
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
  },
  {
    name: 'list_local_models',
    description: 'List open-weight models that run locally on a chosen GPU, Mac, or custom VRAM/bandwidth spec (e.g. "RTX 4090", "24GB", "M5 Max 128", or custom vram_gb + bandwidth_gbs), with Epoch AI capability score, memory needed (weights + KV cache), fit status, bandwidth-estimated decode speed (tok/s), context window, licence and hosted API price.',
    inputSchema: { type: 'object', properties: {
      hardware: { type: 'string', description: 'GPU or computer name/ID or VRAM size, e.g. "RTX 4090", "RTX 5090", "24GB", "16GB", "M5 Max 128". Default: RTX 4090 (24 GB)' },
      vram_gb: { type: 'number', description: 'Optional custom VRAM / unified memory in GB (for hardware not in the preset list, e.g. 64 for an M4 Max)' },
      bandwidth_gbs: { type: 'number', description: 'Optional custom memory bandwidth in GB/s (used with vram_gb, e.g. 546 for M4 Max or 717 for RTX 4080)' },
      context: { type: 'number', description: 'Context length in tokens (e.g. 8192, 32768, 131072). Default: 32768' },
      quant: { type: 'string', description: 'Optional weight quantisation override: iq4, q4, q5, q6, q8, bf16, mxfp4. Default: each model’s usual quant' },
      kv_quant: { type: 'string', enum: ['fp16', 'q8', 'q4'], description: 'KV-cache precision: fp16 (default), q8 (half KV memory), or q4 (quarter KV memory)' },
      fit_only: { type: 'boolean', description: 'Only return models that fully fit in VRAM / unified memory without RAM offload. Default: false' },
      min_capability: { type: 'number', description: 'Minimum Epoch Capabilities Index score' },
      license: { type: 'string', description: 'Filter by licence substring, e.g. "apache" or "mit"' },
      sort: { type: 'string', enum: ['capability', 'speed', 'memory', 'api_price'], description: 'Default: capability (fitting models first)' },
      limit: { type: 'number', description: 'Default 15' }
    } },
    run: async (a) => {
      const data = await loadLocal();
      const dev = resolveDevice(data.devices, a);
      if (!dev) return { text: `Unknown hardware "${a.hardware}". Available: ${data.devices.map((d) => `${d.name} (${d.mem} GB)`).join(', ')}. Or pass vram_gb and bandwidth_gbs for custom hardware.`, error: true };
      const ctx = Math.max(1024, Math.min(1048576, Number(a.context) || 32768));
      const kvScale = resolveKvScale(a.kv_quant);
      if (!kvScale) return { text: `Unknown kv_quant "${a.kv_quant}". Use fp16, q8, or q4.`, error: true };
      if (a.quant && !findQuant(data.quants, a.quant)) {
        return { text: `Unknown quant "${a.quant}". Available: ${data.quants.map((q) => q.id).join(', ')}.`, error: true };
      }
      let rows = data.models.map((m) => {
        const q = findQuant(data.quants, a.quant, m.defaultQuant);
        const est = localEstimate(m, q, dev, ctx, data.systemRam, kvScale);
        const apiBlend = (3 * m.hostedApi.input + m.hostedApi.output) / 4;
        return { m, q, est, apiBlend };
      });
      if (a.fit_only) rows = rows.filter((r) => r.est.fit === 'ok');
      if (a.min_capability != null) rows = rows.filter((r) => r.m.capability && r.m.capability.score >= a.min_capability);
      if (a.license) rows = rows.filter((r) => norm(r.m.license).includes(norm(a.license)));
      const sort = a.sort || 'capability';
      rows.sort((x, y) => {
        if (sort === 'speed') return y.est.tps - x.est.tps || (y.m.capability ? y.m.capability.score : 0) - (x.m.capability ? x.m.capability.score : 0);
        if (sort === 'memory') return x.est.needGB - y.est.needGB;
        if (sort === 'api_price') return x.apiBlend - y.apiBlend;
        return FIT_ORDER[x.est.fit] - FIT_ORDER[y.est.fit] || (y.m.capability ? y.m.capability.score : 0) - (x.m.capability ? x.m.capability.score : 0) || y.est.tps - x.est.tps;
      });
      rows = rows.slice(0, Math.max(1, Math.min(30, a.limit || 15)));
      if (!rows.length) return { text: `No open-weight models match those filters on ${dev.name} (${dev.mem} GB) at ${fmtCtx(ctx)} context.` };
      const head = `Open-weight models on ${dev.name} (${dev.mem} GB, ${fmtCtx(ctx)} context, ${KV_LABELS[kvScale]}${a.quant ? `, ${a.quant}` : ''}):`;
      const body = rows.map((r, i) => {
        const m = r.m, e = r.est;
        const size = m.total === m.active ? `${m.total}B` : `${m.total}B/${m.active}B active`;
        const cap = m.capability ? `ECI ${m.capability.score}` : 'ECI unscored';
        const spd = e.tps > 0 ? `~${fmtTps(e.tps)} tok/s` : 'won’t fit';
        const ctxStr = m.context ? `${fmtCtx(m.context)} ctx` : 'n/a ctx';
        return `${i + 1}. ${m.name} (${size}, ${r.q.name}, ${ctxStr}, ${m.license || 'open'}): ${cap} · ${fmtGb(e.needGB)} [${FIT_LABEL[e.fit]}] · ${spd} · API ${per1m(m.hostedApi.input)}/${per1m(m.hostedApi.output)} per 1M · ${m.url}`;
      });
      return { text: [head, ...body].join('\n') };
    }
  },
  {
    name: 'estimate_local_speed',
    description: 'Estimate VRAM needed (weights + KV cache), fit status and local decode speed (tok/s) for one open-weight model on a specific GPU/Mac, custom VRAM/bandwidth spec, or across standard hardware tiers, with licence, context window, Epoch capability score, Hugging Face link and hosted API price.',
    inputSchema: { type: 'object', properties: {
      model: { type: 'string', description: 'Open-weight model name or ID, e.g. "Qwen4 35B-A3B", "Inkling 2 Mini", "Gemma 4 31B"' },
      hardware: { type: 'string', description: 'Optional GPU or Mac name/ID; omit to compare across 16 GB, 24 GB, 32 GB, 128 GB and 512 GB devices' },
      vram_gb: { type: 'number', description: 'Optional custom VRAM / unified memory in GB' },
      bandwidth_gbs: { type: 'number', description: 'Optional custom memory bandwidth in GB/s (used with vram_gb)' },
      context: { type: 'number', description: 'Context length in tokens. Default: 32768' },
      quant: { type: 'string', description: 'Optional weight quantisation override: iq4, q4, q5, q6, q8, bf16, mxfp4' },
      kv_quant: { type: 'string', enum: ['fp16', 'q8', 'q4'], description: 'KV-cache precision: fp16 (default), q8 (half KV), or q4 (quarter KV)' }
    }, required: ['model'] },
    run: async (a) => {
      const data = await loadLocal();
      const m = findModel(data.models, a.model);
      if (!m) return { text: `No local open-weight model matching "${a.model}". Available: ${data.models.map((x) => x.name).join(', ')}.`, error: true };
      const q = findQuant(data.quants, a.quant, m.defaultQuant);
      if (!q) return { text: `Unknown quant "${a.quant}". Available: ${data.quants.map((x) => x.id).join(', ')}.`, error: true };
      const kvScale = resolveKvScale(a.kv_quant);
      if (!kvScale) return { text: `Unknown kv_quant "${a.kv_quant}". Use fp16, q8, or q4.`, error: true };
      const ctx = Math.max(1024, Math.min(1048576, Number(a.context) || 32768));
      let targets;
      if (a.hardware || a.vram_gb != null) {
        const d = resolveDevice(data.devices, a);
        if (!d) return { text: `Unknown hardware "${a.hardware}". Available: ${data.devices.map((x) => x.name).join(', ')}. Or pass vram_gb and bandwidth_gbs for custom hardware.`, error: true };
        targets = [d];
      } else {
        const pick = ['rtx-5060-ti-16', 'rtx-4090', 'rtx-5090', 'm5-max-128', 'm5-ultra-512'];
        targets = pick.map((id) => data.devices.find((d) => d.id === id)).filter(Boolean);
      }
      const size = m.total === m.active ? `${m.total}B dense` : `${m.total}B total / ${m.active}B active (${m.arch})`;
      const lines = [
        `${m.name} — ${size}, ${q.name}, context up to ${m.context ? fmtCtx(m.context) : 'n/a'}, licence: ${m.license || 'n/a'}`,
        m.capability ? `Epoch Capabilities Index: ${m.capability.score} (range ${m.capability.low}–${m.capability.high})` : 'Epoch Capabilities Index: not scored yet',
        `Hosted API price: ${per1m(m.hostedApi.input)} / ${per1m(m.hostedApi.output)} per 1M tokens${m.hostedApi.via ? ` (cheapest host via ${m.hostedApi.via})` : ''}`,
        '',
        `Estimated local decode speed at ${fmtCtx(ctx)} context (${KV_LABELS[kvScale]}):`
      ];
      for (const d of targets) {
        const e = localEstimate(m, q, d, ctx, data.systemRam, kvScale);
        lines.push(`- ${d.name} (${d.mem} GB): ${fmtGb(e.needGB)} needed (${fmtGb(e.weightsGB)} weights + ${fmtGb(e.kvGB)} KV) · ${FIT_LABEL[e.fit]} · ${e.tps > 0 ? `~${fmtTps(e.tps)} tok/s` : 'won’t fit'}`);
      }
      if (m.huggingface) lines.push('', `Weights: ${m.huggingface}`);
      lines.push(`Page: ${m.url}`);
      return { text: lines.join('\n') };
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
      instructions: 'Live AI model API prices and open-weight local hardware/speed/intelligence estimates from aitokenprice.com. Use get_model_price, list_models, cheapest_model or estimate_cost for APIs; use list_local_models or estimate_local_speed for open-weight models on local GPUs and Macs. Quote check dates, label local speeds as estimates, and credit AI Token Price.'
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
  if (id !== undefined) fail(id, -32601, `Method not found: ${method}`);
}

let buf = '';
let pending = 0;
let closed = false;
function maybeExit() { if (closed && pending === 0) process.exit(0); }
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { fail(null, -32700, 'Parse error'); continue; }
    pending++;
    Promise.resolve(handle(msg)).catch((e) => { if (msg.id !== undefined) fail(msg.id, -32603, e.message); }).finally(() => { pending--; maybeExit(); });
  }
});
process.stdin.on('end', () => { closed = true; maybeExit(); });

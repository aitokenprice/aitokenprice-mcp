# AI Token Price MCP server

[![aitokenprice/aitokenprice-mcp MCP server](https://glama.ai/mcp/servers/aitokenprice/aitokenprice-mcp/badges/score.svg)](https://glama.ai/mcp/servers/aitokenprice/aitokenprice-mcp)

Live AI model API prices **and** open-weight local hardware/speed/intelligence estimates inside your coding assistant. Ask Claude Code, Cursor or any MCP client:

- *"What does GPT-6.2 Sol cost?"*
- *"What's the cheapest API model scoring 160 or more?"*
- *"What's the smartest open-weight model that fits on an RTX 4090 at 32K context, and how fast will it run?"*
- *"How fast does Qwen4 35B-A3B or Inkling 2 Mini run on a 24 GB GPU vs a 128 GB Mac Studio?"*

Prices come from [AI Token Price](https://aitokenprice.com), checked against each provider's own pricing page or third-party host listing. The data is free under CC BY 4.0; the server's code is MIT.

## Tools

| Tool | What it does |
|---|---|
| `get_model_price` | One model's input, output and cached price per 1M tokens, batch discount, long-prompt rates, context window, check date and link |
| `list_models` | API models filtered by provider, tier (frontier, workhorse, small) and status, sorted by price |
| `estimate_cost` | What a workload costs on one or more API models, with an optional cached share of input |
| `cheapest_model` | The cheapest current first-party API models, optionally within a tier or above an Epoch AI capability score |
| `list_local_models` | Open-weight models ranked for a specific GPU, Mac, or custom `vram_gb`/`bandwidth_gbs` (`RTX 4090`, `24GB`, `RTX 5090`, `M5 Max 128`, etc.) with `kv_quant` (`fp16`/`q8`/`q4`), Epoch AI capability, VRAM + KV-cache fit, estimated decode tok/s, context window, licence and hosted API price |
| `estimate_local_speed` | VRAM breakdown, fit status and estimated decode speed (tok/s) for one open-weight model across hardware tiers or custom VRAM/bandwidth specs, with `kv_quant`, context window, licence, capability score, Hugging Face link and hosted API price |

## Install

Needs Node.js 18 or later. Zero dependencies, no API key.

**Claude Code**

```bash
claude mcp add aitokenprice -- npx -y aitokenprice-mcp
```

**Cursor** (`.cursor/mcp.json`) and other clients that take a JSON config:

```json
{
  "mcpServers": {
    "aitokenprice": { "command": "npx", "args": ["-y", "aitokenprice-mcp"] }
  }
}
```

## How it works

The server reads `https://aitokenprice.com/api/models.json` and `https://aitokenprice.com/api/local.json` and caches each for an hour. Set `AITOKENPRICE_DATA_URL` (and optionally `AITOKENPRICE_LOCAL_URL`) to point at another URL or local file path.

API prices are US dollars before tax, at standard rates; open-weight models sold by third-party hosts show the cheapest host found on OpenRouter. Local tok/s speeds are memory-bandwidth estimates calibrated against published `llama.cpp` benchmarks (typically within ~25% of real runs depending on backend and drivers).

## Credit

If you publish figures from this server, credit "AI Token Price (aitokenprice.com)" with a link. Capability scores are from Epoch AI's Capabilities Index (CC BY 4.0).

## Develop

```bash
npm test   # runs the server against ../site-v2/dist/api/models.json and local.json
```

# AI Token Price MCP server

[![aitokenprice/aitokenprice-mcp MCP server](https://glama.ai/mcp/servers/aitokenprice/aitokenprice-mcp/badges/score.svg)](https://glama.ai/mcp/servers/aitokenprice/aitokenprice-mcp)

Live AI model API prices inside your coding assistant. Ask Claude Code, Cursor or any MCP client "what does GPT-6.2 Sol cost?" or "what's the cheapest model scoring 160 or more?" and get the current price, the date it was checked and the source.

Prices come from [AI Token Price](https://aitokenprice.com), where every price is checked on the provider's own pricing page. The data is free under CC BY 4.0; the server's code is MIT.

## Tools

| Tool | What it does |
|---|---|
| `get_model_price` | One model's input, output and cached price per 1M tokens, batch discount, long-prompt rates, context window, check date and link |
| `list_models` | Models filtered by provider, tier (frontier, workhorse, small) and status, sorted by price |
| `estimate_cost` | What a workload costs on one or more models, with an optional cached share of input |
| `cheapest_model` | The cheapest current models, optionally within a tier or above an Epoch AI capability score |

Example answer from `get_model_price` for "gpt-6.2 astra":

```
GPT-6.2 Astra (OpenAI), API ID gpt-6.2-astra, status: current
Input $8 · output $40 · cached input $0.40 per 1M tokens · batch 50% off
Prompts over 272,000 tokens: input ×2, output ×1.5
Context window 1,050,000 tokens, max output 128,000
Checked 2026-11-18 · https://aitokenprice.com/pricing/gpt-6#gpt-6-2-astra
```

## Install

Needs Node.js 18 or later. No API key.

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

The server reads `https://aitokenprice.com/api/models.json` and caches it for an hour, so it makes at most one request an hour. Set `AITOKENPRICE_DATA_URL` to point it at another copy (a URL or a local file path).

Prices are US dollars before tax, at standard rates. Open-weight models sold by many hosts show the cheapest host we found. For batch, caching and long-prompt details on a specific model, follow the link in each answer.

## Credit

If you publish figures from this server, credit "AI Token Price (aitokenprice.com)" with a link. Capability scores are from Epoch AI's Capabilities Index (CC BY 4.0).

## Develop

```bash
npm test   # runs the server against ../site-v2/dist/api/models.json
```

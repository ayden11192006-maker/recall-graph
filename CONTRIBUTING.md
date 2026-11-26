# Contributing

Thanks for helping. Small focused PRs are easiest to review.

## Setup

```bash
git clone https://github.com/ayden11192006-maker/recall-graph && cd recall-graph
npm install
npm test                       # end-to-end tests, ~3 s, never touch your real data
npm run demo                   # map with sample notes at http://127.0.0.1:8790
```

Tests run everything against a throwaway folder via `RECALL_HOME` and `RECALL_CLAUDE_DIR`. Do the same when you try things by hand:

```bash
RECALL_HOME=/tmp/rg RECALL_CLAUDE_DIR=/tmp/rg-claude node bin/recall.js init --sample
```

## Layout

| Path | What |
|---|---|
| `bin/recall.js` | CLI entry (`recall`) |
| `src/core.js` | Storage (lock, atomic writes, backups), BM25F ranking, recall, inbox and digests, CLI commands |
| `src/semantic.js` | Optional Ollama embeddings, fused with keyword ranking via RRF |
| `src/hook.js` | Claude Code hooks (`SessionStart`, `UserPromptSubmit`) |
| `src/install.js` | `init` / `uninstall` / `status` |
| `src/server.js` · `src/mcp.js` · `src/ask.js` · `src/tools.js` | Local HTTP API and map, MCP server, Ollama Q&A, shared tool definitions |
| `viewer/index.html` | The map (single file, d3 inlined at build time) |
| `agents/`, `skills/`, `hooks/`, `.claude-plugin/` | Claude Code plugin packaging |

## Guidelines

- **No new runtime dependencies** unless they're unavoidable. d3 is the only one, and it's only for the map.
- **Hooks must stay fast and silent.** Keep them under ~300 ms, have them exit 0 on any error, and keep injected context small.
- **Add a test** in `test/recall.test.js` for any behaviour change.
- **Recall changes:** if you change ranking, check that chit-chat ("thanks!", "what's the capital of France") still injects nothing.
- **Plugin manifests:** run `claude plugin validate ./` if you touch `.claude-plugin/`, `hooks/`, `agents/` or `skills/`.
- **Releases:** bump `version` in both `package.json` and `.claude-plugin/plugin.json` (plugin users only get updates when it changes), and add a `CHANGELOG.md` entry.

# recall-graph

[![CI](https://github.com/ayden11192006-maker/recall-graph/actions/workflows/ci.yml/badge.svg)](https://github.com/ayden11192006-maker/recall-graph/actions/workflows/ci.yml) ![node](https://img.shields.io/badge/node-%3E%3D18-5b5bd6) ![license](https://img.shields.io/badge/license-MIT-5b5bd6)

**Persistent, searchable memory for Claude Code.** A local knowledge graph that remembers the fixes, configs, gotchas and working code from past sessions, and hands Claude the relevant notes automatically, so it stops re-solving problems you've already solved.

![Recall Graph map, dark theme](docs/note.png)

- 🧠 **Automatic recall.** On every prompt, up to 3 notes that clearly match are injected (0–170 tokens), and only when they're relevant.
- 📥 **Nothing slips through.** Finished chats are queued and filed by a small background agent, including chats that crashed or hit a usage limit.
- 💾 **Working code, not just text.** Notes can carry snapshots of real files. They refresh when the file changes on disk, and secrets are refused.
- 🗺️ **A map you'll actually open.** Clustered by category, with ⌘K search, a code viewer, light and dark themes, and offline support.
- 🔌 **Works with any AI.** Cursor, Codex CLI, Gemini CLI, Windsurf, Copilot and local models share the same notes via MCP (`recall connect` sets them up), a local JSON API, or `recall ask` for Ollama.
- 🔒 **Local-first.** Plain JSON on your disk, no accounts, no telemetry, and no cloud.

## Why

Every Claude Code tool call re-reads the whole conversation, so re-investigating a problem you already fixed is expensive. In one real history, a single tooling problem took **27 tool calls (~500k tokens)** to diagnose the first time. With the fix stored as a note, the next time it costs about **170 tokens of recall plus a few calls**.

The graph also makes it cheap to start fresh sessions often, since knowledge carries over without dragging a giant chat along.

What it costs per session:

| What | Tokens |
|---|---|
| Session-start index | ~250, cached after the first call |
| Per-prompt recall | 0 (nothing relevant) to ~170 |
| Filing a finished chat | ~1.5k digest, read by a background agent in its own small context |

## Install

Requires **Node 18+** and **Claude Code**. Pick one of two ways. Don't use both; if you do, the hooks notice and only run once.

### Option A: Claude Code plugin (recommended)

In Claude Code:

```
/plugin marketplace add ayden11192006-maker/recall-graph
/plugin install recall-graph@recall-graph
```

Or in one step on Claude Code 2.1.275 or later: `/plugin install recall-graph --marketplace ayden11192006-maker/recall-graph`.

The plugin brings the hooks, the MCP server (so Claude also gets the `kg_*` tools), the `recall-graph-filer` agent and a `recall-graph` skill, and puts `recall` on Claude's PATH. Start a new session afterwards. Notes live in `~/.claude/recall-graph/`, so they survive plugin updates and uninstalls.

### Option B: from source

```bash
git clone https://github.com/ayden11192006-maker/recall-graph
cd recall-graph
npm install
node bin/recall.js init            # add --sample to start with demo notes
```

Then **start a new Claude Code session**. Hooks only load at session start.

`init` is safe to re-run and changes nothing outside `~/.claude`:

- It merges two hooks into `~/.claude/settings.json` next to any hooks you already have, after making a backup first.
- It installs the `recall-graph-filer` agent into `~/.claude/agents/`.
- It adds a marked section to `~/.claude/CLAUDE.md`.
- It creates your data folder at `~/.claude/recall-graph/`, or wherever `RECALL_HOME` points.

By default your *existing* chats aren't bulk-filed, because that would cost tokens. Use `init --import-history` to file them gradually, a few per session. `recall status` shows what's installed. Uninstall with `node bin/recall.js uninstall`; your notes are kept unless you add `--purge`.

## How it works

```
 session start ──► hook: refresh stored code · find unfiled chats · inject a ~250-token index
 every prompt  ──► hook: BM25 search of the prompt ──► inject ≤3 notes only if they clearly match
 Claude works  ──► searches / opens notes on demand (recall search · show · code)
               ──► saves what's reusable (recall add / update / supersede)
 later         ──► "N chats unfiled" ──► recall-graph-filer agent (background, small context)
                   reads compact digests, updates existing notes instead of duplicating
```

- **Ranking.** BM25F over title, tags, category, summary, body and code, with stemming and prefix matching. It also matches adjacent words joined together ("web socket" finds "websocket"), and ignores instruction words like "answer" or "short". No embedding server is needed.
- **Outdated knowledge** is *superseded*, never deleted. It stays viewable but is hidden from search and recall.
- **Safety.** File lock plus atomic writes, so parallel sessions can't clobber each other. Seven daily backups are kept. Secret-looking strings are refused in code and redacted in digests.

## The map

```bash
node bin/recall.js serve          # → http://127.0.0.1:8765
node bin/recall.js serve --demo   # try it on sample notes without touching your data
```

- **Search:** ⌘K / Ctrl K, or `/`
- **Fit to screen:** `F`
- **Close the drawer:** `Esc`
- **Open a category:** click it in the sidebar to fly to its cluster, or click its eye icon to hide it
- **Read a note:** click a node to open its drawer, which has Overview, Code and Links tabs
- **Link to a note:** `#note-id` deep-links to it, and `?theme=light` or `?theme=dark` forces a theme

`recall viz` writes a standalone HTML file with d3 built in, so it works fully offline.

| Dark | Light |
|---|---|
| ![overview](docs/overview.png) | ![light theme](docs/light.png) |

## Use it from any AI

Every tool you connect shares the same notes as Claude Code, so what one AI learns, the others can recall.

**Claude Code, Cursor, Codex CLI, Gemini CLI, Windsurf, VS Code Copilot, Cline, Continue, LM Studio, Claude Desktop, Open WebUI:**

```bash
node bin/recall.js connect           # list supported tools
node bin/recall.js connect codex     # prints the MCP config, where it goes, and the instructions to paste
```

The instructions go in that tool's `AGENTS.md`, `GEMINI.md` or rules file, and tell it to search before re-researching and save what it learns. The full table is in **[docs/other-ai.md](docs/other-ai.md)**.

**Ollama.** This answers from your notes, and the model can call search and read tools itself:

```bash
node bin/recall.js ask "how did we fix the docker port clash?"          # default model: qwen3:8b
node bin/recall.js ask --model llama3.1 "..."
```

**Any other MCP client:**

```json
{ "mcpServers": { "recall-graph": { "command": "node", "args": ["/path/to/recall-graph/bin/recall.js", "mcp"] } } }
```

What the MCP server provides:

| | |
|---|---|
| **Read tools** (marked read-only, safe to auto-approve) | `kg_recall`, `kg_search`, `kg_get`, `kg_code`, `kg_categories` |
| **Write tools** | `kg_add`, `kg_update`, `kg_link`, `kg_supersede` (nothing is ever deleted) |
| **Resources** | `recall://note/{id}`, `recall://code/{id}/{file}`, `recall://categories`, so clients can attach a note to a chat |
| **Prompts** | `recall` (pull matching notes in before a task) and `save-learnings` (file what the chat taught). In Claude Code they show up as `/mcp__recall-graph__recall` and `/mcp__recall-graph__save-learnings` |

It has no dependencies, speaks MCP over stdio (protocol versions 2024-11-05 to 2025-11-25), and works on 127.0.0.1 only.

**HTTP API**, served by `recall serve`:

| Endpoint | Returns |
|---|---|
| `GET /api/search?q=…` | Ranked hits |
| `GET /api/recall?q=…` | What the hook would inject |
| `GET /api/node/<id>[?code=1]` | Full note |
| `GET /api/code/<id>/<file>` | Raw code |
| `GET /api/categories` · `/api/stats` · `/api/list` | Overview data |
| `POST /api/add` · `/api/update` | JSON body; requires header `X-KG: 1` |

## CLI

```
recall search <words> [-n 8] [-c category] [--all]     recall show <id> [--code]     recall code <id> [file]
recall add "<title>" -s "<summary>" -c <category> [--type T] [-t tags] [-b body] [-l ids] [--id id] [--code path]...
recall update <id> [...] [--append]    recall supersede <old> <new> "why"    recall link <a> <b> [rel]    recall rm <id>
recall list   recall categories   recall stats   recall doctor [--fix]   recall sync   recall inbox [list|claim|show|done|skip]
recall vault [link <dir>|sync|status|unlink]   recall export [file|--md dir]   recall import <file> [--dry-run]   recall restore [date --yes]   recall embed
recall serve [--port] [--demo]   recall viz   recall mcp   recall connect [tool]   recall ask "<q>"   recall init   recall uninstall   recall status
```

## Backups, export and import

- **Automatic backups:** a daily backup is kept (7 days). `recall restore` lists them, and `recall restore <date> --yes` brings one back after saving the current graph.
- **Export:** `recall export [file] [-c category] [--no-code]` writes a portable JSON file. `recall export --md <folder>` writes one Markdown note per entry with `[[wiki links]]`, so you can open the folder as an Obsidian vault.
- **Import:** `recall import <file> [--dry-run] [--on-conflict skip|overwrite|rename] [--prefix team-] [-c category]` merges an export or any `graph.json` file. Secret-looking code is dropped, and imported code never reads files from your disk.

## Obsidian (two-way sync)

Browse and edit your notes in [Obsidian](https://obsidian.md) while Claude keeps using them:

```bash
node bin/recall.js vault link ~/Documents/Recall Vault    # then in Obsidian: Open folder as vault
```

Each note becomes one Markdown file, and the sync runs at the start of every Claude Code session and after each prompt (at most every 20 s). You can also run `recall vault sync`.

| In Obsidian you can | What happens |
|---|---|
| Edit Properties (title, summary, category, type, tags) or the body | The note in the graph is updated |
| Edit the **Links** list, or type `[[another-note]]` in the body | Links are added or removed |
| Create a new note (frontmatter optional) | It becomes a graph note, in "Notes from Obsidian" unless you set a category |
| Move or rename a file | It stays linked to its note |
| Delete a file | It disappears from the vault only. Nothing is deleted from the graph (use `recall rm`) |

- **Conflicts:** if a note changed on both sides since the last sync, the graph wins, and your vault version is saved in `_conflicts/`.
- **Code:** code sections are read-only snapshots. Edit the original files instead.
- **Secrets:** a note containing a secret-looking string isn't imported.
- **Stop syncing:** `recall vault unlink` leaves the folder as it is. `recall vault status` shows the last sync.
- **One-way copy instead:** for a one-off copy without sync, use `recall export --md <folder>`.

## Meaning-based search (optional)

Keyword ranking can't tell that "cap" and "budget" are related. If you run [Ollama](https://ollama.com), you can add embedding search on top:

```bash
ollama pull nomic-embed-text
```

Then set `"semantic": { "enabled": true }` in `config.json` and run `recall embed`. Search and recall then fuse keyword and meaning results (Reciprocal Rank Fusion), and new notes are embedded in the background at session start. If Ollama isn't running, everything quietly falls back to keyword search.

## Configuration

Edit `~/.claude/recall-graph/config.json`, which `init` creates:

```json
{
  "port": 8765,
  "ollama": { "host": "http://127.0.0.1:11434", "model": "qwen3:8b" },
  "recall": { "enabled": true, "max": 3, "minScore": 2.8, "minCoverage": 0.4 },
  "inbox": { "enabled": true },
  "semantic": { "enabled": false, "model": "nomic-embed-text", "minSimilarity": 0.62 },
  "categories": ["Projects", "Code & Snippets", "Debugging & Fixes", "Tools & Setup", "Environment & OS", "AI & Agents", "Research", "Preferences"]
}
```

Set `RECALL_HOME` to keep your data somewhere else, for example a synced folder.

## Uninstall and delete your data

| Installed via | Remove the tool | Also delete all notes and backups |
|---|---|---|
| Plugin | `/plugin uninstall recall-graph` | `recall uninstall --purge`, run **before** removing the plugin, or delete `~/.claude/recall-graph/` |
| Source (`init`) | `node bin/recall.js uninstall` | `node bin/recall.js uninstall --purge` |

- **Delete one note:** `recall rm <id>`. Its older copies in `state/backups/` expire after 7 days.
- **Turn features off without uninstalling:** set `"recall": { "enabled": false }` or `"inbox": { "enabled": false }` in `config.json`.

## Privacy & security

Full details are in [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).

- **Local only.** recall-graph reads your Claude Code transcripts and prompts *on your computer* to find and recall notes. It has no servers, accounts, analytics or telemetry, and the map makes no network requests (it enforces this with a Content-Security-Policy). The only outbound connection is to your own Ollama, and only if you use `recall ask` or semantic search.
- **What Claude sees.** Notes injected into Claude Code become part of your conversation with Anthropic, like anything else you type.
- **Map and API are protected.** The server listens on `127.0.0.1` only and checks the `Host` header, which blocks DNS rebinding. It sends no CORS headers, so web pages you visit can't read your notes. Writes need a custom header that browsers can't send cross-site without permission.
- **Secrets.** Secret-looking strings (API keys, tokens, private keys) are refused when storing code and redacted from chat digests. The patterns catch common formats, so still don't paste secrets into notes.
- **The filing agent** treats old chat text as data and only runs `recall` commands. Review `agents/recall-graph-filer.md` before installing.
- **What gets injected.** See `src/hook.js` for exactly what Claude receives: about 250 tokens at session start, and up to 3 one-line notes per prompt.

## Credits

The design borrows ideas, not code, from:

- **Zep's [Graphiti](https://github.com/getzep/graphiti):** BM25 hybrid retrieval, and invalidating facts instead of deleting them.
- **[A-MEM](https://arxiv.org/abs/2502.12110):** linked, evolving notes.
- **[Mem0](https://arxiv.org/abs/2504.19413):** the cost of running an LLM on every write.
- **Anthropic's [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents).**

The map bundles [d3](https://d3js.org) (ISC license); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

MIT. See [LICENSE](LICENSE). Provided as-is, without warranty.

*recall-graph is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic, used here only to describe what this tool works with.*

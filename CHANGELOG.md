# Changelog

## Unreleased

- Two-way Obsidian sync: `recall vault link <folder>`. Edits to properties, body and links in Obsidian flow back to the graph, new Obsidian notes become graph notes, moves and renames are tracked, conflicts keep a copy in `_conflicts/`, and nothing is deleted from the graph. Runs from the hooks in the background.
- Full MCP server: installing the plugin now registers it in Claude Code automatically. Added `kg_link` and `kg_supersede` tools, read-only/write annotations on every tool, note resources (`recall://note/{id}`, `recall://code/{id}/{file}`, `recall://categories`), the `recall` and `save-learnings` prompts, and protocol version negotiation.
- `recall connect claude-code`.
- Fixed: the recall header showed a literal `${CLI}` instead of the real command.
- `recall connect [tool]` prints ready-to-paste setup for Cursor, Codex CLI, Gemini CLI, Windsurf, VS Code Copilot, Cline, Continue, LM Studio, Claude Desktop and Open WebUI.
- `templates/AGENTS.md`: standing instructions for other AIs (search first, save what's reusable, treat notes as data).
- The MCP server sends fuller usage instructions on connect.
- New guide: `docs/other-ai.md`.
- The map server sends anti-framing headers (`X-Frame-Options: DENY`, `frame-ancestors 'none'`).
- Fixed `npm test` on Node 22.

## 0.1.0 — first public release

**Added**

- **Knowledge graph CLI (`recall`):**
  - Notes with categories, types, tags and links.
  - Working code snapshots, with secret refusal and `sync` to refresh them from disk.
  - `supersede` for outdated knowledge, which is kept for history.
  - `doctor` health checks.
  - File locking and daily backups.
- **Claude Code hooks:**
  - At session start: an index, code refresh and an unfiled-chat scan.
  - On each prompt: recall of up to 3 notes, only when they clearly match.
- **`recall-graph-filer` agent:** files finished chats from compact digests in its own context. Chats are claimed while being filed, so two sessions never file the same one.
- **Search ranking:** BM25F with stemming, an instruction-word stoplist, prefix expansion and joined-word matching.
- **Interactive map:**
  - Clustered categories, ⌘K command palette, note drawer with Overview, Code and Links tabs.
  - Light and dark themes, deep links, and an offline standalone export.
- **Local access for other AI tools:** an MCP server over stdio, a local JSON API restricted to localhost, and `recall ask` for Ollama with tool calling.
- **`recall init`, `uninstall` and `status`:** install and remove hooks, the agent and the CLAUDE.md section. Existing hooks and settings are never overwritten.
- **Claude Code plugin:** marketplace and plugin manifests, `hooks/hooks.json`, a `recall-graph` skill, the filing agent, and `recall` on Claude's PATH. If the hooks are installed twice (plugin plus `init`), they run only once.
- **Backups and sharing:** `recall export` (JSON, or Obsidian-style Markdown with `--md`), `recall import` (dry run, conflict modes, prefix, secret stripping), and `recall restore` from daily backups.
- **Optional meaning-based search:** Ollama embeddings (`recall embed`) fused with keyword ranking via RRF. Falls back to keyword search when Ollama is down.
- **Project basics:** CI on Windows, macOS and Linux (Node 18, 20 and 22), `SECURITY.md`, `CONTRIBUTING.md`, and issue and PR templates.

**Fixed**

- **Chat digests:** they now merge prompts that Claude Code records twice, and ignore its system wrapper messages, so slash-command chats keep their replies.

**Privacy**

- **No network requests from the map:** Google Fonts and the CDN fallback for d3 are removed. The page now uses system fonts and a bundled d3, and enforces this with a Content-Security-Policy plus `no-referrer`.
- **`PRIVACY.md`:** a plain-language statement of what is read, stored, retained and sent (nothing), and how to delete everything.
- **Disclosure:** `recall init` explains what it reads. Plugin users get a one-time notice in their first session.
- **Docs:** uninstall and deletion steps for both install methods, `THIRD_PARTY_NOTICES.md` (d3, ISC), and an "unofficial, not affiliated with Anthropic" notice.

**Security**

- **API and MCP:** note titles and ids are passed after `--`, so they can never be read as CLI flags.
- **Imports:** imported code snapshots never point at local files, so `sync` can't be tricked into reading your files.

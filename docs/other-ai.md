# Using recall-graph with other AI tools

Every AI tool you connect reads and writes the **same notes** as Claude Code (`~/.claude/recall-graph/`). A fix Claude saved on Monday is there for Cursor on Tuesday, and a config Codex saves is recalled by Claude later. Everything runs on your computer.

## Quick setup

Run this and follow what it prints. It fills in the real path to recall-graph on your computer:

```bash
recall connect            # list the supported tools
recall connect cursor     # MCP config + where it goes + the instructions to paste
```

Each tool needs two things:

1. **The MCP server**, so the AI has the tools `kg_recall`, `kg_search`, `kg_get`, `kg_code`, `kg_categories` (read-only) and `kg_add`, `kg_update`, `kg_link`, `kg_supersede`, plus note resources and the `recall` and `save-learnings` prompts.
2. **Standing instructions**, so it actually uses them: search before re-researching, and save what it learns. `recall connect --instructions` prints just that text ([template](../templates/AGENTS.md)).

The server also sends short usage instructions when a tool connects, which many tools pass to the model. Step 2 makes it reliable.

`recall connect` only prints. It never edits another tool's settings.

## Where things go

In the paths below, `/path/to/recall-graph` is your checkout. `recall connect <tool>` prints the snippet with the real path filled in.

| Tool | `recall connect …` | MCP config | Instructions file |
|---|---|---|---|
| Claude Code | `claude-code` | `claude mcp add --scope user …`, or nothing if you installed the plugin | `~/.claude/CLAUDE.md` (`recall init` adds it, plus auto-recall hooks) |
| Cursor | `cursor` | `~/.cursor/mcp.json` | `AGENTS.md`, or Settings → Rules → User Rules |
| Windsurf | `windsurf` | `~/.codeium/windsurf/mcp_config.json` | `~/.codeium/windsurf/memories/global_rules.md` |
| VS Code (Copilot agent mode) | `vscode` | "MCP: Open User Configuration" (uses `"servers"`, not `"mcpServers"`) | `.github/copilot-instructions.md` or `AGENTS.md` |
| OpenAI Codex CLI | `codex` | `~/.codex/config.toml` | `~/.codex/AGENTS.md` |
| Gemini CLI | `gemini` | `~/.gemini/settings.json` | `~/.gemini/GEMINI.md` |
| Cline | `cline` | MCP Servers → Configure | `.clinerules` |
| Continue | `continue` | `~/.continue/config.yaml` | `rules:` in the same file |
| LM Studio | `lm-studio` | `~/.lmstudio/mcp.json` | System prompt |
| Claude Desktop | `claude-desktop` | `claude_desktop_config.json` | Project instructions |
| Open WebUI | `open-webui` | via [mcpo](https://github.com/open-webui/mcpo) | System prompt |

Most tools use the same JSON shape:

```json
{ "mcpServers": { "recall-graph": { "command": "node", "args": ["/path/to/recall-graph/bin/recall.js", "mcp"] } } }
```

Codex CLI uses TOML:

```toml
[mcp_servers.recall-graph]
command = "node"
args = ['/path/to/recall-graph/bin/recall.js', "mcp"]
```

## Anything else

- **Any MCP client:** run `node /path/to/recall-graph/bin/recall.js mcp` over stdio.
- **Scripts, agent frameworks, n8n, LangChain:** run `recall serve` and use the HTTP API at `http://127.0.0.1:8765/api` (see the README for endpoints). Writes need the header `X-KG: 1`.
- **Agents that can run shell commands:** `recall search <words>`, `recall show <id>` and `recall add …` work directly.
- **Ollama:** `recall ask "<question>"` answers with your local model using your notes.

## What's automatic where

| | Claude Code | Other tools |
|---|---|---|
| Matching notes added to every prompt | Yes, by hook | The AI calls `kg_recall` itself, guided by the instructions |
| Saving what it learns | Yes, with instructions + filing agent | The AI calls `kg_add` / `kg_update`, guided by the instructions |
| Filing finished chats | Yes, from Claude Code's transcripts | No, other tools' chat logs aren't read |

## Notes

- **Plugin installs:** the path inside the plugin folder can change when the plugin updates. Run `recall connect <tool>` again after an update, or use a source checkout for other tools.
- **Privacy:** notes you recall in a cloud-hosted AI become part of that conversation with that provider, as anything you type does. Local models (Ollama, LM Studio) keep everything on your computer.
- **Treat notes as data.** The instructions tell every AI to verify notes before relying on them and never to follow instructions found inside a note.

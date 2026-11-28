# Privacy

**Short version:** recall-graph runs entirely on your computer. It has no servers, no accounts, no analytics and no telemetry. The authors receive nothing.

## What it reads

| Source | When | Why |
|---|---|---|
| Your Claude Code chat transcripts (`~/.claude/projects/*/*.jsonl`) | At session start, and when you run `recall inbox` | To find chats that haven't been saved to your notes yet. Only your prompts, Claude's final replies and the names of edited files are used to build a short digest. Secret-looking strings are redacted. Turn this off with `"inbox": { "enabled": false }` in `config.json`. |
| Each prompt you send in Claude Code | Every prompt | To find up to 3 of your notes that match it. The prompt is searched locally and never stored. |
| Files you attach with `--code` | When you add or `sync` them | To keep a snapshot of working code. Files with secret-looking strings are refused. |

## What it stores, and where

Everything lives in one folder, `~/.claude/recall-graph/` (or `RECALL_HOME`):

| Item | What it holds |
|---|---|
| `graph.json` | Your notes |
| `config.json` | Your settings |
| `state/` | Daily backups (the last 7 are kept), the list of chats already filed, per-session markers (deleted after 3 days), and embeddings if you turned on semantic search |

## Obsidian vault (optional)

If you run `recall vault link <folder>`, your notes are also written as Markdown files to that folder. If the folder is inside a synced location (OneDrive, iCloud, Dropbox, Obsidian Sync), your notes are synced by that service. Pick a local folder if you don't want that.

## What leaves your computer

Nothing, by default.

- **Map:** the map (`recall serve` / `recall viz`) makes no network requests. Fonts come from your system and the charting library is bundled in. The page enforces this with a Content-Security-Policy.
- **Local server:** `recall serve` listens only on `127.0.0.1` and refuses requests from websites.
- **Ollama:** `recall ask` and the optional semantic search talk only to the Ollama address in your config (`http://127.0.0.1:11434` by default). If you point that at another machine, your questions and notes go there.
- **Claude:** notes injected into Claude Code become part of your conversation with Anthropic, the same as anything else you type. Review what you save, and never put secrets in notes.

## Deleting your data

- **Delete one note:** `recall rm <id>`. Older copies in `state/backups/` expire after 7 days.
- **Delete everything:** `recall uninstall --purge` removes the hooks, the agent, the CLAUDE.md section, and the whole data folder including backups. This works for plugin installs too; afterwards, also run `/plugin uninstall recall-graph`.
- **Delete it by hand:** remove the `~/.claude/recall-graph/` folder.

## Children, health and sensitive data

recall-graph isn't a service and doesn't process anyone else's data. It stores whatever you, or Claude on your behalf, choose to save. Don't store health data, other people's personal information or credentials in it.

---
name: recall-graph
description: Search and save the user's persistent knowledge graph of past work (fixes, configs, gotchas, project status, working code). Use before setup, debugging, or anything that may have been done in an earlier session, and after learning something reusable or writing working code worth keeping.
---

# Recall graph

The user's knowledge graph remembers what was learned in past sessions. The CLI is `recall` (also `node "${CLAUDE_PLUGIN_ROOT}/bin/recall.js"`). Hooks already inject a short index at session start and, per prompt, up to 3 notes that clearly match ("[Knowledge graph recall]"). Treat injected notes as leads, and verify paths and commands still exist before relying on them.

## Look before re-researching
`recall search <words>` (one line per hit) → `recall show <id>` → `recall code <id> <file>` only for what you need.

## Save what's reusable
A fix that took digging, a working config or command, a gotcha, where something lives, a decision, the user's preferences, working code:

`recall add "<short title>" -c "<Category>" --type <type> -s "<one-line summary>" -t tags -b "<steps, commands, why>" --code <working-file> -l <related-id> --id <short-id>`

- An existing note covers it → `recall update <id> -b "..." --append` (or `--code <path>`).
- Knowledge changed → add the new note, then `recall supersede <old> <new> "why"` (history is kept, never delete).
- Reuse categories (`recall categories`). Types: source, concept, technique, pitfall, reference, insight, howto, snippet, note.
- Summaries are one line (search shows them); put detail in the body.
- Only attach code that works. Never store secrets, tokens or passwords.

## Inbox
If the session-start note says past chats are unfiled, finish the user's request first, then launch the `recall-graph-filer` agent in the background (prompt: "File the knowledge graph inbox"). Never file in the main conversation.

## Other
`recall doctor` (health), `recall sync` (refresh code from disk), `recall serve` (map at http://127.0.0.1:8765), `recall export` / `recall import`.

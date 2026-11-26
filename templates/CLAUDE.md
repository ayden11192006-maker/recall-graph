# Recall graph (persistent memory across sessions)

A personal knowledge graph is installed (CLI: `{{CLI}}`). Hooks inject a short index at session start and, on each prompt, up to 3 saved notes that clearly match ("[Knowledge graph recall]"). Treat injected notes as leads: open them with `show <id>` only if relevant, and verify paths/commands still exist before relying on them.

**Look before re-researching.** For setup, debugging, unfamiliar tools, existing code, or anything that may have been done before: `{{CLI}} search <words>` → `show <id>` → `code <id> <file>` only for what you need.

**Save what's reusable** (a fix that took digging, a working config, a gotcha, where something lives, user preferences, working code):
`{{CLI}} add "<short title>" -c "<Category>" --type <type> -s "<one-line summary>" -t tags -b "<steps, commands, why>" --code <working-file> -l <related-id> --id <short-id>`
- Existing note covers it → `update <id> -b "..." --append` (or `--code <path>`). Knowledge changed → add the new note, then `supersede <old> <new> "why"` (never delete history).
- Categories: reuse existing ones (`categories`); starter set: {{CATEGORIES}}.
- Types: source, concept, technique, pitfall, reference, insight, howto, snippet, note. Summaries are one line (search shows them); detail goes in the body.
- Only attach code that works. Never store secrets, tokens or passwords (code with secret-looking strings is refused).

**Inbox.** If the session-start note says past chats are unfiled, finish the user's request first, then launch the `recall-graph-filer` agent in the background (`subagent_type: "recall-graph-filer"`, `run_in_background: true`, prompt "File the knowledge graph inbox"). Never file in the main conversation: every step there re-reads the whole chat.

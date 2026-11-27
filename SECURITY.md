# Security policy

recall-graph runs on your machine, reads your Claude Code chat transcripts and injects text into Claude's context, so security reports are taken seriously.

## Reporting a vulnerability

Please **don't open a public issue**. Use GitHub's private advisory instead: open the repository's **Security** tab, then **Report a vulnerability**.

Include what you found, how to reproduce it, and the version (`recall --version`). You'll get a reply within a week.

## What the tool does, so you can judge the risk

| Area | Behaviour |
|---|---|
| Data | Stored as plain JSON in `~/.claude/recall-graph/` (or `RECALL_HOME`). Nothing is sent over the network, except to your own Ollama (`127.0.0.1`) when you use `recall ask` or turn on semantic search. |
| Hooks | `SessionStart` injects about 250 tokens: an index of categories plus usage hints. `UserPromptSubmit` injects up to 3 one-line notes. Both exit 0 on any error and never block a prompt. |
| Transcripts | The inbox reads `~/.claude/projects/*/*.jsonl` and builds digests from your prompts and Claude's final replies. Secret-looking strings are redacted. |
| Filing agent | Treats digests as untrusted data. It is instructed to run only `recall …` commands and read-only checks. Review `agents/recall-graph-filer.md`. |
| Local server (`recall serve`) | Binds to `127.0.0.1` only. Rejects requests whose `Host` isn't localhost, which blocks DNS rebinding. Sends no CORS headers, so other websites can't read responses. Writes require an `X-KG: 1` header, which a cross-site page can't send without a CORS preflight. Sends `X-Frame-Options: DENY` and `frame-ancestors 'none'`, so other sites can't embed the map (clickjacking). |
| Code snapshots | Files over 200 KB, or containing secret-looking strings (common API-key and private-key formats), are refused. The patterns aren't exhaustive, so don't store secrets in notes. |

## Prompt injection

Notes and digests are text that ends up in an AI's context. A malicious note, for example one imported from someone else's export, could try to steer Claude. Mitigations:

- Recalled notes are framed as "leads", and Claude is told to verify them.
- Imports go through the same secret checks.
- The filing agent is limited to `recall` commands.

Only import exports from people you trust.

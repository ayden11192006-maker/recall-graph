#!/usr/bin/env node
// recall — recall-graph command line. Run `recall help` for the full list.
const pkg = require('../package.json');
// --demo: run against a throwaway copy of the sample notes (never touches real data)
if (process.argv.includes('--demo')) {
  const fs = require('fs'), os = require('os'), path = require('path');
  const home = path.join(os.tmpdir(), 'recall-graph-demo');
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'examples', 'sample-graph.json'), path.join(home, 'graph.json'));
  process.env.RECALL_HOME = home;
  process.argv.splice(process.argv.indexOf('--demo'), 1);
}
const [cmd, ...rest] = process.argv.slice(2);

const HELP = `recall-graph ${pkg.version} — persistent, searchable memory for Claude Code

Setup
  recall init [--sample] [--import-history]   install hooks, filing agent and CLAUDE.md section (safe to re-run)
  recall uninstall [--purge]                 remove hooks/agent/CLAUDE.md section (--purge also deletes your notes)
  recall status                              what's installed and where your data lives

Notes
  recall search <words> [-n 8] [-c category] [--all]
  recall show <id> [--brief] [--code]        recall code <id> [file]
  recall add "<title>" -s "<summary>" -c <category> [--type T] [-t tags] [-b body|-f file|-] [-l ids] [--id id] [--code path]...
  recall update <id> [-s] [-c] [-t] [-b|-f|-] [--append] [--type] [--title] [--code path]... [-l ids]
  recall supersede <old> <new> ["why"]       recall link <a> <b> [relation]   recall unlink <a> <b>   recall rm <id>
  recall list [-c category]   recall categories   recall stats   recall doctor [--fix]   recall sync [id]
  recall inbox [list|claim [n]|show <n|id>|done <id|all>|skip <id>]   past chats waiting to be filed

View & share with other tools (everything stays on this computer)
  recall serve [--port 8765]                 interactive map at http://127.0.0.1:8765 + JSON API at /api
  recall viz [--no-open]                     write a standalone map file (works offline)
  recall vault link <folder>                 two-way sync with an Obsidian vault (also: vault sync | status | unlink)
  recall mcp                                 MCP server over stdio (any MCP client)
  recall connect [tool] [--instructions]     setup for Cursor, Codex CLI, Gemini CLI, Windsurf, VS Code, Cline, LM Studio…
  recall ask "<question>" [--model qwen3:8b] answer with your local Ollama model using your notes

Data: ${require('../src/config.js').HOME}  (override with RECALL_HOME)`;

switch (cmd) {
  case undefined: case 'help': case '-h': case '--help': console.log(HELP); break;
  case '-v': case '--version': case 'version': console.log(pkg.version); break;
  case 'init': case 'uninstall': case 'status': require('../src/install.js')[cmd](rest); break;
  case 'hook': require('../src/hook.js'); break;
  case 'serve': require('../src/server.js'); break;
  case 'mcp': require('../src/mcp.js'); break;
  case 'vault': require('../src/vault.js')(rest); break;
  case 'connect': require('../src/connect.js')(rest); break;
  case 'ask': require('../src/ask.js'); break;
  default: {
    const core = require('../src/core.js');
    if (!core.cmds[cmd]) { console.error(`unknown command "${cmd}"\n\n${HELP}`); process.exit(1); }
    const fail = e => { if (e && e.kgDie) { console.error(e.message); process.exit(1); } console.error(e); process.exit(1); };
    try { Promise.resolve(core.cmds[cmd](core.parse(rest))).catch(fail); } catch (e) { fail(e); }
  }
}

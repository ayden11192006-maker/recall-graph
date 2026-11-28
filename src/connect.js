// recall connect [tool] — print copy-paste setup for other AI tools (MCP config + instructions file).
// It only prints. It never edits another tool's settings, so nothing changes until you paste it yourself.
const fs = require('fs'), os = require('os'), path = require('path');
const { BIN, CLI_HINT, HOME, fwd } = require('./config.js');

const bin = fwd(BIN);
const isWin = process.platform === 'win32', isMac = process.platform === 'darwin';
const appData = isWin ? (process.env.APPDATA || '%APPDATA%') : isMac ? '~/Library/Application Support' : '~/.config';

const servers = (key = 'mcpServers', extra = {}) =>
  JSON.stringify({ [key]: { 'recall-graph': { ...extra, command: 'node', args: [bin, 'mcp'] } } }, null, 2);

// Each entry: where the MCP config goes, the snippet, and where standing instructions go.
const TOOLS = {
  'claude-code': {
    name: 'Claude Code',
    config: 'run this once in a terminal (skip it if you installed the plugin: the plugin registers the server itself)',
    snippet: `claude mcp add --scope user recall-graph -- node "${bin}" mcp`, lang: 'sh',
    rules: '~/.claude/CLAUDE.md. "recall init" adds a fuller section there, plus hooks that recall automatically.',
  },
  'claude-desktop': {
    name: 'Claude Desktop',
    config: path.join(appData, 'Claude', 'claude_desktop_config.json'),
    snippet: servers(), lang: 'json',
    rules: 'Claude Desktop has no instructions file: paste the instructions into a Project\'s custom instructions.',
  },
  cursor: {
    name: 'Cursor',
    config: '~/.cursor/mcp.json (all projects) or .cursor/mcp.json (one project)',
    snippet: servers(), lang: 'json',
    rules: 'AGENTS.md in the project root, or Cursor Settings → Rules → User Rules for every project.',
  },
  windsurf: {
    name: 'Windsurf',
    config: '~/.codeium/windsurf/mcp_config.json',
    snippet: servers(), lang: 'json',
    rules: '~/.codeium/windsurf/memories/global_rules.md (every project) or AGENTS.md in the project root.',
  },
  vscode: {
    name: 'VS Code (GitHub Copilot agent mode)',
    config: 'run "MCP: Open User Configuration" from the Command Palette, or .vscode/mcp.json for one project',
    snippet: servers('servers', { type: 'stdio' }), lang: 'json',
    rules: '.github/copilot-instructions.md or AGENTS.md in the project root.',
  },
  codex: {
    name: 'OpenAI Codex CLI',
    config: '~/.codex/config.toml',
    snippet: `[mcp_servers.recall-graph]\ncommand = "node"\nargs = ['${bin}', "mcp"]`, lang: 'toml',
    rules: '~/.codex/AGENTS.md (every project) or AGENTS.md in the project root.',
  },
  gemini: {
    name: 'Gemini CLI',
    config: '~/.gemini/settings.json (merge into the existing object)',
    snippet: servers(), lang: 'json',
    rules: '~/.gemini/GEMINI.md (every project) or GEMINI.md in the project root.',
  },
  cline: {
    name: 'Cline',
    config: 'Cline panel → MCP Servers → Configure MCP Servers (cline_mcp_settings.json)',
    snippet: servers(), lang: 'json',
    rules: '.clinerules in the project root, or Cline → Rules for global rules.',
  },
  continue: {
    name: 'Continue',
    config: '~/.continue/config.yaml',
    snippet: `mcpServers:\n  - name: recall-graph\n    command: node\n    args:\n      - "${bin}"\n      - mcp`, lang: 'yaml',
    rules: 'Add the instructions under "rules:" in ~/.continue/config.yaml.',
  },
  'lm-studio': {
    name: 'LM Studio',
    config: 'Program tab → Install → Edit mcp.json (~/.lmstudio/mcp.json)',
    snippet: servers(), lang: 'json',
    rules: 'Paste the instructions into the chat\'s System Prompt.',
  },
  'open-webui': {
    name: 'Open WebUI (through mcpo)',
    config: 'run mcpo, then Settings → Tools → add http://127.0.0.1:8000 as a tool server',
    snippet: `uvx mcpo --host 127.0.0.1 --port 8000 -- node "${bin}" mcp`, lang: 'sh',
    rules: 'Paste the instructions into the model\'s System Prompt.',
  },
};

function instructions() {
  const t = fs.readFileSync(path.join(__dirname, '..', 'templates', 'AGENTS.md'), 'utf8');
  return t.split('{{CLI}}').join(CLI_HINT);
}

function list() {
  const w = Math.max(...Object.keys(TOOLS).map(k => k.length));
  return Object.entries(TOOLS).map(([k, t]) => `  recall connect ${k.padEnd(w)}  ${t.name}`).join('\n');
}

module.exports = function connect(args = []) {
  const id = (args.find(a => !a.startsWith('-')) || '').toLowerCase();
  if (args.includes('--instructions')) { process.stdout.write(instructions()); return; }
  if (!id) {
    console.log(`Connect another AI tool to the same notes (${fwd(HOME)}).\n\n${list()}\n\n` +
      `  recall connect --instructions   just the instructions text (for AGENTS.md, GEMINI.md, rules…)\n\n` +
      `Anything else that speaks MCP: run "node ${bin} mcp" over stdio.\n` +
      `Anything that speaks HTTP: run "recall serve" and use http://127.0.0.1:8765/api.`);
    return;
  }
  const t = TOOLS[id];
  if (!t) { console.error(`unknown tool "${id}". Pick one of:\n${list()}`); process.exit(1); }
  console.log(`# ${t.name}\n\n1. Add the MCP server.\n   Where: ${t.config}\n\n${t.snippet}\n\n` +
    `2. Tell the AI to use it, so it searches before re-researching and saves what it learns.\n   Where: ${t.rules}\n\n${instructions()}\n` +
    `3. Restart ${t.name}. It gets these tools: kg_recall, kg_search, kg_get, kg_code, kg_categories, kg_add, kg_update.\n` +
    `   All of them read and write the same notes as Claude Code (${fwd(HOME)}). Nothing leaves this computer.`);
};
module.exports.TOOLS = TOOLS;
module.exports.instructions = instructions;

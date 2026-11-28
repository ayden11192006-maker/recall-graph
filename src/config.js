// Where data lives and user-tunable settings. Override the data folder with the RECALL_HOME environment variable.
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = process.env.RECALL_HOME || path.join(os.homedir(), '.claude', 'recall-graph');
const CLAUDE_DIR = process.env.RECALL_CLAUDE_DIR || path.join(os.homedir(), '.claude');
const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'recall.js');
const fwd = p => p.replace(/\\/g, '/');
// how Claude (and humans) should invoke the CLI; absolute so it works without a global install
const CLI_HINT = `node "${fwd(BIN)}"`;

const DEFAULTS = {
  port: 8765,
  projectsDir: path.join(CLAUDE_DIR, 'projects'),
  ollama: { host: 'http://127.0.0.1:11434', model: 'qwen3:8b' },
  recall: { enabled: true, max: 3, minScore: 2.8, minCoverage: 0.4 },
  inbox: { enabled: true },
  vault: { path: null, syncOnPrompt: true },
  semantic: { enabled: false, model: 'nomic-embed-text', minSimilarity: 0.62, timeoutMs: 1500 },
  categories: ['Projects', 'Code & Snippets', 'Debugging & Fixes', 'Tools & Setup', 'Environment & OS', 'AI & Agents', 'Research', 'Preferences'],
};

function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) out[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' ? merge(a[k], v) : v;
  return out;
}
let cached = null;
function config() {
  if (cached) return cached;
  let user = {};
  try { user = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')); } catch {}
  return (cached = merge(DEFAULTS, user));
}

module.exports = { HOME, CLAUDE_DIR, ROOT, BIN, CLI_HINT, DEFAULTS, config, fwd };

// recall init / uninstall / status: wire recall-graph into Claude Code without disturbing anything else.
const fs = require('fs');
const path = require('path');
const CFG = require('./config.js');

const SETTINGS = path.join(CFG.CLAUDE_DIR, 'settings.json');
const AGENT_DEST = path.join(CFG.CLAUDE_DIR, 'agents', 'recall-graph-filer.md');
const CLAUDE_MD = path.join(CFG.CLAUDE_DIR, 'CLAUDE.md');
const HOOK = CFG.fwd(path.join(CFG.ROOT, 'src', 'hook.js'));
const START = '<!-- recall-graph:start -->', END = '<!-- recall-graph:end -->';
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
// a hook is ours if it runs this install's hook.js, or a recall-graph hook.js from an older/moved install
const same = a => CFG.fwd(String(a)).toLowerCase() === HOOK.toLowerCase();
const legacy = s => /recall-graph[^\\/"]*[\\/]+src[\\/]+hook\.js/i.test(String(s));
const ours = h => (h.args || []).some(a => same(a) || legacy(a)) || legacy(h.command || '');

function readJson(f, fallback) {
  if (!fs.existsSync(f)) return fallback;
  const raw = fs.readFileSync(f, 'utf8');
  try { return JSON.parse(raw); } catch { throw new Error(`${f} is not valid JSON — fix it first (Claude Code ignores a broken settings file entirely)`); }
}
function writeJsonSafely(f, obj) {
  const text = JSON.stringify(obj, null, 2) + '\n';
  JSON.parse(text);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', text); fs.renameSync(f + '.tmp', f);
}
function backup(f) {
  if (!fs.existsSync(f)) return null;
  const dir = path.join(CFG.HOME, 'state', 'install-backups'); fs.mkdirSync(dir, { recursive: true });
  const to = path.join(dir, `${path.basename(f)}.${stamp()}.bak`); fs.copyFileSync(f, to); return to;
}
function stripHooks(settings) {
  let removed = 0;
  for (const ev of Object.keys(settings.hooks || {})) {
    settings.hooks[ev] = settings.hooks[ev].map(g => ({ ...g, hooks: (g.hooks || []).filter(h => { const o = ours(h); if (o) removed++; return !o; }) })).filter(g => g.hooks.length);
    if (!settings.hooks[ev].length) delete settings.hooks[ev];
  }
  if (settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
  return removed;
}
const fill = s => s.split('node "${CLAUDE_PLUGIN_ROOT}/bin/recall.js"').join(CFG.CLI_HINT).split('{{CLI}}').join(CFG.CLI_HINT).split('{{CATEGORIES}}').join(CFG.config().categories.join(', '));

function init(args) {
  const sample = args.includes('--sample'), history = args.includes('--import-history');
  const log = [];
  // 1. data folder + config
  fs.mkdirSync(path.join(CFG.HOME, 'state'), { recursive: true });
  const graph = path.join(CFG.HOME, 'graph.json');
  if (!fs.existsSync(graph)) {
    fs.copyFileSync(sample ? path.join(CFG.ROOT, 'examples', 'sample-graph.json') : path.join(CFG.ROOT, 'examples', 'empty-graph.json'), graph);
    log.push(`created ${graph}${sample ? ' (with sample notes)' : ''}`);
  } else log.push(`kept existing notes in ${graph}`);
  const cfgFile = path.join(CFG.HOME, 'config.json');
  if (!fs.existsSync(cfgFile)) { writeJsonSafely(cfgFile, CFG.DEFAULTS); log.push(`created ${cfgFile} (edit to change port, Ollama model, recall thresholds, categories)`); }

  // 2. hooks (merged next to any hooks you already have)
  const settings = readJson(SETTINGS, {});
  const b = backup(SETTINGS); if (b) log.push(`backed up settings.json → ${b}`);
  stripHooks(settings);
  settings.hooks = settings.hooks || {};
  const hook = (mode, timeout, extra = {}) => ({ type: 'command', command: 'node', args: [HOOK, mode], timeout, ...extra });
  (settings.hooks.SessionStart = settings.hooks.SessionStart || []).push({ hooks: [hook('start', 15, { statusMessage: 'Loading memory graph' })] });
  (settings.hooks.UserPromptSubmit = settings.hooks.UserPromptSubmit || []).push({ hooks: [hook('prompt', 10)] });
  writeJsonSafely(SETTINGS, settings);
  log.push(`added SessionStart + UserPromptSubmit hooks to ${SETTINGS}`);

  // 3. filing agent
  fs.mkdirSync(path.dirname(AGENT_DEST), { recursive: true });
  fs.writeFileSync(AGENT_DEST, fill(fs.readFileSync(path.join(CFG.ROOT, 'agents', 'recall-graph-filer.md'), 'utf8')));
  log.push(`installed agent ${AGENT_DEST}`);

  // 4. CLAUDE.md section (replaced in place on re-run)
  const block = `${START}\n${fill(fs.readFileSync(path.join(CFG.ROOT, 'templates', 'CLAUDE.md'), 'utf8')).trim()}\n${END}`;
  let md = fs.existsSync(CLAUDE_MD) ? fs.readFileSync(CLAUDE_MD, 'utf8') : '';
  if (md) backup(CLAUDE_MD);
  md = md.includes(START) ? md.replace(new RegExp(`${START}[\\s\\S]*?${END}`), () => block) : (md.trim() ? md.trimEnd() + '\n\n' : '') + block + '\n';
  fs.writeFileSync(CLAUDE_MD, md);
  log.push(`updated the recall-graph section of ${CLAUDE_MD}`);

  // 5. existing chats: by default don't make the filer chew through months of history
  const core = require('./core.js');
  const ib = core.scanInbox();
  if (!history) {
    let n = 0; for (const id of Object.keys(ib.pending)) { ib.filed[id] = 'pre-install'; delete ib.pending[id]; n++; }
    core.saveInbox(ib); if (n) log.push(`marked ${n} existing chat(s) as already seen (use --import-history to file them gradually instead)`);
  } else log.push(`${Object.keys(ib.pending).length} existing chat(s) queued for filing (a few per session)`);
  try { core.writeViz(core.load()); } catch {}

  console.log(log.map(l => '✓ ' + l).join('\n'));
  try { fs.writeFileSync(path.join(CFG.HOME, 'state', 'privacy-notice-shown'), new Date().toISOString()); } catch {}
  console.log(`\nPrivacy: recall-graph reads your Claude Code chat transcripts (${CFG.config().projectsDir}) on this computer\nto find chats worth remembering, and searches each prompt locally to recall notes. Nothing is sent anywhere.\nTurn chat filing off with "inbox": { "enabled": false } in ${path.join(CFG.HOME, 'config.json')}.\nDelete everything with: recall uninstall --purge   (details: PRIVACY.md)`);
  console.log(`\nDone. Start a NEW Claude Code session to load the hooks and agent.\nTry: ${CFG.CLI_HINT} serve   → open http://127.0.0.1:${CFG.config().port}`);
}

function uninstall(args) {
  const log = [];
  if (fs.existsSync(SETTINGS)) {
    const s = readJson(SETTINGS, {}); backup(SETTINGS);
    const n = stripHooks(s); writeJsonSafely(SETTINGS, s); log.push(`removed ${n} hook(s) from ${SETTINGS}`);
  }
  if (fs.existsSync(AGENT_DEST)) { fs.unlinkSync(AGENT_DEST); log.push(`removed ${AGENT_DEST}`); }
  if (fs.existsSync(CLAUDE_MD)) {
    const md = fs.readFileSync(CLAUDE_MD, 'utf8');
    if (md.includes(START)) { backup(CLAUDE_MD); fs.writeFileSync(CLAUDE_MD, md.replace(new RegExp(`\\n*${START}[\\s\\S]*?${END}\\n?`), '\n').replace(/^\n+/, '')); log.push(`removed the recall-graph section from ${CLAUDE_MD}`); }
  }
  if (args.includes('--purge')) { fs.rmSync(CFG.HOME, { recursive: true, force: true }); log.push(`deleted all notes in ${CFG.HOME}`); }
  else log.push(`your notes are still in ${CFG.HOME} (run with --purge to delete them)`);
  console.log(log.map(l => '✓ ' + l).join('\n'));
}

function status() {
  const s = fs.existsSync(SETTINGS) ? readJson(SETTINGS, {}) : {};
  const hooks = Object.entries(s.hooks || {}).flatMap(([ev, gs]) => gs.flatMap(g => (g.hooks || []).filter(ours).map(() => ev)));
  const md = fs.existsSync(CLAUDE_MD) && fs.readFileSync(CLAUDE_MD, 'utf8').includes(START);
  const graph = path.join(CFG.HOME, 'graph.json');
  let notes = 0; try { notes = Object.keys(JSON.parse(fs.readFileSync(graph, 'utf8')).nodes).length; } catch {}
  const row = (ok, t) => console.log(`${ok ? '✓' : '✗'} ${t}`);
  row(hooks.includes('SessionStart'), 'SessionStart hook');
  row(hooks.includes('UserPromptSubmit'), 'UserPromptSubmit hook');
  row(fs.existsSync(AGENT_DEST), `filing agent (${AGENT_DEST})`);
  row(md, `CLAUDE.md section (${CLAUDE_MD})`);
  row(fs.existsSync(graph), `notes: ${notes} in ${graph}`);
  if (!hooks.length) console.log(`\nNot installed. Run: ${CFG.CLI_HINT} init`);
}

module.exports = { init, uninstall, status, stripHooks, ours };

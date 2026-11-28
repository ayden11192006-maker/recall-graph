#!/usr/bin/env node
// Claude Code hooks for the knowledge graph. Registered in ~/.claude/settings.json.
//   recall hook start   (SessionStart)     refresh stored code, queue unfiled past chats, inject a short index (~150 tokens)
//   recall hook prompt  (UserPromptSubmit) inject up to 3 relevant saved notes, only when they clearly match (~0-120 tokens)
// Never blocks or fails a session: any error is logged to state/hook-errors.log and the hook exits 0 silently.
const fs = require('fs');
const path = require('path');
const kg = require('./core.js');
const { config } = require('./config.js');

const mode = process.argv[2] === 'hook' ? process.argv[3] : process.argv[2];
const SESS_DIR = path.join(kg.STATE, 'sessions');

function readInput() {
  try { const raw = fs.readFileSync(0, 'utf8'); return raw.trim() ? JSON.parse(raw) : {}; } catch { return {}; }
}
function emit(event, text, userNotice) {
  if (!text && !userNotice) return;
  const out = {};
  if (text) out.hookSpecificOutput = { hookEventName: event, additionalContext: text.slice(0, 9000) };
  if (userNotice) out.systemMessage = userNotice; // shown to the user, not to Claude
  process.stdout.write(JSON.stringify(out));
}
// one-time notice so plugin users (who never run `recall init`) learn what the tool reads
function firstRunNotice() {
  const marker = path.join(kg.STATE, 'privacy-notice-shown');
  if (fs.existsSync(marker)) return null;
  try { fs.mkdirSync(kg.STATE, { recursive: true }); fs.writeFileSync(marker, new Date().toISOString()); } catch { return null; }
  return 'recall-graph is on. It reads your Claude Code chats on this computer to remember fixes and code, and nothing leaves this PC. Turn off chat filing with "inbox": {"enabled": false} in ~/.claude/recall-graph/config.json. Details: PRIVACY.md · delete everything: recall uninstall --purge';
}
function sessionState(id) {
  const f = path.join(SESS_DIR, (id || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
  let s = { injected: [] }; try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
  return { s, save: () => { fs.mkdirSync(SESS_DIR, { recursive: true }); fs.writeFileSync(f, JSON.stringify(s)); } };
}
function cleanupSessions() {
  try { for (const f of fs.readdirSync(SESS_DIR)) { const p = path.join(SESS_DIR, f); if (Date.now() - fs.statSync(p).mtimeMs > 3 * 864e5) fs.rmSync(p, { recursive: true, force: true }); } } catch {}
}
// If the hooks are registered twice (plugin + `recall init`), both copies fire in parallel for the same event.
// The first one to create this marker wins; the other exits silently.
function firstRun(input) {
  const key = mode === 'prompt' ? String(input.prompt || '') : String(input.source || 'startup') + ':' + Math.floor(Date.now() / 30000);
  const h = require('crypto').createHash('sha1').update(`${input.session_id}|${mode}|${key}`).digest('hex').slice(0, 16);
  try { fs.mkdirSync(SESS_DIR, { recursive: true }); fs.mkdirSync(path.join(SESS_DIR, `run-${h}`)); return true; }
  catch (e) { return e.code !== 'EEXIST'; }
}

// keep a linked Obsidian vault in sync, in the background so the session never waits for it
function syncVault(throttleMs) {
  const v = config().vault; if (!v || !v.path) return;
  try { const last = JSON.parse(fs.readFileSync(path.join(kg.STATE, 'vault.json'), 'utf8')).lastSync; if (throttleMs && Date.now() - Date.parse(last) < throttleMs) return; } catch {}
  try { require('child_process').spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'recall.js'), 'vault', 'sync', '--quiet'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch {}
}

(async () => {
try {
  const input = readInput();
  if (input.session_id && !firstRun(input)) process.exit(0);
  if (mode === 'start') {
    try { kg.mutate(g => { const r = kg.syncCode(g, null, true); return r.changed ? undefined : false; }); } catch {}
    let pending = 0;
    if (config().inbox.enabled) try { pending = kg.unclaimedCount(kg.scanInbox(input.session_id)); } catch {}
    cleanupSessions();
    if (input.source === 'clear' || input.source === 'compact') { const { s, save } = sessionState(input.session_id); s.injected = []; save(); }
    syncVault(0);
    emit('SessionStart', kg.contextText(kg.load(), pending), firstRunNotice());
    if (require('./semantic.js').conf().enabled) try { // refresh embeddings in the background, never blocking the session
      require('child_process').spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'recall.js'), 'embed', '--quiet'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch {}
  } else if (mode === 'prompt' && config().vault && config().vault.syncOnPrompt) syncVault(20000);
  if (mode === 'prompt' && config().recall.enabled) {
    const prompt = input.prompt || '';
    const g = kg.load();
    const { s, save } = sessionState(input.session_id);
    const picked = await require('./semantic.js').hybridRecall(kg, g, prompt, { exclude: new Set(s.injected) });
    if (picked.length) {
      emit('UserPromptSubmit', kg.recallText(picked));
      s.injected.push(...picked.map(h => h.id)); save();
      try { kg.mutate(g2 => { for (const h of picked) if (g2.nodes[h.id]) g2.nodes[h.id].recalled = (g2.nodes[h.id].recalled || 0) + 1; }, { viz: false }); } catch {}
    }
  }
} catch (e) {
  try { fs.mkdirSync(kg.STATE, { recursive: true }); fs.appendFileSync(path.join(kg.STATE, 'hook-errors.log'), `${new Date().toISOString()} ${mode}: ${e && e.stack || e}\n`); } catch {}
}
process.exit(0);
})();

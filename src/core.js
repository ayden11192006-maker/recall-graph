// recall-graph core: storage, ranking, recall, inbox, digest and the CLI commands.
// Nodes hold what was learned (with a category and optional working code); edges link them. No runtime dependencies.
const fs = require('fs');
const path = require('path');

const CFG = require('./config.js');
const DIR = CFG.ROOT;
const FILE = path.join(CFG.HOME, 'graph.json');
const STATE = path.join(CFG.HOME, 'state');
const PROJECTS = () => CFG.config().projectsDir;
const CLI = CFG.CLI_HINT;
const today = () => new Date().toISOString().slice(0, 10);
const MAX_CODE = 200 * 1024;
const SECRET = /(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|xox[bap]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
const SECRET_G = new RegExp(SECRET.source, 'g');
const LANG = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', py: 'python', ps1: 'powershell', psm1: 'powershell',
  luau: 'luau', lua: 'lua', json: 'json', md: 'markdown', html: 'html', css: 'css', vbs: 'vbscript', sh: 'bash', bat: 'batch', cmd: 'batch',
  toml: 'toml', yml: 'yaml', yaml: 'yaml', sql: 'sql', cs: 'csharp', go: 'go', rs: 'rust', java: 'java', cpp: 'cpp', c: 'c' };

// ---------------------------------------------------------------- storage (lock + atomic write + daily backups)
function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return { nodes: {}, edges: [] }; throw e; }
}
function sleepMs(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function withLock(fn) {
  const lock = FILE + '.lock';
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.rmdirSync(lock); continue; } } catch {}
      if (i > 100) throw new Error('graph is locked by another process (' + lock + ')');
      sleepMs(30);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(lock); } catch {} }
}
function backupOnce() {
  if (!fs.existsSync(FILE)) return;
  const dir = path.join(STATE, 'backups'); fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `graph-${today()}.json`);
  if (!fs.existsSync(target)) fs.copyFileSync(FILE, target);
  const all = fs.readdirSync(dir).filter(f => /^graph-\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
  for (const f of all.slice(0, Math.max(0, all.length - 7))) fs.unlinkSync(path.join(dir, f));
}
function save(g, { viz = true } = {}) {
  backupOnce();
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(g, null, 1));
  fs.renameSync(tmp, FILE);
  if (viz) try { writeViz(g); } catch {}
}
// read-modify-write under the lock so two sessions can't overwrite each other
function mutate(fn, opts) { return withLock(() => { const g = load(); const r = fn(g); if (r !== false) save(g, opts); return r === undefined ? g : r; }); }

// ---------------------------------------------------------------- text helpers
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'node';
const STOP = new Set(('a an and are as at be by for from how i in is it of on or that the this to with what when why do does can ' +
  'you your me my we our us he she they them its so if then than but not no yes ok okay please pls thanks thank want wanted need ' +
  'make made makes get got give let lets also just really very much more most some any all every each about into over under up down out ' +
  'now new still again thing things stuff something anything everything way ways like would could should will shall may might must ' +
  'have has had was were been being am there here which who whom whose where use using used help work works working try tried able ' +
  'know think see look tell say said go going done doing one two three ill im ive dont cant wont didnt doesnt isnt whats hows thats ' +
  'gonna wanna kinda lot lots bit good great nice best better well sure right left too only even back first last next same other ' +
  // words that describe how to answer, not what the task is about
  'answer answers reply respond explain describe sentence sentences word words short shorter briefly quick quickly simple simply ' +
  'detail details step steps example examples tool tools pc computer without anything ever ask asked question questions mean means').split(/\s+/));
function stem(w) {
  if (w.length <= 3 || /\d/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  if (/(ches|shes|xes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}
function tokens(s, keepStop) {
  const out = [];
  for (const raw of (s || '').toLowerCase().replace(/(\w)['’](\w)/g, '$1$2').match(/[a-z0-9][a-z0-9._+#-]*/g) || []) {
    const t = raw.replace(/[._-]+$/, '');
    if (!t || (!keepStop && STOP.has(t))) continue;
    out.push(stem(t));
    if (/[._-]/.test(t)) for (const p of t.split(/[._-]+/)) if (p.length > 1 && (keepStop || !STOP.has(p))) out.push(stem(p));
  }
  return out;
}
const catOf = n => n.category || 'Uncategorized';
const isLive = n => !n.supersededBy;

// ---------------------------------------------------------------- ranking: BM25F over weighted fields
const FIELDS = [['title', 6], ['id', 4], ['tags', 4], ['category', 2], ['summary', 3], ['files', 2], ['body', 1], ['code', 0.25]];
function fieldText(id, n) {
  const code = n.code || [];
  return { title: n.title, id: id.replace(/-/g, ' '), tags: (n.tags || []).join(' '), category: catOf(n), summary: n.summary,
    files: code.map(c => c.file + ' ' + c.lang).join(' '), body: n.body, code: code.map(c => c.text).join('\n') };
}
let INDEX_CACHE = null;
function buildIndex(g) {
  const docs = [], df = new Map(), sumLen = {};
  for (const [id, n] of Object.entries(g.nodes)) {
    const ft = fieldText(id, n), tf = {}, len = {}, seen = new Set();
    for (const [f] of FIELDS) {
      const toks = tokens(ft[f]); len[f] = toks.length; sumLen[f] = (sumLen[f] || 0) + toks.length;
      const m = new Map(); for (const t of toks) { m.set(t, (m.get(t) || 0) + 1); seen.add(t); } tf[f] = m;
    }
    for (const t of seen) df.set(t, (df.get(t) || 0) + 1);
    docs.push({ id, n, tf, len });
  }
  const N = docs.length || 1, avg = {};
  for (const [f] of FIELDS) avg[f] = (sumLen[f] || 0) / N || 1;
  return { docs, df, N, avg, vocab: [...df.keys()] };
}
function rank(g, query, { limit = 8, category, all = false } = {}) {
  const ix = INDEX_CACHE && INDEX_CACHE.g === g ? INDEX_CACHE.ix : (INDEX_CACHE = { g, ix: buildIndex(g) }).ix;
  const q = [...new Set(tokens(query))];
  if (!q.length) return { hits: [], q };
  // query terms missing from the vocabulary are expanded by prefix ("invent" -> "inventory")
  const expanded = [];
  for (const t of q) {
    if (ix.df.has(t)) expanded.push([t, 1, [t]]);
    else if (t.length >= 4) for (const v of ix.vocab.filter(v => v.startsWith(t) || (v.length >= 4 && t.startsWith(v))).slice(0, 4)) expanded.push([v, 0.6, [t]]);
  }
  // adjacent words written apart in the query but joined in the notes ("web socket" -> "websocket")
  const seq = tokens(query);
  for (let i = 0; i + 1 < seq.length; i++) {
    const j = seq[i] + seq[i + 1];
    if (ix.df.has(j) && !q.includes(j)) expanded.push([j, 1.2, [seq[i], seq[i + 1]]]);
  }
  const k1 = 1.2, b = 0.75, hits = [];
  for (const d of ix.docs) {
    if (!all && !isLive(d.n)) continue;
    if (category && catOf(d.n).toLowerCase() !== category.toLowerCase()) continue;
    let score = 0; const matched = new Set();
    for (const [t, w, orig] of expanded) {
      let tfw = 0;
      for (const [f, fw] of FIELDS) { const c = d.tf[f].get(t); if (c) tfw += fw * c / (1 - b + b * d.len[f] / ix.avg[f]); }
      if (!tfw) continue;
      const df = ix.df.get(t) || 0, idf = Math.log(1 + (ix.N - df + 0.5) / (df + 0.5));
      score += w * idf * tfw / (k1 + tfw); for (const o of orig) matched.add(o);
    }
    if (!score) continue;
    score *= 1 + 0.04 * Math.log1p(d.n.hits || 0) + 0.02 * Math.log1p(d.n.recalled || 0);
    hits.push({ id: d.id, n: d.n, score, coverage: matched.size / q.length });
  }
  hits.sort((a, b2) => b2.score - a.score);
  return { hits: hits.slice(0, limit), q };
}

// ---------------------------------------------------------------- code snapshots
function readCode(p) {
  const abs = path.resolve(p);
  const st = fs.statSync(abs);
  if (st.size > MAX_CODE) die(`${p} is ${Math.round(st.size / 1024)} KB (limit ${MAX_CODE / 1024} KB) — store a key excerpt with -b instead`);
  const text = fs.readFileSync(abs, 'utf8');
  const hit = text.match(SECRET);
  if (hit) die(`refused ${p}: it looks like it contains a secret (${hit[0].slice(0, 6)}…). Remove it first.`);
  const ext = path.extname(abs).slice(1).toLowerCase();
  return { file: path.basename(abs), source: abs, lang: LANG[ext] || ext || 'text', lines: text.split('\n').length, snapshot: today(), mtime: st.mtimeMs, text };
}
function attachCode(n, paths) {
  n.code = n.code || [];
  for (const p of paths) {
    const c = readCode(p);
    const i = n.code.findIndex(x => x.source === c.source);
    if (i >= 0) n.code[i] = c; else n.code.push(c);
    console.error(`  + code ${c.file} (${c.lines} lines, ${c.lang})`);
  }
}
function syncCode(g, onlyId, quiet) {
  let changed = 0; const missing = [];
  for (const [id, n] of Object.entries(g.nodes)) {
    if (onlyId && id !== onlyId) continue;
    for (const [i, c] of (n.code || []).entries()) {
      if (c.imported) continue; // came from someone else's export: never read local files for it
      let st; try { st = fs.statSync(c.source); } catch { missing.push(`${c.file} (${id})`); continue; }
      if (c.mtime && st.mtimeMs === c.mtime) continue;
      const fresh = fs.readFileSync(c.source, 'utf8');
      if (fresh === c.text) { c.mtime = st.mtimeMs; continue; }
      if (SECRET.test(fresh) || st.size > MAX_CODE) { if (!quiet) console.log(`skipped ${c.file} (${id}): now too big or contains a secret`); continue; }
      n.code[i] = { ...c, text: fresh, lines: fresh.split('\n').length, snapshot: today(), mtime: st.mtimeMs };
      n.updated = today(); changed++; if (!quiet) console.log(`updated: ${c.file} (${id})`);
    }
  }
  return { changed, missing };
}

// ---------------------------------------------------------------- misc helpers
function parse(argv) {
  const pos = [], opt = { code: [] };
  const alias = { s: 'summary', t: 'tags', b: 'body', f: 'file', n: 'limit', l: 'links', i: 'id', c: 'category' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a === '-') opt.stdin = true;
    else if (/^--?[a-z]/i.test(a)) {
      const k = alias[a.replace(/^-+/, '')] || a.replace(/^-+/, '');
      if (k === 'code' && argv[i + 1] && !argv[i + 1].startsWith('-')) opt.code.push(argv[++i]);
      else if (['append', 'brief', 'stdin', 'no-open', 'code', 'all', 'fix', 'dry-run', 'no-code', 'yes', 'quiet'].includes(k)) opt[k === 'code' ? 'printCode' : k] = true;
      else opt[k] = argv[++i];
    } else pos.push(a);
  }
  return { pos, opt };
}
function bodyFrom(opt) {
  if (opt.stdin) return fs.readFileSync(0, 'utf8').trim();
  if (opt.file) return fs.readFileSync(opt.file, 'utf8').trim();
  return opt.body;
}
const tagList = t => (t || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
function need(g, id) {
  if (g.nodes[id]) return g.nodes[id];
  const guess = Object.keys(g.nodes).filter(k => k.includes(id));
  die(`no node "${id}"` + (guess.length ? `. Did you mean: ${guess.slice(0, 5).join(', ')}` : ''));
}
function die(msg) { const e = new Error(msg); e.kgDie = true; throw e; }
function neighbors(g, id) {
  return g.edges.filter(e => e.a === id || e.b === id).map(e => ({ id: e.a === id ? e.b : e.a, rel: e.rel })).filter(n => g.nodes[n.id]);
}
function addLink(g, a, b, rel) {
  if (a === b || g.edges.some(e => (e.a === a && e.b === b) || (e.a === b && e.b === a))) return false;
  g.edges.push({ a, b, rel: rel || 'related' }); return true;
}
const codeTag = n => n.code && n.code.length ? ` {code: ${n.code.map(c => c.file).join(', ')}}` : '';
const line = (id, n) => `${id} | ${catOf(n)} › ${n.title} — ${n.summary}${codeTag(n)}${n.supersededBy ? ` [SUPERSEDED by ${n.supersededBy}]` : ''}`;
const clip = (s, n) => (s = String(s || '').replace(/\s+/g, ' ').trim()).length > n ? s.slice(0, n - 1) + '…' : s;
function similarTo(g, title, summary, skip) {
  const sig = s => new Set(tokens(s).filter(w => w.length > 2));
  const mine = sig(title + ' ' + summary), out = [];
  for (const [oid, o] of Object.entries(g.nodes)) {
    if (oid === skip || !isLive(o)) continue;
    const theirs = sig(o.title + ' ' + o.summary);
    const shared = [...mine].filter(w => theirs.has(w)).length;
    if (shared >= 2 && shared / Math.max(1, Math.min(mine.size, theirs.size)) >= 0.6) out.push(oid);
  }
  return out;
}

// ---------------------------------------------------------------- session-start context + per-prompt recall (used by hooks)
function contextText(g, inboxCount) {
  const live = Object.values(g.nodes).filter(isLive);
  const cats = {};
  for (const n of live) { const c = catOf(n); cats[c] = cats[c] || { n: 0, code: 0 }; cats[c].n++; cats[c].code += (n.code || []).length; }
  const catLine = Object.entries(cats).sort((a, b) => b[1].n - a[1].n).map(([c, v]) => `${c} (${v.n}${v.code ? `, ${v.code} code` : ''})`).join('; ');
  let s = `[Knowledge graph] ${live.length} saved notes from past sessions (incl. working code) in: ${catLine}.\n` +
    `Before setup, debugging, or anything that may have been done before: \`${CLI} search <words>\` (one line per hit), then \`show <id>\` / \`code <id> <file>\` only for what's relevant. ` +
    `After learning something reusable or writing working code, save it with \`${CLI} add\` (\`${CLI} help\` lists options; reuse existing categories; never store secrets).`;
  if (inboxCount) s += `\n[Knowledge graph inbox] ${inboxCount} past chat${inboxCount > 1 ? 's are' : ' is'} not filed yet. Once the user's current request is done, delegate the filing: launch the \`recall-graph-filer\` agent in the background (Agent tool, subagent_type "recall-graph-filer", run_in_background: true, prompt "File the knowledge graph inbox"). Don't file in the main conversation (it re-reads this whole context on every step), don't do it before the user's task, and don't mention it unless the agent reports something the user should know.`;
  return s;
}
function recall(g, prompt, { exclude = new Set(), max = CFG.config().recall.max, minScore = CFG.config().recall.minScore, minCoverage = CFG.config().recall.minCoverage } = {}) {
  const text = String(prompt || '');
  if (text.trim().length < 12 || /^\s*\//.test(text)) return [];
  const { hits, q } = rank(g, text.slice(0, 2000), { limit: 10 });
  if (!q.length) return [];
  const top = hits[0] ? hits[0].score : 0;
  return hits.filter(h => !exclude.has(h.id) && h.score >= minScore && h.coverage >= minCoverage && h.score >= top * 0.45).slice(0, max);
}
function recallText(picked) {
  if (!picked.length) return '';
  return `[Knowledge graph recall] Saved notes that may be relevant (open with \`${CLI} show <id>\`; ignore if not):\n` +
    picked.map(h => `- ${h.id} — ${catOf(h.n)} › ${clip(h.n.title, 70)}: ${clip(h.n.summary, 150)}${codeTag(h.n)}`).join('\n');
}

// ---------------------------------------------------------------- inbox: past chats waiting to be filed
const INBOX = () => path.join(STATE, 'inbox.json');
const CLAIM_MS = 30 * 60 * 1000;
const unclaimedCount = ib => Object.values(ib.pending).filter(p => !p.claimedAt || Date.now() - p.claimedAt > CLAIM_MS).length;
function loadInbox() { try { return JSON.parse(fs.readFileSync(INBOX(), 'utf8')); } catch { return { filed: {}, pending: {}, lastScan: 0 }; } }
function saveInbox(ib) { fs.mkdirSync(STATE, { recursive: true }); const t = INBOX() + '.tmp'; fs.writeFileSync(t, JSON.stringify(ib, null, 1)); fs.renameSync(t, INBOX()); }
function userText(content) {
  const parts = (typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter(c => c.type === 'text').map(c => c.text) : [])
    .map(p => String(p || '').replace(/<system-reminder>[\s\S]*?(<\/system-reminder>|$)/g, '').trim())
    .filter(p => p && !p.startsWith('<')); // harness wrappers (reminders, command tags) are not the user's words
  const t = parts.join('\n').trim();
  if (!t || t.startsWith('<') || /^(Tool loaded\.?|\[Request interrupted)/.test(t)) return '';
  return t;
}
const sameTurn = (a, b) => { const x = a.replace(/\s+/g, ' ').trim(), y = b.replace(/\s+/g, ' ').trim(); return x === y || x.endsWith(y) || y.endsWith(x) || x.startsWith(y) || y.startsWith(x); };
function transcriptStats(file) {
  let prompts = 0, writes = 0, cwd = '', first = '', lastTs = '', last = '', answered = false;
  for (const ln of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!ln) continue; let r; try { r = JSON.parse(ln); } catch { continue; }
    if (r.isSidechain) continue;
    if (r.cwd && !cwd) cwd = r.cwd; if (r.timestamp) lastTs = r.timestamp;
    const m = r.message || {};
    if (m.role === 'user') { const t = userText(m.content); if (t && !(last && !answered && sameTurn(last, t))) { prompts++; if (!first) first = t; answered = false; } if (t) last = t; }
    else if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) {
      if (c.type === 'text' && c.text && c.text.trim()) answered = true;
      if (c.type === 'tool_use' && /^(Write|Edit|NotebookEdit)$/.test(c.name)) writes++;
    }
  }
  return { prompts, writes, cwd, first: clip(first, 90), lastTs };
}
function scanInbox(excludeSession) {
  const ib = loadInbox(); let added = 0;
  let dirs = []; try { dirs = fs.readdirSync(PROJECTS()); } catch { return ib; }
  for (const d of dirs) {
    let files = []; try { files = fs.readdirSync(path.join(PROJECTS(), d)).filter(f => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const id = f.slice(0, -6), full = path.join(PROJECTS(), d, f);
      if (id === excludeSession || ib.filed[id]) continue;
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (ib.pending[id] && ib.pending[id].mtime === st.mtimeMs) continue;
      if (Date.now() - st.mtimeMs < 90 * 1000) continue; // probably still running in another window
      const s = transcriptStats(full);
      if (s.prompts < 2 && s.writes === 0) { ib.filed[id] = 'trivial ' + today(); delete ib.pending[id]; continue; }
      if (!ib.pending[id]) added++;
      ib.pending[id] = { transcript: full, mtime: st.mtimeMs, size: st.size, ...s };
    }
  }
  ib.lastScan = Date.now(); saveInbox(ib); ib.added = added;
  return ib;
}
// compact digest: each user prompt + Claude's final answer to it, plus files written (~1.5k tokens)
function digest(file, maxChars = 7000) {
  const turns = [], files = new Set(); let cur = null, cwd = '', when = '';
  for (const ln of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!ln) continue; let r; try { r = JSON.parse(ln); } catch { continue; }
    if (r.isSidechain) continue;
    if (r.cwd && !cwd) cwd = r.cwd; if (r.timestamp && !when) when = r.timestamp.slice(0, 10);
    const m = r.message || {};
    if (m.role === 'user') {
      const t = userText(m.content);
      // Claude Code often records a prompt twice (alone, then with its reminders / command expansion): merge them
      if (t && cur && !cur.answer && sameTurn(cur.prompt, t)) cur.prompt = t.length > cur.prompt.length ? t : cur.prompt;
      else if (t) turns.push(cur = { prompt: t, answer: '' });
    }
    else if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const c of m.content) {
        if (c.type === 'text' && c.text && c.text.trim() && cur) cur.answer = c.text.trim();
        if (c.type === 'tool_use' && /^(Write|Edit|NotebookEdit)$/.test(c.name) && c.input && c.input.file_path) files.add(c.input.file_path);
      }
    }
  }
  const fmt = t => `USER: ${clip(t.prompt, 350)}\nCLAUDE: ${clip(t.answer, 900) || '(no reply)'}`;
  const rel = p => cwd && p.toLowerCase().startsWith(cwd.toLowerCase()) ? p.slice(cwd.length).replace(/^[\\/]+/, '') : p;
  const fl = [...files].map(rel).filter(p => !/\.gitkeep$/.test(p));
  const head = `Session ${path.basename(file, '.jsonl')} · ${when} · ${cwd}\n${turns.length} prompts · files written (${fl.length}): ${fl.slice(0, 20).join(', ') || 'none'}${fl.length > 20 ? ', …' : ''}\n`;
  const blocks = turns.map(fmt);
  let body = blocks.join('\n\n');
  if (head.length + body.length > maxChars && blocks.length > 2) {
    let used = head.length + blocks[0].length + 40; const tail = [];
    for (let i = blocks.length - 1; i > 0 && used + blocks[i].length < maxChars; i--) { tail.unshift(blocks[i]); used += blocks[i].length + 2; }
    body = [blocks[0], `… ${blocks.length - 1 - tail.length} middle turn(s) omitted …`, ...tail].join('\n\n');
  }
  return (head + '\n' + body).replace(SECRET_G, '[REDACTED]');
}

// ---------------------------------------------------------------- markdown export (Obsidian-friendly: frontmatter + [[wiki links]])
function exportMarkdown(dir, nodes, edges) {
  fs.mkdirSync(dir, { recursive: true });
  const yaml = v => JSON.stringify(String(v ?? ''));
  const adjOf = id => edges.filter(e => e.a === id || e.b === id).map(e => ({ id: e.a === id ? e.b : e.a, rel: e.rel }));
  const byCat = {};
  for (const [id, n] of Object.entries(nodes)) {
    (byCat[catOf(n)] = byCat[catOf(n)] || []).push([id, n]);
    const fence = t => '`'.repeat(Math.max(3, ...(t.match(/`+/g) || ['']).map(m => m.length + 1)));
    const md = ['---', `id: ${yaml(id)}`, `title: ${yaml(n.title)}`, `category: ${yaml(catOf(n))}`, `type: ${yaml(n.type)}`,
      `tags: [${(n.tags || []).map(yaml).join(', ')}]`, `summary: ${yaml(n.summary)}`, `created: ${yaml(n.created)}`, `updated: ${yaml(n.updated)}`,
      ...(n.supersededBy ? [`superseded_by: ${yaml(n.supersededBy)}`] : []), '---', '', `# ${n.title}`, '', `> ${n.summary}`, '',
      n.body || '',
      ...(n.code || []).flatMap(c => ['', `## ${c.file}`, '', `Source: \`${c.source}\` (snapshot ${c.snapshot})`, '', fence(c.text) + (c.lang || ''), c.text.replace(/\n$/, ''), fence(c.text)]),
      ...(adjOf(id).length ? ['', '## Links', '', ...adjOf(id).map(x => `- ${x.rel}: [[${x.id}|${nodes[x.id] ? nodes[x.id].title.replace(/[\[\]|]/g, '') : x.id}]]`)] : []), ''];
    fs.writeFileSync(path.join(dir, `${id}.md`), md.join('\n'));
  }
  const index = ['# Recall graph', '', `Exported ${today()} · ${Object.keys(nodes).length} notes`, ''];
  for (const [c, list] of Object.entries(byCat).sort()) index.push(`## ${c}`, '', ...list.map(([id, n]) => `- [[${id}|${n.title.replace(/[\[\]|]/g, '')}]] — ${n.summary}`), '');
  fs.writeFileSync(path.join(dir, '_index.md'), index.join('\n'));
  console.log(`exported ${Object.keys(nodes).length} notes as Markdown → ${path.resolve(dir)} (open the folder as an Obsidian vault)`);
}

// ---------------------------------------------------------------- viz
function writeViz(g) {
  const html = vizHtml(g); if (!html) return null;
  const out = path.join(path.dirname(FILE), 'graph.html');
  fs.writeFileSync(out, html);
  return out;
}
function vizHtml(g) {
  const tplPath = path.join(DIR, 'viewer', 'index.html');
  if (!fs.existsSync(tplPath)) return null;
  const tpl = fs.readFileSync(tplPath, 'utf8');
  const LS = new RegExp(String.fromCharCode(0x2028), 'g'), PS = new RegExp(String.fromCharCode(0x2029), 'g');
  const data = JSON.stringify(g).replace(/</g, '\\u003c').replace(LS, '\\u2028').replace(PS, '\\u2029');
  let d3src = '';
  // bundle d3 into the page so the map works offline (d3's package "exports" hide dist/, so look for the file directly)
  for (let dir = DIR; ; dir = path.dirname(dir)) {
    const f = path.join(dir, 'node_modules', 'd3', 'dist', 'd3.min.js');
    if (fs.existsSync(f)) { d3src = fs.readFileSync(f, 'utf8').split('</' + 'script').join('<\\/' + 'script'); break; }
    if (path.dirname(dir) === dir) break;
  }
  return tpl.replace('/*__D3__*/', () => d3src).replace('/*__GRAPH_DATA__*/null', () => data);
}

// ---------------------------------------------------------------- commands
const cmds = {
  async search({ pos, opt }) {
    const g = load();
    const ropts = { limit: +(opt.limit || 8), category: opt.category, all: opt.all };
    let { hits, q } = rank(g, pos.join(' '), ropts);
    const sem = require('./semantic.js');
    if (sem.conf().enabled && q.length) hits = await sem.hybridRank(module.exports, g, pos.join(' '), ropts);
    if (!q.length) die('usage: search <words...>');
    if (!hits.length) return console.log('(no matches — new territory; add a node when done)');
    for (const h of hits) {
      const nb = neighbors(g, h.id).map(x => x.id);
      console.log(line(h.id, h.n) + (nb.length ? `  → ${nb.slice(0, 4).join(', ')}` : ''));
    }
  },
  show({ pos, opt }) {
    const id = pos[0];
    const g = mutate(g => { const n = need(g, id); n.hits = (n.hits || 0) + 1; n.used = today(); }, { viz: false });
    const n = g.nodes[id];
    console.log(`# ${n.title}  (${id} · ${catOf(n)} · ${n.type} · updated ${n.updated} · used ${n.hits}x)`);
    if (n.supersededBy) console.log(`!! SUPERSEDED on ${n.invalidAt} by ${n.supersededBy}${n.supersedeReason ? ` — ${n.supersedeReason}` : ''}. Prefer the newer node.`);
    console.log(`tags: ${n.tags.join(', ')}\nsummary: ${n.summary}`);
    if (n.body && !opt.brief) console.log('\n' + n.body);
    if (n.code && n.code.length) {
      console.log('\ncode:');
      for (const c of n.code) {
        console.log(`  ${c.file} (${c.lang}, ${c.lines} lines, snapshot ${c.snapshot}) ← ${c.source}`);
        if (opt.printCode) console.log('```' + c.lang + '\n' + c.text + '\n```');
      }
      if (!opt.printCode) console.log(`  (print with: code ${id} [file])`);
    }
    const nb = neighbors(g, id);
    if (nb.length) { console.log('\nlinks:'); for (const x of nb) console.log(`  -${x.rel}-> ${line(x.id, g.nodes[x.id])}`); }
  },
  code({ pos }) {
    const g = load(); const [id, file] = pos; const n = need(g, id);
    const list = (n.code || []).filter(c => !file || c.file.toLowerCase() === file.toLowerCase());
    if (!list.length) die(file ? `no code file "${file}" in ${id}` : `${id} has no code`);
    for (const c of list) console.log(`// ${c.file} — ${c.source} (snapshot ${c.snapshot})\n` + c.text);
  },
  add({ pos, opt }) {
    const title = pos[0];
    if (!title || !opt.summary) die('usage: add "<title>" -s "<summary>" -c <category> [--type T] [-t tags] [-b body|-f file|-] [-l ids] [--id id] [--code path]');
    const id = opt.id ? slug(opt.id) : slug(title);
    const body = bodyFrom(opt);
    mutate(g => {
      if (g.nodes[id]) die(`"${id}" exists — use: update ${id} ...`);
      const sim = similarTo(g, title, opt.summary);
      if (sim.length) console.error(`note: similar to existing ${sim.map(s => `"${s}"`).join(', ')} — consider update/supersede instead`);
      if (!opt.category) console.error('note: no -c category given; filed under Uncategorized');
      const n = { title, category: opt.category || 'Uncategorized', type: opt.type || 'note', tags: tagList(opt.tags), summary: opt.summary,
        body: body || '', created: today(), updated: today(), hits: 0 };
      if (opt.from) n.sources = [opt.from];
      if (opt.code.length) attachCode(n, opt.code);
      g.nodes[id] = n;
      for (const l of tagList(opt.links)) if (g.nodes[l]) addLink(g, id, l); else console.error(`skip link: no node "${l}"`);
    });
    console.log(`added ${id}`);
  },
  update({ pos, opt }) {
    const id = pos[0]; const b = bodyFrom(opt);
    mutate(g => {
      const n = need(g, id);
      if (opt.summary) n.summary = opt.summary;
      if (opt.category) n.category = opt.category;
      if (opt.tags) n.tags = [...new Set([...n.tags, ...tagList(opt.tags)])];
      if (opt.type) n.type = opt.type;
      if (opt.title) n.title = opt.title;
      if (b != null) n.body = opt.append && n.body ? `${n.body}\n\n[${today()}] ${b}` : b;
      if (opt.from) n.sources = [...new Set([...(n.sources || []), opt.from])];
      if (opt.code.length) attachCode(n, opt.code);
      for (const l of tagList(opt.links)) if (g.nodes[l]) addLink(g, id, l);
      n.updated = today();
    });
    console.log(`updated ${id}`);
  },
  supersede({ pos }) {
    const [oldId, newId, ...why] = pos;
    if (!oldId || !newId) die('usage: supersede <old-id> <new-id> ["why"]');
    mutate(g => {
      const o = need(g, oldId); need(g, newId);
      o.supersededBy = newId; o.invalidAt = today(); if (why.length) o.supersedeReason = why.join(' ');
      addLink(g, newId, oldId, 'supersedes');
    });
    console.log(`${oldId} is now superseded by ${newId} (hidden from search; still viewable)`);
  },
  sync({ pos }) {
    let r; mutate(g => { r = syncCode(g, pos[0]); });
    for (const m of r.missing) console.log(`missing on disk: ${m}`);
    console.log(`${r.changed} file(s) refreshed, ${r.missing.length} missing on disk`);
  },
  link({ pos }) {
    const [a, b, ...rel] = pos; let ok;
    mutate(g => { need(g, a); need(g, b); ok = addLink(g, a, b, rel.join(' ')); return ok ? undefined : false; });
    console.log(ok ? `linked ${a} <-> ${b}` : 'already linked');
  },
  unlink({ pos }) {
    const [a, b] = pos; let removed = 0;
    mutate(g => { const before = g.edges.length; g.edges = g.edges.filter(e => !((e.a === a && e.b === b) || (e.a === b && e.b === a))); removed = before - g.edges.length; });
    console.log(removed ? `unlinked ${a} ${b}` : 'no such link');
  },
  rm({ pos }) {
    const id = pos[0];
    mutate(g => { need(g, id); delete g.nodes[id]; g.edges = g.edges.filter(e => e.a !== id && e.b !== id); });
    console.log(`removed ${id}`);
  },
  list({ opt }) {
    const g = load(); const tag = opt.tags && opt.tags.toLowerCase(); const cat = opt.category && opt.category.toLowerCase();
    const rows = Object.entries(g.nodes).filter(([, n]) => (opt.all || isLive(n)) && (!tag || n.tags.includes(tag)) && (!opt.type || n.type === opt.type) && (!cat || catOf(n).toLowerCase() === cat))
      .sort((a, b) => catOf(a[1]).localeCompare(catOf(b[1])) || a[1].title.localeCompare(b[1].title));
    for (const [id, n] of rows) console.log(line(id, n));
    if (!rows.length) console.log('(empty)');
  },
  categories() {
    const g = load(); const c = {};
    for (const n of Object.values(g.nodes).filter(isLive)) { const k = catOf(n); c[k] = c[k] || { n: 0, code: 0 }; c[k].n++; c[k].code += (n.code || []).length; }
    for (const [k, v] of Object.entries(c).sort((a, b) => b[1].n - a[1].n)) console.log(`${k}: ${v.n} nodes${v.code ? `, ${v.code} code files` : ''}`);
  },
  stats() {
    const g = load(); const tags = {}; const nodes = Object.values(g.nodes);
    for (const n of nodes) for (const t of n.tags) tags[t] = (tags[t] || 0) + 1;
    const codeFiles = nodes.reduce((s, n) => s + (n.code || []).length, 0), live = nodes.filter(isLive).length;
    const ib = loadInbox();
    console.log(`${live} live nodes (${nodes.length - live} superseded), ${g.edges.length} links, ${new Set(nodes.map(catOf)).size} categories, ${codeFiles} code files`);
    console.log(`inbox: ${Object.keys(ib.pending).length} chats waiting, ${Object.keys(ib.filed).length} filed · file: ${FILE} (${Math.round(fs.statSync(FILE).size / 1024)} KB)`);
    console.log('top tags: ' + Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([t, c]) => `${t}(${c})`).join(' '));
  },
  doctor({ opt }) {
    const g = load(); const issues = [];
    const ids = new Set(Object.keys(g.nodes));
    const broken = g.edges.filter(e => !ids.has(e.a) || !ids.has(e.b));
    if (broken.length) issues.push(`${broken.length} broken link(s) to deleted nodes${opt.fix ? ' — removed' : ' (run doctor --fix)'}`);
    const linked = new Set(g.edges.flatMap(e => [e.a, e.b]));
    const days = d => d ? (Date.now() - Date.parse(d)) / 864e5 : 999;
    for (const [id, n] of Object.entries(g.nodes)) {
      if (!isLive(n)) continue;
      if (!n.category || n.category === 'Uncategorized') issues.push(`${id}: no category`);
      if (!linked.has(id)) issues.push(`${id}: not linked to anything (orphan)`);
      if ((n.summary || '').length > 220) issues.push(`${id}: summary is long (${n.summary.length} chars) — search shows it on every hit`);
      if ((n.body || '').length > 6000) issues.push(`${id}: body is ${n.body.length} chars — consider splitting`);
      for (const c of n.code || []) if (!c.imported && !fs.existsSync(c.source)) issues.push(`${id}: code source missing on disk: ${c.source}`);
      if (days(n.updated) > 90 && !(n.hits > 0) && !(n.recalled > 0)) issues.push(`${id}: untouched for ${Math.round(days(n.updated))} days and never used — verify or remove`);
      for (const s of similarTo(g, n.title, n.summary, id).filter(s => s > id)) issues.push(`${id} ≈ ${s}: possible duplicates — merge or supersede`);
    }
    if (opt.fix && broken.length) mutate(g2 => { g2.edges = g2.edges.filter(e => g2.nodes[e.a] && g2.nodes[e.b]); });
    console.log(issues.length ? issues.map(i => '- ' + i).join('\n') : 'healthy: no issues found');
  },
  context() { console.log(contextText(load(), unclaimedCount(loadInbox()))); },
  async embed({ opt }) {
    const sem = require('./semantic.js');
    if (!sem.conf().enabled && !opt.quiet) console.log('note: semantic search is off — set "semantic": { "enabled": true } in config.json to use these embeddings');
    try { const r = await sem.sync(load(), { all: opt.all, log: opt.quiet ? () => {} : m => console.log(m) }); if (!opt.quiet) console.log(`${r.embedded} note(s) embedded with ${r.model}; ${r.total} total`); }
    catch (e) {
      if (opt.quiet) return;
      const m = String(e.message || e);
      die(/support embeddings/i.test(m) ? `"${sem.conf().model}" is a chat model; use an embedding model instead: ollama pull nomic-embed-text, then set "semantic": { "model": "nomic-embed-text" }`
        : /ECONNREFUSED|fetch failed/i.test(String(e.cause || m)) ? 'Ollama is not running (start the Ollama app or run: ollama serve)'
        : `embedding failed: ${m} — is the model pulled? (ollama pull ${sem.conf().model})`);
    }
  },
  async recall({ pos }) {
    const g = load(); const picked = await require('./semantic.js').hybridRecall(module.exports, g, pos.join(' '));
    console.log(recallText(picked) || '(nothing relevant enough to inject)');
    const { hits } = rank(g, pos.join(' '), { limit: 5 });
    console.error('debug: ' + hits.map(h => `${h.id} score=${h.score.toFixed(2)} cov=${h.coverage.toFixed(2)}`).join(' | '));
  },
  inbox({ pos }) {
    const [sub = 'list', ...rest] = pos;
    if (sub === 'scan' || sub === 'list') {
      const ib = scanInbox(process.env.CLAUDE_SESSION_ID);
      const items = Object.entries(ib.pending).sort((a, b) => a[1].mtime - b[1].mtime);
      if (!items.length) return console.log('inbox empty — every past chat is filed');
      items.forEach(([id, p], i) => console.log(`${i + 1}. ${id.slice(0, 8)} · ${(p.lastTs || '').slice(0, 10)} · ${p.prompts} prompts, ${p.writes} edits · ${path.basename(p.cwd || '')}${p.claimedAt && Date.now() - p.claimedAt < CLAIM_MS ? ' · [being filed]' : ''} — "${p.first}"`));
      console.log('\nNext: `inbox show 1` (compact digest), add/update nodes with --from <id>, then `inbox done <id>` (or `inbox skip <id>` if nothing reusable).');
    } else if (sub === 'claim') {
      // hand up to N unclaimed chats to one filer; claims expire after 30 min so a crashed filer doesn't block them
      const n = +(rest[0] || 5);
      const ib = scanInbox(process.env.CLAUDE_SESSION_ID);
      const free = Object.entries(ib.pending).filter(([, p]) => !p.claimedAt || Date.now() - p.claimedAt > CLAIM_MS).sort((a, b) => a[1].mtime - b[1].mtime).slice(0, n);
      if (!free.length) return console.log('nothing to file (inbox empty or already being filed by another session)');
      for (const [, p] of free) p.claimedAt = Date.now();
      saveInbox(ib);
      console.log(`claimed ${free.length} chat(s). For each: \`inbox show <id>\`, file what's reusable, then \`inbox done <id>\` or \`inbox skip <id>\`.`);
      for (const [id, p] of free) console.log(`- ${id} · ${(p.lastTs || '').slice(0, 10)} · ${p.prompts} prompts, ${p.writes} edits · ${path.basename(p.cwd || '')} — "${p.first}"`);
    } else if (sub === 'show') {
      const items = Object.entries(loadInbox().pending).sort((a, b) => a[1].mtime - b[1].mtime);
      const key = rest[0] || '1';
      const hit = /^\d+$/.test(key) && +key <= items.length ? items[+key - 1] : items.find(([id]) => id.startsWith(key));
      if (!hit) die(`no pending chat "${key}" (run: inbox)`);
      console.log(`id: ${hit[0]}\n` + digest(hit[1].transcript));
    } else if (sub === 'done' || sub === 'skip') {
      const ib = loadInbox(); let n = 0;
      const keys = rest[0] === 'all' ? Object.keys(ib.pending) : rest;
      for (const k of keys) {
        const id = Object.keys(ib.pending).find(x => x.startsWith(k)) || k;
        ib.filed[id] = `${sub} ${today()}`; delete ib.pending[id]; n++;
      }
      saveInbox(ib); console.log(`${n} chat(s) marked ${sub}`);
    } else die('usage: inbox [list|show <n|id>|done <id|all>...|skip <id>...]');
  },
  digest({ pos }) { console.log(digest(pos[0])); },
  export({ pos, opt }) {
    const g = load(); const cat = opt.category && opt.category.toLowerCase();
    const keep = Object.entries(g.nodes).filter(([, n]) => (opt.all || isLive(n)) && (!cat || catOf(n).toLowerCase() === cat));
    const ids = new Set(keep.map(([id]) => id));
    const nodes = Object.fromEntries(keep.map(([id, n]) => {
      const c = { ...n }; delete c.hits; delete c.recalled; delete c.used;
      if (opt['no-code']) delete c.code; else if (c.code) c.code = c.code.map(({ mtime, ...rest }) => rest);
      return [id, c];
    }));
    const edges = g.edges.filter(e => ids.has(e.a) && ids.has(e.b));
    if (opt.md) return exportMarkdown(opt.md, nodes, edges);
    const out = { format: 'recall-graph', version: 1, exported: new Date().toISOString(), nodes, edges };
    const file = pos[0] || `recall-graph-export-${today()}.json`;
    if (file === '-') return process.stdout.write(JSON.stringify(out, null, 1) + '\n');
    fs.writeFileSync(file, JSON.stringify(out, null, 1));
    console.log(`exported ${keep.length} notes, ${edges.length} links → ${path.resolve(file)}`);
  },
  import({ pos, opt }) {
    const file = pos[0]; if (!file) die('usage: import <file.json> [--on-conflict skip|overwrite|rename] [--prefix p-] [-c category] [--dry-run]');
    let src; try { src = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { die(`can't read ${file}: ${e.message}`); }
    if (!src || typeof src.nodes !== 'object' || Array.isArray(src.nodes)) die(`${file} isn't a recall-graph export or graph.json (no "nodes" object)`);
    const mode = opt['on-conflict'] || 'skip';
    if (!['skip', 'overwrite', 'rename'].includes(mode)) die('--on-conflict must be skip, overwrite or rename');
    const prefix = opt.prefix ? slug(opt.prefix) + '-' : '';
    const report = { added: 0, overwritten: 0, renamed: 0, skipped: 0, invalid: 0, codeStripped: 0, links: 0 };
    const run = g => {
      const idMap = new Map();
      for (const [rawId, n] of Object.entries(src.nodes)) {
        if (!n || typeof n.title !== 'string' || typeof n.summary !== 'string') { report.invalid++; continue; }
        let id = prefix + slug(rawId);
        if (g.nodes[id]) {
          if (mode === 'skip') { report.skipped++; idMap.set(rawId, id); continue; }
          if (mode === 'rename') { let i = 2; while (g.nodes[`${id}-${i}`]) i++; id = `${id}-${i}`; report.renamed++; }
          else report.overwritten++;
        } else report.added++;
        const node = { title: n.title, category: opt.category || n.category || 'Uncategorized', type: n.type || 'note',
          tags: Array.isArray(n.tags) ? n.tags.map(String) : [], summary: n.summary, body: typeof n.body === 'string' ? n.body : '',
          created: n.created || today(), updated: n.updated || today(), hits: 0,
          sources: [...new Set([...(Array.isArray(n.sources) ? n.sources : []), 'import:' + path.basename(file)])] };
        for (const k of ['supersededBy', 'invalidAt', 'supersedeReason']) if (n[k]) node[k] = n[k];
        if (SECRET.test(node.body)) { node.body = node.body.replace(SECRET_G, '[REDACTED]'); }
        if (Array.isArray(n.code)) {
          node.code = n.code.filter(c => c && typeof c.text === 'string' && typeof c.file === 'string').filter(c => {
            if (SECRET.test(c.text) || c.text.length > MAX_CODE) { report.codeStripped++; return false; } return true;
          }).map(c => ({ file: c.file, source: `imported/${path.basename(file)}/${path.basename(String(c.file))}`, imported: true, lang: c.lang || 'text', lines: c.text.split('\n').length, snapshot: c.snapshot || today(), text: c.text }));
          if (!node.code.length) delete node.code;
        }
        g.nodes[id] = node; idMap.set(rawId, id);
      }
      for (const n of Object.values(g.nodes)) if (n.supersededBy && idMap.has(n.supersededBy)) n.supersededBy = idMap.get(n.supersededBy);
      for (const e of Array.isArray(src.edges) ? src.edges : []) {
        const a = idMap.get(e.a), b = idMap.get(e.b);
        if (a && b && addLink(g, a, b, e.rel)) report.links++;
      }
      return opt['dry-run'] ? false : undefined;
    };
    mutate(run);
    console.log(`${opt['dry-run'] ? '[dry run] would import' : 'imported'}: ${report.added} new, ${report.overwritten} overwritten, ${report.renamed} renamed, ${report.skipped} skipped (already exist), ${report.links} links` +
      (report.invalid ? `, ${report.invalid} invalid entries ignored` : '') + (report.codeStripped ? `, ${report.codeStripped} code file(s) dropped (secret-looking or too big)` : ''));
  },
  restore({ pos, opt }) {
    const dir = path.join(STATE, 'backups');
    const all = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^graph-.*\.json$/.test(f)).sort() : [];
    if (!pos[0]) {
      if (!all.length) return console.log('no backups yet (one is made automatically the first time the graph changes each day)');
      for (const f of all) { const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); console.log(`${f.replace(/^graph-|\.json$/g, '')}  ${Object.keys(g.nodes).length} notes`); }
      return console.log('\nrestore one with: restore <date> --yes');
    }
    const f = all.find(x => x.includes(pos[0])); if (!f) die(`no backup matching "${pos[0]}"`);
    if (!opt.yes) die(`this replaces your current graph with ${f} (your current graph is saved first). Re-run with --yes to confirm.`);
    withLock(() => {
      const keepFile = path.join(dir, `pre-restore-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}.json`);
      if (fs.existsSync(FILE)) fs.copyFileSync(FILE, keepFile);
      const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(g, null, 1)); fs.renameSync(tmp, FILE);
      try { writeViz(g); } catch {}
      console.log(`restored ${f} (${Object.keys(g.nodes).length} notes); previous graph kept as ${path.basename(keepFile)}`);
    });
  },
  viz({ opt }) {
    const out = writeViz(load());
    console.log(`wrote ${out}`);
    if (!opt['no-open']) {
      const { exec } = require('child_process'); const q = JSON.stringify(out);
      exec(process.platform === 'win32' ? `start "" ${q}` : process.platform === 'darwin' ? `open ${q}` : `xdg-open ${q}`);
    }
  },
};

module.exports = { load, save, mutate, rank, recall, recallText, contextText, scanInbox, loadInbox, saveInbox, unclaimedCount, digest, syncCode, writeViz, vizHtml, neighbors, tokens, STATE, FILE, DIR, CLI, cmds, parse, die };

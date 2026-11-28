// Two-way sync between the graph and an Obsidian vault (a folder of Markdown notes).
//
//   recall vault link <folder>   remember the folder and sync now (hooks then keep it in sync)
//   recall vault sync [--quiet]  sync now
//   recall vault status          folder, last sync, pending changes
//   recall vault unlink          stop syncing (the folder is left as it is)
//
// Each note is one file. In Obsidian you can edit the Properties (title, summary, category, type, tags),
// the body, and the Links list; typing [[another-note]] in the body links the two notes too.
// New .md files you create become notes. Code sections are read-only snapshots of the source files.
// Nothing is ever deleted from the graph through the vault: deleting a file only stops it showing in the vault.
// If a note changed on both sides since the last sync, the graph wins and your vault copy is kept in _conflicts/.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const kg = require('./core.js');
const CFG = require('./config.js');

const STATE_FILE = () => path.join(kg.STATE, 'vault.json');
const MARK = '%% recall-graph: everything below this line is generated. You can edit the Links list; code is a read-only snapshot. %%';
const SECRET = /(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|xox[bap]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
const SKIP_DIRS = new Set(['.obsidian', '.trash', '_conflicts', '.git']);
const OWN_KEYS = ['id', 'title', 'summary', 'category', 'type', 'tags', 'created', 'updated', 'superseded_by'];
const TYPES = ['source', 'concept', 'technique', 'pitfall', 'reference', 'insight', 'howto', 'snippet', 'note'];

const hash = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const today = () => new Date().toISOString().slice(0, 10);
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'note';
const q = v => JSON.stringify(String(v ?? ''));
const clean = t => String(t).replace(/[\[\]|]/g, '');

// ---------------------------------------------------------------- state + config
function loadState() { try { return JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8')); } catch { return { notes: {} }; } }
function saveState(st) { fs.mkdirSync(kg.STATE, { recursive: true }); fs.writeFileSync(STATE_FILE(), JSON.stringify(st, null, 1)); }
function vaultDir(st = loadState()) { return st.dir || (CFG.config().vault && CFG.config().vault.path) || null; }

// ---------------------------------------------------------------- render: graph note → Markdown
const linksOf = (g, id) => g.edges.filter(e => e.a === id || e.b === id).map(e => ({ id: e.a === id ? e.b : e.a, rel: e.rel || 'related' }))
  .sort((x, y) => x.id.localeCompare(y.id));
function graphHash(g, id) {
  const n = g.nodes[id];
  return hash(JSON.stringify([n.title, n.summary, n.category, n.type, n.tags || [], n.body || '', n.supersededBy || '', n.obsidian || {},
    (n.code || []).map(c => [c.file, hash(c.text || '')]), linksOf(g, id).map(l => l.rel + ':' + l.id)]));
}
function render(g, id) {
  const n = g.nodes[id];
  const fence = t => '`'.repeat(Math.max(3, ...(t.match(/`+/g) || ['']).map(m => m.length + 1)));
  const tags = (n.tags || []).filter(Boolean);
  const out = ['---', `id: ${q(id)}`, `title: ${q(n.title)}`, `summary: ${q(n.summary)}`, `category: ${q(n.category || 'Uncategorized')}`, `type: ${q(n.type || 'note')}`,
    tags.length ? 'tags:' : 'tags: []', ...tags.map(t => `  - ${q(t)}`), `created: ${q(n.created)}`, `updated: ${q(n.updated)}`,
    ...(n.supersededBy ? [`superseded_by: ${q(n.supersededBy)}`] : []),
    ...Object.values(n.obsidian || {}), // properties you added in Obsidian (aliases, cssclasses…) are kept as written
    '---', '', (n.body || '').replace(/\s+$/, ''), '', MARK];
  if (n.supersededBy) out.push('', `> [!warning] Outdated: replaced by [[${n.supersededBy}]]${n.supersedeReason ? ` (${n.supersedeReason})` : ''}`);
  const links = linksOf(g, id);
  out.push('', '## Links', '', ...(links.length ? links.map(l => `- ${l.rel}: [[${l.id}|${g.nodes[l.id] ? clean(g.nodes[l.id].title) : l.id}]]`) : ['- ']));
  for (const c of n.code || []) out.push('', `## Code: ${c.file}`, '', `Snapshot of \`${c.source}\` (${c.snapshot || n.updated}). Edit the original file, not this copy.`, '',
    fence(c.text) + (c.lang || ''), String(c.text).replace(/\n$/, ''), fence(c.text));
  return out.join('\n') + '\n';
}
function renderIndex(g) {
  const byCat = {};
  for (const [id, n] of Object.entries(g.nodes)) if (!n.supersededBy) (byCat[n.category || 'Uncategorized'] = byCat[n.category || 'Uncategorized'] || []).push([id, n]);
  const out = ['# Knowledge graph', '', `${Object.values(byCat).flat().length} notes, synced with recall-graph. New notes you create in this folder are added to the graph.`, ''];
  for (const [c, list] of Object.entries(byCat).sort()) out.push(`## ${c}`, '', ...list.sort().map(([id, n]) => `- [[${id}|${clean(n.title)}]] — ${n.summary}`), '');
  return out.join('\n');
}

// ---------------------------------------------------------------- parse: Markdown → fields
function unq(v) {
  v = v.trim();
  if (v.startsWith('"')) try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}
function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { fm: {}, extra: {}, rest: text };
  const fm = {}, extra = {}; let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1]; const v = kv[2];
      if (!OWN_KEYS.includes(key)) { extra[key] = line; continue; }
      if (v === '' ) fm[key] = [];
      else if (/^\[.*\]$/.test(v)) fm[key] = v.slice(1, -1).split(',').map(unq).filter(s => s !== '');
      else fm[key] = unq(v);
    } else if (key && !OWN_KEYS.includes(key)) extra[key] += '\n' + line;
    else if (key && /^\s*-\s*/.test(line)) { if (!Array.isArray(fm[key])) fm[key] = []; fm[key].push(unq(line.replace(/^\s*-\s*/, ''))); }
  }
  return { fm, extra, rest: text.slice(m[0].length) };
}
function parseNote(text) {
  const { fm, extra, rest } = parseFrontmatter(text.replace(/^﻿/, ''));
  let cut = rest.indexOf(MARK); if (cut < 0) { const h = rest.search(/^## (Links|Code: )/m); cut = h < 0 ? rest.length : h; }
  const body = rest.slice(0, cut).replace(/^\s*\n/, '').replace(/\s+$/, '');
  const tail = rest.slice(cut);
  const sec = /^## Links[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(tail);
  const links = sec ? [...sec[1].matchAll(/^\s*[-*]\s*(?:([^:\[\n]+?)\s*:\s*)?\[\[([^\]|#\n]+)/gm)].map(x => ({ rel: (x[1] || 'related').trim(), id: x[2].trim() })) : null;
  const mentions = [...body.matchAll(/\[\[([^\]|#\n]+)/g)].map(x => x[1].trim());
  return { fm, extra, body, links, mentions };
}

// ---------------------------------------------------------------- vault scan
function scan(dir) {
  const files = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(d, e.name)); }
    else if (e.name.endsWith('.md') && e.name !== '_index.md') files.push(path.join(d, e.name));
  } };
  walk(dir); return files;
}
const rel = (dir, f) => path.relative(dir, f).split(path.sep).join('/');

// ---------------------------------------------------------------- sync
function sync(opts = {}) {
  // one sync at a time (hooks can start one while another is running); a stale lock expires after a minute
  const lock = path.join(kg.STATE, 'vault.lock');
  fs.mkdirSync(kg.STATE, { recursive: true });
  try { fs.mkdirSync(lock); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    if (Date.now() - fs.statSync(lock).mtimeMs < 60000) { if (!opts.quiet) console.log('another vault sync is running; try again in a moment'); return null; }
  }
  try { return syncLocked(opts); } finally { try { fs.rmdirSync(lock); } catch {} }
}
function syncLocked({ dir, quiet = false } = {}) {
  const st = loadState();
  dir = path.resolve(dir || vaultDir(st) || kg.die('no vault folder yet: run "recall vault link <folder>"'));
  if (st.dir && path.resolve(st.dir) !== dir) st.notes = {}; // a different vault: start its history fresh
  st.dir = dir; st.notes = st.notes || {};
  fs.mkdirSync(dir, { recursive: true });
  const log = { toGraph: [], toVault: [], created: [], conflicts: [], removed: [], skipped: [] };

  // 1. read every Markdown file and work out which note it is
  const files = {}; // id → { path, text, parsed }
  for (const f of scan(dir)) {
    const text = fs.readFileSync(f, 'utf8'); const p = parseNote(text); const r = rel(dir, f);
    let id = typeof p.fm.id === 'string' && p.fm.id ? p.fm.id : Object.keys(st.notes).find(k => st.notes[k].path === r);
    if (!id) id = null;
    if (id && files[id]) { log.skipped.push(`${r} (duplicate id "${id}")`); continue; }
    files[id || `new:${r}`] = { path: r, text, p, isNew: !id };
  }

  // 2. decide, then apply all graph edits in one locked write
  const g0 = kg.load();
  const edits = [], writes = []; // writes: [id, reason]
  const date = today();
  for (const [key, f] of Object.entries(files)) {
    if (f.isNew) { edits.push({ kind: 'create', f }); continue; }
    const id = key, s = st.notes[id], n = g0.nodes[id];
    const fileChanged = !s || hash(f.text) !== s.file;
    if (!n) { // note gone from the graph (recall rm): drop an untouched file, keep an edited one as a new note
      if (s && !fileChanged) { fs.rmSync(path.join(dir, f.path), { force: true }); delete st.notes[id]; log.removed.push(id); }
      else edits.push({ kind: 'create', f, id });
      continue;
    }
    const graphChanged = !s || graphHash(g0, id) !== s.graph;
    st.notes[id] = { ...(s || {}), path: f.path }; delete st.notes[id].deleted; // follow renames/moves made in Obsidian
    if (!s) { // first sync of a file that already exists: identical content is fine, otherwise the graph wins
      if (hash(f.text) !== hash(render(g0, id))) conflict(dir, f, log, id);
      writes.push(id); continue;
    }
    if (fileChanged && graphChanged) { conflict(dir, f, log, id); writes.push(id); }
    else if (fileChanged) edits.push({ kind: 'update', f, id });
    else if (graphChanged) writes.push(id);
  }
  for (const id of Object.keys(g0.nodes)) if (!files[id]) {
    const s = st.notes[id];
    if (s && s.deleted && graphHash(g0, id) === s.graph) continue; // you deleted it in the vault and nothing changed since
    if (s && !s.deleted && graphHash(g0, id) === s.graph) { s.deleted = true; log.removed.push(`${id} (deleted in the vault; still in the graph)`); continue; }
    writes.push(id);
  }

  let g = g0;
  if (edits.length) g = kg.mutate(gx => { for (const e of edits) apply(gx, e, log, date); }, { viz: false });

  // 3. write files for everything that changed (including notes we just imported, to normalise them)
  const touched = new Set([...writes, ...edits.map(e => e.id).filter(Boolean)]);
  for (const id of touched) {
    if (!g.nodes[id]) continue;
    const s = st.notes[id] || {}; const target = path.join(dir, s.path || `${id}.md`);
    const text = render(g, id);
    const cur = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    if (cur !== text) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); if (!edits.some(e => e.id === id)) log.toVault.push(id); }
    st.notes[id] = { path: rel(dir, target), file: hash(text), graph: graphHash(g, id) };
  }
  // notes whose links changed because a neighbour was edited
  for (const id of Object.keys(g.nodes)) {
    const s = st.notes[id]; if (!s || s.deleted || touched.has(id) || graphHash(g, id) === s.graph) continue;
    const text = render(g, id); fs.writeFileSync(path.join(dir, s.path), text);
    st.notes[id] = { ...s, file: hash(text), graph: graphHash(g, id) }; log.toVault.push(id);
  }
  const idx = path.join(dir, '_index.md'), idxText = renderIndex(g);
  if (!fs.existsSync(idx) || fs.readFileSync(idx, 'utf8') !== idxText) fs.writeFileSync(idx, idxText);
  st.lastSync = new Date().toISOString(); saveState(st);

  const parts = [['from Obsidian', log.toGraph], ['new from Obsidian', log.created], ['to Obsidian', log.toVault], ['conflicts (vault copy kept in _conflicts/)', log.conflicts], ['removed', log.removed], ['skipped', log.skipped]]
    .filter(([, l]) => l.length).map(([k, l]) => `${k}: ${l.length}${l.length <= 8 ? ` (${l.join(', ')})` : ''}`);
  if (!quiet || log.conflicts.length || log.skipped.length) console.log(parts.length ? `vault synced · ${parts.join(' · ')}` : 'vault already in sync');
  return log;

  function apply(gx, e, log, date) {
    const { f } = e, p = f.p, fm = p.fm;
    if (SECRET.test(f.text)) { log.skipped.push(`${f.path} (looks like it contains a secret; not imported)`); return; }
    if (e.kind === 'create') {
      let id = e.id || (typeof fm.id === 'string' && fm.id) || slug(path.basename(f.path, '.md'));
      if (!e.id && gx.nodes[id]) { let i = 2; while (gx.nodes[`${id}-${i}`]) i++; id = `${id}-${i}`; }
      const firstLine = (p.body.split('\n').find(l => l.trim() && !l.startsWith('#')) || '').replace(/[*_`>#]/g, '').trim();
      gx.nodes[id] = { title: String(fm.title || path.basename(f.path, '.md')), type: TYPES.includes(fm.type) ? fm.type : 'note',
        tags: [].concat(fm.tags || []).map(t => String(t).replace(/^#/, '')).filter(Boolean),
        summary: String(fm.summary || firstLine.slice(0, 160) || 'Note written in Obsidian'), body: p.body,
        category: String(fm.category || 'Notes from Obsidian'), created: date, updated: date, from: 'obsidian',
        ...(Object.keys(p.extra).length ? { obsidian: p.extra } : {}) };
      e.id = id; st.notes[id] = { path: f.path }; log.created.push(id);
    } else {
      const n = gx.nodes[e.id]; if (!n) return;
      if (typeof fm.title === 'string' && fm.title) n.title = fm.title;
      if (typeof fm.summary === 'string' && fm.summary) n.summary = fm.summary;
      if (typeof fm.category === 'string' && fm.category) n.category = fm.category;
      if (TYPES.includes(fm.type)) n.type = fm.type;
      if (fm.tags !== undefined) n.tags = [].concat(fm.tags).map(t => String(t).replace(/^#/, '')).filter(Boolean);
      n.body = p.body;
      if (Object.keys(p.extra).length) n.obsidian = p.extra; else delete n.obsidian;
      n.updated = date; log.toGraph.push(e.id);
    }
    // links: the Links list is the full set; [[mentions]] in the body add links
    const id = e.id;
    if (p.links) {
      const want = new Map(p.links.filter(l => gx.nodes[l.id] && l.id !== id).map(l => [l.id, l.rel]));
      gx.edges = gx.edges.filter(x => !((x.a === id || x.b === id) && !want.has(x.a === id ? x.b : x.a)));
      for (const [other, r] of want) if (!gx.edges.some(x => (x.a === id && x.b === other) || (x.a === other && x.b === id))) gx.edges.push({ a: id, b: other, rel: r });
    }
    for (const m of p.mentions) if (gx.nodes[m] && m !== id && !gx.edges.some(x => (x.a === id && x.b === m) || (x.a === m && x.b === id))) gx.edges.push({ a: id, b: m, rel: 'mentions' });
  }
}
function conflict(dir, f, log, id) {
  const d = path.join(dir, '_conflicts'); fs.mkdirSync(d, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  fs.writeFileSync(path.join(d, `${path.basename(f.path, '.md')} ${stamp}.md`), f.text);
  log.conflicts.push(id);
}

// ---------------------------------------------------------------- CLI
function setConfigPath(p) {
  const file = path.join(CFG.HOME, 'config.json');
  let c = {}; try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (p) c.vault = { ...(c.vault || {}), path: CFG.fwd(path.resolve(p)) }; else if (c.vault) delete c.vault.path;
  fs.mkdirSync(CFG.HOME, { recursive: true }); fs.writeFileSync(file, JSON.stringify(c, null, 2) + '\n');
}
module.exports = function vault(args = []) {
  const [sub, ...rest] = args; const quiet = rest.includes('--quiet') || args.includes('--quiet');
  const pos = rest.filter(a => !a.startsWith('--'));
  if (sub === 'link') {
    if (!pos[0]) kg.die('usage: recall vault link <folder>');
    setConfigPath(pos[0]); sync({ dir: pos[0] });
    console.log(`Linked. Open ${path.resolve(pos[0])} in Obsidian (Open folder as vault). It syncs at the start of every Claude Code session and after each prompt, or run "recall vault sync".`);
  } else if (sub === 'sync' || sub === undefined) {
    if (!vaultDir()) { if (quiet) return; kg.die('no vault folder yet: run "recall vault link <folder>"'); }
    sync({ dir: pos[0], quiet });
  } else if (sub === 'status') {
    const st = loadState(), dir = vaultDir(st);
    if (!dir) return console.log('No vault linked. Run: recall vault link <folder>');
    console.log(`Vault: ${dir}\nLast sync: ${st.lastSync || 'never'}\nNotes tracked: ${Object.keys(st.notes || {}).length}`);
  } else if (sub === 'unlink') {
    setConfigPath(null); const st = loadState(); delete st.dir; saveState(st);
    console.log('Unlinked. The vault folder was left as it is.');
  } else kg.die('usage: recall vault [link <folder> | sync | status | unlink]');
};
module.exports.sync = sync;
module.exports.render = render;
module.exports.parseNote = parseNote;
module.exports.vaultDir = vaultDir;

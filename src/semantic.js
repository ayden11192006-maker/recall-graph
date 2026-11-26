// Optional meaning-based search with a local Ollama embedding model (off by default).
// Enable in config.json: "semantic": { "enabled": true, "model": "nomic-embed-text" }, then run `recall embed`.
// Keyword (BM25) results and embedding results are fused with Reciprocal Rank Fusion. If Ollama is
// down or slow, everything silently falls back to keyword search.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const CFG = require('./config.js');

const FILE = () => path.join(CFG.HOME, 'state', 'embeddings.json');
const conf = () => ({ enabled: false, model: 'nomic-embed-text', minSimilarity: 0.62, timeoutMs: 1500, ...(CFG.config().semantic || {}) });
const host = () => (process.env.OLLAMA_HOST || CFG.config().ollama.host).replace(/\/$/, '');
const textOf = n => [n.title, n.summary, (n.tags || []).join(' '), n.category, String(n.body || '').slice(0, 2000)].join('\n');
const hash = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

function load() { try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return { model: null, vectors: {} }; } }
function save(db) { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE() + '.tmp', JSON.stringify(db)); fs.renameSync(FILE() + '.tmp', FILE()); }

async function embed(texts, timeoutMs) {
  const r = await fetch(`${host()}/api/embed`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: conf().model, input: texts, truncate: true }), signal: AbortSignal.timeout(timeoutMs || 120000) });
  if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).embeddings;
}
function cosine(a, b) {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return d / (Math.sqrt(x * y) || 1);
}

// (re)embed notes whose text changed; returns counts
async function sync(g, { all = false, log = () => {} } = {}) {
  const c = conf(); const db = load();
  if (db.model !== c.model) { db.model = c.model; db.vectors = {}; }
  const todo = Object.entries(g.nodes).filter(([id, n]) => !n.supersededBy && (all || !db.vectors[id] || db.vectors[id].h !== hash(textOf(n))));
  for (const id of Object.keys(db.vectors)) if (!g.nodes[id] || g.nodes[id].supersededBy) delete db.vectors[id];
  for (let i = 0; i < todo.length; i += 16) {
    const batch = todo.slice(i, i + 16);
    const vecs = await embed(batch.map(([, n]) => textOf(n)));
    batch.forEach(([id, n], j) => { db.vectors[id] = { h: hash(textOf(n)), v: vecs[j].map(x => +x.toFixed(5)) }; });
    log(`embedded ${Math.min(i + 16, todo.length)}/${todo.length}`);
  }
  save(db);
  return { embedded: todo.length, total: Object.keys(db.vectors).length, model: c.model };
}

// [{id, sim}] best first; [] if disabled/unavailable
async function similar(query, { limit = 20, timeoutMs } = {}) {
  const c = conf(); if (!c.enabled) return [];
  const db = load(); if (!Object.keys(db.vectors).length || db.model !== c.model) return [];
  try {
    const [q] = await embed([String(query).slice(0, 2000)], timeoutMs || c.timeoutMs);
    return Object.entries(db.vectors).map(([id, e]) => ({ id, sim: cosine(q, e.v) })).sort((a, b) => b.sim - a.sim).slice(0, limit);
  } catch { return []; }
}

// fuse keyword hits with semantic hits (Reciprocal Rank Fusion, k = 60)
async function hybridRank(core, g, query, opts = {}) {
  const limit = opts.limit || 8;
  const kw = core.rank(g, query, { ...opts, limit: 30 }).hits;
  const sem = (await similar(query, { limit: 30 })).filter(s => g.nodes[s.id] && (opts.all || !g.nodes[s.id].supersededBy) &&
    (!opts.category || (g.nodes[s.id].category || '').toLowerCase() === opts.category.toLowerCase()));
  if (!sem.length) return kw.slice(0, limit);
  const score = new Map();
  kw.forEach((h, i) => score.set(h.id, (score.get(h.id) || 0) + 1 / (60 + i + 1)));
  sem.forEach((s, i) => score.set(s.id, (score.get(s.id) || 0) + 1 / (60 + i + 1)));
  const byId = new Map(kw.map(h => [h.id, h]));
  return [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
    .map(([id, rrf]) => byId.get(id) || { id, n: g.nodes[id], score: 0, coverage: 0, semantic: true, rrf });
}

// recall = keyword recall + notes that clearly match by meaning
async function hybridRecall(core, g, prompt, opts = {}) {
  const picked = core.recall(g, prompt, opts);
  const c = conf(); const max = opts.max || CFG.config().recall.max;
  if (!c.enabled || picked.length >= max || String(prompt).trim().length < 12 || /^\s*\//.test(prompt)) return picked;
  const have = new Set([...picked.map(h => h.id), ...(opts.exclude || [])]);
  for (const s of await similar(prompt, { limit: 5 })) {
    if (picked.length >= max) break;
    if (s.sim >= c.minSimilarity && !have.has(s.id) && g.nodes[s.id] && !g.nodes[s.id].supersededBy) picked.push({ id: s.id, n: g.nodes[s.id], score: 0, coverage: 0, semantic: true });
  }
  return picked;
}

module.exports = { conf, sync, similar, hybridRank, hybridRecall, cosine, load };

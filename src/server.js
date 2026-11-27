#!/usr/bin/env node
// Local knowledge-graph server: the interactive map + a JSON API any local program or AI can use.
//   recall serve [--port 8765]        listens on 127.0.0.1 only (never reachable from other computers)
//
//   GET  /                                 the interactive map (always built from the latest data)
//   GET  /api                              this help as JSON
//   GET  /api/search?q=words&n=8&category=  ranked hits: id, title, category, summary, score, code files
//   GET  /api/recall?q=prompt               the notes Claude's hook would inject for this prompt (+ ready-to-use text)
//   GET  /api/node/<id>                    full note: body, tags, links, code file list (?code=1 includes code text)
//   GET  /api/code/<id>/<file>             one stored code file as plain text
//   GET  /api/context                      the short index injected at session start
//   GET  /api/categories   /api/stats   /api/list?category=
//   POST /api/add      {title, summary, category, type?, tags?, body?, links?, id?}       (header X-KG: 1 required)
//   POST /api/update   {id, summary?, category?, tags?, body?, append?, type?, title?, links?}
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');
const kg = require('./core.js');
const { BIN, config } = require('./config.js');

const pi = process.argv.indexOf('--port');
const port = +(pi > 0 ? process.argv[pi + 1] : 0) || +process.env.RECALL_PORT || config().port;
const catOf = n => n.category || 'Uncategorized';
const brief = (id, n, extra = {}) => ({ id, title: n.title, category: catOf(n), type: n.type, summary: n.summary,
  code: (n.code || []).map(c => c.file), superseded_by: n.supersededBy || undefined, ...extra });

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' ? body : JSON.stringify(body, null, 1);
  // no CORS headers on purpose: web pages you visit can't read your notes; local programs don't need CORS
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer' });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = ''; req.on('data', d => { s += d; if (s.length > 1e6) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new Error('body must be JSON')); } });
  });
}
// writes go through the CLI so they get the same checks (dedupe warning, secret refusal, locking, backups)
function cli(args) {
  try { return { ok: true, out: execFileSync(process.execPath, [BIN, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; }
  catch (e) { return { ok: false, error: (e.stderr || e.message || '').trim() }; }
}
const HELP = {
  name: 'recall-graph (local)', note: 'Notes Claude saved from past work. Read-only GETs are open on localhost; POSTs need header "X-KG: 1".',
  endpoints: ['GET /api/search?q=&n=&category=', 'GET /api/recall?q=', 'GET /api/node/<id>[?code=1]', 'GET /api/code/<id>/<file>', 'GET /api/context',
    'GET /api/categories', 'GET /api/stats', 'GET /api/list?category=', 'POST /api/add', 'POST /api/update'],
};

const server = http.createServer(async (req, res) => {
  try {
    // only answer requests addressed to this machine (blocks DNS-rebinding tricks from websites)
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return send(res, 403, { error: 'local requests only' });
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const p = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';
    const q = k => url.searchParams.get(k);
    if (req.method === 'GET') {
      if (p === '/' || p === '/graph.html' || p === '/index.html') return send(res, 200, kg.vizHtml(kg.load()), 'text/html; charset=utf-8');
      if (p === '/api') return send(res, 200, HELP);
      const g = kg.load();
      if (p === '/api/search') {
        const sem = require('./semantic.js'); const ro = { limit: Math.min(+(q('n') || 8), 50), category: q('category') || undefined, all: q('all') === '1' };
        const hits = sem.conf().enabled ? await sem.hybridRank(kg, g, q('q') || '', ro) : kg.rank(g, q('q') || '', ro).hits;
        return send(res, 200, { query: q('q'), hits: hits.map(h => brief(h.id, h.n, { score: +(h.score || 0).toFixed(2), ...(h.semantic ? { semantic: true } : {}) })) });
      }
      if (p === '/api/recall') {
        const picked = await require('./semantic.js').hybridRecall(kg, g, q('q') || '');
        return send(res, 200, { notes: picked.map(h => brief(h.id, h.n)), text: kg.recallText(picked) });
      }
      if (p === '/api/context') return send(res, 200, { text: kg.contextText(g, 0) });
      let m;
      if ((m = p.match(/^\/api\/node\/([^/]+)$/))) {
        const n = g.nodes[m[1]]; if (!n) return send(res, 404, { error: `no node "${m[1]}"` });
        const withCode = q('code') === '1';
        return send(res, 200, { ...brief(m[1], n), tags: n.tags, body: n.body, created: n.created, updated: n.updated,
          code: (n.code || []).map(c => ({ file: c.file, lang: c.lang, lines: c.lines, source: c.source, snapshot: c.snapshot, ...(withCode ? { text: c.text } : {}) })),
          links: kg.neighbors(g, m[1]).map(x => ({ rel: x.rel, ...brief(x.id, g.nodes[x.id]) })) });
      }
      if ((m = p.match(/^\/api\/code\/([^/]+)\/(.+)$/))) {
        const n = g.nodes[m[1]]; const c = n && (n.code || []).find(x => x.file.toLowerCase() === m[2].toLowerCase());
        return c ? send(res, 200, c.text, 'text/plain; charset=utf-8') : send(res, 404, { error: 'no such node/file' });
      }
      if (p === '/api/categories' || p === '/api/stats' || p === '/api/list') {
        const live = Object.entries(g.nodes).filter(([, n]) => !n.supersededBy);
        if (p === '/api/list') return send(res, 200, live.filter(([, n]) => !q('category') || catOf(n).toLowerCase() === q('category').toLowerCase()).map(([id, n]) => brief(id, n)));
        const cats = {}; for (const [, n] of live) { const c = catOf(n); cats[c] = cats[c] || { nodes: 0, code_files: 0 }; cats[c].nodes++; cats[c].code_files += (n.code || []).length; }
        if (p === '/api/categories') return send(res, 200, cats);
        return send(res, 200, { nodes: live.length, links: g.edges.length, categories: Object.keys(cats).length, code_files: live.reduce((s, [, n]) => s + (n.code || []).length, 0) });
      }
      return send(res, 404, { error: 'not found', see: '/api' });
    }
    if (req.method === 'POST') {
      // a custom header can't be sent cross-site without a CORS preflight we don't grant, so websites can't write here
      if (req.headers['x-kg'] !== '1') return send(res, 403, { error: 'POST needs header "X-KG: 1"' });
      const b = await readBody(req);
      const common = [];
      if (b.summary) common.push('-s', String(b.summary));
      if (b.category) common.push('-c', String(b.category));
      if (b.type) common.push('--type', String(b.type));
      if (b.tags) common.push('-t', [].concat(b.tags).join(','));
      if (b.body != null) common.push('-b', String(b.body));
      if (b.links) common.push('-l', [].concat(b.links).join(','));
      if (p === '/api/add') {
        if (!b.title || !b.summary || !b.category) return send(res, 400, { error: 'need title, summary, category' });
        const r = cli(['add', ...common, ...(b.id ? ['--id', String(b.id)] : []), '--from', 'local-api', '--', String(b.title)]);
        return send(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/update') {
        if (!b.id) return send(res, 400, { error: 'need id' });
        const r = cli(['update', ...common, ...(b.title ? ['--title', String(b.title)] : []), ...(b.append ? ['--append'] : []), '--', String(b.id)]);
        return send(res, r.ok ? 200 : 400, r);
      }
      return send(res, 404, { error: 'not found' });
    }
    send(res, 405, { error: 'method not allowed' });
  } catch (e) { send(res, 500, { error: String(e.message || e) }); }
});
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `port ${port} is already in use (another "recall serve" running?)` : e.message); process.exit(1); });
server.listen(port, '127.0.0.1', () => console.log(`knowledge graph: map http://127.0.0.1:${port}/  ·  API http://127.0.0.1:${port}/api`));

// Shared tool definitions + implementations for the knowledge graph (used by mcp.js and ask.js).
const path = require("path");
const { execFileSync } = require("child_process");
const kg = require("./core.js");
const { BIN } = require("./config.js");

const catOf = n => n.category || 'Uncategorized';
const clip = (s, n) => (s = String(s || '')).length > n ? s.slice(0, n) + '…' : s;
function cli(args) {
  try { return execFileSync(process.execPath, [BIN, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) { throw new Error((e.stderr || e.message || '').trim()); }
}

const TOOLS = [
  { name: 'kg_search', description: 'Search the knowledge graph of things Claude learned in past work (fixes, configs, gotchas, project status, working code). Returns one line per note. Use kg_get for details.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'keywords' }, limit: { type: 'number', description: 'max hits (default 8)' }, category: { type: 'string' } }, required: ['query'] } },
  { name: 'kg_get', description: 'Read one note in full: summary, body, tags, linked notes and its code file names.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, include_code: { type: 'boolean', description: 'also return stored code text (can be long)' } }, required: ['id'] } },
  { name: 'kg_code', description: 'Return one stored working code file from a note.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, file: { type: 'string' } }, required: ['id', 'file'] } },
  { name: 'kg_recall', description: 'Given a user message, return the saved notes that clearly match it (empty if nothing relevant).',
    inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] } },
  { name: 'kg_categories', description: 'List the knowledge graph categories with note counts.', inputSchema: { type: 'object', properties: {} } },
  { name: 'kg_add', description: 'Save a new reusable note (a fix, config, gotcha, decision or how-to). Search first; prefer kg_update if a note already covers it. Never include secrets.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, summary: { type: 'string', description: 'one line' }, category: { type: 'string', description: 'reuse an existing category' },
      body: { type: 'string', description: 'details: steps, commands, why' }, tags: { type: 'string', description: 'comma separated' },
      type: { type: 'string', enum: ['source', 'concept', 'technique', 'pitfall', 'reference', 'insight', 'howto', 'snippet', 'note'] }, links: { type: 'string', description: 'comma-separated related note ids' } },
      required: ['title', 'summary', 'category'] } },
  { name: 'kg_update', description: 'Add detail to an existing note (appends with a date by default) or fix its summary.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, body: { type: 'string' }, summary: { type: 'string' }, replace_body: { type: 'boolean', description: 'replace instead of append' } }, required: ['id'] } },
  { name: 'kg_link', description: 'Link two related notes so finding one surfaces the other.',
    inputSchema: { type: 'object', properties: { from: { type: 'string', description: 'note id' }, to: { type: 'string', description: 'note id' }, relation: { type: 'string', description: 'e.g. related, depends-on, fixes (default related)' } }, required: ['from', 'to'] } },
  { name: 'kg_supersede', description: 'Mark an outdated note as replaced by a newer one. The old note is kept for history but hidden from search and recall. Use when knowledge changed, instead of deleting.',
    inputSchema: { type: 'object', properties: { old_id: { type: 'string' }, new_id: { type: 'string' }, reason: { type: 'string', description: 'why it changed' } }, required: ['old_id', 'new_id'] } },
];

// MCP tool annotations: tell clients which tools only read (safe to auto-approve) and which write.
const ANNOTATIONS = {
  kg_search: { title: 'Search memory', readOnlyHint: true },
  kg_get: { title: 'Read a note', readOnlyHint: true },
  kg_code: { title: 'Read stored code', readOnlyHint: true },
  kg_recall: { title: 'Recall notes for a request', readOnlyHint: true },
  kg_categories: { title: 'List categories', readOnlyHint: true },
  kg_add: { title: 'Save a note', readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  kg_update: { title: 'Update a note', readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  kg_link: { title: 'Link notes', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  kg_supersede: { title: 'Supersede a note', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};
for (const t of TOOLS) { t.title = ANNOTATIONS[t.name].title; t.annotations = { ...ANNOTATIONS[t.name], openWorldHint: false }; }

async function call(name, a = {}) {
  const sem = require('./semantic.js');
  const g = kg.load();
  switch (name) {
    case 'kg_search': {
      const opts = { limit: Math.min(+a.limit || 8, 30), category: a.category };
      const hits = sem.conf().enabled ? await sem.hybridRank(kg, g, a.query || '', opts) : kg.rank(g, a.query || '', opts).hits;
      return hits.length ? hits.map(h => `${h.id} | ${catOf(h.n)} › ${h.n.title} — ${h.n.summary}${(h.n.code || []).length ? ` {code: ${h.n.code.map(c => c.file).join(', ')}}` : ''}`).join('\n') : 'No matches.';
    }
    case 'kg_get': {
      const n = g.nodes[a.id]; if (!n) throw new Error(`no note "${a.id}" — use kg_search`);
      const links = kg.neighbors(g, a.id).map(x => `- ${x.id} (${x.rel}): ${g.nodes[x.id].title}`).join('\n');
      const code = (n.code || []).map(c => a.include_code ? `\n--- ${c.file} (${c.lang}) ---\n${c.text}` : `- ${c.file} (${c.lang}, ${c.lines} lines) — get with kg_code`).join('\n');
      return `# ${n.title}\nid: ${a.id} · ${catOf(n)} · ${n.type} · updated ${n.updated}${n.supersededBy ? ` · SUPERSEDED by ${n.supersededBy}` : ''}\n` +
        `tags: ${(n.tags || []).join(', ')}\nsummary: ${n.summary}\n\n${n.body || ''}` + (code ? `\n\ncode:\n${code}` : '') + (links ? `\n\nlinked notes:\n${links}` : '');
    }
    case 'kg_code': {
      const n = g.nodes[a.id]; const c = n && (n.code || []).find(x => x.file.toLowerCase() === String(a.file).toLowerCase());
      if (!c) throw new Error('no such note/file'); return c.text;
    }
    case 'kg_recall': return kg.recallText(await sem.hybridRecall(kg, g, a.prompt || '')) || 'Nothing relevant saved.';
    case 'kg_categories': {
      const c = {}; for (const n of Object.values(g.nodes)) if (!n.supersededBy) c[catOf(n)] = (c[catOf(n)] || 0) + 1;
      return Object.entries(c).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k}: ${v}`).join('\n');
    }
    case 'kg_add': {
      const args = ['add', '-s', String(a.summary), '-c', String(a.category), '--from', 'mcp'];
      if (a.body) args.push('-b', String(a.body)); if (a.tags) args.push('-t', String(a.tags)); if (a.type) args.push('--type', String(a.type)); if (a.links) args.push('-l', String(a.links));
      return cli([...args, '--', String(a.title)]); // after "--" the title can never be read as a flag
    }
    case 'kg_update': {
      const args = ['update'];
      if (a.summary) args.push('-s', String(a.summary)); if (a.body) args.push('-b', String(a.body)); if (a.body && !a.replace_body) args.push('--append');
      return cli([...args, '--', String(a.id)]);
    }
    case 'kg_link': return cli(['link', '--', String(a.from), String(a.to), ...(a.relation ? [String(a.relation)] : [])]);
    case 'kg_supersede': return cli(['supersede', '--', String(a.old_id), String(a.new_id), ...(a.reason ? [String(a.reason)] : [])]);
    default: throw new Error(`unknown tool ${name}`);
  }
}

module.exports = { TOOLS, call, READ_ONLY: ["kg_search", "kg_get", "kg_code", "kg_recall", "kg_categories"] };

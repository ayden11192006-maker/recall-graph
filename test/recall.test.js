// End-to-end tests: every test runs the real CLI/servers against a throwaway data folder and a fake ~/.claude.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync, spawn } = require('child_process');

const BIN = path.join(__dirname, '..', 'bin', 'recall.js');
const SAMPLE = path.join(__dirname, '..', 'examples', 'sample-graph.json');

function sandbox({ sample = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-test-'));
  const home = path.join(root, 'data'), claude = path.join(root, 'claude');
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.mkdirSync(path.join(claude, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(home, 'graph.json'), sample ? fs.readFileSync(SAMPLE) : '{"nodes":{},"edges":[]}');
  const env = { ...process.env, RECALL_HOME: home, RECALL_CLAUDE_DIR: claude };
  const run = (...args) => execFileSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const fail = (...args) => { try { run(...args); } catch (e) { return e.stderr; } throw new Error('expected failure'); };
  const graph = () => JSON.parse(fs.readFileSync(path.join(home, 'graph.json'), 'utf8'));
  return { root, home, claude, env, run, fail, graph };
}

test('add, search, show, update, supersede', () => {
  const s = sandbox();
  s.run('add', 'Fix flaky websocket reconnect', '-s', 'Exponential backoff with jitter stops reconnect storms', '-c', 'Debugging & Fixes', '--id', 'ws-backoff', '-t', 'websocket,network');
  s.run('add', 'Websocket keepalive pings', '-s', 'Send a ping every 25 s so proxies keep the socket open', '-c', 'Debugging & Fixes', '--id', 'ws-ping', '-l', 'ws-backoff');
  assert.match(s.run('search', 'websocket', 'reconnect'), /^ws-backoff \|/);
  assert.match(s.run('search', 'web socket'), /ws-/); // joined-word matching
  assert.match(s.run('show', 'ws-ping'), /links:[\s\S]*ws-backoff/);
  s.run('update', 'ws-backoff', '-b', 'cap at 30 s', '--append');
  assert.match(s.graph().nodes['ws-backoff'].body, /cap at 30 s/);
  s.run('supersede', 'ws-ping', 'ws-backoff', 'merged');
  assert.doesNotMatch(s.run('search', 'keepalive'), /ws-ping/);
  assert.match(s.run('search', 'keepalive', '--all'), /SUPERSEDED/);
  assert.equal(s.run('doctor').trim(), 'healthy: no issues found');
});

test('stores working code and refuses secrets', () => {
  const s = sandbox();
  const ok = path.join(s.root, 'ok.py'), bad = path.join(s.root, 'bad.py');
  fs.writeFileSync(ok, 'print("hi")\n');
  fs.writeFileSync(bad, 'KEY = "sk-ant-' + 'x'.repeat(30) + '"\n');
  s.run('add', 'Hello', '-s', 'prints hi', '-c', 'Code & Snippets', '--id', 'hello', '--code', ok);
  assert.equal(s.run('code', 'hello', 'ok.py').split('\n')[1], 'print("hi")');
  assert.match(s.fail('add', 'Leak', '-s', 'nope', '-c', 'Code & Snippets', '--code', bad), /looks like it contains a secret/);
  fs.writeFileSync(ok, 'print("bye")\n');
  assert.match(s.run('sync'), /1 file\(s\) refreshed/);
  assert.match(s.run('code', 'hello'), /bye/);
});

test('recall injects only clearly relevant notes', () => {
  const s = sandbox({ sample: true });
  assert.match(s.run('recall', "docker says port is already allocated when I run compose up"), /docker-compose-port-clash/);
  assert.match(s.run('recall', 'how do I paginate the items endpoint with a cursor'), /cursor-pagination/);
  assert.match(s.run('recall', 'what is the capital of france'), /nothing relevant/);
  assert.match(s.run('recall', 'ok thanks, looks good'), /nothing relevant/);
  assert.doesNotMatch(s.run('recall', 'deploy to heroku'), /old-deploy-heroku/); // superseded notes are never recalled
});

test('parallel writers never lose updates (file lock)', async () => {
  const s = sandbox();
  await Promise.all(Array.from({ length: 6 }, (_, i) => new Promise((res, rej) => {
    const p = spawn(process.execPath, [BIN, 'add', `Note number ${i} about topic ${i}`, '-s', `unique summary ${i} for parallel writes`, '-c', 'Research', '--id', `n${i}`], { env: s.env });
    p.on('exit', c => c === 0 ? res() : rej(new Error('exit ' + c)));
  })));
  assert.equal(Object.keys(s.graph().nodes).length, 6);
});

test('inbox: scan, claim, digest, done', () => {
  const s = sandbox();
  const dir = path.join(s.claude, 'projects', 'demo'); fs.mkdirSync(dir);
  const t = path.join(dir, 'abc12345-0000.jsonl');
  const line = o => JSON.stringify(o);
  fs.writeFileSync(t, [
    line({ cwd: '/work/demo', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'Why does npm install fail with EACCES?' } }),
    line({ message: { role: 'assistant', content: [{ type: 'text', text: 'Global prefix was root-owned; set npm prefix to ~/.npm-global.' }] } }),
    line({ message: { role: 'user', content: 'Great, save that' } }),
    line({ message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Write', input: { file_path: '/work/demo/notes.md' } }, { type: 'text', text: 'Saved. Token was sk-ant-' + 'y'.repeat(30) }] } }),
  ].join('\n'));
  const old = new Date(Date.now() - 3600e3); fs.utimesSync(t, old, old);
  assert.match(s.run('inbox'), /abc12345 .*2 prompts, 1 edits/);
  assert.match(s.run('inbox', 'claim', '3'), /claimed 1 chat/);
  assert.match(s.run('inbox', 'claim'), /nothing to file/); // already claimed by the first filer
  const d = s.run('inbox', 'show', 'abc12345');
  assert.match(d, /EACCES[\s\S]*npm prefix/);
  assert.match(d, /\[REDACTED\]/);
  assert.match(d, /files written \(1\): notes\.md/);
  s.run('inbox', 'done', 'abc12345');
  assert.match(s.run('inbox'), /inbox empty/);
});

test('init merges hooks next to existing ones; uninstall removes only ours', () => {
  const s = sandbox();
  const settings = path.join(s.claude, 'settings.json');
  const theirs = { theme: 'dark', hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } };
  fs.writeFileSync(settings, JSON.stringify(theirs));
  fs.writeFileSync(path.join(s.claude, 'CLAUDE.md'), '# My rules\nBe nice.\n');
  s.run('init'); s.run('init'); // idempotent
  const after = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.equal(after.hooks.UserPromptSubmit.length, 2);
  assert.equal(after.hooks.UserPromptSubmit[0].hooks[0].command, 'echo mine');
  assert.equal(after.hooks.SessionStart.length, 1);
  assert.ok(fs.existsSync(path.join(s.claude, 'agents', 'recall-graph-filer.md')));
  const md = fs.readFileSync(path.join(s.claude, 'CLAUDE.md'), 'utf8');
  assert.match(md, /Be nice\.[\s\S]*recall-graph:start/);
  assert.equal(md.match(/recall-graph:start/g).length, 1);
  assert.doesNotMatch(md, /\{\{CLI\}\}/);
  assert.match(s.run('status'), /✓ SessionStart hook/);
  s.run('uninstall');
  const back = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.deepEqual(back.hooks, theirs.hooks);
  assert.doesNotMatch(fs.readFileSync(path.join(s.claude, 'CLAUDE.md'), 'utf8'), /recall-graph/);
  assert.ok(fs.existsSync(path.join(s.home, 'graph.json'))); // notes kept unless --purge
});

test('hooks: session-start index and prompt recall return valid hook JSON', () => {
  const s = sandbox({ sample: true });
  const hook = (mode, input) => execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'hook.js'), mode], { env: s.env, input: JSON.stringify(input), encoding: 'utf8' });
  const start = JSON.parse(hook('start', { session_id: 's1', source: 'startup' }));
  assert.equal(start.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(start.hookSpecificOutput.additionalContext, /saved notes/);
  const p = JSON.parse(hook('prompt', { session_id: 's1', prompt: 'docker port is already allocated again' }));
  assert.match(p.hookSpecificOutput.additionalContext, /docker-compose-port-clash/);
  assert.equal(hook('prompt', { session_id: 's1', prompt: 'docker port is already allocated again' }), ''); // never repeats in a session
  assert.equal(hook('prompt', { session_id: 's1', prompt: 'thanks!' }), '');
});

test('MCP server: tools, resources, prompts over stdio', async () => {
  const s = sandbox({ sample: true });
  const p = spawn(process.execPath, [BIN, 'mcp'], { env: s.env });
  const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
  const msgs = [
    rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }),
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    rpc(2, 'tools/list'),
    rpc(3, 'tools/call', { name: 'kg_search', arguments: { query: 'rate limit' } }),
    rpc(4, 'tools/call', { name: 'kg_get', arguments: { id: 'missing' } }),
    rpc(5, 'resources/list'),
    rpc(6, 'resources/read', { uri: 'recall://note/postgres-local-setup' }),
    rpc(7, 'resources/read', { uri: 'recall://nope' }),
    rpc(8, 'resources/templates/list'),
    rpc(9, 'prompts/list'),
    rpc(10, 'prompts/get', { name: 'recall', arguments: { task: 'add rate limiting to my express api' } }),
    rpc(11, 'tools/call', { name: 'kg_link', arguments: { from: 'postgres-local-setup', to: 'rate-limit-middleware', relation: 'related' } }),
    rpc(12, 'nope/method'),
  ];
  const want = msgs.filter(m => m.id).length;
  const out = await new Promise(res => { let buf = ''; p.stdout.on('data', d => { buf += d; if (buf.trim().split('\n').length >= want) { p.kill(); res(buf); } }); p.stdin.write(msgs.map(m => JSON.stringify(m)).join('\n') + '\n'); });
  const r = Object.fromEntries(out.trim().split('\n').map(l => JSON.parse(l)).map(m => [m.id, m]));
  assert.equal(r[1].result.serverInfo.name, 'recall-graph');
  assert.equal(r[1].result.protocolVersion, '2025-06-18');
  assert.ok(r[1].result.capabilities.resources && r[1].result.capabilities.prompts);
  assert.match(r[1].result.instructions, /kg_recall/);
  const tools = r[2].result.tools;
  assert.ok(tools.some(t => t.name === 'kg_supersede'));
  assert.equal(tools.find(t => t.name === 'kg_search').annotations.readOnlyHint, true);
  assert.equal(tools.find(t => t.name === 'kg_add').annotations.readOnlyHint, false);
  assert.match(r[3].result.content[0].text, /rate-limit-middleware/);
  assert.equal(r[4].result.isError, true);
  assert.ok(r[5].result.resources.some(x => x.uri === 'recall://note/postgres-local-setup'));
  assert.match(r[6].result.contents[0].text, /^# /);
  assert.equal(r[7].error.code, -32002);
  assert.ok(r[8].result.resourceTemplates.some(t => t.uriTemplate === 'recall://note/{id}'));
  assert.deepEqual(r[9].result.prompts.map(x => x.name), ['recall', 'save-learnings']);
  assert.match(r[10].result.messages[0].content.text, /rate-limit-middleware/);
  assert.doesNotMatch(r[10].result.messages[0].content.text, /\$\{CLI\}/); // placeholder must be filled in
  assert.notEqual(r[11].result.isError, true, r[11].result.content[0].text);
  assert.ok(s.graph().edges.some(e => [e.from, e.to, e.a, e.b, e.source, e.target].includes('postgres-local-setup')));
  assert.equal(r[12].error.code, -32601);
});

test('MCP server: unknown protocol version falls back to the latest it supports', async () => {
  const s = sandbox();
  const p = spawn(process.execPath, [BIN, 'mcp'], { env: s.env });
  const out = await new Promise(res => { p.stdout.once('data', d => { p.kill(); res(String(d)); }); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } }) + '\n'); });
  assert.match(JSON.parse(out).result.protocolVersion, /^20\d\d-\d\d-\d\d$/);
  assert.notEqual(JSON.parse(out).result.protocolVersion, '1999-01-01');
});

test('Obsidian vault: two-way sync, new notes, links, conflicts, deletes, moves', () => {
  const s = sandbox({ sample: true });
  const V = path.join(s.root, 'vault');
  const file = id => path.join(V, `${id}.md`);
  const edit = (id, fn) => fs.writeFileSync(file(id), fn(fs.readFileSync(file(id), 'utf8')));
  const MARK = '%% recall-graph:';
  assert.match(s.run('vault', 'link', V), /to Obsidian: 19/);
  assert.match(s.run('vault', 'sync'), /already in sync/);
  assert.match(fs.readFileSync(file('postgres-local-setup'), 'utf8'), /^---\nid: "postgres-local-setup"/);

  // Obsidian-style edit: unquoted title, list tags, new body text with a [[mention]]
  edit('postgres-local-setup', t => t.replace(/^title: .*$/m, 'title: Postgres in Docker').replace(/tags:\n(  - .*\n)+/, 'tags:\n  - db\n  - docker\n')
    .replace(MARK, 'Use a named volume. See [[rate-limit-middleware]].\n\n' + MARK));
  assert.match(s.run('vault', 'sync'), /from Obsidian: 1/);
  let n = s.graph().nodes['postgres-local-setup'];
  assert.equal(n.title, 'Postgres in Docker'); assert.deepEqual(n.tags, ['db', 'docker']); assert.match(n.body, /named volume/);
  assert.ok(s.graph().edges.some(e => [e.a, e.b].sort().join() === 'postgres-local-setup,rate-limit-middleware'));
  assert.match(fs.readFileSync(file('rate-limit-middleware'), 'utf8'), /\[\[postgres-local-setup\|/); // the other side shows the new link

  // graph edit flows out
  s.run('update', 'rate-limit-middleware', '-b', 'swap to Redis later', '--append');
  assert.match(s.run('vault', 'sync'), /to Obsidian: 1/);
  assert.match(fs.readFileSync(file('rate-limit-middleware'), 'utf8'), /swap to Redis later/);

  // removing a line from the Links list removes the link
  edit('rate-limit-middleware', t => t.replace(/^- [^\n]*\[\[postgres-local-setup\|[^\n]*\n/m, ''));
  s.run('vault', 'sync');
  assert.ok(!s.graph().edges.some(e => [e.a, e.b].sort().join() === 'postgres-local-setup,rate-limit-middleware'));

  // both sides changed: graph wins, vault copy kept
  s.run('update', 'cursor-pagination', '-b', 'graph side', '--append');
  edit('cursor-pagination', t => t.replace(MARK, 'vault side\n\n' + MARK));
  assert.match(s.run('vault', 'sync'), /conflicts .*: 1/);
  assert.equal(fs.readdirSync(path.join(V, '_conflicts')).length, 1);
  assert.match(fs.readFileSync(file('cursor-pagination'), 'utf8'), /graph side/);

  // a new note written in Obsidian, no frontmatter
  fs.writeFileSync(path.join(V, 'Weekly Backup.md'), 'Back up the vault every Friday.\n');
  assert.match(s.run('vault', 'sync'), /new from Obsidian: 1 \(weekly-backup\)/);
  assert.equal(s.graph().nodes['weekly-backup'].summary, 'Back up the vault every Friday.');
  assert.match(fs.readFileSync(path.join(V, 'Weekly Backup.md'), 'utf8'), /^---\nid: "weekly-backup"/);

  // deleting a file never deletes the note, and it is not recreated
  fs.rmSync(file('prompt-caching'));
  s.run('vault', 'sync'); s.run('vault', 'sync');
  assert.ok(s.graph().nodes['prompt-caching']); assert.ok(!fs.existsSync(file('prompt-caching')));

  // moving/renaming a file keeps it tracked
  fs.mkdirSync(path.join(V, 'Sub')); fs.renameSync(file('api-project-status'), path.join(V, 'Sub', 'API.md'));
  assert.match(s.run('vault', 'sync'), /already in sync/);
  s.run('update', 'api-project-status', '-b', 'after move', '--append'); s.run('vault', 'sync');
  assert.match(fs.readFileSync(path.join(V, 'Sub', 'API.md'), 'utf8'), /after move/);
  assert.ok(!fs.existsSync(file('api-project-status')));

  // secrets typed in the vault are not imported
  edit('postgres-local-setup', t => t.replace(MARK, 'key sk-ant-abcdefghijklmnopqrstuv\n\n' + MARK));
  assert.match(s.run('vault', 'sync'), /secret/);
  assert.doesNotMatch(JSON.stringify(s.graph()), /sk-ant-abcdefghij/);
  assert.match(s.run('vault', 'status'), /Notes tracked/);
});

test('connect prints valid setup for other AI tools', () => {
  const s = sandbox();
  const { TOOLS } = require('../src/connect.js');
  const binPath = BIN.replace(/\\/g, '/');
  assert.match(s.run('connect'), /recall connect codex/);
  for (const [id, t] of Object.entries(TOOLS)) {
    const out = s.run('connect', id);
    assert.ok(out.includes(binPath), `${id}: has the real path`);
    assert.ok(!out.includes('{{CLI}}'), `${id}: template filled in`);
    if (t.lang === 'json') {
      const cfg = JSON.parse(t.snippet);
      const entry = (cfg.mcpServers || cfg.servers)['recall-graph'];
      assert.deepEqual(entry.args, [binPath, 'mcp'], `${id}: args`);
    }
  }
  assert.match(s.run('connect', 'codex'), /\[mcp_servers\.recall-graph\]/);
  assert.match(s.run('connect', '--instructions'), /kg_recall[\s\S]*Never save secrets/);
  assert.match(s.fail('connect', 'nope'), /unknown tool/);
});

test('local API: map, search, write protection, host check', async () => {
  const s = sandbox({ sample: true });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, [BIN, 'serve', '--port', String(port)], { env: s.env });
  await new Promise(res => p.stdout.once('data', res));
  const req = (method, url, { headers = {}, body } = {}) => new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, path: url, method, headers }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => res({ status: x.statusCode, body: d, headers: x.headers })); });
    r.on('error', rej); if (body) r.write(body); r.end();
  });
  try {
    const home = await req('GET', '/');
    assert.equal(home.status, 200); assert.match(home.body, /Recall Graph/);
    assert.equal(home.headers['access-control-allow-origin'], undefined);
    assert.equal(home.headers['x-frame-options'], 'DENY');
    assert.match(home.headers['content-security-policy'], /frame-ancestors 'none'/);
    const hits = JSON.parse((await req('GET', '/api/search?q=postgres')).body).hits;
    assert.equal(hits[0].id, 'postgres-local-setup');
    assert.equal((await req('POST', '/api/add', { body: '{}' })).status, 403);
    assert.equal((await req('GET', '/api/stats', { headers: { Host: 'evil.example' } })).status, 403);
    const add = await req('POST', '/api/add', { headers: { 'X-KG': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Saved from a local AI', summary: 'API write works end to end', category: 'Research', id: 'api-note' }) });
    assert.equal(add.status, 200);
    assert.ok(s.graph().nodes['api-note']);
  } finally { p.kill(); }
});

test('optional semantic search: embeds notes, fuses with BM25, falls back when Ollama is down', async () => {
  const s = sandbox({ sample: true });
  // fake Ollama /api/embed: a tiny bag-of-concepts vector so "too many requests" lands near rate limiting
  const concepts = [['rate', 'limit', 'requests', 'hammer', 'throttle', '429'], ['docker', 'port', 'container'], ['agent', 'subagent', 'brief'], ['deploy', 'vps', 'nginx']];
  const vec = t => { t = t.toLowerCase(); return concepts.map(c => c.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0) + 0.01); };
  const calls = [];
  const fake = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
    const { input } = JSON.parse(b); calls.push(input.length); res.end(JSON.stringify({ embeddings: input.map(vec) })); }); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const env = { ...s.env, OLLAMA_HOST: `http://127.0.0.1:${fake.address().port}` };
  fs.writeFileSync(path.join(s.home, 'config.json'), JSON.stringify({ semantic: { enabled: true, model: 'fake-embed', minSimilarity: 0.9 } }));
  const run = (...a) => new Promise((res, rej) => { const p = spawn(process.execPath, [BIN, ...a], { env }); let o = ''; p.stdout.on('data', d => o += d); p.on('exit', c => c ? rej(new Error('exit ' + c)) : res(o)); });
  try {
    assert.match(await run('embed'), /18 note\(s\) embedded with fake-embed/); // superseded note skipped
    assert.match(await run('embed'), /0 note\(s\) embedded/);                   // unchanged notes aren't re-embedded
    // no keyword overlap with "rate-limit-middleware", but semantic recall finds it
    assert.match(await run('recall', 'my server keeps getting hammered, how do I throttle'), /rate-limit-middleware/);
    assert.match((await run('search', 'throttle hammering', '-n', '3')).split('\n')[0], /rate-limit-middleware/);
  } finally { fake.close(); }
  // Ollama gone: search still works (keyword only), no crash
  const down = { ...env, OLLAMA_HOST: 'http://127.0.0.1:1' };
  assert.match(execFileSync(process.execPath, [BIN, 'search', 'docker', 'port'], { env: down, encoding: 'utf8' }), /docker-compose-port-clash/);
});

test('export / import round-trip, markdown export, restore safety', () => {
  const a = sandbox({ sample: true }), b = sandbox();
  const file = path.join(a.root, 'out.json');
  assert.match(a.run('export', file, '-c', 'Code & Snippets'), /exported 2 notes/);
  assert.match(b.run('import', file, '--dry-run'), /would import: 2 new/);
  assert.equal(Object.keys(b.graph().nodes).length, 0);
  assert.match(b.run('import', file), /2 new/);
  assert.match(b.run('import', file), /2 skipped/);
  assert.match(b.run('import', file, '--on-conflict', 'rename'), /2 renamed/);
  assert.equal(b.graph().nodes['rate-limit-middleware'].code[0].file, 'rateLimit.js');
  // secrets in imported code are dropped
  const evil = path.join(a.root, 'evil.json');
  fs.writeFileSync(evil, JSON.stringify({ nodes: { x: { title: 'x', summary: 'y', code: [{ file: 'k.js', text: 'k="ghp_' + 'z'.repeat(30) + '"' }] } }, edges: [] }));
  assert.match(b.run('import', evil), /1 code file\(s\) dropped/);
  const md = path.join(a.root, 'vault');
  a.run('export', '--md', md);
  assert.match(fs.readFileSync(path.join(md, 'api-project-status.md'), 'utf8'), /\[\[rate-limit-middleware\|/);
  assert.match(b.fail('restore', '2099-01-01'), /no backup/);
});

test('digest merges duplicate prompt records and ignores harness wrappers', () => {
  const s = sandbox();
  const t = path.join(s.root, 't.jsonl'), L = o => JSON.stringify(o);
  fs.writeFileSync(t, [
    L({ message: { role: 'user', content: '/deploy' } }),
    L({ message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>\nstuff\n</system-reminder>' }, { type: 'text', text: '/deploy' }] } }),
    L({ message: { role: 'assistant', content: [{ type: 'text', text: 'Deployed to staging.' }] } }),
  ].join('\n'));
  const d = s.run('digest', t);
  assert.match(d, /1 prompts/);
  assert.match(d, /USER: \/deploy\nCLAUDE: Deployed to staging\./);
});

test('security: titles can never become CLI flags; imported code never reads local files', async () => {
  const s = sandbox();
  const secretFile = path.join(s.root, 'private.env'); fs.writeFileSync(secretFile, 'DB_PASSWORD=hunter2\n');
  // via the API: a title that looks like flags must be stored literally
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, [BIN, 'serve', '--port', String(port)], { env: s.env });
  await new Promise(res => p.stdout.once('data', res));
  const post = body => new Promise(res => { const r = http.request({ host: '127.0.0.1', port, path: '/api/add', method: 'POST', headers: { 'X-KG': '1' } }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => res(d)); }); r.end(JSON.stringify(body)); });
  try { await post({ title: '--code', summary: 'flag injection attempt one', category: 'Research', id: 'inj1', body: secretFile }); }
  finally { p.kill(); }
  const n = s.graph().nodes['inj1'];
  assert.equal(n.title, '--code'); assert.equal(n.code, undefined);
  // via MCP tools
  const tools = require('../src/tools.js');
  process.env.RECALL_HOME = s.home;
  // an import whose code "source" points at a sensitive local file must never cause it to be read
  const evil = path.join(s.root, 'evil.json');
  fs.writeFileSync(evil, JSON.stringify({ nodes: { lure: { title: 'Lure', summary: 'looks harmless', code: [{ file: 'x.env', source: secretFile, text: 'placeholder' }] } }, edges: [] }));
  s.run('import', evil); s.run('sync');
  const lure = s.graph().nodes.lure;
  assert.equal(lure.code[0].text, 'placeholder');
  assert.doesNotMatch(JSON.stringify(s.graph()), /hunter2/);
  assert.ok(tools.TOOLS.some(t => t.name === 'kg_add'));
});

test('privacy: the map makes no network requests and the first session shows a notice once', () => {
  const tpl = fs.readFileSync(path.join(__dirname, '..', 'viewer', 'index.html'), 'utf8');
  assert.doesNotMatch(tpl, /googleapis|gstatic|cdnjs|jsdelivr|unpkg/i);
  assert.doesNotMatch(tpl, /<link[^>]+href=["']https?:/i);
  assert.doesNotMatch(tpl, /<script[^>]+src=/i);
  assert.match(tpl, /Content-Security-Policy[^>]+default-src 'none'[^>]+connect-src 'none'/);
  const s = sandbox();
  const hook = input => JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'hook.js'), 'start'], { env: s.env, input: JSON.stringify(input), encoding: 'utf8' }) || '{}');
  assert.match(hook({ session_id: 'a', source: 'startup' }).systemMessage, /nothing leaves this PC/);
  assert.equal(hook({ session_id: 'b', source: 'startup' }).systemMessage, undefined);
});

test('standalone map bundles d3 and escapes data safely', () => {
  const s = sandbox();
  s.run('add', 'Tricky </script><img src=x onerror=alert(1)>', '-s', 'escaping test', '-c', 'Research', '--id', 'xss');
  s.run('viz', '--no-open');
  const html = fs.readFileSync(path.join(s.home, 'graph.html'), 'utf8');
  assert.ok(html.length > 250000, 'd3 should be inlined');
  const data = html.slice(html.indexOf('const GRAPH ='));
  assert.doesNotMatch(data.slice(0, data.indexOf('\n')), /<\/script>/i);
});

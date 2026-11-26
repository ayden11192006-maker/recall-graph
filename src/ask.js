#!/usr/bin/env node
// Ask your local Ollama model a question, answered with the knowledge graph.
//   recall ask "how do I connect blender to claude?"            (default model qwen3:8b)
//   recall ask --model llama3.1 "..."     --no-tools   --show-context
//   echo "question" | recall ask -
// How: the best-matching notes are pre-loaded into the prompt; the model can also call kg_search / kg_get / kg_code itself
// (Ollama tool calling) for up to 4 rounds. Everything stays on this PC.
const fs = require('fs');
const kg = require('./core.js');
const { config } = require('./config.js');
const { TOOLS, call, READ_ONLY } = require('./tools.js');

const argv = process.argv.slice(process.argv[2] === 'ask' ? 3 : 2);
const flag = f => { const i = argv.indexOf(f); if (i < 0) return false; argv.splice(i, 1); return true; };
const val = f => { const i = argv.indexOf(f); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const model = val('--model') || process.env.RECALL_OLLAMA_MODEL || config().ollama.model;
const host = (process.env.OLLAMA_HOST || config().ollama.host).replace(/\/$/, '');
const noTools = flag('--no-tools'), showContext = flag('--show-context');
let question = argv.join(' ').trim();
if (question === '-' || !question) { try { question = fs.readFileSync(0, 'utf8').trim(); } catch {} }
if (!question) { console.error('usage: recall ask "your question" [--model qwen3:8b] [--no-tools] [--show-context]'); process.exit(1); }

const clip = (s, n) => (s = String(s || '')).length > n ? s.slice(0, n) + '…' : s;
const g = kg.load();
// pre-load: top notes for the question (looser than Claude's hook, since this is an explicit question)
const { hits } = kg.rank(g, question, { limit: 4 });
const top = hits[0] ? hits[0].score : 0;
const pre = hits.filter(h => h.score >= Math.max(1.5, top * 0.35));
const notes = pre.map(h => `### ${h.id} — ${h.n.title} (${h.n.category})\n${h.n.summary}\n${clip(h.n.body, 1500)}${(h.n.code || []).length ? `\n[code files: ${h.n.code.map(c => c.file).join(', ')} — use kg_code to read]` : ''}`).join('\n\n');
const system = `You are a helpful local assistant. You have a personal knowledge graph of things learned in past work (fixes, configs, gotchas, project status, working code).
Use the notes below when they're relevant and say which note ids you used. If they don't cover the question, you may call kg_search / kg_get / kg_code${noTools ? ' (disabled now)' : ''}, otherwise answer from general knowledge and say so. Be concise. Never invent file paths or commands that aren't in the notes.

# Notes that matched the question
${notes || '(none matched)'}`;
if (showContext) console.error(system + '\n---');

async function chat(messages) {
  const body = { model, messages, stream: false, think: false, options: { num_ctx: 16384, temperature: 0.3 } };
  if (!noTools) body.tools = TOOLS.filter(t => READ_ONLY.includes(t.name)).map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  const r = await fetch(`${host}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Ollama ${r.status}: ${await r.text()}`);
  return (await r.json()).message;
}

(async () => {
  const messages = [{ role: 'system', content: system }, { role: 'user', content: question }];
  const used = new Set(pre.map(h => h.id));
  for (let round = 0; round < 5; round++) {
    let msg;
    try { msg = await chat(messages); }
    catch (e) {
      if (/ECONNREFUSED|fetch failed/.test(String(e.cause || e))) { console.error(`Can't reach Ollama at ${host}. Is it running? (try: ollama serve)`); process.exit(2); }
      if (!noTools && /does not support tools/i.test(String(e.message))) { console.error(`(${model} can't call tools; answering from pre-loaded notes only)`); process.argv.push('--no-tools'); return main2(messages); }
      throw e;
    }
    messages.push(msg);
    const calls = msg.tool_calls || [];
    if (!calls.length || round === 4) {
      console.log(String(msg.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim());
      if (used.size) console.error(`\n(notes available: ${[...used].join(', ')})`);
      return;
    }
    for (const c of calls) {
      const name = c.function && c.function.name; let args = c.function && c.function.arguments;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
      let out;
      try { out = READ_ONLY.includes(name) ? await call(name, args || {}) : 'not allowed'; } catch (e) { out = 'error: ' + e.message; }
      if (args && args.id) used.add(args.id);
      console.error(`· ${name}(${JSON.stringify(args)})`);
      messages.push({ role: 'tool', tool_name: name, content: clip(out, 8000) });
    }
  }
})().catch(e => { console.error(String(e.message || e)); process.exit(1); });

async function main2(messages) {
  const r = await fetch(`${host}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: false, think: false, options: { num_ctx: 16384, temperature: 0.3 } }) });
  const m = (await r.json()).message || {};
  console.log(String(m.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim());
}

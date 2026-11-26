#!/usr/bin/env node
// MCP server (stdio) for the knowledge graph, so any MCP-capable app can use it:
// LM Studio, Open WebUI (via mcpo), Continue, AnythingLLM, Claude Desktop, other Claude Code sessions...
//   command: node   args: ["<install dir>/bin/recall.js", "mcp"]   (or: recall mcp)
// No dependencies. Protocol: JSON-RPC 2.0, one message per line on stdin/stdout. Logs go to stderr.
const readline = require('readline');

const { TOOLS, call } = require("./tools.js");
const clip = (s, n) => (s = String(s || "")).length > n ? s.slice(0, n) + "…" : s;

function reply(id, result, error) { process.stdout.write(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }) + '\n'); }
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return reply(null, null, { code: -32700, message: 'parse error' }); }
  const { id, method, params = {} } = msg;
  if (id === undefined || id === null) return; // notification (e.g. notifications/initialized)
  try {
    if (method === 'initialize') return reply(id, { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} },
      serverInfo: { name: 'recall-graph', version: require('../package.json').version },
      instructions: 'Personal knowledge graph of what Claude learned in past work. Search it before re-researching; save reusable findings with kg_add/kg_update.' });
    if (method === 'ping') return reply(id, {});
    if (method === 'tools/list') return reply(id, { tools: TOOLS });
    if (method === 'tools/call') {
      return Promise.resolve().then(() => call(params.name, params.arguments || {}))
        .then(t => reply(id, { content: [{ type: 'text', text: clip(t, 60000) }] }))
        .catch(e => reply(id, { content: [{ type: 'text', text: String(e.message || e) }], isError: true }));
    }
    if (method === 'resources/list') return reply(id, { resources: [] });
    if (method === 'prompts/list') return reply(id, { prompts: [] });
    reply(id, null, { code: -32601, message: `method not found: ${method}` });
  } catch (e) { reply(id, null, { code: -32603, message: String(e.message || e) }); }
});
process.stderr.write('recall-graph MCP server ready (stdio)\n');

const fs = require('fs');
const path = require('path');
const E = require('../public/lib/engine.js');
const C = require('../public/lib/copilot.js');

let BASE = null;
function loadBase() {
  if (BASE) return BASE;
  for (const p of [path.join(process.cwd(), 'public', 'data.json'), path.join(__dirname, '..', 'public', 'data.json')]) {
    try { BASE = JSON.parse(fs.readFileSync(p, 'utf8')); return BASE; } catch (e) { /* try next */ }
  }
  throw new Error('data.json not found');
}

const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 20;
}

const PROVIDER = () => (process.env.ANTHROPIC_API_KEY ? 'anthropic' : process.env.OPENAI_API_KEY ? 'openai' : null);

async function callOpenAI(messages) {
  const tools = C.TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-4o', max_tokens: 1200, messages: [{ role: 'system', content: C.SYSTEM }].concat(messages), tools }),
  });
  if (!res.ok) throw new Error('openai ' + res.status + ' ' + (await res.text()).slice(0, 200));
  return (await res.json()).choices[0].message;
}

async function callModel(messages) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: process.env.MODEL || 'claude-sonnet-5-5', max_tokens: 1200, system: C.SYSTEM, tools: C.TOOLS, messages }),
  });
  if (!res.ok) throw new Error('model ' + res.status + ' ' + (await res.text()).slice(0, 200));
  return res.json();
}

module.exports = async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.method !== 'POST') return res.status(405).end(JSON.stringify({ error: 'POST only' }));
  if (!PROVIDER()) return res.status(200).end(JSON.stringify({ fallback: true, reason: 'No ANTHROPIC_API_KEY or OPENAI_API_KEY set' }));
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0] || 'x';
  if (limited(ip)) return res.status(429).end(JSON.stringify({ error: 'Too many requests, wait a minute.' }));
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const base = loadBase();
    const overlay = body.overlay || {};
    const asOf = /^\d{4}-\d{2}-\d{2}$/.test(body.asOf || '') ? body.asOf : '2025-04-20';
    const S = E.snapshot(base, Object.assign({}, overlay, { tasks: overlay.tasks || [] }), asOf);
    S.tasks = overlay.tasks || [];
    const ctx = { S, base, overlay, proposals: [] };
    const msgs = (body.messages || []).slice(-12).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 2000) }));
    if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return res.status(400).end(JSON.stringify({ error: 'last message must be from user' }));
    const convo = msgs.slice();
    const trace = [];
    let reply = '';
    if (PROVIDER() === 'openai') {
      for (let i = 0; i < 7; i++) {
        const m = await callOpenAI(convo);
        reply = (m.content || '').trim();
        if (!m.tool_calls || !m.tool_calls.length) break;
        convo.push({ role: 'assistant', content: m.content || null, tool_calls: m.tool_calls });
        for (const tc of m.tool_calls) {
          let input = {};
          try { input = JSON.parse(tc.function.arguments || '{}'); } catch (e) { /* empty input */ }
          const r = C.execTool(tc.function.name, input, ctx);
          trace.push({ tool: tc.function.name, input });
          convo.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(r).slice(0, 14000) });
        }
      }
    } else {
      for (let i = 0; i < 7; i++) {
        const out = await callModel(convo);
        const uses = (out.content || []).filter((b) => b.type === 'tool_use');
        reply = (out.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
        if (!uses.length) break;
        convo.push({ role: 'assistant', content: out.content });
        const results = uses.map((u) => {
          const r = C.execTool(u.name, u.input, ctx);
          trace.push({ tool: u.name, input: u.input });
          return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(r).slice(0, 14000) };
        });
        convo.push({ role: 'user', content: results });
      }
    }
    res.status(200).end(JSON.stringify({ reply: reply || 'I could not produce an answer.', proposals: ctx.proposals, trace }));
  } catch (e) {
    res.status(200).end(JSON.stringify({ fallback: true, reason: String(e.message || e).slice(0, 200) }));
  }
};
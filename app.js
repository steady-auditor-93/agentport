import { createRuntime, createLocalPlanner, createByokInference, validateNetwork, resolvePeerNetwork } from './runtime.js';
import { createActions, createPlans, runConformance } from './agentport.js';
const $ = id => document.getElementById(id);
const chat = $('chat'), traceEl = $('trace');
const say = (cls, text) => { const d = document.createElement('div'); d.className = 'msg ' + cls; d.textContent = text; chat.appendChild(d); chat.scrollTop = chat.scrollHeight; };
const trace = e => { const d = document.createElement('div'); d.innerHTML = `<b>${e.type}</b> ${JSON.stringify(e).slice(0, 220)}`; traceEl.appendChild(d); traceEl.scrollTop = traceEl.scrollHeight; };
const actions = createActions(); const plans = createPlans();
let network, runtime;
function inference() {
  const p = JSON.parse(localStorage.getItem('agentport-byok') || 'null');
  return p && p.key ? createByokInference({ baseUrl: p.url, model: p.model, apiKey: p.key }) : createLocalPlanner(plans);
}
const consent = ({ origin, purpose }) => new Promise(res => {
  $('consentText').textContent = `${purpose}. Origin: ${origin}. Your BYOK key (if any) is never sent to this origin.`;
  const dlg = $('consentDlg'); dlg.showModal();
  $('consentYes').onclick = () => { dlg.close(); res(true); };
  $('consentNo').onclick = () => { dlg.close(); res(false); };
});
const confirmWrite = ({ action, args }) => new Promise(res => {
  $('confirmText').textContent = `Action "${action}" with arguments ${JSON.stringify(args).slice(0, 200)}`;
  const dlg = $('confirmDlg'); dlg.showModal();
  $('confirmYes').onclick = () => { dlg.close(); res(true); };
  $('confirmNo').onclick = () => { dlg.close(); res(false); };
});
async function boot() {
  network = await (await fetch('./portability_auditor.network.json')).json();
  runtime = createRuntime({ network, actions, inference: inference(), consent, confirmWrite, trace });
  drawGraph(); updateByokState();
  say('sys', 'AgentPort ready. The auditor network is running in your browser. Try a chip below or paste an agent-site URL.');
}
function drawGraph() {
  const pos = { auditor: [300, 40], manifest_inspector: [110, 130], network_validator: [300, 130], trust_reviewer: [490, 130] };
  const edges = [['auditor','manifest_inspector'],['auditor','network_validator'],['auditor','trust_reviewer']];
  $('graph').innerHTML = `<svg viewBox="0 0 600 180" width="100%">${edges.map(([a,b]) => `<line x1="${pos[a][0]}" y1="${pos[a][1]+14}" x2="${pos[b][0]}" y2="${pos[b][1]-14}" stroke="#6ea8ff"/>`).join('')}${Object.entries(pos).map(([n,[x,y]]) => `<circle cx="${x}" cy="${y}" r="13" fill="#1d2c5c" stroke="#6ea8ff"/><text x="${x}" y="${y+30}" text-anchor="middle">${n}</text>`).join('')}</svg>`;
}
async function run(text) {
  say('user', text); $('send').disabled = true;
  try {
    runtime = createRuntime({ network, actions, inference: inference(), consent, confirmWrite, trace });
    const out = await runtime.run(text, { slyData: { visitor_locale: navigator.language, demo_secret: 'never-forwarded' } });
    say('agent', out.text);
  } catch (e) { say('agent', `⚠ ${e.code || 'error'}: ${e.message}`); trace({ type: 'error', code: e.code, message: e.message }); }
  $('send').disabled = false;
}
$('send').onclick = () => { const v = $('input').value.trim(); if (v) { $('input').value = ''; run(v); } };
$('input').addEventListener('keydown', e => { if (e.key === 'Enter') $('send').click(); });
document.querySelectorAll('[data-q]').forEach(c => c.onclick = async () => {
  const q = c.dataset.q; const here = location.href.replace(/index\.html$/, '');
  if (q === 'self') run(`Audit this site: ${here}`);
  else if (q === 'trust') run('Run the trust checks: consent, private context, BYOK isolation, budgets');
  else if (q === 'peer') {
    say('user', 'Load peer city_guide and ask for a hotel');
    try {
      const out = await runtime.runPeer(new URL('./peer/city_guide', location.href).href, 'Find me a quiet hotel', { slyData: { visitor_locale: navigator.language, demo_secret: 'never-forwarded' }, peerActions: actions });
      say('agent', `[peer ${out.peer.network} @ ${out.peer.origin}]\n${out.text}`);
    } catch (e) { say('agent', `⚠ ${e.code || 'error'}: ${e.message}`); }
  } else run('Show me the failure modes'); 
});
$('confBtn').onclick = async () => {
  const url = $('confUrl').value.trim() || location.href.replace(/index\.html$/, '');
  $('confOut').innerHTML = '<p class="small">Running…</p>';
  try {
    const r = await runConformance(url, { fetchFn: (...a) => fetch(...a), consent, trace });
    $('confOut').innerHTML = `<p class="small"><b>${r.passed}/${r.total} passed</b> for ${r.site}</p>` + r.checks.map(c => `<div class="check"><span class="${c.pass ? 'pass' : 'fail'}">${c.pass ? 'PASS' : 'FAIL'}</span><span><b>${c.name}</b><br><span class="small">${c.detail}</span></span></div>`).join('');
  } catch (e) { $('confOut').innerHTML = `<p class="small">⚠ ${e.message}</p>`; }
};
function updateByokState() { const p = JSON.parse(localStorage.getItem('agentport-byok') || 'null'); $('byokState').textContent = p && p.key ? `BYOK active: ${p.model} @ ${p.url}` : 'Local planner active (no key).'; }
$('byokSave').onclick = () => { localStorage.setItem('agentport-byok', JSON.stringify({ url: $('byokUrl').value, model: $('byokModel').value, key: $('byokKey').value })); updateByokState(); };
$('byokClear').onclick = () => { localStorage.removeItem('agentport-byok'); $('byokKey').value = ''; updateByokState(); };
document.querySelectorAll('[data-f]').forEach(c => c.onclick = async () => {
  const f = c.dataset.f; const out = $('failOut');
  try {
    if (f === 'invalid') { const v = validateNetwork({ metadata: { front_man: 'ghost' }, tools: [{ name: 'a', function: { description: 'x' }, tools: ['missing'] }] }); out.textContent = `Invalid network rejected before any model call: ${v.errors.join('; ')}`; }
    else if (f === 'denied') { await resolvePeerNetwork('https://peer.example/agents/transit', { fetchFn: (...a) => fetch(...a), consent: async () => false }); out.textContent = 'unexpected success'; }
    else if (f === 'cycle' || f === 'budget') {
      const loop = { metadata: { name: 'loop', front_man: 'a', description: 'cycle demo' }, tools: [{ name: 'a', function: { description: 'loops', parameters: { type: 'object', properties: {} } }, instructions: 'call b', tools: ['b'] }, { name: 'b', function: { description: 'loops', parameters: { type: 'object', properties: {} } }, instructions: 'call a', tools: ['a'] }], limits: { max_invocations: f === 'budget' ? 3 : 24, max_depth: 6, max_remote_calls: 2, max_elapsed_ms: 5000 } };
      const rt = createRuntime({ network: loop, actions: {}, inference: { id: 'demo', decide: async agent => ({ kind: 'call', tool: agent.name === 'a' ? 'b' : 'a', args: { request: 'loop' } }) }, trace });
      await rt.run('loop'); out.textContent = 'unexpected success';
    }
  } catch (e) { out.textContent = `Visible error as required — ${e.code}: ${e.message}`; trace({ type: 'failure-demo', code: e.code }); }
});
boot();

// AgentPort browser runtime for the Worldwide Agentic Web MVP Profile 0.3.
// Environment-agnostic ES module: runs in the browser and under Node (tests).
// Implements: network validation, agent loop with delegation, execution budgets,
// cycle detection, consent-gated peer loading, private-context (sly_data)
// deny-by-default filtering, BYOK credential isolation, observable trace.

export class RuntimeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ---------- Network validation (spec §2.1, §3.1 "Parse and validate") ----------
export function validateNetwork(network) {
  const errors = [], warnings = [];
  if (!network || typeof network !== 'object') return { ok: false, errors: ['network definition is not an object'], warnings };
  const tools = network.tools;
  if (!Array.isArray(tools) || tools.length === 0) errors.push('network.tools must be a non-empty array');
  const names = new Set();
  const agents = Array.isArray(tools) ? tools : [];
  for (const a of agents) {
    if (!a || typeof a.name !== 'string' || !a.name) { errors.push('every agent needs a non-empty string name'); continue; }
    if (names.has(a.name)) errors.push(`duplicate agent name: ${a.name}`);
    names.add(a.name);
    if (!a.function || typeof a.function.description !== 'string' || !a.function.description)
      errors.push(`agent ${a.name}: missing function.description`);
    const params = a.function && a.function.parameters;
    if (!params || params.type !== 'object' || typeof params.properties !== 'object')
      warnings.push(`agent ${a.name}: invocation schema should declare an object parameters schema`);
    if (a.instructions !== undefined && typeof a.instructions !== 'string')
      errors.push(`agent ${a.name}: instructions must be a string`);
  }
  const front = network.metadata && network.metadata.front_man;
  if (!front) errors.push('metadata.front_man is required');
  else if (!names.has(front)) errors.push(`front agent "${front}" is not defined in tools`);
  if (!network.metadata || !network.metadata.description) warnings.push('metadata.description missing');
  const declaredActions = new Set(network.site_actions || []);
  for (const a of agents) {
    for (const ref of a.tools || []) {
      if (typeof ref === 'string') {
        if (/^https?:\/\//.test(ref)) continue; // external network URL
        if (!names.has(ref) && !declaredActions.has(ref)) errors.push(`agent ${a.name}: references undefined agent/tool "${ref}"`);
      } else if (ref && typeof ref === 'object' && ref.url) {
        if (!/^https?:\/\//.test(ref.url)) errors.push(`agent ${a.name}: MCP descriptor url must be http(s)`);
      } else errors.push(`agent ${a.name}: invalid tool reference ${JSON.stringify(ref)}`);
    }
  }
  // data-only check: no executable definitions in the portable profile
  const raw = JSON.stringify(network);
  if (/"(code|script|eval|function_body)"\s*:/.test(raw)) errors.push('portable network must be data-only; executable definitions are not part of the minimum profile');
  return { ok: errors.length === 0, errors, warnings, agentCount: names.size };
}

export function validateManifest(manifest) {
  const errors = [], warnings = [];
  if (!manifest || typeof manifest !== 'object') return { ok: false, errors: ['manifest is not an object'], warnings };
  if (!Array.isArray(manifest.networks) || manifest.networks.length === 0) errors.push('manifest.networks must be a non-empty array');
  for (const n of manifest.networks || []) {
    for (const f of ['name', 'front_man', 'hocon']) if (!n[f]) errors.push(`network entry missing required field: ${f}`);
  }
  if (!manifest.llm || !manifest.llm.default_router) warnings.push('manifest.llm.default_router metadata missing (top-site router metadata expected)');
  if (!manifest.peer_policy) warnings.push('manifest.peer_policy missing');
  return { ok: errors.length === 0, errors, warnings };
}

// ---------- Private context (spec §2.1, §5 "Private context by exception") ----------
export function filterPrivateContext(slyData, network, destinationNetwork) {
  const allow = (network && network.private_context && network.private_context.allow && network.private_context.allow[destinationNetwork]) || [];
  const out = {};
  for (const field of allow) if (slyData && field in slyData) out[field] = slyData[field];
  return out;
}

// ---------- Peer resolution (spec §3.2) ----------
export function peerBaseAndName(peerUrl) {
  const u = new URL(peerUrl);
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length === 0) throw new RuntimeError('bad-peer-url', 'peer URL must end with the network name');
  const name = decodeURIComponent(parts[parts.length - 1]);
  const basePath = '/' + parts.slice(0, -1).join('/');
  const base = u.origin + (basePath === '/' ? '' : basePath);
  return { base, name, origin: u.origin };
}

export async function resolvePeerNetwork(peerUrl, { fetchFn, consent, trace } = {}) {
  const { base, name, origin } = peerBaseAndName(peerUrl);
  if (consent) {
    const approved = await consent({ origin, purpose: `Fetch agent-manifest.json and the "${name}" network definition from ${origin}`, url: peerUrl });
    if (!approved) throw new RuntimeError('consent-denied', `user denied contact with ${origin}`);
    trace && trace({ type: 'consent', origin, decision: 'approved' });
  }
  const manifestUrl = `${base}/agent-manifest.json`;
  const mRes = await fetchFn(manifestUrl);
  if (!mRes.ok) throw new RuntimeError('peer-manifest', `manifest fetch failed: HTTP ${mRes.status} at ${manifestUrl}`);
  const manifest = await mRes.json();
  const mv = validateManifest(manifest);
  if (!mv.ok) throw new RuntimeError('peer-manifest-invalid', `peer manifest invalid: ${mv.errors.join('; ')}`);
  const entry = (manifest.networks || []).find(n => n.name === name);
  if (!entry) throw new RuntimeError('peer-network-not-found', `no network named "${name}" in peer manifest (exact match required)`);
  const defUrl = new URL(entry.hocon, `${base}/`).href;
  const dRes = await fetchFn(defUrl);
  if (!dRes.ok) throw new RuntimeError('peer-definition', `network definition fetch failed: HTTP ${dRes.status} at ${defUrl}`);
  const network = await dRes.json();
  const nv = validateNetwork(network);
  if (!nv.ok) throw new RuntimeError('peer-network-invalid', `peer network "${name}" failed validation: ${nv.errors.join('; ')}`);
  if (network.metadata.front_man !== entry.front_man)
    throw new RuntimeError('peer-front-mismatch', `manifest front_man "${entry.front_man}" != network front_man "${network.metadata.front_man}"`);
  trace && trace({ type: 'peer-loaded', origin, network: name, definition: defUrl });
  return { manifest, entry, network, base, origin };
}

// ---------- Inference: deterministic local planner + BYOK OpenAI-compatible ----------
export function createLocalPlanner(plans) {
  // plans: { agentName: (input, tools, ctx) => decision } — decision is
  // {kind:'call', tool, args} | {kind:'final', text} | {kind:'compose', fromResults}
  return {
    id: 'local-deterministic',
    async decide(agent, input, toolResults, ctx) {
      const plan = plans[agent.name];
      if (!plan) return { kind: 'final', text: `Agent ${agent.name} has no local plan for this input.` };
      return plan(input, toolResults, ctx);
    }
  };
}

export function createByokInference({ baseUrl, model, apiKey, fetchFn }) {
  const f = fetchFn || ((...a) => fetch(...a));
  return {
    id: 'byok-openai-compatible',
    async decide(agent, input, toolResults, ctx) {
      const tools = (agent.tools || []).filter(t => typeof t === 'string').map(t => ({
        type: 'function',
        function: { name: t.replace(/[^a-zA-Z0-9_-]/g, '_'), description: `Call ${t}`, parameters: { type: 'object', properties: { request: { type: 'string' }, site_url: { type: 'string' } } } }
      }));
      const messages = [
        { role: 'system', content: agent.instructions || agent.function.description },
        { role: 'user', content: typeof input === 'string' ? input : JSON.stringify(input) }
      ];
      for (const r of toolResults) messages.push({ role: 'tool', tool_call_id: r.id || 'call', name: r.tool, content: JSON.stringify(r.result).slice(0, 6000) });
      // The credential is attached ONLY to this router request (spec §4).
      const res = await f(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, messages, tools: tools.length ? tools : undefined, tool_choice: 'auto' })
      });
      if (!res.ok) throw new RuntimeError('router-error', `router returned HTTP ${res.status}`);
      const data = await res.json();
      const msg = data.choices && data.choices[0] && data.choices[0].message;
      if (msg && msg.tool_calls && msg.tool_calls.length) {
        const c = msg.tool_calls[0];
        let args = {}; try { args = JSON.parse(c.function.arguments || '{}'); } catch {}
        return { kind: 'call', tool: c.function.name, args };
      }
      return { kind: 'final', text: (msg && msg.content) || '(empty model response)' };
    }
  };
}

// ---------- Runtime ----------
export function createRuntime({ network, actions = {}, inference, consent, confirmWrite, fetchFn, trace } = {}) {
  const v = validateNetwork(network);
  if (!v.ok) throw new RuntimeError('invalid-network', `network failed validation: ${v.errors.join('; ')}`);
  const agents = new Map(network.tools.map(a => [a.name, a]));
  const limits = Object.assign({ max_invocations: 24, max_depth: 4, max_remote_calls: 8, max_elapsed_ms: 30000 }, network.limits || {});
  const emit = e => { try { trace && trace(e); } catch {} };
  const f = fetchFn || ((...a) => fetch(...a));

  async function runAgent(name, input, ctx) {
    const agent = agents.get(name);
    if (!agent) throw new RuntimeError('unknown-agent', `agent "${name}" is not defined`);
    if (ctx.depth > limits.max_depth) throw new RuntimeError('budget-depth', `composition depth ${ctx.depth} exceeds limit ${limits.max_depth}`);
    ctx.invocations++;
    if (ctx.invocations > limits.max_invocations) throw new RuntimeError('budget-invocations', `agent invocation budget ${limits.max_invocations} exceeded`);
    if (Date.now() - ctx.startedAt > limits.max_elapsed_ms) throw new RuntimeError('budget-time', `elapsed time budget ${limits.max_elapsed_ms}ms exceeded`);
    const key = `${name}:${JSON.stringify(input).slice(0, 200)}`;
    if (ctx.stack.includes(key)) throw new RuntimeError('cycle', `composition cycle detected at agent "${name}"`);
    ctx.stack.push(key);
    emit({ type: 'agent-start', agent: name, depth: ctx.depth });
    try {
      const toolResults = [];
      for (let step = 0; step < 8; step++) {
        const decision = await inference.decide(agent, input, toolResults, ctx);
        if (!decision || decision.kind === 'final') {
          emit({ type: 'agent-final', agent: name });
          return decision ? decision.text : '';
        }
        if (decision.kind === 'call') {
          const tool = decision.tool;
          if (!(agent.tools || []).includes(tool)) throw new RuntimeError('tool-not-allowed', `agent ${name} may not call "${tool}"`);
          emit({ type: 'tool-call', agent: name, tool, args: decision.args });
          let result;
          if (agents.has(tool)) {
            const childCtx = { ...ctx, depth: ctx.depth + 1, slyData: filterPrivateContext(ctx.slyData, network, network.metadata.name) };
            result = { text: await runAgent(tool, decision.args && (decision.args.request || decision.args), childCtx) };
            ctx.invocations = childCtx.invocations;
          } else if (actions[tool]) {
            const action = actions[tool];
            if (action.effect === 'write') {
              const ok = confirmWrite ? await confirmWrite({ action: tool, args: decision.args }) : false;
              if (!ok) throw new RuntimeError('write-not-confirmed', `write action "${tool}" was not confirmed by the user`);
            }
            if (action.remote) {
              ctx.remoteCalls++;
              if (ctx.remoteCalls > limits.max_remote_calls) throw new RuntimeError('budget-remote', `remote call budget ${limits.max_remote_calls} exceeded`);
            }
            result = await action.handler(decision.args || {}, { ...ctx, fetchFn: f, consent, trace: emit, runtime: api });
          } else {
            throw new RuntimeError('unknown-tool', `tool "${tool}" is neither an agent nor a registered site action`);
          }
          emit({ type: 'tool-result', agent: name, tool });
          toolResults.push({ tool, args: decision.args, result });
          continue;
        }
        throw new RuntimeError('bad-decision', `inference returned unknown decision kind: ${decision.kind}`);
      }
      throw new RuntimeError('budget-steps', `agent ${name} exceeded its step budget`);
    } finally {
      ctx.stack.pop();
    }
  }

  const api = {
    network, limits, agents,
    async run(input, { slyData = {} } = {}) {
      const ctx = { depth: 0, invocations: 0, remoteCalls: 0, startedAt: Date.now(), stack: [], slyData };
      emit({ type: 'run-start', network: network.metadata.name, router: inference.id });
      const text = await runAgent(network.metadata.front_man, input, ctx);
      emit({ type: 'run-final', invocations: ctx.invocations, remoteCalls: ctx.remoteCalls });
      return { text, invocations: ctx.invocations, remoteCalls: ctx.remoteCalls };
    },
    async runPeer(peerUrl, input, { slyData = {}, peerActions = {} } = {}) {
      const peer = await resolvePeerNetwork(peerUrl, { fetchFn: f, consent, trace: emit });
      // Peer inherits the caller's inference; peer router metadata is informational (§4).
      const peerRuntime = createRuntime({ network: peer.network, actions: peerActions, inference, consent, confirmWrite, fetchFn: f, trace });
      const filtered = filterPrivateContext(slyData, network, peer.network.metadata.name);
      emit({ type: 'private-context', destination: peer.network.metadata.name, forwardedFields: Object.keys(filtered) });
      const out = await peerRuntime.run(input, { slyData: filtered });
      return { ...out, peer: { origin: peer.origin, network: peer.network.metadata.name } };
    }
  };
  return api;
}

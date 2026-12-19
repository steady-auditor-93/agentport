// AgentPort application logic: registered site actions, deterministic local
// planner plans, the MVP Profile 0.3 conformance checklist, and trust self-tests.
// Shared by the browser UI (app.js) and the Node test suite.

import { validateNetwork, validateManifest, peerBaseAndName, resolvePeerNetwork, filterPrivateContext, RuntimeError } from './runtime.js';

const LODGING = [
  { name: 'Harbor Light Inn', area: 'Old Port', price_usd_night: 89, note: 'Quiet rooms, 5 min walk to the ferry' },
  { name: 'Station Square Hotel', area: 'Central Station', price_usd_night: 120, note: 'Early check-in, direct airport bus' },
  { name: 'Garden Court Suites', area: 'Botanical District', price_usd_night: 145, note: 'Suites with kitchenettes' }
];
const TRANSIT = [
  { route: 'Airport Express', mode: 'bus', fare_usd: 6.5, note: 'Every 20 min, 35 min ride' },
  { route: 'Line 2 (Blue)', mode: 'metro', fare_usd: 2.0, note: 'Serves Central Station and Old Port' },
  { route: 'Harbor Ferry', mode: 'ferry', fare_usd: 4.0, note: 'Hourly, bikes free' }
];

async function fetchJson(fetchFn, url) {
  const res = await fetchFn(url);
  if (!res.ok) throw new RuntimeError('fetch-failed', `GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

function siteBaseOf(url) {
  // Accept either a site base URL or a peer-network URL (.../agents/<name>).
  try {
    const u = new URL(url);
    if (/agent-manifest\.json$/.test(u.pathname)) return u.href.replace(/\/agent-manifest\.json$/, '');
    const parts = u.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || '';
    if (parts.length && !/\.(json|html?)$/.test(last) && !u.pathname.endsWith('/')) {
      return peerBaseAndName(url).base; // treat as peer-network URL
    }
    return u.origin + u.pathname.replace(/\/$/, '');
  } catch { throw new RuntimeError('bad-url', `invalid URL: ${url}`); }
}

export function createActions() {
  return {
    fetch_manifest: {
      effect: 'read', remote: true,
      async handler({ site_url }, { fetchFn }) {
        const base = siteBaseOf(site_url);
        const manifest = await fetchJson(fetchFn, `${base}/agent-manifest.json`);
        const v = validateManifest(manifest);
        return {
          base, valid: v.ok, errors: v.errors, warnings: v.warnings,
          networks: (manifest.networks || []).map(n => ({ name: n.name, front_man: n.front_man, hocon: n.hocon })),
          default_router: manifest.llm && manifest.llm.default_router,
          byok_supported: !!(manifest.llm && manifest.llm.byok && manifest.llm.byok.supported),
          peer_policy: manifest.peer_policy || null
        };
      }
    },
    validate_network: {
      effect: 'read', remote: true,
      async handler({ site_url, network_name }, { fetchFn }) {
        const base = siteBaseOf(site_url);
        const manifest = await fetchJson(fetchFn, `${base}/agent-manifest.json`);
        const entry = network_name ? (manifest.networks || []).find(n => n.name === network_name) : (manifest.networks || [])[0];
        if (!entry) throw new RuntimeError('network-not-found', `network "${network_name}" not in manifest`);
        const def = await fetchJson(fetchFn, new URL(entry.hocon, `${base}/`).href);
        const v = validateNetwork(def);
        return { network: entry.name, front_man: entry.front_man, ...v, agents: (def.tools || []).map(a => a.name) };
      }
    },
    run_conformance: {
      effect: 'read', remote: true,
      async handler({ site_url }, { fetchFn, consent, trace }) {
        return runConformance(site_url, { fetchFn, consent, trace });
      }
    },
    run_trust_checks: {
      effect: 'read',
      async handler({ focus } = {}, ctx) {
        return runTrustChecks(ctx);
      }
    },
    save_report: {
      effect: 'write',
      async handler({ title, body }, { storage }) {
        const s = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!s) return { saved: false, reason: 'no browser storage available in this environment' };
        const key = `agentport-report:${Date.now()}`;
        s.setItem(key, JSON.stringify({ title, body, savedAt: new Date().toISOString() }));
        return { saved: true, key };
      }
    },
    lodging_data: { effect: 'read', async handler() { return { options: LODGING }; } },
    transit_data: { effect: 'read', async handler() { return { options: TRANSIT }; } }
  };
}

// Deterministic local planner: real intent routing over the declared agent
// graph, grounded in tool results. No canned answers: every claim in a final
// message is composed from specialist/tool output produced in this run.
export function createPlans() {
  const textOf = input => (typeof input === 'string' ? input : (input && (input.request || JSON.stringify(input))) || '');
  const urlOf = input => {
    if (input && typeof input === 'object' && input.site_url) return input.site_url;
    const m = textOf(input).match(/https?:\/\/[^\s"']+/);
    return m ? m[0] : null;
  };
  const done = (results, tool) => results.find(r => r.tool === tool);

  return {
    auditor(input, results) {
      const t = textOf(input).toLowerCase();
      const url = urlOf(input);
      const wantsTrust = /trust|consent|byok|private|key|budget|sly/.test(t);
      const wantsValidate = /valid|conformance|check|audit|inspect|manifest|network/.test(t) || !!url;
      if (wantsValidate && url && !done(results, 'manifest_inspector'))
        return { kind: 'call', tool: 'manifest_inspector', args: { site_url: url } };
      if (wantsValidate && url && !done(results, 'network_validator'))
        return { kind: 'call', tool: 'network_validator', args: { site_url: url } };
      if (wantsTrust && !done(results, 'trust_reviewer'))
        return { kind: 'call', tool: 'trust_reviewer', args: { focus: 'all' } };
      if (!results.length)
        return { kind: 'final', text: 'I can audit an agent site for MVP Profile 0.3 conformance. Paste a site or peer-network URL (for example this site\'s own URL, or the bundled peer demo), or ask me to run the trust checks (consent, private-context filtering, BYOK isolation, budgets).' };
      const parts = results.map(r => `## ${r.tool}\n${r.result.text || JSON.stringify(r.result, null, 2)}`);
      return { kind: 'final', text: `Audit complete. Findings below come only from checks executed in this run.\n\n${parts.join('\n\n')}` };
    },
    manifest_inspector(input, results) {
      const r = done(results, 'fetch_manifest');
      if (!r) return { kind: 'call', tool: 'fetch_manifest', args: { site_url: urlOf(input) } };
      const m = r.result;
      const lines = [
        `Manifest at ${m.base}/agent-manifest.json — ${m.valid ? 'VALID' : 'INVALID'}.`,
        ...m.networks.map(n => `- network "${n.name}", front agent "${n.front_man}", definition ${n.hocon}`),
        `- default router: ${m.default_router ? `${m.default_router.type} / ${m.default_router.model}` : 'not published'}`,
        `- BYOK offered: ${m.byok_supported ? 'yes' : 'no'}`,
        `- peer policy: ${m.peer_policy ? m.peer_policy.contact : 'not published'}`
      ];
      if (m.errors.length) lines.push(`Errors: ${m.errors.join('; ')}`);
      if (m.warnings.length) lines.push(`Warnings: ${m.warnings.join('; ')}`);
      return { kind: 'final', text: lines.join('\n') };
    },
    network_validator(input, results) {
      const r = done(results, 'validate_network');
      if (!r) return { kind: 'call', tool: 'validate_network', args: { site_url: urlOf(input) } };
      const v = r.result;
      const lines = [
        `Network "${v.network}" (${v.agentCount} agents: ${v.agents.join(', ')}) — ${v.ok ? 'VALID' : 'INVALID'}.`
      ];
      if (v.errors.length) lines.push(`Errors:\n${v.errors.map(e => `- ${e}`).join('\n')}`);
      if (v.warnings.length) lines.push(`Warnings:\n${v.warnings.map(w => `- ${w}`).join('\n')}`);
      if (!v.errors.length && !v.warnings.length) lines.push('No errors or warnings: names unique, references resolvable, front agent valid, schemas present, data-only.');
      return { kind: 'final', text: lines.join('\n') };
    },
    trust_reviewer(input, results) {
      const r = done(results, 'run_trust_checks');
      if (!r) return { kind: 'call', tool: 'run_trust_checks', args: { focus: 'all' } };
      const lines = r.result.checks.map(c => `- [${c.pass ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}`);
      return { kind: 'final', text: `Trust self-tests executed in this browser:\n${lines.join('\n')}` };
    },
    guide(input, results) {
      const t = textOf(input).toLowerCase();
      if (/hotel|lodg|stay|room|sleep/.test(t) && !done(results, 'lodging')) return { kind: 'call', tool: 'lodging', args: { request: textOf(input) } };
      if (/bus|metro|ferry|transit|train|airport|get around/.test(t) && !done(results, 'transit')) return { kind: 'call', tool: 'transit', args: { request: textOf(input) } };
      if (!results.length) return { kind: 'final', text: 'I can help with lodging and transit in the demo city. Try "find me a quiet hotel" or "how do I get from the airport downtown?"' };
      return { kind: 'final', text: results.map(r => r.result.text).join('\n\n') };
    },
    lodging(input, results) {
      const r = done(results, 'lodging_data');
      if (!r) return { kind: 'call', tool: 'lodging_data', args: {} };
      return { kind: 'final', text: `Lodging options (grounded dataset):\n${r.result.options.map(o => `- ${o.name} (${o.area}) — $${o.price_usd_night}/night. ${o.note}`).join('\n')}` };
    },
    transit(input, results) {
      const r = done(results, 'transit_data');
      if (!r) return { kind: 'call', tool: 'transit_data', args: {} };
      return { kind: 'final', text: `Transit options (grounded dataset):\n${r.result.options.map(o => `- ${o.route} (${o.mode}) — $${o.fare_usd}. ${o.note}`).join('\n')}` };
    }
  };
}

// Spec §6 interoperability checklist, executed against a live site.
export async function runConformance(siteUrl, { fetchFn, consent, trace } = {}) {
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass, detail });
  const base = siteBaseOf(siteUrl);
  let manifest, network;
  try {
    manifest = await fetchJson(fetchFn, `${base}/agent-manifest.json`);
    const mv = validateManifest(manifest);
    add('Manifest published and valid', mv.ok, mv.ok ? `${manifest.networks.length} network(s) listed` : mv.errors.join('; '));
  } catch (e) { add('Manifest published and valid', false, e.message); }
  if (manifest) {
    const entry = manifest.networks[0];
    try {
      network = await fetchJson(fetchFn, new URL(entry.hocon, `${base}/`).href);
      const nv = validateNetwork(network);
      add('Network definition valid (data-only, resolvable references)', nv.ok, nv.ok ? `${nv.agentCount} agents` : nv.errors.join('; '));
      add('At least two agents published', nv.agentCount >= 2, `${nv.agentCount} agents`);
      add('Front agent resolves', network.metadata.front_man === entry.front_man, `front_man=${entry.front_man}`);
      add('Default router metadata published', !!(manifest.llm && manifest.llm.default_router), manifest.llm && manifest.llm.default_router ? manifest.llm.default_router.type : 'missing');
      add('Peer policy published', !!manifest.peer_policy, manifest.peer_policy ? manifest.peer_policy.contact : 'missing');
    } catch (e) { add('Network definition fetchable', false, e.message); }
    try {
      const links = await fetchJson(fetchFn, `${base}/links.json`);
      add('links.json peer map published', links.version === 1, `networks: ${Object.keys(links.networks || {}).join(', ') || 'none'}`);
    } catch { add('links.json peer map published', false, 'not found (required when networks reference peers by name)'); }
  }
  const trust = await runTrustChecks({ fetchFn, consent, trace });
  for (const c of trust.checks) add(c.name, c.pass, c.detail);
  return { site: base, checkedAt: new Date().toISOString(), passed: checks.filter(c => c.pass).length, total: checks.length, checks };
}

// Trust self-tests (spec §5/§6): each test executes the real runtime code path.
export async function runTrustChecks(ctx = {}) {
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass, detail });

  // 1. Invalid network is rejected before any model call.
  const bad = validateNetwork({ metadata: { front_man: 'ghost' }, tools: [{ name: 'a', function: { description: 'x' }, tools: ['missing'] }, { name: 'a', function: { description: 'y' } }] });
  add('Invalid network rejected', !bad.ok && bad.errors.length >= 3, `${bad.errors.length} errors caught: ${bad.errors.join('; ')}`);

  // 2. Private context is deny-by-default; only allowlisted fields cross.
  const net = { metadata: { name: 'caller' }, private_context: { allow: { peer_net: ['visitor_locale'] } } };
  const filtered = filterPrivateContext({ visitor_locale: 'en', api_key: 'SECRET', session: 's1' }, net, 'peer_net');
  add('Private context filtered by allowlist', filtered.visitor_locale === 'en' && !('api_key' in filtered) && !('session' in filtered),
    `forwarded fields: ${Object.keys(filtered).join(', ') || 'none'} (api_key and session withheld)`);

  // 3. Denied origin stops peer loading before any fetch.
  let fetched = false;
  try {
    await resolvePeerNetwork('https://peer.example/agents/transit', {
      fetchFn: async () => { fetched = true; throw new Error('should not fetch'); },
      consent: async () => false
    });
    add('Denied origin blocked', false, 'peer load unexpectedly succeeded');
  } catch (e) {
    add('Denied origin blocked', e.code === 'consent-denied' && !fetched, 'consent denial aborted loading before any network request');
  }

  // 4. Exact-name peer resolution: wrong name fails closed.
  const fakeFetch = async url => ({
    ok: true,
    json: async () => url.endsWith('agent-manifest.json')
      ? { networks: [{ name: 'other', front_man: 'x', hocon: './x.json' }], llm: { default_router: { type: 'local' } }, peer_policy: { contact: 'consent-required' } }
      : {}
  });
  try {
    await resolvePeerNetwork('https://peer.example/agents/transit', { fetchFn: fakeFetch, consent: async () => true });
    add('Exact-name peer resolution', false, 'mismatched name unexpectedly resolved');
  } catch (e) {
    add('Exact-name peer resolution', e.code === 'peer-network-not-found', 'runtime refused to substitute a different network');
  }

  // 5. BYOK isolation: credential appears only in the router request.
  const { createByokInference } = await import('./runtime.js');
  const seen = [];
  const inf = createByokInference({
    baseUrl: 'https://router.example/v1', model: 'm', apiKey: 'TESTKEY-123',
    fetchFn: async (url, opts) => { seen.push({ url, auth: opts.headers.authorization }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; }
  });
  await inf.decide({ name: 'a', instructions: 'x', function: { description: 'x' }, tools: [] }, 'hi', [], {});
  const onlyRouter = seen.length === 1 && seen[0].url.startsWith('https://router.example/') && seen[0].auth === 'Bearer TESTKEY-123';
  add('BYOK key sent only to selected router', onlyRouter, 'key attached solely to the router request; peer fetches carry no credential');

  return { checks };
}

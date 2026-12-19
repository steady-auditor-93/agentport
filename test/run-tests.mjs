import { readFile } from 'node:fs/promises';
import { createRuntime, createLocalPlanner, validateNetwork, validateManifest } from '../site/runtime.js';
import { createActions, createPlans, runConformance, runTrustChecks } from '../site/agentport.js';
const root = new URL('../site/', import.meta.url);
const read = async p => JSON.parse(await readFile(new URL(p, root), 'utf8'));
const fetchFn = async url => {
  const path = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  try { const body = await readFile(new URL(path, root), 'utf8'); return { ok: true, status: 200, json: async () => JSON.parse(body) }; }
  catch { return { ok: false, status: 404, json: async () => ({}) }; }
};
let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); cond ? pass++ : fail++; };

const network = await read('portability_auditor.network.json');
const manifest = await read('agent-manifest.json');
t('manifest valid', validateManifest(manifest).ok);
t('network valid', validateNetwork(network).ok, JSON.stringify(validateNetwork(network).errors));
t('invalid network rejected', !validateNetwork({ metadata: { front_man: 'x' }, tools: [] }).ok);

const traces = [];
const rt = createRuntime({ network, actions: createActions(), inference: createLocalPlanner(createPlans()), consent: async () => true, confirmWrite: async () => true, fetchFn, trace: e => traces.push(e) });

const audit = await rt.run('Audit this site: http://local/', { slyData: { visitor_locale: 'en', demo_secret: 'x' } });
t('self-audit runs end-to-end', /VALID/.test(audit.text) && audit.invocations >= 3, `invocations=${audit.invocations}`);
console.log('--- audit excerpt ---\n' + audit.text.slice(0, 600));

const trust = await rt.run('Run the trust checks');
t('trust checks all pass', (trust.text.match(/PASS/g) || []).length >= 5 && !/FAIL/.test(trust.text));

const peer = await rt.runPeer('http://local/peer/city_guide', 'Find me a quiet hotel', { slyData: { visitor_locale: 'en', demo_secret: 'never' }, peerActions: createActions() });
t('peer composition works', /Harbor Light Inn/.test(peer.text));
t('private context filtered at peer', traces.some(e => e.type === 'private-context' && e.forwardedFields.includes('visitor_locale') && !e.forwardedFields.includes('demo_secret')));

const conf = await runConformance('http://local/', { fetchFn, consent: async () => true });
t('conformance checklist passes', conf.passed === conf.total, `${conf.passed}/${conf.total}`);
console.log(conf.checks.map(c => `${c.pass ? 'PASS' : 'FAIL'} ${c.name}`).join('\n'));

const denied = createRuntime({ network, actions: createActions(), inference: createLocalPlanner(createPlans()), consent: async () => false, fetchFn });
let deniedOk = false; try { await denied.runPeer('http://local/peer/city_guide', 'hotel', { peerActions: createActions() }); } catch (e) { deniedOk = e.code === 'consent-denied'; }
t('denied origin blocked', deniedOk);

const loopNet = { metadata: { name: 'loop', front_man: 'a', description: 'x' }, tools: [{ name: 'a', function: { description: 'x', parameters: { type: 'object', properties: {} } }, tools: ['b'] }, { name: 'b', function: { description: 'x', parameters: { type: 'object', properties: {} } }, tools: ['a'] }], limits: { max_invocations: 24, max_depth: 6, max_remote_calls: 2, max_elapsed_ms: 5000 } };
const loopRt = createRuntime({ network: loopNet, inference: { id: 'demo', decide: async a => ({ kind: 'call', tool: a.name === 'a' ? 'b' : 'a', args: { request: 'loop' } }) } });
let cycleOk = false; try { await loopRt.run('loop'); } catch (e) { cycleOk = e.code === 'cycle'; }
t('cycle stopped with visible error', cycleOk);

console.log(`\nTOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

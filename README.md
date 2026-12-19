# AgentPort — trust & portability workbench for the open agentic web

Entry for the **Open Agentic Web Challenge** (Cognizant AI Lab × MIT NANDA × Mozilla Otari × AWS, on Devpost).
Deadline: **2027-01-11 16:00 UTC**. Prizes: $5,000 / $3,000 / $2,000 cash + Otari credits.

AgentPort is itself a conforming agent site under the
[Worldwide Agentic Web MVP Specification 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md),
and a tool for everyone else building one:

- **Published portable network** — `site/portability_auditor.network.json` (data-only Neuro SAN-style graph:
  front agent `auditor` → `manifest_inspector`, `network_validator`, `trust_reviewer`), indexed by
  `site/agent-manifest.json`, with peer bindings in `site/links.json`.
- **Browser runtime** — `site/runtime.js`: validates networks before any model call, runs the agent loop with
  delegation, enforces invocation/depth/remote/time budgets, stops composition cycles, gates every third-party
  contact behind explicit consent, filters private context (`sly_data`) by allowlist, and keeps BYOK credentials
  attached only to the visitor's selected router.
- **Pluggable inference** — built-in deterministic local planner (full graph + grounded site actions, zero API
  keys, zero inference network calls) or visitor BYOK with any OpenAI-compatible router (Otari, OpenAI,
  OpenRouter…). A loaded peer inherits the caller's router; peer router metadata is informational only.
- **Conformance auditor** — run the spec §6 interoperability checklist against any agent-site URL and get a
  pass/fail report (manifest validity, network validity, front-agent resolution, router/peer-policy metadata,
  links map, plus live trust self-tests).
- **Peer composition demo** — `site/peer/` publishes a second network (`city_guide`). The runtime resolves it by
  exact name from its manifest, loads it into the caller's browser after consent, and runs it locally.
- **Failure modes** — one-click demos execute the real code paths: invalid network, composition cycle,
  over-budget request, denied origin — each stops with a visible error.

## Run locally

```bash
cd site && python3 -m http.server 8000   # open http://localhost:8000
node ../test/run-tests.mjs               # 10 automated checks (see test/test-output.txt)
```

## Deploy (free, static)

Push `site/` to any static HTTPS host (GitHub Pages, Netlify, Cloudflare Pages). For true cross-origin peer
composition, host `site/peer/` on a second origin (e.g. a second GitHub Pages repo) and paste its
`…/city_guide` URL into the peer loader; the runtime also accepts any conforming third-party peer URL.
Note: cross-origin artifact fetches require the peer host to send CORS headers
(`Access-Control-Allow-Origin: *`); GitHub Pages does this for public repos' raw content via
`raw.githubusercontent.com` — if in doubt, test with the conformance panel.

## Spec conformance map

| Spec requirement | Where |
|---|---|
| Data-only portable network, schemas, front agent (§2) | `portability_auditor.network.json`, `validateNetwork` |
| Manifest + links.json public files (§3.3) | `agent-manifest.json`, `links.json` |
| Peer loading: exact name, consent, local execution (§3.2) | `resolvePeerNetwork`, `runPeer` |
| Budgets, cycle stop, fail-closed (§3.1, §5) | `createRuntime` limits + error codes |
| Pluggable inference + BYOK isolation (§4) | `createLocalPlanner`, `createByokInference` |
| Private-context deny-by-default (§5) | `filterPrivateContext` |
| §6 interoperability checks | conformance panel + `runConformance` + tests |

License: Apache-2.0.

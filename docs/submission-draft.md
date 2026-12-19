# Devpost submission draft — Open Agentic Web Challenge

**Project name:** AgentPort — trust & portability workbench for the open agentic web
**Tagline:** A conforming agent site that audits every other agent site: run portable networks in the browser, verify MVP 0.3 conformance, and compose peers under explicit consent.

## What it does
AgentPort publishes a portable multi-agent network (`portability_auditor`: front agent `auditor` delegating to `manifest_inspector`, `network_validator`, `trust_reviewer`) and a browser runtime that executes it entirely client-side. Visitors can (1) chat with the auditor, which fetches and validates real agent manifests/networks through registered site actions; (2) run the spec §6 conformance checklist against any agent-site URL; (3) load a peer network (`city_guide`, or any conforming third-party URL) into their own browser after an explicit consent prompt, watching private context get filtered by allowlist and the BYOK key stay bound to their own router; (4) trigger the four required failure modes (invalid network, cycle, over-budget, denied origin) and see each stop with a visible error. Inference is pluggable: a built-in deterministic planner runs the full graph with no API key, or visitors bring an OpenAI-compatible router key (Otari/OpenAI/OpenRouter).

## How it maps to the spec
Data-only Neuro SAN-style network + manifest + links.json (§2–§3.3); exact-name peer resolution with consent and local execution (§3.2); budgets, cycle detection, fail-closed errors (§3.1/§5); BYOK credential isolation (§4); sly_data deny-by-default filtering (§5); observable execution trace (§5). All seven §6 interoperability checks are demonstrated live in the UI and covered by an automated Node test suite (10/10 passing).

## Built with
Vanilla JavaScript ES modules, JSON Schema-style invocation schemas, static hosting (no backend). No third-party scripts.

## Links to fill at submission
- Public site URL: <GitHub Pages URL after deploy>
- Repo: <GitHub repo URL>
- Demo video (<2 min, YouTube): <link> — script in demo-script.md
- Otari: if BYOK was tested with Otari during development, add account email + one-sentence Otari feedback (optional prize consideration).

## Demo video script (<2:00, entrant narrates in own voice)
- 0:00–0:15 "This is AgentPort, an agent site that audits agent sites." Show the network graph + manifest files.
- 0:15–0:45 Click "Audit this very site" — show delegation trace and the VALID report composed from real fetches.
- 0:45–1:10 Conformance panel: 12/12 checks pass. Then click "Denied origin" failure demo — visible error, no fetch made.
- 1:10–1:40 Load peer `city_guide`: consent dialog (origin + purpose), approve, ask for a hotel — peer runs locally; trace shows only `visitor_locale` forwarded, secret withheld.
- 1:40–2:00 BYOK settings: key stored locally, sent only to the chosen router. Close: "Portable networks, browser execution, consent-first trust — that's the open agentic web."

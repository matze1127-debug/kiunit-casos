# kiunit — CasOS App Catalog

This repository is the **CasOS-compatible output** of the KI Unit catalog. The upstream Insula repository remains the source of truth and is never modified by this project.

- Source: https://github.com/matze1127-debug/ki-unit-insula-100
- Output: `template/<app-id>/index.yaml` (CasOS / Sealos template format), including CasOS app-manager labels and native `App` resources for public web apps
- Catalog name: **kiunit**
- Total source applications: **105**
- Generated CasOS templates: **105**
- CasOS manager labels: **105/105**
- CasOS `App` resources: **104/105** (the internal Grafana MCP service has no public ingress and therefore no clickable app link)
- Akkudoktor EOS is included as `kiunit-eos`: official image, internal REST API, public TLS dashboard, per-installation session secret and persistent `/data` volume. Runtime testing is still pending.
- HaVeWa / Hausverwaltung is included as `kiunit-havewa`: https://github.com/fgilde/hausverwaltung
- CasOS Ollama is pre-wired by default in ten apps: Open WebUI, AnythingLLM (chat + embeddings), Paperless-AI (chat + RAG embeddings), Paperless-ngx built-in AI, Agent Zero (chat model), Vane (Ollama API address), Khoj (OpenAI-compatible API address) and Langflow Assistant (Ollama base URL), AutoGen Studio (OpenAI-compatible default endpoint) and Node-RED (OLLAMA_BASE_URL for flows). They use the internal service `ai-hxclg2-ollama.default.svc.cluster.local:11434`, chat model `mistral-5-nano:95b-a7b-q4_K_M` (65,536 context tokens where supported), and embedding model `nomic-embed-text:latest` where applicable. No Ollama port is exposed publicly.
- App-internal steps remain for Vane model selection, Khoj model assignment, Langflow components in each flow, n8n credentials/nodes, Node-RED flows and AutoGen Studio model clients.
- Hermes is deliberately not auto-configured until the Ollama server is confirmed to provide at least 64k context. Setting a context value in Hermes alone does not increase Ollama's server-side context.
- Apps such as EOS, Docling and Kokoro Web are not general chat-model clients; the current Qdrant MCP template uses FastEmbed rather than Ollama embeddings.

## Build

GitHub Actions fetches the complete source repository, discovers every `kiunit-*/manifest.json`, converts it and publishes the generated CasOS templates plus `catalog-report.json`. The workflow derives its expected catalog size from `source/apps.json` and performs EOS-specific structural checks.

Manual build:

```bash
git clone https://github.com/matze1127-debug/ki-unit-insula-100.git source
node adapter/build.js source
```

The builder uses `adapter/converter.js` and produces CasOS template files under `template/` plus a per-app report.

## Conversion policy

The adapter maps supported component images, commands, arguments, ports, services, HTTP ingress, persistent volume claims, resource requests, health checks, generated secrets, environment variables and declared user parameters. Kubernetes workload kinds are mapped to Deployment, StatefulSet or Job.

Features without a safe direct mapping are flagged in `catalog-report.json` and the affected template is marked `draft: true`. In particular, seven source apps still use build/replace placeholder images and Jitsi requires host-port publishing, which CasOS template conversion does not provide. Those eight templates are intentionally drafts.

JSON objects separated by YAML document markers are valid YAML 1.2 and are used to keep the generated resources machine-readable without hand-built YAML quoting.

## Validation status

- Static inventory: 105/105 source manifests expected.
- Output inventory: 105/105 generated `template/<id>/index.yaml` paths expected after the current build.
- Runtime deployment: not tested.
- CasOS Preview: not tested.
- EOS API/dashboard routing and persistence: statically checked by CI; runtime behavior still requires deployment testing.

The upstream catalog flags n8n for a separate license review; this is recorded in `catalog-report.json`. The generated templates are a complete static conversion, **not a production certification**. Review the report and use CasOS Preview before deploying. Database initialization logic, custom image builds, host networking, and app-specific bootstrap assumptions may still require individual attention.

## CasOS source configuration

Configure the existing CasOS App Store template repository to use:

- Repository: `https://github.com/matze1127-debug/kiunit-casos`
- Branch: `main`
- Catalog display name: `kiunit`

The generated templates live under `template/`, matching the CasOS template sync layout.

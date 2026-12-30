# kiunit — CasOS App Catalog

This repository is the **CasOS-compatible output** of the KI Unit catalog. The upstream Insula repository remains the source of truth and is never modified by this project.

- Source: https://github.com/matze1127-debug/ki-unit-insula-100
- Output: `template/<app-id>/index.yaml` (CasOS / Sealos template format)
- Catalog name: **kiunit**
- Additional app already present upstream: HaVeWa / Hausverwaltung (`kiunit-havewa`, https://github.com/fgilde/hausverwaltung)

## Build

GitHub Actions fetches the complete source repository, discovers every `kiunit-*/manifest.json`, converts it and publishes the generated CasOS templates plus `catalog-report.json`.

Manual build:

```bash
python -m pip install PyYAML==6.0.2
git clone https://github.com/matze1127-debug/ki-unit-insula-100.git source
python adapter/convert.py --source source
```

## Conversion and safety policy

The adapter maps supported component images, commands, arguments, ports, services, HTTP ingress, persistent volume claims, resource requests, health checks, fixed/generated environment variables and declared user parameters.

The adapter does **not** silently discard unsupported semantics. It records warnings in `catalog-report.json` and marks affected templates as `draft: true`. Draft templates require manual review before deployment. In particular, custom init logic, cross-component dependencies, custom networking, advanced security policies, jobs/cronjobs, and special runtime features may need a hand-authored CasOS equivalent.

Static conversion is not a runtime test. No template is claimed to be production-tested merely because YAML was generated. Review `catalog-report.json` and run CasOS Preview before deploying any app.

## CasOS source configuration

Configure the existing CasOS App Store template repository to use:

- Repository: `https://github.com/matze1127-debug/kiunit-casos`
- Branch: `main`
- Catalog display name: `kiunit`

The generated templates are stored under `template/`, matching the CasOS template sync layout.

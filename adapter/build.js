#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const buildTemplate = require("./converter.js");

// Catalog source is fetched from ki-unit-insula-100; new manifest directories are discovered automatically.
const sourceRoot = path.resolve(process.argv[2] || "source");
const outputRoot = path.resolve("template");
const report = {
  source: "https://github.com/matze1127-debug/ki-unit-insula-100",
  catalog: "kiunit",
  total_manifests: 0,
  converted: 0,
  draft: 0,
  ready_static: 0,
  errors: [],
  apps: []
};

if (!fs.existsSync(sourceRoot)) throw new Error("Source directory not found: " + sourceRoot);
const appIndexPath = path.join(sourceRoot, "apps.json");
const sourceAppIndex = fs.existsSync(appIndexPath) ? JSON.parse(fs.readFileSync(appIndexPath, "utf8")) : { apps: [] };
const licenseMap = Object.fromEntries((sourceAppIndex.apps || []).map(x => [x.id, !!x.licenseAttention]));
const entries = fs.readdirSync(sourceRoot, { withFileTypes: true })
  .filter(x => x.isDirectory() && x.name.startsWith("kiunit-"))
  .sort((a,b) => a.name.localeCompare(b.name));

for (const entry of entries) {
  const dir = entry.name;
  const manifestPath = path.join(sourceRoot, dir, "manifest.json");
  if (!fs.existsSync(manifestPath)) continue;
  report.total_manifests++;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const files = new Set(fs.readdirSync(path.join(sourceRoot, dir)).map(x => dir + "/" + x));
    const result = buildTemplate(manifest, dir, files);
    const target = path.join(outputRoot, manifest.code || dir, "index.yaml");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, result.content, "utf8");
    report.apps.push({ ...result.record, license_attention: !!licenseMap[dir] });
    report.converted++;
    if (result.record.draft) report.draft++; else report.ready_static++;
  } catch (error) {
    report.errors.push({ app: dir, error: String(error && error.message || error) });
  }
}
report.errors_count = report.errors.length;
report.license_review_apps = report.apps.filter(x => x.license_attention).map(x => x.id);
report.casos_management = {
  resource_manager_labels: report.apps.filter(x => x.casos_manager_labels).length,
  app_resources: report.apps.filter(x => x.casos_app_resource).length,
  without_public_app_link: report.apps.filter(x => !x.casos_app_resource).map(x => x.id)
};
report.warning_count = report.apps.reduce((n, a) => n + (a.warnings || []).length, 0);
fs.writeFileSync("catalog-report.json", JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(JSON.stringify({
  total_manifests: report.total_manifests,
  converted: report.converted,
  draft: report.draft,
  ready_static: report.ready_static,
  warning_count: report.warning_count,
  errors_count: report.errors_count,
  app_resources: report.casos_management.app_resources,
  license_review_apps: report.license_review_apps
}, null, 2));
if (report.errors.length || report.converted !== report.total_manifests) process.exit(1);

// Rebuild trigger: EOS manifest was updated; CI validates its public dashboard and private API routing.

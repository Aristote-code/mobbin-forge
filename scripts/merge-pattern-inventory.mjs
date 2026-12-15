#!/usr/bin/env node
// Adds the runner-owned `source` block to model-written pattern inventories and
// checks their shape. Usage:
//   node scripts/merge-pattern-inventory.mjs <manifest.json> <rawDir> <outDir> <model>
// The manifest comes from the batch prep step (screen_id, app, platform,
// app_version_id, mobbin_tags, flows). Images are never copied into outDir.
import fs from "node:fs";
import path from "node:path";

const [manifestPath, rawDir, outDir, model] = process.argv.slice(2);
if (!manifestPath || !rawDir || !outDir || !model) {
  console.error("usage: merge-pattern-inventory.mjs <manifest.json> <rawDir> <outDir> <model>");
  process.exit(2);
}

import { problems } from "./inventory/schema.mjs";

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
fs.mkdirSync(outDir, { recursive: true });
let ok = 0, bad = 0, missing = 0;
for (const m of manifest) {
  const rawFile = path.join(rawDir, `${m.screen_id}.json`);
  if (!fs.existsSync(rawFile)) { missing++; console.log(`MISSING ${m.screen_id}`); continue; }
  const raw = JSON.parse(fs.readFileSync(rawFile, "utf8"));
  const issues = problems(raw);
  const record = {
    source: {
      provider: "mobbin",
      screen_id: m.screen_id,
      app: m.app,
      platform: m.platform,
      app_version_id: m.app_version_id,
      flows: m.flows,
      mobbin_tags: m.mobbin_tags,
      defined_by: model,
      defined_at: new Date().toISOString().slice(0, 10),
      review_status: "unreviewed",
      image_stored: false,
    },
    ...raw,
    ...(issues.length ? { schema_issues: issues } : {}),
  };
  fs.writeFileSync(path.join(outDir, `${m.screen_id}.json`), JSON.stringify(record, null, 2) + "\n");
  if (issues.length) { bad++; console.log(`ISSUES ${m.screen_id}: ${issues.join("; ")}`); }
  else { ok++; console.log(`ok ${m.screen_id} ${raw.screen?.name ?? "skipped"} (${raw.ui_patterns?.length ?? 0} ui, ${raw.ux_patterns?.length ?? 0} ux)`); }
}
console.log(`\n${ok} clean, ${bad} with issues, ${missing} missing`);

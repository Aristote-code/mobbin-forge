// Re-runs the schema check on saved records (after the check changes).
import fs from "node:fs"; import path from "node:path";
import { problems } from "./schema.mjs";
const root = path.resolve(process.argv[2] ?? "output/catalog"); let changed = 0;
for (const p of fs.readdirSync(root)) { const pd = path.join(root, p); if (!fs.statSync(pd).isDirectory()) continue;
  for (const a of fs.readdirSync(pd)) { const sd = path.join(pd, a, "screens"); if (!fs.existsSync(sd)) continue;
    for (const f of fs.readdirSync(sd)) { const file = path.join(sd, f); const r = JSON.parse(fs.readFileSync(file, "utf8"));
      const { schema_issues, ...rest } = r; const now = problems(rest);
      if (JSON.stringify(now) !== JSON.stringify(schema_issues ?? [])) { changed++;
        fs.writeFileSync(file, JSON.stringify(now.length ? { ...rest, schema_issues: now } : rest, null, 2) + "\n"); } } } }
console.log(`updated ${changed} records`);

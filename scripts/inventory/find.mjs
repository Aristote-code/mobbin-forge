// Quick keyword search over finished screen records: node scripts/inventory/find.mjs "vertical slider bottom sheet"
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const root = "output/catalog", q = process.argv.slice(2).join(" ").toLowerCase();
const terms = q.split(/\s+/).filter((t) => t.length > 2);
const hits = [];
for (const plat of ["ios", "android", "web"]) {
  const pd = join(root, plat); if (!existsSync(pd)) continue;
  for (const app of readdirSync(pd)) {
    const sd = join(pd, app, "screens"); if (!existsSync(sd)) continue;
    for (const f of readdirSync(sd)) {
      const r = JSON.parse(readFileSync(join(sd, f), "utf8"));
      let score = 0; const matched = new Set();
      for (const p of r.ui_patterns ?? []) {
        const strong = [p.name, ...(p.aliases ?? [])].join(" ").toLowerCase();
        const weak = [p.looks_like, p.problem_solved, p.notable].join(" ").toLowerCase();
        for (const t of terms) {
          if (strong.includes(t)) { score += p.prominence === "primary" ? 3 : 2; matched.add(p.name); }
          else if (weak.includes(t)) score += 1;
        }
      }
      const rest = JSON.stringify([r.screen, r.search_phrases, r.ux_patterns]).toLowerCase();
      for (const t of terms) if (rest.includes(t)) score += 1;
      if (score) hits.push({ score, app: r.source.app, plat, name: r.screen?.name, id: r.source.screen_id, matched: [...matched] });
    }
  }
}
hits.sort((a, b) => b.score - a.score);
for (const h of hits.slice(0, 10))
  console.log(`${h.score}\t${h.app} (${h.plat}) — ${h.name}\n\thttps://mobbin.com/screens/${h.id}\n\tpatterns: ${h.matched.join(", ")}`);

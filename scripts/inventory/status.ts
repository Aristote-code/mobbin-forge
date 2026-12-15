// Progress of the catalog run: apps and screens done per platform.
import fs from "node:fs";
import path from "node:path";
const OUT = path.resolve(process.argv[2] ?? "output/catalog");
for (const platform of ["ios", "android", "web"]) {
  const listFile = path.join(OUT, `apps-${platform}.json`);
  const apps = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, "utf8")).length : 0;
  const pdir = path.join(OUT, platform);
  let started = 0, done = 0, screens = 0, total = 0, skipped = 0, issues = 0, reviewed = 0;
  for (const d of fs.existsSync(pdir) ? fs.readdirSync(pdir) : []) {
    started++;
    if (fs.existsSync(path.join(pdir, d, "DONE"))) done++;
    const mf = path.join(pdir, d, "manifest.json");
    if (fs.existsSync(mf)) total += JSON.parse(fs.readFileSync(mf, "utf8")).total;
    // Finished apps keep a cached tally (stats.json, newer than DONE) so status stays fast.
    const cache = path.join(pdir, d, "stats.json"), doneFile = path.join(pdir, d, "DONE");
    let st: { screens: number; skipped: number; issues: number; reviewed: number } | undefined;
    if (fs.existsSync(cache) && fs.existsSync(doneFile) && fs.statSync(cache).mtimeMs >= fs.statSync(doneFile).mtimeMs)
      st = JSON.parse(fs.readFileSync(cache, "utf8"));
    if (!st) {
      st = { screens: 0, skipped: 0, issues: 0, reviewed: 0 };
      const sd = path.join(pdir, d, "screens");
      for (const f of fs.existsSync(sd) ? fs.readdirSync(sd) : []) {
        st.screens++;
        try {
          const r = JSON.parse(fs.readFileSync(path.join(sd, f), "utf8"));
          if (r.skipped) st.skipped++;
          if (r.schema_issues) st.issues++;
          if (r.source.review_status !== "unreviewed") st.reviewed++;
        } catch {}
      }
      if (fs.existsSync(doneFile)) fs.writeFileSync(cache, JSON.stringify(st));
    }
    screens += st.screens; skipped += st.skipped; issues += st.issues; reviewed += st.reviewed;
  }
  console.log(`${platform}: apps ${done} done / ${started} started / ${apps} listed · screens ${screens} defined of ${total} in started apps (${skipped} placeholder-skipped, ${issues} with schema issues, ${reviewed} reviewed)`);
}
const fails = path.join(OUT, "failures.jsonl");
console.log(`failures: ${fs.existsSync(fails) ? fs.readFileSync(fails, "utf8").trim().split("\n").length : 0}`);
const log = path.join(OUT, "run.log");
if (fs.existsSync(log)) console.log("\nlast log lines:\n" + fs.readFileSync(log, "utf8").trim().split("\n").slice(-5).join("\n"));

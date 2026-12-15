#!/usr/bin/env tsx
// Haiku vs Sonnet bake-off for screen definitions. Picks 20 existing Sonnet
// records (seeded), re-defines them with Haiku using the exact catalog prompt,
// has Opus judge both blind (A/B shuffled), and writes output/bakeoff/report.md.
//
//   npx tsx scripts/inventory/bakeoff.ts [--n 20] [--seed 42] [--concurrency 3]
//
// Re-runnable: existing haiku/judge outputs are reused. Images live only in a temp dir.
// Logic below is copied from run.ts (which must not be touched while it runs).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { client } from "./client.js";
// @ts-expect-error plain JS module
import { problems } from "./schema.mjs";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
const N = Number(args.get("n") ?? 20);
const SEED = Number(args.get("seed") ?? 42);
const CONCURRENCY = Number(args.get("concurrency") ?? 3);
const CATALOG = path.resolve("output/catalog/ios");
const OUT = path.resolve("output/bakeoff");
const MOBBIN_GAP_MS = 800;

const c: any = client();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));
const writeJson = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + ".tmp", JSON.stringify(v, null, 2) + "\n");
  fs.renameSync(f + ".tmp", f);
};
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

// seeded RNG (mulberry32)
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(SEED);
const shuffle = <T>(xs: T[]) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

// ---- prompt (same as run.ts) ----
const doc = fs.readFileSync(path.resolve("docs/screen-definition-prompt.md"), "utf8");
const PROMPT = doc.match(/## The prompt\s+```\n([\s\S]*?)```/)![1];
function contextFor(m: any, manifest: any): string {
  const f = m.flows[0];
  const summary = (id: string | null) => (id ? `another screen in this flow (Mobbin tags: ${(manifest.tags[id] ?? []).join(", ") || "none"})` : "none");
  return PROMPT
    .replace("{app}", m.app).replace("{platform}", m.platform)
    .replace("{flow_title}", f?.flow ?? "none").replace("{position}", f ? `${f.step} of ${f.of}` : "n/a")
    .replace("{previous_summary}", summary(f?.previous_screen_id ?? null))
    .replace("{next_summary}", summary(f?.next_screen_id ?? null));
}
function extractJson(text: string): any | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try { return JSON.parse(body); } catch { return null; }
}

// ---- Mobbin, spaced ----
let lastMobbin = 0;
let mobbinChain: Promise<unknown> = Promise.resolve();
function mobbin<T>(fn: () => Promise<T>): Promise<T> {
  const p = mobbinChain.then(async () => {
    for (let attempt = 1; ; attempt++) {
      const wait = lastMobbin + MOBBIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastMobbin = Date.now();
      try { return await fn(); } catch (e) {
        if (attempt >= 4) throw e;
        log(`mobbin failed (attempt ${attempt}): ${String(e).slice(0, 150)}`);
        await sleep(10_000 * attempt);
      }
    }
  });
  mobbinChain = p.catch(() => {});
  return p;
}

// ---- claude CLI ----
type Call = { ok: boolean; text: string; seconds: number; cost_usd: number | null; usage: any; model: string | null; error?: string };
function callClaude(prompt: string, cwd: string, model: string): Promise<Call> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn("claude", [
      "-p", prompt, "--model", model, "--effort", "medium", "--allowedTools", "Read",
      "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--disable-slash-commands",
      "--no-session-persistence", "--output-format", "json",
    ], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 10 * 60_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", () => {
      clearTimeout(timer);
      let j: any = null;
      try { j = JSON.parse(out); } catch { /* not JSON */ }
      const seconds = (Date.now() - t0) / 1000;
      const base = { seconds, cost_usd: j?.total_cost_usd ?? null, usage: j?.usage ?? null, model: Object.keys(j?.modelUsage ?? {})[0] ?? null };
      if (j && !j.is_error) return resolve({ ok: true, text: String(j.result ?? ""), ...base });
      resolve({ ok: false, text: "", error: String(j?.result ?? out + err).slice(0, 300), ...base });
    });
  });
}
async function call(prompt: string, cwd: string, model: string): Promise<Call> {
  let r: Call;
  for (let attempt = 1; ; attempt++) {
    r = await callClaude(prompt, cwd, model);
    if (r.ok || attempt >= 3) return r;
    log(`${model} error (attempt ${attempt}): ${r.error}`);
    await sleep(30_000 * attempt);
  }
}

// ---- selection ----
const BUCKETS: [string, RegExp][] = [
  ["onboarding", /onboard|welcome|splash|sign ?up|log ?in|intro|permission|paywall/i],
  ["form", /form|input|entry|edit|compose|checkout|settings/i],
  ["sheet", /sheet|modal|dialog|popover|alert|menu/i],
  ["dashboard", /dashboard|home|overview|portfolio|summary|feed/i],
  ["list", /list|search|results|catalog|browse|grid/i],
];
const bucketOf = (rec: any) => {
  const s = `${rec.screen?.type ?? ""} ${rec.screen?.name ?? ""}`;
  return BUCKETS.find(([, re]) => re.test(s))?.[0] ?? "other";
};

type Pick = { appDir: string; file: string; rec: any; bucket: string };
function select(): Pick[] {
  const apps = fs.readdirSync(CATALOG).filter((d) => fs.existsSync(path.join(CATALOG, d, "manifest.json"))).sort();
  const pool: Pick[] = [];
  for (const d of apps) {
    const sd = path.join(CATALOG, d, "screens");
    if (!fs.existsSync(sd)) continue;
    for (const f of fs.readdirSync(sd).filter((x) => x.endsWith(".json")).sort()) {
      const rec = readJson(path.join(sd, f));
      if (rec.skipped || !/sonnet/i.test(rec.source?.defined_by ?? "")) continue;
      pool.push({ appDir: d, file: path.join(sd, f), rec, bucket: bucketOf(rec) });
    }
  }
  // Take 10 apps with >= 20 Sonnet records, 2 screens each, rotating bucket targets.
  const byApp = new Map<string, Pick[]>();
  for (const p of pool) byApp.set(p.appDir, [...(byApp.get(p.appDir) ?? []), p]);
  const eligible = shuffle([...byApp.keys()].filter((a) => byApp.get(a)!.length >= 20).sort());
  const nApps = Math.max(8, Math.ceil(N / 2));
  const chosenApps = eligible.slice(0, nApps);
  const order = ["list", "form", "sheet", "onboarding", "dashboard"];
  const picks: Pick[] = [];
  let k = 0;
  for (let round = 0; picks.length < N && round < 10; round++) {
    for (const a of chosenApps) {
      if (picks.length >= N) break;
      const want = order[k++ % order.length];
      const cands = shuffle(byApp.get(a)!.filter((p) => !picks.includes(p)));
      const p = cands.find((x) => x.bucket === want) ?? cands.find((x) => !picks.some((q) => q.bucket === x.bucket && q.appDir === a)) ?? cands[0];
      if (p) picks.push(p);
    }
  }
  return picks;
}

// ---- judge prompt ----
const JUDGE = `You are judging two structured definitions (A and B) of the same mobile app screenshot. They were written for a UI pattern catalog that designers search. Read ./screen.png carefully, then compare each record against what is actually visible.

For each record give:
- score: 1-10 overall quality (accuracy, completeness of UI patterns, specificity of looks_like/anatomy, usefulness for search)
- missed_patterns: real UI patterns/components clearly visible in the screenshot that the record does not list (short names)
- wrong_patterns: patterns the record claims that are wrong or not visible (short names)
- vague_descriptions: count of ui_patterns whose looks_like/anatomy is too generic to tell this screen apart

Output ONLY strict JSON, no prose:
{"A":{"score":0,"missed_patterns":[],"wrong_patterns":[],"vague_descriptions":0},"B":{"score":0,"missed_patterns":[],"wrong_patterns":[],"vague_descriptions":0},"better":"A"|"B"|"tie","reason":"one line"}`;

const strip = (rec: any) => { const { source, schema_issues, ...rest } = rec; return rest; };

async function processOne(p: Pick, manifests: Map<string, any>) {
  const sid = p.rec.source.screen_id;
  const haikuFile = path.join(OUT, "haiku", `${sid}.json`);
  const judgeFile = path.join(OUT, "judge", `${sid}.json`);
  if (fs.existsSync(haikuFile) && fs.existsSync(judgeFile)) return;
  const manifest = manifests.get(p.appDir)!;
  const m = manifest.screens.find((s: any) => s.screen_id === sid);
  if (!m) throw new Error(`screen ${sid} not in manifest`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mobbin-bakeoff-"));
  try {
    const img: any = await mobbin(() => c.fetchScreenImage(m.screen_url));
    const src = path.join(tmp, "src." + (img.mimeType.split("/")[1] ?? "img"));
    fs.writeFileSync(src, img.buffer);
    await new Promise((r) => spawn("sips", ["-s", "format", "png", "-Z", "1568", src, "--out", path.join(tmp, "screen.png")]).on("close", r));
    fs.rmSync(src);

    let haiku: any;
    if (fs.existsSync(haikuFile)) haiku = readJson(haikuFile);
    else {
      const base = contextFor(m, manifest) + "\nThe screenshot is the file ./screen.png in the current directory. Read it, then output ONLY the JSON.";
      const r = await call(base, tmp, "haiku");
      const rec = r.ok ? extractJson(r.text) : null;
      haiku = {
        bakeoff: { screen_id: sid, app: m.app, app_dir: p.appDir, bucket: p.bucket, ok: !!rec, model: r.model, seconds: r.seconds, cost_usd: r.cost_usd, usage: r.usage, error: r.ok ? (rec ? undefined : "no JSON") : r.error, schema_issues: rec ? problems(rec) : ["no JSON"] },
        record: rec,
      };
      writeJson(haikuFile, haiku);
      log(`haiku ${m.app} ${sid}: ${rec ? "ok" : "FAILED"} ${r.seconds.toFixed(1)}s`);
    }
    if (!haiku.record) return;

    const haikuIsA = rand() < 0.5;
    const A = haikuIsA ? haiku.record : strip(p.rec);
    const B = haikuIsA ? strip(p.rec) : haiku.record;
    const prompt = `${JUDGE}\n\nRECORD A:\n${JSON.stringify(A)}\n\nRECORD B:\n${JSON.stringify(B)}`;
    const r = await call(prompt, tmp, "opus");
    const v = r.ok ? extractJson(r.text) : null;
    writeJson(judgeFile, { screen_id: sid, mapping: { A: haikuIsA ? "haiku" : "sonnet", B: haikuIsA ? "sonnet" : "haiku" }, seconds: r.seconds, cost_usd: r.cost_usd, verdict: v, error: v ? undefined : r.error ?? "no JSON", raw: v ? undefined : r.text.slice(0, 2000) });
    log(`judge ${m.app} ${sid}: ${v ? `better=${v.better}` : "FAILED"}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- report ----
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "n/a");
function report(picks: Pick[]) {
  const rows: any[] = [];
  for (const p of picks) {
    const sid = p.rec.source.screen_id;
    const hf = path.join(OUT, "haiku", `${sid}.json`), jf = path.join(OUT, "judge", `${sid}.json`);
    const h = fs.existsSync(hf) ? readJson(hf) : null;
    const j = fs.existsSync(jf) ? readJson(jf) : null;
    const v = j?.verdict;
    const side = (who: string) => (v && j ? v[j.mapping.A === who ? "A" : "B"] : null);
    const winner = v ? (v.better === "tie" ? "tie" : j.mapping[v.better]) : null;
    rows.push({
      sid, app: p.rec.source.app, bucket: p.bucket, type: p.rec.screen?.type ?? "",
      s: side("sonnet"), h: side("haiku"), winner, reason: v?.reason ?? (j?.error ?? h?.bakeoff?.error ?? "missing"),
      sIssues: problems(p.rec).length, hIssues: h?.record ? problems(h.record).length : null,
      sPat: p.rec.ui_patterns?.length ?? 0, hPat: h?.record?.ui_patterns?.length ?? null,
      hSec: h?.bakeoff?.seconds ?? null, hCost: h?.bakeoff?.cost_usd ?? null, jCost: j?.cost_usd ?? null,
    });
  }
  const judged = rows.filter((r) => r.s && r.h);
  const num = (xs: any[]) => xs.filter((x) => typeof x === "number");
  const wins = rows.filter((r) => r.winner === "haiku").length, losses = rows.filter((r) => r.winner === "sonnet").length, ties = rows.filter((r) => r.winner === "tie").length;
  const totals = [
    ["Mean judge score (1-10)", f1(mean(judged.map((r) => r.s.score))), f1(mean(judged.map((r) => r.h.score)))],
    ["Mean missed patterns", f1(mean(judged.map((r) => r.s.missed_patterns?.length ?? 0))), f1(mean(judged.map((r) => r.h.missed_patterns?.length ?? 0)))],
    ["Mean wrong patterns", f1(mean(judged.map((r) => r.s.wrong_patterns?.length ?? 0))), f1(mean(judged.map((r) => r.h.wrong_patterns?.length ?? 0)))],
    ["Mean vague descriptions", f1(mean(judged.map((r) => r.s.vague_descriptions ?? 0))), f1(mean(judged.map((r) => r.h.vague_descriptions ?? 0)))],
    ["Records with schema issues", String(rows.filter((r) => r.sIssues > 0).length), String(rows.filter((r) => (r.hIssues ?? 1) > 0).length)],
    ["Total schema issues", String(rows.reduce((a, r) => a + r.sIssues, 0)), String(rows.reduce((a, r) => a + (r.hIssues ?? 0), 0))],
    ["Mean ui_patterns count", f1(mean(rows.map((r) => r.sPat))), f1(mean(num(rows.map((r) => r.hPat))))],
    ["Mean seconds per screen", "n/a (not recorded in catalog)", f1(mean(num(rows.map((r) => r.hSec))))],
    ["Mean CLI cost per screen (USD)", "n/a", (() => { const x = num(rows.map((r) => r.hCost)); return x.length ? mean(x).toFixed(4) : "n/a"; })()],
    ["Wins (judge preferred)", String(losses), String(wins)],
  ];
  const examples = [...judged].filter((r) => r.h.missed_patterns?.length).sort((a, b) => b.h.missed_patterns.length - a.h.missed_patterns.length).slice(0, 3);
  const md = [
    `# Haiku vs Sonnet bake-off`, ``,
    `${rows.length} screens across ${new Set(rows.map((r) => r.app)).size} iOS apps (seed ${SEED}). Haiku re-ran the exact catalog prompt; Opus judged both blind (A/B order randomised, mapping in judge/*.json). Judged: ${judged.length}/${rows.length}.`, ``,
    `## Totals`, ``, `| Metric | Sonnet | Haiku |`, `|---|---|---|`,
    ...totals.map((t) => `| ${t.join(" | ")} |`), ``,
    `Haiku wins / losses / ties: **${wins} / ${losses} / ${ties}**`, ``,
    `## Per screen`, ``,
    `| App | Bucket | Screen type | Sonnet | Haiku | Missed S/H | Wrong S/H | Patterns S/H | Schema issues S/H | Haiku s | Winner | Reason |`,
    `|---|---|---|---|---|---|---|---|---|---|---|---|`,
    ...rows.map((r) => `| ${r.app} | ${r.bucket} | ${String(r.type).replace(/\|/g, "/")} | ${r.s?.score ?? "-"} | ${r.h?.score ?? "-"} | ${r.s?.missed_patterns?.length ?? "-"}/${r.h?.missed_patterns?.length ?? "-"} | ${r.s?.wrong_patterns?.length ?? "-"}/${r.h?.wrong_patterns?.length ?? "-"} | ${r.sPat}/${r.hPat ?? "-"} | ${r.sIssues}/${r.hIssues ?? "-"} | ${r.hSec?.toFixed(0) ?? "-"} | ${r.winner ?? "-"} | ${String(r.reason).replace(/\|/g, "/").replace(/\n/g, " ")} |`), ``,
    `## What Haiku missed (3 examples)`, ``,
    ...examples.flatMap((r) => [`- **${r.app}** (${r.type}, \`${r.sid}\`, Sonnet ${r.s.score} vs Haiku ${r.h.score}): missed ${r.h.missed_patterns.join("; ")}.${r.h.wrong_patterns?.length ? ` Wrong: ${r.h.wrong_patterns.join("; ")}.` : ""}`]), ``,
  ].join("\n");
  fs.writeFileSync(path.join(OUT, "report.md"), md);
  console.log(md.split("## Per screen")[0]);
  console.log(md.split("## What Haiku missed (3 examples)")[1]);
}

// ---- main ----
const selFile = path.join(OUT, "selection.json");
let picks: Pick[];
if (fs.existsSync(selFile)) {
  // Reuse the frozen selection so re-runs score the same screens while the catalog grows.
  picks = readJson(selFile).map((s: any) => {
    const file = path.join(CATALOG, s.app_dir, "screens", `${s.screen_id}.json`);
    return { appDir: s.app_dir, file, rec: readJson(file), bucket: s.bucket };
  });
} else picks = select();
writeJson(path.join(OUT, "selection.json"), picks.map((p) => ({ screen_id: p.rec.source.screen_id, app: p.rec.source.app, app_dir: p.appDir, bucket: p.bucket, type: p.rec.screen?.type })));
log(`selected ${picks.length} screens from ${new Set(picks.map((p) => p.appDir)).size} apps: ${JSON.stringify(picks.reduce((a: any, p) => ((a[p.bucket] = (a[p.bucket] ?? 0) + 1), a), {}))}`);
if (!args.has("report-only")) {
  const manifests = new Map(picks.map((p) => [p.appDir, readJson(path.join(CATALOG, p.appDir, "manifest.json"))]));
  const queue = [...picks];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let p; (p = queue.shift()); ) {
      try { await processOne(p, manifests); } catch (e) { log(`${p.rec.source.screen_id} error: ${String(e).slice(0, 200)}`); }
    }
  }));
}
report(picks);
process.exit(0);

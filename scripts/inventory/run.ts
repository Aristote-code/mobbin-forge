#!/usr/bin/env tsx
// Catalog runner: defines every screen of every Mobbin app with the prompt in
// docs/screen-definition-prompt.md, one app at a time, through the `claude` CLI
// (your Claude Code login, no API key). Safe to stop and restart at any time:
// finished screens are skipped. When the model runs out of credits or hits a
// rate limit, it waits and retries instead of failing.
//
//   npx tsx scripts/inventory/run.ts [--platforms ios,android,web] [--model sonnet]
//     [--effort medium] [--concurrency 3] [--review-model opus] [--review-every 25]
//     [--app <appId>] [--limit <screens>] [--out output/catalog]
//
// Images are fetched live into a temp folder, read by the model, then deleted.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { client } from "./client.js";
// @ts-expect-error plain JS module
import { problems } from "./schema.mjs";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
const OUT = path.resolve(args.get("out") ?? "output/catalog");
const PLATFORMS = (args.get("platforms") ?? "ios,android,web").split(",");
const MODEL = args.get("model") ?? "sonnet";
const EFFORT = args.get("effort") ?? "medium";
const REVIEW_MODEL = args.get("review-model") ?? "opus";
const REVIEW_EVERY = Number(args.get("review-every") ?? 25);
const CONCURRENCY = Number(args.get("concurrency") ?? 3);
const ONLY_APP = args.get("app");
let remaining = args.has("limit") ? Number(args.get("limit")) : Infinity;
const MOBBIN_GAP_MS = 800; // spacing between Mobbin requests

const c: any = client();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, "run.log");
function log(msg: string) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  fs.appendFileSync(LOG, line + "\n");
}
const writeJson = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + ".tmp", JSON.stringify(v, null, 2) + "\n");
  fs.renameSync(f + ".tmp", f);
};
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));

// ---- prompt (kept in the doc, single source of truth) ----
const doc = fs.readFileSync(path.resolve("docs/screen-definition-prompt.md"), "utf8");
const PROMPT = doc.match(/## The prompt\s+```\n([\s\S]*?)```/)![1];

// ---- Mobbin access, spaced and retried ----
let lastMobbin = 0;
async function mobbin<T>(what: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const wait = lastMobbin + MOBBIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastMobbin = Date.now();
    try {
      return await fn();
    } catch (e) {
      const backoff = Math.min(30 * 60_000, 15_000 * 2 ** (attempt - 1));
      log(`mobbin ${what} failed (attempt ${attempt}): ${String(e).slice(0, 200)}; retry in ${backoff / 1000}s`);
      if (attempt >= 8) throw e;
      // Screens Mobbin only serves as a tiny preview stay that way; don't wait half an hour on them.
      if (String(e).includes("tiny preview") && attempt >= 2) throw e;
      await sleep(backoff);
    }
  }
}

// ---- app list per platform, cached ----
async function appsFor(platform: string): Promise<any[]> {
  const file = path.join(OUT, `apps-${platform}.json`);
  if (fs.existsSync(file)) return readJson(file);
  const apps: any[] = [];
  for (let pageIndex = 0; ; pageIndex++) {
    const r: any = await mobbin(`apps ${platform} p${pageIndex}`, () => c.searchApps({ platform, pageSize: 50, pageIndex }));
    const v = r.value ?? r;
    for (const a of v.data) apps.push({ id: a.id, name: a.appName, platform, app_version_id: a.appVersionId });
    if (!v.hasNextPage || v.data.length === 0) break;
  }
  writeJson(file, apps);
  log(`listed ${apps.length} ${platform} apps`);
  return apps;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "app";

// ---- per-app manifest ----
async function manifestFor(app: any, dir: string) {
  const file = path.join(dir, "manifest.json");
  if (fs.existsSync(file)) return readJson(file);
  const page: any = await mobbin(`app ${app.name}`, () => c.getAppPage({ platform: app.platform, appId: app.id }));
  const tagsById = new Map<string, string[]>();
  for (const s of page.screens) tagsById.set(s.id, [...(s.screenPatterns ?? []), ...(s.screenElements ?? [])]);
  const flowsById = new Map<string, any[]>();
  for (const f of page.flows ?? []) {
    const ids = (f.screens ?? []).map((s: any) => s.screenId);
    ids.forEach((id: string, i: number) => {
      const list = flowsById.get(id) ?? [];
      list.push({
        flow: f.name, actions: f.actions ?? [], step: i + 1, of: ids.length,
        previous_screen_id: ids[i - 1] ?? null, next_screen_id: ids[i + 1] ?? null,
      });
      flowsById.set(id, list);
    });
  }
  const screens = page.screens.map((s: any) => ({
    screen_id: s.id, app: page.appName ?? app.name, app_id: app.id, platform: app.platform,
    app_version_id: s.appVersionId ?? app.app_version_id, screen_url: s.screenUrl,
    width: s.width, height: s.height, restricted: s.restricted === true,
    mobbin_tags: { patterns: s.screenPatterns ?? [], elements: s.screenElements ?? [] },
    flows: flowsById.get(s.id) ?? [],
  }));
  const manifest = { app: page.appName ?? app.name, app_id: app.id, platform: app.platform, total: screens.length, screens, tags: Object.fromEntries(tagsById) };
  writeJson(file, manifest);
  return manifest;
}

// ---- model call through the claude CLI ----
type CallResult = { ok: true; text: string; model: string } | { ok: false; kind: "limit" | "auth" | "other"; detail: string };
function callClaude(prompt: string, cwd: string, model: string, effort: string): Promise<CallResult> {
  return new Promise((resolve) => {
    const child = spawn("claude", [
      "-p", prompt, "--model", model, "--effort", effort, "--allowedTools", "Read",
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
      const text = String(j?.result ?? out + err);
      const status = j?.api_error_status;
      if (j && !j.is_error) return resolve({ ok: true, text, model: Object.keys(j.modelUsage ?? {})[0] ?? model });
      if (status === 401 || /authenticat|log ?in|oauth/i.test(text)) return resolve({ ok: false, kind: "auth", detail: text.slice(0, 300) });
      if (status === 429 || status === 529 || /limit|credit|quota|usage|overloaded|rate/i.test(text)) return resolve({ ok: false, kind: "limit", detail: text.slice(0, 300) });
      resolve({ ok: false, kind: "other", detail: text.slice(0, 300) });
    });
  });
}

// One global pause shared by all workers, so a credit limit stops everything.
let pausedUntil = 0;
let pauseStreak = 0;
async function waitIfPaused() {
  while (Date.now() < pausedUntil) await sleep(Math.min(60_000, pausedUntil - Date.now()));
}
async function modelCall(prompt: string, cwd: string, model: string, effort: string): Promise<{ text: string; model: string } | null> {
  for (let attempt = 1; attempt <= 3; ) {
    await waitIfPaused();
    const r = await callClaude(prompt, cwd, model, effort);
    if (r.ok) { pauseStreak = 0; return r; }
    if (r.kind === "limit" || r.kind === "auth") {
      pauseStreak++;
      const mins = r.kind === "auth" ? 30 : Math.min(60, 10 * pauseStreak);
      if (Date.now() >= pausedUntil) {
        pausedUntil = Date.now() + mins * 60_000;
        log(`PAUSED ${mins}m (${r.kind}${r.kind === "auth" ? ": run `claude` in a terminal and /login" : ""}): ${r.detail}`);
      }
      continue; // limits never count as attempts
    }
    log(`model error (attempt ${attempt}): ${r.detail}`);
    attempt++;
  }
  return null;
}

function extractJson(text: string): any | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try { return JSON.parse(body); } catch { return null; }
}

function contextFor(m: any, manifest: any): string {
  const f = m.flows[0];
  const summary = (id: string | null) => (id ? `another screen in this flow (Mobbin tags: ${(manifest.tags[id] ?? []).join(", ") || "none"})` : "none");
  return PROMPT
    .replace("{app}", m.app).replace("{platform}", m.platform)
    .replace("{flow_title}", f?.flow ?? "none").replace("{position}", f ? `${f.step} of ${f.of}` : "n/a")
    .replace("{previous_summary}", summary(f?.previous_screen_id ?? null))
    .replace("{next_summary}", summary(f?.next_screen_id ?? null));
}

// ---- one screen ----
let doneCount = 0;
// Download one screen into its own temp dir as screen.png. Runs ahead of the model work.
async function download(m: any): Promise<string> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mobbin-screen-"));
  try {
    const img: any = await mobbin(`image ${m.screen_id}`, () => c.fetchScreenImage(m.screen_url));
    const src = path.join(tmp, "src." + (img.mimeType.split("/")[1] ?? "img"));
    fs.writeFileSync(src, img.buffer);
    // Long edge 1568px keeps text legible and the image within model limits.
    await new Promise((r) => spawn("sips", ["-s", "format", "png", "-Z", "1568", src, "--out", path.join(tmp, "screen.png")]).on("close", r));
    fs.rmSync(src);
    return tmp;
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

async function defineScreen(m: any, manifest: any, dir: string, ready: Promise<string>) {
  const outFile = path.join(dir, "screens", `${m.screen_id}.json`);
  const tmp = await ready;
  try {
    const base = contextFor(m, manifest) + "\nThe screenshot is the file ./screen.png in the current directory. Read it, then output ONLY the JSON.";

    let res = await modelCall(base, tmp, MODEL, EFFORT);
    let rec = res && extractJson(res.text);
    let issues = rec ? problems(rec) : ["no JSON"];
    if (res && issues.length) {
      const retry = await modelCall(`${base}\n\nA previous answer had these problems, fix them: ${issues.join("; ")}`, tmp, MODEL, EFFORT);
      const rec2 = retry && extractJson(retry.text);
      if (rec2 && problems(rec2).length < issues.length) { rec = rec2; res = retry; issues = problems(rec2); }
    }
    if (!res || !rec) {
      fs.appendFileSync(path.join(OUT, "failures.jsonl"), JSON.stringify({ at: new Date().toISOString(), screen_id: m.screen_id, app: m.app, platform: m.platform }) + "\n");
      log(`FAILED ${m.app} ${m.screen_id}`);
      return;
    }

    let reviewStatus = "unreviewed", definedBy = res.model;
    doneCount++;
    if (REVIEW_EVERY > 0 && doneCount % REVIEW_EVERY === 0 && !rec.skipped) {
      const verdict = await modelCall(
        `${base}\n\nBelow is a draft answer from a cheaper model. Check it against the screenshot. If it is accurate and complete enough to search on (every visible pattern listed, nothing invented, looks_like specific), output exactly {"verdict":"ok"}. Otherwise output your own corrected full JSON in the schema above.\n\nDRAFT:\n${JSON.stringify(rec)}`,
        tmp, REVIEW_MODEL, "medium");
      const v = verdict && extractJson(verdict.text);
      if (v?.verdict === "ok") reviewStatus = "spot-checked";
      else if (v && problems(v).length === 0) { rec = v; reviewStatus = "redone"; definedBy = verdict!.model; issues = []; }
    }

    writeJson(outFile, {
      source: {
        provider: "mobbin", screen_id: m.screen_id, app: m.app, app_id: m.app_id, platform: m.platform,
        app_version_id: m.app_version_id, flows: m.flows, mobbin_tags: m.mobbin_tags,
        defined_by: definedBy, defined_at: new Date().toISOString().slice(0, 10),
        review_status: reviewStatus, image_stored: false,
      },
      ...rec,
      ...(issues.length ? { schema_issues: issues } : {}),
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- main loop: platform by platform, app by app ----
async function runApp(app: any) {
  const dir = path.join(OUT, app.platform, `${slug(app.name)}-${app.id.slice(0, 8)}`);
  if (fs.existsSync(path.join(dir, "DONE"))) return;
  const manifest = await manifestFor(app, dir);
  const todo = manifest.screens.filter((m: any) => !fs.existsSync(path.join(dir, "screens", `${m.screen_id}.json`)));
  log(`app ${app.platform}/${manifest.app}: ${manifest.total} screens, ${todo.length} to do`);
  const queue = todo.slice(0, Math.max(0, Math.min(todo.length, remaining)));
  remaining -= queue.length;
  // Keep up to AHEAD images downloaded ahead of the model workers, in manifest order,
  // so a slow or stalled Mobbin request doesn't leave workers idle. Each image is
  // deleted as soon as its record is written; nothing is kept on disk.
  const AHEAD = CONCURRENCY * 2;
  const pending: { m: any; ready: Promise<string> }[] = [];
  let next = 0;
  const fill = () => {
    while (next < queue.length && pending.length < AHEAD) {
      const m = queue[next++];
      const ready = download(m);
      ready.catch(() => {}); // handled by the worker that takes it
      pending.push({ m, ready });
    }
  };
  fill();
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let job; (job = pending.shift()); ) {
      fill();
      try { await defineScreen(job.m, manifest, dir, job.ready); }
      catch (e) { log(`screen ${job.m.screen_id} error: ${String(e).slice(0, 200)}`); }
    }
  }));
  const left = manifest.screens.filter((m: any) => !fs.existsSync(path.join(dir, "screens", `${m.screen_id}.json`))).length;
  if (left === 0) fs.writeFileSync(path.join(dir, "DONE"), new Date().toISOString() + "\n");
  log(`app ${app.platform}/${manifest.app}: ${manifest.total - left}/${manifest.total} done`);
}

log(`start model=${MODEL}/${EFFORT} review=${REVIEW_MODEL} every ${REVIEW_EVERY} concurrency=${CONCURRENCY} platforms=${PLATFORMS}`);
outer: for (const platform of PLATFORMS) {
  for (const app of await appsFor(platform)) {
    if (ONLY_APP && app.id !== ONLY_APP) continue;
    if (remaining <= 0) break outer;
    try { await runApp(app); }
    catch (e) { log(`app ${app.name} skipped this pass: ${String(e).slice(0, 200)}`); }
  }
}
log("finished pass");
process.exit(0);

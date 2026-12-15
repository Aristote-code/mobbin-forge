import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { readdir, readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * Search over the per-screen pattern catalog written by scripts/inventory/run.ts
 * (output/catalog/<platform>/<app>/screens/<screen_id>.json). Records describe every
 * UI pattern on a real Mobbin screen; they hold no images.
 */
const CATALOG_DIR =
  process.env.MOBBIN_CATALOG_DIR ?? fileURLToPath(new URL("../../output/catalog", import.meta.url));
const PLATFORMS = ["ios", "android", "web"] as const;
const REFRESH_MS = 5 * 60_000;

type Pattern = {
  name?: string;
  aliases?: string[];
  prominence?: string;
  region?: string;
  looks_like?: string;
  anatomy?: string[];
  problem_solved?: string;
  notable?: string;
};
type CatalogRecord = {
  source: {
    screen_id: string;
    app: string;
    platform: string;
    flows?: unknown;
    mobbin_tags?: unknown;
  };
  screen?: { name?: string; type?: string; user_goal?: string; flow_role?: string };
  ui_patterns?: Pattern[];
  ux_patterns?: unknown;
  search_phrases?: unknown;
  style?: string;
};
type Entry = {
  id: string;
  app: string;
  platform: string;
  file: string;
  name: string;
  type: string;
  style: string;
  patterns: { name: string; prominence: string; strong: string; weak: string }[];
  rest: string;
};

let cache: { at: number; entries: Entry[] } | undefined;
let loading: Promise<Entry[]> | undefined;

const lower = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v ?? "")).toLowerCase();

async function load(): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (const platform of PLATFORMS) {
    const pd = path.join(CATALOG_DIR, platform);
    const apps = await readdir(pd).catch(() => [] as string[]);
    for (const app of apps) {
      const sd = path.join(pd, app, "screens");
      const files = await readdir(sd).catch(() => [] as string[]);
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const file = path.join(sd, f);
        try {
          const r = JSON.parse(await readFile(file, "utf8")) as CatalogRecord;
          entries.push({
            id: r.source.screen_id,
            app: r.source.app,
            platform,
            file,
            name: r.screen?.name ?? "",
            type: r.screen?.type ?? "",
            style: r.style ?? "",
            patterns: (r.ui_patterns ?? []).map((p) => ({
              name: p.name ?? "",
              prominence: p.prominence ?? "",
              strong: lower([p.name, ...(p.aliases ?? [])].join(" ")),
              weak: lower(
                [p.looks_like, p.problem_solved, p.notable, ...(p.anatomy ?? [])].join(" "),
              ),
            })),
            rest: lower([r.screen, r.search_phrases, r.ux_patterns, r.style]),
          });
        } catch {
          // A record being written right now; it will be picked up on the next refresh.
        }
      }
    }
  }
  return entries;
}

async function index(): Promise<Entry[]> {
  if (cache && Date.now() - cache.at < REFRESH_MS) return cache.entries;
  loading ??= load().finally(() => (loading = undefined));
  const entries = await loading;
  cache = { at: Date.now(), entries };
  return entries;
}

const STOP = new Set([
  "the",
  "and",
  "with",
  "for",
  "a",
  "an",
  "of",
  "on",
  "in",
  "to",
  "at",
  "screen",
]);
function terms(q: string) {
  return [
    ...new Set(
      q
        .toLowerCase()
        .split(/[^a-z0-9×-]+/)
        .filter((t) => t.length > 1 && !STOP.has(t)),
    ),
  ];
}

function score(e: Entry, ts: string[]) {
  let s = 0;
  const matched: string[] = [];
  const covered = new Set<string>();
  for (const p of e.patterns) {
    let hit = 0;
    for (const t of ts) {
      if (p.strong.includes(t)) {
        hit += p.prominence === "primary" ? 3 : 2;
        covered.add(t);
      } else if (p.weak.includes(t)) {
        hit += 1;
        covered.add(t);
      }
    }
    if (hit >= 2) matched.push(p.name);
    s += hit;
  }
  for (const t of ts) {
    if (!e.rest.includes(t)) continue;
    s += 1;
    covered.add(t);
  }
  // Reward screens that cover more of the query, not just repeat one word.
  return { score: s * (covered.size / ts.length), matched, coverage: covered.size / ts.length };
}

function text(record: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(record) }], structuredContent: record };
}
async function guarded(action: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await action();
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: error instanceof Error ? error.message : "Catalog operation failed.",
        },
      ],
    };
  }
}

export function registerCatalogTools(server: McpServer) {
  const read = { readOnlyHint: true, openWorldHint: false };
  server.registerTool(
    "mobbin_search_pattern_catalog",
    {
      description:
        "Search the local pattern catalog: real Mobbin screens where every UI pattern on the screen was described one by one (name, aliases, what it looks like, anatomy, the problem it solves), including patterns Mobbin's own tags miss. Best tool for 'find screens like this screenshot': first look at the user's image and write a query naming its distinctive patterns in plain UI words (e.g. 'vertical slider bottom sheet value tooltip'), run one query per distinctive element if needed, then open the top candidates with mobbin_get_screen_detail to see the real images before claiming similarity. Scores are keyword relevance, not visual similarity. The catalog is still being built, so coverage is partial; check `coverage` in the result.",
      inputSchema: {
        query: z.string().trim().min(2).max(500),
        platform: z.enum(PLATFORMS).optional(),
        app: z.string().max(200).optional(),
        one_per_app: z.boolean().default(false),
        limit: z.number().int().min(1).max(50).default(12),
      },
      annotations: read,
    },
    (args) =>
      guarded(async () => {
        const all = await index();
        const ts = terms(args.query);
        if (!ts.length) throw new Error("Query has no searchable words.");
        const app = args.app?.toLowerCase();
        const ranked = all
          .filter(
            (e) =>
              (!args.platform || e.platform === args.platform) &&
              (!app || e.app.toLowerCase().includes(app)),
          )
          .map((e) => ({ e, ...score(e, ts) }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score);
        const seen = new Set<string>();
        const results = [];
        for (const r of ranked) {
          if (args.one_per_app && seen.has(r.e.app)) continue;
          seen.add(r.e.app);
          results.push({
            screen_id: r.e.id,
            app: r.e.app,
            platform: r.e.platform,
            screen: r.e.name,
            type: r.e.type,
            style: r.e.style,
            matched_patterns: r.matched,
            query_coverage: Math.round(r.coverage * 100) / 100,
            score: Math.round(r.score * 10) / 10,
            url: `https://mobbin.com/screens/${r.e.id}`,
          });
          if (results.length >= args.limit) break;
        }
        const apps = new Set(all.map((e) => `${e.platform}/${e.app}`)).size;
        return text({
          query_terms: ts,
          coverage: { screens: all.length, apps },
          results,
          next: "Call mobbin_get_pattern_record for full pattern detail, and mobbin_get_screen_detail to see the image.",
        });
      }),
  );
  server.registerTool(
    "mobbin_get_pattern_record",
    {
      description:
        "Return the full pattern record for one catalogued screen: every UI pattern with aliases, region and bounds, looks-like, anatomy, states, behaviour (visible vs inferred), problem solved; UX patterns, key copy, flow position and Mobbin tags. Text only; use mobbin_get_screen_detail for the image.",
      inputSchema: { screen_id: z.string().uuid() },
      annotations: read,
    },
    (args) =>
      guarded(async () => {
        const all = await index();
        let entry = all.find((e) => e.id === args.screen_id);
        if (!entry) {
          cache = undefined;
          entry = (await index()).find((e) => e.id === args.screen_id);
        }
        if (!entry) throw new Error(`Screen ${args.screen_id} is not in the catalog yet.`);
        await stat(entry.file);
        return text(JSON.parse(await readFile(entry.file, "utf8")));
      }),
  );
}

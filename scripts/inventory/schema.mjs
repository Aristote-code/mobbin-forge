// Shape check for model-written pattern inventories (shared by merge and the catalog runner).
const PROMINENCE = new Set(["primary", "supporting", "incidental"]);
const BASIS = new Set(["visible", "inferred"]);

export function problems(rec) {
  const out = [];
  if (rec.skipped) return out;
  for (const k of ["name", "type", "user_goal", "flow_role"])
    if (typeof rec.screen?.[k] !== "string" || !rec.screen[k]) out.push(`screen.${k} missing`);
  if (typeof rec.style !== "string" || !rec.style) out.push("style missing");
  if (!rec.key_copy || !Array.isArray(rec.key_copy.actions)) out.push("key_copy missing");
  if (!Array.isArray(rec.ui_patterns) || rec.ui_patterns.length === 0) out.push("no ui_patterns");
  (rec.ui_patterns ?? []).forEach((p, i) => {
    const at = `ui_patterns[${i}] ${p.name ?? "?"}`;
    if (!p.name) out.push(`${at}: name`);
    if (!PROMINENCE.has(p.prominence)) out.push(`${at}: prominence "${p.prominence}"`);
    if (!Array.isArray(p.bounds) || p.bounds.length !== 4 || p.bounds.some((n) => typeof n !== "number" || n < 0 || n > 1))
      out.push(`${at}: bounds`);
    if (!p.looks_like || p.looks_like.length < 25) out.push(`${at}: looks_like too thin`);
    // Deliberate empty space and single-element parts (dividers, close buttons, system chrome)
    // have no inner parts; system chrome solves no product problem.
    const simple = /empty|blank|space|background|backdrop|divider|separator|hairline|close button|home indicator|status bar|grabber|drag handle/i.test(p.name ?? "");
    const chrome = /status bar|home indicator|keyboard/i.test(p.name ?? "");
    if (!Array.isArray(p.anatomy) || (p.anatomy.length === 0 && !simple))
      out.push(`${at}: anatomy`);
    if (!p.problem_solved && !chrome) out.push(`${at}: problem_solved`);
    for (const b of p.behaviour ?? []) if (!BASIS.has(b.basis)) out.push(`${at}: behaviour basis "${b.basis}"`);
  });
  if (!Array.isArray(rec.ux_patterns)) out.push("ux_patterns missing");
  if (!Array.isArray(rec.search_phrases) || rec.search_phrases.length === 0) out.push("search_phrases missing");
  if (!Array.isArray(rec.problem_phrases) || rec.problem_phrases.length === 0) out.push("problem_phrases missing");
  return out;
}

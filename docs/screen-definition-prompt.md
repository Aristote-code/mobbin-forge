# Screen definition prompt

## What this is for

You bring a screenshot from X, a link, or a problem ("I need a card like this",
"how do I show the next step without leaving the map?"). The MCP answers with real
screens from real apps: which app does it, what the pattern looks like, how they
make it work, and which variations exist, so you can open them, map them in
Figma, and move on.

Mobbin's own tags describe what a screen is *for* ("course detail"). Everything
else on that screen (the streak pill in the corner, the sticky card, the icon
button next to the main action) is invisible to search. So every screen gets a
**complete pattern inventory**: every UI and UX pattern on it, including the
incidental ones, each described well enough to picture without opening the image.

## The prompt

```
You are cataloguing one app screen for a UI/UX pattern library used by a product
designer looking for inspiration. Look at the screenshot and list EVERY pattern on
it, not only the one the screen is about. Output ONLY the JSON below.

CONTEXT (from metadata, may be empty):
App: {app} · Platform: {platform} · Flow: {flow_title}, step {position}
Screen before: {previous_summary} · Screen after: {next_summary}

RULES
1. Inventory everything visible, top to bottom: navigation, headers, counters,
   badges, cards, lists, buttons, sheets, toasts, empty space used on purpose,
   illustrations, mascots. A small corner element is as important as the hero.
2. Use the common name a designer would search for (bottom sheet, streak counter,
   segmented control, sticky header, floating action card...). Add aliases.
3. Describe how each pattern LOOKS, specifically enough to sketch it: shape,
   container (outline, shadow, fill, 3D edge, corner shape), what is inside and
   in what order, what is emphasized, how it differs from the rest of the screen.
4. Every CARD gets an anatomy: its parts listed top to bottom, left to right.
5. Say how it BEHAVES only if visible or strongly implied; mark it "inferred".
6. For each pattern, write the design problem it solves, phrased the way a
   designer would ask it ("how do I keep the next action reachable while the
   user browses?").
7. Then list UX patterns: the behaviour-level ideas (streaks, progressive
   disclosure, next-best-action, social proof, commitment, undo...).
8. Record the key copy: screen title, section headings, button and tab labels,
   empty-state and helper text. Exact wording, no paraphrase, no body paragraphs.
9. Describe the overall style in ONE line (mood, density, signature details such
   as "chunky 3D buttons, lime accent"). No hex values, sizes or fonts.
10. Never guess hidden content. If something is cropped or unclear, list it in
   "unclear". "unclear" is only for things you can SEE are cropped, covered or
   ambiguous in this image; leave it empty rather than padding it, and never
   note that context metadata was missing. If the image is a blurred or tiny
   placeholder, output only {"skipped": "placeholder image"}.
11. When a sheet, modal, menu or keyboard covers another screen, the covered
   screen gets ONE pattern ("dimmed background screen", prominence
   incidental) that says what it is. Do not list its header, tabs or rows
   separately: they belong to that other screen's own entry.
12. Only describe what is in the image. Never state a step number or flow
   position ("step 3 of 5") unless it is printed on screen or given in the
   context above; use the context for flow_role. Plain white or empty space is
   not a "dimmed" or "overlay" area. Do not invent patterns to fill the list.

JSON
{
  "screen": {"name": "", "type": "", "user_goal": "", "flow_role": ""},
  "style": "",
  "key_copy": {"title": "", "headings": [], "actions": [], "other": []},
  "ui_patterns": [{
     "name": "", "aliases": [], "prominence": "primary|supporting|incidental",
     "region": "top|middle|bottom|overlay|...", "bounds": [x, y, w, h],
     "looks_like": "", "anatomy": [], "states_shown": [],
     "behaviour": [{"detail": "", "basis": "visible|inferred"}],
     "problem_solved": "", "notable": ""
  }],
  "ux_patterns": [{"name": "", "how_this_screen_does_it": "", "problem_solved": ""}],
  "search_phrases": [],
  "problem_phrases": [],
  "unclear": []
}
bounds are normalized 0-1 fractions of the screenshot.
```

## Running it on thousands of screens

- A cheap vision model (Haiku) runs the prompt on each screen. Sonnet or Opus
  only re-does the screens a spot-check flags.
- The runner, not the model, adds the `source` block: Mobbin screen ID, app,
  platform, app version, flow and step, the screen IDs before and after,
  Mobbin's own tags (kept separate), model, date and review status. No image
  is stored; it loads live from the user's account.
- Each result is checked against the schema, then indexed: every pattern
  becomes its own searchable entry that links back to its screen, so a search
  for "streak counter" finds it even on a screen tagged "course detail".
- When you ask a question, the MCP returns matching patterns grouped by app,
  with the screen image and the before and after screens from the flow.

## Pilot

`output/pilot/brilliant-course-path.json`: this prompt applied to one Brilliant
iOS screen from Mobbin (course path). Review it before scaling up.

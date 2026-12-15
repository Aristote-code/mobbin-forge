import { client } from "./client.js";
const c: any = client();
for (const [name, id] of [["Brilliant", "d092bc2b-f1ff-476a-8f1f-6cbe025d91fc"]]) {
  const p = await c.getAppPage({ platform: "ios", appId: id });
  console.log(name, "total", p.totalScreens, "restricted", p.restrictedScreens, "screens", p.screens.length, "flows", p.flows.length);
}
const pop = await c.getPopularApps({ platform: "ios", limitPerCategory: 200 });
const ids = new Set<string>(); for (const g of pop ?? []) for (const a of (g.apps ?? g.popularApps ?? [])) ids.add(a.id ?? a.appId);
console.log("popular ios apps (distinct):", ids.size, "groups", (pop ?? []).length);
process.exit(0);

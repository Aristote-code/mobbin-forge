import { client } from "./client.js";
const c: any = client();
const p = await c.getAppPage({ platform: "ios", appId: "d092bc2b-f1ff-476a-8f1f-6cbe025d91fc" });
const s = p.screens[0]; console.log("SCREEN", JSON.stringify(Object.fromEntries(Object.entries(s).map(([k,v])=>[k, typeof v==="string"? v.slice(0,80): Array.isArray(v)? v.slice(0,3): v]))).slice(0,1500));
const f = p.flows[0]; console.log("FLOW", JSON.stringify({...f, screens: f.screens.slice(0,2)}).slice(0,1200));
console.log("PAGEKEYS", Object.keys(p));
const a = await c.searchApps({ platform: "ios", pageSize: 2, pageIndex: 0 });
console.log("APP", JSON.stringify((a.value ?? a).data[0]).slice(0,600));
process.exit(0);

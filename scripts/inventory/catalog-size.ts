import { client } from "./client.js";
const c: any = client();
for (const platform of ["ios", "android", "web"]) {
  const r = await c.searchApps({ platform, pageSize: 1, pageIndex: 0 });
  const { data, ...meta } = r.value ?? r;
  console.log(platform, JSON.stringify(meta).slice(0, 300));
}
process.exit(0);

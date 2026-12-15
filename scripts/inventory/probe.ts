import fs from "node:fs";
import { client } from "./client.js";
const [appId, platform, out] = process.argv.slice(2);
const c: any = client();
const p = await c.getAppPage({ platform, appId });
const r = p.screens.find((s: any) => s.restricted === true);
const u = p.screens.find((s: any) => s.restricted !== true);
for (const [tag, s] of [["restricted", r], ["open", u]] as const) {
  if (!s) { console.log(tag, "none"); continue; }
  const img = await c.fetchScreenImage(s.screenUrl);
  fs.writeFileSync(`${out}/${tag}.${img.mimeType.split("/")[1]}`, img.buffer);
  console.log(tag, s.id, img.mimeType, img.width + "x" + img.height, img.sizeBytes, "bytes");
}
process.exit(0);

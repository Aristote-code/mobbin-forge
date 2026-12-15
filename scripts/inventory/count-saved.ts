import { client } from "./client.js";
const c = client();
for (const platformType of ["mobile", "web"] as const)
  for (const contentType of ["screens", "flows", "apps"] as const) {
    let n = 0, cursor: any = undefined;
    for (;;) {
      const r: any = await c.getSavedContents({ contentType, platformType, pageSize: 50, cursor });
      n += r.items.length;
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    console.log(platformType, contentType, n);
  }

import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createLocalServer } from "../src/index.js";
import { MobbinApiClient } from "../src/services/api-client.js";
import { appPageScreenSchema } from "../src/services/schemas.js";
import type { ScreenResultItem } from "../src/services/screen-results.js";

const image = await sharp({
  create: { width: 1180, height: 2556, channels: 3, background: "green" },
})
  .webp()
  .toBuffer();
const url =
  "https://bytescale.mobbin.com/FW25bBB/image/mobbin.com/prod/content/app_screens/test.png";
function fakeClient() {
  let downloads = 0;
  const client = new MobbinApiClient({} as never);
  client.fetchScreenImage = async (imageUrl) => {
    downloads++;
    if (imageUrl.endsWith("missing")) throw Error("missing");
    return {
      buffer: image,
      base64: image.toString("base64"),
      mimeType: "image/webp",
      sizeBytes: image.length,
      width: 1180,
      height: 2556,
      resolvedUrl: imageUrl,
    };
  };
  return { client, downloads: () => downloads };
}

test("MCP lists screens without downloading images and returns a screenshot on request", async () => {
  const fake = fakeClient();
  const screens = Array.from({ length: 5 }, (_, index) =>
    appPageScreenSchema.parse({
      id: String(index),
      screenUrl: url + index,
      restricted: true,
      appName: "Test",
      width: 1180,
      height: 2556,
    }),
  );
  fake.client.getAppPage = async () => ({
    screens,
    flows: [],
    appName: "Test",
    slug: "test",
    totalScreens: 5,
    restrictedScreens: 5,
    availableScreens: 0,
  });
  const server = await createLocalServer(fake.client);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "screen-tools-test", version: "1" });
  await client.connect(a);
  try {
    const { tools } = await client.listTools();
    const collectionTool = tools.find((tool) => tool.name === "mobbin_get_collection")!;
    assert.ok(
      (collectionTool.inputSchema.properties!.content_type as { enum: string[] }).enum.includes(
        "sections",
      ),
    );

    assert.ok(tools.every((tool) => !tool._meta?.ui));
    assert.ok(!tools.some((tool) => tool.name === "mobbin_get_gallery_image"));
    assert.equal(client.getServerCapabilities()?.resources, undefined);
    const result = await client.callTool({
      name: "mobbin_get_app_screens",
      arguments: { app_id: "688f6e68-12be-4b63-80b7-8377c8482911", page_size: 2, page_index: 1 },
    });
    assert.ok(!result.isError);
    const data = result.structuredContent!;
    assert.equal(data.total, 5);
    assert.equal(data.has_next_page, true);
    assert.deepEqual(
      (data.items as ScreenResultItem[]).map((item) => item.id),
      ["2", "3"],
    );
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, "text");
    assert.equal(fake.downloads(), 0);
    assert.equal(result._meta, undefined);
    const detail = await client.callTool({
      name: "mobbin_get_screen_detail",
      arguments: { screen_url: url + "2" },
    });
    const fullImage = (detail.content as Array<{ type: string; data?: string }>).find(
      (block) => block.type === "image",
    );
    assert.equal(fullImage?.data, image.toString("base64"));
    assert.equal(fake.downloads(), 1);
    const last = await client.callTool({
      name: "mobbin_get_app_screens",
      arguments: { app_id: "688f6e68-12be-4b63-80b7-8377c8482911", page_size: 2, page_index: 2 },
    });
    assert.equal(last.structuredContent!.has_next_page, false);
    const empty = await client.callTool({
      name: "mobbin_get_app_screens",
      arguments: {
        app_id: "688f6e68-12be-4b63-80b7-8377c8482911",
        page_size: 2,
        include_restricted: false,
      },
    });
    assert.equal(empty.structuredContent!.total, 0);
  } finally {
    await client.close();
    await server.close();
  }
});

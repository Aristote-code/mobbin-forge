import { test } from "node:test";
import assert from "node:assert/strict";
import { MobbinAuth, type SupabaseSession } from "../src/services/auth.js";

const now = () => Math.floor(Date.now() / 1000);
const session = (refresh: string, expiresIn: number): SupabaseSession => ({
  access_token: `access-${refresh}`,
  token_type: "bearer",
  expires_in: expiresIn,
  expires_at: now() + expiresIn,
  refresh_token: refresh,
  user: { id: "u", email: "user@example.org" },
});
const alreadyUsed = () =>
  new Response(JSON.stringify({ code: 400, error_code: "refresh_token_already_used" }), {
    status: 400,
  });

test("a fresh session written by another process is adopted without calling the token endpoint", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("should not refresh");
  });
  const auth = MobbinAuth.fromSession(session("stale", -10), undefined, () => session("fresh", 3600));
  const cookie = await auth.getCookieValue();
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(auth.getSession().refresh_token, "fresh");
  assert.match(cookie, /auth-token/);
});

test("a token rotated mid-refresh by another process is retried with the stored one", async (t) => {
  let stored: SupabaseSession = session("stale", -10);
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const token = JSON.parse(String(init.body)).refresh_token as string;
    sent.push(token);
    if (token === "stale") {
      stored = session("rotated", -10); // the other process refreshed meanwhile
      return alreadyUsed();
    }
    return new Response(JSON.stringify(session("next", 3600)));
  });
  const written: string[] = [];
  const auth = MobbinAuth.fromSession(
    session("stale", -10),
    (s) => written.push(s.refresh_token),
    () => stored,
  );
  await auth.getCookieValue();
  assert.deepEqual(sent, ["stale", "rotated"]);
  assert.deepEqual(written, ["next"]);
});

test("a dead login with nothing newer stored still asks the user to re-authenticate", async (t) => {
  t.mock.method(globalThis, "fetch", async () => alreadyUsed());
  const auth = MobbinAuth.fromSession(session("dead", -10), undefined, () => session("dead", -10));
  await assert.rejects(auth.getCookieValue(), /mobbin-mcp auth/);
});

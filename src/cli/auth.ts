import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { MOBBIN_BASE_URL, SUPABASE_COOKIE_PREFIX } from "../constants.js";
import { MobbinApiClient } from "../services/api-client.js";
import { MobbinAuth } from "../services/auth.js";
import { withRefreshLock, writeStoredSession } from "../utils/auth-store.js";

const LOGIN_TIMEOUT_MS = 5 * 60_000;

async function openSignInBrowser(): Promise<Browser> {
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launch({
        channel,
        headless: false,
        chromiumSandbox: true,
        timeout: 15_000,
      });
    } catch {
      // Try the other installed browser without printing launch or profile details.
    }
  }
  throw new Error(
    "Could not start a sign-in window. Install Google Chrome or Microsoft Edge and rerun auth on your desktop.",
  );
}

async function readBrowserSession(context: BrowserContext): Promise<MobbinAuth | undefined> {
  const cookies = await context.cookies(MOBBIN_BASE_URL);
  const sessionCookies = cookies.filter(({ name, domain }) => {
    if (domain !== "mobbin.com" && domain !== ".mobbin.com") return false;
    if (name === SUPABASE_COOKIE_PREFIX) return true;
    const prefix = SUPABASE_COOKIE_PREFIX + ".";
    return name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length));
  });
  if (sessionCookies.length === 0) return;

  // The website may still be writing the session in multiple chunks.
  try {
    const auth = MobbinAuth.fromCookie(
      sessionCookies.map(({ name, value }) => `${name}=${value}`).join("; "),
    );
    const { access_token, refresh_token, expires_at } = auth.getSession();
    if (
      typeof access_token === "string" &&
      access_token &&
      typeof refresh_token === "string" &&
      refresh_token &&
      Number.isFinite(expires_at) &&
      expires_at > Date.now() / 1000 + 60
    )
      return auth;
  } catch {
    return;
  }
}

async function waitForSignIn(browser: Browser, context: BrowserContext): Promise<MobbinAuth> {
  const deadline = Date.now() + LOGIN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!browser.isConnected() || context.pages().length === 0) break;
    const auth = await readBrowserSession(context).catch(() => undefined);
    if (auth) return auth;
    await delay(500);
  }
  if (!browser.isConnected() || context.pages().length === 0) {
    throw new Error(
      "Sign-in window closed before Mobbin completed sign-in. Run auth to try again.",
    );
  }
  throw new Error("Mobbin sign-in timed out. Run auth to open a new sign-in window.");
}

export async function runAuthFlow(): Promise<void> {
  console.log("Opening Mobbin sign-in in a separate browser window…");
  const browser = await openSignInBrowser();
  let auth: MobbinAuth;
  try {
    const context = await browser.newContext({ acceptDownloads: false });
    const page = await context.newPage();
    try {
      await page.goto(new URL("/login", MOBBIN_BASE_URL).href, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
    } catch {
      throw new Error(
        "Could not open the Mobbin sign-in page. Check your connection and rerun auth.",
      );
    }
    console.log("Sign in on Mobbin. If you use email, enter the login code in this window.");
    auth = await waitForSignIn(browser, context);
  } finally {
    await browser.close();
  }

  // Close the sign-in browser before handing the session to the MCP so the
  // browser and server do not independently rotate the same refresh token.
  console.log("Verifying the Mobbin session…");
  try {
    await new MobbinApiClient(auth).getCollections();
  } catch {
    throw new Error("Mobbin did not validate the new session. Run auth to try again.");
  }
  await withRefreshLock(async () => writeStoredSession(auth.getSession()));
  console.log("Authenticated successfully! Session saved to ~/.mobbin-mcp/auth.json");
}

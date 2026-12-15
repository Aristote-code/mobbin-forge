// Save a Mobbin session from a pasted browser cookie (fallback when the auth window won't stay open).
// Usage: node scripts/save-cookie-session.mjs   then paste the output of copy(document.cookie) and press Enter.
import readline from "node:readline";
import { MobbinAuth } from "../dist/services/auth.js";
import { MobbinApiClient } from "../dist/services/api-client.js";
import { withRefreshLock, writeStoredSession } from "../dist/utils/auth-store.js";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const cookie = (await new Promise((r) => rl.question("Cookie: ", r))).trim();
rl.close();
const auth = MobbinAuth.fromCookie(cookie);
console.log("Verifying the Mobbin session…");
await new MobbinApiClient(auth).getCollections();
await withRefreshLock(async () => writeStoredSession(auth.getSession()));
console.log("Saved. The catalog run will pick it up on its next retry.");

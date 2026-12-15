import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { SupabaseSession } from "../services/auth.js";

export const AUTH_DIR = path.join(os.homedir(), ".mobbin-mcp");
export const AUTH_FILE = path.join(AUTH_DIR, "auth.json");

export function readStoredSession(): SupabaseSession | null {
  try {
    const data = JSON.parse(fs.readFileSync(AUTH_FILE, "utf-8"));
    if (data.access_token && data.refresh_token && data.expires_at) {
      return data as SupabaseSession;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeStoredSession(session: SupabaseSession): void {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const tmp = AUTH_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(session, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, AUTH_FILE);
}

const LOCK_DIR = path.join(AUTH_DIR, "refresh.lock");
const LOCK_STALE_MS = 30_000;

/**
 * Run `fn` while holding a cross-process lock, so only one process at a time
 * renews the shared Mobbin session. Supabase rotates the refresh token on every
 * renewal; two processes renewing at once revokes the session.
 */
export async function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      fs.mkdirSync(LOCK_DIR);
      break;
    } catch {
      try {
        if (Date.now() - fs.statSync(LOCK_DIR).mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(LOCK_DIR, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) throw new Error("Timed out waiting for the Mobbin session refresh lock.");
      await new Promise((r) => setTimeout(r, 200 + Math.random() * 300));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(LOCK_DIR, { recursive: true, force: true });
  }
}

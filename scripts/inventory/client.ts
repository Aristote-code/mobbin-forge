// Shared authenticated client for inventory scripts (same session store as the MCP).
import { MobbinAuth } from "../../src/services/auth.js";
import { MobbinApiClient } from "../../src/services/api-client.js";
import { readStoredSession, writeStoredSession } from "../../src/utils/auth-store.js";

export function client(): MobbinApiClient {
  const s = readStoredSession();
  if (!s) throw new Error("No stored Mobbin session (~/.mobbin-mcp/auth.json)");
  return new MobbinApiClient(MobbinAuth.fromSession(s, writeStoredSession, readStoredSession));
}

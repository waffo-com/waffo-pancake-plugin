import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const SECRET_RE = /^[a-f0-9]{64}$/;

export interface RelayIdentity {
  pluginId: string;
  /** Proves ownership of pluginId to the relay. Never log it. */
  pluginSecret: string;
}

/**
 * Derive the public plugin ID from its secret: the truncated hash laid out as a UUIDv8.
 * The relay repeats this derivation; changing it changes every webhook URL.
 */
export function derivePluginId(pluginSecret: string): string {
  const bytes = createHash("sha256").update(`waffo-relay-plugin:${pluginSecret}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** Read the saved identity, or null if none was created yet. Throws on a damaged file. */
export function loadRelayIdentity(filePath: string): RelayIdentity | null {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }

  const pluginSecret = raw.trim();
  if (!SECRET_RE.test(pluginSecret)) {
    throw new Error(`Relay secret file is damaged: ${filePath}. Restore it, or delete it to get a new webhook URL`);
  }
  return { pluginId: derivePluginId(pluginSecret), pluginSecret };
}

/**
 * Load the identity, creating it on first use.
 *
 * Kept apart from the event state file, which is rewritten on every event and
 * reset when unreadable: losing the secret would change the webhook URL.
 */
export function getOrCreateRelayIdentity(filePath: string): RelayIdentity & { created: boolean } {
  const existing = loadRelayIdentity(filePath);
  if (existing) return { ...existing, created: false };

  const pluginSecret = randomBytes(32).toString("hex");
  mkdirSync(dirname(filePath), { recursive: true });
  // "wx" fails instead of overwriting if another process created it meanwhile.
  writeFileSync(filePath, `${pluginSecret}\n`, { flag: "wx", mode: 0o600 });
  return { pluginId: derivePluginId(pluginSecret), pluginSecret, created: true };
}

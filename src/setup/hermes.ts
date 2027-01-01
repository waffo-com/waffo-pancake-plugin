import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Find the hermes command: current installer, older installer, user bin directory, then PATH. */
export function findHermesBin(hermesDir: string): string | null {
  const candidates = [
    join(hermesDir, "hermes-agent", ".hermes", "bin", "hermes"),
    join(hermesDir, "hermes-agent", "venv", "bin", "hermes"),
    join(homedir(), ".local", "bin", "hermes"),
  ];
  const found = candidates.find((path) => existsSync(path));
  if (found) return found;

  try {
    return execFileSync("/bin/sh", ["-c", "command -v hermes"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Whether this Hermes can deliver webhooks to chat platforms (added 2026-04-10).
 * Null when its source is not in the default place, so the version is unknown.
 */
export function supportsPlatformDelivery(sourceDir: string): boolean | null {
  const adapter = join(sourceDir, "gateway", "platforms", "webhook.py");
  if (!existsSync(adapter)) return null;
  // The platform list moved from the adapter to gateway/webhook_targets.py in November 2026.
  return /"feishu"|webhook_targets/.test(readFileSync(adapter, "utf8"));
}

/**
 * Point the webhook block written by earlier setups at 127.0.0.1.
 *
 * Recent Hermes versions skip INSECURE_NO_AUTH routes on any other host. The tunnel runs on the same
 * machine, so loopback is enough. A block with its own secret may serve other webhooks and is kept.
 */
export function bindWebhookToLoopback(yaml: string): { yaml: string; loopback: boolean } {
  const lines = yaml.split("\n");
  const indentOf = (line: string) => line.search(/\S/);
  let loopback = false;

  lines.forEach((header, start) => {
    if (!/^\s*webhook:\s*(#.*)?$/.test(header)) return;

    const next = lines.findIndex(
      (line, i) => i > start && /^\s*[^\s#]/.test(line) && indentOf(line) <= indentOf(header),
    );
    const end = next === -1 ? lines.length : next;

    for (let i = start + 1; i < end; i++) {
      const host = lines[i].match(/^(\s*host:\s*)(["']?)([^"'#\s]+)\2(\s*(?:#.*)?)$/);
      if (!host) continue;

      const writtenBySetup = lines
        .slice(start + 1, end)
        .some((line) => /^\s*secret:\s*["']?INSECURE_NO_AUTH["']?\s*(#.*)?$/.test(line) && indentOf(line) === indentOf(lines[i]));
      if (host[3] === "0.0.0.0" && writtenBySetup) {
        lines[i] = `${host[1]}"127.0.0.1"${host[4]}`;
        loopback = true;
      } else if (["127.0.0.1", "localhost", "::1"].includes(host[3])) {
        loopback = true;
      }
    }
  });

  return { yaml: lines.join("\n"), loopback };
}

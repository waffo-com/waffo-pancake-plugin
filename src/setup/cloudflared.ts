import { execFileSync, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DOWNLOAD_TIMEOUT_MS = 180_000;
const BACKGROUND_TUNNEL_ATTEMPTS = 5;
const BACKGROUND_TUNNEL_RETRY_DELAY_MS = 5_000;

/** Whether the binary exists and runs; a cut-off download exists but does not run. */
export function isCloudflaredUsable(bin: string): boolean {
  try {
    execFileSync(bin, ["--version"], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Find the quick tunnel URL in cloudflared output. The name may have several labels (`name.z1.trycloudflare.com`).
 * A failed request prints its API host, which is not a tunnel.
 */
export function findQuickTunnelUrl(output: string): string | null {
  return output.match(/https:\/\/(?!api\.)(?:[a-z0-9-]+\.)+trycloudflare\.com/)?.[0] ?? null;
}

/** The relay only accepts names with a single label, so any other tunnel has to be replaced. */
export function isRelayTunnelUrl(url: string): boolean {
  return /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(url);
}

/**
 * Start a quick tunnel that outlives this process, replacing it while its URL is one the relay does not accept.
 * Returns null when cloudflared fails or no usable URL was assigned.
 */
export async function startBackgroundTunnel(
  bin: string,
  localUrl: string,
  logFile: string,
  retryDelayMs = BACKGROUND_TUNNEL_RETRY_DELAY_MS,
): Promise<{ url: string; pid: number } | null> {
  for (let attempt = 1; attempt <= BACKGROUND_TUNNEL_ATTEMPTS; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, retryDelayMs));

    // cloudflared writes to the log file itself: a pipe through this process would keep setup
    // open, and closing setup would then stop the tunnel.
    const logFd = openSync(logFile, "w");
    const child = spawn(bin, ["tunnel", "--url", localUrl], {
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    closeSync(logFd);
    let exited = false;
    child.once("error", () => { exited = true; });
    child.once("exit", () => { exited = true; });
    child.unref();

    // Wait up to 30s for tunnel URL to appear in log
    let url: string | null = null;
    for (let i = 0; i < 60 && !exited && !url; i++) {
      await new Promise((r) => setTimeout(r, 500));
      url = findQuickTunnelUrl(readFileSync(logFile, "utf8"));
    }
    if (url && !exited && isRelayTunnelUrl(url)) return { url, pid: child.pid! };

    child.kill();
    if (!url || exited) return null;
    console.log(`   The relay does not support ${url} — requesting another tunnel…`);
  }
  return null;
}

/**
 * Make sure the `cloudflared` npm package under installDir has its binary, and return the path.
 *
 * The package downloads it in a postinstall script, which npm 12 skips by default while still
 * reporting success. Its CLI also exits 0 when the download fails, so only the binary counts.
 */
export function ensureCloudflaredBinary(installDir: string): string {
  const packageDir = join(installDir, "node_modules", "cloudflared");
  const bin = join(packageDir, "bin", process.platform === "win32" ? "cloudflared.exe" : "cloudflared");
  if (isCloudflaredUsable(bin)) return bin;

  // CLOUDFLARED_BIN would redirect the download to another path.
  const { CLOUDFLARED_BIN: _, ...env } = process.env;
  let detail = "";
  try {
    execFileSync(process.execPath, [join(packageDir, "lib", "cloudflared.js"), "bin", "install", "latest"], {
      env,
      stdio: "pipe",
      timeout: DOWNLOAD_TIMEOUT_MS,
    });
  } catch (err) {
    detail = ` (${(err as Error).message.split("\n")[0]})`;
  }
  if (!isCloudflaredUsable(bin)) {
    throw new Error(`cloudflared was not downloaded${detail}. Check that github.com is reachable, then run setup again`);
  }
  return bin;
}

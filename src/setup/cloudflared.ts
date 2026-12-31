import { execFileSync } from "node:child_process";
import { join } from "node:path";

const DOWNLOAD_TIMEOUT_MS = 180_000;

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

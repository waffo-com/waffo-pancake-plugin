import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureCloudflaredBinary,
  findQuickTunnelUrl,
  isCloudflaredUsable,
  isRelayTunnelUrl,
  startBackgroundTunnel,
} from "../../src/setup/cloudflared";

describe("findQuickTunnelUrl", () => {
  const failure = 'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: connection refused';

  it("ignores the API host in a failed request", () => {
    expect(findQuickTunnelUrl(failure)).toBeNull();
  });

  it("finds the tunnel URL, including after a failed request", () => {
    const box = "INF |  https://api-demo-one.trycloudflare.com  |";
    expect(findQuickTunnelUrl(box)).toBe("https://api-demo-one.trycloudflare.com");
    expect(findQuickTunnelUrl(`${failure}\n${box}`)).toBe("https://api-demo-one.trycloudflare.com");
  });

  it("finds a tunnel URL with more than one label, which the relay does not accept", () => {
    const url = findQuickTunnelUrl("INF |  https://demo-one.z1.trycloudflare.com  |");
    expect(url).toBe("https://demo-one.z1.trycloudflare.com");
    expect(isRelayTunnelUrl(url!)).toBe(false);
    expect(isRelayTunnelUrl("https://demo-one.trycloudflare.com")).toBe(true);
  });
});

describe("startBackgroundTunnel", () => {
  let dir: string;
  let pids: string;

  /** Stand-in for cloudflared that prints one URL per start, then keeps running. */
  function writeBin(firstUrl: string, laterUrl: string) {
    const bin = join(dir, "cloudflared");
    writeFileSync(
      bin,
      `#!/bin/sh\nif [ -f "${pids}" ]; then url=${laterUrl}; else url=${firstUrl}; fi\necho $$ >> "${pids}"\necho "INF |  $url  |"\nexec sleep 60\n`,
      { mode: 0o755 },
    );
    return bin;
  }
  const startedPids = () => readFileSync(pids, "utf8").trim().split("\n").map(Number);
  const isRunning = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pancake-tunnel-"));
    pids = join(dir, "pids");
  });
  afterEach(() => {
    startedPids().filter(isRunning).forEach((pid) => process.kill(pid));
    rmSync(dir, { recursive: true, force: true });
  });

  it("replaces a tunnel whose URL the relay does not accept", async () => {
    const bin = writeBin("https://first.z1.trycloudflare.com", "https://second.trycloudflare.com");
    const tunnel = await startBackgroundTunnel(bin, "http://localhost:8644", join(dir, "log"), 1);

    const [first, second] = startedPids();
    expect(tunnel).toEqual({ url: "https://second.trycloudflare.com", pid: second });
    expect(isRunning(second)).toBe(true);
    await vi.waitFor(() => expect(isRunning(first)).toBe(false));
  });

  it("gives up after several unusable URLs and leaves no tunnel running", async () => {
    const url = "https://demo.z1.trycloudflare.com";
    const tunnel = await startBackgroundTunnel(writeBin(url, url), "http://localhost:8644", join(dir, "log"), 1);

    expect(tunnel).toBeNull();
    expect(startedPids()).toHaveLength(5);
    await vi.waitFor(() => expect(startedPids().some(isRunning)).toBe(false));
  }, 15_000);
});

describe("ensureCloudflaredBinary", () => {
  let dir: string;
  let bin: string;

  /** Stand-in for the package CLI, whose real one downloads the binary from GitHub. */
  function writeCli(body: string) {
    writeFileSync(join(dir, "node_modules", "cloudflared", "lib", "cloudflared.js"), body);
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pancake-cloudflared-"));
    const packageDir = join(dir, "node_modules", "cloudflared");
    bin = join(packageDir, "bin", "cloudflared");
    mkdirSync(join(packageDir, "lib"), { recursive: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("downloads the binary when npm skipped the package's install script", () => {
    vi.stubEnv("CLOUDFLARED_BIN", join(dir, "elsewhere"));
    writeCli(`
      const { mkdirSync, writeFileSync } = require("node:fs");
      if (process.argv.slice(2).join(" ") !== "bin install latest" || process.env.CLOUDFLARED_BIN) process.exit(1);
      mkdirSync(__dirname + "/../bin");
      writeFileSync(__dirname + "/../bin/cloudflared", "#!/bin/sh\\nexit 0\\n", { mode: 0o755 });
    `);

    expect(ensureCloudflaredBinary(dir)).toBe(bin);
    expect(isCloudflaredUsable(bin)).toBe(true);
  });

  it("does not download again when the binary works", () => {
    mkdirSync(join(bin, ".."));
    writeFileSync(bin, "#!/bin/sh\nexit 0\n");
    chmodSync(bin, 0o755);
    writeCli(`require("node:fs").writeFileSync(__dirname + "/called", "")`);

    expect(ensureCloudflaredBinary(dir)).toBe(bin);
    expect(existsSync(join(dir, "node_modules", "cloudflared", "lib", "called"))).toBe(false);
  });

  it("fails when the CLI exits 0 without a working binary", () => {
    writeCli("");
    expect(() => ensureCloudflaredBinary(dir)).toThrow(/not downloaded/);
  });

  it("fails when the package itself is missing", () => {
    rmSync(join(dir, "node_modules"), { recursive: true });
    expect(() => ensureCloudflaredBinary(dir)).toThrow(/not downloaded/);
  });
});

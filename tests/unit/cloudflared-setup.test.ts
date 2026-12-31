import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureCloudflaredBinary, findQuickTunnelUrl, isCloudflaredUsable } from "../../src/setup/cloudflared";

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

  it("finds a tunnel URL with more than one label", () => {
    expect(findQuickTunnelUrl("INF |  https://demo-one.z1.trycloudflare.com  |")).toBe("https://demo-one.z1.trycloudflare.com");
  });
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

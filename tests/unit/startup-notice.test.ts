import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const startQuick = vi.hoisted(() => vi.fn());
vi.mock("cloudflared", () => ({ Tunnel: { quick: startQuick, withToken: startQuick } }));

const OLD_ID = "11111111-2222-4333-8444-555555555555";

describe("replaced URL reminder at startup", () => {
  let home: string;
  let logs: string[];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "pancake-startup-"));
    mkdirSync(join(home, ".openclaw"));
    writeFileSync(join(home, ".openclaw", "pancake-state.json"), JSON.stringify({ pluginId: OLD_ID }));
    vi.stubEnv("HOME", home);
    vi.resetModules();
    logs = [];
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args.join(" ")));
    }
    vi.spyOn(process, "on").mockReturnValue(process);
    startQuick.mockReset().mockImplementation(() => {
      const tunnel = {
        stop: vi.fn(),
        on: (event: string, handler: (value?: string) => void) => tunnel.once(event, handler),
        once(event: string, handler: (value?: string) => void) {
          if (event === "url") setTimeout(() => handler("https://test.trycloudflare.com"), 0);
          if (event === "connected") setTimeout(() => handler(), 0);
          return tunnel;
        },
      };
      return tunnel;
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  async function registerPlugin(tunnel: object, relayStatus = 200) {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: relayStatus })));
    const { default: plugin } = await import("../../src/index");
    plugin.register({ pluginConfig: { tunnel }, registerHttpRoute: () => {}, registerTool: () => {} });
  }

  async function start(tunnel: object, relayStatus = 200) {
    await registerPlugin(tunnel, relayStatus);
    await vi.waitFor(() => expect(logs.join("\n")).toMatch(/Tunnel disabled — relay|plugin ready!/));
    await new Promise((resolve) => setTimeout(resolve, 0));
    return logs.filter((line) => line.includes(OLD_ID));
  }

  it("appears once the new URL is registered, on every start", async () => {
    expect(await start({})).toHaveLength(1);

    vi.resetModules();
    rmSync(join(home, ".openclaw", "pancake-tunnel.lock"));
    logs.length = 0;
    expect(await start({})).toHaveLength(1);
  });

  it("retries a failed first start, then registers and prints the URL", async () => {
    startQuick.mockImplementationOnce(() => {
      throw new Error("429");
    });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      await registerPlugin({});
      await vi.waitFor(() => expect(logs.join("\n")).toContain("initial start failed"));
      expect(fetch).not.toHaveBeenCalled();
      expect(existsSync(join(home, ".openclaw", "pancake-tunnel.lock"))).toBe(true);

      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(logs.join("\n")).toContain("This URL is permanent"));
      expect(startQuick).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not appear when the tunnel is disabled", async () => {
    expect(await start({ enabled: false })).toEqual([]);
  });

  it.each([{}, { type: "named", namedTunnelToken: "token" }])("does not appear when registration fails: %j", async (tunnel) => {
    expect(await start(tunnel, 400)).toEqual([]);
  });
});

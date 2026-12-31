import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import plugin from "../../src/index";
import { applyPluginConfig, startsTunnel, usesRelay } from "../../src/setup/openclaw-config";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  // A live lock keeps register() from opening a tunnel.
  const isLock = (path: unknown) => String(path).endsWith("pancake-tunnel.lock");
  return {
    ...fs,
    existsSync: (path: string) => isLock(path) || fs.existsSync(path),
    readFileSync: (path: string, ...rest: any[]) =>
      isLock(path) ? String(process.pid) : (fs.readFileSync as any)(path, ...rest),
  };
});

const TARGET = { agentId: "feishu-ou_new", notifyTarget: { channel: "feishu", to: "user:ou_new" } };

describe("applyPluginConfig", () => {
  it("enables the plugin in an empty config", () => {
    expect(applyPluginConfig({}, TARGET)).toEqual({
      plugins: { allow: ["pancake"], entries: { pancake: { enabled: true, config: TARGET } } },
    });
  });

  it("keeps tunnel and other settings when setup runs again", () => {
    const tunnel = { enabled: true, type: "quick", port: 19000 };
    const config = {
      gateway: { port: 19000 },
      plugins: {
        allow: ["other", "pancake"],
        entries: {
          other: { enabled: false },
          pancake: { enabled: false, config: { mode: "prod", logLevel: "debug", tunnel, agentId: "old", notifyTarget: null } },
        },
      },
    };

    expect(applyPluginConfig(config, TARGET)).toEqual({
      gateway: { port: 19000 },
      plugins: {
        allow: ["other", "pancake"],
        entries: {
          other: { enabled: false },
          pancake: { enabled: true, config: { mode: "prod", logLevel: "debug", tunnel, ...TARGET } },
        },
      },
    });
  });

  it("removes only its own plugins.installs record", () => {
    const pancake = { source: "npm", spec: "@waffo/pancake-plugin" };
    const other = { source: "npm", spec: "other" };

    expect(applyPluginConfig({ plugins: { installs: { pancake } } }, TARGET).plugins).not.toHaveProperty("installs");
    expect(applyPluginConfig({ plugins: { installs: { pancake, other } } }, TARGET).plugins?.installs).toEqual({ other });
  });
});

const withTunnel = (tunnel?: object) => ({ plugins: { entries: { pancake: { config: { tunnel } } } } });

describe("startsTunnel", () => {
  it("is true for quick and named tunnels unless disabled", () => {
    expect(startsTunnel({})).toBe(true);
    expect(startsTunnel(withTunnel({ type: "named" }))).toBe(true);
    expect(startsTunnel(withTunnel({ enabled: false, type: "named" }))).toBe(false);
  });
});

describe("usesRelay", () => {
  it("is true by default and for quick tunnels", () => {
    expect(usesRelay({})).toBe(true);
    expect(usesRelay(withTunnel({ port: 19000 }))).toBe(true);
    expect(usesRelay(withTunnel({ enabled: true, type: "quick" }))).toBe(true);
  });

  it("is false when the merchant runs their own public URL", () => {
    expect(usesRelay(withTunnel({ enabled: false }))).toBe(false);
    expect(usesRelay(withTunnel({ type: "named" }))).toBe(false);
  });
});

describe("openclaw.plugin.json", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../openclaw.plugin.json", import.meta.url), "utf8"));

  it("loads at startup and declares every registered tool", () => {
    const tools: string[] = [];
    plugin.register({ registerHttpRoute: () => {}, registerTool: (tool: { name: string }) => tools.push(tool.name) });

    expect(manifest.activation.onStartup).toBe(true);
    expect(manifest.contracts.tools).toEqual(tools);
  });
});

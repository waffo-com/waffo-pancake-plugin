import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bindWebhookToLoopback, findHermesBin, supportsPlatformDelivery } from "../../src/setup/hermes";

let home: string;

function touch(path: string, content = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode: 0o755 });
  return path;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pancake-hermes-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", "/usr/bin:/bin");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("findHermesBin", () => {
  it("finds each install layout, newest first, then PATH", () => {
    const hermesDir = join(home, ".hermes");
    expect(findHermesBin(hermesDir)).toBeNull();

    const onPath = touch(join(home, "tools", "hermes"), "#!/bin/sh\n");
    vi.stubEnv("PATH", `${join(home, "tools")}:/usr/bin:/bin`);
    expect(findHermesBin(hermesDir)).toBe(onPath);

    for (const path of [".local/bin/hermes", ".hermes/hermes-agent/venv/bin/hermes", ".hermes/hermes-agent/.hermes/bin/hermes"]) {
      const bin = touch(join(home, path));
      expect(findHermesBin(hermesDir)).toBe(bin);
    }
  });
});

describe("supportsPlatformDelivery", () => {
  const adapter = () => join(home, "gateway", "platforms", "webhook.py");

  it("accepts both places the platform list has lived", () => {
    touch(adapter(), 'DELIVER = {"telegram", "feishu"}');
    expect(supportsPlatformDelivery(home)).toBe(true);
    touch(adapter(), "from gateway.webhook_targets import is_dispatchable_target");
    expect(supportsPlatformDelivery(home)).toBe(true);
  });

  it("reports an old build, and an unknown one when the source is elsewhere", () => {
    expect(supportsPlatformDelivery(home)).toBeNull();
    touch(adapter(), 'DELIVER = {"telegram"}');
    expect(supportsPlatformDelivery(home)).toBe(false);
  });
});

describe("bindWebhookToLoopback", () => {
  const block = (host: string, secret = '"INSECURE_NO_AUTH"') =>
    `api:\n  host: 0.0.0.0\nplatforms:\n  webhook:\n    enabled: true\n    extra:\n      host: ${host}\n      port: 8644\n      secret: ${secret}\nother:\n  host: 0.0.0.0\n`;

  it.each(['"0.0.0.0"', "'0.0.0.0'", "0.0.0.0"])("changes the host an earlier setup wrote as %s", (host) => {
    expect(bindWebhookToLoopback(block(host))).toEqual({ yaml: block('"127.0.0.1"'), loopback: true });
  });

  it("leaves a loopback host alone", () => {
    expect(bindWebhookToLoopback(block("localhost"))).toEqual({ yaml: block("localhost"), loopback: true });
  });

  it("keeps a public listener that has its own secret, and reports it", () => {
    const yaml = block('"0.0.0.0"', '"real-secret"');
    expect(bindWebhookToLoopback(yaml)).toEqual({ yaml, loopback: false });
  });

  it("reports a block without a host", () => {
    const yaml = "platforms:\n  webhook:\n    enabled: true\n";
    expect(bindWebhookToLoopback(yaml)).toEqual({ yaml, loopback: false });
  });
});

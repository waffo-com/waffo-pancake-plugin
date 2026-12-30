import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { derivePluginId, getOrCreateRelayIdentity, loadRelayIdentity, replacedUrlNotice } from "../../src/relay/identity";

describe("relay identity", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pancake-identity-"));
    file = join(dir, "nested", "secret");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("derives the same ID as the relay", () => {
    // Same vector as waffo-pancake-webhook-relay tests/worker.test.ts.
    expect(derivePluginId("0123456789abcdef".repeat(4))).toBe("9ec05798-4a40-8f7d-ab48-22149138a2a4");
  });

  it("creates an owner-only secret once and keeps the ID afterwards", () => {
    expect(loadRelayIdentity(file)).toBeNull();

    const first = getOrCreateRelayIdentity(file);
    const second = getOrCreateRelayIdentity(file);

    expect(second).toEqual(first);
    expect(first.pluginId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("gives each install its own identity", () => {
    expect(getOrCreateRelayIdentity(file).pluginId).not.toBe(getOrCreateRelayIdentity(join(dir, "other")).pluginId);
  });

  it("refuses a damaged secret instead of replacing it", () => {
    const damaged = join(dir, "damaged");
    writeFileSync(damaged, "abc");
    expect(() => getOrCreateRelayIdentity(damaged)).toThrow(/damaged/);
    expect(readFileSync(damaged, "utf8")).toBe("abc");
  });

  it("names both URLs for an upgraded install and stays quiet for a new one", () => {
    const url = "https://relay.waffo.ai/webhook/new";
    expect(replacedUrlNotice("old", url)).toBe(
      "If Pancake Dashboard still has https://relay.waffo.ai/webhook/old, replace it with https://relay.waffo.ai/webhook/new",
    );
    expect(replacedUrlNotice(undefined, url)).toBeNull();
    expect(replacedUrlNotice(null, url)).toBeNull();
  });
});

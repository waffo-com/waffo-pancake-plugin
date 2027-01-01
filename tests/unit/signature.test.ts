import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSign, generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createWebhookHandler } from "../../src/routes/webhook";
import { resetForTesting } from "../../src/processors/idempotency";
import { triggerAgent } from "../../src/agent/trigger";

vi.mock("../../src/agent/trigger", () => ({ triggerAgent: vi.fn(async () => ({ success: true })) }));

const test = generateKeyPairSync("rsa", { modulusLength: 2048 });
const prod = generateKeyPairSync("rsa", { modulusLength: 2048 });

function sign(body: string, key = test.privateKey, timestamp = Date.now()): string {
  return `t=${timestamp},v1=${createSign("RSA-SHA256").update(`${timestamp}.${body}`).sign(key, "base64")}`;
}

function event(mode: string): string {
  return JSON.stringify({ id: "whd_1", eventType: "order.completed", eventId: "PAY_1", storeId: "STO_1", mode, data: {} });
}

describe("webhook signature", () => {
  let server: Server;
  const store = {
    hasProcessedId: vi.fn(async () => false),
    saveEvent: vi.fn(async () => {}),
    addProcessedId: vi.fn(async () => {}),
    updateEventStatus: vi.fn(async () => {}),
  };

  const post = async (body: string, signature?: string) => {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}`, {
      method: "POST",
      body,
      headers: signature ? { "x-waffo-signature": signature } : {},
    });
    return response.status;
  };

  beforeAll(async () => {
    vi.stubEnv("WAFFO_WEBHOOK_TEST_PUBLIC_KEY", test.publicKey.export({ type: "spki", format: "pem" }).toString());
    vi.stubEnv("WAFFO_WEBHOOK_PROD_PUBLIC_KEY", prod.publicKey.export({ type: "spki", format: "pem" }).toString());
    const handler = createWebhookHandler(store as never);
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterAll(() => {
    server.close();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetForTesting();
  });

  it.each([
    ["test", test.privateKey],
    ["prod", prod.privateKey],
  ])("accepts a genuine %s event", async (mode, key) => {
    const body = event(mode);
    expect(await post(body, sign(body, key))).toBe(200);
    expect(triggerAgent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no signature", event("test"), undefined],
    ["a malformed signature", event("test"), "garbage"],
    ["a changed body", event("test"), sign(`${event("test")} `)],
    ["a prod event signed with the test key", event("prod"), sign(event("prod"))],
    ["an expired signature", event("test"), sign(event("test"), test.privateKey, Date.now() - 3_600_000)],
    ["a null body", "null", "garbage"],
  ])("rejects %s", async (_name, body, signature) => {
    expect(await post(body, signature)).toBe(401);
    expect(store.saveEvent).not.toHaveBeenCalled();
    expect(triggerAgent).not.toHaveBeenCalled();
  });
});

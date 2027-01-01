import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { Tunnel } from "cloudflared";
import { createTunnelManager, startQuickTunnel } from "../../src/tunnel/cloudflare";

// Mock the cloudflared module using the EventEmitter-based Tunnel class
vi.mock("cloudflared", () => {
  const mockStop = vi.fn();

  function makeTunnel(emitUrl: boolean) {
    const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};

    const t = {
      stop: mockStop,
      addHandler: (handler: (output: string) => void) => t.once("output", handler as (...args: unknown[]) => void),
      once(event: string, handler: (...args: unknown[]) => void) {
        listeners[event] = listeners[event] ?? [];
        listeners[event].push(handler);
        return t;
      },
      emit(event: string, ...args: unknown[]) {
        (listeners[event] ?? []).forEach((h) => h(...args));
      },
    };

    if (emitUrl) {
      setTimeout(() => t.emit("output", "https://test-abc.trycloudflare.com"), 0);
    } else {
      setTimeout(() => t.emit("connected"), 0);
    }

    return t;
  }

  return {
    Tunnel: {
      quick: vi.fn(() => makeTunnel(true)),
      withToken: vi.fn(() => makeTunnel(false)),
    },
  };
});

describe("TunnelManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when tunnel is disabled", async () => {
    const manager = createTunnelManager({
      enabled: false,
      type: "quick",
      port: 18789,
    });
    const url = await manager.start();
    expect(url).toBeNull();
    expect(manager.getUrl()).toBeNull();
  });

  it("starts a quick tunnel and returns URL", async () => {
    const manager = createTunnelManager({
      enabled: true,
      type: "quick",
      port: 18789,
    });
    const url = await manager.start();
    expect(url).toBe("https://test-abc.trycloudflare.com");
    expect(manager.getUrl()).toBe("https://test-abc.trycloudflare.com");
    manager.stop();
  });

  it("returns null for named tunnel without token", async () => {
    const manager = createTunnelManager({
      enabled: true,
      type: "named",
      port: 18789,
    });
    const url = await manager.start();
    expect(url).toBeNull();
  });

  it("stop clears the URL", async () => {
    const manager = createTunnelManager({
      enabled: true,
      type: "quick",
      port: 18789,
    });
    await manager.start();
    expect(manager.getUrl()).toBe("https://test-abc.trycloudflare.com");
    manager.stop();
    expect(manager.getUrl()).toBeNull();
  });
});

describe("startQuickTunnel", () => {
  const API_ERROR = 'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel"';

  function mockTunnel(...events: Array<[string, unknown]>) {
    vi.mocked(Tunnel.quick).mockImplementationOnce(() => {
      const t = Object.assign(new EventEmitter(), {
        stop: vi.fn(),
        addHandler: (handler: (output: string) => void) => t.on("output", handler),
      });
      setTimeout(() => events.forEach(([event, value]) => t.emit(event, value)), 0);
      return t as unknown as Tunnel;
    });
  }

  it("fails when cloudflared reports only its API host and exits", async () => {
    mockTunnel(["output", API_ERROR], ["exit", 1]);
    await expect(startQuickTunnel(18789)).rejects.toThrow(/exited with code 1/);
  });

  it("keeps waiting after the API host", async () => {
    mockTunnel(["output", API_ERROR], ["output", "INF |  https://real.trycloudflare.com  |"]);
    expect((await startQuickTunnel(18789)).url).toBe("https://real.trycloudflare.com");
  });

  it("stops a tunnel whose URL the relay does not accept, and starts another", async () => {
    mockTunnel(["output", "INF |  https://real.z1.trycloudflare.com  |"]);
    mockTunnel(["output", "INF |  https://next.trycloudflare.com  |"]);
    vi.mocked(Tunnel.quick).mockClear();
    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      {},
      { reconnectInitialBackoffMs: 1 },
    );

    expect(await manager.start()).toBe("https://next.trycloudflare.com");
    const [rejected, active] = vi.mocked(Tunnel.quick).mock.results.map((r) => r.value as Tunnel);
    expect(rejected.stop).toHaveBeenCalledTimes(1);
    expect(active.stop).not.toHaveBeenCalled();
    manager.stop();
  });
});

// New tests use the dependency injection API (third arg) for full control over
// tunnel lifecycle and health checks. These do not depend on the cloudflared mock above.
describe("TunnelManager — supervised reconnect", () => {
  let exitHandlers: Array<(code: number | null) => void>;

  function makeStartFn(urls: string[]) {
    let i = 0;
    return vi.fn(async () => {
      const url = urls[Math.min(i++, urls.length - 1)];
      return {
        url,
        stop: vi.fn(),
        onExit: vi.fn((h: (code: number | null) => void) => {
          exitHandlers.push(h);
        }),
      };
    });
  }

  beforeEach(() => {
    exitHandlers = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-registers via onUrlChange when cloudflared exits unexpectedly", async () => {
    vi.useFakeTimers();
    const onUrlChange = vi.fn();
    const startQuickTunnelFn = makeStartFn([
      "https://first.trycloudflare.com",
      "https://second.trycloudflare.com",
    ]);

    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      { onUrlChange },
      {
        startQuickTunnelFn,
        reconnectInitialBackoffMs: 100,
        healthCheckIntervalMs: 999_999,
      },
    );

    const initial = await manager.start();
    expect(initial).toBe("https://first.trycloudflare.com");
    expect(onUrlChange).not.toHaveBeenCalled();

    // simulate cloudflared crash
    exitHandlers[0](1);

    // advance through backoff + microtasks
    await vi.advanceTimersByTimeAsync(150);

    expect(startQuickTunnelFn).toHaveBeenCalledTimes(2);
    expect(manager.getUrl()).toBe("https://second.trycloudflare.com");
    expect(onUrlChange).toHaveBeenCalledTimes(1);
    expect(onUrlChange).toHaveBeenCalledWith("https://second.trycloudflare.com");

    manager.stop();
  });

  it("replaces a tunnel whose hostname stops resolving, but not on a brief DNS failure", async () => {
    vi.useFakeTimers();
    const onUrlChange = vi.fn();
    const healthCheck = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const startQuickTunnelFn = makeStartFn([
      "https://alive.trycloudflare.com",
      "https://recovered.trycloudflare.com",
    ]);

    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      { onUrlChange },
      {
        startQuickTunnelFn,
        reconnectInitialBackoffMs: 100,
        healthCheckIntervalMs: 1_000,
        healthCheck,
      },
    );

    await manager.start();
    expect(manager.getUrl()).toBe("https://alive.trycloudflare.com");

    // resolves once, then fails twice: kept
    await vi.advanceTimersByTimeAsync(3_500);
    expect(startQuickTunnelFn).toHaveBeenCalledTimes(1);

    // third failure in a row, then the backoff
    await vi.advanceTimersByTimeAsync(1_000);

    expect(healthCheck).toHaveBeenCalledWith("alive.trycloudflare.com");
    expect(startQuickTunnelFn).toHaveBeenCalledTimes(2);
    expect(manager.getUrl()).toBe("https://recovered.trycloudflare.com");
    expect(onUrlChange).toHaveBeenCalledWith("https://recovered.trycloudflare.com");

    manager.stop();
  });

  it("stop() prevents reconnect after close event", async () => {
    vi.useFakeTimers();
    const onUrlChange = vi.fn();
    const startQuickTunnelFn = makeStartFn([
      "https://only.trycloudflare.com",
      "https://should-never-start.trycloudflare.com",
    ]);

    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      { onUrlChange },
      {
        startQuickTunnelFn,
        reconnectInitialBackoffMs: 100,
        healthCheckIntervalMs: 999_999,
      },
    );

    await manager.start();
    manager.stop();
    exitHandlers[0](0);

    await vi.advanceTimersByTimeAsync(500);

    expect(startQuickTunnelFn).toHaveBeenCalledTimes(1);
    expect(onUrlChange).not.toHaveBeenCalled();
  });

  it("retries with backoff when reconnect attempt fails", async () => {
    vi.useFakeTimers();
    const onUrlChange = vi.fn();
    let calls = 0;
    const startQuickTunnelFn = vi.fn(async () => {
      calls++;
      if (calls === 2) throw new Error("simulated startup failure");
      const result = {
        url: calls === 1 ? "https://first.trycloudflare.com" : "https://third.trycloudflare.com",
        stop: vi.fn(),
        onExit: vi.fn((h: (code: number | null) => void) => {
          exitHandlers.push(h);
        }),
      };
      return result;
    });

    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      { onUrlChange },
      {
        startQuickTunnelFn,
        reconnectInitialBackoffMs: 100,
        healthCheckIntervalMs: 999_999,
      },
    );

    await manager.start();
    exitHandlers[0](1);

    // first reconnect attempt: 100ms backoff → fails
    await vi.advanceTimersByTimeAsync(150);
    expect(startQuickTunnelFn).toHaveBeenCalledTimes(2);

    // second reconnect attempt: 200ms (exponential) backoff → succeeds
    await vi.advanceTimersByTimeAsync(250);
    expect(startQuickTunnelFn).toHaveBeenCalledTimes(3);
    expect(manager.getUrl()).toBe("https://third.trycloudflare.com");
    expect(onUrlChange).toHaveBeenCalledWith("https://third.trycloudflare.com");

    manager.stop();
  });

  it.each(["quick", "named"] as const)("keeps retrying when the first %s start fails", async (type) => {
    vi.useFakeTimers();
    const url = `https://${type}.example.com`;
    const startFn = makeStartFn([url])
      .mockRejectedValueOnce(new Error("429"))
      .mockRejectedValueOnce(new Error("429"));
    const manager = createTunnelManager(
      { enabled: true, type, namedTunnelToken: "token", port: 18789 },
      {},
      { startQuickTunnelFn: startFn, startNamedTunnelFn: startFn, reconnectInitialBackoffMs: 100, healthCheckIntervalMs: 999_999 },
    );

    const started = manager.start();
    await vi.advanceTimersByTimeAsync(250);
    expect(startFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(50);
    expect(await started).toBe(url);

    // still supervised, with the backoff starting over
    exitHandlers[0](1);
    await vi.advanceTimersByTimeAsync(100);
    expect(startFn).toHaveBeenCalledTimes(4);
    manager.stop();
  });

  it("stop() ends the retries of a failed first start", async () => {
    vi.useFakeTimers();
    const startQuickTunnelFn = vi.fn().mockRejectedValue(new Error("offline"));
    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      {},
      { startQuickTunnelFn, reconnectInitialBackoffMs: 100 },
    );

    const started = manager.start();
    await vi.advanceTimersByTimeAsync(50);
    manager.stop();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await started).toBeNull();
    expect(startQuickTunnelFn).toHaveBeenCalledTimes(1);
  });

  it("waits for a new hostname to resolve before giving up on it", async () => {
    vi.useFakeTimers();
    const startQuickTunnelFn = makeStartFn(["https://slow.trycloudflare.com", "https://next.trycloudflare.com"]);
    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      {},
      { startQuickTunnelFn, reconnectInitialBackoffMs: 100, healthCheck: async () => false },
    );

    await manager.start();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(startQuickTunnelFn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000 + 200);
    expect(startQuickTunnelFn).toHaveBeenCalledTimes(2);
    manager.stop();
  });

  it("ignores the late exit of a tunnel it already replaced", async () => {
    vi.useFakeTimers();
    const startQuickTunnelFn = makeStartFn(["https://old.trycloudflare.com", "https://new.trycloudflare.com"]);
    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      {},
      { startQuickTunnelFn, reconnectInitialBackoffMs: 100, healthCheckIntervalMs: 1_000, dnsGraceMs: 1_000, healthCheck: async () => false },
    );

    await manager.start();
    await vi.advanceTimersByTimeAsync(1_200);
    expect(manager.getUrl()).toBe("https://new.trycloudflare.com");

    exitHandlers[0](0);
    await vi.advanceTimersByTimeAsync(300);
    expect(startQuickTunnelFn).toHaveBeenCalledTimes(2);
    manager.stop();
  });

  it("reconnects when the new tunnel exits before onUrlChange finishes", async () => {
    vi.useFakeTimers();
    let finishFirst = () => {};
    const onUrlChange = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve; }))
      .mockResolvedValue(undefined);
    const startQuickTunnelFn = makeStartFn([
      "https://first.trycloudflare.com",
      "https://second.trycloudflare.com",
      "https://third.trycloudflare.com",
    ]);
    const manager = createTunnelManager(
      { enabled: true, type: "quick", port: 18789 },
      { onUrlChange },
      { startQuickTunnelFn, reconnectInitialBackoffMs: 100, healthCheckIntervalMs: 999_999 },
    );

    await manager.start();
    exitHandlers[0](1);
    await vi.advanceTimersByTimeAsync(150);
    expect(onUrlChange).toHaveBeenCalledTimes(1);

    // exit fires only once, so it must not be dropped
    exitHandlers[1](1);
    finishFirst();
    await vi.advanceTimersByTimeAsync(500);

    expect(startQuickTunnelFn).toHaveBeenCalledTimes(3);
    expect(manager.getUrl()).toBe("https://third.trycloudflare.com");
    expect(onUrlChange).toHaveBeenLastCalledWith("https://third.trycloudflare.com");
    manager.stop();
  });

  it("restarts a named tunnel as a named tunnel, without reporting a new URL", async () => {
    vi.useFakeTimers();
    const onUrlChange = vi.fn();
    const startQuickTunnelFn = makeStartFn(["https://quick.trycloudflare.com"]);
    const startNamedTunnelFn = makeStartFn(["(configured domain)"]);
    const manager = createTunnelManager(
      { enabled: true, type: "named", namedTunnelToken: "token", port: 18789 },
      { onUrlChange },
      { startQuickTunnelFn, startNamedTunnelFn, reconnectInitialBackoffMs: 100 },
    );

    await manager.start();
    exitHandlers[0](1);
    await vi.advanceTimersByTimeAsync(150);

    expect(startNamedTunnelFn).toHaveBeenCalledTimes(2);
    expect(startQuickTunnelFn).not.toHaveBeenCalled();
    expect(onUrlChange).not.toHaveBeenCalled();
    manager.stop();
  });
});

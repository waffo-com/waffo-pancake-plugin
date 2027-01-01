export interface OpenClawConfig {
  plugins?: {
    allow?: string[];
    entries?: Record<string, { enabled?: boolean; config?: Record<string, unknown> } & Record<string, unknown>>;
    installs?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

function tunnelConfig(config: OpenClawConfig): { enabled?: boolean; type?: string } | undefined {
  return config.plugins?.entries?.pancake?.config?.tunnel as { enabled?: boolean; type?: string } | undefined;
}

/** Whether the plugin runs cloudflared itself, for a quick or a named tunnel. */
export function startsTunnel(config: OpenClawConfig): boolean {
  return tunnelConfig(config)?.enabled !== false;
}

/** Whether the plugin starts a quick tunnel and registers it, i.e. whether the relay URL works. */
export function usesRelay(config: OpenClawConfig): boolean {
  return startsTunnel(config) && tunnelConfig(config)?.type !== "named";
}

/** Enable the plugin with the chosen target, keeping every other setting from an earlier setup. */
export function applyPluginConfig(
  config: OpenClawConfig,
  target: { agentId: string; notifyTarget: unknown },
): OpenClawConfig {
  const { installs, ...plugins } = config.plugins ?? {};
  const allow = plugins.allow ?? [];
  const existing = plugins.entries?.pancake;

  // Setup used to write plugins.installs. OpenClaw finds the plugin without it, and recent versions
  // refuse to start while it has entries.
  const { pancake: _, ...otherInstalls } = installs ?? {};

  return {
    ...config,
    plugins: {
      ...plugins,
      allow: allow.includes("pancake") ? allow : [...allow, "pancake"],
      entries: {
        ...plugins.entries,
        pancake: { ...existing, enabled: true, config: { ...existing?.config, ...target } },
      },
      ...(Object.keys(otherInstalls).length > 0 ? { installs: otherInstalls } : {}),
    },
  };
}

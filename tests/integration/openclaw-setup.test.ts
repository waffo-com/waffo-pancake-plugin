import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");

/** Stand-in for the cloudflared package CLI, whose real one downloads the binary from GitHub. */
const CLOUDFLARED_CLI = `
const { mkdirSync, writeFileSync } = require("node:fs");
if (process.env.FAIL_DOWNLOAD) process.exit(0);
mkdirSync(__dirname + "/../bin");
writeFileSync(__dirname + "/../bin/cloudflared", "#!/bin/sh\\nexit 0\\n", { mode: 0o755 });
`;

/** Stand-in for npm 12: installs the packages but does not run cloudflared's install script. */
const NPM = `#!/bin/sh
[ "$1" = pack ] || exit 0
mkdir -p package/node_modules/cloudflared/lib
cp "$FAKE_CLI" package/node_modules/cloudflared/lib/cloudflared.js
tar czf plugin.tgz package
rm -r package
`;

describe("openclaw-setup", () => {
  let sandbox: string;
  let home: string;
  let run = 0;

  beforeAll(() => {
    sandbox = mkdtempSync(join(tmpdir(), "pancake-setup-"));
    execFileSync(process.execPath, [
      join(ROOT, "node_modules/typescript/bin/tsc"), "-p", ROOT, "--outDir", join(sandbox, "dist"),
    ]);
    cpSync(join(ROOT, "bin"), join(sandbox, "bin"), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(sandbox, "package.json"));
    mkdirSync(join(sandbox, "path"));
    writeFileSync(join(sandbox, "path", "npm"), NPM, { mode: 0o755 });
    writeFileSync(join(sandbox, "cloudflared-cli.js"), CLOUDFLARED_CLI);
  }, 60_000);
  afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

  beforeEach(() => {
    home = join(sandbox, `home-${run++}`);
    mkdirSync(join(home, ".openclaw", "workspace-feishu-ou_test"), { recursive: true });
  });

  function setup(tunnel: object | undefined, env: Record<string, string> = {}) {
    const configFile = join(home, ".openclaw", "openclaw.json");
    writeFileSync(configFile, JSON.stringify({ plugins: { entries: { pancake: { config: { tunnel } } } } }));
    const { status, stdout } = spawnSync(process.execPath, [join(sandbox, "bin", "setup.mjs")], {
      input: "1\n",
      encoding: "utf8",
      env: {
        ...process.env,
        ...env,
        HOME: home,
        FAKE_CLI: join(sandbox, "cloudflared-cli.js"),
        PATH: `${join(sandbox, "path")}${delimiter}${process.env.PATH}`,
      },
    });
    return {
      status,
      stdout,
      tunnel: JSON.parse(readFileSync(configFile, "utf8")).plugins.entries.pancake.config.tunnel,
      downloaded: existsSync(join(home, ".openclaw/extensions/pancake/node_modules/cloudflared/bin/cloudflared")),
    };
  }

  it("downloads cloudflared and shows the relay URL for the default quick tunnel", () => {
    const result = setup(undefined);
    expect(result).toMatchObject({ status: 0, downloaded: true });
    expect(result.stdout).toContain("/webhook/");
  });

  it("downloads cloudflared for a named tunnel without showing a relay URL", () => {
    const named = { type: "named", namedTunnelToken: "test-token" };
    const result = setup(named);
    expect(result).toMatchObject({ status: 0, downloaded: true, tunnel: named });
    expect(result.stdout).toContain("does not use the Waffo relay");
    expect(result.stdout).not.toContain("permanent Webhook URL");
  });

  it("stops when cloudflared for a named tunnel cannot be downloaded", () => {
    const result = setup({ type: "named", namedTunnelToken: "test-token" }, { FAIL_DOWNLOAD: "1" });
    expect(result).toMatchObject({ status: 1, downloaded: false });
    expect(result.stdout).not.toContain("All set");
  });

  it("does not download cloudflared when the tunnel is disabled", () => {
    expect(setup({ enabled: false })).toMatchObject({ status: 0, downloaded: false });
  });
});

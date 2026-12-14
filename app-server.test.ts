import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { PROXY_SOURCE } from "./host.js";
import { readProfileFile } from "./profile.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true })));
});

it(
  "starts Codex app-server with the profile model and provider",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "codex-profile-launch-"));
    tempDirs.push(home);
    await writeFile(
      join(home, "config.toml"),
      [
        "[model_providers.kimi]",
        'name = "Kimi"',
        'base_url = "https://api.kimi.com/coding/v1"',
        'wire_api = "responses"',
      ].join("\n"),
    );
    await writeFile(
      join(home, "kimi.config.toml"),
      [
        'model = "k3.1-pro"',
        'model_provider = "kimi"',
        'model_reasoning_effort = "high"',
      ].join("\n"),
    );
    const profile = await readProfileFile(home, "kimi");
    const proxyPath = join(home, "proxy.mjs");
    await writeFile(proxyPath, PROXY_SOURCE, { mode: 0o700 });
    const child = spawn(process.execPath, [proxyPath, ...profile.args, "app-server"], {
      cwd: home,
      env: { ...process.env, CODEX_HOME: home },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const response = new Promise<Record<string, unknown>>((resolve, reject) => {
      let buffer = "";
      let initialized = false;
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for thread/start")),
        15_000,
      );
      child.stderr.on("data", (chunk) => {
        buffer += chunk.toString();
      });
      child.stdout.on("data", (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim() === "") continue;
          if (!line.trimStart().startsWith("{")) continue;
          const message = JSON.parse(line) as Record<string, unknown>;
          if (message.id === 1 && !initialized) {
            initialized = true;
            child.stdin.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "thread/start",
                params: {
                  cwd: home,
                  model: "gpt-6.3-astra",
                  modelProvider: "openai",
                },
              })}\n`,
            );
          }
          if (message.id === 2) {
            clearTimeout(timer);
            resolve(message);
          }
        }
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code !== 0) {
          clearTimeout(timer);
          reject(new Error(`codex app-server exited with ${code}: ${buffer}`));
        }
      });
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "codex-profiles-test", version: "1.0.0" },
            capabilities: { experimentalApi: true },
          },
        })}\n`,
      );
    });

    try {
      const message = await response;
      expect(JSON.stringify(message)).toContain("k3.1-pro");
      expect(JSON.stringify(message)).toContain('"modelProvider":"kimi"');
    } finally {
      child.kill("SIGTERM");
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((resolve) => child.once("exit", () => resolve()));
      }
    }
  },
  20_000,
);

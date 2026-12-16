import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it, vi } from "vitest";
import { CATALOG_PROXY_SOURCE } from "./host.js";
import { listCodexModels } from "./models.js";

const temporaryDirectories: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }
  }
  vi.unstubAllEnvs();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const FAKE_CODEX = `#!/usr/bin/env node
import { createInterface } from "node:readline";

const marker = process.argv.find((arg) => arg.startsWith("--fake-profile="));
const profile = marker === undefined ? "base" : marker.slice("--fake-profile=".length);
const catalogs = {
  base: [
    { id: "base", model: "base-model", isDefault: true },
    { id: "shared", model: "shared-model", isDefault: false },
  ],
  kimi: [
    { id: "kimi", model: "k3.1-pro", isDefault: true },
    { id: "shared", model: "shared-model", isDefault: false },
  ],
  other: [
    { id: "other", model: "other-model", isDefault: true },
    { id: "kimi", model: "k3.1-pro", isDefault: false },
  ],
};
const data = catalogs[profile] ?? catalogs.base;
let clientName = "";
createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  let result = {};
  if (message.method === "initialize") {
    clientName = message.params?.clientInfo?.name ?? "";
    result = { userAgent: "fake-codex" };
  } else if (message.method === "model/list") {
    if (clientName === "bb-codex-profiles") {
      const firstPage = message.params?.cursor === undefined;
      result = {
        data: firstPage ? data.slice(0, 1) : data.slice(1),
        nextCursor: firstPage ? "page-2" : null,
      };
    } else {
      result = { data };
    }
  } else if (message.method === "config/read") {
    result = { config: { model: data.find((model) => model.isDefault)?.model ?? null } };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
});
`;

async function installFakeCodex(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "codex-profiles-fake-"));
  temporaryDirectories.push(directory);
  const executable = join(directory, "codex");
  await writeFile(executable, FAKE_CODEX, { mode: 0o755 });
  await chmod(executable, 0o755);
  vi.stubEnv("PATH", `${directory}${delimiter}${process.env.PATH ?? ""}`);
  return directory;
}

function nextMessage(
  child: ChildProcessWithoutNullStreams,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const timer = setTimeout(() => {
      lines.close();
      reject(new Error("Timed out waiting for the model catalog proxy"));
    }, 10_000);
    lines.on("line", (line) => {
      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        clearTimeout(timer);
        lines.close();
        resolve(message);
      } catch {
        // The proxy only writes JSON-RPC responses; ignore unrelated output.
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      lines.close();
      reject(error);
    });
  });
}

it("reads and paginates one profile's own Codex model catalog", async () => {
  await installFakeCodex();
  await expect(
    listCodexModels(["--fake-profile=kimi"]),
  ).resolves.toEqual({
    models: ["k3.1-pro", "shared-model"],
    defaultModel: "k3.1-pro",
  });
});

it("keeps the shared catalog stable while merging unique profile models", async () => {
  const directory = await installFakeCodex();
  const proxyPath = join(directory, "catalog-proxy.mjs");
  const manifestPath = join(directory, "manifest.json");
  await writeFile(proxyPath, CATALOG_PROXY_SOURCE, { mode: 0o755 });
  await writeFile(
    manifestPath,
    JSON.stringify({
      profiles: [
        ["--fake-profile=kimi"],
        ["--fake-profile=other"],
      ],
    }),
  );
  const child = spawn(
    process.execPath,
    [proxyPath, "--catalog-manifest", manifestPath],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  children.push(child);

  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "test", version: "1" },
        capabilities: {},
      },
    })}\n`,
  );
  expect(await nextMessage(child)).toMatchObject({
    id: 1,
    result: { userAgent: "fake-codex" },
  });
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`,
  );
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "model/list",
      params: {},
    })}\n`,
  );

  const response = await nextMessage(child);
  expect(response.id).toBe(2);
  const data = (response.result as { data: Array<Record<string, unknown>> }).data;
  expect(data).toEqual([
    expect.objectContaining({ model: "base-model", isDefault: true }),
    expect.objectContaining({ model: "shared-model", isDefault: false }),
    expect.objectContaining({ model: "k3.1-pro", isDefault: false }),
    expect.objectContaining({ model: "other-model", isDefault: false }),
  ]);
});

import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { hostContract, profileIdSchema } from "./contract.js";
import { listCodexModels } from "./models.js";
import { codexHome, discoverProfileFiles, readProfileFile } from "./profile.js";

export const PROXY_SOURCE = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const requestFields = new Map([
  ["thread/start", ["model", "modelProvider", "serviceTier"]],
  ["thread/resume", ["model", "modelProvider", "serviceTier"]],
  ["thread/fork", ["model", "modelProvider", "serviceTier"]],
  ["turn/start", ["model", "effort", "serviceTier", "serviceTierForTurn"]],
  ["turn/steer", ["model", "effort", "serviceTier", "serviceTierForTurn"]],
]);
const nestedConfigFields = [
  "model",
  "model_provider",
  "model_reasoning_effort",
  "model_catalog_json",
  "service_tier",
  "serviceTierForTurn",
  "web_search",
];

function scrub(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return line;
  }
  const fields = requestFields.get(message?.method);
  if (!Array.isArray(fields) || message.params === null || typeof message.params !== "object") {
    return line;
  }
  for (const field of fields) delete message.params[field];
  const config = message.params.config;
  if (config !== null && typeof config === "object" && !Array.isArray(config)) {
    for (const field of nestedConfigFields) delete config[field];
  }
  return JSON.stringify(message);
}

const child = spawn("codex", process.argv.slice(2), {
  env: process.env,
  stdio: ["pipe", "inherit", "inherit"],
});
child.on("error", (error) => {
  process.stderr.write(\`Codex profile proxy could not start codex: \${error.message}\\n\`);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  if (signal !== null) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  child.stdin.write(\`\${scrub(line)}\\n\`);
});
lines.on("close", () => child.stdin.end());

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => child.kill(signal));
}
`;

export const CATALOG_PROXY_SOURCE = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const manifestFlag = "--catalog-manifest";
const manifestIndex = process.argv.indexOf(manifestFlag);
let profileArgsList = [];
if (manifestIndex !== -1 && typeof process.argv[manifestIndex + 1] === "string") {
  try {
    const manifest = JSON.parse(readFileSync(process.argv[manifestIndex + 1], "utf8"));
    if (Array.isArray(manifest.profiles)) {
      profileArgsList = manifest.profiles
        .filter((args) => Array.isArray(args) && args.every((arg) => typeof arg === "string"))
        .slice(0, 64);
    }
  } catch (error) {
    process.stderr.write("Codex profile catalog could not read its manifest: " + error.message + "\\n");
  }
}

function spawnPeer(args) {
  const child = spawn("codex", [...args, "app-server"], {
    env: process.env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const peer = {
    child,
    exited: false,
    nextId: 1,
    pending: new Map(),
  };
  const failAll = (error) => {
    for (const entry of peer.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    peer.pending.clear();
  };
  child.on("error", (error) => {
    peer.exited = true;
    failAll(error);
  });
  child.on("exit", (code, signal) => {
    peer.exited = true;
    failAll(new Error("Codex app-server exited (" + (signal ?? "code " + code) + ")."));
  });
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message.id !== "number") return;
    const entry = peer.pending.get(message.id);
    if (entry === undefined) return;
    peer.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error !== undefined) {
      entry.reject(new Error(message.error?.message ?? "Codex request failed."));
    } else {
      entry.resolve(message.result);
    }
  });
  return peer;
}

function peerRequest(peer, method, params) {
  return new Promise((resolve, reject) => {
    if (peer.exited) {
      reject(new Error("Codex app-server is not running."));
      return;
    }
    const id = peer.nextId++;
    const timer = setTimeout(() => {
      peer.pending.delete(id);
      reject(new Error("Timed out waiting for Codex " + method + "."));
    }, 20_000);
    peer.pending.set(id, { resolve, reject, timer });
    peer.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
  });
}

function peerNotify(peer, method) {
  if (!peer.exited) {
    peer.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\\n");
  }
}

function stop(peer) {
  if (peer.exited) return;
  peer.child.stdin.end();
  peer.child.kill("SIGTERM");
  const timer = setTimeout(() => {
    if (!peer.exited) peer.child.kill("SIGKILL");
  }, 1_000);
  timer.unref();
}

const base = spawnPeer([]);
const profilePeers = [];
let profilesReady = Promise.resolve([]);
let shuttingDown = false;

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  stop(base);
  for (const peer of profilePeers) stop(peer);
  process.exit(code ?? 0);
}

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}

function respondError(id, message) {
  process.stdout.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message },
    }) + "\\n",
  );
}

function modelKey(entry) {
  if (entry === null || typeof entry !== "object") return null;
  for (const key of ["model", "id", "slug"]) {
    if (typeof entry[key] === "string" && entry[key].length > 0) return entry[key];
  }
  return null;
}

function mergeCatalogs(baseResult, profileResults) {
  if (baseResult === null || typeof baseResult !== "object") return baseResult;
  const merged = [];
  const seen = new Set();
  const add = (result, keepDefaults) => {
    if (result === null || typeof result !== "object" || !Array.isArray(result.data)) return;
    for (const entry of result.data) {
      const key = modelKey(entry);
      if (key !== null && seen.has(key)) continue;
      if (key !== null) seen.add(key);
      merged.push(keepDefaults ? entry : { ...entry, isDefault: false });
    }
  };
  add(baseResult, true);
  for (const result of profileResults) add(result, false);
  return { ...baseResult, data: merged, nextCursor: null };
}

async function startProfilePeers(initializeParams) {
  const started = await Promise.all(
    profileArgsList.map(async (args) => {
      const peer = spawnPeer(args);
      try {
        await peerRequest(peer, "initialize", initializeParams);
        peerNotify(peer, "initialized");
        profilePeers.push(peer);
        return peer;
      } catch {
        stop(peer);
        return null;
      }
    }),
  );
  return started.filter((peer) => peer !== null);
}

base.child.on("error", (error) => {
  process.stderr.write("Codex profile catalog could not start codex: " + error.message + "\\n");
  shutdown(127);
});
base.child.on("exit", (code, signal) => {
  if (!shuttingDown) shutdown(signal === null ? (code ?? 1) : 1);
});

const parentLines = createInterface({ input: process.stdin, crlfDelay: Infinity });
parentLines.on("line", async (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message === null || typeof message !== "object" || typeof message.method !== "string") return;
  if (message.id === undefined) {
    if (message.method === "initialized") peerNotify(base, "initialized");
    return;
  }
  if (message.method === "initialize") {
    try {
      const result = await peerRequest(base, "initialize", message.params);
      profilesReady = startProfilePeers(message.params);
      respond(message.id, result);
    } catch (error) {
      respondError(message.id, error.message);
    }
    return;
  }
  if (message.method === "model/list") {
    try {
      const [baseResult, profiles] = await Promise.all([
        peerRequest(base, message.method, message.params),
        profilesReady,
      ]);
      const profileResults = await Promise.allSettled(
        profiles.map((peer) => peerRequest(peer, message.method, message.params)),
      );
      respond(
        message.id,
        mergeCatalogs(
          baseResult,
          profileResults
            .filter((result) => result.status === "fulfilled")
            .map((result) => result.value),
        ),
      );
    } catch (error) {
      respondError(message.id, error.message);
    }
    return;
  }
  try {
    respond(message.id, await peerRequest(base, message.method, message.params));
  } catch (error) {
    respondError(message.id, error.message);
  }
});
parentLines.on("close", () => shutdown(0));

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => shutdown(0));
}
`;

async function ensureProxy(dataDir: string): Promise<string> {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const scriptPath = join(dataDir, "codex-profile-proxy.mjs");
  let current = "";
  try {
    current = await readFile(scriptPath, "utf8");
  } catch {}
  if (current !== PROXY_SOURCE) {
    await writeFile(scriptPath, PROXY_SOURCE, { mode: 0o700 });
  }
  await chmod(scriptPath, 0o700);
  return scriptPath;
}

async function ensureCatalogProxy(dataDir: string): Promise<string> {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const scriptPath = join(dataDir, "codex-profile-catalog-proxy.mjs");
  let current = "";
  try {
    current = await readFile(scriptPath, "utf8");
  } catch {}
  if (current !== CATALOG_PROXY_SOURCE) {
    await writeFile(scriptPath, CATALOG_PROXY_SOURCE, { mode: 0o700 });
  }
  await chmod(scriptPath, 0o700);
  return scriptPath;
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    discoverProfiles: async () => {
      const home = codexHome();
      return {
        codexHome: home,
        profiles: await discoverProfileFiles(home),
      };
    },
    prepareProfile: async ({ profileId }, context) => {
      const parsed = profileIdSchema.safeParse(profileId);
      if (!parsed.success) throw new Error("Invalid Codex profile id");
      const [wrapperPath, profile] = await Promise.all([
        ensureProxy(context.experimental_paths.dataDir),
        readProfileFile(codexHome(), parsed.data),
      ]);
      return { wrapperPath, args: profile.args };
    },
    prepareCatalog: async (_input, context) => {
      const home = codexHome();
      const discovered = await discoverProfileFiles(home);
      const profiles: string[][] = [];
      for (const profile of discovered.slice(0, 64)) {
        try {
          profiles.push((await readProfileFile(home, profile.id)).args);
        } catch {
          // A profile removed while preparing the stable catalog is skipped.
        }
      }
      const manifest = JSON.stringify({ profiles });
      const digest = createHash("sha256").update(manifest).digest("hex");
      const manifestPath = join(
        context.experimental_paths.dataDir,
        `codex-profile-catalog-${digest}.json`,
      );
      await mkdir(context.experimental_paths.dataDir, {
        recursive: true,
        mode: 0o700,
      });
      let current = "";
      try {
        current = await readFile(manifestPath, "utf8");
      } catch {}
      if (current !== manifest) {
        await writeFile(manifestPath, manifest, { mode: 0o600 });
      }
      return {
        wrapperPath: await ensureCatalogProxy(
          context.experimental_paths.dataDir,
        ),
        args: ["--catalog-manifest", manifestPath],
      };
    },
    listModels: async ({ profileId }) => {
      const profileArgs =
        profileId === null
          ? []
          : (await readProfileFile(codexHome(), profileId)).args;
      return listCodexModels(profileArgs);
    },
  },
});

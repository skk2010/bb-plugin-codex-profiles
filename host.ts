import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { hostContract, profileIdSchema } from "./contract.js";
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
  },
});

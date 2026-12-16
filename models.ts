import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_PAGES = 20;
const MAX_STDERR_BYTES = 8_000;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface RawModel {
  model: string;
  isDefault: boolean;
}

function modelRecord(value: unknown): RawModel | null {
  if (value === null || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const model =
    typeof item.model === "string" && item.model.length > 0
      ? item.model
      : typeof item.id === "string" && item.id.length > 0
        ? item.id
        : null;
  if (model === null) return null;
  return { model, isDefault: item.isDefault === true };
}

function messageFor(value: unknown, fallback: string): string {
  if (value !== null && typeof value === "object") {
    const message = (value as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return fallback;
}

/**
 * Read one Codex configuration's own model catalog. This runs directly on the
 * selected machine rather than changing BB's shared host-scoped provider
 * environment, so a new-thread choice cannot alter existing threads.
 */
export async function listCodexModels(
  profileArgs: readonly string[],
): Promise<{
  models: string[];
  defaultModel: string | null;
}> {
  const child = spawn("codex", [...profileArgs, "app-server"], {
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<number, PendingRequest>();
  let nextId = 1;
  let stderr = "";
  let exited = false;

  const failAll = (error: Error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };

  child.on("error", (error) => failAll(error));
  child.on("exit", (code, signal) => {
    exited = true;
    failAll(
      new Error(
        `Codex app-server exited before returning models (${signal ?? `code ${code ?? 1}`}).`,
      ),
    );
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    if (stderr.length < MAX_STDERR_BYTES) {
      stderr = `${stderr}${chunk.toString()}`.slice(0, MAX_STDERR_BYTES);
    }
  });

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof message.id !== "number") return;
    const request = pending.get(message.id);
    if (request === undefined) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error !== undefined) {
      request.reject(
        new Error(messageFor(message.error, "Codex model/list failed")),
      );
    } else {
      request.resolve(message.result);
    }
  });

  const request = (method: string, params: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (exited) {
        reject(new Error("Codex app-server is not running."));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new Error(
            `Timed out waiting for Codex ${method}${
              stderr.trim().length === 0 ? "" : `: ${stderr.trim()}`
            }`,
          ),
        );
      }, REQUEST_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });

  const notify = (method: string): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  };

  try {
    await request("initialize", {
      clientInfo: { name: "bb-codex-profiles", title: "BB Codex Profiles", version: "1" },
      capabilities: { experimentalApi: false, requestAttestation: false },
    });
    notify("initialized");

    const models: RawModel[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = (await request("model/list", {
        includeHidden: false,
        ...(cursor === null ? {} : { cursor }),
      })) as { data?: unknown; nextCursor?: unknown };
      if (Array.isArray(result.data)) {
        for (const entry of result.data) {
          const model = modelRecord(entry);
          if (model === null || seen.has(model.model)) continue;
          seen.add(model.model);
          models.push(model);
        }
      }
      cursor = typeof result.nextCursor === "string" ? result.nextCursor : null;
      if (cursor === null) break;
    }

    let configuredModel: string | null = null;
    try {
      const config = (await request("config/read", {})) as {
        config?: unknown;
      };
      if (config.config !== null && typeof config.config === "object") {
        const model = (config.config as { model?: unknown }).model;
        if (typeof model === "string" && seen.has(model)) configuredModel = model;
      }
    } catch {
      // model/list defaults remain useful when config/read is unavailable.
    }
    if (configuredModel !== null) {
      for (const model of models) {
        model.isDefault = model.model === configuredModel;
      }
    }
    return {
      models: models.map((model) => model.model),
      defaultModel:
        models.find((model) => model.isDefault)?.model ??
        models[0]?.model ??
        null,
    };
  } finally {
    lines.close();
    child.stdin.end();
    child.kill("SIGTERM");
    const killTimer = setTimeout(() => {
      if (!exited) child.kill("SIGKILL");
    }, 1_000);
    killTimer.unref();
  }
}

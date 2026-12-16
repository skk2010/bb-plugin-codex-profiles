import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "./server.js";

const hosts = [
  {
    id: "host-primary",
    name: "Primary",
    status: "connected",
    type: "persistent",
    lifecycle: { phase: "active" },
  },
  {
    id: "host-local",
    name: "Local",
    status: "connected",
    type: "persistent",
    lifecycle: { phase: "active" },
  },
] as const;

const profilesByHost: Record<
  string,
  Array<{
    id: string;
    model: string;
    modelProvider: string;
    reasoningEffort: string | null;
  }>
> = {
  "host-primary": [],
  "host-local": [
    {
      id: "kimi",
      model: "k3.1-pro",
      modelProvider: "kimi",
      reasoningEffort: "high",
    },
  ],
};

const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(disposers.splice(0).map((dispose) => dispose()));
});

async function setup() {
  const modelCalls: unknown[][] = [];
  const modelProfiles: Array<string | null> = [];
  const metadata = new Map<string, Record<string, string>>();
  const { bb, harness } = createFakePluginHost({
    pluginId: "codex-profiles",
    sdk: {
      hosts: { list: async () => hosts },
      system: {
        config: async () => ({ primaryHostId: "host-primary" }),
      },
      projects: {
        get: async () => ({
          sources: [
            {
              id: "source-local",
              hostId: "host-local",
              isDefault: true,
              createdAt: 1,
            },
          ],
        }),
      },
      environments: {
        get: async () => ({ hostId: "host-local" }),
      },
      providers: {
        models: async (...args: unknown[]) => {
          modelCalls.push(args);
          const input = args[0] as { hostId?: string; projectId?: string };
          const model =
            input.hostId === "host-primary" ? "gpt-6.3-astra" : "k3.1-pro";
          return {
            models: [{ model, isDefault: true }],
            selectedOnlyModels: [],
            modelLoadError: null,
          };
        },
      },
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "project-1",
          providerId: "codex",
          sourceThreadId: null,
          originPluginId: threadId === "thread-from-plugin" ? "another-plugin" : null,
        }),
        getPluginMetadata: async ({ threadId }: { threadId: string }) =>
          metadata.get(threadId) ?? null,
        updatePluginMetadata: async ({
          threadId,
          set,
        }: {
          threadId: string;
          set: Record<string, string>;
        }) => {
          const next = { ...(metadata.get(threadId) ?? {}), ...set };
          metadata.set(threadId, next);
          return next;
        },
      },
    },
    experimental_callHostRpc: async ({ method, hostId, input }) => {
      if (method === "discoverProfiles") {
        return {
          codexHome: "/home/test/.codex",
          profiles: profilesByHost[hostId] ?? [],
        };
      }
      if (method === "prepareProfile") {
        return {
          wrapperPath: `/tmp/${hostId}/proxy.mjs`,
          args: ["model=\"k3.1-pro\""],
        };
      }
      if (method === "prepareCatalog") {
        return {
          wrapperPath: `/tmp/${hostId}/catalog-proxy.mjs`,
          args: ["--catalog-manifest", `/tmp/${hostId}/catalog.json`],
        };
      }
      if (method === "listModels") {
        const profileId = (input as { profileId: string | null }).profileId;
        modelProfiles.push(profileId);
        return profileId === null
          ? { models: ["gpt-6.3-astra"], defaultModel: "gpt-6.3-astra" }
          : { models: ["k3.1-pro"], defaultModel: "k3.1-pro" };
      }
      throw new Error(`Unexpected host method ${String(method)}`);
    },
  });
  disposers.push(() => harness.lifecycle.dispose());
  await plugin(bb);
  return { harness, modelCalls, modelProfiles, metadata };
}

describe("Codex profile host routing", () => {
  it("returns profile host availability and the project execution host", async () => {
    const { harness } = await setup();
    const result = await harness.behavior.callRpc("profiles_list", {
      projectId: "project-1",
    });
    expect(result).toMatchObject({
      profiles: [
        {
          id: "kimi",
          model: "k3.1-pro",
          hostIds: ["host-local"],
        },
      ],
      hosts: [
        { id: "host-primary", name: "Primary" },
        { id: "host-local", name: "Local" },
      ],
      primaryHostId: "host-primary",
      projectHostIds: ["host-local"],
      projectDefaultHostId: "host-local",
    });
  });

  it("checks profiles on the selected execution host or environment", async () => {
    const { harness } = await setup();
    await expect(
      harness.behavior.callRpc("profiles_for_executor", {
        projectId: "project-1",
        hostId: "host-local",
      }),
    ).resolves.toEqual({
      hostId: "host-local",
      profiles: [
        {
          id: "kimi",
          model: "k3.1-pro",
          modelProvider: "kimi",
          reasoningEffort: "high",
          hostIds: ["host-local"],
        },
      ],
      error: null,
    });
    await expect(
      harness.behavior.callRpc("profiles_for_executor", {
        projectId: "project-1",
        hostId: "host-primary",
      }),
    ).resolves.toEqual({
      hostId: "host-primary",
      profiles: [],
      error: null,
    });
    await expect(
      harness.behavior.callRpc("profiles_for_executor", {
        projectId: "project-1",
        environmentId: "environment-1",
      }),
    ).resolves.toMatchObject({
      hostId: "host-local",
      profiles: [{ id: "kimi", hostIds: ["host-local"] }],
      error: null,
    });
  });

  it("refreshes the selected profile without changing the shared host catalog", async () => {
    const { harness, modelCalls, modelProfiles } = await setup();
    const before = await harness.behavior.resolveProviderEnv("codex", {
      threadId: null,
      projectId: null,
      hostId: "host-local",
    });
    const result = await harness.behavior.callRpc("profiles_refresh_models", {
      projectId: "project-1",
      profileId: "kimi",
      hostId: "host-local",
    });
    expect(result).toMatchObject({
      hostId: "host-local",
      models: ["k3.1-pro"],
      error: null,
    });
    expect(modelCalls[0]?.[0]).toMatchObject({
      providerId: "codex",
      hostId: "host-local",
      preferCached: false,
    });
    expect(modelProfiles).toEqual(["kimi"]);
    const after = await harness.behavior.resolveProviderEnv("codex", {
      threadId: null,
      projectId: null,
      hostId: "host-local",
    });
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).toContain("--catalog-manifest");
    expect(JSON.stringify(after)).not.toContain("k3.1-pro");
  });

  it("keeps an existing thread on its pinned profile while a new draft changes", async () => {
    const { harness, metadata } = await setup();
    metadata.set("thread-existing", {
      profileId: "__base__",
      source: "new-thread",
    });
    const before = await harness.behavior.resolveProviderEnv("codex", {
      threadId: "thread-existing",
      projectId: "project-1",
      hostId: "host-local",
    });
    await harness.behavior.callRpc("profiles_refresh_models", {
      projectId: "project-1",
      profileId: "kimi",
      hostId: "host-local",
    });
    const after = await harness.behavior.resolveProviderEnv("codex", {
      threadId: "thread-existing",
      projectId: "project-1",
      hostId: "host-local",
    });
    expect(before).toEqual([]);
    expect(after).toEqual([]);
    expect(metadata.get("thread-existing")).toEqual({
      profileId: "__base__",
      source: "new-thread",
    });
  });

  it("pins a profile on a composer-created thread", async () => {
    const { harness } = await setup();
    await harness.behavior.callRpc("profiles_set_default", {
      projectId: "project-1",
      profileId: "kimi",
    });

    const env = await harness.behavior.resolveProviderEnv("codex", {
      threadId: "thread-from-composer",
      projectId: "project-1",
      hostId: "host-local",
    });
    expect(JSON.stringify(env)).toContain("k3.1-pro");
    await expect(
      harness.behavior.callRpc("profiles_threads", {
        threadIds: ["thread-from-composer"],
      }),
    ).resolves.toEqual({
      threads: {
        "thread-from-composer": {
          profileId: "kimi",
          source: "project",
        },
      },
    });
  });

  it("does not consume or apply selections for a thread created by another plugin", async () => {
    const { harness } = await setup();
    await harness.behavior.callRpc("profiles_set_pending", {
      projectId: "project-1",
      profileId: "kimi",
    });

    const env = await harness.behavior.resolveProviderEnv("codex", {
      threadId: "thread-from-plugin",
      projectId: "project-1",
      hostId: "host-local",
    });
    expect(env).toEqual([]);
    await expect(
      harness.behavior.callRpc("profiles_get_pending", {
        projectId: "project-1",
      }),
    ).resolves.toEqual({ profileId: "kimi" });
    await expect(
      harness.behavior.callRpc("profiles_threads", {
        threadIds: ["thread-from-plugin"],
      }),
    ).resolves.toEqual({ threads: {} });
  });

  it("resolves project and environment routes to the execution host", async () => {
    const { harness, modelCalls } = await setup();
    await harness.behavior.callRpc("profiles_refresh_models", {
      projectId: "project-1",
      profileId: "kimi",
    });
    await harness.behavior.callRpc("profiles_refresh_models", {
      projectId: "project-1",
      profileId: "kimi",
      environmentId: "environment-1",
    });
    expect(
      modelCalls.map((call) => (call[0] as { hostId?: string }).hostId),
    ).toEqual(["host-local", "host-local"]);
  });

  it("falls back to the base catalog when the profile is absent on the host", async () => {
    const { harness, modelProfiles } = await setup();
    const result = await harness.behavior.callRpc("profiles_refresh_models", {
      projectId: "project-1",
      profileId: "kimi",
      hostId: "host-primary",
    });
    expect(result.error).toContain("not available on Primary");
    expect(result.models).toEqual(["gpt-6.3-astra"]);
    expect(modelProfiles).toEqual([null]);
    const env = await harness.behavior.resolveProviderEnv("codex", {
      threadId: null,
      projectId: null,
      hostId: "host-primary",
    });
    expect(JSON.stringify(env)).toContain("--catalog-manifest");
  });
});

import { defineCli } from "@get-bb/plugin-sdk";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  BASE_PROFILE,
  hostContract,
  rpcContract,
  selectedProfileSchema,
  threadChoiceSchema,
  type CodexProfile,
  type CodexProfileMetadata,
  type CodexHost,
  type ThreadChoice,
} from "./contract.js";

const PROVIDER_ID = "codex";
const PROFILES_CHANGED = "codex-profiles-changed";
const PENDING_TTL_MS = 2 * 60_000;
const PROXY_MISSING = "/__bb_codex_profile_unavailable__";

type Pending = { profileId: string; expiresAt: number };
type ProjectHostContext = {
  hosts: CodexHost[];
  primaryHostId: string | null;
  projectHostIds: string[];
  projectDefaultHostId: string | null;
};

export default async function plugin(bb: BbPluginApi) {
  const kv = bb.storage.kv;
  const host = bb.hosts.experimental_client({ contract: hostContract });
  let modelRefreshTail: Promise<void> = Promise.resolve();

  function serializeModelRefresh<T>(work: () => Promise<T>): Promise<T> {
    const run = modelRefreshTail.then(work, work);
    modelRefreshTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function readProjectDefaults(): Promise<Record<string, string>> {
    return (await kv.get<Record<string, string>>("projectDefaults")) ?? {};
  }

  async function readChoice(threadId: string): Promise<ThreadChoice | null> {
    const metadata = await bb.sdk.threads.getPluginMetadata({ threadId });
    const parsed = threadChoiceSchema.safeParse(metadata);
    return parsed.success ? parsed.data : null;
  }

  async function writeChoice(
    threadId: string,
    choice: ThreadChoice,
  ): Promise<void> {
    await bb.sdk.threads.updatePluginMetadata({
      threadId,
      set: { ...choice },
    });
    bb.realtime.publish(PROFILES_CHANGED, { threadId });
  }

  async function peekPending(projectId: string): Promise<string | null> {
    const pending = await kv.get<Pending>(`pending:${projectId}`);
    if (pending === null || pending === undefined) return null;
    if (pending.expiresAt <= Date.now()) {
      await kv.delete(`pending:${projectId}`);
      return null;
    }
    return pending.profileId;
  }

  async function takePending(projectId: string): Promise<string | null> {
    const profileId = await peekPending(projectId);
    if (profileId !== null) await kv.delete(`pending:${projectId}`);
    return profileId;
  }

  async function choiceForThread(
    threadId: string,
    thread: {
      projectId: string;
      sourceThreadId: string | null;
    },
  ): Promise<ThreadChoice> {
    const existing = await readChoice(threadId);
    if (existing !== null) return existing;
    let choice: ThreadChoice;
    if (thread.sourceThreadId !== null) {
      const source = await readChoice(thread.sourceThreadId);
      choice =
        source === null
          ? { profileId: BASE_PROFILE, source: "fork" }
          : { profileId: source.profileId, source: "fork" };
    } else {
      const pending = await takePending(thread.projectId);
      if (pending !== null) {
        choice = { profileId: pending, source: "new-thread" };
      } else {
        const projectDefault = (await readProjectDefaults())[thread.projectId];
        choice = {
          profileId: projectDefault ?? BASE_PROFILE,
          source: projectDefault === undefined ? "default" : "project",
        };
      }
    }
    await writeChoice(threadId, choice);
    return choice;
  }

  async function profileEnv(hostId: string, profileId: string) {
    if (profileId === BASE_PROFILE) return [];
    const reason = `Codex profile: ${profileId}`;
    try {
      const prepared = await host.call(
        "prepareProfile",
        { profileId },
        { hostId, signal: AbortSignal.timeout(8_000) },
      );
      return [
        {
          name: "BB_CODEX_BRIDGE_APP_SERVER_COMMAND",
          value: prepared.wrapperPath,
          reason,
        },
        {
          name: "BB_CODEX_BRIDGE_APP_SERVER_ARGS",
          value: JSON.stringify([...prepared.args, "app-server"]),
          reason,
        },
      ];
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      bb.log.warn(`profile ${profileId} unavailable: ${message}`);
      return [
        {
          name: "BB_CODEX_BRIDGE_APP_SERVER_COMMAND",
          value: PROXY_MISSING,
          reason: `${reason} is unavailable: ${message}`,
        },
      ];
    }
  }

  async function catalogEnv(hostId: string) {
    try {
      const prepared = await host.call("prepareCatalog", null, {
        hostId,
        signal: AbortSignal.timeout(8_000),
      });
      return [
        {
          name: "BB_CODEX_BRIDGE_APP_SERVER_COMMAND",
          value: prepared.wrapperPath,
          reason: "Codex profile model catalog",
        },
        {
          name: "BB_CODEX_BRIDGE_APP_SERVER_ARGS",
          value: JSON.stringify(prepared.args),
          reason: "Codex profile model catalog",
        },
      ];
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      bb.log.warn(`profile catalog unavailable: ${message}`);
      return [];
    }
  }

  bb.providers.experimental_contributeEnv(
    PROVIDER_ID,
    async ({ threadId, hostId }) => {
      if (threadId === null) {
        return catalogEnv(hostId);
      }
      const thread = await bb.sdk.threads.get({ threadId });
      // Codex Profiles owns the new-thread composer and its own forks. A
      // thread created by another plugin carries originPluginId, so leave
      // its provider configuration entirely to that plugin.
      if (thread.originPluginId != null) return [];
      const profileId = (await choiceForThread(threadId, thread)).profileId;
      return profileEnv(hostId, profileId);
    },
  );

  async function projectHostContext(
    projectId: string | null,
  ): Promise<ProjectHostContext> {
    const hostList = await bb.sdk.hosts.list();
    const hosts = hostList
      .filter((candidate) => candidate.status === "connected")
      .map((candidate) => ({ id: candidate.id, name: candidate.name }));
    let primaryHostId: string | null = null;
    try {
      primaryHostId = (await bb.sdk.system.config()).primaryHostId;
    } catch {
      // A host lookup still works without the optional server config detail.
    }
    if (projectId === null) {
      return {
        hosts,
        primaryHostId,
        projectHostIds: [],
        projectDefaultHostId: primaryHostId,
      };
    }
    let project;
    try {
      project = await bb.sdk.projects.get({ projectId });
    } catch {
      return {
        hosts,
        primaryHostId,
        projectHostIds: [],
        projectDefaultHostId: primaryHostId,
      };
    }
    const projectHostIds = project.sources.map((source) => source.hostId);
    if (primaryHostId !== null && projectHostIds.includes(primaryHostId)) {
      return {
        hosts,
        primaryHostId,
        projectHostIds,
        projectDefaultHostId: primaryHostId,
      };
    }
    const persistentHostIds = new Set(
      hostList
        .filter(
          (candidate) =>
            candidate.type === "persistent" &&
            candidate.lifecycle.phase !== "removing" &&
            candidate.lifecycle.phase !== "destroyed",
        )
        .map((candidate) => candidate.id),
    );
    const defaultSource = project.sources
      .filter((source) => persistentHostIds.has(source.hostId))
      .sort(
        (left, right) =>
          Number(right.isDefault) - Number(left.isDefault) ||
          left.createdAt - right.createdAt ||
          left.id.localeCompare(right.id),
      )[0];
    return {
      hosts,
      primaryHostId,
      projectHostIds,
      projectDefaultHostId: defaultSource?.hostId ?? null,
    };
  }

  async function discoverProfiles(): Promise<{
    profiles: CodexProfile[];
    hostErrors: Array<{ hostId: string; hostName: string; message: string }>;
  }> {
    const hosts = (await bb.sdk.hosts.list()).filter(
      (candidate) => candidate.status === "connected",
    );
    const found = await Promise.all(
      hosts.map((target) => discoverHostProfiles(target.id, target.name)),
    );
    const byId = new Map<string, CodexProfile>();
    for (const result of found) {
      for (const profile of result.profiles) {
        const existing = byId.get(profile.id);
        if (existing === undefined) {
          byId.set(profile.id, {
            ...profile,
            hostIds: [result.hostId],
          });
        } else if (!existing.hostIds.includes(result.hostId)) {
          existing.hostIds.push(result.hostId);
        }
      }
    }
    return {
      profiles: [...byId.values()].sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
      hostErrors: found.flatMap((result) =>
        result.error === null ? [] : [result.error],
      ),
    };
  }

  async function discoverHostProfiles(
    targetHostId: string,
    targetHostName: string,
  ): Promise<{
    hostId: string;
    hostName: string;
    profiles: CodexProfileMetadata[];
    error: { hostId: string; hostName: string; message: string } | null;
  }> {
    try {
      const result = await host.call("discoverProfiles", null, {
        hostId: targetHostId,
        signal: AbortSignal.timeout(8_000),
      });
      return {
        hostId: targetHostId,
        hostName: targetHostName,
        profiles: result.profiles,
        error: null,
      };
    } catch (cause) {
      return {
        hostId: targetHostId,
        hostName: targetHostName,
        profiles: [],
        error: {
          hostId: targetHostId,
          hostName: targetHostName,
          message: cause instanceof Error ? cause.message : String(cause),
        },
      };
    }
  }

  async function resolveRefreshHostId(input: {
    projectId: string;
    hostId?: string | null;
    environmentId?: string | null;
  }): Promise<string | null> {
    if (input.hostId !== undefined && input.hostId !== null) {
      return input.hostId;
    }
    if (input.environmentId !== undefined && input.environmentId !== null) {
      return (await bb.sdk.environments.get({
        environmentId: input.environmentId,
      })).hostId;
    }
    const context = await projectHostContext(input.projectId);
    return context.projectDefaultHostId ?? context.primaryHostId;
  }

  async function profileAvailability(
    targetHostId: string,
    profileId: string,
  ): Promise<{ available: boolean; hostName: string; error: string | null }> {
    const target = (await bb.sdk.hosts.list()).find(
      (candidate) => candidate.id === targetHostId,
    );
    const hostName = target?.name ?? targetHostId;
    if (profileId === BASE_PROFILE) {
      return { available: true, hostName, error: null };
    }
    try {
      const found = await host.call("discoverProfiles", null, {
        hostId: targetHostId,
        signal: AbortSignal.timeout(8_000),
      });
      const available = found.profiles.some(
        (profile) => profile.id === profileId,
      );
      return {
        available,
        hostName,
        error: available
          ? null
          : `Codex profile ${profileId} is not available on ${hostName}`,
      };
    } catch (cause) {
      return {
        available: false,
        hostName,
        error: `Codex profile ${profileId} is unavailable on ${hostName}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      };
    }
  }

  bb.rpc.register(rpcContract, {
    profiles_list: async (input) => {
      const projectId = input === null ? null : input.projectId;
      const [discovered, context] = await Promise.all([
        discoverProfiles(),
        projectHostContext(projectId),
      ]);
      return {
        ...discovered,
        ...context,
        projectDefaults: await readProjectDefaults(),
      };
    },
    profiles_for_executor: async ({
      projectId,
      hostId,
      environmentId,
    }) => {
      let targetHostId: string | null;
      try {
        targetHostId = await resolveRefreshHostId({
          projectId,
          hostId,
          environmentId,
        });
      } catch (cause) {
        return {
          hostId: null,
          profiles: [],
          error: `Could not resolve the selected executor: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        };
      }
      if (targetHostId === null) {
        return { hostId: null, profiles: [], error: null };
      }
      const target = (await bb.sdk.hosts.list()).find(
        (candidate) => candidate.id === targetHostId,
      );
      if (target === undefined || target.status !== "connected") {
        const targetName = target?.name ?? targetHostId;
        return {
          hostId: targetHostId,
          profiles: [],
          error: `Codex profiles are unavailable on ${targetName}: the machine is not connected`,
        };
      }
      const result = await discoverHostProfiles(target.id, target.name);
      return {
        hostId: targetHostId,
        profiles: result.profiles.map((profile) => ({
          ...profile,
          hostIds: [targetHostId],
        })),
        error: result.error?.message ?? null,
      };
    },
    profiles_get_pending: async ({ projectId }) => ({
      profileId: await peekPending(projectId),
    }),
    profiles_set_pending: async ({ projectId, profileId }) => {
      if (profileId === null) {
        await kv.delete(`pending:${projectId}`);
      } else {
        const parsed = selectedProfileSchema.parse(profileId);
        await kv.set(`pending:${projectId}`, {
          profileId: parsed,
          expiresAt: Date.now() + PENDING_TTL_MS,
        } satisfies Pending);
      }
      bb.realtime.publish(PROFILES_CHANGED, { projectId });
      return { ok: true as const };
    },
    profiles_set_default: async ({ projectId, profileId }) => {
      const defaults = await readProjectDefaults();
      if (profileId === null || profileId === BASE_PROFILE) {
        delete defaults[projectId];
      } else {
        defaults[projectId] = selectedProfileSchema.parse(profileId);
      }
      await kv.set("projectDefaults", defaults);
      bb.realtime.publish(PROFILES_CHANGED, { projectId });
      return { ok: true as const };
    },
    profiles_refresh_models: async ({
      projectId,
      profileId,
      hostId,
      environmentId,
    }) =>
      serializeModelRefresh(async () => {
        const selected = selectedProfileSchema.parse(profileId);
        const targetHostId = await resolveRefreshHostId({
          projectId,
          hostId,
          environmentId,
        });
        let profileError: string | null = null;
        let catalogProfile = selected;
        if (targetHostId !== null) {
          const availability = await profileAvailability(
            targetHostId,
            selected,
          );
          profileError = availability.error;
          if (!availability.available) catalogProfile = BASE_PROFILE;
        }
        const result = await bb.sdk.providers.models(
          targetHostId === null
            ? {
                providerId: PROVIDER_ID,
                projectId,
                preferCached: false,
              }
            : {
                providerId: PROVIDER_ID,
                hostId: targetHostId,
                preferCached: false,
              },
        );
        const coreModels = [...result.models, ...result.selectedOnlyModels];
        let models = coreModels.map((model) => model.model);
        let defaultModel: string | null =
          result.models.find((model) => model.isDefault)?.model ??
          result.models[0]?.model ??
          null;
        let catalogError: string | null = null;
        if (targetHostId !== null) {
          try {
            const profileCatalog = await host.call(
              "listModels",
              {
                profileId:
                  catalogProfile === BASE_PROFILE ? null : catalogProfile,
              },
              {
                hostId: targetHostId,
                signal: AbortSignal.timeout(25_000),
              },
            );
            models = profileCatalog.models;
            defaultModel = profileCatalog.defaultModel;
          } catch (cause) {
            catalogError =
              cause instanceof Error ? cause.message : String(cause);
          }
        }
        return {
          models,
          defaultModel,
          error:
            profileError ??
            catalogError ??
            (result.modelLoadError === null
              ? null
              : result.modelLoadError.detail ?? result.modelLoadError.code),
          hostId: targetHostId,
        };
      }),
    profiles_threads: async ({ threadIds }) => {
      const threads: Record<string, ThreadChoice> = {};
      await Promise.all(
        threadIds.map(async (threadId) => {
          const choice = await readChoice(threadId);
          if (choice !== null) threads[threadId] = choice;
        }),
      );
      return { threads };
    },
  });

  bb.cli.register(
    defineCli({
      name: "codex-profiles",
      summary: "Inspect Codex profile selection for BB threads",
      commands: {
        list: {
          summary: "List Codex profile files visible to BB",
          options: {
            json: { type: "boolean", description: "Emit JSON" },
          },
          run: async ({ options }) => {
            const { profiles, hostErrors } = await discoverProfiles();
            if (options.json === true) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ profiles, hostErrors }),
              };
            }
            const lines = profiles.map((profile) =>
              [
                profile.id,
                profile.model ?? "model from config",
                profile.modelProvider ?? "provider from config",
              ].join("\t"),
            );
            if (hostErrors.length > 0) {
              lines.push(
                ...hostErrors.map(
                  (error) => `! ${error.hostName}: ${error.message}`,
                ),
              );
            }
            return {
              exitCode: 0,
              stdout: lines.join("\n") || "No Codex profiles found.",
            };
          },
        },
      },
    }),
  );
}

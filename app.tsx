import { useCallback, useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_DetailRow as DetailRow,
  experimental_THREAD_INFO_ROW_GROUPS as INFO_GROUPS,
  useComposer,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import {
  BASE_PROFILE,
  type CodexHost,
  type CodexProfile,
  type rpcContract,
} from "./contract.js";
import { Icon } from "@/components/ui/icon";

type ProfilesData = {
  profiles: CodexProfile[];
  projectDefaults: Record<string, string>;
  hostErrors: Array<{ hostId: string; hostName: string; message: string }>;
  hosts: CodexHost[];
  primaryHostId: string | null;
  projectHostIds: string[];
  projectDefaultHostId: string | null;
};

type ComposerEnvironment = NonNullable<
  NonNullable<ReturnType<typeof useComposer>["selection"]>["environment"]
>;

type ModelRoute =
  | { kind: "project"; projectId: string }
  | { kind: "host"; hostId: string }
  | { kind: "environment"; environmentId: string };

type RefreshPlan = {
  route: ModelRoute;
  targetKey: string;
  setEnvironmentHostId: string | null;
  error: string | null;
};

type ExecutorTarget =
  | { kind: "unknown" }
  | { kind: "none" }
  | { kind: "host"; hostId: string }
  | { kind: "environment"; environmentId: string }
  | { kind: "project" };

type ExecutorProfilesState =
  | { key: string; status: "loading" }
  | {
      key: string;
      status: "ready";
      hostId: string | null;
      profiles: CodexProfile[];
      error: string | null;
    };

function executorTarget(
  environment: ComposerEnvironment | undefined,
): ExecutorTarget {
  if (environment === undefined) return { kind: "unknown" };
  switch (environment.type) {
    case "host":
      return environment.hostId === undefined
        ? { kind: "project" }
        : { kind: "host", hostId: environment.hostId };
    case "reuse":
      return {
        kind: "environment",
        environmentId: environment.environmentId,
      };
    case "provider":
      if (environment.machine?.type === "existing") {
        return { kind: "host", hostId: environment.machine.hostId };
      }
      return environment.machine?.type === "new"
        ? { kind: "none" }
        : { kind: "project" };
    case "project-default":
      return { kind: "project" };
  }
}

function executorTargetSegment(target: ExecutorTarget): string {
  switch (target.kind) {
    case "unknown":
      return "unknown";
    case "none":
      return "none";
    case "host":
      return `host:${target.hostId}`;
    case "environment":
      return `environment:${target.environmentId}`;
    case "project":
      return "project";
  }
}

function defaultExecutorHostId(data: ProfilesData): string | null {
  return data.projectDefaultHostId ?? data.primaryHostId;
}

function useExecutorProfiles(
  projectId: string | null,
  environment: ComposerEnvironment | undefined,
  data: ProfilesData | null,
) {
  const rpc = useRpc<typeof rpcContract>();
  const target = executorTarget(environment);
  const key =
    projectId === null
      ? null
      : `${projectId}|${executorTargetSegment(target)}`;
  const targetKind = target.kind;
  const targetHostId = target.kind === "host" ? target.hostId : null;
  const targetEnvironmentId =
    target.kind === "environment" ? target.environmentId : null;
  const sequence = useRef(0);
  const [state, setState] = useState<ExecutorProfilesState | null>(null);

  useEffect(() => {
    if (projectId === null || key === null || targetKind === "unknown") {
      setState(null);
      return;
    }
    if (targetKind === "none") {
      setState({
        key,
        status: "ready",
        hostId: null,
        profiles: [],
        error: null,
      });
      return;
    }
    if (data === null) return;
    const currentSequence = ++sequence.current;
    let cancelled = false;
    setState((previous) =>
      previous?.key === key ? previous : { key, status: "loading" },
    );
    const input =
      targetKind === "host"
        ? { projectId, hostId: targetHostId }
        : targetKind === "environment"
          ? { projectId, environmentId: targetEnvironmentId }
          : { projectId };
    void rpc.call("profiles_for_executor", input).then(
      (result) => {
        if (cancelled || currentSequence !== sequence.current) return;
        setState({
          key,
          status: "ready",
          hostId: result.hostId,
          profiles: result.profiles,
          error: result.error,
        });
      },
      (cause) => {
        if (cancelled || currentSequence !== sequence.current) return;
        const fallbackHostId =
          targetKind === "host"
            ? targetHostId
            : targetKind === "project" && data !== null
              ? defaultExecutorHostId(data)
              : null;
        const canCheckLocally =
          data !== null &&
          fallbackHostId !== null &&
          (targetKind === "host" || targetKind === "project");
        setState({
          key,
          status: "ready",
          hostId: fallbackHostId,
          profiles: canCheckLocally
            ? data.profiles.filter((profile) =>
                profile.hostIds.includes(fallbackHostId),
              )
            : [],
          error: canCheckLocally
            ? null
            : cause instanceof Error
              ? cause.message
              : String(cause),
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [
    data,
    key,
    projectId,
    rpc,
    targetEnvironmentId,
    targetHostId,
    targetKind,
  ]);

  const current = key !== null && state?.key === key ? state : null;
  const ready =
    target.kind === "unknown" ||
    target.kind === "none" ||
    current?.status === "ready";
  let profiles: CodexProfile[] = [];
  if (target.kind === "unknown") {
    profiles = data?.profiles ?? [];
  } else if (current?.status === "ready") {
    profiles = current.profiles;
  } else if (data !== null && target.kind === "host") {
    profiles = data.profiles.filter((profile) =>
      profile.hostIds.includes(target.hostId),
    );
  } else if (data !== null && target.kind === "project") {
    const targetHost = defaultExecutorHostId(data);
    if (targetHost !== null) {
      profiles = data.profiles.filter((profile) =>
        profile.hostIds.includes(targetHost),
      );
    }
  }
  return {
    target,
    key,
    ready,
    hostId:
      current?.status === "ready"
        ? current.hostId
        : target.kind === "host"
          ? target.hostId
          : null,
    profiles,
    error: current?.status === "ready" ? current.error : null,
  };
}

function useProfiles(projectId: string | null) {
  const rpc = useRpc<typeof rpcContract>();
  const loadSequence = useRef(0);
  const [state, setState] = useState<{
    projectId: string | null;
    data: ProfilesData;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const result = await rpc.call("profiles_list", { projectId });
      if (sequence !== loadSequence.current) return;
      setState({ projectId, data: result });
      setError(null);
    } catch (cause) {
      if (sequence !== loadSequence.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [projectId, rpc]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime("codex-profiles-changed", () => {
    void load();
  });
  return {
    rpc,
    data: state?.projectId === projectId ? state.data : null,
    error,
    load,
  };
}

function profileLabel(
  profile: CodexProfile,
  hosts: CodexHost[],
  includeHosts: boolean,
): string {
  const detail = profile.model ?? profile.modelProvider;
  const label = detail === null ? profile.id : `${profile.id} · ${detail}`;
  if (!includeHosts || profile.hostIds.length <= 1) return label;
  const hostNames = profile.hostIds
    .map((hostId) => hosts.find((host) => host.id === hostId)?.name ?? hostId)
    .join(", ");
  return `${label} · ${hostNames}`;
}

function routeKey(route: ModelRoute): string {
  switch (route.kind) {
    case "project":
      return `project:${route.projectId}`;
    case "host":
      return `host:${route.hostId}`;
    case "environment":
      return `environment:${route.environmentId}`;
  }
}

function explicitModelRoute(
  environment: ComposerEnvironment | undefined,
): ModelRoute | null {
  if (environment === undefined) return null;
  if (environment.type === "reuse") {
    return { kind: "environment", environmentId: environment.environmentId };
  }
  if (environment.type === "host") {
    return environment.hostId === undefined
      ? null
      : { kind: "host", hostId: environment.hostId };
  }
  if (environment.type === "provider") {
    return environment.machine?.type === "existing"
      ? { kind: "host", hostId: environment.machine.hostId }
      : null;
  }
  return null;
}

function hostName(data: ProfilesData, hostId: string): string {
  return data.hosts.find((host) => host.id === hostId)?.name ?? hostId;
}

function planProfileRefresh(args: {
  profileId: string;
  projectId: string;
  environment: ComposerEnvironment | undefined;
  data: ProfilesData;
  executorProfiles?: CodexProfile[];
  executorHostId?: string | null;
}): RefreshPlan {
  const {
    profileId,
    projectId,
    environment,
    data,
    executorProfiles,
    executorHostId,
  } = args;
  const isBaseProfile = profileId === BASE_PROFILE;
  const scopedProfiles = executorProfiles ?? data.profiles;
  if (environment !== undefined) {
    const route = explicitModelRoute(environment);
    if (route !== null) {
      if (!isBaseProfile && route.kind === "host") {
        const profile = scopedProfiles.find(
          (candidate) => candidate.id === profileId,
        );
        if (profile === undefined) {
          return {
            route,
            targetKey: routeKey(route),
            setEnvironmentHostId: null,
            error: `Codex profile ${profileId} was not found`,
          };
        }
        if (!profile.hostIds.includes(route.hostId)) {
          return {
            route,
            targetKey: routeKey(route),
            setEnvironmentHostId: null,
            error: `Codex profile ${profileId} is not available on ${hostName(
              data,
              route.hostId,
            )}`,
          };
        }
      }
      return {
        route,
        targetKey: routeKey(route),
        setEnvironmentHostId: null,
        error: null,
      };
    }
    if (
      environment.type === "provider" &&
      environment.machine?.type === "new"
    ) {
      if (isBaseProfile) {
        return {
          route: { kind: "project", projectId },
          targetKey: `explicit:${environment.type}`,
          setEnvironmentHostId: null,
          error: null,
        };
      }
      return {
        route: { kind: "project", projectId },
        targetKey: "",
        setEnvironmentHostId: null,
        error:
          "Codex profiles require an existing machine; choose one with the profile installed",
      };
    }
    if (
      !isBaseProfile &&
      (environment.type === "project-default" ||
        environment.type === "host" ||
        (environment.type === "provider" &&
          environment.machine === undefined))
    ) {
      const targetHostId = executorHostId ?? defaultExecutorHostId(data);
      if (targetHostId !== null) {
        const profile = scopedProfiles.find(
          (candidate) => candidate.id === profileId,
        );
        if (profile === undefined) {
          return {
            route: { kind: "project", projectId },
            targetKey: `explicit:${environment.type}`,
            setEnvironmentHostId: null,
            error: `Codex profile ${profileId} was not found`,
          };
        }
        if (!profile.hostIds.includes(targetHostId)) {
          return {
            route: { kind: "project", projectId },
            targetKey: `explicit:${environment.type}`,
            setEnvironmentHostId: null,
            error: `Codex profile ${profileId} is not available on ${hostName(
              data,
              targetHostId,
            )}`,
          };
        }
      }
    }
    return {
      route: { kind: "project", projectId },
      targetKey: `explicit:${environment.type}`,
      setEnvironmentHostId: null,
      error: null,
    };
  }
  if (isBaseProfile) {
    const targetHostId = data.projectDefaultHostId ?? data.primaryHostId;
    if (targetHostId === null) {
      return {
        route: { kind: "project", projectId },
        targetKey: `project:${projectId}`,
        setEnvironmentHostId: null,
        error: null,
      };
    }
    const route: ModelRoute = { kind: "host", hostId: targetHostId };
    const selectsProjectCheckout = data.projectHostIds.includes(targetHostId);
    return {
      route,
      targetKey: routeKey(route),
      setEnvironmentHostId:
        selectsProjectCheckout && targetHostId !== data.primaryHostId
          ? targetHostId
          : null,
      error: null,
    };
  }

  const profile = data.profiles.find((candidate) => candidate.id === profileId);
  if (profile === undefined) {
    return {
      route: { kind: "project", projectId },
      targetKey: "",
      setEnvironmentHostId: null,
      error: `Codex profile ${profileId} was not found`,
    };
  }
  const compatibleHostIds =
    data.projectHostIds.length === 0
      ? profile.hostIds
      : profile.hostIds.filter((hostId) =>
          data.projectHostIds.includes(hostId),
        );
  if (compatibleHostIds.length === 0) {
    return {
      route: { kind: "project", projectId },
      targetKey: "",
      setEnvironmentHostId: null,
      error: `Codex profile ${profileId} is not available on a machine that can run this project`,
    };
  }
  let targetHostId: string | null = null;
  if (
    data.projectDefaultHostId !== null &&
    compatibleHostIds.includes(data.projectDefaultHostId)
  ) {
    targetHostId = data.projectDefaultHostId;
  } else if (compatibleHostIds.length === 1) {
    targetHostId = compatibleHostIds[0] ?? null;
  }
  if (targetHostId === null) {
    return {
      route: { kind: "project", projectId },
      targetKey: "",
      setEnvironmentHostId: null,
      error: `Select a machine for Codex profile ${profileId}`,
    };
  }
  const route: ModelRoute = { kind: "host", hostId: targetHostId };
  return {
    route,
    targetKey: routeKey(route),
    setEnvironmentHostId:
      data.projectHostIds.includes(targetHostId) &&
      targetHostId !== data.primaryHostId
        ? targetHostId
        : null,
    error: null,
  };
}

function NewThreadProfilePicker() {
  const composer = useComposer();
  const projectId =
    composer.scope.kind === "new-thread" ? composer.scope.projectId : null;
  const providerId = composer.selection?.providerId;
  const environment = composer.selection?.environment;
  const { rpc, data, error, load } = useProfiles(projectId);
  const [pendingState, setPendingState] = useState<{
    projectId: string | null;
    profileId: string | null;
    loaded: boolean;
  }>({ projectId: null, profileId: null, loaded: false });
  const [modelError, setModelError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const pendingLoadSequence = useRef(0);
  const choiceSequence = useRef(0);
  const applySequence = useRef(0);
  const activeProject = useRef<string | null>(null);
  const pendingProfile = useRef<string | null>(null);
  const lastRefreshKey = useRef<string | null>(null);
  const lastAppliedProfileKey = useRef<string | null>(null);
  const refreshTail = useRef<Promise<void>>(Promise.resolve());

  const serializeRefresh = useCallback(<T,>(work: () => Promise<T>) => {
    const run = refreshTail.current.then(work, work);
    refreshTail.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }, []);

  useEffect(() => {
    const sequence = ++pendingLoadSequence.current;
    choiceSequence.current += 1;
    applySequence.current += 1;
    lastRefreshKey.current = null;
    lastAppliedProfileKey.current = null;
    setModelError(null);
    activeProject.current = projectId;
    pendingProfile.current = null;
    if (projectId === null) {
      setPendingState({ projectId: null, profileId: null, loaded: false });
      return;
    }
    setPendingState({ projectId, profileId: null, loaded: false });
    void rpc
      .call("profiles_get_pending", { projectId })
      .then(
        (result) => {
          if (sequence !== pendingLoadSequence.current) return;
          pendingProfile.current = result.profileId;
          setPendingState({
            projectId,
            profileId: result.profileId,
            loaded: true,
          });
        },
        () => {
          if (sequence !== pendingLoadSequence.current) return;
          setPendingState({ projectId, profileId: null, loaded: true });
        },
      );
  }, [projectId, rpc]);

  const pendingLoaded =
    projectId !== null &&
    pendingState.projectId === projectId &&
    pendingState.loaded;
  const picked =
    projectId !== null && pendingState.projectId === projectId
      ? pendingState.profileId
      : null;
  const projectDefault =
    (projectId === null ? undefined : data?.projectDefaults[projectId]) ??
    BASE_PROFILE;
  const executor = useExecutorProfiles(projectId, environment, data);
  const executorKey = executor.key;
  const executorReady = executor.ready;
  const executorHostId = executor.hostId;
  const executorError = executor.error;
  const rawSelected = picked ?? projectDefault;
  const availableProfileIds = new Set(
    executor.profiles.map((profile) => profile.id),
  );
  const hasSelectedProfile =
    rawSelected === BASE_PROFILE || availableProfileIds.has(rawSelected);
  const selectedUnavailable =
    executorReady && !hasSelectedProfile;
  const selected = hasSelectedProfile ? rawSelected : BASE_PROFILE;

  useEffect(() => {
    applySequence.current += 1;
    lastRefreshKey.current = null;
    setModelError(null);
  }, [executorKey]);

  useEffect(() => {
    if (projectId === null || picked === null) return;
    const timer = window.setInterval(() => {
      void serializeRefresh(async () => {
        const targetProject = activeProject.current;
        const targetProfile = pendingProfile.current;
        if (targetProject !== projectId || targetProfile === null) return;
        await rpc.call("profiles_set_pending", {
          projectId: targetProject,
          profileId: targetProfile,
        });
      });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [picked, projectId, rpc, serializeRefresh]);

  useEffect(() => {
    if (
      projectId === null ||
      !pendingLoaded ||
      !executorReady ||
      !selectedUnavailable ||
      executorError !== null
    ) {
      return;
    }
    let cancelled = false;
    const sequence = ++choiceSequence.current;
    pendingLoadSequence.current += 1;
    applySequence.current += 1;
    setModelError(null);
    void serializeRefresh(async () => {
      if (cancelled || sequence !== choiceSequence.current) return;
      try {
        await rpc.call("profiles_set_pending", {
          projectId,
          profileId: BASE_PROFILE,
        });
        if (cancelled || sequence !== choiceSequence.current) return;
        pendingProfile.current = BASE_PROFILE;
        setPendingState({
          projectId,
          profileId: BASE_PROFILE,
          loaded: true,
        });
      } catch (cause) {
        if (cancelled || sequence !== choiceSequence.current) return;
        setModelError(cause instanceof Error ? cause.message : String(cause));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    data,
    executorError,
    executorKey,
    executorReady,
    pendingLoaded,
    projectId,
    rawSelected,
    rpc,
    selectedUnavailable,
    serializeRefresh,
  ]);

  useEffect(() => {
    if (
      projectId === null ||
      !pendingLoaded ||
      data === null ||
      !executorReady ||
      selectedUnavailable
    ) {
      return;
    }
    if (providerId !== undefined && providerId !== "codex") return;
    const profileId = selected;
    const plan = planProfileRefresh({
      profileId,
      projectId,
      environment,
      data,
      executorProfiles:
        executor.target.kind === "unknown" ? undefined : executor.profiles,
      executorHostId:
        executor.target.kind === "unknown" ? undefined : executor.hostId,
    });
    if (plan.error !== null) {
      setModelError(plan.error);
      return;
    }
    const key = [
      projectId,
      profileId,
      plan.targetKey,
      executorKey ?? "",
      executorHostId ?? "",
      data.primaryHostId ?? "",
      String(refreshNonce),
    ].join("|");
    if (lastRefreshKey.current === key) return;
    lastRefreshKey.current = key;
    const generation = ++applySequence.current;
    const profileApplicationKey = [
      projectId,
      profileId,
      executorKey ?? "",
      executorHostId ?? "",
    ].join("|");
    void serializeRefresh(async () => {
      if (generation !== applySequence.current) return;
      try {
        const result = await rpc.call(
          "profiles_refresh_models",
          plan.route.kind === "host"
            ? {
                projectId,
                profileId,
                hostId: plan.route.hostId,
              }
            : plan.route.kind === "environment"
              ? {
                  projectId,
                  profileId,
                  environmentId: plan.route.environmentId,
                }
              : { projectId, profileId },
        );
        if (generation !== applySequence.current) return;
        setModelError(result.error);
        if (
          plan.setEnvironmentHostId !== null &&
          composer.selection?.environment === undefined
        ) {
          const updated = await composer.setSelection({
            environment: {
              type: "host",
              hostId: plan.setEnvironmentHostId,
              workspace: { type: "unmanaged", path: null },
            },
          });
          if (generation !== applySequence.current) return;
          if (updated.environment === undefined) {
            setModelError(
              result.error ??
                `Could not select the project checkout on ${hostName(data, plan.setEnvironmentHostId)}`,
            );
          }
        }
        if (
          result.defaultModel !== null &&
          result.error === null &&
          lastAppliedProfileKey.current !== profileApplicationKey
        ) {
          if (
            lastAppliedProfileKey.current === null &&
            profileId === BASE_PROFILE
          ) {
            lastAppliedProfileKey.current = profileApplicationKey;
          } else {
            const updated = await composer.setSelection({
              model: result.defaultModel,
            });
            if (generation !== applySequence.current) return;
            if (updated.model !== result.defaultModel) {
              setModelError(
                `Could not select the default model for Codex profile ${profileId}`,
              );
            } else {
              lastAppliedProfileKey.current = profileApplicationKey;
            }
          }
        }
      } catch (cause) {
        if (generation !== applySequence.current) return;
        setModelError(cause instanceof Error ? cause.message : String(cause));
      }
    });
  }, [
    composer,
    data,
    environment,
    executorHostId,
    executorKey,
    executorReady,
    pendingLoaded,
    projectId,
    providerId,
    refreshNonce,
    rpc,
    selected,
    selectedUnavailable,
    serializeRefresh,
  ]);

  if (projectId === null) return null;
  if (providerId !== undefined && providerId !== "codex") return null;

  const choose = (profileId: string) => {
    if (data === null) return;
    if (
      profileId !== BASE_PROFILE &&
      !availableProfileIds.has(profileId)
    ) {
      const targetHost =
        executorHostId === null
          ? "the selected executor"
          : hostName(data, executorHostId);
      setModelError(
        `Codex profile ${profileId} is not available on ${targetHost}`,
      );
      return;
    }
    const plan = planProfileRefresh({
      profileId,
      projectId,
      environment: composer.selection?.environment,
      data,
      executorProfiles:
        executor.target.kind === "unknown" ? undefined : executor.profiles,
      executorHostId:
        executor.target.kind === "unknown" ? undefined : executor.hostId,
    });
    if (plan.error !== null) {
      setModelError(plan.error);
      return;
    }
    const sequence = ++choiceSequence.current;
    pendingLoadSequence.current += 1;
    applySequence.current += 1;
    setModelError(null);
    void serializeRefresh(async () => {
      if (sequence !== choiceSequence.current) return;
      try {
        await rpc.call("profiles_set_pending", { projectId, profileId });
        if (sequence !== choiceSequence.current) return;
        pendingProfile.current = profileId;
        setPendingState({ projectId, profileId, loaded: true });
      } catch (cause) {
        if (sequence !== choiceSequence.current) return;
        setModelError(cause instanceof Error ? cause.message : String(cause));
      }
    });
  };

  const setAsDefault = async () => {
    if (selected === BASE_PROFILE) return;
    const sequence = ++choiceSequence.current;
    setModelError(null);
    try {
      await rpc.call("profiles_set_default", {
        projectId,
        profileId: selected,
      });
      await rpc.call("profiles_set_pending", {
        projectId,
        profileId: null,
      });
      if (sequence !== choiceSequence.current) return;
      pendingLoadSequence.current += 1;
      applySequence.current += 1;
      await load();
      if (sequence !== choiceSequence.current) return;
      pendingProfile.current = null;
      setPendingState({ projectId, profileId: null, loaded: true });
      lastRefreshKey.current = null;
      setRefreshNonce((value) => value + 1);
    } catch (cause) {
      if (sequence !== choiceSequence.current) return;
      setModelError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (data === null) {
    return (
      <span
        className="inline-flex h-8 items-center gap-1.5 px-2 text-xs text-muted-foreground"
        title={error ?? "Loading Codex profiles"}
      >
        <Icon name="Braces" className="size-3.5" />
        {error === null ? "Profiles…" : "Profiles unavailable"}
      </span>
    );
  }

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <label
        className="inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground focus-within:bg-state-hover hover:bg-state-hover hover:text-foreground"
        title="Codex profile for this new thread"
      >
        <Icon name="Braces" className="size-3.5 shrink-0" />
        <span className="sr-only">Codex profile</span>
        <select
          aria-label="Codex profile for this thread"
          className="h-8 max-w-52 cursor-pointer appearance-none bg-transparent pr-4 text-xs text-foreground outline-none disabled:cursor-wait disabled:opacity-60"
          disabled={!pendingLoaded || !executorReady}
          value={selected}
          onChange={(event) => choose(event.target.value)}
        >
          <option value={BASE_PROFILE}>Codex default</option>
          {executor.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profileLabel(
                profile,
                data.hosts,
                executor.target.kind === "unknown",
              )}
            </option>
          ))}
        </select>
        <Icon
          name="ChevronDown"
          className="-ml-4 size-3.5 pointer-events-none"
        />
      </label>
      {selected !== BASE_PROFILE && selected !== projectDefault ? (
        <button
          type="button"
          className="whitespace-nowrap text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => void setAsDefault()}
        >
          Set as default
        </button>
      ) : null}
      <button
        type="button"
        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
        aria-label="Refresh Codex profiles"
        title={
          modelError ??
          executorError ??
          (data.hostErrors.length === 0
            ? "Refresh Codex profiles"
            : data.hostErrors
                .map((item) => `${item.hostName}: ${item.message}`)
                .join("\n"))
        }
        onClick={() => {
          setModelError(null);
          void load().then(() => {
            setRefreshNonce((value) => value + 1);
          });
        }}
      >
        <Icon name="RefreshCw" className="size-3.5" />
      </button>
      {modelError === null ? null : (
        <span
          role="alert"
          className="max-w-44 truncate text-xs text-destructive"
          title={modelError}
        >
          Model list not updated
        </span>
      )}
    </span>
  );
}

function ThreadProfileRow({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [profileId, setProfileId] = useState<string | null>(null);

  const load = useCallback(() => {
    void rpc.call("profiles_threads", { threadIds: [threadId] }).then(
      (result) => setProfileId(result.threads[threadId]?.profileId ?? null),
      () => undefined,
    );
  }, [rpc, threadId]);

  useEffect(load, [load]);
  useRealtime("codex-profiles-changed", load);

  if (profileId === null) return null;
  return (
    <DetailRow label="Codex profile" icon="Braces">
      {profileId === BASE_PROFILE ? "Codex default" : profileId}
    </DetailRow>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "codex-profile",
    scopes: ["new-thread"],
    actions: [{ id: "profile", component: NewThreadProfilePicker }],
  });
  app.slots.experimental_threadInfoRow({
    id: "profile",
    group: INFO_GROUPS.lifecycle,
    order: 30,
    component: ThreadProfileRow,
  });
});

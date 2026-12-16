// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const mountedSlots: Array<{ lifecycle: { unmount(): void } }> = [];

afterEach(() => {
  for (const slot of mountedSlots.splice(0)) slot.lifecycle.unmount();
});

function profilesResult(overrides: Record<string, unknown> = {}) {
  return {
    profiles: [
      {
        id: "kimi",
        model: "k3.1-pro",
        modelProvider: "kimi",
        reasoningEffort: "high",
        hostIds: ["host-local"],
      },
      {
        id: "openai",
        model: "gpt-6-sol",
        modelProvider: "openai",
        reasoningEffort: "high",
        hostIds: ["host-local"],
      },
    ],
    projectDefaults: {},
    hostErrors: [],
    hosts: [
      { id: "host-primary", name: "primary" },
      { id: "host-local", name: "local" },
    ],
    primaryHostId: "host-local",
    projectHostIds: ["host-local"],
    projectDefaultHostId: "host-local",
    ...overrides,
  };
}

it("shows Codex profiles and refreshes the execution host model catalog", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const action = app.composerCustomizations[0]?.actions?.[0];
  expect(action).toBeDefined();

  const slot = renderSlot(
    { component: action!.component },
    {},
    {
      context: { projectId: "project-1", threadId: null },
      composer: {
        scope: { kind: "new-thread", projectId: "project-1" },
        selection: { providerId: "codex" },
      },
      rpc: {
        profiles_list: () => profilesResult(),
        profiles_get_pending: () => ({ profileId: null }),
        profiles_set_pending: () => ({ ok: true }),
        profiles_set_default: () => ({ ok: true }),
        profiles_refresh_models: () => ({
          models: ["k3.1-pro"],
          defaultModel: "k3.1-pro",
          error: null,
          hostId: "host-local",
        }),
      },
    },
  );
  mountedSlots.push(slot);

  const select = await slot.findByLabelText<HTMLSelectElement>(
    "Codex profile for this thread",
  );
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(Array.from(select.options, (option) => option.text)).toEqual([
    "Codex default",
    "kimi · k3.1-pro",
    "openai · gpt-6-sol",
  ]);

  fireEvent.change(select, { target: { value: "kimi" } });
  await waitFor(() => {
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_set_pending" &&
          call.input.projectId === "project-1" &&
          call.input.profileId === "kimi",
      ),
    ).toBe(true);
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_refresh_models" &&
          call.input.projectId === "project-1" &&
          call.input.profileId === "kimi" &&
          call.input.hostId === "host-local",
      ),
    ).toBe(true);
  });
  await waitFor(() => {
    expect(
      slot.inspection.composer.selections.some(
        (selection) => selection.model === "k3.1-pro",
      ),
    ).toBe(true);
  });
});

it("routes a non-primary project to the machine that owns the profile", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const action = app.composerCustomizations[0]?.actions?.[0];
  expect(action).toBeDefined();

  const slot = renderSlot(
    { component: action!.component },
    {},
    {
      context: { projectId: "project-1", threadId: null },
      composer: {
        scope: { kind: "new-thread", projectId: "project-1" },
        selection: { providerId: "codex" },
      },
      rpc: {
        profiles_list: () =>
          profilesResult({
            primaryHostId: "host-primary",
            projectHostIds: ["host-local"],
            projectDefaultHostId: "host-local",
          }),
        profiles_get_pending: () => ({ profileId: null }),
        profiles_set_pending: () => ({ ok: true }),
        profiles_set_default: () => ({ ok: true }),
        profiles_refresh_models: () => ({
          models: ["deepseek-flash"],
          defaultModel: "deepseek-flash",
          error: null,
          hostId: "host-local",
        }),
      },
    },
  );
  mountedSlots.push(slot);

  await waitFor(() => {
    expect(
      slot.inspection.composer.selections.some(
        (selection) =>
          selection.environment !== undefined &&
          selection.environment.type === "host" &&
          selection.environment.hostId === "host-local",
      ),
    ).toBe(true);
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_refresh_models" &&
          call.input.hostId === "host-local",
      ),
    ).toBe(true);
  });

  const select = await slot.findByLabelText<HTMLSelectElement>(
    "Codex profile for this thread",
  );
  fireEvent.change(select, { target: { value: "kimi" } });
  await waitFor(() => {
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_refresh_models" &&
          call.input.profileId === "kimi" &&
          call.input.hostId === "host-local",
      ),
    ).toBe(true);
  });
});

it("keeps an explicit environment and refreshes that environment's host", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const action = app.composerCustomizations[0]?.actions?.[0];
  expect(action).toBeDefined();

  const slot = renderSlot(
    { component: action!.component },
    {},
    {
      context: { projectId: "project-1", threadId: null },
      composer: {
        scope: { kind: "new-thread", projectId: "project-1" },
        selection: {
          providerId: "codex",
          environment: {
            type: "host",
            hostId: "host-local",
            workspace: { type: "unmanaged", path: "/work/project" },
          },
        },
      },
      rpc: {
        profiles_list: () =>
          profilesResult({
            primaryHostId: "host-primary",
            projectHostIds: ["host-local"],
            projectDefaultHostId: "host-local",
          }),
        profiles_get_pending: () => ({ profileId: null }),
        profiles_set_pending: () => ({ ok: true }),
        profiles_set_default: () => ({ ok: true }),
        profiles_refresh_models: () => ({
          models: ["deepseek-flash"],
          defaultModel: "deepseek-flash",
          error: null,
          hostId: "host-local",
        }),
      },
    },
  );
  mountedSlots.push(slot);

  await waitFor(() => {
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_refresh_models" &&
          call.input.hostId === "host-local",
      ),
    ).toBe(true);
  });
  expect(slot.inspection.composer.selections).toHaveLength(0);
});

it("lists only profiles found on the selected execution host", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const action = app.composerCustomizations[0]?.actions?.[0];
  expect(action).toBeDefined();
  const checkedHosts: string[] = [];

  const slot = renderSlot(
    { component: action!.component },
    {},
    {
      context: { projectId: "project-1", threadId: null },
      composer: {
        scope: { kind: "new-thread", projectId: "project-1" },
        selection: {
          providerId: "codex",
          environment: {
            type: "host",
            hostId: "host-primary",
            workspace: { type: "unmanaged", path: "/work/project" },
          },
        },
      },
      rpc: {
        profiles_list: () =>
          profilesResult({
            profiles: [
              {
                id: "kimi",
                model: "k3.1-pro",
                modelProvider: "kimi",
                reasoningEffort: "high",
                hostIds: ["host-local"],
              },
              {
                id: "openai",
                model: "gpt-6-sol",
                modelProvider: "openai",
                reasoningEffort: "high",
                hostIds: ["host-primary"],
              },
            ],
            primaryHostId: "host-primary",
            projectHostIds: ["host-local", "host-primary"],
            projectDefaultHostId: "host-local",
          }),
        profiles_for_executor: ({ hostId }: { hostId: string }) => {
          checkedHosts.push(hostId);
          return {
            hostId,
            profiles: [
              {
                id: "openai",
                model: "gpt-6-sol",
                modelProvider: "openai",
                reasoningEffort: "high",
                hostIds: ["host-primary"],
              },
            ],
            error: null,
          };
        },
        profiles_get_pending: () => ({ profileId: null }),
        profiles_set_pending: () => ({ ok: true }),
        profiles_set_default: () => ({ ok: true }),
        profiles_refresh_models: () => ({
          models: ["gpt-6-sol"],
          defaultModel: "gpt-6-sol",
          error: null,
          hostId: "host-primary",
        }),
      },
    },
  );
  mountedSlots.push(slot);

  const select = await slot.findByLabelText<HTMLSelectElement>(
    "Codex profile for this thread",
  );
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(Array.from(select.options, (option) => option.text)).toEqual([
    "Codex default",
    "openai · gpt-6-sol",
  ]);
  expect(checkedHosts).toEqual(["host-primary"]);
  await waitFor(() => {
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_refresh_models" &&
          call.input.profileId === "__base__" &&
          call.input.hostId === "host-primary",
      ),
    ).toBe(true);
  });
});

it("rechecks the profile list after the executor is chosen", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const action = app.composerCustomizations[0]?.actions?.[0];
  expect(action).toBeDefined();

  const slot = renderSlot(
    { component: action!.component },
    {},
    {
      context: { projectId: "project-1", threadId: null },
      composer: {
        scope: { kind: "new-thread", projectId: "project-1" },
        selection: { providerId: "codex" },
      },
      rpc: {
        profiles_list: () =>
          profilesResult({
            profiles: [
              {
                id: "kimi",
                model: "k3.1-pro",
                modelProvider: "kimi",
                reasoningEffort: "high",
                hostIds: ["host-primary"],
              },
              {
                id: "openai",
                model: "gpt-6-sol",
                modelProvider: "openai",
                reasoningEffort: "high",
                hostIds: ["host-local"],
              },
            ],
            primaryHostId: "host-local",
            projectHostIds: ["host-local", "host-primary"],
            projectDefaultHostId: "host-local",
          }),
        profiles_for_executor: ({ hostId }: { hostId: string }) => ({
          hostId,
          profiles:
            hostId === "host-primary"
              ? [
                  {
                    id: "kimi",
                    model: "k3.1-pro",
                    modelProvider: "kimi",
                    reasoningEffort: "high",
                    hostIds: ["host-primary"],
                  },
                ]
              : [],
          error: null,
        }),
        profiles_get_pending: () => ({ profileId: null }),
        profiles_set_pending: () => ({ ok: true }),
        profiles_set_default: () => ({ ok: true }),
        profiles_refresh_models: () => ({
          models: ["k3.1-pro"],
          defaultModel: "k3.1-pro",
          error: null,
          hostId: "host-primary",
        }),
      },
    },
  );
  mountedSlots.push(slot);

  const select = await slot.findByLabelText<HTMLSelectElement>(
    "Codex profile for this thread",
  );
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(Array.from(select.options, (option) => option.text)).toEqual([
    "Codex default",
    "kimi · k3.1-pro",
    "openai · gpt-6-sol",
  ]);

  fireEvent.change(select, { target: { value: "kimi" } });
  await waitFor(() => {
    expect(select.disabled).toBe(false);
    expect(Array.from(select.options, (option) => option.text)).toEqual([
      "Codex default",
      "kimi · k3.1-pro",
    ]);
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_for_executor" &&
          call.input.hostId === "host-primary",
      ),
    ).toBe(true);
  });
});

it("falls back to Codex default when the selected profile is absent on the executor", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const action = app.composerCustomizations[0]?.actions?.[0];
  expect(action).toBeDefined();

  const slot = renderSlot(
    { component: action!.component },
    {},
    {
      context: { projectId: "project-1", threadId: null },
      composer: {
        scope: { kind: "new-thread", projectId: "project-1" },
        selection: {
          providerId: "codex",
          environment: {
            type: "host",
            hostId: "host-primary",
            workspace: { type: "unmanaged", path: "/work/project" },
          },
        },
      },
      rpc: {
        profiles_list: () =>
          profilesResult({
            projectDefaults: { "project-1": "kimi" },
            primaryHostId: "host-primary",
            projectHostIds: ["host-primary"],
            projectDefaultHostId: "host-primary",
          }),
        profiles_for_executor: () => ({
          hostId: "host-primary",
          profiles: [],
          error: null,
        }),
        profiles_get_pending: () => ({ profileId: null }),
        profiles_set_pending: () => ({ ok: true }),
        profiles_set_default: () => ({ ok: true }),
        profiles_refresh_models: () => ({
          models: ["gpt-6-sol"],
          defaultModel: "gpt-6-sol",
          error: null,
          hostId: "host-primary",
        }),
      },
    },
  );
  mountedSlots.push(slot);

  const select = await slot.findByLabelText<HTMLSelectElement>(
    "Codex profile for this thread",
  );
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(select.value).toBe("__base__");
  expect(Array.from(select.options, (option) => option.text)).toEqual([
    "Codex default",
  ]);
  await waitFor(() => {
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_set_pending" &&
          call.input.projectId === "project-1" &&
          call.input.profileId === "__base__",
      ),
    ).toBe(true);
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_refresh_models" &&
          call.input.profileId === "__base__" &&
          call.input.hostId === "host-primary",
      ),
    ).toBe(true);
  });
  expect(
    slot.inspection.rpcCalls.some(
      (call) =>
        call.method === "profiles_refresh_models" &&
        call.input.profileId === "kimi",
    ),
  ).toBe(false);
});

it("rejects a profile that cannot run in the selected project", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const action = app.composerCustomizations[0]?.actions?.[0];
  expect(action).toBeDefined();

  const slot = renderSlot(
    { component: action!.component },
    {},
    {
      context: { projectId: "project-1", threadId: null },
      composer: {
        scope: { kind: "new-thread", projectId: "project-1" },
        selection: { providerId: "codex" },
      },
      rpc: {
        profiles_list: () =>
          profilesResult({
            profiles: [
              {
                id: "kimi",
                model: "k3.1-pro",
                modelProvider: "kimi",
                reasoningEffort: "high",
                hostIds: ["host-other"],
              },
            ],
            projectHostIds: ["host-local"],
            projectDefaultHostId: "host-local",
          }),
        profiles_get_pending: () => ({ profileId: null }),
        profiles_set_pending: () => ({ ok: true }),
        profiles_set_default: () => ({ ok: true }),
        profiles_refresh_models: () => ({
          models: ["deepseek-flash"],
          defaultModel: "deepseek-flash",
          error: null,
          hostId: "host-local",
        }),
      },
    },
  );
  mountedSlots.push(slot);

  const select = await slot.findByLabelText<HTMLSelectElement>(
    "Codex profile for this thread",
  );
  await waitFor(() => expect(select.disabled).toBe(false));
  fireEvent.change(select, { target: { value: "kimi" } });
  expect(select.value).toBe("__base__");
  await waitFor(() => {
    expect(slot.getByRole("alert").getAttribute("title")).toContain(
      "not available on a machine that can run this project",
    );
  });
  expect(
    slot.inspection.rpcCalls.some(
      (call) =>
        call.method === "profiles_set_pending" &&
        call.input.profileId === "kimi",
    ),
  ).toBe(false);
});

it("serializes rapid profile changes so the last selection wins", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const action = app.composerCustomizations[0]?.actions?.[0];
  expect(action).toBeDefined();
  const pendingCalls: string[] = [];
  let releaseFirst: (() => void) | null = null;

  const slot = renderSlot(
    { component: action!.component },
    {},
    {
      context: { projectId: "project-1", threadId: null },
      composer: {
        scope: { kind: "new-thread", projectId: "project-1" },
        selection: { providerId: "codex" },
      },
      rpc: {
        profiles_list: () => profilesResult(),
        profiles_get_pending: () => ({ profileId: null }),
        profiles_set_pending: ({ profileId }: { profileId: string }) => {
          pendingCalls.push(profileId);
          if (profileId === "kimi" && releaseFirst === null) {
            return new Promise((resolve) => {
              releaseFirst = () => resolve({ ok: true });
            });
          }
          return { ok: true };
        },
        profiles_set_default: () => ({ ok: true }),
        profiles_refresh_models: ({ profileId }: { profileId: string }) => ({
          models: profileId === "kimi" ? ["k3.1-pro"] : ["gpt-6-sol"],
          defaultModel: profileId === "kimi" ? "k3.1-pro" : "gpt-6-sol",
          error: null,
          hostId: "host-local",
        }),
      },
    },
  );
  mountedSlots.push(slot);

  const select = await slot.findByLabelText<HTMLSelectElement>(
    "Codex profile for this thread",
  );
  await waitFor(() => expect(select.disabled).toBe(false));
  fireEvent.change(select, { target: { value: "kimi" } });
  await waitFor(() => {
    expect(pendingCalls).toEqual(["kimi"]);
  });
  fireEvent.change(select, { target: { value: "openai" } });
  expect(pendingCalls).toEqual(["kimi"]);
  releaseFirst!();
  await waitFor(() => {
    expect(pendingCalls).toEqual(["kimi", "openai"]);
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "profiles_refresh_models" &&
          call.input.profileId === "openai",
      ),
    ).toBe(true);
  });
});

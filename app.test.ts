import { expect, it } from "vitest";
import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";

it("registers the new-thread profile picker and Thread Info row", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  expect(app.composerCustomizations).toHaveLength(1);
  expect(app.composerCustomizations[0]?.id).toBe("codex-profile");
  expect(app.composerCustomizations[0]?.scopes).toEqual(["new-thread"]);
  expect(app.composerCustomizations[0]?.actions?.[0]?.id).toBe("profile");
  expect(app.threadInfoRows.map((row) => row.id)).toContain("profile");
});

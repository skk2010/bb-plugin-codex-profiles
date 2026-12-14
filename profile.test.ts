import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverProfileFiles, readProfileFile } from "./profile.js";

const tempDirs: string[] = [];

async function profileHome(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "codex-profiles-"));
  tempDirs.push(dir);
  await Promise.all(
    Object.entries(files).map(([name, content]) =>
      writeFile(join(dir, name), content),
    ),
  );
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true })));
});

describe("Codex profile files", () => {
  it("turns top-level and nested settings into app-server overrides", async () => {
    const home = await profileHome({
      "kimi.config.toml": [
        'model = "k3.1-pro"',
        'model_provider = "kimi"',
        'model_reasoning_effort = "high"',
        'model_catalog_json = "~/.codex/models-kimi.json"',
        'web_search = "live"',
        "",
        "[permissions.project]",
        "workspace_write = true",
        "",
        "[tui.model_availability_nux]",
        "gpt-6-astra = 2",
      ].join("\n"),
    });

    const profile = await readProfileFile(home, "kimi");
    expect(profile.metadata).toEqual({
      id: "kimi",
      model: "k3.1-pro",
      modelProvider: "kimi",
      reasoningEffort: "high",
    });
    expect(profile.args).toContain('model="k3.1-pro"');
    expect(profile.args).toContain('model_provider="kimi"');
    expect(profile.args.find((arg) => arg.startsWith("model_catalog_json="))).toBe(
      `model_catalog_json=${JSON.stringify(join(homedir(), ".codex/models-kimi.json"))}`,
    );
    expect(profile.args).toContain("permissions.project.workspace_write=true");
    expect(profile.args.some((arg) => arg.startsWith("tui."))).toBe(false);
  });

  it("discovers valid profiles and ignores malformed or legacy files", async () => {
    const home = await profileHome({
      "openai.config.toml": 'model = "gpt-6-sol"\nmodel_provider = "openai"\n',
      "broken.config.toml": 'model = "unterminated\n',
      "legacy.config.toml": '[profiles.old]\nmodel = "old"\n',
    });

    await expect(discoverProfileFiles(home)).resolves.toEqual([
      {
        id: "openai",
        model: "gpt-6-sol",
        modelProvider: "openai",
        reasoningEffort: null,
      },
    ]);
  });
});

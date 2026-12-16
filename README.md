# Codex Profiles for BB

Adds a Codex profile picker to BB's new-thread composer.

Profiles are discovered from `CODEX_HOME/*.config.toml` on connected execution
machines. Selecting one stores it on the resulting BB thread and starts the
Codex app server with that file's top-level configuration as `-c` overrides.
The plugin also removes per-request model, reasoning, and service-tier values
that BB's model picker would otherwise impose, so the selected Codex profile
remains authoritative.

The selector supports:

- "Codex default" for the machine's normal `~/.codex/config.toml`;
- profile selection for the next thread, limited to profiles present on the
  chosen execution machine or environment;
- automatic fallback to Codex default when the current selection is not present
  on that executor;
- a stable model list for each machine that combines Codex default with the
  catalogs of profiles installed there, without changing another thread's
  model catalog when the new-thread selector changes;
- selection of the chosen profile's default model when the profile changes;
- automatic project-checkout selection when BB's default new-thread model
  lookup would otherwise use the primary machine instead of the project's
  execution machine;
- explicit machine, environment, and project routes, plus profile availability
  checks performed on the chosen executor;
- a default profile for each project;
- fork inheritance from the source thread;
- a profile row in Thread Info.

The plugin owns profile selection for threads created through BB's new-thread
composer and their forks. Threads created by another plugin carry an
`originPluginId`; Codex Profiles leaves those threads untouched so the creating
plugin can apply its own provider settings. Profile-specific model discovery
reads that profile directly instead of replacing the machine's shared Codex
environment. The shared model list stays unchanged while a draft picks a
profile, so an existing thread keeps its own model choices. When the thread
starts, its pinned profile is applied only to that thread.

## Local development

```sh
npm install --include=dev
bb plugin build .
bb plugin install . --yes
```

This is a local plugin. Review its source before installing it.

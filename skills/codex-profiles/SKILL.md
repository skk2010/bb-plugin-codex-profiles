---
name: codex-profiles
description: Inspect the Codex configuration profiles available to BB and the profile pinned to a thread.
---

# Codex Profiles

The user selects a Codex configuration profile in the new-thread composer.
BB pins that selection when the thread first starts and applies the profile's
top-level settings to the Codex app server for that thread.

Profiles are the existing files under `CODEX_HOME` named `NAME.config.toml`.
The selector does not copy or rewrite them. Editing a profile changes its
launch settings after the next Codex process is constructed.

Changing the selector refreshes BB's host-scoped Codex model catalog with the
chosen profile on the machine that will run the new thread, so the model
picker follows that profile's `model_catalog_json` and default model. If a
project checkout lives on a non-primary machine, selecting a profile routes the
composer to that machine's project checkout. If an explicit environment does
not have the selected profile, the selector reports that the profile is
unavailable on that machine.

List profiles visible on connected machines:

```sh
bb codex-profiles list
bb codex-profiles list --json
```

Use BB's UI rather than global Codex config when the user wants different
profiles on different threads. A new thread's selector takes precedence over
its project default; an existing thread keeps the profile pinned when it
started.

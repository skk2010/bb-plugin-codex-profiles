---
name: codex-profiles
description: Inspect the Codex configuration profiles available to BB and the profile pinned to a thread.
---

# Codex Profiles

The user selects a Codex configuration profile in the new-thread composer.
BB pins that selection when the thread first starts and applies the profile's
top-level settings to the Codex app server for that thread.

This plugin applies profiles only to composer-created threads and their forks.
It keeps an existing pinned choice on those threads. It does not apply project
defaults or pending choices to threads created by another plugin.

Profiles are the existing files under `CODEX_HOME` named `NAME.config.toml`.
The selector does not copy or rewrite them. Editing a profile changes its
launch settings after the next Codex process is constructed.

Each machine has one stable model catalog containing Codex default and the
models from profiles installed there. Changing the selector reads the chosen
profile's own catalog and selects that profile's default model in the draft.
It does not replace the shared machine catalog, so existing threads retain
their own model choices. If a project checkout lives on a non-primary machine,
selecting a profile routes the composer to that machine's project checkout.
Once an execution machine or environment is chosen, the selector checks that
executor and only offers profiles present there. If the current selection is
missing, it falls back to Codex default on that executor.

List profiles visible on connected machines:

```sh
bb codex-profiles list
bb codex-profiles list --json
```

Use BB's UI rather than global Codex config when the user wants different
profiles on different threads. A new thread's selector takes precedence over
its project default; an existing thread keeps the profile pinned when it
started.

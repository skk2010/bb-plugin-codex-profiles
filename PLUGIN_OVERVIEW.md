Assign a different Codex configuration profile to each new thread without
editing your Codex configuration. The selected profile also drives the
composer's model list.

## What you get

- A Codex profile picker in the new-thread composer, with "Codex default" plus
  the valid `NAME.config.toml` profiles found on the chosen execution machine
  or environment. Before an executor is chosen, profiles include the machines
  that can run the project.
- Automatic model-list refresh for the selected profile on the machine that
  will run the thread.
- Per-thread pinning, fork inheritance, and an optional default profile for
  each project.
- A Codex profile row in Thread Info so you can see which profile a thread
  uses.

## How it works

Profiles are read from `CODEX_HOME` as `NAME.config.toml` files. The plugin
passes the file's top-level TOML settings to Codex's app server as
configuration overrides and does not edit or copy the profile.

A small local proxy removes BB's per-request model, reasoning, and
service-tier values so the selected Codex profile remains authoritative. The
selector also keeps model discovery on the execution machine. When a project
runs on a non-primary machine, the plugin selects that machine's project
checkout before refreshing the profile's host-scoped model catalog.

## Requirements

BB 0.52 or newer with the built-in Codex provider installed. The plugin does
not provide model access or credentials; each profile uses the accounts and
endpoints already configured for Codex, and provider usage and billing follow
those accounts. The selected machine must have the profile file and, when no
environment is chosen, be able to run the project.

## Thread scope

This plugin configures threads created through BB's new-thread composer and
their forks. Threads created by another plugin carry an `originPluginId` and
are left untouched, so plugins that create their own threads can apply their
own Codex configuration independently.

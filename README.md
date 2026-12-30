# Agent Failover for Orca

[中文说明](README.zh-CN.md)

When an [Orca](https://github.com/stablyai/orca) bot's chat hits its usage limit, this plugin continues it on another agent that still has usage, for example Codex → Claude → Antigravity. When the limit resets, the bot goes back to its original agent, model and effort.

## Install

```sh
orca plugin install Yuni-dev-00/orca-agent-failover
```

Orca shows the access it asks for before it runs. Needs macOS and Orca 1.4.300 or later.

## What it does

Once a minute it looks for bot chats whose last turn ended on a usage limit. Ordinary errors are ignored.

1. **It waits 2 minutes**, so Orca can first switch to another account of the same agent.
2. **It picks the first agent in your backup order** that has used less than 90% of its limits.
3. **It continues the work.** A Home Chat moves in place and keeps its history. Orca cannot move a side chat, so the bot opens a new chat that reads the old one and takes over.
4. **If every agent is out**, the chat continues on whichever returns first. You can choose to wait for the agent it last ran on instead.
5. **After the reset**, it returns the bot to its original agent once the bot is idle, unless you changed the agent yourself.

Each failure is continued once. If a move does not take, it stops and notifies you.

Run **Failover: preview, change nothing** from the command palette to see what it would do.

## Before you install

- It runs with your user account's access, like every Orca plugin with a worker.
- Continuing a chat spends the backup agent's usage.
- It acts through the `orca` CLI. To recognize a usage limit it reads Orca's local database and usage file, read-only. That format is not a public API, so an Orca update may stop the plugin from finding limits until it is updated.
- It makes no network requests of its own and collects nothing.
- It covers bot chats only, not ordinary chats. Bots are told to restart their own stopped workers.
- An old side chat is still woken by Orca when its limit resets. It has been told to answer in one line and do nothing.

Built-in fallback agents are proposed for Orca in [stablyai/orca#75866](https://github.com/stablyai/orca/pull/75866). Once that ships, you may not need this plugin.

## Develop

```sh
orca plugin test .
orca plugin dev load .
```

The threshold, cooldown and dry-run ideas come from [claude-swap](https://github.com/realiti4/claude-swap). Not affiliated with Stably, Anthropic, OpenAI or Google.

MIT

# Agent Failover · 额度用完自动换 AI

[English](README.md)

[Orca](https://github.com/stablyai/orca) 里 bot 的聊天撞上额度上限时，这个插件会换到还有额度的 AI 接着跑，比如 Codex → Claude → Antigravity。额度恢复后，再换回原来的 AI、模型和强度。

## 安装

```sh
orca plugin install Yuni-dev-00/orca-agent-failover
```

运行前 Orca 会列出它要的权限。需要 macOS 和 Orca 1.4.300 以上。

## 它做什么

每分钟检查一次，找出最后一轮因额度用完而停下的 bot 聊天。普通报错不管。

1. **先等 2 分钟**，让 Orca 先换同一家的另一个账号。
2. **按备用顺序**，选第一个已用不到 90% 的 AI。
3. **接着干活。** 主聊天在原处换，历史都在。分聊天 Orca 不让换，所以由 bot 开一个新聊天，读完旧记录再接手。
4. **全部用完时**，谁先恢复就用谁；也可以改成等最后执行的那个。
5. **恢复后**，等 bot 空闲再换回原来的 AI。你自己手动换过的，以你的为准。

每次失败只续跑一次。没换成就停下并通知你。

想先看看会怎么换，在命令面板运行「自动换 AI：只看不换」。

## 安装前要知道

- 它以你的电脑账户权限运行，带后台代码的 Orca 插件都是这样。
- 续跑会消耗备用 AI 的额度。
- 动作都走 `orca` 命令行。识别额度靠只读查询 Orca 的本地数据库和用量文件。这不是公开接口，Orca 升级后可能暂时识别不到，要等插件更新。
- 插件本身不联网，不收集任何数据。
- 只管 bot 的聊天，不管普通聊天。停住的 worker 由 bot 自己重派。
- 旧的分聊天在额度恢复时仍会被 Orca 叫醒，插件已让它只回一句、不做事。

Orca 官方的同类功能在 [stablyai/orca#75866](https://github.com/stablyai/orca/pull/75866)，发布后可能就不需要这个插件了。

阈值、冷却和演练的思路来自 [claude-swap](https://github.com/realiti4/claude-swap)。本项目与 Stably、Anthropic、OpenAI、Google 无关。

MIT

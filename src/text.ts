// Everything a person or an agent reads, in English and Chinese.
export type Lang = 'en' | 'zh'

const LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', grok: 'Grok' }
export const label = (agent: string): string => LABEL[agent] ?? agent

/** The old side chat's last message starts with one of these once a new chat has taken over. */
const HANDED_OVER: Record<Lang, string> = { en: '[Handed over]', zh: '[已交接]' }
export const isHandedOver = (lastAsked: string): boolean =>
  Object.values(HANDED_OVER).some((mark) => lastAsked.startsWith(mark))

type Relay = { chatId: string; title: string; botId: string; from: string; to: string }
type Text = {
  /** To the chat itself, after its bot moved to another agent. */
  carryOn(from: string, to: string): string
  /** To the bot's Home Chat: only a chat can start a chat, so the bot starts the new one. */
  relay(relay: Relay): string
  /** To the old side chat: Orca still wakes it when its limit resets, and it must then do nothing. */
  handedOver(to: string): string
  resume: string
  chat(bot: string, title: string): string
  moves(name: string, from: string, to: string): string
  recovered(name: string, agent: string): string
  stuck(name: string): string
  none(name: string, agent: string): string
  back(bot: string, agent: string): string
  failed(bot: string, error: string): string
  notify: {
    moved(name: string, to: string, home: boolean): [string, string]
    stuck(name: string, agent: string): [string, string]
    none(name: string, agent: string): [string, string]
    back(bot: string, agent: string): [string, string]
  }
  idle: string
  busy: string
  bar(enabled: boolean, moved: number): string
}

// Single quotes would end the shell argument the bot is asked to run.
const shellSafe = (text: string): string => text.replaceAll("'", '’')

const en: Text = {
  carryOn: (from, to) =>
    [
      `[Auto-continue] ${label(from)} is out of usage, so ${label(to)} now runs this chat.`,
      'Carry on from where it stopped: handle the last message above that has no answer yet, and do not redo finished work.',
      `If a worker you started is also stopped on ${label(from)}'s limit, check what it finished, stop it with orca orchestration worker-stop --dispatch <id>, then retry it with orca orchestration worker-start --task <task_id> --retry-of <id> --agent ${to}.`,
      'Your owner’s rules still apply: anything that needed their approval still does.'
    ].join('\n'),
  relay: ({ chatId, title, botId, from, to }) =>
    [
      `[Auto-continue] Your side chat "${title}" is stopped on ${label(from)}'s usage limit. Orca cannot move a side chat to another agent, so start a new chat (on ${label(to)}) to take over. Do only these two steps; do not do its work here:`,
      `1. Start it: orca orchestration send --to 'bot:${botId}' --chat new --type handoff --subject '${shellSafe(`Cont: ${title.replace(/^Cont: /, '')}`)}' --body '<body>'`,
      `   In the body, say: take over chat ${chatId}; first read it with orca agent read ${chatId} --limit 100 and follow what the owner said there, above all their last unanswered message; messages marked [Auto-continue] or [Handed over] come from a plugin, not the owner; do not redo finished work, and give the owner the result they are waiting for in the new chat; if a worker it started is also stopped on ${label(from)}'s limit, check what it finished, stop it, and retry it with --agent ${to}; anything that needed the owner's approval still does.`,
      '2. Tell your owner here, in one sentence, which chat moved and what the new one is called. The old chat can stay open.'
    ].join('\n'),
  handedOver: (to) =>
    `${HANDED_OVER.en} ${label(to)} has taken this work over in a new chat. If an automatic "continue" message arrives later, do nothing, call no tools, and answer only "Handled in the new chat". Work here again only if the owner writes a new request here.`,
  resume:
    '[Auto-continue] Usage is available again. Carry on from where you stopped: handle the last message above that has no answer yet, and do not redo finished work. Anything that needed your owner’s approval still does.',
  chat: (bot, title) => `${bot} "${title}"`,
  moves: (name, from, to) => `${name}: ${label(from)} → ${label(to)}`,
  recovered: (name, agent) => `${name}: ${label(agent)} is back, continuing`,
  stuck: (name) => `${name}: did not move, no more retries`,
  none: (name, agent) => `${name}: no agent has usage left, waiting (last on ${label(agent)})`,
  back: (bot, agent) => `${bot}: ${label(agent)} is back, returning to it`,
  failed: (bot, error) => `${bot}: skipped after an error (${error})`,
  notify: {
    moved: (name, to, home) => ['Switched agent', `${name} ${home ? 'continues on' : 'moves to a new chat on'} ${label(to)}.`],
    stuck: (name, agent) => ['Could not switch agent', `${name} is still on ${label(agent)}. Please switch it by hand.`],
    none: (name) => ['Every agent is out of usage', `${name} continues when usage is available again.`],
    back: (bot, agent) => ['Returned to the original agent', `${bot} is back on ${label(agent)}.`]
  },
  idle: 'No chat needs to switch.',
  busy: 'Already checking. Try again in a moment.',
  bar: (enabled, moved) => (!enabled ? 'Failover off' : moved ? `Failover: ${moved} on backup` : 'Failover')
}

const zh: Text = {
  carryOn: (from, to) =>
    [
      `[自动续跑] ${label(from)} 的额度用完了，这个聊天改由 ${label(to)} 接着跑。`,
      '请从中断的地方继续：处理上面最后一条还没答复的消息，已经做完的不要重做。',
      `如果你派出去的 worker 也停在 ${label(from)} 的额度上，先看它已经完成了什么，再用 orca orchestration worker-stop --dispatch <id> 停掉，用 orca orchestration worker-start --task <task_id> --retry-of <id> --agent ${to} 重派。`,
      '主人原有的规矩照旧：该等主人点头的，仍要等。'
    ].join('\n'),
  relay: ({ chatId, title, botId, from, to }) =>
    [
      `[自动续跑] 你的分聊天「${title}」停在 ${label(from)} 的额度上。Orca 不能给分聊天换 AI，请你开一个新聊天（${label(to)}）接手。只做下面两步，不要在这里替它干活：`,
      `1. 开新聊天：orca orchestration send --to 'bot:${botId}' --chat new --type handoff --subject '${shellSafe(`续：${title.replace(/^续：/, '')}`)}' --body '<正文>'`,
      `   正文写清楚：接手旧聊天 ${chatId}；先用 orca agent read ${chatId} --limit 100 读完记录，以里面主人说过的话为准，尤其是最后一条还没答复的消息；标着 [自动续跑] 或 [已交接] 的消息是插件发的，不是主人说的；做完的不重做，直接在新聊天里给出主人在等的结果；旧聊天派出去的 worker 如果也停在 ${label(from)} 的额度上，先看完成了什么，再停掉并用 --agent ${to} 重派；该等主人点头的，仍要等。`,
      '2. 在这里用一句话告诉主人：哪个聊天换到了新聊天，新聊天叫什么。旧聊天不用关。'
    ].join('\n'),
  handedOver: (to) =>
    `${HANDED_OVER.zh} 这个聊天的活已由 ${label(to)} 在新聊天里接手。之后如果收到“继续”之类的自动续跑消息，不要做任何事、不要调用工具，只回一句“已由新聊天接手”。只有主人在这里亲自发来新要求时，才照常工作。`,
  resume:
    '[自动续跑] 额度已经恢复，请从中断的地方继续：处理上面最后一条还没答复的消息，已经做完的不要重做。该等主人点头的，仍要等。',
  chat: (bot, title) => `${bot}「${title}」`,
  moves: (name, from, to) => `${name}：${label(from)} → ${label(to)}`,
  recovered: (name, agent) => `${name}：${label(agent)} 已恢复，继续`,
  stuck: (name) => `${name}：没能换走，停止重试`,
  none: (name, agent) => `${name}：没有可用的 AI 了，等额度恢复（最后停在 ${label(agent)}）`,
  back: (bot, agent) => `${bot}：${label(agent)} 已恢复，换回`,
  failed: (bot, error) => `${bot}：出错，已跳过（${error}）`,
  notify: {
    moved: (name, to, home) => ['已自动换 AI', `${name} 改用 ${label(to)} ${home ? '接着跑' : '开新聊天接手'}。`],
    stuck: (name, agent) => ['自动换 AI 没成功', `${name} 仍停在 ${label(agent)}，请手动切换。`],
    none: (name) => ['所有 AI 的额度都用完了', `${name} 会在额度恢复后继续。`],
    back: (bot, agent) => ['已换回原来的 AI', `${bot} 换回 ${label(agent)}。`]
  },
  idle: '没有需要换的聊天。',
  busy: '正在检查，请稍后再试。',
  bar: (enabled, moved) => (!enabled ? '换 AI：已关' : moved ? `换 AI：${moved} 个在备用` : '换 AI')
}

export const TEXT: Record<Lang, Text> = { en, zh }

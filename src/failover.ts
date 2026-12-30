import { TEXT, isHandedOver, type Lang } from './text'

// The decisions. Every read and write comes in through Deps, so tests can fake them.
export type Limit = { resetsAt: number | null }
export type Chat = {
  id: string
  title: string
  home: boolean
  provider: string
  model?: string
  effort?: string
  failedAt: number
  lastAsked: string
  limit: Limit | null
}
export type Bot = { id: string; name: string; agent: string; paused: boolean }
export type Settings = { enabled: boolean; order: string[]; maxUsed: number; bots: string[]; restore: boolean; firstRecovered: boolean; lang: Lang }
export type Moved = { from: string; to: string; model?: string; effort?: string; until: number; at: number }
export type State = {
  limitedUntil: Record<string, number>
  moved: Record<string, Moved>
  // The last thing done per chat: failedAt stops repeats, provider shows a move that did not take.
  tried: Record<string, { failedAt: number; provider: string; at: number; relayed?: boolean; errors?: number; waiting?: boolean }>
}
export type Deps = {
  now(): number
  bots(): Promise<Bot[]>
  failedChats(bot: Bot): Promise<Chat[]>
  busy(bot: Bot): Promise<boolean>
  used(agent: string): Promise<number | null>
  setAgent(bot: Bot, agent: string, model?: string, effort?: string): Promise<void>
  send(chatId: string, text: string): Promise<void>
  /** Sends to the bot's Home Chat. */
  sendHome(bot: Bot, text: string): Promise<void>
  save(state: State): Promise<void>
  notify(title: string, body: string): Promise<void>
  log(message: string): void
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
export const GRACE = 2 * MINUTE // let Orca switch to another account of the same agent first
export const COOLDOWN = 5 * MINUTE // between two moves of one bot
export const MAX_AGE = 24 * HOUR // a limit that reset longer ago than this is history
export const RESUME_AFTER = 10 * MINUTE // after a reset, Orca's own continue goes first

export const emptyState = (): State => ({ limitedUntil: {}, moved: {}, tried: {} })

export async function pickAgent(from: string, settings: Settings, state: State, deps: Deps): Promise<string | null> {
  for (const agent of settings.order) {
    if (agent === from || (state.limitedUntil[agent] ?? 0) > deps.now()) continue
    const used = await deps.used(agent)
    if (used !== null && used < settings.maxUsed) return agent
  }
  return null
}

/** One pass. Returns what it did, for a person; preview only says what it would do. */
export async function runOnce(settings: Settings, state: State, deps: Deps, preview = false): Promise<string[]> {
  const t = TEXT[settings.lang]
  const lines: string[] = []
  const act = settings.enabled && !preview
  const now = deps.now()
  for (const bot of await deps.bots()) {
    if (bot.paused || (settings.bots.length > 0 && !settings.bots.includes(bot.name))) continue
    try {
      const waiting = await failOver(bot)
      // While a chat waits for its agent to come back, leave the bot's agent alone.
      if (settings.restore && !waiting) await restore(bot)
    } catch (error) {
      deps.log(`${bot.name}: ${String(error)}`)
      lines.push(t.failed(bot.name, String(error).slice(0, 120)))
    }
  }
  return lines

  async function failOver(bot: Bot): Promise<boolean> {
    let waiting = false
    for (const chat of await deps.failedChats(bot)) {
      if (!chat.limit || isHandedOver(chat.lastAsked)) continue
      const until = chat.limit.resetsAt ?? chat.failedAt + 5 * HOUR
      const name = t.chat(bot.name, chat.title)
      if (until <= now) {
        // Orca wakes the chat after the reset; step in once, and only if it did not.
        const held = state.tried[chat.id]
        if (!held?.waiting || held.failedAt !== chat.failedAt || now - until > MAX_AGE) continue
        waiting = true
        if (now - until < RESUME_AFTER) continue
        lines.push(t.recovered(name, chat.provider))
        if (!act) continue
        state.tried[chat.id] = { ...held, waiting: false }
        await deps.save(state)
        await deps.send(chat.id, t.resume)
        continue
      }
      if (!preview) state.limitedUntil[chat.provider] = Math.max(until, state.limitedUntil[chat.provider] ?? 0)
      const tried = state.tried[chat.id]
      if (tried?.failedAt === chat.failedAt && tried.waiting) {
        waiting = true
        if (!settings.firstRecovered) continue
      } else if (tried?.failedAt === chat.failedAt && (chat.home || tried.relayed)) continue
      if (!preview && now - chat.failedAt < GRACE) continue
      if (chat.home && tried && !tried.waiting && tried.provider === chat.provider && tried.at < chat.failedAt && now - tried.at < MAX_AGE) {
        // It was moved once and still failed on the same agent: stop, and let a person look.
        lines.push(t.stuck(name))
        if (!act) continue
        state.tried[chat.id] = { ...tried, failedAt: chat.failedAt }
        await deps.save(state)
        await deps.notify(...t.notify.stuck(name, chat.provider))
        continue
      }
      // Another chat may have moved this bot already; then just carry on.
      const already = bot.agent !== chat.provider && (state.limitedUntil[bot.agent] ?? 0) <= now
      const target = already ? bot.agent : await pickAgent(chat.provider, settings, state, deps)
      if (!target) {
        lines.push(t.none(name, chat.provider))
        waiting = true
        if (!act || tried?.waiting) continue
        state.tried[chat.id] = { failedAt: chat.failedAt, provider: chat.provider, at: now, waiting: true }
        await deps.save(state)
        await deps.notify(...t.notify.none(name, chat.provider))
        continue
      }
      const last = state.moved[bot.id]
      if (!already && last && now - last.at < COOLDOWN) continue
      lines.push(t.moves(name, chat.provider, target))
      if (!act) continue
      if (!already) {
        await deps.setAgent(bot, target)
        // After a second move, still remember the first agent.
        state.moved[bot.id] = last
          ? { ...last, to: target, at: now }
          : { from: chat.provider, to: target, model: chat.model, effort: chat.effort, until, at: now }
        bot.agent = target
      }
      // Record, then send: a crash may lose one message but never sends it twice.
      const errors = tried?.failedAt === chat.failedAt ? (tried.errors ?? 0) : 0
      const record = { failedAt: chat.failedAt, provider: chat.provider, at: now, errors }
      state.tried[chat.id] = { ...record, relayed: !chat.home }
      await deps.save(state)
      if (chat.home) await deps.send(chat.id, t.carryOn(chat.provider, target))
      else {
        try {
          await deps.sendHome(bot, t.relay({ chatId: chat.id, title: chat.title, botId: bot.id, from: chat.provider, to: target }))
        } catch (error) {
          // Orca refused it, so nothing was sent: retry, three times at most.
          state.tried[chat.id] = { ...record, errors: errors + 1, relayed: errors + 1 >= 3 }
          await deps.save(state)
          throw error
        }
        // The handover went out; if this note fails, it must not go out again.
        await deps.send(chat.id, t.handedOver(target)).catch((error: unknown) => deps.log(`${name}: ${String(error)}`))
      }
      deps.log(`${name}: ${chat.provider} -> ${target}`)
      await deps.notify(...t.notify.moved(name, target, chat.home))
    }
    return waiting
  }

  async function restore(bot: Bot): Promise<void> {
    const moved = state.moved[bot.id]
    if (!moved) return
    if (bot.agent !== moved.to) {
      // A person changed the agent since; theirs wins.
      if (act) {
        delete state.moved[bot.id]
        await deps.save(state)
      }
      return
    }
    if (Math.max(moved.until, state.limitedUntil[moved.from] ?? 0) > now) return
    if (now - moved.at < COOLDOWN || (await deps.busy(bot))) return
    lines.push(t.back(bot.name, moved.from))
    if (!act) return
    await deps.setAgent(bot, moved.from, moved.model, moved.effort)
    delete state.moved[bot.id]
    await deps.save(state)
    await deps.notify(...t.notify.back(bot.name, moved.from))
  }
}

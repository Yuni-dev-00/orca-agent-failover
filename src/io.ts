// Everything that touches Orca. Actions go through the orca CLI; Orca's local records are only ever read.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import type { Bot, Chat, Limit } from './failover'

const DATA = join(homedir(), 'Library/Application Support/orca')
const APP_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'
const CLI = existsSync(APP_CLI) ? APP_CLI : 'orca'
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    // A clean environment: no agent identity, and no secrets passed on.
    const env = { HOME: homedir(), USER: userInfo().username, PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin' }
    execFile(file, args, { env, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !stdout) reject(new Error(stderr.trim() || error.message))
      else resolve(stdout)
    })
  })

async function orca<T>(...args: string[]): Promise<T> {
  const answer = JSON.parse(await run(CLI, [...args, '--json'])) as { ok: boolean; result: T; error?: { message: string } }
  if (!answer.ok) throw new Error(answer.error?.message ?? 'orca command failed')
  return answer.result
}

type ChatRow = {
  id: string
  title: string
  home: boolean
  closed: boolean
  lastAsked: string | null
  lastTurn: { state: string; at: number; outcome?: string } | null
}
const chats = async (bot: Bot): Promise<ChatRow[]> =>
  (await orca<{ chats: ChatRow[] }>('bot', 'chats', '--bot', bot.name)).chats

export const listBots = async (): Promise<Bot[]> => (await orca<{ bots: Bot[] }>('bot', 'list')).bots

export const isBusy = async (bot: Bot): Promise<boolean> =>
  (await chats(bot)).some((chat) => !chat.closed && chat.lastTurn !== null && chat.lastTurn.state !== 'settled')

type Row = { provider: string; model: string | null; effort: string | null; resetsAt: number | null; at: number | null }

async function readLimit(id: string, failedAt: number): Promise<{ row: Row; limit: Limit | null } | null> {
  const sql = `select json_extract(r.record_json,'$.provider') provider,
    json_extract(r.record_json,'$.options.model') model,
    json_extract(r.record_json,'$.options.effort') effort,
    json_extract(i.payload_json,'$.body.failure.usageLimit.resetsAt') resetsAt,
    json_extract(i.payload_json,'$.observedAt') at
    from agent_session_records r left join journal_items i on i.session_id=r.session_id and i.kind='status'
      and json_extract(i.payload_json,'$.body.failure.kind')='usageLimitReached'
    where r.session_id='${id}' order by i.sequence desc limit 1`
  const text = await run('/usr/bin/sqlite3', ['-readonly', '-json', join(DATA, 'agent-session-domain.db'), sql])
  const row = (JSON.parse(text || '[]') as Row[])[0]
  if (!row) return null
  // Only a usage limit that ended the last turn counts, not an older one or an ordinary error.
  const current = row.at !== null && Math.abs(row.at - failedAt) < 60_000
  return { row, limit: current ? { resetsAt: row.resetsAt } : null }
}

export async function failedChats(bot: Bot): Promise<Chat[]> {
  const found: Chat[] = []
  for (const chat of await chats(bot)) {
    const turn = chat.lastTurn
    // "Look around" is a background self-check, not worth backup usage.
    if (chat.closed || turn?.state !== 'settled' || turn.outcome !== 'failure') continue
    if (!UUID.test(chat.id) || chat.title === 'Look around') continue
    const read = await readLimit(chat.id, turn.at)
    if (!read) continue
    found.push({
      id: chat.id,
      title: chat.title,
      home: chat.home,
      provider: read.row.provider,
      model: read.row.model ?? undefined,
      effort: read.row.effort ?? undefined,
      failedAt: turn.at,
      lastAsked: chat.lastAsked ?? '',
      limit: read.limit
    })
  }
  return found
}

type Series = Record<string, { points: [number, number, number | null][] }>

/** The fullest window (5-hour, weekly) in percent; one past its reset counts as 0. Null when unknown. */
export function usedFrom(series: Series, agent: string, now: number): number | null {
  const accounts = new Map<string, { seen: number; used: number }>()
  for (const [key, { points }] of Object.entries(series)) {
    const [host, name, account] = key.split('|')
    const last = points.at(-1)
    if (host !== 'local' || name !== agent || !last) continue
    const [seen, percent, reset] = last
    const used = reset !== null && reset * 1000 <= now ? 0 : percent
    const entry = accounts.get(account) ?? { seen: 0, used: 0 }
    accounts.set(account, { seen: Math.max(entry.seen, seen), used: Math.max(entry.used, used) })
  }
  // With several accounts, the one used last decides.
  return [...accounts.values()].sort((a, b) => b.seen - a.seen)[0]?.used ?? null
}

export async function used(agent: string): Promise<number | null> {
  const data = JSON.parse(await readFile(join(DATA, 'orca-usage-readings.json'), 'utf8')) as { series: Series }
  return usedFrom(data.series, agent, Date.now())
}

export async function setAgent(bot: Bot, agent: string, model?: string, effort?: string): Promise<void> {
  const extra = [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])]
  await orca('bot', 'set', '--bot', bot.name, '--agent', agent, ...extra)
}

export const send = async (chatId: string, text: string): Promise<void> => {
  await orca('agent', 'send', chatId, text)
}

export async function sendHome(bot: Bot, text: string): Promise<void> {
  const home = (await chats(bot)).find((chat) => chat.home && !chat.closed)
  if (!home || !UUID.test(home.id)) throw new Error('this bot has no open Home Chat')
  await send(home.id, text)
}

/** The first language in macOS settings. */
export const systemLang = async (): Promise<'en' | 'zh'> => {
  const languages = await run('/usr/bin/defaults', ['read', '-g', 'AppleLanguages']).catch(() => '')
  return /^[\s("]*zh/i.test(languages) ? 'zh' : 'en'
}

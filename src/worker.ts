import type { OrcaWorkerApi } from 'orca/worker'
import { emptyState, runOnce, type Deps, type Settings, type State } from './failover'
import * as io from './io'
import { TEXT } from './text'

const EVERY = 60_000
let timer: ReturnType<typeof setInterval> | undefined

export default function activate(orca: OrcaWorkerApi): void {
  let running = false

  const settings = async (): Promise<Settings> => {
    const lang = await orca.settings.get('language')
    const list = async (key: string): Promise<string[]> =>
      String((await orca.settings.get(key)) ?? '').split(/[,，]/).map((part) => part.trim()).filter(Boolean)
    return {
      enabled: (await orca.settings.get('enabled')) !== false,
      order: await list('order'),
      maxUsed: Number((await orca.settings.get('maxUsed')) ?? 90),
      bots: await list('bots'),
      firstRecovered: (await orca.settings.get('firstRecovered')) !== false,
      lang: lang === 'en' || lang === 'zh' ? lang : await io.systemLang(),
      restore: (await orca.settings.get('restore')) !== false
    }
  }

  const deps: Deps = {
    now: Date.now,
    bots: io.listBots,
    failedChats: io.failedChats,
    busy: io.isBusy,
    used: io.used,
    setAgent: io.setAgent,
    send: io.send,
    sendHome: io.sendHome,
    save: async (state) => {
      await orca.storage.set('state', JSON.parse(JSON.stringify(state)))
    },
    notify: async (title, body) => {
      await orca.host.call('notifications.show', { title, body }).catch((error: unknown) => orca.log(String(error)))
    },
    log: (message) => orca.log(message)
  }

  const check = async (preview: boolean): Promise<string> => {
    const current = await settings()
    const t = TEXT[current.lang]
    if (running) return t.busy
    running = true
    try {
      const state = ((await orca.storage.get('state')) as State | null) ?? emptyState()
      const lines = await runOnce(current, state, deps, preview)
      const moved = Object.keys(state.moved).length
      await orca.host.call('statusBar.update', {
        id: 'failover',
        text: t.bar(current.enabled, moved),
        tone: moved ? 'accent' : 'neutral'
      })
      return lines.length ? lines.join('\n') : t.idle
    } catch (error) {
      orca.log(`check failed: ${String(error)}`)
      return String(error).slice(0, 200)
    } finally {
      running = false
    }
  }

  if (process.platform !== 'darwin') {
    orca.log('Agent Failover supports macOS only for now.')
    return
  }
  orca.commands.register('failover.check', () => check(false))
  orca.commands.register('failover.preview', () => check(true))
  timer = setInterval(() => void check(false).catch((error: unknown) => orca.log(String(error))), EVERY)
}

export function deactivate(): void {
  clearInterval(timer)
}

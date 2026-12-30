import { assert, test } from 'orca/testing'
import { COOLDOWN, GRACE, emptyState, runOnce, type Bot, type Chat, type Deps, type Settings } from './failover'
import { usedFrom } from './io'
import { TEXT, isHandedOver } from './text'

const T = 1_800_000_000_000
const HOUR = 3_600_000
const base: Settings = { enabled: true, order: ['claude', 'codex', 'antigravity'], maxUsed: 90, bots: [], restore: true, firstRecovered: false, lang: 'zh' }

function world(over: { chats?: Partial<Chat>[]; used?: Record<string, number | null>; agent?: string } = {}) {
  const bot: Bot = { id: 'b1', name: '博客', agent: over.agent ?? 'codex', paused: false }
  const w = {
    now: T, bot, busy: false, refuse: false, calls: [] as string[], notes: [] as string[],
    used: { claude: 23, codex: 100, antigravity: 17, ...over.used } as Record<string, number | null>,
    chats: (over.chats ?? [{}]).map((chat, i): Chat => ({
      id: `c${i}`, title: `聊天${i}`, home: true, provider: 'codex', model: 'gpt-6.3-astra', effort: 'ultra',
      failedAt: T - 10 * 60_000, lastAsked: '改稿', limit: { resetsAt: T + 100 * HOUR }, ...chat
    }))
  }
  const deps: Deps = {
    now: () => w.now, bots: async () => [{ ...w.bot }], failedChats: async () => w.chats, busy: async () => w.busy,
    used: async (agent) => w.used[agent] ?? null,
    setAgent: async (_bot, agent, model, effort) => {
      w.bot.agent = agent
      w.calls.push(['set', agent, model, effort].filter(Boolean).join(' '))
    },
    send: async (id) => void w.calls.push(`send ${id}`),
    sendHome: async () => {
      w.calls.push('home')
      if (w.refuse) throw new Error('refused')
    },
    save: async () => {}, notify: async (title) => void w.notes.push(title), log: () => {}
  }
  return { w, deps, state: emptyState() }
}

test('额度用完：换到备用 AI 并只续跑一次', async () => {
  const { w, deps, state } = world()
  await runOnce(base, state, deps)
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls, ['set claude', 'send c0'])
})

test('分聊天：换到新聊天接手，只交接一次；之前续跑失败过也能补上', async () => {
  const { w, deps, state } = world({ chats: [{ home: false }] })
  state.tried.c0 = { failedAt: w.chats[0].failedAt, provider: 'codex', at: T - HOUR }
  await runOnce(base, state, deps)
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls, ['set claude', 'home', 'send c0'])
})

test('分聊天交接被拒：最多试三次', async () => {
  const { w, deps, state } = world({ chats: [{ home: false }] })
  w.refuse = true
  for (let i = 0; i < 5; i++) await runOnce(base, state, deps)
  assert.deepEqual(w.calls, ['set claude', 'home', 'home', 'home'])
})

test('已交接的旧聊天：再失败、再恢复，插件都不理', async () => {
  const { w, deps, state } = world({ chats: [{ home: false, lastAsked: '[已交接] 这个聊天的活已由 Claude 接手' }] })
  await runOnce(base, state, deps)
  w.now += 101 * HOUR
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls, [])
})

// Codex 先用完换到 Claude，Claude 又用完，Antigravity 也没有：停在 Claude。
async function exhausted() {
  const x = world({ used: { antigravity: 95 } })
  await runOnce(base, x.state, x.deps)
  x.w.now += HOUR
  x.w.chats = [{ ...x.w.chats[0], provider: 'claude', failedAt: x.w.now - GRACE, limit: { resetsAt: x.w.now + 3 * HOUR } }]
  await runOnce(base, x.state, x.deps)
  await runOnce(base, x.state, x.deps)
  assert.deepEqual(x.w.calls, ['set claude', 'send c0'])
  assert.deepEqual(x.w.notes, ['已自动换 AI', '所有 AI 的额度都用完了'])
  return x
}

test('全部用完：别的先恢复也不换，等最后执行的那个恢复后继续一次', async () => {
  const { w, deps, state } = await exhausted()
  w.used.antigravity = 0
  w.now += HOUR
  await runOnce(base, state, deps)
  assert.equal(w.calls.length, 2)
  w.now += 2 * HOUR // Claude 恢复：先让 Orca 自带的续跑来
  await runOnce(base, state, deps)
  assert.equal(w.calls.length, 2)
  w.now += 10 * 60_000 // Orca 没动静，插件补一次
  await runOnce(base, state, deps)
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls.slice(2), ['send c0'])
  assert.equal(w.bot.agent, 'claude')
})

test('全部用完：Orca 自己续跑成功，插件就不再发', async () => {
  const { w, deps, state } = await exhausted()
  w.now += 3 * HOUR + 60_000
  w.chats = []
  await runOnce(base, state, deps)
  w.now += HOUR
  await runOnce(base, state, deps)
  assert.equal(w.calls.length, 2)
})

test('全部用完：最早的 AI 先恢复时，也不把正在等的聊天换回去', async () => {
  const { w, deps, state } = await exhausted()
  w.chats[0].limit = { resetsAt: w.now + 200 * HOUR }
  w.used.codex = 0
  w.now += 150 * HOUR
  await runOnce(base, state, deps)
  assert.equal(w.calls.length, 2)
  await runOnce({ ...base, firstRecovered: true }, state, deps)
  assert.deepEqual(w.calls.slice(2), ['set codex', 'send c0'])
})

test('交接成功但旧聊天的说明没发出去：不重复交接', async () => {
  const { w, deps, state } = world({ chats: [{ home: false }] })
  deps.send = async () => { throw new Error('refused') }
  await runOnce(base, state, deps)
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls, ['set claude', 'home'])
})

test('默认：全部用完后，谁先恢复就用谁', async () => {
  const { w, deps, state } = await exhausted()
  w.used.antigravity = 0
  await runOnce({ ...base, firstRecovered: true }, state, deps)
  assert.deepEqual(w.calls.slice(2), ['set antigravity', 'send c0'])
})

test('中英文案：旧聊天标记认得出，标题里的引号不会截断命令', () => {
  for (const t of Object.values(TEXT)) {
    assert.ok(isHandedOver(t.handedOver('claude')))
    const relay = t.relay({ chatId: 'c', title: "it's $(x)", botId: 'b', from: 'codex', to: 'claude' })
    assert.equal(relay.split('\n')[1].split("'").length, 7)
  }
})

test('普通报错不换', async () => {
  const { w, deps, state } = world({ chats: [{ limit: null }] })
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls, [])
})

test('刚失败先等同家换账号，过后才换', async () => {
  const { w, deps, state } = world({ chats: [{ failedAt: T - 1000 }] })
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls, [])
  w.now += GRACE
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls, ['set claude', 'send c0'])
})

test('跳过快满的和查不到额度的备用；全都没有就不动', async () => {
  const a = world({ used: { claude: 95 } })
  await runOnce(base, a.state, a.deps)
  assert.deepEqual(a.w.calls, ['set antigravity', 'send c0'])
  const b = world({ used: { claude: 95, antigravity: null } })
  await runOnce(base, b.state, b.deps)
  assert.deepEqual(b.w.calls, [])
})

test('同一个 bot 停了两个聊天：换一次，两个都续跑', async () => {
  const { w, deps, state } = world({ chats: [{}, {}] })
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls, ['set claude', 'send c0', 'send c1'])
})

test('备用也撞上限：冷却后换下一个，不会换回还没恢复的', async () => {
  const { w, deps, state } = world()
  await runOnce(base, state, deps)
  w.now += HOUR
  w.chats = [{ ...w.chats[0], provider: 'claude', failedAt: w.now - GRACE, limit: { resetsAt: w.now + HOUR } }]
  await runOnce(base, state, deps)
  assert.deepEqual(w.calls.slice(2), ['set antigravity', 'send c0'])
  assert.equal(state.moved.b1.from, 'codex')
})

test('续跑后仍在原 AI 失败：停止重试并通知', async () => {
  const { w, deps, state } = world()
  await runOnce(base, state, deps)
  w.now += HOUR
  w.chats[0] = { ...w.chats[0], failedAt: w.now - GRACE }
  await runOnce(base, state, deps)
  await runOnce(base, state, deps)
  assert.equal(w.calls.length, 2)
  assert.deepEqual(w.notes, ['已自动换 AI', '自动换 AI 没成功'])
})

test('恢复后等 bot 空闲再换回，并还原模型和强度', async () => {
  const { w, deps, state } = world()
  await runOnce(base, state, deps)
  w.chats = []
  w.now += 101 * HOUR
  w.busy = true
  await runOnce(base, state, deps)
  assert.equal(w.calls.length, 2)
  w.busy = false
  await runOnce(base, state, deps)
  assert.equal(w.calls[2], 'set codex gpt-6.3-astra ultra')
  assert.deepEqual(state.moved, {})
})

test('主人手动换过就不再换回', async () => {
  const { w, deps, state } = world()
  await runOnce(base, state, deps)
  w.chats = []
  w.bot.agent = 'grok'
  w.now += 101 * HOUR
  await runOnce(base, state, deps)
  assert.equal(w.calls.length, 2)
})

test('预览和关闭开关时什么都不做，但说得出会怎么换', async () => {
  const { w, deps, state } = world()
  assert.deepEqual(await runOnce(base, state, deps, true), ['博客「聊天0」：Codex → Claude'])
  await runOnce({ ...base, enabled: false }, state, deps)
  await runOnce({ ...base, bots: ['别的'] }, state, deps)
  assert.deepEqual(w.calls, [])
  assert.ok(COOLDOWN > GRACE)
})

test('读额度：取最满的窗口，过期窗口算 0，多账号看最近在用的', () => {
  const s = T / 1000
  const series = {
    'local|claude|a|session': { points: [[s - 50, 80, s - 10]] },
    'local|claude|a|weekly': { points: [[s - 40, 23, s + 999]] },
    'local|claude|b|weekly': { points: [[s - 9000, 99, s + 999]] }
  } as Parameters<typeof usedFrom>[0]
  assert.equal(usedFrom(series, 'claude', T), 23)
  assert.equal(usedFrom(series, 'codex', T), null)
})

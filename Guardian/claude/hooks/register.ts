import type { EngineInterface, Register } from 'claude-code'
import { command, matchDevice, parse, type Ask } from './phrases'
import { NOTHING, blocked, pcLocked, who, type Device, type Env, type Known, type Offline, type Who } from './rules'

// Claude Lockdown inside Claude Code. Contract: docs/Guardian/lockdown.md
// It asks the worker only when someone submits something; it never polls.

const WORKER = 'https://taskhub-reminders.av1.workers.dev/lockdown/'
const PAGE = 'https://anthonyn99.github.io/A1/lockdown.html'
const TOOL = 'mcp__lockdown__lockdown'

type Ctx = { dir: string; pass: string; env: Env; id: string | null }
type View = { known: Known; off: Offline | null; live: boolean }

// When a phone or web command was last let through: the swap it starts (/clear, /resume) names no sender.
let remoteCommandAt = 0

/* ── This machine ───────────────────────────────────────────────────────── */
async function readJson<T>($: EngineInterface, path: string): Promise<T | null> {
  for (let i = 0; ; i++) {
    let text: string
    try { text = await $.fs.read(path) } catch { return null }
    // Another session can be half way through writing it.
    try { return JSON.parse(text) as T } catch { if (i === 4) throw new Error('unreadable ' + path) }
    await $.clock.sleep(40)
  }
}
async function environment($: EngineInterface): Promise<Env> {
  const [entry, nested, child, remote] = await Promise.all([$.env.get('CLAUDE_CODE_ENTRYPOINT'), $.env.get('CLAUDECODE'), $.env.get('CLAUDE_CODE_CHILD_SESSION'), $.env.get('CLAUDE_CODE_REMOTE')])
  return { entry: entry ?? undefined, nested: nested ?? undefined, child: child ?? undefined, cloud: remote === 'true' || remote === '1' }
}
// Null on a machine that is not Tony's: no pass, nothing to do.
async function context($: EngineInterface, env: Env): Promise<Ctx | null> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (!home) return null
  const dir = home.replace(/\\/g, '/') + '/.a1/'
  let pass = ((await $.env.get('A1_PASS')) ?? '').trim()
  if (!pass) { try { pass = (await $.fs.read(dir + 'pc-pass')).trim() } catch { return null } }
  try {
    const p = JSON.parse(atob(pass.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    if (p.o !== 'tony') return null
  } catch { return null }
  if (env.cloud) return { dir, pass, env, id: null }
  let dev = await readJson<{ id: string }>($, dir + 'lockdown-device.json')
  if (!dev) {
    dev = { id: 'pc-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('') }
    await $.fs.write(dir + 'lockdown-device.json', JSON.stringify(dev))
  }
  return { dir, pass, env, id: dev.id }
}

/* ── The worker, then what it last said ─────────────────────────────────── */
type Reply = { ok: boolean; error?: string; locked?: string; devices?: any[]; [k: string]: any }
// Null when it gave no usable answer: no connection, a timeout, a server error, a missing route, a refused pass.
async function call($: EngineInterface, c: Ctx, path: string, body?: unknown): Promise<Reply | null> {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await $.http.fetch(WORKER + path, {
        method: body ? 'POST' : 'GET', timeoutMs: 4000,
        headers: { 'X-A1-Pass': c.pass, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const d = JSON.parse(r.text)
      if (r.status === 200 && typeof d?.ok === 'boolean') return d
    } catch {}
  }
  return null
}
async function remembered($: EngineInterface, c: Ctx): Promise<{ known: Known; off: Offline | null }> {
  return {
    known: (await readJson<Known>($, c.dir + 'lockdown.json')) ?? NOTHING,
    off: c.id ? await readJson<Offline>($, c.dir + 'lockdown-offline.json') : null,
  }
}
async function save($: EngineInterface, c: Ctx, before: Known, after: Known): Promise<void> {
  if (JSON.stringify(before) !== JSON.stringify(after)) await $.fs.write(c.dir + 'lockdown.json', JSON.stringify(after))
}
async function look($: EngineInterface, c: Ctx): Promise<View> {
  const { known, off } = await remembered($, c)
  const state = () => call($, c, 'state' + (c.id ? '?device=' + c.id : ''))
  let s = await state()
  if (!s?.ok) return { known, off, live: false }
  const mine = (r: Reply) => r.devices?.find((x: Device) => x.id === c.id) as Device | undefined
  if (c.id && !mine(s)) {
    const name = (await $.env.get('COMPUTERNAME')) || 'This PC'
    const e = await call($, c, 'enroll', { id: c.id, name })
    if (!e?.ok) return { known, off, live: false }
    s = await state()
    if (!s?.ok) return { known, off, live: false }
  }
  // Locked here while the worker was down, and not unlocked since: tell it now.
  if (c.id && known.pending && pcLocked({ ...NOTHING, pending: known.pending }, off) && s.hasPasscode) {
    const l = await call($, c, 'lock', { device: c.id, by: 'this PC, offline' })
    s = l?.ok ? await state() : null
    if (!s?.ok) return { known, off, live: false }
  }
  const me = mine(s)
  const next: Known = {
    name: me?.name ?? '', v: me?.v ?? 0, remote: !!s.remote?.locked, hasPasscode: !!s.hasPasscode,
    devices: (s.devices ?? []) as Device[], verifier: s.verifier ?? null, ...(known.noted ? { noted: known.noted } : {}),
  }
  // Unlocked here while it was down: the page shows it. This unlocks nothing there.
  if (c.id && off && off.at !== known.noted && pcLocked(next, null) && !pcLocked(next, off)) {
    if ((await call($, c, 'offline-note', { device: c.id, v: off.v, at: off.at }))?.ok) next.noted = off.at
  }
  await save($, c, known, next)
  return { known: next, off, live: true }
}

/* ── Doing it ───────────────────────────────────────────────────────────── */
const OS_LOCK = ['rundll32.exe', 'user32.dll,LockWorkStation']
async function lockScreen($: EngineInterface): Promise<void> {
  try { await $.process.run(OS_LOCK, { timeoutMs: 8000 }) } catch {}
}
async function openPage($: EngineInterface, url: string): Promise<boolean> {
  try { return (await $.process.run(['rundll32.exe', 'url.dll,FileProtocolHandler', url], { timeoutMs: 8000 })).exitCode === 0 } catch { return false }
}
const list = (d: readonly { name: string }[]) => d.map(x => x.name).join(', ') || 'none yet'

function statusText(view: View, c: Ctx): string {
  const { known: k, off, live } = view
  const rows = k.devices.map(x => {
    const own = x.id === c.id
    const locked = own ? pcLocked(k, off) : x.locked && !x.offlineAt
    return `${x.name}${own ? ' (this PC)' : ''}: ${locked ? 'locked' : x.locked ? 'unlocked offline' : 'unlocked'}`
  })
  rows.push(`Phone + web: ${k.remote ? 'locked' : 'unlocked'}`)
  return (live ? '' : 'The lock server can\'t be reached. Last known:\n') + rows.join('\n')
}

async function lock($: EngineInterface, c: Ctx, w: Who, view: View, target: 'this' | 'all' | Device): Promise<string> {
  const { known: k, live } = view
  const id = target === 'all' ? 'all' : target === 'this' ? c.id : target.id
  if (!id) return 'This is a cloud session, so there is no PC here to lock. Name one (' + list(k.devices) + '), or say "lock down everything".'
  const mine = id === 'all' ? !!c.id : id === c.id
  const open = w === 'remote' ? 'Unlock: ' + PAGE : 'To unlock, type "unlock".'
  if (live) {
    const r = await call($, c, 'lock', { device: id, by: w === 'remote' ? 'phone or web' : k.name || 'a PC' })
    if (r?.ok) {
      await look($, c)
      if (mine) await lockScreen($)
      if (id === 'all') return 'Everything is locked: every PC, plus phone and web. Running work continues. ' + open
      return `${r.locked} is locked. Running work continues, and your phone still works. ${open}`
    }
    if (r?.error === 'no-passcode') return 'Set the Lockdown passcode first: ' + PAGE
    if (r) return 'That didn\'t lock. The devices are: ' + list(k.devices) + '.'
  }
  // The worker is down: this PC can still lock itself, if it can be unlocked again.
  if (!mine) return 'The lock server can\'t be reached, so nothing was locked. Try again in a moment.'
  if (!k.verifier) return 'The lock server can\'t be reached, and this PC has no saved passcode check yet, so nothing was locked.'
  const now = (await remembered($, c)).known
  await save($, c, now, { ...now, pending: await $.clock.now() })
  await lockScreen($)
  return 'This PC is locked' + (id === 'all' ? '. The lock server can\'t be reached, so your other devices were NOT locked.' : '. The lock server can\'t be reached; it will be told when it is back.') + ' Running work continues. ' + (w === 'remote' ? '' : open)
}

async function unlock($: EngineInterface, c: Ctx, w: Who, view: View, target: 'this' | 'all' | 'remote' | Device): Promise<string> {
  const { known: k, off, live } = view
  let id = target === 'this' ? c.id ?? 'remote' : typeof target === 'string' ? target : target.id
  // "unlock" from the phone means the phone, when that is what is locked.
  if (target === 'this' && w === 'remote' && k.remote) id = 'remote'
  const mine = id === c.id
  const closed = id === 'all' ? k.remote || pcLocked(k, off) || k.devices.some(x => x.locked)
    : id === 'remote' ? k.remote : mine ? pcLocked(k, off) : !!k.devices.find(x => x.id === id)?.locked
  if (!closed) return (id === 'all' ? 'Nothing is locked' : id === 'remote' ? 'Phone and web aren\'t locked' : mine ? 'This PC isn\'t locked' : (target as Device).name + ' isn\'t locked') + (live ? '.' : ', as far as this PC knows. The lock server can\'t be reached.')
  const url = PAGE + '#unlock=' + id
  if (live) {
    if (w === 'here' && (await openPage($, url))) return 'Enter the passcode on the page that just opened, then carry on here.'
    return 'Unlock here: ' + url
  }
  if (w !== 'here' || !pcLocked(k, off) || !(mine || id === 'all')) return 'The lock server can\'t be reached. Only a locked PC itself can unlock right now, by typing "unlock" on it.'
  if (!k.verifier) return 'The lock server can\'t be reached, and this PC has no saved passcode check. It unlocks when the connection is back.'
  const why = await offlineCard($)
  return why ?? 'The lock server can\'t be reached, so this PC checks the passcode itself. Enter it on the page that just opened. It frees this PC only.'
}
// Null once the card is opening, else why it could not.
async function offlineCard($: EngineInterface): Promise<string | null> {
  try {
    const r = await $.process.run(['node', $.plugin.root + '/offline-unlock.mjs'], { timeoutMs: 15000 })
    if (r.exitCode === 0) return null
  } catch {}
  return 'The offline unlock could not start on this PC. It unlocks when the connection is back.'
}

// Null when the words name no device here: then they are for Claude.
async function act($: EngineInterface, c: Ctx, w: Who, view: View, ask: Ask): Promise<string | null> {
  if (ask.do === 'status') return statusText(view, c)
  if (ask.do === 'open') return w === 'here' && (await openPage($, PAGE)) ? 'The Lockdown page is open.' : 'Lockdown: ' + PAGE
  let t = ask.target
  if (typeof t === 'object') {
    const d = matchDevice(view.known.devices, t.name)
    if (!d) return null
    return ask.do === 'lock' ? lock($, c, w, view, d) : unlock($, c, w, view, d)
  }
  if (ask.do === 'unlock') return unlock($, c, w, view, t)
  if (t === 'remote') return 'Phone and web lock together with everything else. Say "lock down everything".'
  return lock($, c, w, view, t)
}

function refusal(w: Who, live = true): string {
  return w === 'remote'
    ? `Phone and web are locked down. Running work continues. Unlock: ${PAGE}#unlock=remote`
    : 'This PC is locked down. Running work continues. Type "unlock" to open it with the passcode.' + (live ? '' : ' (The lock server can\'t be reached; that still works.)')
}

/* ── The guards. Each one's .catch refuses while the last known state is
      locked, so a fault here neither opens a locked PC nor blocks a free one. ── */
async function refuses($: EngineInterface, w: Who, env: Env): Promise<string | null> {
  if (w === 'work') return null
  const c = await context($, env)
  if (!c) return null
  const view = await look($, c)
  return blocked(w, view.known, view.off) ? refusal(w, view.live) : null
}
async function afterFault($: EngineInterface, kind: string, isMeta?: boolean): Promise<string | null> {
  let w: Who = 'here'
  try {
    const env = await environment($)
    w = who(kind, env, isMeta)
    if (w === 'work') return null
    const c = await context($, env)
    if (!c) return null
    const { known, off } = await remembered($, c)
    return blocked(w, known, off) ? refusal(w) : null
  } catch {
    return 'Lockdown can\'t read its state on this PC, so it is holding input. Try again; if it stays, open ' + PAGE
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const env = await environment($)
    if (env.entry !== 'sdk-cli' && (await context($, env))) {
      await $.command.register({ name: 'lockdown', description: 'Lock this PC for new Claude input (running work continues)', argumentHint: '[device | status | open]', immediate: true })
      await $.command.register({ name: 'lockdownall', description: 'Lock every PC, plus phone and web', aliases: ['lockall'], immediate: true })
      await $.command.register({ name: 'unlockdown', description: 'Unlock this PC with the passcode', argumentHint: '[device]', aliases: ['unlock'], immediate: true })
      await $.command.register({ name: 'unlockall', description: 'Unlock every device with the passcode', immediate: true })
      await $.tool.register({
        name: 'lockdown', title: 'Lockdown', isConcurrencySafe: true,
        description: 'Claude Lockdown: blocks new input for Claude Code on the user\'s devices while running work continues. Use it only when the user asks to lock down a PC or all devices, or asks what is locked. If it is unclear which device they mean, ask. It cannot unlock: for that the user types "unlock" or uses the page that open_page gives. Never ask for the passcode.',
        inputSchema: { type: 'object', properties: {
          action: { type: 'string', enum: ['lock', 'status', 'open_page'] },
          device: { type: 'string', description: 'For lock: "this" (the PC this session runs on), "all", or a device name from status.' },
        }, required: ['action'], additionalProperties: false },
      })
    }
    return next(e)
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as { action?: string; device?: string }
    const c = await context($, await environment($))
    if (!c) return { result: 'Lockdown is not set up on this machine.' }
    if (input.action === 'open_page') return { result: PAGE }
    const view = await look($, c)
    if (input.action !== 'lock') return { result: statusText(view, c) }
    const ask = command('lockdown', input.device || '')
    const t = ask && ask.do === 'lock' ? ask.target : null
    const named = input.device && t && typeof t === 'object' ? t : null
    if (!input.device || !t) return { result: 'Nothing was locked. Say which: "this", "all", or one of: ' + list(view.known.devices) + '.' }
    return { result: (await act($, c, 'here', view, { do: 'lock', target: named ?? t })) ?? `Nothing was locked: no single device matches "${input.device}". The devices are: ${list(view.known.devices)}.` }
  })

  on('prompt.submit', async ($, e, next) => {
    const env = await environment($), w = who(e.origin.kind, env, e.isMeta)
    if (w === 'work') return next(e)
    const c = await context($, env)
    if (!c) return next(e)
    const ask = e.command ? null : parse(e.text), view = await look($, c)
    const said = ask && (await act($, c, w, view, ask))
    if (said) return { drop: said }
    return blocked(w, view.known, view.off) ? { drop: refusal(w, view.live) } : next(e)
  }).catch(async ($, e, next) => {
    if (next.called) return next(e)
    const no = await afterFault($, e.origin.kind, e.isMeta)
    return no ? { drop: no } : next(e)
  })

  on('command.run', async ($, e, next) => {
    const env = await environment($), w = who(e.origin.kind, env), ask = command(e.command, e.args)
    if (w === 'work' && !ask) return next(e)
    const c = await context($, env)
    if (!c) return next(e)
    const view = await look($, c)
    if (ask) return { text: (await act($, c, w, view, ask)) ?? 'No single device matches that. The devices are: ' + list(view.known.devices) + '.' }
    if (blocked(w, view.known, view.off)) return { text: refusal(w, view.live) }
    if (w === 'remote') remoteCommandAt = await $.clock.now()
    return next(e)
  }).catch(async ($, e, next) => {
    if (next.called) return next(e)
    const no = await afterFault($, e.origin.kind)
    return no ? { text: no } : next(e)
  })

  on('config.set', async ($, e, next) => {
    const env = await environment($), no = await refuses($, who(e.origin.kind, env), env)
    return no ? { deny: no } : next(e)
  }).catch(async ($, e, next) => {
    if (next.called) return next(e)
    const no = await afterFault($, e.origin.kind)
    return no ? { deny: no } : next(e)
  })

  on('session.load', async ($, e, next) => {
    if ((await $.clock.now()) - remoteCommandAt < 15000) return next(e)
    const env = await environment($), no = await refuses($, env.cloud ? 'remote' : 'here', env)
    return no ? { skip: no } : next(e)
  }).catch(async ($, e, next) => {
    if (next.called) return next(e)
    const no = await afterFault($, 'composer')
    return no ? { skip: no } : next(e)
  })
}

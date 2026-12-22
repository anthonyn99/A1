import { expect, test } from 'claude-code/testing'

// Every row of the rules table (docs/Guardian/lockdown.md), online and with the
// worker down. Run: claude plugin test Guardian/claude

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '')
const PASS = 'a1p.' + b64({ o: 'tony', k: 'pc' }) + '.sig'
const PC = 'pc-000000000001', LAP = 'pc-000000000002'
const CHECK = { hash: 'aGFzaA==', salt: 'c2FsdA==', iter: 100000 }

type World = {
  env: Record<string, string>; files: Record<string, string>; down: false | 'none' | 'error' | 'missing' | 'refused'
  hasPasscode: boolean; lk: Record<string, number>; all: number; un: Record<string, number>; rem: number
  calls: string[]; runs: string[]; now: number; entered: string[]; tools: string[]
}
// Off Windows the engine takes 'C:/...' for a relative path and puts its own folder in front: drop that.
const at = (p: unknown) => String(p).replace(/\\/g, '/').replace(/^.*\/(?=[A-Za-z]:\/)/, '')
// The engine beneath the plugin: files, the network (a small stand-in worker), programs, the clock.
function world(on: any, over: Partial<World> = {}): World {
  const w: World = {
    env: { USERPROFILE: 'C:\\Users\\t', COMPUTERNAME: 'HOME-PC', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' },
    files: { 'C:/Users/t/.a1/pc-pass': PASS, 'C:/Users/t/.a1/lockdown-device.json': JSON.stringify({ id: PC }) },
    down: false, hasPasscode: true, lk: {}, all: 0, un: {}, rem: 0, calls: [], runs: [], now: 1000, entered: [], tools: [], ...over,
  }
  const names: Record<string, string> = { [PC]: 'HOME-PC', [LAP]: 'Laptop' }
  const enrolled = new Set([LAP, ...(w.files['C:/Users/t/.a1/lockdown-device.json'] ? [PC] : [])])
  const v = (id: string) => Math.max(w.lk[id] ?? 0, w.all > (w.un[id] ?? 0) ? w.all : 0)
  const state = () => ({ ok: true, hasPasscode: w.hasPasscode, all: { on: w.all > 0, v: w.all }, remote: { locked: w.all > w.rem }, verifier: w.hasPasscode ? CHECK : undefined,
    devices: [...enrolled].map(id => ({ id, name: names[id] ?? 'new', locked: v(id) > 0, v: v(id), offlineAt: null })) })
  on('env.get', (_: any, e: any) => ({ value: w.env[e.name] ?? undefined }))
  on('fs.read', (_: any, e: any) => { const t = w.files[at(e.path)]; if (t === undefined) throw new Error('ENOENT'); return { value: t } })
  on('fs.write', (_: any, e: any) => { w.files[at(e.path)] = e.text; return { value: undefined } })
  on('clock.now', () => ({ value: w.now }))
  on('clock.sleep', () => ({ value: undefined }))
  on('process.run', (_: any, e: any) => { w.runs.push(e.argv.join(' ')); return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('http.fetch', (_: any, e: any) => {
    const path = e.url.split('/lockdown/')[1] as string, body = e.init?.body ? JSON.parse(e.init.body) : {}
    w.calls.push(path.split('?')[0]!)
    const say = (b: unknown, status = 200) => ({ value: { status, ok: status === 200, headers: {}, text: typeof b === 'string' ? b : JSON.stringify(b) } })
    if (w.down === 'none') throw new Error('ENOTFOUND')
    if (w.down === 'error') return say('<html>bad gateway</html>', 502)
    if (w.down === 'missing') return say({ ok: false, error: 'not found' }, 404)
    if (w.down === 'refused') return say({ ok: false, error: 'pass-required' }, 401)
    if (path.startsWith('state')) return say(state())
    if (path === 'enroll') { enrolled.add(body.id); names[body.id] = body.name; return say({ ok: true }) }
    if (path === 'lock') {
      if (!w.hasPasscode) return say({ ok: false, error: 'no-passcode' })
      const n = Math.max(w.now, w.all + 1, ...Object.values(w.lk).map(x => x + 1))
      if (body.device === 'all') w.all = n; else w.lk[body.device] = n
      return say({ ...state(), locked: names[body.device] ?? 'everything' })
    }
    return say({ ok: true })
  })
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }))
  on('tool.register', (_: any, e: any) => { w.tools.push(e.name); return { value: { tool: 'mcp__lockdown__' + e.name } } })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => { w.entered.push(e.text); return { text: e.text } })
  on('command.run', (_: any, e: any) => { w.entered.push('/' + e.command); return { text: 'ran' } })
  on('config.set', (_: any, e: any) => ({ value: e.value }))
  // The kit lets no test play a swap that happened; 'through' says the call got past the plugin.
  on('session.load', () => ({ skip: 'through' }))
  return w
}
const say = ($: any, text: string, kind = 'composer', extra: object = {}) => $.prompt.submit({ text, wait: false, origin: { kind }, ...extra })
const known = (w: World) => JSON.parse(w.files['C:/Users/t/.a1/lockdown.json'] ?? 'null')
const offline = (w: World, at = w.now) => { w.files['C:/Users/t/.a1/lockdown-offline.json'] = JSON.stringify({ v: known(w)?.v ?? 0, at }) }
const WORK = ['sdk', 'task-notification', 'scheduled-trigger', 'peer', 'peer-send-message', 'coordinator', 'observer', 'plugin', 'auto-continuation']

test('unlocked: everything goes through', async ($, on) => {
  const w = world(on)
  for (const k of ['composer', 'bridge', ...WORK]) expect((await say($, 'fix the header', k)).drop).toBeUndefined()
  expect(w.entered.length).toBe(WORK.length + 2)
})

test('lock down this device: typed input is refused, the phone and running work are not', async ($, on) => {
  const w = world(on)
  const r = await say($, 'lock down my pc')
  expect(r.drop).toMatch(/HOME-PC is locked/)
  expect(w.runs).toEqual(['rundll32.exe user32.dll,LockWorkStation'])
  expect(known(w).screen).toBe(known(w).v)
  expect((await say($, 'fix the header')).drop).toMatch(/locked down/)
  expect((await say($, 'fix the header', 'unclassified')).drop).toMatch(/locked down/)
  for (const k of ['bridge', ...WORK]) {
    w.env.CLAUDECODE = k === 'sdk' ? '1' : ''
    expect((await say($, 'go on', k)).drop).toBeUndefined()
  }
  expect((await say($, 'notice', 'unclassified', { isMeta: true })).drop).toBeUndefined()
})

test('a box an app labels sdk counts as typed; a headless run does not', async ($, on) => {
  const w = world(on, { lk: { [PC]: 5 } })
  expect((await say($, 'hello', 'sdk')).drop).toMatch(/locked down/)
  w.env.CLAUDE_CODE_ENTRYPOINT = 'sdk-cli'
  const n = w.calls.length
  expect((await say($, 'hello', 'sdk')).drop).toBeUndefined()
  expect(w.calls.length).toBe(n)
})

test('lock down everything: the phone is refused too, running work is not', async ($, on) => {
  const w = world(on)
  expect((await say($, 'lock down everything', 'bridge')).drop).toMatch(/Everything is locked/)
  expect(w.runs.length).toBe(1)
  expect((await say($, 'fix it')).drop).toMatch(/Type "unlock"/)
  expect((await say($, 'fix it', 'bridge')).drop).toMatch(/#unlock=remote/)
  for (const k of ['channel', 'slack-ping', 'projects-relay']) expect((await say($, 'fix it', k)).drop).toMatch(/Phone and web/)
  w.env.CLAUDECODE = '1'
  for (const k of WORK) expect((await say($, 'go on', k)).drop).toBeUndefined()
  w.un[PC] = w.all
  expect((await say($, 'fix it')).drop).toBeUndefined()
  expect((await say($, 'fix it', 'bridge')).drop).toMatch(/Phone and web/)
})

test('commands, settings and /clear are refused on a locked PC, and pass from the phone', async ($, on) => {
  const w = world(on, { lk: { [PC]: 5 } })
  const P = { presentation: { columns: 80, isFullscreen: false } } as any
  expect((await $.command.run({ command: 'plugin', args: '', origin: { kind: 'composer' }, ...P } as any)).text).toMatch(/locked down/)
  expect((await $.config.set({ key: 'theme', value: 'dark', origin: { kind: 'composer' } } as any)).deny).toMatch(/locked down/)
  expect((await $.session.load({ messages: [] })).skip).toMatch(/locked down/)
  expect(w.entered).toEqual([])
  expect((await $.command.run({ command: 'clear', args: '', origin: { kind: 'bridge' }, ...P } as any)).text).toBe('ran')
  expect((await $.session.load({ messages: [] })).skip).toBe('through')
  w.now += 20000
  expect((await $.session.load({ messages: [] })).skip).toMatch(/locked down/)
})

test('shortcuts work as commands and as text from the phone', async ($, on) => {
  const w = world(on)
  const P = { presentation: { columns: 80, isFullscreen: false } } as any
  expect((await $.command.run({ command: 'lockdown', args: 'laptop', origin: { kind: 'composer' }, ...P } as any)).text).toMatch(/Laptop is locked/)
  expect(w.runs).toEqual([])
  expect((await say($, '/lockdown', 'bridge')).drop).toMatch(/HOME-PC is locked/)
  expect((await say($, 'what\'s locked?')).drop).toMatch(/HOME-PC \(this PC\): locked\nPhone \+ web: unlocked/)
  expect((await $.command.run({ command: 'lockdown', args: 'the boat', origin: { kind: 'composer' }, ...P } as any)).text).toMatch(/No single device/)
})

test('unlock opens the page on the PC and sends a link to the phone', async ($, on) => {
  const w = world(on, { lk: { [PC]: 5 } })
  expect((await say($, 'unlock')).drop).toMatch(/page that just opened/)
  expect(w.runs[0]).toMatch(new RegExp('FileProtocolHandler https://anthonyn99.github.io/A1/lockdown.html#unlock=' + PC))
  expect((await say($, 'unlock my pc', 'bridge')).drop).toMatch(new RegExp('#unlock=' + PC))
  w.all = 9
  expect((await say($, 'unlock', 'bridge')).drop).toMatch(/#unlock=remote/)
  expect((await say($, 'unlock everything')).drop).toMatch(/page that just opened/)
  w.lk = {}; w.un[PC] = 9
  expect((await say($, 'unlock')).drop).toMatch(/isn't locked/)
})

test('ordinary work and unknown names go to Claude', async ($, on) => {
  const w = world(on)
  for (const t of ['lock down the API routes', 'lock the tables', 'unlock the achievements']) expect((await say($, t)).drop).toBeUndefined()
  expect(w.entered.length).toBe(3)
})

test('no passcode yet: nothing locks, and it says where to set one', async ($, on) => {
  const w = world(on, { hasPasscode: false })
  expect((await say($, 'lock down my pc')).drop).toMatch(/Set the Lockdown passcode first/)
  expect((await say($, 'go on')).drop).toBeUndefined()
  expect(w.runs).toEqual([])
})

for (const down of ['none', 'error', 'missing', 'refused'] as const) {
  test(`worker down (${down}): a locked PC stays locked, a free one stays free`, async ($, on) => {
    const w = world(on, { lk: { [PC]: 5 } })
    expect((await say($, 'go')).drop).toMatch(/locked down/)
    w.down = down
    expect((await say($, 'go')).drop).toMatch(/still works/)
    expect((await say($, 'unlock')).drop).toMatch(/checks the passcode itself/)
    expect(w.runs.at(-1)).toMatch(/^node .*offline-unlock\.mjs$/)
    offline(w)
    expect((await say($, 'go')).drop).toBeUndefined()
    // Back up: the same lock does not return, and the page is told once.
    w.down = false
    expect((await say($, 'go')).drop).toBeUndefined()
    expect((await say($, 'go')).drop).toBeUndefined()
    expect(w.calls.filter(c => c === 'offline-note').length).toBe(1)
    w.lk[PC] = 50
    expect((await say($, 'go')).drop).toMatch(/locked down/)
  })
}

test('worker down, nothing locked: input passes', async ($, on) => {
  const w = world(on)
  await say($, 'go')
  w.down = 'none'
  expect((await say($, 'go')).drop).toBeUndefined()
  expect((await say($, 'unlock')).drop).toMatch(/isn't locked, as far as/)
})

test('the offline unlock is never offered while the worker answers, or for another device or the phone', async ($, on) => {
  const w = world(on, { all: 5 })
  await say($, 'unlock')
  expect(w.runs.some(r => r.startsWith('node'))).toBe(false)
  w.down = 'none'
  for (const [t, k] of [['unlock laptop', 'composer'], ['unlock', 'bridge'], ['unlock phone', 'composer']] as const) expect((await say($, t, k)).drop).toMatch(/can't be reached/)
  expect(w.runs.some(r => r.startsWith('node'))).toBe(false)
  offline(w)
  expect((await say($, 'go')).drop).toBeUndefined()
  expect((await say($, 'go', 'bridge')).drop).toMatch(/Phone and web/)
})

test('locking during an outage holds here and is sent later', async ($, on) => {
  const w = world(on)
  await say($, 'go'); w.down = 'none'
  expect((await say($, 'lock down everything')).drop).toMatch(/NOT locked/)
  expect((await say($, 'go')).drop).toMatch(/locked down/)
  expect((await say($, 'lock the laptop')).drop).toMatch(/nothing was locked/)
  w.down = false; w.now = 2000
  expect((await say($, 'go')).drop).toMatch(/locked down/)
  expect(w.lk[PC]).toBe(2000)
  expect(known(w).pending).toBeUndefined()
  expect(known(w).screen).toBe(2000)
})

test('locked then unlocked during one outage: nothing is sent', async ($, on) => {
  const w = world(on)
  await say($, 'go'); w.down = 'none'
  await say($, 'lock down my pc'); w.now = 1500; offline(w)
  expect((await say($, 'go')).drop).toBeUndefined()
  w.down = false
  expect((await say($, 'go')).drop).toBeUndefined()
  expect(w.calls.includes('lock')).toBe(false)
})

test('a PC that never heard a passcode check cannot lock itself offline', async ($, on) => {
  const w = world(on, { down: 'none' })
  expect((await say($, 'lock down my pc')).drop).toMatch(/nothing was locked/)
  expect((await say($, 'go')).drop).toBeUndefined()
})

test('an unreadable state file holds input only while the worker is silent too', async ($, on) => {
  const w = world(on)
  w.files['C:/Users/t/.a1/lockdown.json'] = '{"half'
  expect((await say($, 'go')).drop).toMatch(/can't read its state/)
  expect((await say($, 'go', 'bridge')).drop).toMatch(/can't read its state/)
  expect((await say($, 'go', 'task-notification')).drop).toBeUndefined()
})

test('a new PC enrolls itself once; a machine without Tony\'s pass is left alone', async ($, on) => {
  const w = world(on)
  delete w.files['C:/Users/t/.a1/lockdown-device.json']
  await say($, 'go'); await say($, 'go')
  expect(w.calls.filter(c => c === 'enroll').length).toBe(1)
  w.calls.length = 0
  for (const p of [undefined, 'a1p.' + b64({ o: 'veda', k: 'pc' }) + '.sig', 'junk']) {
    if (p === undefined) delete w.files['C:/Users/t/.a1/pc-pass']; else w.files['C:/Users/t/.a1/pc-pass'] = p
    expect((await say($, 'lock down my pc')).drop).toBeUndefined()
  }
  expect(w.calls).toEqual([])
})

test('a cloud session counts as phone and web', async ($, on) => {
  const w = world(on, { files: {}, env: { HOME: '/root', CLAUDE_CODE_REMOTE: 'true', A1_PASS: PASS } })
  expect((await say($, 'go')).drop).toBeUndefined()
  expect((await say($, 'lock down this device')).drop).toMatch(/no PC here/)
  w.all = 7
  expect((await say($, 'go')).drop).toMatch(/Phone and web/)
  expect((await say($, 'go', 'scheduled-trigger')).drop).toBeUndefined()
  expect(w.calls.includes('enroll')).toBe(false)
})

test('Claude can lock and report, never unlock', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: false })
  expect(w.tools).toEqual(['lockdown'])
  const tool = (i: object) => $.tool.call({ tool: 'mcp__lockdown__lockdown', ...i } as any) as any
  expect((await tool({ action: 'lock' })).result).toMatch(/Nothing was locked/)
  expect((await tool({ action: 'lock', device: 'boat' })).result).toMatch(/Nothing was locked/)
  expect(w.lk).toEqual({})
  expect((await tool({ action: 'lock', device: 'this' })).result).toMatch(/HOME-PC is locked/)
  expect((await tool({ action: 'status' })).result).toMatch(/this PC\): locked/)
  expect((await tool({ action: 'unlock', device: 'this' })).result).toMatch(/this PC\): locked/)
  expect((await say($, 'go')).drop).toMatch(/locked down/)
})

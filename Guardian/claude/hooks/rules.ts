// Who may speak to Claude Code here. Pure: no files, no network.

export type Device = { id: string; name: string; locked: boolean; v: number; offlineAt: number | null }
export type Verifier = { hash: string; salt: string; iter: number }

// What this PC last heard (~/.a1/lockdown.json), written whole in one go so a
// PC that knows it is locked always has the hash to unlock with.
export type Known = {
  name: string
  v: number                     // the newest lock holding this PC, 0 = free
  remote: boolean               // phone + web locked
  hasPasscode: boolean
  devices: Device[]
  verifier: Verifier | null
  pending?: number              // locked here while the worker was down: when. Sent later.
  screen?: number               // the newest lock this plugin locked the Windows screen for (Shield skips it)
  noted?: number                // the offline unlock already reported
}
// An offline unlock (~/.a1/lockdown-offline.json, written by offline-unlock.mjs).
export type Offline = { v: number; at: number }

export const NOTHING: Known = { name: '', v: 0, remote: false, hasPasscode: false, devices: [], verifier: null }

// Locked by a lock this PC has not been unlocked from, here or on the page. An
// offline unlock covers the locks this PC knew of; any newer one still holds.
export function pcLocked(k: Known, off: Offline | null): boolean {
  if (k.pending && !(off && off.at >= k.pending)) return true
  return k.v > 0 && !(off && off.v >= k.v)
}

// 'here' = typed on this machine. 'remote' = phone, web, Duet. 'work' = running
// work and programs, never blocked.
export type Who = 'here' | 'remote' | 'work'
export type Env = { entry?: string; nested?: string; child?: string; cloud: boolean }
const REMOTE = new Set(['bridge', 'channel', 'slack-ping', 'projects-relay'])
export function who(kind: string, env: Env, isMeta?: boolean): Who {
  if (isMeta) return 'work'
  if (REMOTE.has(kind)) return 'remote'
  // A cloud session has no PC: whoever types there is on the web or the phone.
  if (env.cloud) return kind === 'composer' || kind === 'sdk' || kind === 'unclassified' ? 'remote' : 'work'
  // 'unclassified' is a prompt the engine cannot vouch for, so it counts as typed.
  if (kind === 'composer' || kind === 'unclassified') return 'here'
  // An app that labels its own box 'sdk'. A run started from inside a session has the app's entry too, plus CLAUDECODE.
  if (kind === 'sdk' && /^claude-(?:vscode|desktop|jetbrains)/.test(env.entry ?? '') && !env.nested && !env.child) return 'here'
  return 'work'
}
export function blocked(w: Who, k: Known, off: Offline | null): boolean {
  return w === 'here' ? pcLocked(k, off) : w === 'remote' ? k.remote : false
}

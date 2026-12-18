// Plain words → what to do. It answers only when the WHOLE message is the
// request: "lock down the API routes" is ordinary work and gets null.
// Wordings it does not know still reach Claude, which has the lockdown tool.

export type Target = 'this' | 'all' | 'remote' | { name: string }
export type Ask =
  | { do: 'lock' | 'unlock'; target: Target }
  | { do: 'status' | 'open' }

const PC = '(?:pc|computer|machine|device|workstation|system)'
const THIS = new RegExp(`^(?:(?:this|my|the|this here|the current|my current) )?${PC}(?: here)?$`)
const ALL = new RegExp(`^(?:everything|(?:all|every|each)(?: (?:of )?(?:my|the|our))?(?: (?:one|single))?(?: (?:other )?(?:${PC}s?|of them))?)$`)
const REMOTE = /^(?:(?:my|the) )?(?:phone|web|phone (?:and|plus) (?:the )?web|web and phone|mobile)$/
// Said around the request, never part of it.
const POLITE = /^(?:(?:hey|hi|ok|okay|yo|now|please|pls|plz|claude|just|go ahead and|can you|could you|would you|will you|i want to|i want you to|i wanna|i need to|i need you to|i d like to|let s|lets) )+/
const TAIL = /(?: (?:please|pls|plz|now|right now|rn|for me|claude|thanks|thank you|thx|asap|real quick|immediately))+$/

// One slip of the finger: a letter missing, extra, wrong, or two swapped.
function near(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const x = a.slice(i), y = b.slice(i)
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1)
    || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
}
function word(w: string): string {
  if (w.length >= 7 && near(w, 'lockdown')) return 'lockdown'
  if (w.length >= 9 && near(w, 'unlockdown')) return 'unlock'
  if (w.length >= 5 && near(w, 'unlock') && w !== 'unlocked') return 'unlock'
  return w
}
function tidy(text: string): string {
  let s = text.toLowerCase().replace(/['’`]/g, ' ').replace(/[^a-z0-9\s-]+/g, ' ').replace(/[\s-]+/g, ' ').trim()
  s = s.split(' ').map(word).join(' ').replace(/\block (?:down|dwon|donw)\b/g, 'lockdown').replace(/\bun lock(?:down)?\b/g, 'unlock')
  s = (s + ' ').replace(POLITE, '').trim()
  return s.replace(TAIL, '').trim()
}
function target(s: string, fromName: boolean): Target | null {
  if (THIS.test(s)) return 'this'
  if (ALL.test(s)) return 'all'
  if (REMOTE.test(s)) return 'remote'
  return fromName && s && s.split(' ').length <= 5 ? { name: s } : null
}

const SLASH: Record<string, 'lock' | 'unlock'> = { lockdown: 'lock', lockdownall: 'lock', lockall: 'lock', unlockdown: 'unlock', unlock: 'unlock', unlockall: 'unlock' }
export function command(name: string, args: string): Ask | null {
  const act = SLASH[name]
  if (!act) return null
  const a = tidy(args)
  if (name.endsWith('all')) return { do: act, target: 'all' }
  if (!a) return { do: act, target: 'this' }
  if (act === 'lock' && /^(?:status|list|show)$/.test(a)) return { do: 'status' }
  if (act === 'lock' && /^(?:open|page|settings)$/.test(a)) return { do: 'open' }
  return { do: act, target: target(a, true) ?? 'this' }
}

export function parse(text: string): Ask | null {
  if (text.length > 90 || /\n/.test(text.trim())) return null
  const slash = /^\s*\/([a-z]+)(?:\s+(.*))?$/i.exec(text)
  if (slash) return command(slash[1].toLowerCase(), slash[2] ?? '')
  const s = tidy(text)
  if (!s) return null

  if (/^(?:(?:show|check|get|see|what s|whats|what is) (?:me )?(?:the )?(?:lockdown|lock) status|(?:lockdown|lock) status|status of (?:the )?lockdown|(?:what|what s|whats|what is|who s|which ones are|is anything|is everything) (?:is )?(?:locked|lockdown)(?: down)?|(?:what|which)(?: of my)? (?:devices|computers|pcs) are (?:locked|lockdown)(?: down)?|are (?:my|all my|the) (?:devices|computers|pcs) (?:locked|lockdown)(?: down)?|is (?:this|my) (?:pc|computer|machine|device) (?:locked|lockdown)(?: down)?)$/.test(s)) return { do: 'status' }
  if (/^(?:(?:open|show|show me|go to|bring up|pull up) (?:the |my )?lockdown(?: page| settings)?|lockdown (?:page|settings))$/.test(s)) return { do: 'open' }

  // Off lockdown
  let m = /^(?:take|get|bring|let) (.+?) (?:off|out of|off of|from) (?:the )?lockdown$/.exec(s)
  if (m) return ask('unlock', target(m[1], true))
  if (/^(?:turn off|disable|end|stop|exit|leave|lift|undo|remove|cancel|get out of|get off) (?:the )?lockdown(?: mode)?$|^(?:turn )?(?:the )?lockdown(?: mode)? off$/.test(s)) return { do: 'unlock', target: 'this' }
  m = /^unlock(?: (.+))?$/.exec(s)
  if (m) return m[1] ? ask('unlock', target(m[1].replace(/ down$/, ''), true)) : { do: 'unlock', target: 'this' }

  // On lockdown
  if (/^(?:(?:go into|go on|enter|start|begin|initiate|activate|enable|turn on|engage) )?(?:the )?(?:full )?lockdown(?: mode)?(?: on)?$/.test(s)) return { do: 'lock', target: 'this' }
  m = /^(?:put|set|place|get) (.+?) (?:on|in|into|under) (?:a |full )?lockdown(?: mode)?$/.exec(s)
  if (m) return ask('lock', target(m[1], true))
  m = /^(?:lockdown|lock(?: up)?) (.+?)(?: down)?$/.exec(s)
  if (m) return ask('lock', target(m[1], true))
  return null
}
function ask(act: 'lock' | 'unlock', t: Target | null): Ask | null {
  return t ? { do: act, target: t } : null
}

// "home pc" → the one device it names; null when none or more than one fits.
// The same matching as the worker's (workers/taskhub-reminders/lockdown.js;
// tests/lockdown-phrases.test.mjs holds them together).
const FILLER = new Set(['my', 'the', 'this', 'a', 'pc', 'computer', 'machine', 'device', 'windows'])
export function matchDevice<D extends { name: string }>(devices: readonly D[], name: string): D | null {
  const words = (s: string) => s.toLowerCase().replace(/['’]s\b/g, '').split(/[^a-z0-9]+/).filter(Boolean)
  const want = words(name).filter(w => !['my', 'the'].includes(w))
  if (!want.length) return null
  const exact = devices.filter(x => words(x.name).join(' ') === want.join(' '))
  if (exact.length === 1) return exact[0]
  const key = want.filter(w => !FILLER.has(w))
  if (!key.length) return null
  const some = devices.filter(x => { const n = words(x.name); return key.every(w => n.includes(w)) })
  return some.length === 1 ? some[0] : null
}

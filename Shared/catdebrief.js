/* catdebrief.js — the debrief of TradeHub Catalysts events.
 *
 * Every earnings and macro event TradeHub Catalysts publishes shows up on both
 * TaskHubs (dashboards/market_calendar). Ten minutes after a macro release has
 * come out (an earnings report: the moment it is out), its card grows a ▶
 * button that debriefs THAT event.
 *
 * WHERE IT RUNS is each profile's `engine` (Batch 17, 2026-12-18; A1-Priv
 * docs/TradeHub/analysis-refine.md):
 *   orca  Tony's. Several units answer in Orca, in the background; the debrief
 *         is read in TradeHub, in Catalysts. Every Med or High macro card and
 *         every earnings card is also debriefed by itself AUTO_MIN minutes
 *         after it is out (plan). debriefruns.js is TaskHub's client.
 *   magi  Veda's. MAGI opens (or the tab already open comes forward) and
 *         convenes the debrief in her profile.
 *
 * ONE FILE, TWO READERS. index.html draws the button and launches; TradeHub's
 * Catalysts tab edits the settings. Both load this file unpinned from
 * GitHub Pages, so the defaults, the prompt filler and the timing rules
 * cannot drift between the page that shows a button and the page that
 * configures it.
 *
 * SETTINGS live in their own doc, dashboards/catalyst_debrief, never inside
 * dashboards/market_calendar: TradeHub rewrites that doc whole on every
 * publish, so anything else stored there would be wiped by the next build.
 *   { tony:{units:[...], engine, auto}, veda:{units:[...], engine, auto},
 *     templates:{earnings:"...", macro:"...", group:"..."},
 *     defaults:{earnings:"...", macro:"...", group:"..."}, groupMin, savedAt }
 * `defaults` is a template Tony set as his own default ("Set as default",
 * 2026-10-14): a blank template falls back to it, and a blank default to the
 * built-in TEMPLATES.
 * TradeHub is the only writer; index.html only listens.
 *
 * GROUPED RELEASES (2026-10-29). Macro releases on one day that come out
 * within `groupMin` minutes of the first (default 15: the ECB at 8:15 with
 * PCE, GDP and jobless claims at 8:30) draw as ONE card with ONE ▶, which
 * sends the `group` template: every release debriefed in one go. groups()
 * is the rule and both TaskHubs draw from it; 0 turns grouping off.
 * Untimed Fed events on one day (speeches, panels: no release clock) also
 * share one card (2026-11-19): "Fed" once, one impact tag when they share
 * it, else each line its own (isFedGroup, sharedImportance).
 *
 * THE HANDOFF is MAGI's own #tb= fragment (see magi.html "handoff"), with
 * one field added: `p`, the profile. MAGI opens in that profile, switching
 * an open console over if it was showing the other person. Zero reads and
 * zero writes per launch: the prompt rides in the url fragment.
 *
 * Plain ES5-ish script, no build step, no globals other than A1Debrief.
 * tests/catdebrief.test.js runs it in a sandbox. */
(function (root) {
  'use strict';

  var MAGI_URL = 'https://anthonyn99.github.io/A1/magi.html';
  var DOC = 'dashboards/catalyst_debrief';
  var PROFILES = ['tony', 'veda'];
  // How long after the release the button appears. Numbers land at the
  // release minute; ten minutes gives every source time to print them and
  // the first market reaction time to happen, so the debrief has substance.
  var DELAY_MIN = 10;
  // Earnings have no such wait: EARN_ET already names the time a report is
  // out by, and Tony wants the button then (2026-10-29: 4:40 ET felt like
  // "50 minutes after the close").
  var EARN_DELAY_MIN = 0;
  // The four verified units, the same default TradeHub's Analysis tab uses
  // (TB_MAGI_DEFAULT_UNITS). A unit the engine lacks is skipped by MAGI.
  var DEFAULT_UNITS = ['chatgpt', 'claude', 'gemini', 'deepseek'];
  var ENGINES = { tony: 'orca', veda: 'magi' };
  // A card's own debrief in Orca starts this long after its last release.
  var AUTO_MIN = 30;
  var KEEP_DAYS = 7;
  // Macro releases this close to the first one of a run share a card.
  var GROUP_MIN = 15, GROUP_MAX = 120;
  var KINDS = ['earnings', 'macro', 'group'];

  /* Earnings carry no release clock, only Finnhub's session tag. These are
   * the times a report in each session is reliably out by, in ET:
   *   bmo (before the open)  — almost all print 6:00–8:00
   *   amc (after the close)  — almost all print 16:01–16:10 (the 4:05 wire
 *                            is the norm; a few stragglers print by 16:30)
   *   dmh (during the day)   — rare; midday
   * An untagged report (TSM and other ADRs come from Nasdaq's scan with no
   * session) waits for the later of the two, so the button never offers a
   * debrief of numbers that cannot exist yet. A macro release with no fixed
   * clock (a Fed speaker) waits for the close the same way. */
  var EARN_ET = { bmo: { hh: 8, mm: 0 }, amc: { hh: 16, mm: 5 }, dmh: { hh: 12, mm: 0 } };
  var LATE_ET = { hh: 16, mm: 30 };
  // The order a day's earnings cards come in; '' = no session tag.
  var EARN_ORDER = ['bmo', 'dmh', 'amc', ''];

  var TEMPLATES = {
    earnings:
      '{ticker} just reported earnings ({timing}, {date}). Debrief this report:\n\n' +
      '1. Results vs. consensus: EPS (consensus was {epsEst}) and revenue, beat or miss and by how much, plus the key segment or KPI numbers.\n' +
      '2. Guidance: next quarter and full year vs. what the Street expected.\n' +
      '3. The biggest takeaways from the release and the call: margins, demand, capex, buybacks, management tone.\n' +
      '4. Market reaction: how {ticker} is trading after hours or pre-market vs. the move options priced in, and the read-through to peers, its sector and the indices.\n' +
      '5. Expected market movement into the next session, and the levels and catalysts to watch.\n\n' +
      'Use the latest data available. If the report is not out yet, say so plainly instead of guessing.',
    macro:
      'The {event} just came out ({time}, {date}). Debrief this release:\n\n' +
      '1. The actual numbers vs. consensus and the prior reading: headline and core or key components, plus any revisions.\n' +
      '2. What surprised, and what it means for the Fed path and rate expectations.\n' +
      '3. The immediate market reaction: S&P 500 and Nasdaq futures, 2y and 10y Treasury yields, the dollar, and anything else that moved.\n' +
      '4. Expected market movement for the rest of the session, and what to watch next.\n\n' +
      'Use the latest data available. If the release is not out yet, say so plainly instead of guessing.',
    group:
      'These {count} releases just came out together ({time}, {date}):\n{events}\n\n' +
      'Debrief them all in one go, as one market picture:\n\n' +
      '1. Each release: the actual numbers vs. consensus and the prior reading, headline and core or key components, plus any revisions.\n' +
      '2. What surprised, whether the releases confirm or contradict each other, and what they mean together for the Fed path, rate expectations and any other central bank in the list.\n' +
      '3. The immediate market reaction: S&P 500 and Nasdaq futures, 2y and 10y Treasury yields, the dollar, and anything else that moved, and which release drove it.\n' +
      '4. Expected market movement for the rest of the session, and what to watch next.\n\n' +
      'Use the latest data available. If any release is not out yet, say so plainly for that one instead of guessing.'
  };

  // What the settings screen lists under each template.
  var PLACEHOLDERS = {
    earnings: [['{ticker}', 'ticker, e.g. TSM'], ['{timing}', 'before the open / after the close'], ['{date}', 'report date'], ['{epsEst}', 'consensus EPS']],
    macro: [['{event}', 'release name, e.g. September CPI Report'], ['{time}', 'release time, ET'], ['{date}', 'release date'], ['{category}', 'Inflation, Jobs, Fed…']],
    group: [['{events}', 'one line per release: name, category, time'], ['{count}', 'how many releases'], ['{time}', 'release time or span, ET'], ['{date}', 'release date']]
  };

  function isEarn(ev) { return !!ev && ev.kind === 'earnings'; }

  // Leading symbol of an earnings title ("AAPL Earnings" → "AAPL"); same rule
  // as index.html's mcTicker, but the event's own `ticker` wins when present.
  function tickerOf(ev) {
    if (ev && ev.ticker) return String(ev.ticker).toUpperCase();
    var nm = String((ev && (ev.title || ev.name)) || '');
    var m = /^\$?([A-Z][A-Z0-9.]{0,5})\b/.exec(nm);
    return m ? m[1] : nm.replace(/\s*earnings\s*$/i, '').trim();
  }

  function cleanUnits(a) {
    if (!Array.isArray(a)) return null;
    var seen = {}, out = [];
    for (var i = 0; i < a.length && out.length < 12; i++) {
      var id = String(a[i] || '').trim();
      if (/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) && !seen[id]) { seen[id] = 1; out.push(id); }
    }
    return out;
  }

  /* Any stored shape → a complete config. An ARRAY of units, even an empty
   * one, is a choice and is kept (empty = "whatever MAGI already has
   * ticked"); only a profile that never chose gets the defaults. A blank
   * template falls back to the default (the one set in TradeHub, else the
   * built-in), so a wiped textarea cannot send MAGI an empty prompt. */
  function normalize(raw) {
    raw = (raw && typeof raw === 'object') ? raw : {};
    var out = { templates: {}, defaults: {} };
    var gm = Number(raw.groupMin);
    out.groupMin = (raw.groupMin == null || raw.groupMin === '' || !isFinite(gm)) ? GROUP_MIN : Math.max(0, Math.min(GROUP_MAX, Math.round(gm)));
    PROFILES.forEach(function (p) {
      var u = cleanUnits(raw[p] && raw[p].units);
      var e = raw[p] && raw[p].engine;
      out[p] = { units: u === null ? DEFAULT_UNITS.slice() : u, engine: e === 'orca' || e === 'magi' ? e : ENGINES[p], auto: !(raw[p] && raw[p].auto === false) };
    });
    var t = (raw.templates && typeof raw.templates === 'object') ? raw.templates : {};
    var d = (raw.defaults && typeof raw.defaults === 'object') ? raw.defaults : {};
    KINDS.forEach(function (k) {
      var ds = typeof d[k] === 'string' ? d[k].slice(0, 6000) : '';
      out.defaults[k] = ds.trim() ? ds : TEMPLATES[k];
      var s = typeof t[k] === 'string' ? t[k].slice(0, 6000) : '';
      out.templates[k] = s.trim() ? s : out.defaults[k];
    });
    return out;
  }

  var CFG = normalize(null);
  function setConfig(raw) {
    CFG = normalize(raw);
    try { root.dispatchEvent(new CustomEvent('a1debrief:config', { detail: CFG })); } catch (e) {}
    return CFG;
  }
  function config() { return CFG; }

  // Epoch ms of a wall-clock time in New York on dateStr ("YYYY-MM-DD").
  // Same construction as index.html's thZonedTs, so DST is handled the same.
  function nyTs(dateStr, hh, mm) {
    var p = String(dateStr).split('-').map(Number);
    var guess = Date.UTC(p[0], p[1] - 1, p[2], hh, mm, 0);
    var parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(guess)).reduce(function (a, x) { a[x.type] = x.value; return a; }, {});
    var hr = +parts.hour; if (hr === 24) hr = 0;
    var asTz = Date.UTC(+parts.year, +parts.month - 1, +parts.day, hr, +parts.minute);
    return guess - (asTz - guess);
  }

  /* When the event came out, in epoch ms, or null for one that never
   * "comes out" (a market holiday; an event from a report, kind 'event':
   * CES, a keynote. Nothing to debrief, so no button and no automatic run). `macroET` is the caller's release-time
   * table ({hh,mm} or null) — index.html's mcMacroET, TradeHub's tbMacroET —
   * so this file does not grow a third copy of that list. */
  function releaseAt(ev, macroET) {
    if (!ev || !ev.date || !/^\d{4}-\d{2}-\d{2}$/.test(ev.date) || ev.kind === 'holiday' || ev.kind === 'event') return null;
    var t = isEarn(ev) ? (EARN_ET[ev.when] || EARN_ET.amc) : (macroET || LATE_ET);
    try { return nyTs(ev.date, t.hh, t.mm); } catch (e) { return null; }
  }
  function dueAt(ev, macroET) {
    var r = releaseAt(ev, macroET);
    return r === null ? null : r + (isEarn(ev) ? EARN_DELAY_MIN : DELAY_MIN) * 60000;
  }
  function isDue(ev, macroET, now) {
    var d = dueAt(ev, macroET);
    return d !== null && (now == null ? Date.now() : now) >= d;
  }
  /* The soonest due time still ahead of `now` across a list, or null. A
   * TaskHub schedules ONE timer for it, so a button appears on the minute
   * without the page re-rendering on a clock. */
  function nextDue(events, macroETof, now) {
    now = now == null ? Date.now() : now;
    var best = null;
    (events || []).forEach(function (ev) {
      var d = dueAt(ev, macroETof ? macroETof(ev) : null);
      if (d !== null && d > now && (best === null || d < best)) best = d;
    });
    return best;
  }

  /* Split a day's catalysts into cards. Earnings share ONE card per session
   * (2026-11-01: before the open, during the day, after the close, untagged:
   * a card each, so each ▶ comes up when ITS reports are out); macro releases with a known release clock share a card when
   * they come out within `groupMin` minutes of the run's FIRST release, so a
   * run cannot creep across the morning. Untimed releases and holidays stand
   * alone. Returns arrays in display order: earnings by session, then by
   * release time. */
  function groups(events, macroETof, groupMin) {
    var gm = groupMin == null ? CFG.groupMin : Math.max(0, +groupMin || 0);
    var list = (events || []).filter(Boolean), out = [];
    var earn = list.filter(isEarn);
    EARN_ORDER.forEach(function (w) {
      var s = earn.filter(function (ev) { return (EARN_ET[ev.when] ? ev.when : '') === w; });
      if (s.length) out.push(s);
    });
    var timed = [], solo = [];
    list.forEach(function (ev, i) {
      if (isEarn(ev)) return;
      var t = ev.kind === 'holiday' ? null : (macroETof ? macroETof(ev) : null);
      var x = { ev: ev, i: i, m: t ? t.hh * 60 + t.mm : null };
      if (t && gm > 0 && ev.kind !== 'event') timed.push(x); else solo.push(x);   // an event from a report is its own card
    });
    timed.sort(function (a, b) { return a.m - b.m || a.i - b.i; });
    var runs = [], cur = null;
    timed.forEach(function (x) {
      if (cur && x.ev.date === cur.date && x.m - cur.m <= gm) cur.evs.push(x.ev);
      else { cur = { date: x.ev.date, m: x.m, i: x.i, evs: [x.ev] }; runs.push(cur); }
    });
    // Back into time order with the stand-alone ones; untimed go last. Untimed Fed
    // events on one day (speeches, panels) share ONE card (Tony, 2026-11-19).
    var fed = {};
    solo.forEach(function (x) {
      if (gm > 0 && isUntimedFed(x.ev, x.m)) {
        var r = fed[x.ev.date];
        if (r) { r.evs.push(x.ev); return; }
        r = fed[x.ev.date] = { m: 1e9, i: x.i, evs: [x.ev] }; runs.push(r); return;
      }
      runs.push({ m: x.m == null ? 1e9 : x.m, i: x.i, evs: [x.ev] });
    });
    runs.sort(function (a, b) { return a.m - b.m || a.i - b.i; });
    runs.forEach(function (r) { out.push(r.evs); });
    return out;
  }
  function isUntimedFed(ev, m) {
    return !!ev && m == null && ev.kind !== 'holiday' && !isEarn(ev) && String(ev.category || '').toLowerCase() === 'fed';
  }
  /* True for a card of untimed Fed events (groups() makes them): the card
   * says "Fed" once, with one impact tag when they all share it. */
  function isFedGroup(list, macroETof) {
    return isGroup(list) && list.every(function (ev) { return isUntimedFed(ev, macroETof && macroETof(ev) ? 0 : null); });
  }
  /* The impact every event on a card shares ('high' | 'medium' | 'low'), or
   * null when they differ or one has none: then each line shows its own. */
  function sharedImportance(list) {
    list = (list || []).filter(Boolean);
    var v = list.length ? list[0].importance : null;
    return v && list.every(function (ev) { return ev.importance === v; }) ? v : null;
  }
  function isGroup(list) {
    return Array.isArray(list) && list.length > 1 && !list.some(isEarn);
  }
  /* What a card's ▶ debriefs right now, or null for no button. An earnings
   * card debriefs every report already out; a group of releases waits for
   * its LAST release, so one press covers them all. */
  function debriefable(list, macroETof, now) {
    list = (Array.isArray(list) ? list : [list]).filter(Boolean);
    var due = list.filter(function (ev) { return isDue(ev, macroETof ? macroETof(ev) : null, now); });
    if (!due.length) return null;
    if (isGroup(list) && due.length < list.length) return null;
    return due;
  }

  function fmtDate(ds) {
    try {
      return new Date(ds + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    } catch (e) { return ds; }
  }
  function fmtET(t) {
    if (!t) return '';
    var h = t.hh % 12 || 12;
    return h + ':' + (t.mm < 10 ? '0' : '') + t.mm + (t.hh < 12 ? ' AM' : ' PM') + ' ET';
  }
  var TIMING = { bmo: 'before the open', amc: 'after the close', dmh: 'during market hours' };
  var CAT = { ecb: 'ECB', gdp: 'GDP' };
  function catLabel(c) { c = String(c || ''); return CAT[c.toLowerCase()] || (c ? c.charAt(0).toUpperCase() + c.slice(1) : ''); }

  /* Fill-in-the-blank. Unknown {words} are left alone (so a template can
   * mention braces), and an EMPTY value tidies up after itself: "(, Oct 14)"
   * must not reach the prompt. */
  function fill(tpl, ev, macroET) {
    var eps = ev && ev.epsEst;
    var vals = {
      ticker: isEarn(ev) ? tickerOf(ev) : '',
      event: String((ev && (ev.title || ev.name)) || '').trim(),
      date: ev && ev.date ? fmtDate(ev.date) : '',
      timing: isEarn(ev) ? (TIMING[ev.when] || '') : '',
      time: !isEarn(ev) ? fmtET(macroET) : '',
      epsEst: (typeof eps === 'number' && isFinite(eps)) ? '$' + eps.toFixed(2) : 'not available',
      category: catLabel(ev && ev.category)
    };
    var s = String(tpl || '').replace(/\{(ticker|event|date|timing|time|epsEst|category)\}/g, function (m, k) { return vals[k]; });
    return s
      .replace(/\(\s*[,;]\s*/g, '(').replace(/\s*[,;]\s*\)/g, ')').replace(/\(\s*\)/g, '')
      .replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;:])/g, '$1').trim();
  }

  /* A group of releases → the `group` template. {events} is one line per
   * release; {time} is the shared clock, or the span ("8:15–8:30 AM ET"). */
  function fillGroup(tpl, list, macroETof) {
    var ts = list.map(function (ev) { return macroETof ? macroETof(ev) : null; });
    var lines = list.map(function (ev, i) {
      var bits = [catLabel(ev.category), fmtET(ts[i])].filter(Boolean);
      return '- ' + String(ev.title || ev.name || '').trim() + (bits.length ? ' (' + bits.join(', ') + ')' : '');
    });
    var known = ts.filter(Boolean).sort(function (a, b) { return (a.hh * 60 + a.mm) - (b.hh * 60 + b.mm); });
    var time = '';
    if (known.length) {
      var a = known[0], b = known[known.length - 1];
      time = (a.hh === b.hh && a.mm === b.mm) ? fmtET(a)
        : fmtET(a).replace(/ (AM|PM) ET$/, (a.hh < 12) === (b.hh < 12) ? '' : ' $1') + '–' + fmtET(b);
    }
    var vals = { events: lines.join('\n'), count: String(list.length), time: time, date: list[0].date ? fmtDate(list[0].date) : '' };
    var s = String(tpl || '').replace(/\{(events|count|time|date)\}/g, function (m, k) { return vals[k]; });
    return s
      .replace(/\(\s*[,;]\s*/g, '(').replace(/\s*[,;]\s*\)/g, ')').replace(/\(\s*\)/g, '')
      .replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;:])/g, '$1').trim();
  }

  /* The whole prompt for one card. A day with several earnings shows ONE
   * card, so it debriefs every report on it that is already out; a group of
   * releases sends the `group` template, all of them in one go. */
  function prompt(events, cfg, macroETof) {
    cfg = cfg || CFG;
    var list = (Array.isArray(events) ? events : [events]).filter(Boolean);
    if (!list.length) return '';
    if (isGroup(list)) return fillGroup((cfg.templates && cfg.templates.group) || TEMPLATES.group, list, macroETof);
    var parts = list.map(function (ev) {
      var met = macroETof ? macroETof(ev) : null;
      return fill(isEarn(ev) ? cfg.templates.earnings : cfg.templates.macro, ev, met);
    });
    if (parts.length === 1) return parts[0];
    var names = list.map(function (ev) { return isEarn(ev) ? tickerOf(ev) : String(ev.title || ev.name || ''); });
    return 'Debrief each of these ' + parts.length + ' reports separately (' + names.join(', ') + '):\n\n' +
      parts.map(function (p, i) { return '### ' + (i + 1) + '. ' + names[i] + '\n\n' + p; }).join('\n\n');
  }

  /* ── Debriefs in Orca ────────────────────────────────────────────────────
   * A run's `tag` names the events it covers: the day, then one short key per
   * event (from its ticker or name, never its id: a rebuilt calendar numbers
   * them afresh). TaskHub, TradeHub and Orca's own schedule agree on it. */
  function keyOf(ev) {
    var s = isEarn(ev) ? 'earnings ' + tickerOf(ev)
      : String((ev && (ev.title || ev.name)) || '').toLowerCase().replace(/\(approx\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return ('000000' + h.toString(36)).slice(-6);
  }
  function tag(list) {
    list = (Array.isArray(list) ? list : [list]).filter(Boolean);
    if (!list.length) return '';
    var keys = list.map(keyOf).sort().filter(function (k, i, a) { return a.indexOf(k) === i; });
    return (String(list[0].date) + '_' + keys.slice(0, 26).join('.')).slice(0, 200);
  }
  /* A tag's events, each as "day_key". */
  function tagKeys(t) {
    var m = /^(\d{4}-\d{2}-\d{2})_([a-z0-9.]+)$/.exec(String(t || ''));
    return m ? m[2].split('.').map(function (k) { return m[1] + '_' + k; }) : [];
  }
  function tagDay(t) { var m = /^\d{4}-\d{2}-\d{2}/.exec(String(t || '')); return m ? m[0] : ''; }
  /* What a debrief is called: "NVDA, MU earnings", "November CPI Report". */
  function title(list) {
    list = (Array.isArray(list) ? list : [list]).filter(Boolean);
    var names = list.map(function (ev) { return isEarn(ev) ? tickerOf(ev) : String(ev.title || ev.name || '').replace(/\s*\(approx\)\s*$/i, '').trim(); });
    return (names.join(', ') + (list.length && list.every(isEarn) ? ' earnings' : '')).slice(0, 200);
  }
  function at(r) { return Date.parse(r && r.created_at) || 0; }
  function newest(a, b) { return at(b) - at(a); }
  /* A card's runs (its events, or a tag): { live, done, failed }, each the
   * newest or null. `failed` only when nothing newer is going or done.
   * rows = Orca's list, any kind. */
  function cardRuns(list, rows) {
    var want = tagKeys(typeof list === 'string' ? list : tag(list)), out = { live: null, done: null, failed: null };
    (rows || []).filter(function (r) {
      return r && tagKeys(r.tag).some(function (k) { return want.indexOf(k) >= 0; });
    }).sort(newest).forEach(function (r) {
      if (r.status === 'running') out.live = out.live || r;
      else if (r.status === 'complete') out.done = out.done || r;
      else if (r.status === 'failed' && !out.done && !out.live && !out.failed) out.failed = r;
    });
    return out;
  }
  /* The finished debriefs worth showing, newest first: none older than
   * KEEP_DAYS, and none whose every event has a newer one (debriefed again,
   * or its card regrouped). */
  function current(rows, now) {
    var floor = (now == null ? Date.now() : now) - KEEP_DAYS * 864e5, seen = {};
    return (rows || []).filter(function (r) { return r && r.status === 'complete' && at(r) >= floor && tagKeys(r.tag).length; })
      .sort(newest).filter(function (r) {
        var fresh = tagKeys(r.tag).filter(function (k) { return !seen[k]; });
        tagKeys(r.tag).forEach(function (k) { seen[k] = 1; });
        return fresh.length > 0;
      });
  }
  /* When a card debriefs itself, epoch ms, or null: every earnings card, and a
   * macro card with any Med or High release on it, AUTO_MIN minutes after the
   * last one is out. */
  function autoAt(list, macroETof) {
    list = (Array.isArray(list) ? list : [list]).filter(Boolean);
    if (!list.some(function (ev) { return isEarn(ev) || ev.importance === 'high' || ev.importance === 'medium'; })) return null;
    var ts = list.map(function (ev) { return releaseAt(ev, macroETof ? macroETof(ev) : null); }).filter(function (t) { return t !== null; });
    return ts.length ? Math.max.apply(null, ts) + AUTO_MIN * 60000 : null;
  }
  /* Every automatic debrief from KEEP_LATE days back to PLAN_DAYS ahead,
   * soonest first, for Orca's schedule (ORCA app/deliberation/debriefs.py).
   * Whole UTC days, so the answer changes at most once a day by itself. */
  var KEEP_LATE = 3, PLAN_DAYS = 30;
  function plan(events, macroETof, now, cfg) {
    cfg = cfg || CFG;
    now = now == null ? Date.now() : now;
    if (cfg.tony.engine !== 'orca' || !cfg.tony.auto) return [];
    var day0 = Math.floor(now / 864e5) * 864e5, from = day0 - KEEP_LATE * 864e5, to = day0 + (PLAN_DAYS + 1) * 864e5;
    var days = {};
    (events || []).forEach(function (ev) { if (ev && ev.date && ev.kind !== 'holiday' && ev.kind !== 'event') (days[ev.date] = days[ev.date] || []).push(ev); });
    var out = [];
    Object.keys(days).forEach(function (d) {
      groups(days[d], macroETof, cfg.groupMin).forEach(function (g) {
        var t = autoAt(g, macroETof);
        if (t === null || t < from || t >= to) return;
        out.push({ tag: tag(g), title: title(g), dueAt: t, prompt: prompt(g, cfg, macroETof), units: cfg.tony.units.slice() });
      });
    });
    return out.sort(function (a, b) { return a.dueAt - b.dueAt || (a.tag < b.tag ? -1 : 1); });
  }

  // base64url of UTF-8, chunked (TradeHub's tbB64u, same reason).
  function b64u(str) {
    var b = new TextEncoder().encode(str), bin = '';
    for (var i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function link(q, units, profile, base) {
    var p = PROFILES.indexOf(profile) >= 0 ? profile : 'tony';
    var payload = { v: 1, src: 'catalysts', q: String(q || ''), units: units || [], run: 1, t: Date.now(), p: p };
    return String(base || MAGI_URL).split('#')[0] + '#tb=' + b64u(JSON.stringify(payload));
  }

  /* ── One MAGI tab ──────────────────────────────────────────────────────
   * TradeHub's tbOpenMagi, for the same reason it exists there: TaskHub's
   * _tnOpenTab only brings an open tab forward, and for a debrief the point
   * of the click is the PROMPT. 'a1tab_magi' is the name TaskHub's MAGI
   * button, TradeHub and the morning launcher all use, so every opener lands
   * in one console. When the name lookup misses (a browser restart drops the
   * links that make names findable), tabsync.js's heartbeat says whether a
   * console still exists, and 'deliver' hands it the url. */
  var TAB_KEY = 'magi', TAB_NAME = 'a1tab_' + TAB_KEY;
  function claimed() {
    try { var r = JSON.parse(localStorage.getItem('a1tab:' + TAB_KEY) || 'null'); return !!(r && r.t && (Date.now() - r.t) < 20000); }
    catch (e) { return false; }
  }
  function go(w, url) {
    try { w.location.replace(url); } catch (e) { try { w.location.href = url; } catch (e2) {} }
    try { w.focus(); } catch (e) {}
  }
  function handOver(w, url) {
    var bc = null;
    try { bc = new BroadcastChannel('a1tabs'); } catch (e) { bc = null; }
    if (!bc) { go(w, url); return; }
    var rid = Math.random().toString(36).slice(2), settled = false, answered = false;
    var timer = setTimeout(function () { finish(false); }, 300);
    function finish(keepOld) {
      if (settled) return; settled = true; clearTimeout(timer);
      if (keepOld) { try { bc.postMessage({ t: 'deliver', k: TAB_KEY, url: url }); } catch (e) {} try { w.close(); } catch (e) {} }
      else { if (answered) { try { bc.postMessage({ t: 'retire', k: TAB_KEY }); } catch (e) {} } go(w, url); }
      setTimeout(function () { try { bc.close(); } catch (e) {} }, 1500);
    }
    bc.onmessage = function (ev) {
      var d = ev && ev.data;
      if (!d || d.t !== 'claimed' || d.k !== TAB_KEY || d.rid !== rid) return;
      answered = true;
      // Busy (a council is running) or not closable: keep it, it queues the
      // prompt until the run ends. Retiring it would throw the run away.
      finish(!!d.ok || !!d.busy || d.closable === false);
    };
    try { bc.postMessage({ t: 'claim', k: TAB_KEY, rid: rid }); } catch (e) { finish(false); }
  }
  /* A MAGI console already open on THIS origin (both TaskHubs share MAGI's)
   * takes the prompt straight over the channel: no tab is opened, so none has
   * to be opened and closed again (Tony, 2026-11-03: "just use the already open
   * MAGI tab"). The heartbeat names which tab; it may be stale (a hidden tab's
   * timer runs about once a minute, so up to 10 minutes counts), which is why
   * the console has to answer before this counts as done. MAGI queues a prompt
   * that arrives mid-council. */
  var LIVE_MS = 10 * 60 * 1000, ACK_MS = 600;
  function liveConsole() {
    try {
      var r = JSON.parse(localStorage.getItem('a1tab:' + TAB_KEY) || 'null');
      if (!r || !r.id || !r.t || Date.now() - r.t > LIVE_MS) return null;
      if (root.a1TabId && r.id === root.a1TabId) return null;
      return r.id;
    } catch (e) { return null; }
  }
  function deliverTo(id, url, done) {
    var bc = null;
    try { bc = new BroadcastChannel('a1tabs'); } catch (e) { bc = null; }
    if (!bc) { done(false); return; }
    var rid = Math.random().toString(36).slice(2), settled = false;
    var timer = setTimeout(function () { finish(false); }, ACK_MS);
    function finish(ok) {
      if (settled) return; settled = true; clearTimeout(timer);
      setTimeout(function () { try { bc.close(); } catch (e) {} }, 200);
      done(ok);
    }
    bc.onmessage = function (ev) {
      var d = ev && ev.data;
      if (d && d.t === 'delivered' && d.k === TAB_KEY && d.rid === rid) finish(true);
    };
    try { bc.postMessage({ t: 'deliver', k: TAB_KEY, to: id, rid: rid, url: url, hashOnly: true }); } catch (e) { finish(false); }
  }
  /* Delivered over the channel, the console has the prompt but sits behind
   * this tab, and no page can bring another tab forward (Tony, 2026-11-09:
   * "it should land on that MAGI tab"). The Vault extension can: its
   * focusOrOpen (LifeHub's bridge) switches to the tab at MAGI's address.
   * It only opens one if none exists, and the console just answered, so it
   * does. Without the extension nothing listens and this does nothing. */
  function bringForward(abs) {
    try {
      var u = new URL(abs);
      root.postMessage({ source: 'a1-tabs', action: 'focusOrOpen', url: u.origin + u.pathname, key: TAB_KEY }, root.location.origin);
    } catch (e) {}
  }
  function openMagi(url) {
    if (!url) return false;
    var selfIsMagi = false;
    try { selfIsMagi = root.name === TAB_NAME || root.sessionStorage.getItem('a1TabKey') === TAB_KEY; } catch (e) {}
    var id = selfIsMagi ? null : liveConsole();
    // An absolute url: the console resolves it against its own location.
    var abs = url;
    var same = false;
    try { abs = new URL(url, root.location.href).href; same = new URL(abs).origin === root.location.origin; } catch (e) {}
    // The channel is same-origin: from TradeHub (another origin) or toward a
    // MAGI served elsewhere, only a tab can reach it (and MAGI then hands it on).
    if (id && same) {
      // No answer in ACK_MS: open the tab after all. Still inside the click's
      // user activation (Chromium keeps it ~5 s), so it is not popup-blocked.
      deliverTo(id, abs, function (ok) { if (ok) bringForward(abs); else openMagiTab(url); });
      return true;
    }
    return openMagiTab(url);
  }
  function openMagiTab(url) {
    var w = null;
    // This very tab may carry MAGI's name: window.name survives navigation,
    // so a tab that once held MAGI and now holds TaskHub IS 'a1tab_magi', and
    // the lookup would hand back TaskHub itself to navigate away. Give the
    // name up first, so the lookup finds the real console or opens one.
    // tabsync.js on this page then also answers to 'magi' (its key outlives
    // the name in sessionStorage), so a handover would be answered by THIS
    // tab and the 'deliver' would navigate it. Such a tab skips the handover.
    var selfIsMagi = false;
    try { selfIsMagi = root.name === TAB_NAME || root.sessionStorage.getItem('a1TabKey') === TAB_KEY; } catch (e) {}
    try { if (root.name === TAB_NAME) root.name = ''; } catch (e) {}
    try { w = root.open('', TAB_NAME); } catch (e) { w = null; }
    if (w === root) w = null;
    if (!w) { try { return !!root.open(url, TAB_NAME); } catch (e) { return false; } }
    var cur = null;
    try { cur = w.location.href; } catch (e) { cur = null; }
    if (cur === '' || cur === 'about:blank') {
      try { w.name = TAB_NAME; } catch (e) {}
      if (!selfIsMagi && claimed()) { handOver(w, url); return true; }
    }
    // The console itself, or a blank tab nobody claims. Only the fragment
    // differs for an open console, so this is not a reload: MAGI hears it on
    // hashchange.
    go(w, url);
    return true;
  }

  /* The ▶ button of a profile whose engine is MAGI. `events` is the card's event(s); `opts.macroET(ev)` is
   * the host's release-time table; `opts.magiUrl` an override (LifeHub may
   * point MAGI elsewhere). Synchronous inside the click, or the tab open is
   * popup-blocked. Returns false when the browser refused the tab. */
  function launch(events, profile, opts) {
    opts = opts || {};
    var p = PROFILES.indexOf(profile) >= 0 ? profile : 'tony';
    var cfg = CFG;
    var q = prompt(events, cfg, opts.macroET);
    if (!q) return false;
    return openMagi(link(q, cfg[p].units, p, opts.magiUrl));
  }

  root.A1Debrief = {
    MAGI_URL: MAGI_URL, DOC: DOC, PROFILES: PROFILES, DELAY_MIN: DELAY_MIN,
    DEFAULT_UNITS: DEFAULT_UNITS, TEMPLATES: TEMPLATES, PLACEHOLDERS: PLACEHOLDERS,
    EARN_ET: EARN_ET, LATE_ET: LATE_ET, GROUP_MIN: GROUP_MIN, GROUP_MAX: GROUP_MAX, KINDS: KINDS,
    groups: groups, isGroup: isGroup, isFedGroup: isFedGroup, sharedImportance: sharedImportance, debriefable: debriefable,
    normalize: normalize, setConfig: setConfig, config: config,
    AUTO_MIN: AUTO_MIN, KEEP_DAYS: KEEP_DAYS, tag: tag, tagKeys: tagKeys, tagDay: tagDay, title: title, cardRuns: cardRuns, current: current, autoAt: autoAt, plan: plan,
    releaseAt: releaseAt, dueAt: dueAt, isDue: isDue, nextDue: nextDue,
    fill: fill, prompt: prompt, link: link, b64u: b64u, openMagi: openMagi, launch: launch
  };
})(typeof window !== 'undefined' ? window : this);

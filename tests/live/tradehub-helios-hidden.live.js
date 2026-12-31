// Tony 2026-12-30, two switches that hide things about Helios, in the real page with quant-api and quant-bot played here.
// 1. Display Mode: with it on, no tab shows the word Helios anywhere (text, tooltips, labels), and his numbers stay.
// 2. The journals' tables: at least 560px or 78% of the window tall, in the Journal tab and in Helios's journals.
// 3. HELIOS-DISPLAY (temp): Helios settings ▸ Helios Display leaves the December 7 paper session out; off, it is back.
//    This part goes with the switch (A1-Priv docs/TradeHub/helios-display.md).
//
// Run: CDP_PORT=94xx node tests/live/tradehub-helios-hidden.live.js   (SHOTS_DIR=<dir> for pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 900) : '')); }
};
const DEC7 = 1796619600000, H = 3600000;
const trade = (id, symbol, opened, pnl) => ({ id, strategy: 'scanner-go-day', version: 1, symbol, side: 'long', opened, closed: opened + H, pnl, r: pnl / 10, status: 'closed', stop: 95, target: 110, entry: 100,
  fills: [{ id: id + 'b', side: 'buy', at: opened, qty: 2, price: 100 }, { id: id + 's', side: 'sell', at: opened + H, qty: 2, price: 100 + pnl / 2 }] });
const later = Array.from({ length: 25 }, (_, i) => trade('l' + i, 'NVDA', DEC7 + (34 + 24 * (i % 4)) * H + i * 60000, i % 3 ? 2 : -3));
// Open on December 31: the switch hides NET and PLTR by id and keeps CVX.
const held = (id, symbol, opened) => ({ ...trade(id, symbol, opened, 0), closed: null, pnl: null, r: null, status: 'held', hold: { tf: '1d', bars: 10, style: 'swing', side: 'long' }, fills: [{ id: id + 'b', side: 'buy', at: opened, qty: 2, price: 100 }] });
const OPEN = [held('nc-rs-momentum-swing-1-CVX-1797915600000', 'CVX', 1798036334765), held('nc-scanner-watch-swing-1-NET-1798606800000', 'NET', 1798727581258), held('nc-scanner-watch-swing-1-PLTR-1798606800000', 'PLTR', 1798728338058)];
const TRADES = [...OPEN, ...later, trade('d7b', 'SHOP', DEC7 + 12 * H, -30), trade('d7a', 'COIN', DEC7 + 10 * H, -6.91)];

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => {
    if (!req.url.startsWith(BOT)) return base(req);
    if (req.method === 'GET' && new URL(req.url).pathname === '/trades') return { json: { ok: true, trades: TRADES } };
    return bot.handle(req);
  } };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const display = async (on) => { await js(`window._tbOps.app.display(${on}); 1`); await sleep(400); };
  /** Everything on screen that names Helios: text, titles, labels and placeholders. */
  const named = () => js(`var out=[], see=function(e){ return e && e.getClientRects().length && getComputedStyle(e).visibility!=='hidden'; };
    var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT), n;
    while((n=w.nextNode())) if(/helios/i.test(n.data) && !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(n.parentElement.tagName) && see(n.parentElement)) out.push(n.parentElement.className+': '+n.data.trim().slice(0,90));
    document.querySelectorAll('[title],[aria-label],[placeholder],[data-tip]').forEach(function(e){ ['title','aria-label','placeholder','data-tip'].forEach(function(a){ var v=e.getAttribute(a); if(v && /helios/i.test(v) && !/^Display mode/i.test(e.getAttribute('aria-label')||'') && see(e)) out.push(a+' '+e.className+': '+v.slice(0,90)); }); });
    return out.join(' | ');`);
  try {
    await size(1440, 1000);
    await boot({ quant: true });
    console.log('\nDisplay Mode, every tab');
    await display(true);
    const ids = JSON.parse(await js(`return JSON.stringify([...new Set([...document.querySelectorAll('.tb-navtab')].filter(function(b){return b.offsetParent;}).map(function(b){return b.dataset.navid;}))]);`));
    ok('the sidebar has its tabs, not Helios', ids.length > 5 && !ids.includes('cortex'), ids.join());
    for (const id of ids) {
      await tab(id); await sleep(1800);
      const first = await named();
      ok(id + ': nothing names Helios', !first, first);
      await shot('display-' + id);
      // Its sub-tabs too.
      const n = await js(`return [...document.querySelectorAll('#tradeboard-root [role="tab"]')].filter(function(b){return b.offsetParent;}).length;`);
      for (let i = 0; i < Math.min(n, 14); i++) {
        const label = await js(`var b=[...document.querySelectorAll('#tradeboard-root [role="tab"]')].filter(function(b){return b.offsetParent;})[${i}]; if(!b) return ''; b.click(); return b.textContent.trim();`);
        if (!label) continue;
        await sleep(700);
        const t = await named();
        ok(id + ' ▸ ' + label + ': nothing names Helios', !t, t);
      }
    }
    await display(false);
    ok('off: Helios is back in the sidebar', await until(`[...document.querySelectorAll('.tb-navtab[data-navid="cortex"]')].some(function(b){return b.offsetParent;})`, 5000));

    console.log('\nHelios Display (temp), and the journal\'s height');
    const subtab = (name) => js(`var b=[...document.querySelectorAll('[data-ncx-subs] [role="tab"]')].find(function(x){return x.textContent.trim().indexOf(${JSON.stringify(name)})===0;}); if(b) b.click(); return !!b;`);
    const rows = `[...document.querySelectorAll('[data-ncx-journal] tbody tr:not(.tbj-day)')]`;
    const journal = () => js(`return ${rows}.length + ' rows: ' + ${rows}.map(function(e){return e.innerText.split('\\n')[0];}).join().slice(0,300);`);
    const opens = () => js(`return ${rows}.map(function(e){return e.innerText;}).join(' ').match(/\\b(CVX|NET|PLTR)\\b/g).filter(function(x,i,a){return a.indexOf(x)===i;}).sort().join();`);
    const has = (n, dec7) => `(function(){ var t=${rows}, x=t.filter(function(e){return /COIN|SHOP/.test(e.innerText);}).length; return t.length===${n} && x===${dec7}; })()`;
    await tab('cortex');
    await until(`document.querySelector('[data-ncx-subs]')`, 10000);
    ok('Journal opens', await subtab('Journal'));
    await until(`document.querySelector('[data-ncx-journal] [data-journal-view]')`, 8000);
    await js(`[...document.querySelectorAll('[data-ncx-journal] [data-journal-view] button')].find(function(b){return b.textContent.trim()==='Trades';}).click(); 1`);
    ok('Paper lists all 30 trades, two of them December 7', await until(has(30, 2), 10000), await journal());
    const box = () => js(`var r=document.querySelector('.tbj-tbl tbody tr:not(.tbj-day)'), b=r; while(b && !(b.scrollHeight>b.clientHeight+2 && /auto|scroll/.test(getComputedStyle(b).overflowY))) b=b.parentElement; return b ? Math.round(b.getBoundingClientRect().height) : 0;`);
    const tall = async () => { for (let i = 0; i < 20; i++) { if (await box() >= 779) return true; await sleep(150); } return false; };
    ok('its scroll box is at least 780px tall in a 1000px window', await tall(), await box());
    await size(1440, 640); await sleep(600);
    const small = await box();
    ok('...and 560px in a short window', small >= 559, small);
    await size(1440, 1000); await sleep(400);
    await shot('helios-journal-off');
    await js(`document.querySelector('[data-ncx-settings-btn]').click(); 1`);
    ok('Helios settings has the Helios Display switch, off', await until(`document.querySelector('[data-ncx-helios-display]')`, 8000) && await js(`return !document.querySelector('[data-ncx-helios-display]').checked;`));
    ok('...the card is its name and a switch, no other words', await js(`var g=document.querySelector('[data-ncx-group="display"]'); return g.innerText.trim()==='Helios Display' && g.querySelector('input').getAttribute('role')==='switch';`));
    await js(`document.querySelector('[data-ncx-helios-display]').scrollIntoView({block:'center'}); 1`); await sleep(400);
    await shot('helios-display-setting');
    await js(`document.querySelector('[data-ncx-helios-display]').click(); 1`);
    ok('on: the journal leaves out the two December 7 trades and two of the open ones', await until(has(26, 0), 8000), await journal());
    ok('...of the open trades only CVX shows', await opens() === 'CVX', await opens());
    const section = await js(`return [...document.querySelectorAll('[data-ncx-journal] *')].filter(function(e){return !e.children.length && /^(NET|PLTR)$/.test(e.textContent.trim()) && e.getClientRects().length;}).length;`);
    ok('...nor anywhere else on the page (Open positions)', section === 0, section);
    await sleep(300); await shot('helios-display-on');
    ok('...and the switch is remembered', await js(`return localStorage.getItem('tradehub_helios_display')==='1' && document.querySelector('[data-ncx-helios-display]').checked;`));
    await js(`document.querySelector('[data-ncx-helios-display]').click(); 1`);
    ok('off: they are back', await until(has(30, 2), 8000), await journal());
    ok('...and nothing is left behind', await js(`return localStorage.getItem('tradehub_helios_display')===null;`));
    const real = errs.filter((e) => !/firebase|gstatic|googleapis|Failed to fetch|NetworkError|appCheck/i.test(e));
    ok('no page errors', !real.length, real.join(' | '));
  } finally {
    try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

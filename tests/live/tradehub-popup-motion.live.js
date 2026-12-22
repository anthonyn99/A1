// Every TradeHub popup opens with the one animation, as Alerts does (A1-Priv TradeHub/ui/look-v2-refine.css section 2,
// Tony 2026-12-14): each popup is opened in the real page and its card and dim must really be animated, on screen.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-popup-motion.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); } };

(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock });
  try {
    await c.send('Network.enable'); await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    // Each opening move that is seen running on a card that is visible.
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__moves=[]; (function f(){ try { document.getAnimations().forEach(function(a){ var t=a.effect&&a.effect.target; if(!t||a.playState!=='running'||!/^(tbv2-pop|tbv2-fade|tbv2-sheet)$/.test(a.animationName||'')) return; if(getComputedStyle(t).visibility==='hidden') return; var k=a.animationName+' '+(t.id||t.className); if(window.__moves.indexOf(k)<0) window.__moves.push(k); }); } catch(e){} requestAnimationFrame(f); })();` });
    const { js, until, size, boot, tab } = driver(c);
    const U = `'/A1/TradeHub/ui/`;
    const mouse = (type, x, y) => c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    const run = async (name, open, card, dim) => {
      await js(`window.__moves=[]; return 1;`);
      await js(open);
      const shown = await until(`!!document.querySelector('${card}')`, 6000);
      const cls = card.replace(/^.*[.#]/, ''), d = dim.replace(/^.*[.#]/, '');
      const moved = shown && await until(`window.__moves.some(function(m){return /^tbv2-(pop|sheet) /.test(m) && m.split(/\\s+/).indexOf('${cls}')>0;}) && window.__moves.some(function(m){return /^tbv2-fade /.test(m) && m.split(/\\s+/).indexOf('${d}')>0;})`, 2500);
      ok(name + ': the card rises in as the dim comes up', moved, shown ? await js(`return window.__moves.join(' | ');`) : 'did not open');
      const still = await js(`var e=document.querySelector('${card}'); return e ? getComputedStyle(e).opacity : 'gone';`);
      // A click on the page outside the card closes it (Tony 2026-12-14); a phone's full-screen card has no outside.
      if (shown) {
        await sleep(350);
        const at = JSON.parse(await js(`var c=document.querySelector('${card}').getBoundingClientRect(), d=document.querySelector('${dim}'), p=[[6,6],[innerWidth-8,innerHeight/2],[6,innerHeight-8],[innerWidth/2,6],[innerWidth/2,innerHeight-5]].filter(function(q){ return document.elementFromPoint(q[0],q[1])===d; })[0]; return JSON.stringify(p||null);`));
        if (at) { await mouse('mousePressed', at[0], at[1]); await mouse('mouseReleased', at[0], at[1]); ok(name + ': a click outside closes it', await until(`!document.querySelector('${card}') || !document.querySelector('${card}').getClientRects().length`, 1500)); }
        else ok(name + ': a click outside closes it (full screen: nothing outside)', (await js(`return innerWidth;`)) < 600);
      }
      for (let i = 0; i < 3; i++) await js(`dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`);
      await js(`var x=document.querySelector('${card}'); if(x){ var b=x.querySelector('[aria-label="Close"]'); b&&b.click(); } return 1;`);
      return still;
    };
    for (const w of [1280, 390]) {
      console.log('\n' + w + ' px');
      await size(w, w < 600 ? 844 : 900);
      await boot({ quant: true, ls: { tradehub_layout: '{}' } });
      await tab('trading');
      // The first opening of a visit is the hard one: the popup's stylesheet arrives after it.
      await run('Order ticket settings', `import(${U}ticket-settings.js').then(function(m){m.openTicketSettings();}); return 1;`, '.stp-box', '.stp-scrim');
      await run('Add card', `import(${U}card-picker.js').then(function(m){m.openCardPicker({ layoutId: 'trading' });}); return 1;`, '.cpk', '.cpk-scrim');
      await run('New order', `document.querySelector('[data-trade-new]').click(); return 1;`, '.ot-scrim > .ot', '.ot-scrim');
      await run('Alerts', `import(${U}alerts.js').then(function(m){m.openList();}); return 1;`, '.tal-box', '.tal-scrim');
      await run('A ticker', `import(${U}ticker.js').then(function(m){m.openTicker('NVDA');}); return 1;`, '.tkp-box', '.tkp-scrim');
      // Tony 2026-12-14: no text hops as a popup lands. Centered at half a pixel, the card must land on a whole one.
      await js(`window.__land=null; (function f(){ var b=document.querySelector('.stp-box'); if(b){ var a=b.getAnimations().find(function(a){return a.animationName==='tbv2-pop'&&a.playState==='running';}); if(a){ var r=b.getBoundingClientRect(), t=getComputedStyle(b).transform, m=new DOMMatrix(t); window.__land=[r.left, m.a, b.style.getPropertyValue('--pop-x')]; } } if(!window.__stopLand) requestAnimationFrame(f); })(); import(${U}ticket-settings.js').then(function(m){m.openTicketSettings();}); return 1;`);
      await until(`!!document.querySelector('.stp-box') && !document.querySelector('.stp-box').getAnimations().length && !!window.__land`, 4000);
      const land = await js(`window.__stopLand=true; return JSON.stringify(window.__land);`), L = JSON.parse(land || 'null');
      ok('a popup moves on whole pixels and is never scaled (its text cannot hop at the end)', !!L && Math.abs(L[0] - Math.round(L[0])) < 0.02 && L[1] === 1, land);
      // A press is home again at once (Tony 2026-12-21: no lag): a tap is ONE animation set on the press, sunk by 70 ms
      // and home by 270 ms, with nothing new started on release (a new one waits for a frame the click may block).
      await js(`window.__stopLand=false; document.querySelector('[data-stp-close]').click(); return 1;`); await until(`!document.querySelector('.stp-box')`, 2000);
      const nb = JSON.parse(await js(`var b=document.querySelector('[data-trade-new]'); b.scrollIntoView({block:'center'}); var r=b.getBoundingClientRect(); b.addEventListener('click',function(e){e.stopImmediatePropagation();},{capture:true,once:true}); return JSON.stringify([r.left+r.width/2,r.top+r.height/2]);`));
      const pressAnims = `document.querySelector('[data-trade-new]').getAnimations().filter(function(x){return x.constructor.name==='Animation';})`;
      await mouse('mousePressed', nb[0], nb[1]);
      const tap = JSON.parse(await js(`var a=${pressAnims}; if(!a.length) return 'null'; window.__tap=a[0]; var k=a[0].effect.getKeyframes(); return JSON.stringify([a[0].effect.getComputedTiming().duration, k[1]&&k[1].computedOffset]);`));
      await mouse('mouseReleased', nb[0], nb[1]);
      const after = JSON.parse(await js(`var a=${pressAnims}; return JSON.stringify([a.length, a.length===1&&a[0]===window.__tap]);`));
      ok('a tap sinks within 70 ms and is home within 270 ms, all in one animation', !!tap && tap[0] <= 270 && tap[1] * tap[0] <= 70.5, JSON.stringify(tap));
      ok('letting go starts nothing new (the way home is already on its way)', after[0] === 1 && after[1], JSON.stringify(after));
      // A press held past the tap becomes a held press, and letting go brings it home in 110 ms.
      await mouse('mousePressed', nb[0], nb[1]); await sleep(260);
      const heldK = await js(`var a=${pressAnims}; return a.length===1 && a[0].effect.getComputedTiming().fill==='forwards' ? 1 : 0;`);
      await js(`var b=document.querySelector('[data-trade-new]'); b.addEventListener('click',function(e){e.stopImmediatePropagation();},{capture:true,once:true}); return 1;`);
      await mouse('mouseReleased', nb[0], nb[1]);
      const heldBack = await js(`var a=${pressAnims}; return a.length ? a[0].effect.getComputedTiming().duration : 0;`);
      ok('a held press waits at the bottom, then is home in 110 ms', heldK === 1 && heldBack > 0 && heldBack <= 110, heldK + ' / ' + heldBack);
      await run('A question (delete, reset)', `window.uiConfirm('Sure?',{title:'A question'}); return 1;`, '#uim-overlay.show #uim-box', '#uim-overlay');
    }
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(fail ? 1 : 0);
})();

/**
 * A card dropped in a grid of mixed sizes lands where it stays (dragsort.js).
 *
 * Tony, 2026-12-09: "the card im dragging doesnt always land where it
 * eventually does visually, it will visually land then correct itself". In a
 * grid whose cards differ in size (wide videos beside tall reels, a dense grid
 * that backfills) the glide went to the old box of the slot, and the redraw
 * then jumped the card to where the new order really puts it. Every frame from
 * the release on is recorded: the dropped card must end its glide on its final
 * spot, and no card may jump once the drop is done.
 *
 *   node tests/live/drag-grid-land.live.js     (DS_FILE= a copy to test instead)
 */
const fs = require('fs');
const path = require('path');
const { connect, evalJs, sleep } = require('./cdp');

const SRC = fs.readFileSync(process.env.DS_FILE || path.join(__dirname, '..', '..', 'Shared', 'dragsort.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ FAIL: ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); }
};

// Wide cards span two columns, tall ones one; the grid backfills (dense).
const PAGE = `<!DOCTYPE html><html><head><style>
  body{margin:0;background:#111;font:12px sans-serif;color:#eee}
  #g{display:grid;grid-template-columns:repeat(6,100px);grid-auto-flow:row dense;gap:10px;padding:10px;width:max-content}
  #g>.t{background:#333;border:1px solid #666;height:90px}
  #g>.t.w{grid-column:span 2}
  #g>.t.tall{height:150px}
</style></head><body><div id="g"></div></body></html>`;
const SPEC = ['w', 'tall', 'w', 'tall', 'tall', 'w', 'w', 'tall', 'w', 'tall'];

async function boot(c, order) {
  await c.send('Page.navigate', { url: 'data:text/html,' + encodeURIComponent(PAGE) });
  await sleep(400);
  await evalJs(c, SRC + `
    ;var g = document.getElementById('g'), data = ${JSON.stringify(order)};
    function draw(){ g.innerHTML = data.map(function(d){ return '<div class="t ' + d.k + '" data-n="' + d.n + '">' + d.n + '</div>'; }).join(''); }
    draw();
    A1Drag.sort(g, { row: '.t', axis: 'grid', onDrop: function(f, t){ data.splice(t, 0, data.splice(f, 1)[0]); draw(); } });
    return 1;`);
}
const pos = (c, n) => evalJs(c, `var e=document.querySelector('#g>[data-n="${n}"]'), r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,l:Math.round(r.left),t:Math.round(r.top)};`);

async function drop(c, n, tx, ty) {
  const a = await pos(c, n);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 20; i++) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + (tx - a.x) * i / 20, y: a.y + (ty - a.y) * i / 20, button: 'left', buttons: 1 });
    await sleep(16);
  }
  await sleep(300);
  await evalJs(c, `window.__tr = []; var t0 = performance.now(); (function f(){
      var o = {}; [].forEach.call(document.querySelectorAll('#g>.t'), function(k){ var r = k.getBoundingClientRect(); o[k.getAttribute('data-n')] = [Math.round(r.left), Math.round(r.top)]; });
      window.__tr.push(o); if (performance.now() - t0 < 900) requestAnimationFrame(f); })(); return 1;`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tx, y: ty, button: 'left', clickCount: 1 });
  await sleep(1000);
  return evalJs(c, 'return window.__tr;');
}

// The last frame is the truth; a jump is a frame-to-frame move of more than
// 3px for a card that had already stopped (settled two frames in a row).
function judge(tr, n) {
  const last = tr[tr.length - 1], names = Object.keys(last), jumps = [];
  names.forEach((k) => {
    let still = 0;
    for (let i = 1; i < tr.length; i++) {
      const a = tr[i - 1][k], b = tr[i][k]; if (!a || !b) continue;
      const d = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
      if (d === 0) still++;
      else { if (still >= 2 && d > 3) jumps.push({ card: k, frame: i, from: a, to: b }); still = 0; }
    }
  });
  return { jumps, end: last[n] };
}

(async () => {
  const c = await connect();
  const order = SPEC.map((k, i) => ({ k, n: 'c' + i }));
  console.log('\nMixed grid: a wide card dropped among tall ones');
  for (const [n, target] of [['c0', 'c4'], ['c1', 'c8'], ['c7', 'c0'], ['c5', 'c2']]) {
    await boot(c, order);
    const tp = await pos(c, target);
    const tr = await drop(c, n, tp.x, tp.y);
    const moved = JSON.stringify(tr[0]) !== JSON.stringify(tr[tr.length - 1]);
    const j = judge(tr, n);
    ok(`${n} onto ${target}: the order changed`, moved);
    ok(`${n} onto ${target}: no card jumps after it has landed`, j.jumps.length === 0, j.jumps.slice(0, 4));
  }
  // Same-size grids keep the plain model (no probe is built).
  await c.send('Page.navigate', { url: 'about:blank' });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

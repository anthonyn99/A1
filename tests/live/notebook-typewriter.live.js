// Tony's Typewriter mode: real browser, fake Firestore, no production writes.
// Run with a fresh CDP_PORT: node tests/live/notebook-typewriter.live.js
'use strict';
const { connect, evalJs, sleep, shotPath } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');
const fs = require('fs');
const URL = 'https://anthonyn99.github.io/A1/tests/live/fixtures/notebook-host.html';
let pass = 0, fail = 0;
function ok(name, value, detail) {
  if (value) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
async function main() {
  const c = await connect({ mock: firebaseMock() });
  const js = (expr) => evalJs(c, expr);
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await c.send('Page.navigate', { url: URL });
    for (let i = 0; i < 50 && !(await js('!!window.__hostReady')); i++) await sleep(200);
    await js('window.__mountP = window.__mount().then(() => window.__mounted = true, e => window.__mountErr = String(e)); 1');
    for (let i = 0; i < 75 && !(await js('!!(window.__mounted || window.__mountErr)')); i++) await sleep(200);
    const err = await js('window.__mountErr || null');
    if (err) throw Error(err);
    await js("window.Notebook.open('nb', 'daily-reminder', {edit:true}); 1");
    await sleep(500);
    await js("window.Notebook.typewriter.set('nb', true); 1");
    await sleep(500);
    const box = await js(`return JSON.stringify((() => {
      const s = window._docxCtxs.find(c => c.app === 'nb')._tw;
      const cv = s.back, p = cv.getContext('2d').getImageData(Math.round(s.px), Math.round(s.rule - 120), 1, 1).data;
      return {on:s.on, ratio:s.rule/s.H, background:getComputedStyle(s.area).backgroundColor,
        light:[...p], buttons:[...s.area.querySelectorAll('.nbtw-hud button')].map(b => ({label:b.getAttribute('aria-label'), text:b.textContent.trim()})),
        editor:s.ed.getAttribute('contenteditable')};
    })());`);
    const b = JSON.parse(box);
    ok('Tony’s Typewriter mode opens in edit mode', b.on && b.editor === 'true', box);
    ok('warm paper and low rule', b.background === 'rgb(200, 192, 181)' && b.ratio > .76, box);
    ok('lamp has visible warm colour on the paper', b.light[3] > 10 && b.light[0] > b.light[2], box);
    const glowColour = JSON.parse(await js(`return JSON.stringify((() => {
      const s=window._docxCtxs.find(c=>c.app==='nb')._tw, g=s.back.getContext('2d'), x=Math.round(s.px);
      return [20,100,260].map(up=>[...g.getImageData(x,Math.round(s.rule-up),1,1).data]);
    })());`));
    ok('white source quickly gives way to warm light', glowColour[0][2]>glowColour[1][2]+12 && glowColour[2][0]>glowColour[2][2]+20, JSON.stringify(glowColour));
    const falloff = JSON.parse(await js(`return JSON.stringify((() => {
      const s=window._docxCtxs.find(c => c.app==='nb')._tw, g=s.back.getContext('2d');
      return [30,150,300,420].map(up => {
        let alpha=0;
        for (let dx=-75; dx<=75; dx+=5) alpha=Math.max(alpha,g.getImageData(Math.round(s.px+dx),Math.round(s.rule-up),1,1).data[3]);
        return alpha;
      });
    })());`));
    ok('lamp is brightest at the carriage and fades upward', falloff[0] + 2 >= falloff[1] && falloff[1] > falloff[2] && falloff[2] >= falloff[3], JSON.stringify(falloff));
    ok('clean icon controls', b.buttons.length === 3 && b.buttons.every(x => !x.text) && b.buttons[2].label === 'Standard view', box);
    const shot = shotPath('notebook-typewriter-desktop');
    fs.writeFileSync(shot, Buffer.from((await c.send('Page.captureScreenshot', { format:'png' })).result.data, 'base64'));
    console.log('  shot ' + shot);
    await c.send('Input.insertText', { text: 'The warm light follows every word.' });
    await sleep(120);
    ok('fresh ink appears where new text was typed', await js("window._docxCtxs.find(c => c.app === 'nb')._tw.ghosts.length > 0"));
    await sleep(950);
    ok('fresh ink settles promptly', await js("window._docxCtxs.find(c => c.app === 'nb')._tw.ghosts.length === 0"));
    const typedShot = shotPath('notebook-typewriter-typed');
    fs.writeFileSync(typedShot, Buffer.from((await c.send('Page.captureScreenshot', { format:'png' })).result.data, 'base64'));
    console.log('  shot ' + typedShot);
    const marginRow = JSON.parse(await js(`return JSON.stringify((() => {
      const ed=document.getElementById('nb-page-editor'), p=document.createElement('p');
      p.id='margin-click-line'; p.textContent='Choose either edge of this line.'; ed.appendChild(p);
      const r=document.createRange(), sel=getSelection(); r.selectNodeContents(p); r.collapse(false);
      sel.removeAllRanges(); sel.addRange(r); document.dispatchEvent(new Event('selectionchange'));
      return {length:p.textContent.length};
    })());`));
    await sleep(500);
    const marginBounds = JSON.parse(await js(`return JSON.stringify((() => {
      const ed=document.getElementById('nb-page-editor'), p=document.getElementById('margin-click-line');
      const text=document.createRange(); text.selectNodeContents(p);
      const line=text.getBoundingClientRect(), box=ed.getBoundingClientRect();
      return {left:box.left-80,right:box.right+80,y:line.top+line.height/2};
    })());`));
    for (const [side, x, expected] of [['left', marginBounds.left, 0], ['right', marginBounds.right, marginRow.length]]) {
      await c.send('Input.dispatchMouseEvent', { type:'mousePressed', x, y:marginBounds.y, button:'left', clickCount:1 });
      await c.send('Input.dispatchMouseEvent', { type:'mouseReleased', x, y:marginBounds.y, button:'left', clickCount:1 });
      await sleep(250);
      const offset = await js(`return (() => { const p=document.getElementById('margin-click-line'), sel=getSelection(), r=document.createRange();
        if (!p.contains(sel.focusNode)) return -1;
        r.setStart(p,0); r.setEnd(sel.focusNode,sel.focusOffset); return r.toString().length; })()`);
      ok('clicking the ' + side + ' paper margin places the caret on that line', offset === expected, JSON.stringify({offset,expected}));
    }
    await js("document.getElementById('margin-click-line').remove(); 1");
    for (const size of [12, 27]) {
      await js(`const ed = document.getElementById('nb-page-editor');
        const sample = document.createElement('span'); sample.style.fontSize = '${size}px';
        sample.textContent = 'Caret at this size'; ed.appendChild(sample);
        const pick = document.createRange(), selection = getSelection();
        pick.setStart(sample.firstChild, sample.firstChild.length); pick.collapse(true);
        selection.removeAllRanges(); selection.addRange(pick); document.dispatchEvent(new Event('selectionchange')); 1`);
      await sleep(450);
      const caret = JSON.parse(await js(`return JSON.stringify((() => {
        const s = window._docxCtxs.find(c => c.app === 'nb')._tw;
        const node = s.ed.lastChild.firstChild, r = document.createRange();
        r.setStart(node, node.length - 1); r.setEnd(node, node.length);
        return {size:s.caret.fs, pill:s.px, expected:r.getBoundingClientRect().right - s.wrap.getBoundingClientRect().left};
      })());`));
      ok('carriage aligns beneath next character at ' + size + 'px', Math.abs(caret.size - size) < 1 && Math.abs(caret.pill - caret.expected) < 2, JSON.stringify(caret));
      await js("const ed=document.getElementById('nb-page-editor'); ed.lastChild.remove(); const r=document.createRange(),sel=getSelection(); r.selectNodeContents(ed); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); document.dispatchEvent(new Event('selectionchange')); 1");
      await sleep(250);
    }
    const rect = JSON.parse(await js(`return JSON.stringify((() => { const r=document.querySelector('.nbtw-full').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })());`));
    await c.send('Input.dispatchMouseEvent', { type:'mousePressed', x:rect.x, y:rect.y, button:'left', clickCount:1 });
    await c.send('Input.dispatchMouseEvent', { type:'mouseReleased', x:rect.x, y:rect.y, button:'left', clickCount:1 });
    await sleep(500);
    ok('expand fills only the browser tab', await js("!document.fullscreenElement && document.querySelector('.nbtw-on.nbtw-window')?.getBoundingClientRect().width >= innerWidth"));
    ok('full-window edit control appears', await js("getComputedStyle(document.querySelector('.nbtw-edit')).display !== 'none'"));
    const pill = JSON.parse(await js(`return JSON.stringify((() => {
      const s=window._docxCtxs.find(c=>c.app==='nb')._tw;
      return [...s.front.getContext('2d').getImageData(Math.round(s.px+12),Math.round(s.rule),1,1).data];
    })());`));
    ok('carriage pill is light tan', pill[0]>pill[1]+10 && pill[1]>pill[2]+10 && pill[1]>=205 && pill[1]<235, JSON.stringify(pill));
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false });
    await sleep(450);
    const arch = JSON.parse(await js(`return JSON.stringify((() => {
      const s=window._docxCtxs.find(c=>c.app==='nb')._tw, g=s.back.getContext('2d');
      const L=Math.min(s.H*.7,650), y=Math.round(s.rule-L*1.05), x=Math.round(s.px), edge=Math.round(L*.5);
      return [x-edge,x,x+edge].map(px=>g.getImageData(px,y,1,1).data[3]);
    })());`));
    ok('light reaches a high, rounded arch', arch[1]>10 && arch[1]>arch[0]*1.8 && arch[1]>arch[2]*1.8, JSON.stringify(arch));
    const windowShot = shotPath('notebook-typewriter-window');
    fs.writeFileSync(windowShot, Buffer.from((await c.send('Page.captureScreenshot', { format:'png' })).result.data, 'base64'));
    console.log('  shot ' + windowShot);
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    await js("document.querySelector('.nbtw-edit').click(); 1");
    ok('edit control switches to view', await js("document.getElementById('nb-page-editor').getAttribute('contenteditable') === 'false'"));
    await js("document.querySelector('.nbtw-edit').click(); 1");
    ok('edit control switches back to writing', await js("document.getElementById('nb-page-editor').getAttribute('contenteditable') === 'true'"));
    ok('hover has no host accent ring', await js("!document.querySelector('.nbtw-full').classList.contains('hoverfx-ol') && !document.querySelector('.nbtw-full').style.outline"));
    await c.send('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
    await c.send('Input.dispatchKeyEvent', { type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
    ok('Escape restores size and keeps Typewriter mode', await js("!document.querySelector('.nbtw-on.nbtw-window') && window.Notebook.typewriter.isOn('nb')"));
    ok('edit control hides outside full-window mode', await js("getComputedStyle(document.querySelector('.nbtw-edit')).display === 'none'"));
    await js(`const ed=document.getElementById('nb-page-editor');
      ed.innerHTML='<p>Another page.</p>'; window._docxOnLoad(ed.id,'another-page'); 1`);
    await sleep(350);
    await js(`const ed=document.getElementById('nb-page-editor');
      ed.innerHTML='<p>Returning to this page restores the typing position.</p>';
      window._docxOnLoad(ed.id,'daily-reminder'); 1`);
    await sleep(450);
    const reopened = JSON.parse(await js(`return JSON.stringify((() => {
      const s=window._docxCtxs.find(c=>c.app==='nb')._tw, sel=getSelection();
      return {selected:s.ed.contains(sel.focusNode),focused:document.activeElement===s.ed,
        bottom:s.caret?.bottom,rule:s.rule,x:s.caret?.x,pill:s.px};
    })());`));
    ok('reopening an entry restores its cursor and feeds the line to the rule',
      reopened.selected && reopened.focused && Math.abs(reopened.bottom-(reopened.rule-20))<4 && Math.abs(reopened.x-reopened.pill)<2,
      JSON.stringify(reopened));
    await c.send('Input.dispatchKeyEvent', { type:'keyDown', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
    await c.send('Input.dispatchKeyEvent', { type:'keyUp', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
    await sleep(450);
    const entered = JSON.parse(await js(`return JSON.stringify((() => {
      const s=window._docxCtxs.find(c=>c.app==='nb')._tw;
      return {bottom:s.caret?.bottom,rule:s.rule,x:s.caret?.x,pill:s.px,
        last:s.ed.lastElementChild?.outerHTML};
    })());`));
    ok('Enter puts the next empty line above the rule with its cursor aligned',
      Math.abs(entered.bottom-(entered.rule-20))<4 && Math.abs(entered.x-entered.pill)<2 && entered.last?.includes('br'),
      JSON.stringify(entered));
    for (let i=0; i<16; i++) {
      await c.send('Input.dispatchKeyEvent', { type:'keyDown', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
      await c.send('Input.dispatchKeyEvent', { type:'keyUp', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
    }
    await c.send('Input.insertText', { text:'Writing after the page feeds.' });
    await sleep(550);
    const fed = JSON.parse(await js(`return JSON.stringify((() => {
      const s=window._docxCtxs.find(c=>c.app==='nb')._tw;
      return {bottom:s.caret?.bottom,rule:s.rule,x:s.caret?.x,pill:s.px,
        scroll:s.wrap.scrollTop,max:s.wrap.scrollHeight-s.wrap.clientHeight};
    })());`));
    ok('rapid Enter and typing keep the active line above the rule',
      Math.abs(fed.bottom-(fed.rule-20))<4 && Math.abs(fed.x-fed.pill)<2 && fed.scroll>0,
      JSON.stringify(fed));
    await sleep(200);
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 820, deviceScaleFactor: 1, mobile: true });
    await sleep(500);
    const phone = JSON.parse(await js(`return JSON.stringify((() => { const s=window._docxCtxs.find(c => c.app==='nb')._tw; return {w:s.W,h:s.H,ratio:s.rule/s.H,hud:s.area.querySelector('.nbtw-hud').getBoundingClientRect().right}; })());`));
    ok('phone keeps the rule low and controls inside the window', phone.w > 300 && phone.ratio > .76 && phone.hud <= 390, JSON.stringify(phone));
    await js(`const ed = document.getElementById('nb-page-editor');
      ed.insertAdjacentHTML('beforeend', Array.from({length:30}, (_,i) => '<p>Line ' + i + ' reaches the end of the page.</p>').join(''));
      const last = ed.lastElementChild.firstChild, sel = getSelection(), range = document.createRange();
      range.setStart(last, last.length); range.collapse(true); sel.removeAllRanges(); sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange')); 1`);
    await sleep(450);
    const bottom = JSON.parse(await js(`return JSON.stringify((() => { const s=window._docxCtxs.find(c => c.app==='nb')._tw; return {bottom:s.caret?.bottom,rule:s.rule,scroll:s.wrap.scrollTop,max:s.wrap.scrollHeight-s.wrap.clientHeight}; })());`));
    ok('last line can reach the rule without clipping', bottom.bottom < bottom.rule - 12 && bottom.bottom > bottom.rule - 35, JSON.stringify(bottom));
    ok('below-rule preview remains visible but dim', await js("getComputedStyle(document.getElementById('nb-page-editor-wrap')).maskImage.includes('.38')"));
    await js(`const middle = document.getElementById('nb-page-editor').querySelectorAll('p')[20].firstChild;
      const pick = document.createRange(), selection = getSelection();
      pick.setStart(middle, middle.length); pick.collapse(true); selection.removeAllRanges(); selection.addRange(pick);
      document.dispatchEvent(new Event('selectionchange')); 1`);
    await sleep(450);
    const previewShot = shotPath('notebook-typewriter-preview');
    fs.writeFileSync(previewShot, Buffer.from((await c.send('Page.captureScreenshot', { format:'png' })).result.data, 'base64'));
    console.log('  shot ' + previewShot);
    await js("document.querySelector('.nbtw-full').click(); document.querySelector('.nbtw-exit').click(); 1");
    ok('standard icon exits cleanly from full-window mode', await js("!window.Notebook.typewriter.isOn('nb') && !document.querySelector('.nbtw-window')"));
  } finally { c.ws.close(); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });

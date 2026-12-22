'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const c = await connect({ mock: quantApi().mock });
  try {
    await c.send('Page.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `
      const fill = CanvasRenderingContext2D.prototype.fillRect;
      CanvasRenderingContext2D.prototype.fillRect = function(x, y, w, h) {
        if (this.fillStyle === 'rgba(0, 153, 193, 0.44)' && w > 5 && h > 0 && this.canvas.closest('[data-ch-box]')) window.profilePainted = true;
        return fill.call(this, x, y, w, h);
      };` });
    const { js, until, size, boot, tab } = driver(c);
    for (const width of [1280,820,390]) {
      await size(width, 900);
      await boot({ quant: true });
      await tab('charts');
      const ch = "document.querySelector('[data-charts]').__charts.active()";
      assert.ok(await until("document.querySelector('[data-charts]')?.__charts?.active()?.info().bars > 0", 30000), 'chart loaded');
      await js("var btn=Array.from(document.querySelectorAll('[data-ch-ind],.ch-indline')).find(b=>b.getBoundingClientRect().width);btn.click();");
      await js("window.cb=Array.from(document.querySelectorAll('[data-ch-kind=volumeProfile]')).find(b=>b.closest('[data-ch-indmenu]').hidden===false);if(!cb.checked) cb.click();");
      assert.ok(await until(ch + '.info().volumeProfile?.available', 15000), 'profile ready');
      await js("var rows=cb.closest('[data-ch-indmenu]').querySelector('[data-profile-setting=rows]'); rows.value=24;rows.dispatchEvent(new Event('change'));");
      assert.ok(await until('window.profilePainted === true', 5000), 'blue value-area rows drawn');
      await js("var input=cb.closest('[data-ch-indmenu]').querySelector('[data-profile-setting=valueArea]'); input.value=40;input.dispatchEvent(new Event('change'));");
      assert.equal(await js('return '+ch+'.info().volumeProfile.valueArea;'),40);
      assert.equal(await js('return '+ch+'.info().volumeProfile.resolution;'),24);
      assert.ok(await js("var el="+ch+".el.querySelector('[data-ch-profile]');return !el.hidden && el.getBoundingClientRect().right<=innerWidth+1 && el.innerText.includes('POC');"));
      assert.ok(await until(ch + ".el.querySelectorAll('.ch-tag[data-kind=profile]:not([style*=\"display: none\"])').length > 0"), 'axis prices drawn');
      await js(`window.chartUnderTest = ${ch};
        window.sample = () => chartUnderTest.info().volumeProfile;
        window.scale = chartUnderTest.chart().timeScale();
        window.beforeZoom = sample();
        const box = chartUnderTest.el.querySelector('[data-ch-box]');
        const rect = box.getBoundingClientRect();
        window.wheel = deltaY => box.dispatchEvent(new WheelEvent('wheel', {
          clientX: rect.x + rect.width / 2, clientY: rect.y + 60, deltaY, bubbles: true, cancelable: true,
        }));
        for (let i = 0; i < 5; i++) wheel(-120);`);
      assert.ok(await until('sample().bars < beforeZoom.bars'), 'zoom in narrows the sample');
      if (width === 1280) {
      await js(`window.zoomProfile = sample();
        const zoom = scale.getVisibleLogicalRange();
        window.delta = Math.max(4, Math.round((zoom.to - zoom.from) / 3));
        window.pan = distance => {
          const view = scale.getVisibleLogicalRange();
          scale.setVisibleLogicalRange({ from: view.from + distance, to: view.to + distance });
        };
        pan(-delta);`);
      assert.ok(await until('sample().firstTime < zoomProfile.firstTime'), 'pan backward changes the sample');
      await js('window.olderSample = sample(); pan(delta);');
      assert.ok(await until('sample().firstTime > olderSample.firstTime && sample().lastTime > olderSample.lastTime'), 'pan forward advances the sample');
      }
      await js('window.narrow = sample().bars; wheel(120);');
      assert.ok(await until('sample().bars > narrow'), 'zoom out adds visible candles');
      await js("window.previousInterval = sample(); chartUnderTest.set({ tf: chartUnderTest.get().tf === '1h' ? '15m' : '1h' });");
      assert.ok(await until('sample()?.available && sample().bars !== previousInterval.bars', 20000), 'interval change rebuilds the profile');
      await js("Array.from(document.querySelectorAll('[data-ch-ind],.ch-indline')).find(b=>b.getBoundingClientRect().width).click();");
      const plot = await js(`const chart = ${ch};
        chart.el.querySelector('[data-ch-box]').scrollIntoView({ block: 'center' });
        const r = chart.el.querySelector('[data-ch-box]').getBoundingClientRect();
        return { x: Math.round(r.x + chart.geo.width() * .8), y: Math.round(r.y + chart.geo.y(chart.info().volumeProfile.poc)) };`);
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: plot.x, y: plot.y });
      assert.ok(await until(`!${ch}.el.querySelector('[data-ch-profile-hover]').hidden`, 2000), 'hovering the point of control displays its volume');
      assert.match(await js(`return ${ch}.el.querySelector('[data-ch-profile-hover]').textContent;`), /^Vol: [\d,.]+[KMB]?$/);
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: plot.x - 500, y: plot.y });
      assert.ok(await js(`return ${ch}.el.querySelector('[data-ch-profile-hover]').hidden;`), 'moving off the profile hides the readout');
      await js('cb.click();');
      assert.ok(await until(ch + '.info().volumeProfile == null', 5000));
      if (width === 1280) {
        const colors = await js(`const hit = performance.getEntriesByType('resource').find(r => r.name.includes('/ui/chart-profile.js'));   // the resource buffer holds 250 entries; TradeHub loads more
          const url = hit ? hit.name : new URL('TradeHub/ui/chart-profile.js', location.href).href;
          const { drawProfile } = await import(url);
          const profile = { rows: [{ low: 0, high: 1, volume: 2 }, { low: 1, high: 2, volume: 4 }],
            peak: 4, bottom: 0, top: 0, poc: NaN, vah: NaN, val: NaN, hoverIndex: 0 };
          const context = { fillStyle: '', setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
            fillRect() { this.colors.push(this.fillStyle); }, colors: [] };
          const target = { useMediaCoordinateSpace(draw) { draw({ context, mediaSize: { width: 300, height: 100 } }); } };
          drawProfile(target, profile, { y: price => 100 - price * 20 });
          const blueHover = [...context.colors];
          context.colors = [];
          profile.hoverIndex = 1;
          drawProfile(target, profile, { y: price => 100 - price * 20 });
          return JSON.stringify([blueHover, context.colors]);`);
        const [blueHover, grayHover] = JSON.parse(colors);
        assert.match(blueHover[0], /22, 172, 207/);   // ui/chart-profile.js's hover tones since 2026-12-06
        assert.match(grayHover[1], /156, 160, 177/);
        assert.notEqual(blueHover[0], grayHover[0]);
        assert.notEqual(blueHover[1], grayHover[1]);
        const tickResult = await js(`const hit = performance.getEntriesByType('resource').find(r => r.name.includes('/ui/chart-profile.js'));   // the resource buffer holds 250 entries; TradeHub loads more
          const url = hit ? hit.name : new URL('TradeHub/ui/chart-profile.js', location.href).href;
          const { profileStudy } = await import(url);
          const candles = [{ t: 1, l: 10, h: 12, v: 5 }];
          let paints = 0;
          const study = profileStudy({ options: () => ({ symbol: 'SPY', indicators: [{ type: 'volumeProfile' }] }),
            series: () => candles, primitive: () => ({ set: () => paints++ }), paintTags: () => {} });
          study.paint(true);
          candles[0].v += 10;
          study.schedule();
          candles[0].v += 15;
          study.schedule();
          await new Promise(requestAnimationFrame);
          const result = [study.info().total, paints];
          study.clear();
          return JSON.stringify(result);`);
        assert.deepEqual(JSON.parse(tickResult), [30, 2], 'live changes within a candle share one frame');
      }
      console.log(width+'px passed');
    }
  } finally { c.ws.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});


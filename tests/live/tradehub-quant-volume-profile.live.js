'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const c = await connect({ mock: quantApi().mock });
  try {
    await c.send('Page.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    const { js, until, size, boot, tab } = driver(c);
    for (const width of [1280,820,390]) {
      await size(width, 900);
      await boot({ quant: true });
      await tab('charts');
      const ch = "document.querySelector('[data-charts]').__charts.active()";
      await until(ch + '.info().bars > 0', 25000);
      await js("var btn=Array.from(document.querySelectorAll('[data-ch-ind],.ch-indline')).find(b=>b.getBoundingClientRect().width);btn.click();");
      await js("window.cb=Array.from(document.querySelectorAll('[data-ch-kind=volumeProfile]')).find(b=>b.closest('[data-ch-indmenu]').hidden===false);if(!cb.checked) cb.click();");
      await until(ch + '.info().volumeProfile?.available', 15000);
      await js("var rows=cb.closest('[data-ch-indmenu]').querySelector('[data-profile-setting=rows]'); rows.value=24;rows.dispatchEvent(new Event('change'));");
      assert.equal(await js('return '+ch+'.info().volumeProfile.resolution;'),24);
      assert.ok(await js("var el="+ch+".el.querySelector('[data-ch-profile]');return !el.hidden && el.getBoundingClientRect().right<=innerWidth+1 && el.innerText.includes('POC');"));
      await js('cb.click();');
      await until(ch + '.info().volumeProfile == null', 5000);
      console.log(width+'px passed');
    }
  } finally { c.ws.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});


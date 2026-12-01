const { connect } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi(); const c = await connect({ mock: api.mock }); const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Log.enable').catch(()=>{});
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push('CON ' + JSON.stringify(m.params.args.map(a => a.value || a.description)).slice(0, 300));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errs.push('LOG ' + m.params.entry.text.slice(0, 200) + ' ' + (m.params.entry.url || ''));
  });
  const { boot } = driver(c);
  try { await boot({ quant: true }); console.log('rendered'); } catch (e) { console.log(e.message); }
  console.log(errs.slice(0, 12).join('\n')); c.ws.close(); process.exit(0);
})();

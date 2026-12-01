const { connect } = require('./cdp.js');
(async () => { const c = await connect({}); await c.send('Network.enable'); await c.send('Network.clearBrowserCache'); console.log('cleared'); c.ws.close(); process.exit(0); })().catch(e => { console.log(e.message); process.exit(1); });

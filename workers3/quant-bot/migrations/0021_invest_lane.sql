-- Batch 7 F4 (A1-Priv docs/TradeHub/quant-roles.md, Tony 2026-12-08): the Invest Trader also trades the Scanner's
-- Invest "accumulate" tranches as a fifth lane. The nightly ideas job (A1-Priv tools/quant-ideas.mjs) puts each new
-- tranche in quant-api's signal ledger (horizon 'invest', verdict GO, entry the close, stop the plan's invalidation);
-- lib/scanner.js takes it in the first two hours of the next session, long only, with the plan's 2 R as target 1 and a
-- six-month time exit. Like the other lanes it takes no strategy slot and is judged by the same keep / stop rules.
INSERT OR IGNORE INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, run_id, created, updated) VALUES
 ('scanner-invest', 1, 'scanner-invest-1', 'Scanner Invest, accumulate', 'paper',
  '{"v":2,"id":"scanner-invest","version":1,"name":"Scanner Invest, accumulate","source":"scanner","scanner":{"verdicts":["GO"],"horizon":"invest"},"horizon":"invest","timeframe":"1d","side":"long","universe":{"symbols":[]},"entry":{},"exit":{"any":[{"stop":"setup"},{"target":"r","value":2},{"bars":126}]},"sizing":{"kind":"conviction","min":0.25,"max":0.75},"maxPositions":3,"thesis":"The Scanner''s Invest accumulate tranches (a confirmed turn after a pullback in SPY or QQQ), bought at the close''s price with the plan''s invalidation as the stop, the 2 R target as target 1, out within six months."}',
  '{"pass":true,"reasons":[],"scanner":true}', '[]', NULL, NULL, 1796774400000, 1796774400000);
INSERT OR IGNORE INTO strategy_life (id, version, stage, since, trial_from, updated)
 VALUES ('scanner-invest', 1, 'paper', 1796774400000, 1796774400000, 1796774400000);

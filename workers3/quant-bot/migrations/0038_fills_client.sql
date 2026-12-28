-- 2026-12-28: a trade's own fills are read by its order id (lib/splits.js, lib/orders.js); without this each read scanned them all.
CREATE INDEX IF NOT EXISTS bot_fills_client ON bot_fills (client_id);

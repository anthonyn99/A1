-- 2027-01-01: the shadow list's "has anything changed" check counted every strategy and every shadow record each time it was asked (lib/shadow.js getShadow).
CREATE INDEX IF NOT EXISTS shadow_open_at ON shadow_open (at);
CREATE INDEX IF NOT EXISTS strategies_updated ON strategies (updated);

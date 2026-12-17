-- Batch 16 HR3 (A1-Priv docs/TradeHub/helios-refine-6.md): an idea of Tony's is settled by the run that tests it, not by the
-- claim, so a failed run puts it back (lib/tony-ideas.js). Additive.
ALTER TABLE research_requests ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;   -- failed runs that were about the request itself
ALTER TABLE research_requests ADD COLUMN picked TEXT;                        -- who chose the desk: tony | words | open (the Scout decides)
ALTER TABLE research_requests ADD COLUMN done_at INTEGER;                    -- null while it waits or runs
ALTER TABLE research_requests ADD COLUMN outcome TEXT;                       -- passed | refused | no-edge | untestable | failed | withdrawn
ALTER TABLE research_requests ADD COLUMN path TEXT;                          -- JSON { words, read, why, verdict, untestable, from, note, run, results }
-- "Research now" requests from before this were finished by their claim.
UPDATE research_requests SET done_at = claimed_at WHERE claimed_at IS NOT NULL;

-- Where each lead and sale came from (worker/channel.js), for the weekly ROI
-- sheet (worker/roi.js). Applied to the nae-enrolments D1 database on
-- 14 Dec 2026, before the code that writes them was deployed. Only added
-- columns, all empty for older rows: nothing that reads these tables changes.
--
--   channel  one of channel.js CHANNELS: meta_ads, social, search, ...
--   src      the touches the page sent, as JSON: {"f":{...},"last":{...}}
--   heard    the answer to "How did you hear about us?", if given

ALTER TABLE leads      ADD COLUMN channel TEXT;
ALTER TABLE leads      ADD COLUMN src     TEXT;
ALTER TABLE leads      ADD COLUMN heard   TEXT;
ALTER TABLE enrolments ADD COLUMN channel TEXT;
ALTER TABLE enrolments ADD COLUMN src     TEXT;
ALTER TABLE enrolments ADD COLUMN heard   TEXT;
CREATE INDEX IF NOT EXISTS leads_created      ON leads(created_at);
CREATE INDEX IF NOT EXISTS enrolments_created ON enrolments(created_at);

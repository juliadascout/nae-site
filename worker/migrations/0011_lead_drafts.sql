-- Follow-up emails written for Kalleigh to check (Jules, 16 Dec 2026: "all
-- messages should be held for human review by Kalleigh"). The apps' Worker
-- (nae-inc worker/followups.js) writes a draft when a lead is due a
-- follow-up; nothing is emailed to the lead until a person presses Send on
-- it in the apps. Only adds a table: nothing that reads the other tables
-- changes.
--
-- Personal data (a name, an address, the words of an email to them): here
-- and never in git. A draft is deleted a year after it was decided, like a
-- question (nae-inc followups.js purge).
--
-- Run once:  npx wrangler d1 execute nae-enrolments --remote --file=worker/migrations/0011_lead_drafts.sql

CREATE TABLE IF NOT EXISTS lead_drafts (
  id          TEXT PRIMARY KEY,
  lead_id     TEXT NOT NULL,
  email       TEXT NOT NULL,         -- who it is for, as it was when written
  step        TEXT NOT NULL,         -- which follow-up: check-in, course, close, courses-to-learn, ...
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,         -- what the system wrote, kept as written
  created_at  TEXT NOT NULL,
  -- waiting -> sent | skipped | stopped | expired (the lead enrolled, was
  -- marked, or withdrew consent before anybody decided)
  status      TEXT NOT NULL DEFAULT 'waiting',
  decided_at  TEXT,
  decided_by  TEXT,                  -- an account email
  sent_subject TEXT,                 -- what actually went, if a person changed it
  sent_body   TEXT,
  edited      INTEGER NOT NULL DEFAULT 0,   -- 1 if it was changed before sending
  message_id  TEXT,                  -- Email Service's id for what went
  alerted_at  TEXT                   -- when Kalleigh was told it was waiting
);
-- One draft per lead per step, ever: a step is never written twice.
CREATE UNIQUE INDEX IF NOT EXISTS lead_drafts_step ON lead_drafts(lead_id, step);
CREATE INDEX IF NOT EXISTS lead_drafts_status ON lead_drafts(status, created_at);

-- Applications to teach, from the website's /teach-with-us/ page, as applied
-- to the nae-enrolments D1 database (worker/instructors.js). Personal data:
-- here, never in git. Read by staff through the apps (nae-inc
-- /api/leads/instructors.csv). Deleted after a year; the network address is
-- cleared after a day. Not linked to leads: applying for work is not a sale.

CREATE TABLE IF NOT EXISTS instructor_applications (
  id           TEXT PRIMARY KEY,
  created_at   TEXT NOT NULL,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL,
  phone        TEXT NOT NULL,
  diploma      TEXT NOT NULL,          -- yes / no: college diploma in esthetics or cosmetology
  trained      TEXT NOT NULL,          -- where they trained and what they finished with
  years        TEXT NOT NULL,          -- years in the beauty industry, as a range
  clients      TEXT NOT NULL,          -- yes / no: at least 30 clients
  taught       TEXT NOT NULL,          -- taught before, and where
  taught_where TEXT,
  courses      TEXT NOT NULL,          -- JSON { courseId: "now" | "prep" | "learn" }; absent = no
  studios      TEXT NOT NULL,          -- JSON list of location ids
  hours        TEXT NOT NULL,          -- hours a week, as a range
  unavailable  TEXT,                   -- days or times they cannot teach
  blocks       TEXT NOT NULL,          -- yes / no: full-day blocks of up to 6 hours
  notice       TEXT NOT NULL,          -- notice needed for class dates
  contractor   TEXT NOT NULL,          -- yes / no: part-time independent contract work
  format       TEXT NOT NULL,          -- yes / no: online theory chat + in-person practicals
  noncompete   TEXT NOT NULL,          -- No / Yes / Not sure
  link         TEXT,                   -- resume, portfolio or social link
  ip           TEXT,                   -- cleared after a day
  stage        TEXT NOT NULL DEFAULT 'new',
  stage_since  TEXT NOT NULL,
  note         TEXT
);

CREATE INDEX IF NOT EXISTS instructor_app_created ON instructor_applications(created_at);
CREATE INDEX IF NOT EXISTS instructor_app_ip      ON instructor_applications(ip, created_at);
CREATE INDEX IF NOT EXISTS instructor_app_email   ON instructor_applications(email);

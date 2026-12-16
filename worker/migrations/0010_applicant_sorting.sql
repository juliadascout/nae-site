-- Sorting applications to teach (Jules, 16 Dec 2026). An applicant who can
-- teach two courses in two subjects gets the booking link and shows in the
-- apps' Contacts as an applicant (qualified = 1). One who does not, and ticked
-- the course-news box (marketing = 1, CASL express consent), becomes a lead,
-- linked here by lead_id. Every statement only adds.

ALTER TABLE instructor_applications ADD COLUMN qualified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE instructor_applications ADD COLUMN marketing INTEGER NOT NULL DEFAULT 0;
ALTER TABLE instructor_applications ADD COLUMN lead_id TEXT;
CREATE INDEX IF NOT EXISTS instructor_app_qualified ON instructor_applications(qualified, created_at);

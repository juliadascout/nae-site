-- The pop-up instructor role is taught in the applicant's own salon (Julia,
-- 16 Dec 2026). Their answers about it, as JSON: city, rate, maps, social,
-- space, phu, insurance, stations, facilities. NULL for the studio roles.
ALTER TABLE instructor_applications ADD COLUMN salon TEXT;

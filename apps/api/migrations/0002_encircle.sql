-- Separate, short-lived consent for the Encircle 2026 season.
CREATE TABLE encircle_enrollments (
  athlete TEXT PRIMARY KEY,
  consent_until INTEGER NOT NULL
);

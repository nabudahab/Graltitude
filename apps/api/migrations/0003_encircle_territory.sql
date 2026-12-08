-- Prior enrollments authorized organizer-only imports. Sharing starts with a new opt-in.
CREATE TABLE encircle_public (
  athlete TEXT PRIMARY KEY REFERENCES encircle_enrollments(athlete) ON DELETE CASCADE,
  rider TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  generation TEXT NOT NULL,
  revision TEXT,
  published_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE encircle_territory (
  rider TEXT NOT NULL REFERENCES encircle_public(rider) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (rider, part)
);

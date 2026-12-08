ALTER TABLE encircle_public ADD COLUMN queued_at INTEGER NOT NULL DEFAULT 0;
CREATE TABLE encircle_progress (
  rider TEXT NOT NULL REFERENCES encircle_public(rider) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  data BLOB NOT NULL,
  saved INTEGER NOT NULL,
  PRIMARY KEY (rider, part)
);

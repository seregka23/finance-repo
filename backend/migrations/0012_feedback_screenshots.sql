CREATE TABLE feedback_screenshots (
  id TEXT PRIMARY KEY NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 1048576)
) STRICT;

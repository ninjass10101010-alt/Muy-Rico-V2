-- Weekly hero photo: per-drop hero image URL (uploaded via /api/upload → R2).
-- When set, weekly.html renders it as the photo hero (scrim + kicker + title overlay);
-- when null, the existing gradient/theme hero fallback applies.
ALTER TABLE weekly_drops ADD COLUMN hero_image_url TEXT;
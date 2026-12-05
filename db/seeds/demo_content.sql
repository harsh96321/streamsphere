-- Synthetic demo titles only. No real media; storage keys point at the sandbox store.
INSERT INTO content (slug,title,synopsis,release_year,required_plan,status,duration_seconds,published_at) VALUES
 ('harbor-lights','Harbor Lights','A night-shift ferry pilot uncovers a smuggling ring.',2021,'free','published',5400,now()),
 ('the-quiet-orbit','The Quiet Orbit','A crew drifts toward a signal that should not exist.',2023,'standard','published',6300,now()),
 ('field-notes','Field Notes','A year inside a salt-flat research station.',2020,'free','published',3600,now()),
 ('paper-moons','Paper Moons','Two rival animators share one studio and one deadline.',2022,'standard','published',4800,now()),
 ('deep-signal','Deep Signal','Premium-only director cut of a cult sci-fi thriller.',2019,'premium','published',7200,now()),
 ('unreleased-pilot','Unreleased Pilot','Draft title, hidden from the catalog.',2025,'standard','draft',NULL,NULL);

INSERT INTO content_categories SELECT c.id, g.id FROM content c JOIN categories g ON
  (c.slug IN ('harbor-lights','paper-moons') AND g.slug = 'drama') OR
  (c.slug IN ('field-notes') AND g.slug = 'documentary') OR
  (c.slug IN ('the-quiet-orbit','deep-signal') AND g.slug = 'sci-fi') OR
  (c.slug = 'paper-moons' AND g.slug = 'animation');

INSERT INTO media_assets (content_id, kind, label, storage_key, mime_type, size_bytes, status)
SELECT c.id, 'rendition', r.label, 'media/' || c.slug || '/' || r.label || '/index.m3u8', 'application/vnd.apple.mpegurl', 1000000, 'validated'
FROM content c CROSS JOIN (VALUES ('480p'),('720p')) AS r(label) WHERE c.status = 'published';

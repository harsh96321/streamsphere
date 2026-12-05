INSERT INTO plans (code, name, tier_rank, max_streams, price_cents) VALUES
  ('free','Free',0,1,0), ('standard','Standard',1,2,799), ('premium','Premium',2,4,1299);

INSERT INTO categories (slug, name) VALUES
  ('drama','Drama'), ('documentary','Documentary'), ('sci-fi','Sci-Fi'), ('comedy','Comedy'), ('animation','Animation');

INSERT INTO content_transitions VALUES
  ('draft','in_review'), ('in_review','draft'), ('in_review','published'),
  ('published','archived'), ('archived','draft');
INSERT INTO job_transitions VALUES
  ('queued','running'), ('running','succeeded'), ('running','failed'), ('running','queued'),
  ('failed','queued'), ('failed','dead'), ('dead','queued');
INSERT INTO session_transitions VALUES
  ('active','ended'), ('active','expired'), ('active','revoked');

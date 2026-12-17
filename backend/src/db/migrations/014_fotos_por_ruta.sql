-- Support photo authorization lookups without moving or changing files.
CREATE INDEX idx_fotos_url ON fotos (url);
CREATE INDEX idx_tickets_foto_url ON tickets (foto_url);

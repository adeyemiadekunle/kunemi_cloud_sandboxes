ALTER TABLE sandboxes
    ADD COLUMN profile TEXT NOT NULL DEFAULT 'shell'
        CHECK (profile IN ('shell', 'codex', 'claude')),
    ADD COLUMN image_ref TEXT;

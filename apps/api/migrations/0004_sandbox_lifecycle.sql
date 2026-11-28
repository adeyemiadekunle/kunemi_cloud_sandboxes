ALTER TABLE sandboxes
    ADD COLUMN ttl_seconds BIGINT NOT NULL DEFAULT 3600
        CHECK (ttl_seconds BETWEEN 3600 AND 86400),
    ADD COLUMN on_timeout TEXT NOT NULL DEFAULT 'delete'
        CHECK (on_timeout IN ('stop', 'delete')),
    ADD COLUMN retry_at BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN checked_at BIGINT NOT NULL DEFAULT 0;

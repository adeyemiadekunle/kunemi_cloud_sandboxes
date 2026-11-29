ALTER TABLE sandboxes
    DROP CONSTRAINT sandboxes_profile_check,
    ADD CONSTRAINT sandboxes_profile_check
        CHECK (profile IN ('shell', 'codex', 'claude', 'opencode', 'antigravity'));

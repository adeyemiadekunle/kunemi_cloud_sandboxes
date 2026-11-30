CREATE TABLE user_secrets (
    owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (
        name IN (
            'ANTHROPIC_API_KEY',
            'OPENAI_API_KEY',
            'GEMINI_API_KEY',
            'OPENCODE_API_KEY',
            'GITHUB_TOKEN',
            'GIT_SIGNING_KEY'
        )
    ),
    value TEXT NOT NULL,
    updated BIGINT NOT NULL,
    PRIMARY KEY (owner, name)
);

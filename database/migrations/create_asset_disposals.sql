-- Dispose Asset Report — records disposed assets and PC hardware replacements.
CREATE TABLE IF NOT EXISTS asset_disposals (
    id              BIGSERIAL PRIMARY KEY,
    company_id      INTEGER REFERENCES companies (id) ON DELETE SET NULL,
    location_id     INTEGER REFERENCES locations (id) ON DELETE SET NULL,
    asset_category  TEXT NOT NULL,
    asset_id        INTEGER,
    asset_tag       TEXT,
    brand           TEXT,
    model           TEXT,
    serial_number   TEXT,
    previous_holder TEXT,
    dispose_reason  TEXT NOT NULL DEFAULT 'disposed',
    dispose_notes   TEXT,
    disposed_on     DATE NOT NULL DEFAULT CURRENT_DATE,
    is_replacement  BOOLEAN NOT NULL DEFAULT FALSE,
    replaced_by_asset_tag TEXT,
    old_specs       JSONB,
    new_specs       JSONB,
    replacement_id  INTEGER,
    created_by      INTEGER REFERENCES users (id) ON DELETE SET NULL,
    updated_by      INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_asset_disposals_company ON asset_disposals (company_id);
CREATE INDEX IF NOT EXISTS idx_asset_disposals_category ON asset_disposals (asset_category);
CREATE INDEX IF NOT EXISTS idx_asset_disposals_asset ON asset_disposals (asset_category, asset_id);
CREATE INDEX IF NOT EXISTS idx_asset_disposals_disposed_on ON asset_disposals (disposed_on DESC);
CREATE INDEX IF NOT EXISTS idx_asset_disposals_replacement ON asset_disposals (is_replacement)
    WHERE is_replacement = TRUE;

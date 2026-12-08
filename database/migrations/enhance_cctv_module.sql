-- Enhance existing CCTV module for spreadsheet inventory parity.
-- Additive only — does not drop existing CCTV tables or data.

ALTER TABLE cctv_recorders
  ADD COLUMN IF NOT EXISTS additional_specification VARCHAR(120),
  ADD COLUMN IF NOT EXISTS additional_hdd_info TEXT,
  ADD COLUMN IF NOT EXISTS imei VARCHAR(32),
  ADD COLUMN IF NOT EXISTS recording_duration_days INTEGER,
  ADD COLUMN IF NOT EXISTS username VARCHAR(160);

ALTER TABLE cctv_cameras
  ADD COLUMN IF NOT EXISTS additional_specification VARCHAR(120),
  ADD COLUMN IF NOT EXISTS lens_specification VARCHAR(80),
  ADD COLUMN IF NOT EXISTS resolution VARCHAR(80),
  ADD COLUMN IF NOT EXISTS imei VARCHAR(32),
  ADD COLUMN IF NOT EXISTS is_sim_camera BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE cctv_maintenance
  ADD COLUMN IF NOT EXISTS next_maintenance_date DATE,
  ADD COLUMN IF NOT EXISTS equipment_label VARCHAR(180);

-- Widen serial columns for long Hikvision-style serials
ALTER TABLE cctv_recorders ALTER COLUMN serial_number TYPE VARCHAR(255);
ALTER TABLE cctv_cameras ALTER COLUMN serial_number TYPE VARCHAR(255);
ALTER TABLE cctv_network_devices ALTER COLUMN serial_number TYPE VARCHAR(255);

-- Encrypted device credentials (never store plaintext passwords)
CREATE TABLE IF NOT EXISTS cctv_credentials (
    id                      BIGSERIAL PRIMARY KEY,
    recorder_id             BIGINT NOT NULL UNIQUE REFERENCES cctv_recorders(id) ON DELETE CASCADE,
    username                VARCHAR(160),
    password_ciphertext     TEXT,
    verification_ciphertext TEXT,
    encryption_version      SMALLINT NOT NULL DEFAULT 1,
    created_by              BIGINT REFERENCES users(id) ON DELETE SET NULL,
    updated_by              BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cctv_creds_recorder ON cctv_credentials(recorder_id);

CREATE TABLE IF NOT EXISTS cctv_credential_access_logs (
    id                  BIGSERIAL PRIMARY KEY,
    credential_id       BIGINT NOT NULL REFERENCES cctv_credentials(id) ON DELETE CASCADE,
    actor_user_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
    action              VARCHAR(32) NOT NULL,
    ip_address          VARCHAR(45),
    user_agent          VARCHAR(255),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cctv_cred_logs_cred ON cctv_credential_access_logs(credential_id);
CREATE INDEX IF NOT EXISTS idx_cctv_cred_logs_created ON cctv_credential_access_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS cctv_settings (
    setting_key     VARCHAR(64) PRIMARY KEY,
    setting_value   TEXT NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO cctv_settings (setting_key, setting_value)
VALUES ('recording_warning_days', '14')
ON CONFLICT (setting_key) DO NOTHING;

-- Backfill recording_duration_days from text like "19 Days" / "19"
UPDATE cctv_recorders
SET recording_duration_days = NULLIF(
  regexp_replace(COALESCE(recording_duration, ''), '[^0-9]', '', 'g'),
  ''
)::INTEGER
WHERE recording_duration_days IS NULL
  AND recording_duration IS NOT NULL
  AND regexp_replace(COALESCE(recording_duration, ''), '[^0-9]', '', 'g') ~ '^[0-9]+$';

CREATE INDEX IF NOT EXISTS idx_cctv_recorders_duration_days
  ON cctv_recorders(recording_duration_days);

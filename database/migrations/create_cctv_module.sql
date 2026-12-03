-- CCTV module — Indra Group ITAMS
-- Additive only: does not drop or overwrite unrelated tables.

CREATE TABLE IF NOT EXISTS cctv_recorders (
    id                      BIGSERIAL PRIMARY KEY,
    asset_tag               VARCHAR(40) NOT NULL UNIQUE,
    company_id              BIGINT REFERENCES companies(id) ON DELETE SET NULL,
    location_id             BIGINT REFERENCES locations(id) ON DELETE SET NULL,
    site_name               VARCHAR(200) NOT NULL DEFAULT '',
    device_type             VARCHAR(40) NOT NULL DEFAULT 'DVR',
    brand                   VARCHAR(120),
    model                   VARCHAR(160),
    serial_number           VARCHAR(160),
    channel_capacity        INT,
    connected_camera_count  INT,
    hdd_capacity            VARCHAR(60),
    recording_duration      VARCHAR(60),
    ip_address              VARCHAR(80),
    installation_date       DATE,
    warranty_expiry         DATE,
    supplier                VARCHAR(160),
    operational_status      VARCHAR(40) NOT NULL DEFAULT 'working',
    remarks                 TEXT,
    legacy_source_id        INT,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    decommissioned_at       TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cctv_recorders_company ON cctv_recorders(company_id);
CREATE INDEX IF NOT EXISTS idx_cctv_recorders_location ON cctv_recorders(location_id);
CREATE INDEX IF NOT EXISTS idx_cctv_recorders_status ON cctv_recorders(operational_status);
CREATE INDEX IF NOT EXISTS idx_cctv_recorders_serial ON cctv_recorders(serial_number);

CREATE TABLE IF NOT EXISTS cctv_network_devices (
    id                      BIGSERIAL PRIMARY KEY,
    asset_tag               VARCHAR(40) NOT NULL UNIQUE,
    company_id              BIGINT REFERENCES companies(id) ON DELETE SET NULL,
    location_id             BIGINT REFERENCES locations(id) ON DELETE SET NULL,
    site_name               VARCHAR(200) NOT NULL DEFAULT '',
    device_type             VARCHAR(60) NOT NULL DEFAULT 'PoE Switch',
    brand                   VARCHAR(120),
    model                   VARCHAR(160),
    serial_number           VARCHAR(160),
    ip_address              VARCHAR(80),
    port_capacity           INT,
    floor                   VARCHAR(80),
    installation_date       DATE,
    warranty_expiry         DATE,
    invoice_no              VARCHAR(80),
    invoice_date            DATE,
    operational_status      VARCHAR(40) NOT NULL DEFAULT 'working',
    remarks                 TEXT,
    legacy_source_id        INT,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    decommissioned_at       TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cctv_network_company ON cctv_network_devices(company_id);
CREATE INDEX IF NOT EXISTS idx_cctv_network_serial ON cctv_network_devices(serial_number);

CREATE TABLE IF NOT EXISTS cctv_cameras (
    id                      BIGSERIAL PRIMARY KEY,
    asset_tag               VARCHAR(40) NOT NULL UNIQUE,
    company_id              BIGINT REFERENCES companies(id) ON DELETE SET NULL,
    location_id             BIGINT REFERENCES locations(id) ON DELETE SET NULL,
    site_name               VARCHAR(200) NOT NULL DEFAULT '',
    camera_type             VARCHAR(40) NOT NULL DEFAULT 'IP',
    floor                   VARCHAR(80),
    department              VARCHAR(120),
    physical_location       VARCHAR(200),
    brand                   VARCHAR(120),
    model                   VARCHAR(160),
    serial_number           VARCHAR(160),
    ip_address              VARCHAR(80),
    mac_address             VARCHAR(80),
    recorder_id             BIGINT REFERENCES cctv_recorders(id) ON DELETE SET NULL,
    network_device_id       BIGINT REFERENCES cctv_network_devices(id) ON DELETE SET NULL,
    switch_port             VARCHAR(40),
    installation_date       DATE,
    warranty_expiry         DATE,
    invoice_no              VARCHAR(80),
    invoice_date            DATE,
    operational_status      VARCHAR(40) NOT NULL DEFAULT 'working',
    remarks                 TEXT,
    legacy_source_id        INT,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    decommissioned_at       TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cctv_cameras_company ON cctv_cameras(company_id);
CREATE INDEX IF NOT EXISTS idx_cctv_cameras_recorder ON cctv_cameras(recorder_id);
CREATE INDEX IF NOT EXISTS idx_cctv_cameras_network ON cctv_cameras(network_device_id);
CREATE INDEX IF NOT EXISTS idx_cctv_cameras_serial ON cctv_cameras(serial_number);

CREATE TABLE IF NOT EXISTS cctv_contacts (
    id                      BIGSERIAL PRIMARY KEY,
    company_id              BIGINT REFERENCES companies(id) ON DELETE SET NULL,
    location_id             BIGINT REFERENCES locations(id) ON DELETE SET NULL,
    site_name               VARCHAR(200) NOT NULL DEFAULT '',
    service_person          VARCHAR(200),
    phone_primary           VARCHAR(40),
    phone_secondary         VARCHAR(40),
    service_provider        VARCHAR(160),
    remarks                 TEXT,
    legacy_source_id        INT,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cctv_contacts_site ON cctv_contacts(site_name);

CREATE TABLE IF NOT EXISTS cctv_maintenance (
    id                      BIGSERIAL PRIMARY KEY,
    equipment_type          VARCHAR(20) NOT NULL,
    equipment_id            BIGINT NOT NULL,
    asset_tag               VARCHAR(40),
    problem                 TEXT NOT NULL,
    reported_date           DATE NOT NULL DEFAULT CURRENT_DATE,
    assigned_technician     VARCHAR(160),
    service_provider        VARCHAR(160),
    action_taken            TEXT,
    repair_cost             NUMERIC(14, 2),
    completion_date         DATE,
    maintenance_status      VARCHAR(40) NOT NULL DEFAULT 'open',
    remarks                 TEXT,
    created_by              BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (equipment_type IN ('recorder', 'camera', 'network')),
    CHECK (maintenance_status IN ('open', 'in_progress', 'completed', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS idx_cctv_maint_equipment ON cctv_maintenance(equipment_type, equipment_id);
CREATE INDEX IF NOT EXISTS idx_cctv_maint_status ON cctv_maintenance(maintenance_status);

-- Normalize legacy status value (API also maps 'faulty' -> 'not_working' on read).
UPDATE cctv_recorders SET operational_status = 'not_working' WHERE operational_status = 'faulty';
UPDATE cctv_cameras SET operational_status = 'not_working' WHERE operational_status = 'faulty';
UPDATE cctv_network_devices SET operational_status = 'not_working' WHERE operational_status = 'faulty';

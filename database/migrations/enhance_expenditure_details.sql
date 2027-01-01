-- Expenditure Details: companion tables (app DB user may not own it_expenditures)

CREATE TABLE IF NOT EXISTS it_expenditure_invoice_meta (
    expenditure_id       BIGINT PRIMARY KEY REFERENCES it_expenditures(id) ON DELETE CASCADE,
    invoice_total_locked BOOLEAN NOT NULL DEFAULT FALSE,
    payment_reference    VARCHAR(120),
    cheque_no            VARCHAR(80),
    payment_remarks      TEXT,
    purchased_by         VARCHAR(160),
    source               VARCHAR(20) NOT NULL DEFAULT 'manual',
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS it_expenditure_asset_links (
    id                  BIGSERIAL PRIMARY KEY,
    expenditure_id      BIGINT NOT NULL REFERENCES it_expenditures(id) ON DELETE CASCADE,
    asset_category      VARCHAR(40) NOT NULL,
    asset_id            BIGINT NOT NULL,
    asset_tag           VARCHAR(80),
    purchase_company_id BIGINT,
    linked_amount_lkr   NUMERIC(14,2) NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (asset_category, asset_id)
);

CREATE INDEX IF NOT EXISTS idx_itx_asset_links_exp ON it_expenditure_asset_links (expenditure_id);

CREATE TABLE IF NOT EXISTS it_expenditure_payments (
    id                 BIGSERIAL PRIMARY KEY,
    expenditure_id     BIGINT NOT NULL REFERENCES it_expenditures(id) ON DELETE CASCADE,
    paid_on            DATE NOT NULL,
    amount_lkr         NUMERIC(14,2) NOT NULL CHECK (amount_lkr > 0),
    payment_reference  VARCHAR(120),
    cheque_no          VARCHAR(80),
    remarks            TEXT,
    created_by         BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_itx_payments_exp ON it_expenditure_payments (expenditure_id, paid_on);

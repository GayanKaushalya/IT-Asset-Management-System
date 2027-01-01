<?php

declare(strict_types=1);

namespace Indra\Itam\Services;

use PDO;

/**
 * Keep invoice-based expenditure records in sync with asset purchases.
 * One invoice per company + vendor + invoice number; never duplicates on edit.
 * Asset transfer does not rewrite historical purchase company or invoice totals.
 */
final class ExpenditureInvoiceSync
{
    /** @var array<string, string> */
    private const TABLES = [
        'laptop' => 'laptops',
        'mobile_phone' => 'mobile_phones',
        'pc' => 'pcs',
        'printer' => 'printers',
        'other' => 'other_assets',
    ];

    private static bool $schemaReady = false;

    public function __construct(private readonly PDO $pdo)
    {
    }

    public function ensureSchema(): void
    {
        if (self::$schemaReady) {
            return;
        }
        try {
            $this->pdo->query('SELECT 1 FROM it_expenditures LIMIT 1');
        } catch (\Throwable) {
            $sqlFile = dirname(__DIR__, 3) . DIRECTORY_SEPARATOR . 'database'
                . DIRECTORY_SEPARATOR . 'migrations' . DIRECTORY_SEPARATOR . 'create_it_expenditures.sql';
            if (is_file($sqlFile)) {
                $this->pdo->exec((string) file_get_contents($sqlFile));
            }
        }

        $creates = [
            "CREATE TABLE IF NOT EXISTS it_expenditure_invoice_meta (
                expenditure_id BIGINT PRIMARY KEY REFERENCES it_expenditures(id) ON DELETE CASCADE,
                invoice_total_locked BOOLEAN NOT NULL DEFAULT FALSE,
                payment_reference VARCHAR(120),
                cheque_no VARCHAR(80),
                payment_remarks TEXT,
                purchased_by VARCHAR(160),
                source VARCHAR(20) NOT NULL DEFAULT 'manual',
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )",
            "CREATE TABLE IF NOT EXISTS it_expenditure_asset_links (
                id BIGSERIAL PRIMARY KEY,
                expenditure_id BIGINT NOT NULL REFERENCES it_expenditures(id) ON DELETE CASCADE,
                asset_category VARCHAR(40) NOT NULL,
                asset_id BIGINT NOT NULL,
                asset_tag VARCHAR(80),
                purchase_company_id BIGINT,
                linked_amount_lkr NUMERIC(14,2) NOT NULL DEFAULT 0,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (asset_category, asset_id)
            )",
            'CREATE INDEX IF NOT EXISTS idx_itx_asset_links_exp ON it_expenditure_asset_links (expenditure_id)',
            "CREATE TABLE IF NOT EXISTS it_expenditure_payments (
                id BIGSERIAL PRIMARY KEY,
                expenditure_id BIGINT NOT NULL REFERENCES it_expenditures(id) ON DELETE CASCADE,
                paid_on DATE NOT NULL,
                amount_lkr NUMERIC(14,2) NOT NULL CHECK (amount_lkr > 0),
                payment_reference VARCHAR(120),
                cheque_no VARCHAR(80),
                remarks TEXT,
                created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )",
            'CREATE INDEX IF NOT EXISTS idx_itx_payments_exp ON it_expenditure_payments (expenditure_id, paid_on)',
        ];
        foreach ($creates as $sql) {
            $this->pdo->exec($sql);
        }
        self::$schemaReady = true;
    }

    /** @param array<string, mixed> $fields */
    public function saveMeta(int $expenditureId, array $fields): void
    {
        $this->ensureSchema();
        $cur = $this->metaFor($expenditureId);
        $locked = array_key_exists('invoice_total_locked', $fields)
            ? $fields['invoice_total_locked']
            : ($cur['invoice_total_locked'] ?? false);
        $lockedSql = ($locked === true || $locked === 1 || $locked === '1' || $locked === 't' || $locked === 'true')
            ? 'true' : 'false';
        $this->pdo->prepare(
            'INSERT INTO it_expenditure_invoice_meta (
                expenditure_id, invoice_total_locked, payment_reference, cheque_no,
                payment_remarks, purchased_by, source, updated_at
             ) VALUES (
                :id, :locked, :ref, :chq, :prm, :user, :source, NOW()
             )
             ON CONFLICT (expenditure_id) DO UPDATE SET
                invoice_total_locked = EXCLUDED.invoice_total_locked,
                payment_reference = COALESCE(EXCLUDED.payment_reference, it_expenditure_invoice_meta.payment_reference),
                cheque_no = COALESCE(EXCLUDED.cheque_no, it_expenditure_invoice_meta.cheque_no),
                payment_remarks = COALESCE(EXCLUDED.payment_remarks, it_expenditure_invoice_meta.payment_remarks),
                purchased_by = COALESCE(EXCLUDED.purchased_by, it_expenditure_invoice_meta.purchased_by),
                source = COALESCE(EXCLUDED.source, it_expenditure_invoice_meta.source),
                updated_at = NOW()'
        )->execute([
            'id' => $expenditureId,
            'locked' => $lockedSql,
            'ref' => $fields['payment_reference'] ?? ($cur['payment_reference'] ?? null),
            'chq' => $fields['cheque_no'] ?? ($cur['cheque_no'] ?? null),
            'prm' => $fields['payment_remarks'] ?? ($cur['payment_remarks'] ?? null),
            'user' => $fields['purchased_by'] ?? ($cur['purchased_by'] ?? null),
            'source' => $fields['source'] ?? ($cur['source'] ?? 'manual'),
        ]);
    }

    /** @return array<string, mixed> */
    public function metaFor(int $expenditureId): array
    {
        $stmt = $this->pdo->prepare('SELECT * FROM it_expenditure_invoice_meta WHERE expenditure_id = :id');
        $stmt->execute(['id' => $expenditureId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return is_array($row) ? $row : [];
    }

    /** @param array<string, mixed> $fields */
    public function writeMeta(int $expenditureId, array $fields): void
    {
        $this->ensureSchema();
        $locked = $fields['invoice_total_locked'] ?? false;
        $lockedSql = ($locked === true || $locked === 1 || $locked === '1' || $locked === 't' || $locked === 'true')
            ? 'true' : 'false';
        $this->pdo->prepare(
            'INSERT INTO it_expenditure_invoice_meta (
                expenditure_id, invoice_total_locked, payment_reference, cheque_no,
                payment_remarks, purchased_by, source, updated_at
             ) VALUES (
                :id, :locked, :ref, :chq, :prm, :user, :source, NOW()
             )
             ON CONFLICT (expenditure_id) DO UPDATE SET
                invoice_total_locked = EXCLUDED.invoice_total_locked,
                payment_reference = EXCLUDED.payment_reference,
                cheque_no = EXCLUDED.cheque_no,
                payment_remarks = EXCLUDED.payment_remarks,
                purchased_by = EXCLUDED.purchased_by,
                source = EXCLUDED.source,
                updated_at = NOW()'
        )->execute([
            'id' => $expenditureId,
            'locked' => $lockedSql,
            'ref' => $fields['payment_reference'] ?? null,
            'chq' => $fields['cheque_no'] ?? null,
            'prm' => $fields['payment_remarks'] ?? null,
            'user' => $fields['purchased_by'] ?? null,
            'source' => $fields['source'] ?? 'manual',
        ]);
    }

    /**
     * @param array<string, mixed> $asset
     * @param array<string, mixed> $user
     */
    public function syncFromAsset(string $category, array $asset, array $user): void
    {
        if (! isset(self::TABLES[$category])) {
            return;
        }
        $this->ensureSchema();

        $assetId = (int) ($asset['id'] ?? 0);
        if ($assetId < 1) {
            return;
        }

        $invoice = trim((string) ($asset['invoice_no'] ?? ''));
        $existingLink = $this->findLink($category, $assetId);

        if ($invoice === '') {
            if ($existingLink !== null) {
                $this->unlinkAsset($category, $assetId, (int) $existingLink['expenditure_id']);
                $this->deleteOrphanAssetInvoice((int) $existingLink['expenditure_id']);
            }
            return;
        }

        // Invoice tracking is for this year's purchases only. Last-year assets stay on Overview.
        if (! $this->isTrackedPurchase($asset)) {
            if ($existingLink !== null) {
                $this->unlinkAsset($category, $assetId, (int) $existingLink['expenditure_id']);
                $this->deleteOrphanAssetInvoice((int) $existingLink['expenditure_id']);
            }
            return;
        }

        $linkedHeader = null;
        if ($existingLink !== null) {
            $linkedHeader = $this->findHeaderById((int) $existingLink['expenditure_id']);
        }

        // Keep the original purchase company after a later company transfer.
        $histCompanyId = $linkedHeader !== null
            ? (int) $linkedHeader['company_id']
            : (int) ($asset['company_id'] ?? 0);
        if ($histCompanyId < 1) {
            return;
        }

        $vendor = $this->vendorName($asset);
        $uid = isset($user['id']) ? (int) $user['id'] : null;
        $amount = round((float) ($asset['purchase_amount_lkr'] ?? $asset['amount'] ?? 0), 2);
        $date = $this->dateOrToday($asset['purchase_date'] ?? $asset['date'] ?? null);
        $holder = trim((string) (
            $asset['allocated_person'] ?? $asset['pc_name'] ?? $asset['user_name'] ?? ''
        ));
        $desc = $this->assetDescription($category, $asset);
        $purchaseCompanyId = $existingLink !== null && ! empty($existingLink['purchase_company_id'])
            ? (int) $existingLink['purchase_company_id']
            : (int) ($asset['company_id'] ?? $histCompanyId);

        $target = null;
        if ($linkedHeader !== null
            && strcasecmp(trim((string) ($linkedHeader['invoice_no'] ?? '')), $invoice) === 0
        ) {
            $target = $linkedHeader;
        } else {
            $target = $this->findInvoice($histCompanyId, $vendor, $invoice);
        }
        $expId = $target !== null ? (int) $target['id'] : 0;

        $ownTx = ! $this->pdo->inTransaction();
        if ($ownTx) {
            $this->pdo->beginTransaction();
        }
        try {
            if ($expId < 1) {
                $expId = $this->insertInvoice([
                    'company_id' => $histCompanyId,
                    'location_id' => ((int) ($asset['location_id'] ?? 0)) ?: null,
                    'department_id' => ((int) ($asset['department_id'] ?? 0)) ?: null,
                    'supplier_id' => ((int) ($asset['supplier_id'] ?? 0)) ?: null,
                    'supplier_name' => $vendor !== '' ? $vendor : null,
                    'invoice_no' => $invoice,
                    'expense_date' => $date,
                    'purchased_by' => $holder !== '' ? $holder : null,
                    'remarks' => trim((string) ($asset['notes'] ?? $asset['other'] ?? '')) ?: null,
                    'description' => $desc,
                    'amount' => $amount,
                    'category' => $category,
                    'uid' => $uid,
                ]);
            } else {
                $this->pdo->prepare(
                    'UPDATE it_expenditures SET
                        location_id = COALESCE(location_id, :location_id),
                        department_id = COALESCE(department_id, :department_id),
                        supplier_id = COALESCE(:supplier_id, supplier_id),
                        supplier_name = COALESCE(NULLIF(:supplier_name, \'\'), supplier_name),
                        updated_by = :uid,
                        updated_at = NOW()
                     WHERE id = :id'
                )->execute([
                    'location_id' => ((int) ($asset['location_id'] ?? 0)) ?: null,
                    'department_id' => ((int) ($asset['department_id'] ?? 0)) ?: null,
                    'supplier_id' => ((int) ($asset['supplier_id'] ?? 0)) ?: null,
                    'supplier_name' => $vendor,
                    'uid' => $uid,
                    'id' => $expId,
                ]);
                $this->saveMeta($expId, [
                    'purchased_by' => $holder !== '' ? $holder : null,
                    'source' => 'asset',
                ]);
            }

            if ($existingLink !== null && (int) $existingLink['expenditure_id'] !== $expId) {
                $this->unlinkAsset($category, $assetId, (int) $existingLink['expenditure_id']);
            }

            $this->upsertLink(
                $expId,
                $category,
                $assetId,
                (string) ($asset['asset_tag'] ?? ''),
                $amount,
                $purchaseCompanyId
            );
            $this->upsertLine($expId, $category, $assetId, $desc, $asset, $amount);
            $this->refreshDescription($expId);
            $this->refreshUnlockedTotal($expId);

            if ($ownTx) {
                $this->pdo->commit();
            }
        } catch (\Throwable $e) {
            if ($ownTx && $this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
    }

    /** Keep the financial record and historical link after an asset is deleted. */
    public function preserveAfterAssetDelete(string $category, int $assetId): void
    {
        $this->ensureSchema();
        unset($category, $assetId);
    }

    public function backfillFromInventory(): int
    {
        $this->ensureSchema();
        $this->purgePriorYearAssetInvoices();
        $n = 0;
        $yearStart = $this->yearStart();
        foreach (self::TABLES as $category => $table) {
            try {
                $stmt = $this->pdo->prepare(
                    "SELECT a.*, s.name AS supplier_name
                     FROM {$table} a
                     LEFT JOIN suppliers s ON s.id = a.supplier_id
                     WHERE a.invoice_no IS NOT NULL AND btrim(a.invoice_no) <> ''
                       AND (
                            (a.purchase_date IS NOT NULL AND a.purchase_date >= :year_start)
                         OR (a.purchase_date IS NULL AND a.created_at >= :year_start_created)
                       )"
                );
                $stmt->execute([
                    'year_start' => $yearStart,
                    'year_start_created' => $yearStart,
                ]);
                $rows = $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
            } catch (\Throwable) {
                continue;
            }
            foreach ($rows as $row) {
                try {
                    $this->syncFromAsset($category, $row, ['id' => null]);
                    $n++;
                } catch (\Throwable) {
                    // Skip a bad row; keep the rest
                }
            }
        }
        return $n;
    }

    /** Remove last-year auto invoices so Overview and Details stay on this year's purchases. */
    public function purgePriorYearAssetInvoices(): int
    {
        $this->ensureSchema();
        $yearStart = $this->yearStart();
        try {
            $rows = $this->pdo->query(
                "SELECT e.id, e.expense_date
                 FROM it_expenditures e
                 JOIN it_expenditure_invoice_meta m ON m.expenditure_id = e.id
                 WHERE m.source = 'asset'"
            )->fetchAll(PDO::FETCH_ASSOC) ?: [];
        } catch (\Throwable) {
            return 0;
        }

        $n = 0;
        foreach ($rows as $row) {
            $id = (int) ($row['id'] ?? 0);
            if ($id < 1 || $this->assetInvoiceBelongsToCurrentYear($id, (string) ($row['expense_date'] ?? ''), $yearStart)) {
                continue;
            }
            if ($this->deleteAssetInvoice($id)) {
                $n++;
            }
        }
        return $n;
    }

    public function yearStart(): string
    {
        return date('Y') . '-01-01';
    }

    public function refreshPaidFromPayments(int $expenditureId): void
    {
        $cnt = $this->pdo->prepare(
            'SELECT COUNT(*) FROM it_expenditure_payments WHERE expenditure_id = :id'
        );
        $cnt->execute(['id' => $expenditureId]);
        if ((int) $cnt->fetchColumn() < 1) {
            return;
        }

        $stmt = $this->pdo->prepare(
            'SELECT COALESCE(SUM(amount_lkr), 0) FROM it_expenditure_payments WHERE expenditure_id = :id'
        );
        $stmt->execute(['id' => $expenditureId]);
        $paid = round((float) $stmt->fetchColumn(), 2);

        $hdr = $this->pdo->prepare('SELECT total_lkr FROM it_expenditures WHERE id = :id');
        $hdr->execute(['id' => $expenditureId]);
        $total = round((float) ($hdr->fetchColumn() ?: 0), 2);

        $status = 'pending';
        if ($paid > 0 && $total > 0 && $paid + 0.009 < $total) {
            $status = 'partially_paid';
        } elseif ($total > 0 && $paid + 0.009 >= $total) {
            $status = 'paid';
        } elseif ($paid > 0) {
            $status = 'partially_paid';
        }

        $lastDate = $this->pdo->prepare(
            'SELECT paid_on FROM it_expenditure_payments WHERE expenditure_id = :id ORDER BY paid_on DESC, id DESC LIMIT 1'
        );
        $lastDate->execute(['id' => $expenditureId]);
        $payDate = $lastDate->fetchColumn() ?: null;

        $this->pdo->prepare(
            'UPDATE it_expenditures SET
                amount_paid_lkr = :paid,
                payment_status = :status,
                payment_date = :pay_date,
                updated_at = NOW()
             WHERE id = :id'
        )->execute([
            'paid' => $paid,
            'status' => $status,
            'pay_date' => $status === 'pending' ? null : $payDate,
            'id' => $expenditureId,
        ]);
    }

    /** @return array<string, mixed>|null */
    private function findLink(string $category, int $assetId): ?array
    {
        $stmt = $this->pdo->prepare(
            'SELECT * FROM it_expenditure_asset_links
             WHERE asset_category = :c AND asset_id = :id LIMIT 1'
        );
        $stmt->execute(['c' => $category, 'id' => $assetId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row ?: null;
    }

    /** @return array<string, mixed>|null */
    private function findHeaderById(int $id): ?array
    {
        $stmt = $this->pdo->prepare('SELECT * FROM it_expenditures WHERE id = :id AND is_active = TRUE');
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row ?: null;
    }

    /** @return array<string, mixed>|null */
    private function findInvoice(int $companyId, string $vendor, string $invoice): ?array
    {
        $stmt = $this->pdo->prepare(
            "SELECT * FROM it_expenditures
             WHERE company_id = :cid
               AND is_active = TRUE
               AND COALESCE(is_voided, FALSE) = FALSE
               AND lower(btrim(invoice_no)) = lower(:inv)
               AND lower(COALESCE(supplier_name, '')) = lower(:vendor)
             ORDER BY id ASC
             LIMIT 1"
        );
        $stmt->execute(['cid' => $companyId, 'inv' => $invoice, 'vendor' => $vendor]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if ($row) {
            return $row;
        }
        if ($vendor === '') {
            $stmt = $this->pdo->prepare(
                "SELECT * FROM it_expenditures
                 WHERE company_id = :cid
                   AND is_active = TRUE
                   AND COALESCE(is_voided, FALSE) = FALSE
                   AND lower(btrim(invoice_no)) = lower(:inv)
                 ORDER BY id ASC
                 LIMIT 1"
            );
            $stmt->execute(['cid' => $companyId, 'inv' => $invoice]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);
            return $row ?: null;
        }
        return null;
    }

    /** @param array<string, mixed> $d */
    private function insertInvoice(array $d): int
    {
        $ref = $this->nextReference();
        $stmt = $this->pdo->prepare(
            'INSERT INTO it_expenditures (
                reference_no, expense_date, company_id, location_id, department_id,
                supplier_id, supplier_name, invoice_no, payment_status, amount_paid_lkr,
                remarks, expense_category,
                subtotal_lkr, total_lkr, created_by, updated_by
             ) VALUES (
                :reference_no, :expense_date, :company_id, :location_id, :department_id,
                :supplier_id, :supplier_name, :invoice_no, \'pending\', 0,
                :remarks, :expense_category,
                :subtotal, :total, :uid, :uid
             ) RETURNING id'
        );
        $stmt->execute([
            'reference_no' => $ref,
            'expense_date' => $d['expense_date'],
            'company_id' => $d['company_id'],
            'location_id' => $d['location_id'],
            'department_id' => $d['department_id'],
            'supplier_id' => $d['supplier_id'],
            'supplier_name' => $d['supplier_name'],
            'invoice_no' => $d['invoice_no'],
            'remarks' => $d['remarks'],
            'expense_category' => $d['category'],
            'subtotal' => $d['amount'],
            'total' => $d['amount'],
            'uid' => $d['uid'],
        ]);
        $id = (int) $stmt->fetchColumn();
        $this->saveMeta($id, [
            'invoice_total_locked' => false,
            'purchased_by' => $d['purchased_by'],
            'source' => 'asset',
        ]);
        return $id;
    }

    private function upsertLink(
        int $expId,
        string $category,
        int $assetId,
        string $tag,
        float $amount,
        int $purchaseCompanyId
    ): void {
        $this->pdo->prepare(
            'INSERT INTO it_expenditure_asset_links
                (expenditure_id, asset_category, asset_id, asset_tag, purchase_company_id, linked_amount_lkr)
             VALUES (:eid, :cat, :aid, :tag, :pcid, :amt)
             ON CONFLICT (asset_category, asset_id) DO UPDATE SET
                expenditure_id = EXCLUDED.expenditure_id,
                asset_tag = EXCLUDED.asset_tag,
                linked_amount_lkr = EXCLUDED.linked_amount_lkr'
        )->execute([
            'eid' => $expId,
            'cat' => $category,
            'aid' => $assetId,
            'tag' => $tag !== '' ? $tag : null,
            'pcid' => $purchaseCompanyId > 0 ? $purchaseCompanyId : null,
            'amt' => $amount,
        ]);
    }

    /** @param array<string, mixed> $asset */
    private function upsertLine(int $expId, string $category, int $assetId, string $desc, array $asset, float $amount): void
    {
        $find = $this->pdo->prepare(
            'SELECT id FROM it_expenditure_lines
             WHERE expenditure_id = :eid AND linked_asset_type = :cat AND linked_asset_id = :aid
             LIMIT 1'
        );
        $find->execute(['eid' => $expId, 'cat' => $category, 'aid' => $assetId]);
        $lineId = $find->fetchColumn();
        if ($lineId) {
            $this->pdo->prepare(
                'UPDATE it_expenditure_lines SET
                    item_name = :item_name, description = :description,
                    brand = :brand, model = :model,
                    unit_price_lkr = :amount, line_total_lkr = :amount
                 WHERE id = :id'
            )->execute([
                'item_name' => $desc,
                'description' => $desc,
                'brand' => trim((string) ($asset['brand'] ?? '')) ?: null,
                'model' => trim((string) ($asset['model'] ?? '')) ?: null,
                'amount' => $amount,
                'id' => (int) $lineId,
            ]);
            return;
        }
        $no = $this->pdo->prepare(
            'SELECT COALESCE(MAX(line_no), 0) + 1 FROM it_expenditure_lines WHERE expenditure_id = :eid'
        );
        $no->execute(['eid' => $expId]);
        $this->pdo->prepare(
            'INSERT INTO it_expenditure_lines (
                expenditure_id, line_no, item_name, description, item_type, brand, model,
                quantity, unit_price_lkr, line_total_lkr, counts_as_physical,
                linked_asset_type, linked_asset_id
             ) VALUES (
                :eid, :line_no, :item_name, :description, :item_type, :brand, :model,
                1, :amount, :amount, TRUE, :cat, :aid
             )'
        )->execute([
            'eid' => $expId,
            'line_no' => (int) $no->fetchColumn(),
            'item_name' => $desc,
            'description' => $desc,
            'item_type' => $this->itemType($category),
            'brand' => trim((string) ($asset['brand'] ?? '')) ?: null,
            'model' => trim((string) ($asset['model'] ?? '')) ?: null,
            'amount' => $amount,
            'cat' => $category,
            'aid' => $assetId,
        ]);
    }

    private function unlinkAsset(string $category, int $assetId, int $expId): void
    {
        $this->pdo->prepare(
            'DELETE FROM it_expenditure_asset_links WHERE asset_category = :c AND asset_id = :id'
        )->execute(['c' => $category, 'id' => $assetId]);
        $this->pdo->prepare(
            'UPDATE it_expenditure_lines
             SET linked_asset_type = NULL, linked_asset_id = NULL
             WHERE expenditure_id = :eid AND linked_asset_type = :c AND linked_asset_id = :id'
        )->execute(['eid' => $expId, 'c' => $category, 'id' => $assetId]);
        $this->refreshDescription($expId);
        $this->refreshUnlockedTotal($expId);
    }

    private function refreshDescription(int $expId): void
    {
        $stmt = $this->pdo->prepare(
            'SELECT item_name FROM it_expenditure_lines WHERE expenditure_id = :id ORDER BY line_no ASC'
        );
        $stmt->execute(['id' => $expId]);
        $names = array_values(array_filter(array_map(
            static fn ($r) => trim((string) ($r['item_name'] ?? '')),
            $stmt->fetchAll(PDO::FETCH_ASSOC) ?: []
        )));
        if ($names === []) {
            return;
        }
        $desc = count($names) === 1 ? $names[0] : ($names[0] . ' +' . (count($names) - 1) . ' more');
        unset($desc, $names);
    }

    private function refreshUnlockedTotal(int $expId): void
    {
        $chk = $this->pdo->prepare('SELECT 1 FROM it_expenditures WHERE id = :id');
        $chk->execute(['id' => $expId]);
        if (! $chk->fetchColumn()) {
            return;
        }
        $meta = $this->metaFor($expId);
        $locked = ($meta['invoice_total_locked'] ?? false) === true
            || ($meta['invoice_total_locked'] ?? '') === 't'
            || ($meta['invoice_total_locked'] ?? '') === 1
            || ($meta['invoice_total_locked'] ?? '') === '1';
        if ($locked) {
            $this->refreshPaidFromPayments($expId);
            return;
        }
        $sum = $this->pdo->prepare(
            'SELECT COALESCE(SUM(linked_amount_lkr), 0) FROM it_expenditure_asset_links WHERE expenditure_id = :id'
        );
        $sum->execute(['id' => $expId]);
        $total = round((float) $sum->fetchColumn(), 2);
        if ($total <= 0 && ($meta['source'] ?? '') === 'manual') {
            return;
        }
        $this->pdo->prepare(
            'UPDATE it_expenditures SET subtotal_lkr = :t, total_lkr = :t, updated_at = NOW() WHERE id = :id'
        )->execute(['t' => $total, 'id' => $expId]);
        $this->refreshPaidFromPayments($expId);
    }

    /** @param array<string, mixed> $asset */
    private function vendorName(array $asset): string
    {
        $name = trim((string) ($asset['supplier_name'] ?? $asset['supplier'] ?? ''));
        if ($name !== '') {
            return $name;
        }
        $sid = (int) ($asset['supplier_id'] ?? 0);
        if ($sid > 0) {
            $stmt = $this->pdo->prepare('SELECT name FROM suppliers WHERE id = :id');
            $stmt->execute(['id' => $sid]);
            $name = trim((string) ($stmt->fetchColumn() ?: ''));
        }
        return $name;
    }

    /** @param array<string, mixed> $asset */
    private function assetDescription(string $category, array $asset): string
    {
        $bits = array_filter([
            trim((string) ($asset['item_name'] ?? '')),
            trim((string) ($asset['brand'] ?? '')),
            trim((string) ($asset['model'] ?? '')),
            trim((string) ($asset['asset_tag'] ?? '')),
        ], static fn ($v) => $v !== '');
        if ($bits !== []) {
            return implode(' ', $bits);
        }
        return ucfirst(str_replace('_', ' ', $category));
    }

    private function itemType(string $category): string
    {
        return match ($category) {
            'laptop' => 'laptop',
            'mobile_phone' => 'mobile_phone',
            'pc' => 'desktop_pc',
            'printer' => 'printer',
            default => 'other',
        };
    }

    private function dateOrToday(mixed $v): string
    {
        $s = trim((string) ($v ?? ''));
        if (preg_match('/^\d{4}-\d{2}-\d{2}/', $s)) {
            return substr($s, 0, 10);
        }
        return date('Y-m-d');
    }

    /** @param array<string, mixed> $asset */
    private function isTrackedPurchase(array $asset): bool
    {
        $yearStart = $this->yearStart();
        $purchase = trim((string) ($asset['purchase_date'] ?? $asset['date'] ?? ''));
        if (preg_match('/^\d{4}-\d{2}-\d{2}/', $purchase)) {
            return substr($purchase, 0, 10) >= $yearStart;
        }
        $created = trim((string) ($asset['created_at'] ?? ''));
        if (preg_match('/^\d{4}-\d{2}-\d{2}/', $created)) {
            return substr($created, 0, 10) >= $yearStart;
        }
        // A new asset saved this year with no dates still belongs to this year.
        return true;
    }

    private function assetInvoiceBelongsToCurrentYear(int $expenditureId, string $expenseDate, string $yearStart): bool
    {
        try {
            $links = $this->pdo->prepare(
                'SELECT asset_category, asset_id FROM it_expenditure_asset_links WHERE expenditure_id = :id'
            );
            $links->execute(['id' => $expenditureId]);
            $rows = $links->fetchAll(PDO::FETCH_ASSOC) ?: [];
        } catch (\Throwable) {
            return substr($expenseDate, 0, 10) >= $yearStart;
        }
        if ($rows === []) {
            return substr($expenseDate, 0, 10) >= $yearStart;
        }
        foreach ($rows as $link) {
            $category = (string) ($link['asset_category'] ?? '');
            $table = self::TABLES[$category] ?? '';
            $assetId = (int) ($link['asset_id'] ?? 0);
            if ($table === '' || $assetId < 1) {
                continue;
            }
            try {
                $stmt = $this->pdo->prepare("SELECT purchase_date, created_at FROM {$table} WHERE id = :id");
                $stmt->execute(['id' => $assetId]);
                $asset = $stmt->fetch(PDO::FETCH_ASSOC);
            } catch (\Throwable) {
                $asset = false;
            }
            if (is_array($asset) && $this->isTrackedPurchase($asset)) {
                return true;
            }
        }
        return false;
    }

    private function deleteOrphanAssetInvoice(int $expenditureId): void
    {
        try {
            $src = $this->pdo->prepare(
                'SELECT COALESCE(source, \'manual\') FROM it_expenditure_invoice_meta WHERE expenditure_id = :id'
            );
            $src->execute(['id' => $expenditureId]);
            if ((string) $src->fetchColumn() !== 'asset') {
                return;
            }
            $cnt = $this->pdo->prepare(
                'SELECT COUNT(*) FROM it_expenditure_asset_links WHERE expenditure_id = :id'
            );
            $cnt->execute(['id' => $expenditureId]);
            if ((int) $cnt->fetchColumn() > 0) {
                return;
            }
            $this->deleteAssetInvoice($expenditureId);
        } catch (\Throwable) {
            // Keep the header if cleanup cannot complete
        }
    }

    private function deleteAssetInvoice(int $expenditureId): bool
    {
        try {
            $this->pdo->prepare('DELETE FROM it_expenditures WHERE id = :id')->execute(['id' => $expenditureId]);
            return true;
        } catch (\Throwable) {
            try {
                $this->pdo->prepare(
                    'UPDATE it_expenditures
                     SET is_voided = TRUE, is_active = FALSE, updated_at = NOW()
                     WHERE id = :id'
                )->execute(['id' => $expenditureId]);
                return true;
            } catch (\Throwable) {
                return false;
            }
        }
    }

    private function nextReference(): string
    {
        $year = date('Y');
        $stmt = $this->pdo->prepare('SELECT COUNT(*) FROM it_expenditures WHERE reference_no LIKE :pfx');
        $stmt->execute(['pfx' => 'ITX-' . $year . '-%']);
        $n = ((int) $stmt->fetchColumn()) + 1;
        return sprintf('ITX-%s-%04d', $year, $n);
    }
}

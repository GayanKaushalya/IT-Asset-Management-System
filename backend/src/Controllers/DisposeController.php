<?php

declare(strict_types=1);

namespace Indra\Itam\Controllers;

use Indra\Itam\Http\Request;
use Indra\Itam\Http\Response;
use Indra\Itam\Support\Auth;
use PDO;

/**
 * Dispose Asset Report — disposed inventory + PC hardware replacements.
 */
final class DisposeController
{
    /** @var array<string, string> */
    private const TABLES = [
        'laptop' => 'laptops',
        'mobile_phone' => 'mobile_phones',
        'pc' => 'pcs',
        'printer' => 'printers',
        'other' => 'other_assets',
    ];

    private bool $tableReady = false;

    public function __construct(private readonly PDO $pdo)
    {
    }

    public function ensureTable(): void
    {
        if ($this->tableReady) {
            return;
        }
        try {
            $check = $this->pdo->query(
                "SELECT 1 FROM information_schema.tables
                 WHERE table_schema = 'public' AND table_name = 'asset_disposals'"
            );
            if ($check && $check->fetchColumn()) {
                $this->tableReady = true;
                return;
            }
        } catch (\Throwable) {
            // fall through to create
        }
        $this->pdo->exec(
            "CREATE TABLE IF NOT EXISTS asset_disposals (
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
                created_by      INTEGER,
                updated_by      INTEGER,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )"
        );
        $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_asset_disposals_company ON asset_disposals (company_id)');
        $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_asset_disposals_category ON asset_disposals (asset_category)');
        $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_asset_disposals_asset ON asset_disposals (asset_category, asset_id)');
        $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_asset_disposals_disposed_on ON asset_disposals (disposed_on DESC)');
        $this->tableReady = true;
    }

    /** GET /api/reports/disposals */
    public function index(Request $request, array $user): void
    {
        $this->ensureTable();
        $this->backfillDisposedAssets($user);
        $this->backfillPcReplacements();
        $this->backfillKitDisposals();

        $company = strtoupper(trim((string) $request->input('company', '')));
        if ($company === 'ITL') {
            $company = 'IT';
        }
        $category = strtolower(trim((string) $request->input('category', '')));
        $q = trim((string) $request->input('q', ''));
        $reason = strtolower(trim((string) $request->input('reason', '')));
        $page = max(1, (int) $request->input('page', 1));
        $perPage = min(200, max(5, (int) $request->input('per_page', 20)));
        $offset = ($page - 1) * $perPage;

        $where = ['1=1'];
        $params = [];

        if ($company !== '' && $company !== 'ALL') {
            $where[] = 'c.code = :company';
            $params['company'] = $company;
        } elseif (! Auth::hasGlobalAccess($user) && ! empty($user['company_id'])) {
            $where[] = 'd.company_id = :user_company';
            $params['user_company'] = (int) $user['company_id'];
        }

        if ($category !== '' && $category !== 'all') {
            $where[] = 'd.asset_category = :category';
            $params['category'] = $category;
        }

        $assetIdFilter = (int) $request->input('asset_id', 0);
        if ($assetIdFilter > 0) {
            $where[] = 'd.asset_id = :asset_id';
            $params['asset_id'] = $assetIdFilter;
        }

        if ($reason === 'replacement') {
            $where[] = 'd.is_replacement = TRUE';
        } elseif ($reason !== '' && $reason !== 'all') {
            $where[] = 'LOWER(d.dispose_reason) = :reason';
            $params['reason'] = $reason;
        }

        if ($q !== '') {
            $where[] = '(d.asset_tag ILIKE :q OR d.brand ILIKE :q OR d.model ILIKE :q
                OR d.serial_number ILIKE :q OR d.previous_holder ILIKE :q
                OR d.dispose_notes ILIKE :q OR d.replaced_by_asset_tag ILIKE :q)';
            $params['q'] = '%' . $q . '%';
        }

        $sqlWhere = implode(' AND ', $where);
        $countStmt = $this->pdo->prepare(
            "SELECT COUNT(*) FROM asset_disposals d
             LEFT JOIN companies c ON c.id = d.company_id
             WHERE {$sqlWhere}"
        );
        $countStmt->execute($params);
        $total = (int) $countStmt->fetchColumn();

        $stmt = $this->pdo->prepare(
            "SELECT d.*,
                    c.code AS company_code,
                    COALESCE(NULLIF(c.short_name, ''), c.name) AS company_name,
                    loc.name AS location_name,
                    u.name AS created_by_name
             FROM asset_disposals d
             LEFT JOIN companies c ON c.id = d.company_id
             LEFT JOIN locations loc ON loc.id = d.location_id
             LEFT JOIN users u ON u.id = d.created_by
             WHERE {$sqlWhere}
             ORDER BY d.disposed_on DESC, d.id DESC
             LIMIT :lim OFFSET :off"
        );
        foreach ($params as $k => $v) {
            $stmt->bindValue(':' . $k, $v);
        }
        $stmt->bindValue(':lim', $perPage, PDO::PARAM_INT);
        $stmt->bindValue(':off', $offset, PDO::PARAM_INT);
        $stmt->execute();
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];

        Response::json([
            'data' => array_map([$this, 'present'], $rows),
            'meta' => [
                'total' => $total,
                'page' => $page,
                'per_page' => $perPage,
                'pages' => max(1, (int) ceil($total / $perPage)),
            ],
        ]);
    }

    /** POST /api/reports/disposals */
    public function store(Request $request, array $user): void
    {
        if (! Auth::canWrite($user) || ! in_array(Auth::roleOf($user), ['super_admin', 'it_admin', 'it_staff'], true)) {
            Response::error('Only IT staff can add disposal records', 403);
            return;
        }
        $this->ensureTable();

        $body = $request->body;
        if (! is_array($body)) {
            $body = [];
        }

        $category = strtolower(trim((string) ($body['asset_category'] ?? $body['category'] ?? '')));
        if ($category === '' || ! isset(self::TABLES[$category])) {
            Response::error('Valid asset category is required', 422);
            return;
        }

        $assetId = (int) ($body['asset_id'] ?? 0);
        $reason = trim((string) ($body['dispose_reason'] ?? 'disposed'));
        if ($reason === '') {
            $reason = 'disposed';
        }
        $notes = trim((string) ($body['dispose_notes'] ?? $body['notes'] ?? ''));
        $disposedOn = $this->normalizeDate($body['disposed_on'] ?? null) ?? date('Y-m-d');
        $isReplacement = ! empty($body['is_replacement']) || strcasecmp($reason, 'replaced') === 0
            || strcasecmp($reason, 'hardware_replaced') === 0;

        $snapshot = [
            'company_id' => null,
            'location_id' => null,
            'asset_tag' => trim((string) ($body['asset_tag'] ?? '')),
            'brand' => trim((string) ($body['brand'] ?? '')),
            'model' => trim((string) ($body['model'] ?? '')),
            'serial_number' => trim((string) ($body['serial_number'] ?? '')),
            'previous_holder' => trim((string) ($body['previous_holder'] ?? '')),
        ];

        if ($assetId > 0) {
            $asset = $this->findAsset($category, $assetId);
            if ($asset === null) {
                Response::error('Asset not found', 404);
                return;
            }
            Auth::assertCompanyAccess($user, (int) $asset['company_id']);
            $snapshot = $this->snapshotFromAsset($category, $asset);
            // Mark asset disposed when recording from an existing asset (unless replacement-only)
            if (! $isReplacement) {
                $this->markAssetDisposed($category, $assetId, $user, $notes !== '' ? $notes : 'Recorded on Dispose Asset Report');
            }
        } else {
            $companyId = (int) ($body['company_id'] ?? 0);
            if ($companyId < 1) {
                Response::error('company_id or asset_id is required', 422);
                return;
            }
            Auth::assertCompanyAccess($user, $companyId);
            $snapshot['company_id'] = $companyId;
            $snapshot['location_id'] = ((int) ($body['location_id'] ?? 0)) ?: null;
            if ($snapshot['asset_tag'] === '') {
                Response::error('Asset tag is required for manual entries', 422);
                return;
            }
        }

        $uid = isset($user['id']) ? (int) $user['id'] : null;
        $stmt = $this->pdo->prepare(
            'INSERT INTO asset_disposals
                (company_id, location_id, asset_category, asset_id, asset_tag, brand, model, serial_number,
                 previous_holder, dispose_reason, dispose_notes, disposed_on, is_replacement,
                 replaced_by_asset_tag, old_specs, new_specs, created_by, updated_by)
             VALUES
                (:company_id, :location_id, :asset_category, :asset_id, :asset_tag, :brand, :model, :serial_number,
                 :previous_holder, :dispose_reason, :dispose_notes, :disposed_on, :is_replacement,
                 :replaced_by_asset_tag, CAST(:old_specs AS jsonb), CAST(:new_specs AS jsonb), :created_by, :updated_by)
             RETURNING *'
        );
        $stmt->execute([
            'company_id' => $snapshot['company_id'],
            'location_id' => $snapshot['location_id'],
            'asset_category' => $category,
            'asset_id' => $assetId > 0 ? $assetId : null,
            'asset_tag' => $snapshot['asset_tag'] !== '' ? $snapshot['asset_tag'] : null,
            'brand' => $snapshot['brand'] !== '' ? $snapshot['brand'] : null,
            'model' => $snapshot['model'] !== '' ? $snapshot['model'] : null,
            'serial_number' => $snapshot['serial_number'] !== '' ? $snapshot['serial_number'] : null,
            'previous_holder' => $snapshot['previous_holder'] !== '' ? $snapshot['previous_holder'] : null,
            'dispose_reason' => $reason,
            'dispose_notes' => $notes !== '' ? $notes : null,
            'disposed_on' => $disposedOn,
            'is_replacement' => $isReplacement ? 1 : 0,
            'replaced_by_asset_tag' => trim((string) ($body['replaced_by_asset_tag'] ?? '')) ?: null,
            'old_specs' => isset($body['old_specs']) ? json_encode($body['old_specs'], JSON_UNESCAPED_UNICODE) : null,
            'new_specs' => isset($body['new_specs']) ? json_encode($body['new_specs'], JSON_UNESCAPED_UNICODE) : null,
            'created_by' => $uid,
            'updated_by' => $uid,
        ]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: [];
        Response::json(['data' => $this->present($row)], 201);
    }

    /** PUT /api/reports/disposals/{id} */
    public function update(Request $request, array $user, array $params): void
    {
        if (! Auth::canWrite($user) || ! in_array(Auth::roleOf($user), ['super_admin', 'it_admin', 'it_staff'], true)) {
            Response::error('Only IT staff can edit disposal records', 403);
            return;
        }
        $this->ensureTable();
        $id = (int) ($params['id'] ?? 0);
        if ($id < 1) {
            Response::error('Not found', 404);
            return;
        }

        $existing = $this->findDisposal($id);
        if ($existing === null) {
            Response::error('Disposal record not found', 404);
            return;
        }
        if (! empty($existing['company_id'])) {
            Auth::assertCompanyAccess($user, (int) $existing['company_id']);
        }

        $body = is_array($request->body) ? $request->body : [];
        $reason = array_key_exists('dispose_reason', $body)
            ? trim((string) $body['dispose_reason'])
            : (string) ($existing['dispose_reason'] ?? 'disposed');
        if ($reason === '') {
            $reason = 'disposed';
        }
        $notes = array_key_exists('dispose_notes', $body)
            ? trim((string) $body['dispose_notes'])
            : (string) ($existing['dispose_notes'] ?? '');
        $disposedOn = array_key_exists('disposed_on', $body)
            ? ($this->normalizeDate($body['disposed_on']) ?? (string) $existing['disposed_on'])
            : (string) $existing['disposed_on'];
        $isReplacement = array_key_exists('is_replacement', $body)
            ? ! empty($body['is_replacement'])
            : (bool) ($existing['is_replacement'] ?? false);
        $replacedBy = array_key_exists('replaced_by_asset_tag', $body)
            ? trim((string) $body['replaced_by_asset_tag'])
            : (string) ($existing['replaced_by_asset_tag'] ?? '');

        $brand = array_key_exists('brand', $body) ? trim((string) $body['brand']) : (string) ($existing['brand'] ?? '');
        $model = array_key_exists('model', $body) ? trim((string) $body['model']) : (string) ($existing['model'] ?? '');
        $serial = array_key_exists('serial_number', $body) ? trim((string) $body['serial_number']) : (string) ($existing['serial_number'] ?? '');
        $holder = array_key_exists('previous_holder', $body) ? trim((string) $body['previous_holder']) : (string) ($existing['previous_holder'] ?? '');
        $tag = array_key_exists('asset_tag', $body) ? trim((string) $body['asset_tag']) : (string) ($existing['asset_tag'] ?? '');
        $category = array_key_exists('asset_category', $body)
            ? strtolower(trim((string) $body['asset_category']))
            : (string) ($existing['asset_category'] ?? '');
        if ($category === '' || ! isset(self::TABLES[$category])) {
            $category = (string) ($existing['asset_category'] ?? 'pc');
        }

        $uid = isset($user['id']) ? (int) $user['id'] : null;
        $stmt = $this->pdo->prepare(
            'UPDATE asset_disposals SET
                asset_category = :asset_category,
                asset_tag = :asset_tag,
                brand = :brand,
                model = :model,
                serial_number = :serial_number,
                previous_holder = :previous_holder,
                dispose_reason = :dispose_reason,
                dispose_notes = :dispose_notes,
                disposed_on = :disposed_on,
                is_replacement = :is_replacement,
                replaced_by_asset_tag = :replaced_by_asset_tag,
                updated_by = :updated_by,
                updated_at = NOW()
             WHERE id = :id
             RETURNING *'
        );
        $stmt->execute([
            'asset_category' => $category,
            'asset_tag' => $tag !== '' ? $tag : null,
            'brand' => $brand !== '' ? $brand : null,
            'model' => $model !== '' ? $model : null,
            'serial_number' => $serial !== '' ? $serial : null,
            'previous_holder' => $holder !== '' ? $holder : null,
            'dispose_reason' => $reason,
            'dispose_notes' => $notes !== '' ? $notes : null,
            'disposed_on' => $disposedOn,
            'is_replacement' => $isReplacement ? 1 : 0,
            'replaced_by_asset_tag' => $replacedBy !== '' ? $replacedBy : null,
            'updated_by' => $uid,
            'id' => $id,
        ]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: [];
        Response::json(['data' => $this->present($row)]);
    }

    /** DELETE /api/reports/disposals/{id} */
    public function destroy(Request $request, array $user, array $params): void
    {
        if (! Auth::canWrite($user) || ! in_array(Auth::roleOf($user), ['super_admin', 'it_admin', 'it_staff'], true)) {
            Response::error('Only IT staff can delete disposal records', 403);
            return;
        }
        $this->ensureTable();
        $id = (int) ($params['id'] ?? 0);
        $existing = $this->findDisposal($id);
        if ($existing === null) {
            Response::error('Disposal record not found', 404);
            return;
        }
        if (! empty($existing['company_id'])) {
            Auth::assertCompanyAccess($user, (int) $existing['company_id']);
        }

        $restore = filter_var($request->input('restore_asset', false), FILTER_VALIDATE_BOOLEAN);
        $oldSpecs = $existing['old_specs'] ?? null;
        if (is_string($oldSpecs)) {
            $oldSpecs = json_decode($oldSpecs, true);
        }
        $isKitPart = is_array($oldSpecs) && ! empty($oldSpecs['kit_component_id']);
        if (
            $restore
            && ! $isKitPart
            && ! empty($existing['asset_id'])
            && ! empty($existing['asset_category'])
            && empty($existing['is_replacement'])
        ) {
            $this->restoreAssetStatus(
                (string) $existing['asset_category'],
                (int) $existing['asset_id'],
                $user
            );
        }

        $this->pdo->prepare('DELETE FROM asset_disposals WHERE id = :id')->execute(['id' => $id]);
        Response::json(['ok' => true]);
    }

    /**
     * Called from AssetController when status becomes disposed.
     *
     * @param array<string, mixed> $asset
     * @param array<string, mixed> $user
     */
    /**
     * @param array<string, mixed> $asset
     * @param array<string, mixed> $user
     */
    public function recordStatusDisposed(
        string $category,
        array $asset,
        array $user,
        ?string $note = null,
        bool $refreshDisposedOn = true,
    ): void {
        try {
            $this->ensureTable();
        } catch (\Throwable) {
            return;
        }

        $assetId = (int) ($asset['id'] ?? 0);
        if ($assetId < 1 || ! isset(self::TABLES[$category])) {
            return;
        }

        $snap = $this->snapshotFromAsset($category, $asset);
        $uid = isset($user['id']) ? (int) $user['id'] : null;
        $notesValue = $note !== null && trim($note) !== '' ? trim($note) : null;

        // Upsert: one status-disposal row per asset (replacements stay separate).
        $existing = $this->pdo->prepare(
            'SELECT id FROM asset_disposals
             WHERE asset_category = :cat AND asset_id = :aid AND COALESCE(is_replacement, FALSE) = FALSE
             ORDER BY id DESC LIMIT 1'
        );
        $existing->execute(['cat' => $category, 'aid' => $assetId]);
        $rowId = $existing->fetchColumn();

        if ($rowId) {
            $setDate = $refreshDisposedOn ? ', disposed_on = CURRENT_DATE' : '';
            // When a note is provided (new dispose or edit reason), overwrite dispose_notes.
            $setNotes = $note !== null
                ? ', dispose_notes = :dispose_notes'
                : '';
            $upd = $this->pdo->prepare(
                'UPDATE asset_disposals SET
                    company_id = :company_id,
                    location_id = :location_id,
                    asset_tag = :asset_tag,
                    brand = :brand,
                    model = :model,
                    serial_number = :serial_number,
                    previous_holder = :previous_holder,
                    dispose_reason = COALESCE(NULLIF(dispose_reason, \'\'), \'disposed\')'
                    . $setNotes
                    . $setDate . ',
                    updated_by = :updated_by,
                    updated_at = NOW()
                 WHERE id = :id'
            );
            $params = [
                'company_id' => $snap['company_id'],
                'location_id' => $snap['location_id'],
                'asset_tag' => $snap['asset_tag'] ?: null,
                'brand' => $snap['brand'] ?: null,
                'model' => $snap['model'] ?: null,
                'serial_number' => $snap['serial_number'] ?: null,
                'previous_holder' => $snap['previous_holder'] ?: null,
                'updated_by' => $uid,
                'id' => (int) $rowId,
            ];
            if ($note !== null) {
                $params['dispose_notes'] = $notesValue;
            }
            $upd->execute($params);
            return;
        }

        $ins = $this->pdo->prepare(
            'INSERT INTO asset_disposals
                (company_id, location_id, asset_category, asset_id, asset_tag, brand, model, serial_number,
                 previous_holder, dispose_reason, dispose_notes, disposed_on, is_replacement, created_by, updated_by)
             VALUES
                (:company_id, :location_id, :asset_category, :asset_id, :asset_tag, :brand, :model, :serial_number,
                 :previous_holder, \'disposed\', :dispose_notes, CURRENT_DATE, FALSE, :created_by, :updated_by)'
        );
        $ins->execute([
            'company_id' => $snap['company_id'],
            'location_id' => $snap['location_id'],
            'asset_category' => $category,
            'asset_id' => $assetId,
            'asset_tag' => $snap['asset_tag'] ?: null,
            'brand' => $snap['brand'] ?: null,
            'model' => $snap['model'] ?: null,
            'serial_number' => $snap['serial_number'] ?: null,
            'previous_holder' => $snap['previous_holder'] ?: null,
            'dispose_notes' => $notesValue,
            'created_by' => $uid,
            'updated_by' => $uid,
        ]);
    }

    /**
     * Called after PC hardware replacement — records old chassis specs as disposed/replaced.
     *
     * @param array<string, mixed> $asset
     * @param array<string, mixed> $oldSpecs
     * @param array<string, mixed> $newSpecs
     * @param array<string, mixed> $user
     */
    public function recordPcReplacement(
        array $asset,
        array $oldSpecs,
        array $newSpecs,
        string $reason,
        ?string $notes,
        ?int $replacementId,
        array $user,
    ): void {
        try {
            $this->ensureTable();
        } catch (\Throwable) {
            return;
        }

        $uid = isset($user['id']) ? (int) $user['id'] : null;
        $holder = trim((string) ($asset['pc_name'] ?? $asset['allocated_person'] ?? ''));
        $ins = $this->pdo->prepare(
            'INSERT INTO asset_disposals
                (company_id, location_id, asset_category, asset_id, asset_tag, brand, model, serial_number,
                 previous_holder, dispose_reason, dispose_notes, disposed_on, is_replacement,
                 replaced_by_asset_tag, old_specs, new_specs, replacement_id, created_by, updated_by)
             VALUES
                (:company_id, :location_id, \'pc\', :asset_id, :asset_tag, :brand, :model, :serial_number,
                 :previous_holder, \'hardware_replaced\', :dispose_notes, CURRENT_DATE, TRUE,
                 :replaced_by_asset_tag, CAST(:old_specs AS jsonb), CAST(:new_specs AS jsonb),
                 :replacement_id, :created_by, :updated_by)'
        );
        $ins->execute([
            'company_id' => ((int) ($asset['company_id'] ?? 0)) ?: null,
            'location_id' => ((int) ($asset['location_id'] ?? 0)) ?: null,
            'asset_id' => ((int) ($asset['id'] ?? 0)) ?: null,
            'asset_tag' => trim((string) ($asset['asset_tag'] ?? '')) ?: null,
            'brand' => trim((string) ($oldSpecs['brand'] ?? '')) ?: null,
            'model' => trim((string) ($oldSpecs['model'] ?? '')) ?: null,
            'serial_number' => trim((string) ($oldSpecs['serial_number'] ?? '')) ?: null,
            'previous_holder' => $holder !== '' ? $holder : null,
            // Free-text why (shown in Reason column); keep dispose_reason as hardware_replaced
            'dispose_notes' => trim($reason . ($notes !== null && $notes !== '' ? ' — ' . $notes : '')) ?: null,
            'replaced_by_asset_tag' => trim((string) ($asset['asset_tag'] ?? '')) ?: null,
            'old_specs' => json_encode($oldSpecs, JSON_UNESCAPED_UNICODE),
            'new_specs' => json_encode($newSpecs, JSON_UNESCAPED_UNICODE),
            'replacement_id' => $replacementId,
            'created_by' => $uid,
            'updated_by' => $uid,
        ]);
    }

    /**
     * PC kit replace / dispose — the parent PC stays in service.
     *
     * @param array<string, mixed> $pc
     * @param array<string, mixed> $oldKit
     * @param array<string, mixed>|null $newKit
     * @param array<string, mixed> $user
     */
    public function recordKitComponent(
        array $pc,
        array $oldKit,
        ?array $newKit,
        string $disposition,
        string $reason,
        array $user,
    ): void {
        try {
            $this->ensureTable();
        } catch (\Throwable) {
            return;
        }

        $kitId = (int) ($oldKit['id'] ?? 0);
        if ($kitId < 1) {
            return;
        }
        if ($this->kitDisposalExists($kitId)) {
            return;
        }

        $kind = strtolower(trim((string) ($oldKit['component_kind'] ?? 'part')));
        $kindLabel = $this->kitKindLabel($kind);
        $isReplace = $disposition === 'replaced';
        $tag = trim((string) ($pc['asset_tag'] ?? ''));
        $holder = trim((string) ($pc['pc_name'] ?? $pc['allocated_person'] ?? ''));
        $brand = trim((string) ($oldKit['brand'] ?? ''));
        $model = trim((string) ($oldKit['model'] ?? ''));
        if ($model === '') {
            $model = $kindLabel;
        } elseif (! str_contains(strtolower($model), strtolower($kindLabel))) {
            $model = $kindLabel . ' · ' . $model;
        }
        $why = trim($reason);
        $notes = $kindLabel . ($isReplace ? ' replaced' : ' disposed')
            . ($tag !== '' ? ' on ' . $tag : '')
            . ($why !== '' ? ' — ' . $why : '');

        $oldSpecs = [
            'kit_component_id' => $kitId,
            'component_kind' => $kind,
            'brand' => $oldKit['brand'] ?? null,
            'model' => $oldKit['model'] ?? null,
            'serial_number' => $oldKit['serial_number'] ?? null,
            'capacity_gb' => $oldKit['capacity_gb'] ?? null,
        ];
        $newSpecs = $newKit === null ? null : [
            'component_kind' => $kind,
            'brand' => $newKit['brand'] ?? null,
            'model' => $newKit['model'] ?? null,
            'serial_number' => $newKit['serial_number'] ?? null,
            'capacity_gb' => $newKit['capacity_gb'] ?? null,
        ];

        $uid = isset($user['id']) ? (int) $user['id'] : null;
        $this->pdo->prepare(
            'INSERT INTO asset_disposals
                (company_id, location_id, asset_category, asset_id, asset_tag, brand, model, serial_number,
                 previous_holder, dispose_reason, dispose_notes, disposed_on, is_replacement,
                 replaced_by_asset_tag, old_specs, new_specs, created_by, updated_by)
             VALUES
                (:company_id, :location_id, \'pc\', :asset_id, :asset_tag, :brand, :model, :serial_number,
                 :previous_holder, :dispose_reason, :dispose_notes, CURRENT_DATE, :is_replacement,
                 :replaced_by_asset_tag, CAST(:old_specs AS jsonb), CAST(:new_specs AS jsonb), :created_by, :updated_by)'
        )->execute([
            'company_id' => ((int) ($pc['company_id'] ?? 0)) ?: null,
            'location_id' => ((int) ($pc['location_id'] ?? 0)) ?: null,
            'asset_id' => ((int) ($pc['id'] ?? 0)) ?: null,
            'asset_tag' => $tag !== '' ? $tag : null,
            'brand' => $brand !== '' ? $brand : $kindLabel,
            'model' => $model,
            'serial_number' => trim((string) ($oldKit['serial_number'] ?? '')) ?: null,
            'previous_holder' => $holder !== '' ? $holder : null,
            'dispose_reason' => $isReplace ? 'replaced' : 'disposed',
            'dispose_notes' => $notes,
            'is_replacement' => $isReplace ? 1 : 0,
            'replaced_by_asset_tag' => $isReplace && $tag !== '' ? $tag : null,
            'old_specs' => json_encode($oldSpecs, JSON_UNESCAPED_UNICODE),
            'new_specs' => $newSpecs !== null ? json_encode($newSpecs, JSON_UNESCAPED_UNICODE) : null,
            'created_by' => $uid,
            'updated_by' => $uid,
        ]);
    }

    /** Import kit parts that were replaced or disposed before this hook existed. */
    public function backfillKitDisposals(): int
    {
        try {
            $this->ensureTable();
            $this->pdo->query('SELECT 1 FROM pc_kit_components LIMIT 1');
        } catch (\Throwable) {
            return 0;
        }

        try {
            $rows = $this->pdo->query(
                "SELECT k.*, p.company_id, p.location_id, p.asset_tag, p.pc_name
                 FROM pc_kit_components k
                 JOIN pcs p ON p.id = k.pc_id
                 WHERE k.is_current = FALSE
                   AND k.disposition IN ('replaced', 'disposed')
                 ORDER BY k.id ASC"
            )->fetchAll(PDO::FETCH_ASSOC) ?: [];
        } catch (\Throwable) {
            return 0;
        }

        $n = 0;
        foreach ($rows as $kit) {
            $kitId = (int) ($kit['id'] ?? 0);
            if ($kitId < 1 || $this->kitDisposalExists($kitId)) {
                continue;
            }
            $pc = [
                'id' => (int) $kit['pc_id'],
                'company_id' => $kit['company_id'],
                'location_id' => $kit['location_id'],
                'asset_tag' => $kit['asset_tag'],
                'pc_name' => $kit['pc_name'],
            ];
            $disposition = strtolower((string) ($kit['disposition'] ?? 'replaced'));
            $reason = trim((string) ($kit['replace_reason'] ?? '')) ?: ($disposition === 'disposed' ? 'Disposed' : 'Replaced');
            $this->recordKitComponent($pc, $kit, null, $disposition, $reason, ['id' => $kit['replaced_by'] ?? null]);
            $n++;
        }
        return $n;
    }

    private function kitDisposalExists(int $kitId): bool
    {
        $stmt = $this->pdo->prepare(
            "SELECT 1 FROM asset_disposals
             WHERE old_specs IS NOT NULL
               AND old_specs->>'kit_component_id' = :kid
             LIMIT 1"
        );
        $stmt->execute(['kid' => (string) $kitId]);
        return (bool) $stmt->fetchColumn();
    }

    private function kitKindLabel(string $kind): string
    {
        return match ($kind) {
            'ssd' => 'SSD',
            'hdd' => 'HDD',
            'mouse' => 'Mouse',
            'keyboard' => 'Keyboard',
            'ups' => 'UPS',
            'monitor' => 'Monitor',
            'power_cable' => 'Power cable',
            'vga_cable' => 'VGA cable',
            default => $kind !== '' ? ucwords(str_replace('_', ' ', $kind)) : 'Kit part',
        };
    }

    /**
     * Import historical PC hardware replacements into the dispose report
     * (replacements done before the dispose tab existed).
     */
    public function backfillPcReplacements(): int
    {
        try {
            $this->ensureTable();
            $this->pdo->query('SELECT 1 FROM pc_hardware_replacements LIMIT 1');
        } catch (\Throwable) {
            return 0;
        }

        try {
            $stmt = $this->pdo->prepare(
                "INSERT INTO asset_disposals
                    (company_id, location_id, asset_category, asset_id, asset_tag, brand, model, serial_number,
                     previous_holder, dispose_reason, dispose_notes, disposed_on, is_replacement,
                     replaced_by_asset_tag, old_specs, new_specs, replacement_id, created_by, updated_by, created_at, updated_at)
                 SELECT
                    r.company_id,
                    p.location_id,
                    'pc',
                    r.pc_id,
                    p.asset_tag,
                    NULLIF(TRIM(COALESCE(r.old_specs->>'brand', '')), ''),
                    NULLIF(TRIM(COALESCE(r.old_specs->>'model', '')), ''),
                    NULLIF(TRIM(COALESCE(r.old_specs->>'serial_number', '')), ''),
                    NULLIF(TRIM(COALESCE(p.pc_name, '')), ''),
                    'hardware_replaced',
                    NULLIF(TRIM(
                        COALESCE(r.replace_reason, '')
                        || CASE WHEN COALESCE(NULLIF(TRIM(r.notes), ''), '') IS NULL THEN '' ELSE ' — ' || TRIM(r.notes) END
                    ), ''),
                    COALESCE(r.replaced_at::date, CURRENT_DATE),
                    TRUE,
                    p.asset_tag,
                    r.old_specs,
                    r.new_specs,
                    r.id,
                    r.replaced_by,
                    r.replaced_by,
                    COALESCE(r.replaced_at, NOW()),
                    COALESCE(r.replaced_at, NOW())
                 FROM pc_hardware_replacements r
                 LEFT JOIN pcs p ON p.id = r.pc_id
                 WHERE NOT EXISTS (
                     SELECT 1 FROM asset_disposals d
                     WHERE d.replacement_id = r.id
                        OR (
                            COALESCE(d.is_replacement, FALSE) = TRUE
                            AND d.asset_category = 'pc'
                            AND d.asset_id = r.pc_id
                            AND d.disposed_on = COALESCE(r.replaced_at::date, CURRENT_DATE)
                            AND COALESCE(d.dispose_notes, '') = COALESCE(NULLIF(TRIM(
                                COALESCE(r.replace_reason, '')
                                || CASE WHEN COALESCE(NULLIF(TRIM(r.notes), ''), '') IS NULL THEN '' ELSE ' — ' || TRIM(r.notes) END
                            ), ''), '')
                        )
                 )"
            );
            $stmt->execute();
            return $stmt->rowCount();
        } catch (\Throwable) {
            return 0;
        }
    }

    /** Pull any already-disposed assets missing from the report. */
    private function backfillDisposedAssets(array $user): void
    {
        foreach (self::TABLES as $category => $table) {
            try {
                $sql = "INSERT INTO asset_disposals
                            (company_id, location_id, asset_category, asset_id, asset_tag, brand, model,
                             serial_number, previous_holder, dispose_reason, disposed_on, is_replacement)
                        SELECT a.company_id, a.location_id, :cat, a.id, a.asset_tag, a.brand, a.model,
                               a.serial_number,
                               COALESCE(NULLIF(TRIM(a.allocated_person), ''), NULLIF(TRIM(a.pc_name), '')),
                               'disposed', CURRENT_DATE, FALSE
                        FROM {$table} a
                        WHERE LOWER(a.status) IN ('disposed', 'retired')
                          AND NOT EXISTS (
                              SELECT 1 FROM asset_disposals d
                              WHERE d.asset_category = :cat2
                                AND d.asset_id = a.id
                                AND COALESCE(d.is_replacement, FALSE) = FALSE
                          )";
                // allocated_person / pc_name may not exist on every table
                if ($category === 'printer' || $category === 'other') {
                    $sql = "INSERT INTO asset_disposals
                                (company_id, location_id, asset_category, asset_id, asset_tag, brand, model,
                                 serial_number, previous_holder, dispose_reason, disposed_on, is_replacement)
                            SELECT a.company_id, a.location_id, :cat, a.id, a.asset_tag, a.brand, a.model,
                                   a.serial_number, NULL, 'disposed', CURRENT_DATE, FALSE
                            FROM {$table} a
                            WHERE LOWER(a.status) IN ('disposed', 'retired')
                              AND NOT EXISTS (
                                  SELECT 1 FROM asset_disposals d
                                  WHERE d.asset_category = :cat2
                                    AND d.asset_id = a.id
                                    AND COALESCE(d.is_replacement, FALSE) = FALSE
                              )";
                }
                if ($category === 'pc') {
                    $sql = "INSERT INTO asset_disposals
                                (company_id, location_id, asset_category, asset_id, asset_tag, brand, model,
                                 serial_number, previous_holder, dispose_reason, disposed_on, is_replacement)
                            SELECT a.company_id, a.location_id, :cat, a.id, a.asset_tag, a.brand, a.model,
                                   a.serial_number, NULLIF(TRIM(a.pc_name), ''), 'disposed', CURRENT_DATE, FALSE
                            FROM {$table} a
                            WHERE LOWER(a.status) IN ('disposed', 'retired')
                              AND NOT EXISTS (
                                  SELECT 1 FROM asset_disposals d
                                  WHERE d.asset_category = :cat2
                                    AND d.asset_id = a.id
                                    AND COALESCE(d.is_replacement, FALSE) = FALSE
                              )";
                }
                $stmt = $this->pdo->prepare($sql);
                $stmt->execute(['cat' => $category, 'cat2' => $category]);
            } catch (\Throwable) {
                // Column differences — skip that table
            }
        }
    }

    /** @return array<string, mixed>|null */
    private function findDisposal(int $id): ?array
    {
        $stmt = $this->pdo->prepare('SELECT * FROM asset_disposals WHERE id = :id');
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return is_array($row) ? $row : null;
    }

    /** @return array<string, mixed>|null */
    private function findAsset(string $category, int $id): ?array
    {
        $table = self::TABLES[$category] ?? null;
        if ($table === null) {
            return null;
        }
        $stmt = $this->pdo->prepare("SELECT * FROM {$table} WHERE id = :id");
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return is_array($row) ? $row : null;
    }

    /**
     * @param array<string, mixed> $asset
     * @return array{company_id: ?int, location_id: ?int, asset_tag: string, brand: string, model: string, serial_number: string, previous_holder: string}
     */
    private function snapshotFromAsset(string $category, array $asset): array
    {
        $holder = '';
        if ($category === 'pc') {
            $holder = trim((string) ($asset['pc_name'] ?? ''));
        } else {
            $holder = trim((string) ($asset['allocated_person'] ?? $asset['pc_name'] ?? ''));
        }
        return [
            'company_id' => ((int) ($asset['company_id'] ?? 0)) ?: null,
            'location_id' => ((int) ($asset['location_id'] ?? 0)) ?: null,
            'asset_tag' => trim((string) ($asset['asset_tag'] ?? '')),
            'brand' => trim((string) ($asset['brand'] ?? '')),
            'model' => trim((string) ($asset['model'] ?? '')),
            'serial_number' => trim((string) ($asset['serial_number'] ?? '')),
            'previous_holder' => $holder,
        ];
    }

    private function markAssetDisposed(string $category, int $assetId, array $user, string $note): void
    {
        $table = self::TABLES[$category] ?? null;
        if ($table === null) {
            return;
        }
        $asset = $this->findAsset($category, $assetId);
        if ($asset === null) {
            return;
        }
        $old = strtolower(trim((string) ($asset['status'] ?? '')));
        if (in_array($old, ['disposed', 'retired'], true)) {
            return;
        }
        $uid = isset($user['id']) ? (int) $user['id'] : null;
        $this->pdo->prepare(
            "UPDATE {$table} SET status = 'disposed', updated_by = :uid, updated_at = NOW() WHERE id = :id"
        )->execute(['uid' => $uid, 'id' => $assetId]);

        try {
            $this->pdo->prepare(
                'INSERT INTO asset_status_history
                    (asset_type, asset_id, company_id, from_status, to_status, note, changed_by)
                 VALUES (:t, :aid, :cid, :fr, \'disposed\', :note, :uid)'
            )->execute([
                't' => $category,
                'aid' => $assetId,
                'cid' => ((int) ($asset['company_id'] ?? 0)) ?: null,
                'fr' => $old !== '' ? $old : null,
                'note' => $note !== '' ? $note : null,
                'uid' => $uid,
            ]);
        } catch (\Throwable) {
            // ignore
        }
    }

    private function restoreAssetStatus(string $category, int $assetId, array $user): void
    {
        $table = self::TABLES[$category] ?? null;
        if ($table === null) {
            return;
        }
        $asset = $this->findAsset($category, $assetId);
        if ($asset === null) {
            return;
        }
        $old = strtolower(trim((string) ($asset['status'] ?? '')));
        if (! in_array($old, ['disposed', 'retired'], true)) {
            return;
        }
        $uid = isset($user['id']) ? (int) $user['id'] : null;
        $this->pdo->prepare(
            "UPDATE {$table} SET status = 'available', updated_by = :uid, updated_at = NOW() WHERE id = :id"
        )->execute(['uid' => $uid, 'id' => $assetId]);
        try {
            $this->pdo->prepare(
                'INSERT INTO asset_status_history
                    (asset_type, asset_id, company_id, from_status, to_status, note, changed_by)
                 VALUES (:t, :aid, :cid, :fr, \'available\', :note, :uid)'
            )->execute([
                't' => $category,
                'aid' => $assetId,
                'cid' => ((int) ($asset['company_id'] ?? 0)) ?: null,
                'fr' => $old,
                'note' => 'Restored from Dispose Asset Report',
                'uid' => $uid,
            ]);
        } catch (\Throwable) {
            // ignore
        }
    }

    /** @param array<string, mixed> $row */
    private function present(array $row): array
    {
        foreach (['old_specs', 'new_specs'] as $jsonKey) {
            if (isset($row[$jsonKey]) && is_string($row[$jsonKey])) {
                $decoded = json_decode($row[$jsonKey], true);
                $row[$jsonKey] = is_array($decoded) ? $decoded : $row[$jsonKey];
            }
        }
        $row['is_replacement'] = ! empty($row['is_replacement']);
        return $row;
    }

    private function normalizeDate(mixed $value): ?string
    {
        if ($value === null || $value === '') {
            return null;
        }
        $s = trim((string) $value);
        if (preg_match('/^\d{4}-\d{2}-\d{2}/', $s, $m)) {
            return substr($s, 0, 10);
        }
        $ts = strtotime($s);
        return $ts ? date('Y-m-d', $ts) : null;
    }
}

<?php

declare(strict_types=1);

namespace Indra\Itam\Controllers;

use Indra\Itam\Http\Request;
use Indra\Itam\Http\Response;
use Indra\Itam\Services\SystemAuditService;
use Indra\Itam\Support\Auth;
use PDO;

/**
 * Buffer stock — spare PCs, keyboards, mice and other peripherals kept in reserve.
 */
final class BufferStockController
{
    private const ITEM_TYPES = [
        'pc', 'laptop', 'monitor', 'keyboard', 'mouse', 'keyboard_mouse_combo', 'headset',
        'webcam', 'ups', 'printer', 'cable', 'adapter', 'storage', 'ram', 'other',
    ];

    private const CONDITIONS = ['new', 'used', 'refurbished'];

    private bool $tableReady = false;

    public function __construct(private readonly PDO $pdo)
    {
    }

    public function ensureTable(): void
    {
        if ($this->tableReady) {
            return;
        }
        $this->pdo->exec(
            "CREATE TABLE IF NOT EXISTS buffer_stock_items (
                id              BIGSERIAL PRIMARY KEY,
                company_id      INTEGER NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
                location_id     INTEGER REFERENCES locations (id) ON DELETE SET NULL,
                item_type       TEXT NOT NULL DEFAULT 'other',
                item_name       TEXT NOT NULL,
                brand           TEXT,
                model           TEXT,
                serial_number   TEXT,
                quantity        INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
                min_quantity    INTEGER NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
                condition       TEXT NOT NULL DEFAULT 'new',
                storage_place   TEXT,
                notes           TEXT,
                is_active       BOOLEAN NOT NULL DEFAULT TRUE,
                created_by      INTEGER,
                updated_by      INTEGER,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )"
        );
        $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_buffer_stock_company ON buffer_stock_items (company_id)');
        $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_buffer_stock_type ON buffer_stock_items (item_type)');
        $this->tableReady = true;
    }

    /** GET /api/buffer-stock */
    public function index(Request $request, array $user): void
    {
        $this->ensureTable();

        $company = strtoupper(trim((string) $request->input('company', '')));
        if ($company === 'ITL') {
            $company = 'IT';
        }
        $type = strtolower(trim((string) $request->input('item_type', '')));
        $q = trim((string) $request->input('q', ''));
        $locationId = (int) $request->input('location_id', 0);

        $where = ['b.is_active = TRUE'];
        $params = [];

        if ($company !== '' && $company !== 'ALL') {
            $where[] = 'c.code = :company';
            $params['company'] = $company;
        }
        if (! Auth::hasGlobalAccess($user) && ! empty($user['company_id'])) {
            $where[] = 'b.company_id = :user_company';
            $params['user_company'] = (int) $user['company_id'];
        }
        if ($type !== '' && $type !== 'all') {
            $where[] = 'b.item_type = :item_type';
            $params['item_type'] = $type;
        }
        if ($locationId > 0) {
            $where[] = 'b.location_id = :location_id';
            $params['location_id'] = $locationId;
        }
        if ($q !== '') {
            $where[] = '(b.item_name ILIKE :q OR b.brand ILIKE :q OR b.model ILIKE :q
                OR b.serial_number ILIKE :q OR b.notes ILIKE :q OR b.storage_place ILIKE :q)';
            $params['q'] = '%' . $q . '%';
        }

        $sql = 'SELECT b.*, c.code AS company_code, c.short_name AS company_short,
                       l.name AS location_name
                FROM buffer_stock_items b
                JOIN companies c ON c.id = b.company_id
                LEFT JOIN locations l ON l.id = b.location_id
                WHERE ' . implode(' AND ', $where) . '
                ORDER BY b.item_type ASC, b.item_name ASC, b.id ASC';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $byType = [];
        $totalQty = 0;
        $low = 0;
        foreach ($rows as &$r) {
            $qty = (int) $r['quantity'];
            $min = (int) $r['min_quantity'];
            $r['is_low'] = $min > 0 && $qty <= $min;
            $totalQty += $qty;
            if ($r['is_low']) {
                $low++;
            }
            $t = (string) $r['item_type'];
            $byType[$t] = ($byType[$t] ?? 0) + $qty;
        }
        unset($r);

        Response::json([
            'data' => $rows,
            'meta' => [
                'total_lines' => count($rows),
                'total_quantity' => $totalQty,
                'low_stock_lines' => $low,
                'by_type' => $byType,
            ],
        ]);
    }

    /** POST /api/buffer-stock */
    public function store(Request $request, array $user): void
    {
        if (! $this->canManage($user)) {
            Response::error('Only IT staff can manage buffer stock', 403);
            return;
        }
        $this->ensureTable();

        $parsed = $this->parse($request, null);
        if (isset($parsed['error'])) {
            Response::error($parsed['error'], 422);
            return;
        }
        $d = $parsed['data'];
        Auth::assertCompanyAccess($user, (int) $d['company_id']);

        $stmt = $this->pdo->prepare(
            'INSERT INTO buffer_stock_items
                (company_id, location_id, item_type, item_name, brand, model, serial_number,
                 quantity, min_quantity, condition, storage_place, notes, created_by, updated_by)
             VALUES
                (:company_id, :location_id, :item_type, :item_name, :brand, :model, :serial_number,
                 :quantity, :min_quantity, :condition, :storage_place, :notes, :uid, :uid)
             RETURNING id'
        );
        $stmt->execute($d + ['uid' => $this->uid($user)]);
        $id = (int) $stmt->fetchColumn();

        (new SystemAuditService($this->pdo))->log(
            $this->uid($user),
            'buffer_stock.create',
            $request,
            null,
            ['id' => $id, 'item_name' => $d['item_name'], 'quantity' => $d['quantity']]
        );

        Response::json(['data' => $this->present($this->find($id)), 'message' => 'Buffer stock item added'], 201);
    }

    /** PUT /api/buffer-stock/{id} */
    public function update(Request $request, array $user, array $params): void
    {
        if (! $this->canManage($user)) {
            Response::error('Only IT staff can manage buffer stock', 403);
            return;
        }
        $this->ensureTable();
        $id = (int) ($params['id'] ?? 0);
        $existing = $this->find($id);
        if ($existing === null) {
            Response::error('Buffer stock item not found', 404);
            return;
        }
        Auth::assertCompanyAccess($user, (int) $existing['company_id']);

        $parsed = $this->parse($request, $existing);
        if (isset($parsed['error'])) {
            Response::error($parsed['error'], 422);
            return;
        }
        $d = $parsed['data'];
        Auth::assertCompanyAccess($user, (int) $d['company_id']);

        $stmt = $this->pdo->prepare(
            'UPDATE buffer_stock_items SET
                company_id = :company_id,
                location_id = :location_id,
                item_type = :item_type,
                item_name = :item_name,
                brand = :brand,
                model = :model,
                serial_number = :serial_number,
                quantity = :quantity,
                min_quantity = :min_quantity,
                condition = :condition,
                storage_place = :storage_place,
                notes = :notes,
                updated_by = :uid,
                updated_at = NOW()
             WHERE id = :id'
        );
        $stmt->execute($d + ['uid' => $this->uid($user), 'id' => $id]);

        (new SystemAuditService($this->pdo))->log(
            $this->uid($user),
            'buffer_stock.update',
            $request,
            null,
            ['id' => $id, 'quantity' => $d['quantity']]
        );

        Response::json(['data' => $this->present($this->find($id)), 'message' => 'Buffer stock item updated']);
    }

    /** POST /api/buffer-stock/{id}/adjust — add / take out units */
    public function adjust(Request $request, array $user, array $params): void
    {
        if (! $this->canManage($user)) {
            Response::error('Only IT staff can manage buffer stock', 403);
            return;
        }
        $this->ensureTable();
        $id = (int) ($params['id'] ?? 0);
        $existing = $this->find($id);
        if ($existing === null) {
            Response::error('Buffer stock item not found', 404);
            return;
        }
        Auth::assertCompanyAccess($user, (int) $existing['company_id']);

        $delta = (int) $request->input('delta', 0);
        if ($delta === 0) {
            Response::error('Enter a quantity to add or remove', 422);
            return;
        }
        $newQty = (int) $existing['quantity'] + $delta;
        if ($newQty < 0) {
            Response::error('Not enough stock — only ' . (int) $existing['quantity'] . ' available', 422);
            return;
        }

        $this->pdo->prepare(
            'UPDATE buffer_stock_items
             SET quantity = :q, updated_by = :uid, updated_at = NOW()
             WHERE id = :id'
        )->execute(['q' => $newQty, 'uid' => $this->uid($user), 'id' => $id]);

        (new SystemAuditService($this->pdo))->log(
            $this->uid($user),
            'buffer_stock.adjust',
            $request,
            null,
            [
                'id' => $id,
                'delta' => $delta,
                'from' => (int) $existing['quantity'],
                'to' => $newQty,
                'reason' => trim((string) $request->input('reason', '')) ?: null,
            ]
        );

        Response::json(['data' => $this->present($this->find($id)), 'message' => 'Stock updated']);
    }

    /** DELETE /api/buffer-stock/{id} */
    public function destroy(Request $request, array $user, array $params): void
    {
        if (! $this->canManage($user)) {
            Response::error('Only IT staff can manage buffer stock', 403);
            return;
        }
        $this->ensureTable();
        $id = (int) ($params['id'] ?? 0);
        $existing = $this->find($id);
        if ($existing === null) {
            Response::error('Buffer stock item not found', 404);
            return;
        }
        Auth::assertCompanyAccess($user, (int) $existing['company_id']);

        $this->pdo->prepare(
            'UPDATE buffer_stock_items SET is_active = FALSE, updated_by = :uid, updated_at = NOW() WHERE id = :id'
        )->execute(['uid' => $this->uid($user), 'id' => $id]);

        (new SystemAuditService($this->pdo))->log(
            $this->uid($user),
            'buffer_stock.delete',
            $request,
            null,
            ['id' => $id, 'item_name' => $existing['item_name']]
        );

        Response::json(['ok' => true]);
    }

    private function canManage(array $user): bool
    {
        return Auth::canWrite($user)
            && in_array(Auth::roleOf($user), ['super_admin', 'it_admin', 'it_staff'], true);
    }

    private function uid(array $user): ?int
    {
        return isset($user['id']) ? (int) $user['id'] : null;
    }

    /** @return array<string, mixed>|null */
    private function find(int $id): ?array
    {
        if ($id < 1) {
            return null;
        }
        $stmt = $this->pdo->prepare(
            'SELECT b.*, c.code AS company_code, c.short_name AS company_short, l.name AS location_name
             FROM buffer_stock_items b
             JOIN companies c ON c.id = b.company_id
             LEFT JOIN locations l ON l.id = b.location_id
             WHERE b.id = :id AND b.is_active = TRUE
             LIMIT 1'
        );
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row ?: null;
    }

    /**
     * @param array<string, mixed>|null $row
     * @return array<string, mixed>
     */
    private function present(?array $row): array
    {
        if ($row === null) {
            return [];
        }
        $qty = (int) ($row['quantity'] ?? 0);
        $min = (int) ($row['min_quantity'] ?? 0);
        $row['is_low'] = $min > 0 && $qty <= $min;
        return $row;
    }

    /**
     * @param array<string, mixed>|null $existing
     * @return array{data?: array<string, mixed>, error?: string}
     */
    private function parse(Request $request, ?array $existing): array
    {
        $get = static function (string $key, mixed $fallback = null) use ($request, $existing): mixed {
            if (is_array($request->body) && array_key_exists($key, $request->body)) {
                return $request->body[$key];
            }
            return $existing[$key] ?? $fallback;
        };

        $companyId = (int) $get('company_id', 0);
        if ($companyId < 1) {
            return ['error' => 'Company is required'];
        }

        $type = strtolower(trim((string) $get('item_type', 'other')));
        if (! in_array($type, self::ITEM_TYPES, true)) {
            $type = 'other';
        }

        $name = trim((string) $get('item_name', ''));
        if ($name === '') {
            $name = ucwords(str_replace('_', ' ', $type));
        }

        $quantity = (int) $get('quantity', 0);
        $min = (int) $get('min_quantity', 0);
        if ($quantity < 0 || $min < 0) {
            return ['error' => 'Quantity cannot be negative'];
        }

        $condition = strtolower(trim((string) $get('condition', 'new')));
        if (! in_array($condition, self::CONDITIONS, true)) {
            $condition = 'new';
        }

        $locationId = (int) $get('location_id', 0);
        if ($locationId > 0) {
            $chk = $this->pdo->prepare('SELECT 1 FROM locations WHERE id = :id AND company_id = :cid LIMIT 1');
            $chk->execute(['id' => $locationId, 'cid' => $companyId]);
            if (! $chk->fetchColumn()) {
                return ['error' => 'Location does not belong to this company'];
            }
        }

        $opt = static function (mixed $v): ?string {
            $s = trim((string) ($v ?? ''));
            return $s !== '' ? $s : null;
        };

        return [
            'data' => [
                'company_id' => $companyId,
                'location_id' => $locationId > 0 ? $locationId : null,
                'item_type' => $type,
                'item_name' => $name,
                'brand' => $opt($get('brand')),
                'model' => $opt($get('model')),
                'serial_number' => $opt($get('serial_number')),
                'quantity' => $quantity,
                'min_quantity' => $min,
                'condition' => $condition,
                'storage_place' => $opt($get('storage_place')),
                'notes' => $opt($get('notes')),
            ],
        ];
    }
}

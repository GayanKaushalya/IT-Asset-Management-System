<?php

declare(strict_types=1);

namespace Indra\Itam\Controllers;

use Indra\Itam\Http\Request;
use Indra\Itam\Http\Response;
use Indra\Itam\Support\Auth;
use PDO;

/**
 * Preference-based reports: pick a dataset, filters, and columns, then preview or export Excel.
 */
final class CustomReportController
{
    public function __construct(private readonly PDO $pdo)
    {
    }

    /** GET /api/reports/custom/catalog */
    public function catalog(Request $request, array $user): void
    {
        $companies = $this->companiesFor($user);
        $locations = $this->locationsFor($user);

        Response::json([
            'data' => [
                'datasets' => array_values($this->datasetCatalog()),
                'companies' => $companies,
                'locations' => $locations,
            ],
        ]);
    }

    /** GET /api/reports/custom */
    public function preview(Request $request, array $user): void
    {
        $built = $this->build($request, $user);
        if ($built === null) {
            return;
        }

        $limit = min(200, max(1, (int) $request->input('limit', 100)));
        $rows = array_slice($built['rows'], 0, $limit);

        Response::json([
            'data' => [
                'dataset' => $built['dataset'],
                'title' => $built['title'],
                'columns' => $built['columns'],
                'total' => count($built['rows']),
                'shown' => count($rows),
                'rows' => $rows,
            ],
        ]);
    }

    /** GET /api/reports/custom/export */
    public function export(Request $request, array $user): void
    {
        $built = $this->build($request, $user);
        if ($built === null) {
            return;
        }

        $safeName = preg_replace('/[^A-Za-z0-9_-]+/', '-', $built['dataset']) ?: 'report';
        $filename = 'itams-' . strtolower($safeName) . '-' . date('Ymd-His') . '.xls';

        http_response_code(200);
        header('Content-Type: application/vnd.ms-excel; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $filename . '"');
        header('Cache-Control: no-store');

        $xmlEscape = static function (mixed $value): string {
            return htmlspecialchars(trim((string) ($value ?? '')), ENT_QUOTES | ENT_XML1, 'UTF-8');
        };

        echo '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
        echo '<?mso-application progid="Excel.Sheet"?>' . "\n";
        echo '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"' . "\n";
        echo ' xmlns:o="urn:schemas-microsoft-com:office:office"' . "\n";
        echo ' xmlns:x="urn:schemas-microsoft-com:office:excel"' . "\n";
        echo ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"' . "\n";
        echo ' xmlns:html="http://www.w3.org/TR/REC-html40">' . "\n";
        echo '<Styles>' . "\n";
        echo '<Style ss:ID="header"><Font ss:Bold="1"/><Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/></Style>' . "\n";
        echo '</Styles>' . "\n";
        echo '<Worksheet ss:Name="' . $xmlEscape(substr($built['title'], 0, 31)) . '"><Table>' . "\n";

        echo '<Row>';
        foreach ($built['columns'] as $col) {
            echo '<Cell ss:StyleID="header"><Data ss:Type="String">' . $xmlEscape($col['label']) . '</Data></Cell>';
        }
        echo '</Row>' . "\n";

        foreach ($built['rows'] as $row) {
            echo '<Row>';
            foreach ($built['columns'] as $col) {
                $value = $row[$col['key']] ?? '';
                echo '<Cell><Data ss:Type="String">' . $xmlEscape($value) . '</Data></Cell>';
            }
            echo '</Row>' . "\n";
        }

        echo '</Table></Worksheet></Workbook>';
    }

    /**
     * @return array{dataset:string,title:string,columns:list<array{key:string,label:string}>,rows:list<array<string,string>>}|null
     */
    private function build(Request $request, array $user): ?array
    {
        $dataset = strtolower(trim((string) $request->input('dataset', 'mobile_phone')));
        $catalog = $this->datasetCatalog();
        if (! isset($catalog[$dataset])) {
            Response::error('Choose a valid report type', 422);
            return null;
        }

        $def = $catalog[$dataset];
        $selected = $this->selectedColumns($request, $def);
        if ($selected === []) {
            Response::error('Select at least one column', 422);
            return null;
        }

        $rawRows = $this->fetchRows($dataset, $request, $user);
        $rows = [];
        foreach ($rawRows as $raw) {
            $line = [];
            foreach ($selected as $col) {
                $line[$col['key']] = $this->cellValue($raw, $col['key']);
            }
            $rows[] = $line;
        }

        return [
            'dataset' => $dataset,
            'title' => (string) $def['label'],
            'columns' => $selected,
            'rows' => $rows,
        ];
    }

    /**
     * @param array<string, mixed> $def
     * @return list<array{key:string,label:string}>
     */
    private function selectedColumns(Request $request, array $def): array
    {
        $available = [];
        foreach ($def['columns'] as $col) {
            $available[$col['key']] = $col;
        }

        $raw = trim((string) $request->input('columns', ''));
        $keys = $raw === ''
            ? array_values(array_map(
                static fn (array $c): string => $c['key'],
                array_filter($def['columns'], static fn (array $c): bool => ! empty($c['default']))
            ))
            : array_values(array_filter(array_map('trim', explode(',', $raw))));

        $selected = [];
        foreach ($keys as $key) {
            if (isset($available[$key])) {
                $selected[] = [
                    'key' => $available[$key]['key'],
                    'label' => $available[$key]['label'],
                ];
            }
        }

        return $selected;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function fetchRows(string $dataset, Request $request, array $user): array
    {
        return match ($dataset) {
            'all_assets' => $this->fetchAllAssets($request, $user),
            'laptop', 'mobile_phone', 'sim', 'pc', 'printer', 'other' => $this->fetchAssets($dataset, $request, $user),
            'employee' => $this->fetchEmployees($request, $user),
            'handover' => $this->fetchHandovers($request, $user),
            'expenditure' => $this->fetchExpenditures($request, $user),
            default => [],
        };
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function fetchAllAssets(Request $request, array $user): array
    {
        $rows = [];
        foreach (['laptop', 'mobile_phone', 'sim', 'pc', 'printer', 'other'] as $kind) {
            foreach ($this->fetchAssets($kind, $request, $user) as $row) {
                $row['asset_type'] = $this->assetTypeLabel($kind);
                $rows[] = $row;
            }
        }

        usort($rows, static function (array $a, array $b): int {
            return [$a['company_code'] ?? '', $a['asset_type'] ?? '', $a['asset_tag'] ?? '']
                <=> [$b['company_code'] ?? '', $b['asset_type'] ?? '', $b['asset_tag'] ?? ''];
        });

        return $rows;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function fetchAssets(string $kind, Request $request, array $user): array
    {
        $table = match ($kind) {
            'laptop' => 'laptops',
            'mobile_phone', 'sim' => 'mobile_phones',
            'pc' => 'pcs',
            'printer' => 'printers',
            default => 'other_assets',
        };

        $holder = match ($kind) {
            'other' => "COALESCE(NULLIF(TRIM(a.user_name), ''), NULLIF(TRIM(a.pc_name), ''))",
            'printer' => "NULLIF(TRIM(a.pc_name), '')",
            default => "NULLIF(TRIM(a.allocated_person), '')",
        };
        $currentUser = "CASE
            WHEN {$holder} IS NOT NULL THEN {$holder}
            WHEN a.status::text = 'available' THEN 'IT Department'
            ELSE NULL
        END";

        $hasAssignee = in_array($kind, ['laptop', 'mobile_phone', 'sim', 'pc'], true);
        $originalPerson = $hasAssignee ? 'a.original_assigned_person' : 'NULL::varchar';
        $allocatedOn = $hasAssignee ? 'a.allocated_on' : ($kind === 'other' ? 'a.handover_date' : 'NULL::date');

        $extra = match ($kind) {
            'laptop' => "a.cpu, a.ram_gb, a.storage_gb, a.pc_name,
                         NULL::varchar AS imei_number, NULL::varchar AS imei_number_2, NULL::varchar AS phone_number,
                         NULL::varchar AS item_name, NULL::varchar AS user_name, NULL::text AS specification,
                         a.is_legacy, FALSE AS is_sim",
            'mobile_phone', 'sim' => "NULL::varchar AS cpu, NULL::numeric AS ram_gb, NULL::numeric AS storage_gb, a.pc_name,
                         a.imei_number, a.imei_number_2, a.phone_number,
                         NULL::varchar AS item_name, NULL::varchar AS user_name, NULL::text AS specification,
                         a.is_legacy, a.is_sim",
            'pc' => "a.cpu, a.ram_gb, a.storage_gb, a.pc_name,
                         NULL::varchar AS imei_number, NULL::varchar AS imei_number_2, NULL::varchar AS phone_number,
                         NULL::varchar AS item_name, NULL::varchar AS user_name, NULL::text AS specification,
                         CASE WHEN COALESCE(a.newly_purchased, FALSE) THEN FALSE ELSE TRUE END AS is_legacy,
                         FALSE AS is_sim",
            'other' => "NULL::varchar AS cpu, NULL::numeric AS ram_gb, NULL::numeric AS storage_gb, a.pc_name,
                         NULL::varchar AS imei_number, NULL::varchar AS imei_number_2, NULL::varchar AS phone_number,
                         a.item_name, a.user_name, a.specification,
                         FALSE AS is_legacy, FALSE AS is_sim",
            default => "NULL::varchar AS cpu, NULL::numeric AS ram_gb, NULL::numeric AS storage_gb, a.pc_name,
                         NULL::varchar AS imei_number, NULL::varchar AS imei_number_2, NULL::varchar AS phone_number,
                         NULL::varchar AS item_name, NULL::varchar AS user_name, NULL::text AS specification,
                         FALSE AS is_legacy, FALSE AS is_sim",
        };

        $sql = "SELECT a.asset_tag, a.brand, a.model, a.serial_number, a.status::text AS status,
                       a.invoice_no, a.purchase_amount_lkr, a.purchase_date, a.warranty_expires_on, a.notes,
                       {$originalPerson} AS original_assigned_person, {$allocatedOn} AS allocated_on,
                       {$extra},
                       {$currentUser} AS current_user,
                       c.code AS company_code, c.short_name AS company_short, c.name AS company_name,
                       loc.name AS location_name, d.name AS department_name
                FROM {$table} a
                JOIN companies c ON c.id = a.company_id
                LEFT JOIN locations loc ON loc.id = a.location_id
                LEFT JOIN departments d ON d.id = a.department_id
                WHERE c.code <> 'FOTON'";
        $params = [];

        if ($kind === 'sim') {
            $sql .= ' AND COALESCE(a.is_sim, FALSE) = TRUE';
        } elseif ($kind === 'mobile_phone') {
            $sql .= ' AND COALESCE(a.is_sim, FALSE) IS NOT TRUE';
        }

        $this->applyCompanyScope($sql, $params, $user, $request, 'a.company_id', 'c.code');

        $status = trim((string) $request->input('status', ''));
        if ($status !== '' && $status !== 'all') {
            $sql .= ' AND a.status::text = :status';
            $params['status'] = $status;
        }

        $locationId = (int) $request->input('location_id', 0);
        if ($locationId > 0) {
            $sql .= ' AND a.location_id = :location_id';
            $params['location_id'] = $locationId;
        }

        $current = trim((string) $request->input('current_user', ''));
        if ($current !== '') {
            $sql .= " AND {$currentUser} ILIKE :current_user";
            $params['current_user'] = '%' . $current . '%';
        }

        $q = trim((string) $request->input('q', ''));
        if ($q !== '') {
            $sql .= " AND (
                a.asset_tag ILIKE :q OR COALESCE(a.brand, '') ILIKE :q2 OR COALESCE(a.model, '') ILIKE :q3
                OR COALESCE(a.serial_number, '') ILIKE :q4 OR COALESCE({$currentUser}, '') ILIKE :q5
                OR COALESCE({$originalPerson}, '') ILIKE :q6
                OR COALESCE(loc.name, '') ILIKE :q7
            ";
            $params['q'] = '%' . $q . '%';
            $params['q2'] = '%' . $q . '%';
            $params['q3'] = '%' . $q . '%';
            $params['q4'] = '%' . $q . '%';
            $params['q5'] = '%' . $q . '%';
            $params['q6'] = '%' . $q . '%';
            $params['q7'] = '%' . $q . '%';
            if ($kind === 'mobile_phone' || $kind === 'sim') {
                $sql .= " OR COALESCE(a.phone_number, '') ILIKE :q8 OR COALESCE(a.imei_number, '') ILIKE :q9";
                $params['q8'] = '%' . $q . '%';
                $params['q9'] = '%' . $q . '%';
            }
            if ($kind === 'other') {
                $sql .= " OR COALESCE(a.item_name, '') ILIKE :q8 OR COALESCE(a.user_name, '') ILIKE :q9";
                $params['q8'] = '%' . $q . '%';
                $params['q9'] = '%' . $q . '%';
            }
            $sql .= ')';
        }

        $sql .= ' ORDER BY c.code, a.asset_tag';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function fetchEmployees(Request $request, array $user): array
    {
        $sql = "SELECT e.staff_id, e.name, e.title, e.epf_number, e.employment_status AS status,
                       e.designation, e.work_location AS location_name, e.department_name,
                       CASE WHEN e.title IS NOT NULL AND e.title <> '' THEN e.title || '. ' || e.name ELSE e.name END AS display_name,
                       c.code AS company_code, c.short_name AS company_short, c.name AS company_name
                FROM employees e
                JOIN companies c ON c.id = e.company_id
                WHERE e.is_active = TRUE AND c.code <> 'FOTON'";
        $params = [];
        $this->applyCompanyScope($sql, $params, $user, $request, 'e.company_id', 'c.code');

        $status = trim((string) $request->input('status', ''));
        if ($status !== '' && $status !== 'all') {
            $sql .= ' AND e.employment_status = :status';
            $params['status'] = $status;
        }

        $location = trim((string) $request->input('location_name', ''));
        if ($location !== '') {
            $sql .= ' AND e.work_location ILIKE :location_name';
            $params['location_name'] = '%' . $location . '%';
        }

        $q = trim((string) $request->input('q', ''));
        if ($q !== '') {
            $sql .= " AND (
                e.name ILIKE :q OR e.staff_id ILIKE :q2 OR COALESCE(e.epf_number, '') ILIKE :q3
                OR COALESCE(e.designation, '') ILIKE :q4 OR COALESCE(e.work_location, '') ILIKE :q5
                OR COALESCE(e.department_name, '') ILIKE :q6
            )";
            $like = '%' . $q . '%';
            $params['q'] = $like;
            $params['q2'] = $like;
            $params['q3'] = $like;
            $params['q4'] = $like;
            $params['q5'] = $like;
            $params['q6'] = $like;
        }

        $sql .= ' ORDER BY c.code, e.name';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function fetchHandovers(Request $request, array $user): array
    {
        $sql = "SELECT h.asset_type, h.handover_date, h.assigned_person_name AS current_user,
                       h.return_date, h.gate_pass_no, h.checkout_condition, h.return_condition,
                       CASE WHEN h.is_open THEN 'open' ELSE 'returned' END AS status,
                       COALESCE(l.asset_tag, m.asset_tag, p.asset_tag, pr.asset_tag, o.asset_tag) AS asset_tag,
                       COALESCE(l.brand, m.brand, p.brand, pr.brand, o.brand) AS brand,
                       COALESCE(l.model, m.model, p.model, pr.model, o.model) AS model,
                       c.code AS company_code, c.short_name AS company_short, c.name AS company_name
                FROM asset_handovers h
                JOIN companies c ON c.id = h.company_id
                LEFT JOIN laptops l ON h.asset_type = 'laptop' AND l.id = h.asset_id
                LEFT JOIN mobile_phones m ON h.asset_type = 'mobile_phone' AND m.id = h.asset_id
                LEFT JOIN pcs p ON h.asset_type = 'pc' AND p.id = h.asset_id
                LEFT JOIN printers pr ON h.asset_type = 'printer' AND pr.id = h.asset_id
                LEFT JOIN other_assets o ON h.asset_type = 'other' AND o.id = h.asset_id
                WHERE c.code <> 'FOTON'";
        $params = [];
        $this->applyCompanyScope($sql, $params, $user, $request, 'h.company_id', 'c.code');

        $status = trim((string) $request->input('status', ''));
        if ($status === 'open') {
            $sql .= ' AND h.is_open = TRUE';
        } elseif ($status === 'returned') {
            $sql .= ' AND h.is_open = FALSE';
        }

        $current = trim((string) $request->input('current_user', ''));
        if ($current !== '') {
            $sql .= ' AND h.assigned_person_name ILIKE :current_user';
            $params['current_user'] = '%' . $current . '%';
        }

        $q = trim((string) $request->input('q', ''));
        if ($q !== '') {
            $sql .= " AND (
                COALESCE(h.assigned_person_name, '') ILIKE :q
                OR COALESCE(h.gate_pass_no, '') ILIKE :q2
                OR COALESCE(l.asset_tag, m.asset_tag, p.asset_tag, pr.asset_tag, o.asset_tag, '') ILIKE :q3
            )";
            $like = '%' . $q . '%';
            $params['q'] = $like;
            $params['q2'] = $like;
            $params['q3'] = $like;
        }

        $sql .= ' ORDER BY h.handover_date DESC, h.id DESC';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function fetchExpenditures(Request $request, array $user): array
    {
        $sql = "SELECT e.expense_date, e.invoice_no, e.reference_no, e.supplier_name,
                       e.expense_category, e.payment_status AS status, e.total_lkr,
                       e.amount_paid_lkr, (e.total_lkr - e.amount_paid_lkr) AS pending_lkr,
                       e.payment_date, e.remarks AS notes,
                       c.code AS company_code, c.short_name AS company_short, c.name AS company_name,
                       loc.name AS location_name, d.name AS department_name
                FROM it_expenditures e
                JOIN companies c ON c.id = e.company_id
                LEFT JOIN locations loc ON loc.id = e.location_id
                LEFT JOIN departments d ON d.id = e.department_id
                WHERE e.is_active = TRUE AND COALESCE(e.is_voided, FALSE) = FALSE AND c.code <> 'FOTON'";
        $params = [];
        $this->applyCompanyScope($sql, $params, $user, $request, 'e.company_id', 'c.code');

        $status = trim((string) $request->input('status', ''));
        if ($status !== '' && $status !== 'all') {
            $sql .= ' AND e.payment_status = :status';
            $params['status'] = $status;
        }

        $locationId = (int) $request->input('location_id', 0);
        if ($locationId > 0) {
            $sql .= ' AND e.location_id = :location_id';
            $params['location_id'] = $locationId;
        }

        $q = trim((string) $request->input('q', ''));
        if ($q !== '') {
            $sql .= " AND (
                COALESCE(e.invoice_no, '') ILIKE :q OR COALESCE(e.reference_no, '') ILIKE :q2
                OR COALESCE(e.supplier_name, '') ILIKE :q3 OR COALESCE(e.expense_category, '') ILIKE :q4
            )";
            $like = '%' . $q . '%';
            $params['q'] = $like;
            $params['q2'] = $like;
            $params['q3'] = $like;
            $params['q4'] = $like;
        }

        $from = trim((string) $request->input('from_date', ''));
        $to = trim((string) $request->input('to_date', ''));
        if ($from !== '') {
            $sql .= ' AND e.expense_date >= :from_date';
            $params['from_date'] = $from;
        }
        if ($to !== '') {
            $sql .= ' AND e.expense_date <= :to_date';
            $params['to_date'] = $to;
        }

        $sql .= ' ORDER BY e.expense_date DESC, e.id DESC';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
    }

    /**
     * @param array<string, mixed> $params
     */
    private function applyCompanyScope(
        string &$sql,
        array &$params,
        array $user,
        Request $request,
        string $companyIdCol,
        string $companyCodeCol
    ): void {
        if (! Auth::hasGlobalAccess($user)) {
            $sql .= " AND {$companyIdCol} = :scope_company_id";
            $params['scope_company_id'] = (int) $user['company_id'];
            return;
        }

        $company = strtoupper(trim((string) $request->input('company', '')));
        if ($company === 'ITL') {
            $company = 'IT';
        }
        if ($company !== '' && $company !== 'ALL') {
            $sql .= " AND {$companyCodeCol} = :company_code";
            $params['company_code'] = $company;
        }
    }

    /** @param array<string, mixed> $row */
    private function cellValue(array $row, string $key): string
    {
        if ($key === 'company') {
            $code = strtoupper((string) ($row['company_code'] ?? ''));
            return match ($code) {
                'IT' => 'ITL',
                'SIM' => 'SIM pool',
                default => $code !== '' ? $code : (string) ($row['company_short'] ?? ''),
            };
        }
        if ($key === 'status') {
            return $this->statusLabel((string) ($row['status'] ?? ''));
        }
        if ($key === 'stock_type') {
            return $this->truthy($row['is_legacy'] ?? false) ? 'Old' : 'New';
        }
        if ($key === 'asset_type' && isset($row['asset_type'])) {
            $type = (string) $row['asset_type'];
            return $this->assetTypeLabel($type) !== $type ? $this->assetTypeLabel($type) : $type;
        }

        $value = $row[$key] ?? '';
        if ($value === null) {
            return '';
        }
        if (is_bool($value)) {
            return $value ? 'Yes' : 'No';
        }
        if (in_array($key, ['purchase_amount_lkr', 'total_lkr', 'amount_paid_lkr', 'pending_lkr', 'ram_gb', 'storage_gb'], true)) {
            if ($value === '' || ! is_numeric($value)) {
                return trim((string) $value);
            }
            return number_format((float) $value, in_array($key, ['ram_gb', 'storage_gb'], true) ? 1 : 2, '.', '');
        }

        return trim((string) $value);
    }

    private function statusLabel(string $status): string
    {
        return match (strtolower($status)) {
            'deployed' => 'Assigned',
            'available' => 'Available',
            'under_repair' => 'Under repair',
            'on_loan' => 'On loan',
            'disposed' => 'Disposed',
            'lost' => 'Lost / stolen',
            'pending' => 'Pending',
            'partially_paid' => 'Partial',
            'paid' => 'Done',
            'overdue' => 'Overdue',
            'open' => 'Open',
            'returned' => 'Returned',
            default => $status,
        };
    }

    private function assetTypeLabel(string $kind): string
    {
        return match ($kind) {
            'laptop' => 'Laptop',
            'mobile_phone' => 'Mobile phone',
            'sim' => 'SIM card',
            'pc' => 'PC',
            'printer' => 'Printer',
            'other' => 'Other',
            default => $kind,
        };
    }

    private function truthy(mixed $value): bool
    {
        return $value === true || $value === 1 || $value === '1' || $value === 't' || $value === 'true';
    }

    /**
     * @return array<string, array<string, mixed>>
     */
    private function datasetCatalog(): array
    {
        $assetCommon = [
            ['key' => 'asset_tag', 'label' => 'Asset tag', 'default' => true],
            ['key' => 'company', 'label' => 'Company', 'default' => true],
            ['key' => 'brand', 'label' => 'Brand', 'default' => true],
            ['key' => 'model', 'label' => 'Model', 'default' => true],
            ['key' => 'serial_number', 'label' => 'Serial number', 'default' => false],
            ['key' => 'status', 'label' => 'Status', 'default' => true],
            ['key' => 'current_user', 'label' => 'Current user', 'default' => true],
            ['key' => 'allocated_on', 'label' => 'Allocated date', 'default' => false],
            ['key' => 'original_assigned_person', 'label' => 'First assigned user', 'default' => false],
            ['key' => 'location_name', 'label' => 'Location', 'default' => true],
            ['key' => 'department_name', 'label' => 'Department', 'default' => false],
            ['key' => 'purchase_date', 'label' => 'Purchase date', 'default' => false],
            ['key' => 'invoice_no', 'label' => 'Invoice no', 'default' => false],
            ['key' => 'purchase_amount_lkr', 'label' => 'Purchase amount (LKR)', 'default' => false],
            ['key' => 'warranty_expires_on', 'label' => 'Warranty expires', 'default' => false],
            ['key' => 'notes', 'label' => 'Notes', 'default' => false],
            ['key' => 'stock_type', 'label' => 'Stock type', 'default' => false],
        ];

        $assetStatuses = [
            ['id' => 'all', 'label' => 'All statuses'],
            ['id' => 'deployed', 'label' => 'Assigned'],
            ['id' => 'available', 'label' => 'Available'],
            ['id' => 'under_repair', 'label' => 'Under repair'],
            ['id' => 'lost', 'label' => 'Lost / stolen'],
            ['id' => 'disposed', 'label' => 'Disposed'],
        ];

        return [
            'all_assets' => [
                'id' => 'all_assets',
                'label' => 'All IT assets',
                'hint' => 'Laptops, phones, SIM cards, PCs, printers, and other assets together.',
                'filters' => ['company', 'status', 'location', 'current_user', 'q'],
                'statuses' => $assetStatuses,
                'columns' => array_merge(
                    [['key' => 'asset_type', 'label' => 'Asset type', 'default' => true]],
                    $assetCommon
                ),
            ],
            'laptop' => [
                'id' => 'laptop',
                'label' => 'Laptops',
                'hint' => 'Laptop inventory with current user and location.',
                'filters' => ['company', 'status', 'location', 'current_user', 'q'],
                'statuses' => $assetStatuses,
                'columns' => array_merge($assetCommon, [
                    ['key' => 'cpu', 'label' => 'CPU', 'default' => false],
                    ['key' => 'ram_gb', 'label' => 'RAM (GB)', 'default' => false],
                    ['key' => 'storage_gb', 'label' => 'Storage (GB)', 'default' => false],
                    ['key' => 'pc_name', 'label' => 'Device name', 'default' => false],
                ]),
            ],
            'mobile_phone' => [
                'id' => 'mobile_phone',
                'label' => 'Mobile phones',
                'hint' => 'Handsets with SIM / phone number and current user.',
                'filters' => ['company', 'status', 'location', 'current_user', 'q'],
                'statuses' => $assetStatuses,
                'columns' => array_merge($assetCommon, [
                    ['key' => 'phone_number', 'label' => 'SIM / phone number', 'default' => true],
                    ['key' => 'imei_number', 'label' => 'IMEI 1', 'default' => true],
                    ['key' => 'imei_number_2', 'label' => 'IMEI 2', 'default' => false],
                ]),
            ],
            'sim' => [
                'id' => 'sim',
                'label' => 'SIM cards',
                'hint' => 'SIM cards and mobile numbers with current user.',
                'filters' => ['company', 'status', 'location', 'current_user', 'q'],
                'statuses' => $assetStatuses,
                'columns' => [
                    ['key' => 'asset_tag', 'label' => 'SIM asset tag', 'default' => true],
                    ['key' => 'phone_number', 'label' => 'SIM number', 'default' => true],
                    ['key' => 'company', 'label' => 'Company', 'default' => true],
                    ['key' => 'status', 'label' => 'Status', 'default' => true],
                    ['key' => 'current_user', 'label' => 'Current user', 'default' => true],
                    ['key' => 'allocated_on', 'label' => 'Allocated date', 'default' => false],
                    ['key' => 'original_assigned_person', 'label' => 'First assigned user', 'default' => false],
                    ['key' => 'location_name', 'label' => 'Location', 'default' => true],
                    ['key' => 'department_name', 'label' => 'Department', 'default' => false],
                    ['key' => 'notes', 'label' => 'Notes', 'default' => false],
                ],
            ],
            'pc' => [
                'id' => 'pc',
                'label' => 'PCs',
                'hint' => 'Desktop PCs with current user and specs.',
                'filters' => ['company', 'status', 'location', 'current_user', 'q'],
                'statuses' => $assetStatuses,
                'columns' => array_merge($assetCommon, [
                    ['key' => 'pc_name', 'label' => 'PC name', 'default' => true],
                    ['key' => 'cpu', 'label' => 'CPU', 'default' => false],
                    ['key' => 'ram_gb', 'label' => 'RAM (GB)', 'default' => false],
                    ['key' => 'storage_gb', 'label' => 'Storage (GB)', 'default' => false],
                ]),
            ],
            'printer' => [
                'id' => 'printer',
                'label' => 'Printers',
                'hint' => 'Printer inventory.',
                'filters' => ['company', 'status', 'location', 'current_user', 'q'],
                'statuses' => $assetStatuses,
                'columns' => $assetCommon,
            ],
            'other' => [
                'id' => 'other',
                'label' => 'Other assets',
                'hint' => 'Other IT items with current user.',
                'filters' => ['company', 'status', 'location', 'current_user', 'q'],
                'statuses' => $assetStatuses,
                'columns' => array_merge(
                    [
                        ['key' => 'item_name', 'label' => 'Item name', 'default' => true],
                    ],
                    $assetCommon,
                    [
                        ['key' => 'specification', 'label' => 'Specification', 'default' => false],
                    ]
                ),
            ],
            'employee' => [
                'id' => 'employee',
                'label' => 'Employees',
                'hint' => 'Staff directory by company, location, and status.',
                'filters' => ['company', 'status', 'q'],
                'statuses' => [
                    ['id' => 'all', 'label' => 'All statuses'],
                    ['id' => 'Current', 'label' => 'Current'],
                    ['id' => 'Probation', 'label' => 'Probation'],
                    ['id' => 'Former', 'label' => 'Former'],
                ],
                'columns' => [
                    ['key' => 'staff_id', 'label' => 'Staff ID', 'default' => true],
                    ['key' => 'display_name', 'label' => 'Name', 'default' => true],
                    ['key' => 'company', 'label' => 'Company', 'default' => true],
                    ['key' => 'designation', 'label' => 'Designation', 'default' => true],
                    ['key' => 'department_name', 'label' => 'Department', 'default' => true],
                    ['key' => 'location_name', 'label' => 'Work location', 'default' => true],
                    ['key' => 'status', 'label' => 'Status', 'default' => true],
                    ['key' => 'epf_number', 'label' => 'EPF number', 'default' => false],
                ],
            ],
            'handover' => [
                'id' => 'handover',
                'label' => 'Handovers',
                'hint' => 'Asset issue and return history.',
                'filters' => ['company', 'status', 'current_user', 'q'],
                'statuses' => [
                    ['id' => 'all', 'label' => 'All'],
                    ['id' => 'open', 'label' => 'Open'],
                    ['id' => 'returned', 'label' => 'Returned'],
                ],
                'columns' => [
                    ['key' => 'asset_tag', 'label' => 'Asset tag', 'default' => true],
                    ['key' => 'asset_type', 'label' => 'Asset type', 'default' => true],
                    ['key' => 'company', 'label' => 'Company', 'default' => true],
                    ['key' => 'current_user', 'label' => 'Assigned user', 'default' => true],
                    ['key' => 'handover_date', 'label' => 'Handover date', 'default' => true],
                    ['key' => 'return_date', 'label' => 'Return date', 'default' => true],
                    ['key' => 'status', 'label' => 'Status', 'default' => true],
                    ['key' => 'brand', 'label' => 'Brand', 'default' => false],
                    ['key' => 'model', 'label' => 'Model', 'default' => false],
                    ['key' => 'gate_pass_no', 'label' => 'Gate pass', 'default' => false],
                ],
            ],
            'expenditure' => [
                'id' => 'expenditure',
                'label' => 'Invoice payments',
                'hint' => 'ITL, IMS, and ISP invoice amounts, paid, and pending.',
                'filters' => ['company', 'status', 'location', 'q', 'dates'],
                'statuses' => [
                    ['id' => 'all', 'label' => 'All'],
                    ['id' => 'pending', 'label' => 'Pending'],
                    ['id' => 'partially_paid', 'label' => 'Partial'],
                    ['id' => 'paid', 'label' => 'Done'],
                ],
                'columns' => [
                    ['key' => 'expense_date', 'label' => 'Date', 'default' => true],
                    ['key' => 'invoice_no', 'label' => 'Invoice no', 'default' => true],
                    ['key' => 'company', 'label' => 'Company', 'default' => true],
                    ['key' => 'supplier_name', 'label' => 'Vendor', 'default' => true],
                    ['key' => 'total_lkr', 'label' => 'Amount (LKR)', 'default' => true],
                    ['key' => 'amount_paid_lkr', 'label' => 'Paid (LKR)', 'default' => true],
                    ['key' => 'pending_lkr', 'label' => 'Pending (LKR)', 'default' => true],
                    ['key' => 'status', 'label' => 'Payment status', 'default' => true],
                    ['key' => 'expense_category', 'label' => 'Category', 'default' => false],
                    ['key' => 'location_name', 'label' => 'Location', 'default' => false],
                    ['key' => 'reference_no', 'label' => 'Reference', 'default' => false],
                    ['key' => 'notes', 'label' => 'Remarks', 'default' => false],
                ],
            ],
        ];
    }

    /** @return list<array<string, mixed>> */
    private function companiesFor(array $user): array
    {
        if (Auth::hasGlobalAccess($user)) {
            $rows = $this->pdo->query(
                "SELECT id, code, name, short_name FROM companies
                 WHERE is_active = TRUE AND code IN ('IT', 'IMS', 'ISP', 'SIM')
                 ORDER BY CASE code WHEN 'IT' THEN 1 WHEN 'IMS' THEN 2 WHEN 'ISP' THEN 3 ELSE 4 END"
            )->fetchAll(PDO::FETCH_ASSOC);
        } else {
            $stmt = $this->pdo->prepare(
                'SELECT id, code, name, short_name FROM companies WHERE id = :id AND is_active = TRUE'
            );
            $stmt->execute(['id' => (int) $user['company_id']]);
            $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        }

        return $rows ?: [];
    }

    /** @return list<array<string, mixed>> */
    private function locationsFor(array $user): array
    {
        $sql = 'SELECT l.id, l.company_id, l.name, c.code AS company_code
                FROM locations l
                JOIN companies c ON c.id = l.company_id
                WHERE l.is_active = TRUE AND c.code <> \'FOTON\'';
        $params = [];
        if (! Auth::hasGlobalAccess($user)) {
            $sql .= ' AND l.company_id = :c';
            $params['c'] = (int) $user['company_id'];
        }
        $sql .= ' ORDER BY c.code, l.name';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
    }
}

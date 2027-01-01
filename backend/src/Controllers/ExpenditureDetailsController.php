<?php

declare(strict_types=1);

namespace Indra\Itam\Controllers;

use Indra\Itam\Http\Request;
use Indra\Itam\Http\Response;
use Indra\Itam\Services\ExpenditureInvoiceSync;
use Indra\Itam\Services\SystemAuditService;
use Indra\Itam\Support\Auth;
use PDO;

/**
 * Expenditure Details — invoice-based IT purchase tracking, payments, and reports.
 */
final class ExpenditureDetailsController
{
    private const PAYMENT = ['pending', 'partially_paid', 'paid', 'overdue'];
    private const CATEGORIES = ['laptop', 'mobile_phone', 'pc', 'printer', 'other'];

    /** @var array<string, string> */
    private const ASSET_TABLES = [
        'laptop' => 'laptops',
        'mobile_phone' => 'mobile_phones',
        'pc' => 'pcs',
        'printer' => 'printers',
        'other' => 'other_assets',
    ];

    private ExpenditureInvoiceSync $sync;

    public function __construct(private readonly PDO $pdo)
    {
        $this->sync = new ExpenditureInvoiceSync($pdo);
    }

    /** GET /api/expenditure-details */
    public function index(Request $request, array $user): void
    {
        if (! $this->canView($user)) {
            Response::error('You do not have access to expenditure records', 403);
            return;
        }
        $this->ready();
        $this->maybeBackfill();

        [$where, $params, $filterCompanyId] = $this->buildFilters($request, $user);
        $page = max(1, (int) $request->input('page', 1));
        $limit = min(100, max(10, (int) $request->input('limit', 25)));

        $sql = $this->headerSelect() . ' WHERE ' . $where . ' ORDER BY e.expense_date DESC, e.id DESC';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        $all = $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];

        $summary = [
            'total_expenditure' => 0.0,
            'invoice_count' => 0,
            'paid_amount' => 0.0,
            'pending_amount' => 0.0,
        ];
        $byCompany = [];
        $monthly = [];
        $yearly = [];
        $statusSummary = ['pending' => 0.0, 'partially_paid' => 0.0, 'paid' => 0.0, 'overdue' => 0.0];
        $list = [];

        $this->ensureCompanyBuckets($byCompany);
        foreach ($all as $row) {
            $alloc = $this->allocateRow($row, $filterCompanyId);
            $summary['total_expenditure'] += $alloc['amount'];
            $summary['paid_amount'] += $alloc['paid'];
            $summary['pending_amount'] += $alloc['pending'];
            $summary['invoice_count']++;

            $enriched = $this->enrichListRow($row, $alloc);
            $list[] = $enriched;

            $this->accumulateCompany($byCompany, $row, $filterCompanyId);
            $ym = substr((string) ($row['expense_date'] ?? ''), 0, 7);
            $yr = substr((string) ($row['expense_date'] ?? ''), 0, 4);
            if ($ym !== '') {
                if (! isset($monthly[$ym])) {
                    $monthly[$ym] = ['period' => $ym, 'total' => 0.0, 'invoices' => 0, 'paid' => 0.0, 'pending' => 0.0];
                }
                $monthly[$ym]['total'] += $alloc['amount'];
                $monthly[$ym]['paid'] += $alloc['paid'];
                $monthly[$ym]['pending'] += $alloc['pending'];
                $monthly[$ym]['invoices']++;
            }
            if ($yr !== '') {
                if (! isset($yearly[$yr])) {
                    $yearly[$yr] = ['period' => $yr, 'total' => 0.0, 'invoices' => 0, 'paid' => 0.0, 'pending' => 0.0, 'by_company' => []];
                }
                $yearly[$yr]['total'] += $alloc['amount'];
                $yearly[$yr]['paid'] += $alloc['paid'];
                $yearly[$yr]['pending'] += $alloc['pending'];
                $yearly[$yr]['invoices']++;
                $code = $this->companyLabel((string) ($row['company_code'] ?? ''));
                if (! isset($yearly[$yr]['by_company'][$code])) {
                    $yearly[$yr]['by_company'][$code] = 0.0;
                }
                $yearly[$yr]['by_company'][$code] += $alloc['amount'];
            }
            $st = (string) ($row['payment_status'] ?? 'pending');
            if (isset($statusSummary[$st])) {
                $statusSummary[$st] += $alloc['amount'];
            }
        }

        $total = count($list);
        $offset = ($page - 1) * $limit;
        $pageRows = array_slice($list, $offset, $limit);

        ksort($monthly);
        ksort($yearly);

        Response::json([
            'data' => $pageRows,
            'summary' => [
                'total_expenditure' => round($summary['total_expenditure'], 2),
                'invoice_count' => $summary['invoice_count'],
                'paid_amount' => round($summary['paid_amount'], 2),
                'pending_amount' => round($summary['pending_amount'], 2),
            ],
            'by_company' => array_values($byCompany),
            'monthly' => array_values($monthly),
            'yearly' => array_values($yearly),
            'payment_status_summary' => $statusSummary,
            'vendors' => $this->vendorOptions($user),
            'meta' => [
                'page' => $page,
                'limit' => $limit,
                'total' => $total,
                'pages' => max(1, (int) ceil($total / $limit)),
            ],
        ]);
    }

    /** GET /api/expenditure-details/{id} */
    public function show(Request $request, array $user, string $id): void
    {
        unset($request);
        if (! $this->canView($user)) {
            Response::error('You do not have access to expenditure records', 403);
            return;
        }
        $this->ready();
        $row = $this->findHeader((int) $id);
        if ($row === null) {
            Response::error('Expenditure not found', 404);
            return;
        }
        Auth::assertCompanyAccess($user, (int) $row['company_id']);
        Response::json(['data' => $this->fullDetail($row)]);
    }

    /** POST /api/expenditure-details */
    public function store(Request $request, array $user): void
    {
        if (! $this->canManage($user)) {
            Response::error('Only IT staff can add expenditure records', 403);
            return;
        }
        $this->ready();
        $parsed = $this->parseHeader($request, $user, null);
        if (isset($parsed['error'])) {
            Response::error((string) $parsed['error'], 422);
            return;
        }
        $h = $parsed['header'];
        if ($this->duplicateInvoice((int) $h['company_id'], (string) ($h['supplier_name'] ?? ''), (string) $h['invoice_no'], 0)) {
            Response::error('An invoice with this number already exists for this company and vendor', 422);
            return;
        }

        $ref = $this->nextReference();
        $uid = (int) ($user['id'] ?? 0) ?: null;
        try {
            $this->pdo->beginTransaction();
            $stmt = $this->pdo->prepare(
                'INSERT INTO it_expenditures (
                    reference_no, expense_date, company_id, location_id, department_id,
                    supplier_id, supplier_name, invoice_no, po_capex_ref, expense_category,
                    payment_status, payment_date, amount_paid_lkr, remarks,
                    subtotal_lkr, total_lkr, created_by, updated_by
                 ) VALUES (
                    :reference_no, :expense_date, :company_id, :location_id, :department_id,
                    :supplier_id, :supplier_name, :invoice_no, :po_capex_ref, :expense_category,
                    :payment_status, :payment_date, :amount_paid_lkr, :remarks,
                    :total, :total2, :uid, :uid2
                 ) RETURNING id'
            );
            $stmt->execute([
                'reference_no' => $ref,
                'expense_date' => $h['expense_date'],
                'company_id' => $h['company_id'],
                'location_id' => $h['location_id'],
                'department_id' => $h['department_id'],
                'supplier_id' => $h['supplier_id'],
                'supplier_name' => $h['supplier_name'],
                'invoice_no' => $h['invoice_no'],
                'po_capex_ref' => $h['po_capex_ref'],
                'expense_category' => $h['description'],
                'payment_status' => $h['payment_status'],
                'payment_date' => $h['payment_date'],
                'amount_paid_lkr' => $h['amount_paid_lkr'],
                'remarks' => $h['remarks'],
                'total' => $h['total_lkr'],
                'total2' => $h['total_lkr'],
                'uid' => $uid,
                'uid2' => $uid,
            ]);
            $expId = (int) $stmt->fetchColumn();
            $this->sync->writeMeta($expId, [
                'invoice_total_locked' => true,
                'payment_reference' => $h['payment_reference'],
                'cheque_no' => $h['cheque_no'],
                'payment_remarks' => $h['payment_remarks'],
                'purchased_by' => $h['purchased_by'],
                'source' => 'manual',
            ]);
            $this->pdo->prepare(
                'INSERT INTO it_expenditure_lines (
                    expenditure_id, line_no, item_name, description, item_type,
                    quantity, unit_price_lkr, line_total_lkr, counts_as_physical
                 ) VALUES (:eid, 1, :name, :descr, \'other\', 1, :amt, :amt2, FALSE)'
            )->execute([
                'eid' => $expId,
                'name' => $h['description'],
                'descr' => $h['description'],
                'amt' => $h['total_lkr'],
                'amt2' => $h['total_lkr'],
            ]);
            if ($h['amount_paid_lkr'] > 0 && $h['payment_date']) {
                $this->insertPayment($expId, $h['payment_date'], $h['amount_paid_lkr'], $h, $uid);
                $this->sync->refreshPaidFromPayments($expId);
            }
            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            Response::error('Could not create expenditure: ' . $e->getMessage(), 422);
            return;
        }

        (new SystemAuditService($this->pdo))->log(
            $uid,
            'expenditure.details.create',
            $request,
            null,
            ['id' => $expId, 'invoice_no' => $h['invoice_no']]
        );
        $row = $this->findHeader($expId);
        Response::json(['data' => $this->fullDetail($row ?? []), 'message' => 'Expenditure recorded'], 201);
    }

    /** PUT /api/expenditure-details/{id} */
    public function update(Request $request, array $user, string $id): void
    {
        if (! $this->canManage($user)) {
            Response::error('Only IT staff can edit expenditure records', 403);
            return;
        }
        $this->ready();
        $existing = $this->findHeader((int) $id);
        if ($existing === null) {
            Response::error('Expenditure not found', 404);
            return;
        }
        Auth::assertCompanyAccess($user, (int) $existing['company_id']);
        $parsed = $this->parseHeader($request, $user, $existing);
        if (isset($parsed['error'])) {
            Response::error((string) $parsed['error'], 422);
            return;
        }
        $h = $parsed['header'];
        if ($this->duplicateInvoice((int) $h['company_id'], (string) ($h['supplier_name'] ?? ''), (string) $h['invoice_no'], (int) $id)) {
            Response::error('An invoice with this number already exists for this company and vendor', 422);
            return;
        }

        $payErr = $this->validatePaymentState($h, (int) $id);
        if ($payErr !== null) {
            Response::error($payErr, 422);
            return;
        }

        $uid = (int) ($user['id'] ?? 0) ?: null;
        $locked = $request->input('invoice_total_locked');
        $lockTotal = $locked === null
            ? true
            : filter_var($locked, FILTER_VALIDATE_BOOLEAN);

        try {
            $this->pdo->beginTransaction();
            $this->pdo->prepare(
                'UPDATE it_expenditures SET
                    expense_date = :expense_date,
                    company_id = :company_id,
                    location_id = :location_id,
                    department_id = :department_id,
                    supplier_name = :supplier_name,
                    invoice_no = :invoice_no,
                    po_capex_ref = :po_capex_ref,
                    expense_category = :expense_category,
                    remarks = :remarks,
                    payment_status = :payment_status,
                    payment_date = :payment_date,
                    subtotal_lkr = :total,
                    total_lkr = :total2,
                    updated_by = :uid,
                    updated_at = NOW()
                 WHERE id = :id'
            )->execute([
                'expense_date' => $h['expense_date'],
                'company_id' => $h['company_id'],
                'location_id' => $h['location_id'],
                'department_id' => $h['department_id'],
                'supplier_name' => $h['supplier_name'],
                'invoice_no' => $h['invoice_no'],
                'po_capex_ref' => $h['po_capex_ref'],
                'expense_category' => $h['description'],
                'remarks' => $h['remarks'],
                'payment_status' => $h['payment_status'],
                'payment_date' => $h['payment_status'] === 'pending' ? null : $h['payment_date'],
                'total' => $h['total_lkr'],
                'total2' => $h['total_lkr'],
                'uid' => $uid,
                'id' => (int) $id,
            ]);
            $this->sync->writeMeta((int) $id, [
                'invoice_total_locked' => $lockTotal,
                'payment_reference' => $h['payment_reference'],
                'cheque_no' => $h['cheque_no'],
                'payment_remarks' => $h['payment_remarks'],
                'purchased_by' => $h['purchased_by'],
                'source' => (string) ($existing['source'] ?? 'manual'),
            ]);

            $paidNow = round((float) ($existing['amount_paid_lkr'] ?? 0), 2);
            if ($h['payment_status'] === 'paid' && $h['total_lkr'] > $paidNow + 0.009) {
                $remain = round($h['total_lkr'] - $paidNow, 2);
                if ($remain > 0 && $h['payment_date']) {
                    $this->insertPayment((int) $id, $h['payment_date'], $remain, $h, $uid);
                    $this->sync->refreshPaidFromPayments((int) $id);
                }
            } elseif ($h['payment_status'] === 'pending') {
                $this->pdo->prepare(
                    'UPDATE it_expenditures SET payment_date = NULL, updated_at = NOW() WHERE id = :id'
                )->execute(['id' => (int) $id]);
            }

            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            Response::error('Could not update expenditure: ' . $e->getMessage(), 422);
            return;
        }

        (new SystemAuditService($this->pdo))->log(
            $uid,
            'expenditure.details.update',
            $request,
            null,
            ['id' => (int) $id, 'payment_status' => $h['payment_status']]
        );
        $row = $this->findHeader((int) $id);
        Response::json(['data' => $this->fullDetail($row ?? [])]);
    }

    /** POST /api/expenditure-details/{id}/payments */
    public function addPayment(Request $request, array $user, string $id): void
    {
        if (! $this->canManage($user)) {
            Response::error('Only authorized users can update payment information', 403);
            return;
        }
        $this->ready();
        $existing = $this->findHeader((int) $id);
        if ($existing === null) {
            Response::error('Expenditure not found', 404);
            return;
        }
        Auth::assertCompanyAccess($user, (int) $existing['company_id']);

        $amount = round((float) $request->input('amount_lkr', $request->input('amount', 0)), 2);
        $paidOn = trim((string) $request->input('paid_on', $request->input('payment_date', '')));
        if ($amount <= 0) {
            Response::error('Payment amount must be greater than zero', 422);
            return;
        }
        if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', $paidOn)) {
            Response::error('Payment date is required (YYYY-MM-DD)', 422);
            return;
        }
        $total = round((float) ($existing['total_lkr'] ?? 0), 2);
        $already = $this->paidTotal((int) $id, $existing);
        if ($already + $amount - $total > 0.009) {
            Response::error('Paid amounts cannot exceed the invoice total', 422);
            return;
        }

        $uid = (int) ($user['id'] ?? 0) ?: null;
        $payload = [
            'payment_reference' => trim((string) $request->input('payment_reference', '')) ?: null,
            'cheque_no' => trim((string) $request->input('cheque_no', '')) ?: null,
            'payment_remarks' => trim((string) $request->input('remarks', $request->input('payment_remarks', ''))) ?: null,
        ];
        try {
            $this->pdo->beginTransaction();
            $this->insertPayment((int) $id, $paidOn, $amount, $payload, $uid);
            $this->pdo->prepare(
                'UPDATE it_expenditures SET updated_by = :uid, updated_at = NOW() WHERE id = :id'
            )->execute(['uid' => $uid, 'id' => (int) $id]);
            $this->sync->saveMeta((int) $id, [
                'payment_reference' => $payload['payment_reference'],
                'cheque_no' => $payload['cheque_no'],
                'payment_remarks' => $payload['payment_remarks'],
            ]);
            $this->sync->refreshPaidFromPayments((int) $id);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            Response::error('Could not record payment: ' . $e->getMessage(), 422);
            return;
        }

        (new SystemAuditService($this->pdo))->log(
            $uid,
            'expenditure.details.payment',
            $request,
            null,
            ['id' => (int) $id, 'amount_lkr' => $amount]
        );
        $row = $this->findHeader((int) $id);
        Response::json(['data' => $this->fullDetail($row ?? []), 'message' => 'Payment recorded']);
    }

    /** GET /api/expenditure-details/export */
    public function export(Request $request, array $user): void
    {
        if (! $this->canView($user)) {
            Response::error('You do not have access to expenditure records', 403);
            return;
        }
        $this->ready();
        $this->maybeBackfill();
        [$where, $params, $filterCompanyId] = $this->buildFilters($request, $user);
        $sql = $this->headerSelect() . ' WHERE ' . $where . ' ORDER BY e.expense_date DESC, e.id DESC';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];

        $kind = strtolower(trim((string) $request->input('kind', 'summary')));
        $format = strtolower(trim((string) $request->input('format', 'excel')));
        $detailed = $kind === 'detailed' || $kind === 'detail';

        $headers = $detailed
            ? ['Date', 'User', 'Invoice Number', 'PO Number', 'Vendor', 'Description', 'Amount', 'Payment Status', 'Payment Date', 'Reference', 'Remarks', 'Company', 'Cheque No', 'Paid Amount', 'Balance']
            : ['Date', 'Invoice No', 'Vendor', 'Description', 'Amount (Rs.)', 'Payment Status', 'Company'];

        $out = [];
        foreach ($rows as $row) {
            $alloc = $this->allocateRow($row, $filterCompanyId);
            $desc = $this->rowDescription($row);
            $status = $this->statusLabel((string) ($row['payment_status'] ?? 'pending'));
            if ($detailed) {
                $out[] = [
                    $this->dmy((string) ($row['expense_date'] ?? '')),
                    (string) ($row['purchased_by'] ?? ''),
                    (string) ($row['invoice_no'] ?? ''),
                    (string) ($row['po_capex_ref'] ?? ''),
                    (string) ($row['supplier_display'] ?? $row['supplier_name'] ?? ''),
                    $desc,
                    number_format($alloc['amount'], 2, '.', ''),
                    $status,
                    $this->dmy((string) ($row['payment_date'] ?? '')),
                    (string) ($row['payment_reference'] ?? ''),
                    (string) ($row['remarks'] ?? ''),
                    $this->companyLabel((string) ($row['company_code'] ?? '')),
                    (string) ($row['cheque_no'] ?? ''),
                    number_format($alloc['paid'], 2, '.', ''),
                    number_format($alloc['pending'], 2, '.', ''),
                ];
            } else {
                $out[] = [
                    $this->dmy((string) ($row['expense_date'] ?? '')),
                    (string) ($row['invoice_no'] ?? ''),
                    (string) ($row['supplier_display'] ?? $row['supplier_name'] ?? ''),
                    $desc,
                    number_format($alloc['amount'], 2, '.', ''),
                    $status,
                    $this->companyLabel((string) ($row['company_code'] ?? '')),
                ];
            }
        }

        $stamp = date('Ymd-His');
        if ($format === 'pdf') {
            $this->sendPdf('IT Expenditure Details', $headers, $out, 'it-expenditure-details-' . $stamp . '.pdf');
            return;
        }
        $this->sendExcel($headers, $out, 'it-expenditure-details-' . $stamp . '.xls');
    }

    private function ready(): void
    {
        $this->sync->ensureSchema();
    }

    private function maybeBackfill(): void
    {
        try {
            $this->sync->purgePriorYearAssetInvoices();
        } catch (\Throwable) {
            // Listing still works if last-year cleanup cannot complete
        }

        $yearStart = $this->sync->yearStart();
        $invoiced = 0;
        foreach (self::ASSET_TABLES as $table) {
            try {
                $stmt = $this->pdo->prepare(
                    "SELECT COUNT(*) FROM {$table}
                     WHERE invoice_no IS NOT NULL AND btrim(invoice_no) <> ''
                       AND (
                            (purchase_date IS NOT NULL AND purchase_date >= :year_start)
                         OR (purchase_date IS NULL AND created_at >= :year_start_created)
                       )"
                );
                $stmt->execute([
                    'year_start' => $yearStart,
                    'year_start_created' => $yearStart,
                ]);
                $invoiced += (int) $stmt->fetchColumn();
            } catch (\Throwable) {
                continue;
            }
        }
        try {
            $linked = (int) $this->pdo->query('SELECT COUNT(*) FROM it_expenditure_asset_links')->fetchColumn();
            if ($invoiced <= $linked) {
                return;
            }
        } catch (\Throwable) {
            return;
        }
        try {
            $this->sync->backfillFromInventory();
        } catch (\Throwable) {
            // Listing still works if backfill cannot complete
        }
    }

    private function canView(array $user): bool
    {
        return (int) ($user['id'] ?? 0) > 0;
    }

    private function canManage(array $user): bool
    {
        return Auth::canWrite($user)
            && in_array(Auth::roleOf($user), ['super_admin', 'it_admin', 'it_staff'], true);
    }

    private function headerSelect(): string
    {
        return 'SELECT e.*,
                       c.code AS company_code, c.short_name AS company_short, c.name AS company_name,
                       l.name AS location_name, d.name AS department_name,
                       COALESCE(NULLIF(e.supplier_name, \'\'), s.name) AS supplier_display,
                       m.invoice_total_locked, m.payment_reference, m.cheque_no, m.payment_remarks,
                       m.purchased_by, COALESCE(m.source, \'manual\') AS source,
                       cu.name AS created_by_name, uu.name AS updated_by_name,
                       (SELECT ln.item_name FROM it_expenditure_lines ln
                         WHERE ln.expenditure_id = e.id ORDER BY ln.line_no ASC LIMIT 1) AS first_item,
                       (SELECT COUNT(*) FROM it_expenditure_lines ln WHERE ln.expenditure_id = e.id) AS line_count,
                       (SELECT COUNT(*) FROM it_expenditure_asset_links k WHERE k.expenditure_id = e.id) AS asset_count
                FROM it_expenditures e
                LEFT JOIN companies c ON c.id = e.company_id
                LEFT JOIN locations l ON l.id = e.location_id
                LEFT JOIN departments d ON d.id = e.department_id
                LEFT JOIN suppliers s ON s.id = e.supplier_id
                LEFT JOIN it_expenditure_invoice_meta m ON m.expenditure_id = e.id
                LEFT JOIN users cu ON cu.id = e.created_by
                LEFT JOIN users uu ON uu.id = e.updated_by';
    }

    /** @return array<string, mixed>|null */
    private function findHeader(int $id): ?array
    {
        $stmt = $this->pdo->prepare($this->headerSelect() . ' WHERE e.id = :id AND e.is_active = TRUE AND COALESCE(e.is_voided, FALSE) = FALSE');
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return is_array($row) ? $row : null;
    }

    /**
     * @return array{0:string,1:array<string,mixed>,2:int|null}
     */
    private function buildFilters(Request $request, array $user): array
    {
        $where = ['e.is_active = TRUE', 'COALESCE(e.is_voided, FALSE) = FALSE'];
        $params = [];
        $filterCompanyId = null;

        if (! Auth::hasGlobalAccess($user)) {
            $filterCompanyId = (int) ($user['company_id'] ?? 0);
            $where[] = '(e.company_id = :user_company OR EXISTS (
                SELECT 1 FROM it_expenditure_asset_links k
                WHERE k.expenditure_id = e.id AND k.purchase_company_id = :user_company2
            ))';
            $params['user_company'] = $filterCompanyId;
            $params['user_company2'] = $filterCompanyId;
        } else {
            $company = strtoupper(trim((string) $request->input('company', $request->input('company_code', ''))));
            if ($company === 'ITL') {
                $company = 'IT';
            }
            $companyId = (int) $request->input('company_id', 0);
            if ($companyId < 1 && $company !== '' && $company !== 'ALL') {
                $cstmt = $this->pdo->prepare('SELECT id FROM companies WHERE code = :c LIMIT 1');
                $cstmt->execute(['c' => $company]);
                $companyId = (int) ($cstmt->fetchColumn() ?: 0);
            }
            if ($companyId > 0) {
                $filterCompanyId = $companyId;
                $where[] = '(e.company_id = :company_id OR EXISTS (
                    SELECT 1 FROM it_expenditure_asset_links k
                    WHERE k.expenditure_id = e.id AND k.purchase_company_id = :company_id2
                ))';
                $params['company_id'] = $companyId;
                $params['company_id2'] = $companyId;
            }
        }

        $yearStart = $this->sync->yearStart();
        $from = trim((string) $request->input('from_date', $request->input('from', '')));
        $to = trim((string) $request->input('to_date', $request->input('to', '')));
        if ($from === '' || ! preg_match('/^\d{4}-\d{2}-\d{2}$/', $from) || $from < $yearStart) {
            $from = $yearStart;
        }
        $where[] = 'e.expense_date >= :from_date';
        $params['from_date'] = $from;
        if ($to !== '' && preg_match('/^\d{4}-\d{2}-\d{2}$/', $to)) {
            $where[] = 'e.expense_date <= :to_date';
            $params['to_date'] = $to;
        }
        if ($request->input('location_id')) {
            $where[] = 'e.location_id = :location_id';
            $params['location_id'] = (int) $request->input('location_id');
        }
        if ($request->input('department_id')) {
            $where[] = 'e.department_id = :department_id';
            $params['department_id'] = (int) $request->input('department_id');
        }
        $pay = strtolower(trim((string) $request->input('payment_status', '')));
        if ($pay === 'done') {
            $pay = 'paid';
        }
        if ($pay !== '' && in_array($pay, self::PAYMENT, true)) {
            $where[] = 'e.payment_status = :payment_status';
            $params['payment_status'] = $pay;
        }
        $vendor = trim((string) $request->input('vendor', $request->input('supplier', '')));
        if ($vendor !== '') {
            $where[] = '(e.supplier_name ILIKE :vendor OR EXISTS (
                SELECT 1 FROM suppliers sx WHERE sx.id = e.supplier_id AND sx.name ILIKE :vendor
            ))';
            $params['vendor'] = '%' . $vendor . '%';
        }
        $cat = strtolower(trim((string) $request->input('asset_category', $request->input('category', ''))));
        if ($cat !== '' && in_array($cat, self::CATEGORIES, true)) {
            $where[] = 'EXISTS (
                SELECT 1 FROM it_expenditure_asset_links k
                WHERE k.expenditure_id = e.id AND k.asset_category = :asset_category
            )';
            $params['asset_category'] = $cat;
        }
        $q = trim((string) $request->input('q', ''));
        if ($q !== '') {
            $where[] = '(e.invoice_no ILIKE :q OR e.po_capex_ref ILIKE :q OR e.supplier_name ILIKE :q
                OR e.remarks ILIKE :q OR e.expense_category ILIKE :q OR e.reference_no ILIKE :q
                OR EXISTS (
                    SELECT 1 FROM it_expenditure_lines lx
                    WHERE lx.expenditure_id = e.id
                      AND (lx.item_name ILIKE :q OR lx.description ILIKE :q OR lx.brand ILIKE :q OR lx.model ILIKE :q)
                )
                OR EXISTS (
                    SELECT 1 FROM it_expenditure_asset_links k
                    WHERE k.expenditure_id = e.id AND k.asset_tag ILIKE :q
                ))';
            $params['q'] = '%' . $q . '%';
        }

        return [implode(' AND ', $where), $params, $filterCompanyId];
    }

    /**
     * @param array<string, mixed> $row
     * @return array{amount:float,paid:float,pending:float,ratio:float}
     */
    private function allocateRow(array $row, ?int $filterCompanyId): array
    {
        $total = round((float) ($row['total_lkr'] ?? 0), 2);
        $paid = round((float) ($row['amount_paid_lkr'] ?? 0), 2);
        $pending = max(0, round($total - $paid, 2));
        if ($filterCompanyId === null || $filterCompanyId < 1) {
            return ['amount' => $total, 'paid' => $paid, 'pending' => $pending, 'ratio' => 1.0];
        }

        $links = $this->linksFor((int) $row['id']);
        if ($links === []) {
            $ratio = ((int) ($row['company_id'] ?? 0) === $filterCompanyId) ? 1.0 : 0.0;
            return [
                'amount' => round($total * $ratio, 2),
                'paid' => round($paid * $ratio, 2),
                'pending' => round($pending * $ratio, 2),
                'ratio' => $ratio,
            ];
        }

        $sumAll = 0.0;
        $sumCo = 0.0;
        $countAll = 0;
        $countCo = 0;
        foreach ($links as $ln) {
            $amt = (float) ($ln['linked_amount_lkr'] ?? 0);
            $pc = (int) ($ln['purchase_company_id'] ?? 0);
            $sumAll += $amt;
            $countAll++;
            if ($pc === $filterCompanyId) {
                $sumCo += $amt;
                $countCo++;
            }
        }
        if ($sumAll > 0.009) {
            $ratio = $sumCo / $sumAll;
        } elseif ($countAll > 0) {
            $ratio = $countCo / $countAll;
        } else {
            $ratio = ((int) ($row['company_id'] ?? 0) === $filterCompanyId) ? 1.0 : 0.0;
        }
        return [
            'amount' => round($total * $ratio, 2),
            'paid' => round($paid * $ratio, 2),
            'pending' => round($pending * $ratio, 2),
            'ratio' => $ratio,
        ];
    }

    /** @return list<array<string, mixed>> */
    private function linksFor(int $expId): array
    {
        $stmt = $this->pdo->prepare(
            'SELECT * FROM it_expenditure_asset_links WHERE expenditure_id = :id ORDER BY id ASC'
        );
        $stmt->execute(['id' => $expId]);
        return $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
    }

    /**
     * @param array<string, mixed> $row
     * @param array{amount:float,paid:float,pending:float,ratio:float} $alloc
     * @return array<string, mixed>
     */
    private function enrichListRow(array $row, array $alloc): array
    {
        $status = (string) ($row['payment_status'] ?? 'pending');
        return [
            'id' => (int) $row['id'],
            'expense_date' => $row['expense_date'],
            'expense_date_display' => $this->dmy((string) ($row['expense_date'] ?? '')),
            'invoice_no' => $row['invoice_no'],
            'po_capex_ref' => $row['po_capex_ref'] ?? null,
            'vendor' => $row['supplier_display'] ?? $row['supplier_name'] ?? '',
            'description' => $this->rowDescription($row),
            'amount_lkr' => $alloc['amount'],
            'invoice_total_lkr' => round((float) ($row['total_lkr'] ?? 0), 2),
            'amount_paid_lkr' => $alloc['paid'],
            'balance_lkr' => $alloc['pending'],
            'payment_status' => $status,
            'payment_status_label' => $this->statusLabel($status),
            'company_id' => (int) ($row['company_id'] ?? 0),
            'company_code' => $row['company_code'] ?? null,
            'company_label' => $this->companyLabel((string) ($row['company_code'] ?? '')),
            'source' => $row['source'] ?? 'manual',
            'asset_count' => (int) ($row['asset_count'] ?? 0),
        ];
    }

    /** @param array<string, mixed> $row */
    private function rowDescription(array $row): string
    {
        $first = trim((string) ($row['first_item'] ?? ''));
        $count = (int) ($row['line_count'] ?? 0);
        if ($first !== '' && $count > 1) {
            return $first . ' +' . ($count - 1) . ' more';
        }
        if ($first !== '') {
            return $first;
        }
        $cat = trim((string) ($row['expense_category'] ?? ''));
        if ($cat !== '') {
            return $cat;
        }
        return trim((string) ($row['remarks'] ?? '')) ?: 'IT purchase';
    }

    /**
    /** @param array<string, array<string, mixed>> $byCompany */
    private function ensureCompanyBuckets(array &$byCompany): void
    {
        $codes = ['IT' => 'ITL', 'IMS' => 'IMS', 'ISP' => 'ISP'];
        foreach ($codes as $code => $label) {
            if (! isset($byCompany[$code])) {
                $byCompany[$code] = [
                    'company_code' => $code,
                    'company_label' => $label,
                    'total_expenditure' => 0.0,
                    'paid_amount' => 0.0,
                    'pending_amount' => 0.0,
                    'invoice_count' => 0,
                ];
            }
        }
    }

    private function accumulateCompany(array &$byCompany, array $row, ?int $filterCompanyId): void
    {
        $this->ensureCompanyBuckets($byCompany);
        $cidStmt = $this->pdo->prepare('SELECT id, code FROM companies WHERE code IN (\'IT\',\'IMS\',\'ISP\',\'FOTON\')');
        static $idByCode = null;
        if ($idByCode === null) {
            $cidStmt->execute();
            $idByCode = [];
            foreach ($cidStmt->fetchAll(PDO::FETCH_ASSOC) ?: [] as $c) {
                $idByCode[(string) $c['code']] = (int) $c['id'];
            }
        }
        foreach ($idByCode as $code => $cid) {
            if ($filterCompanyId !== null && $filterCompanyId !== $cid) {
                continue;
            }
            $alloc = $this->allocateRow($row, $cid);
            if ($alloc['ratio'] <= 0) {
                continue;
            }
            $byCompany[$code]['total_expenditure'] = round((float) $byCompany[$code]['total_expenditure'] + $alloc['amount'], 2);
            $byCompany[$code]['paid_amount'] = round((float) $byCompany[$code]['paid_amount'] + $alloc['paid'], 2);
            $byCompany[$code]['pending_amount'] = round((float) $byCompany[$code]['pending_amount'] + $alloc['pending'], 2);
            $byCompany[$code]['invoice_count'] = (int) $byCompany[$code]['invoice_count'] + 1;
        }
    }

    /** @param array<string, mixed> $row @return array<string, mixed> */
    private function fullDetail(array $row): array
    {
        $id = (int) ($row['id'] ?? 0);
        $status = (string) ($row['payment_status'] ?? 'pending');
        $total = round((float) ($row['total_lkr'] ?? 0), 2);
        $paid = round((float) ($row['amount_paid_lkr'] ?? 0), 2);
        return [
            'id' => $id,
            'reference_no' => $row['reference_no'] ?? null,
            'purchase_date' => $row['expense_date'] ?? null,
            'purchase_date_display' => $this->dmy((string) ($row['expense_date'] ?? '')),
            'user' => $row['purchased_by'] ?? null,
            'company_id' => (int) ($row['company_id'] ?? 0),
            'company_code' => $row['company_code'] ?? null,
            'company_label' => $this->companyLabel((string) ($row['company_code'] ?? '')),
            'company_name' => $row['company_name'] ?? null,
            'location_id' => $row['location_id'] ?? null,
            'branch' => $row['location_name'] ?? null,
            'department_id' => $row['department_id'] ?? null,
            'department' => $row['department_name'] ?? null,
            'invoice_no' => $row['invoice_no'] ?? null,
            'po_no' => $row['po_capex_ref'] ?? null,
            'vendor' => $row['supplier_display'] ?? $row['supplier_name'] ?? null,
            'description' => $this->rowDescription($row),
            'full_description' => $this->fullDescription($id, $row),
            'total_amount' => $total,
            'invoice_total_locked' => $this->toBool($row['invoice_total_locked'] ?? false),
            'payment_status' => $status,
            'payment_status_label' => $this->statusLabel($status),
            'payment_date' => $status === 'pending' ? null : ($row['payment_date'] ?? null),
            'payment_date_display' => $status === 'pending' ? null : $this->dmy((string) ($row['payment_date'] ?? '')),
            'payment_reference' => $row['payment_reference'] ?? null,
            'cheque_no' => $row['cheque_no'] ?? null,
            'payment_remarks' => $row['payment_remarks'] ?? null,
            'amount_paid_lkr' => $paid,
            'balance_lkr' => max(0, round($total - $paid, 2)),
            'remarks' => $row['remarks'] ?? null,
            'source' => $row['source'] ?? 'manual',
            'created_by' => $row['created_by_name'] ?? null,
            'created_at' => $row['created_at'] ?? null,
            'updated_by' => $row['updated_by_name'] ?? null,
            'updated_at' => $row['updated_at'] ?? null,
            'assets' => $this->loadLinkedAssets($id),
            'payments' => $this->loadPayments($id),
        ];
    }

    /** @param array<string, mixed> $row */
    private function fullDescription(int $id, array $row): string
    {
        $stmt = $this->pdo->prepare(
            'SELECT item_name FROM it_expenditure_lines WHERE expenditure_id = :id ORDER BY line_no ASC'
        );
        $stmt->execute(['id' => $id]);
        $names = array_values(array_filter(array_map(
            static fn ($r) => trim((string) ($r['item_name'] ?? '')),
            $stmt->fetchAll(PDO::FETCH_ASSOC) ?: []
        )));
        if ($names !== []) {
            return implode('; ', $names);
        }
        return $this->rowDescription($row);
    }

    /** @return list<array<string, mixed>> */
    private function loadLinkedAssets(int $expId): array
    {
        $out = [];
        foreach ($this->linksFor($expId) as $link) {
            $cat = (string) ($link['asset_category'] ?? '');
            $aid = (int) ($link['asset_id'] ?? 0);
            $table = self::ASSET_TABLES[$cat] ?? null;
            $asset = null;
            if ($table && $aid > 0) {
                try {
                    $stmt = $this->pdo->prepare(
                        "SELECT a.*,
                                c.code AS company_code, c.short_name AS company_short,
                                l.name AS location_name
                         FROM {$table} a
                         LEFT JOIN companies c ON c.id = a.company_id
                         LEFT JOIN locations l ON l.id = a.location_id
                         WHERE a.id = :id"
                    );
                    $stmt->execute(['id' => $aid]);
                    $asset = $stmt->fetch(PDO::FETCH_ASSOC) ?: null;
                } catch (\Throwable) {
                    $asset = null;
                }
            }
            $name = '';
            if (is_array($asset)) {
                $name = trim((string) ($asset['item_name'] ?? ''));
                if ($name === '') {
                    $name = trim(((string) ($asset['brand'] ?? '')) . ' ' . ((string) ($asset['model'] ?? '')));
                }
                if ($name === '') {
                    $name = (string) ($asset['asset_tag'] ?? $link['asset_tag'] ?? '');
                }
            } else {
                $name = (string) ($link['asset_tag'] ?? 'Removed asset');
            }
            $out[] = [
                'asset_category' => $cat,
                'asset_id' => $aid,
                'asset_tag' => $asset['asset_tag'] ?? $link['asset_tag'] ?? null,
                'asset_name' => $name,
                'brand' => $asset['brand'] ?? null,
                'model' => $asset['model'] ?? null,
                'serial_number' => $asset['serial_number'] ?? null,
                'company' => $this->companyLabel((string) ($asset['company_code'] ?? '')),
                'company_code' => $asset['company_code'] ?? null,
                'branch' => $asset['location_name'] ?? null,
                'assigned_employee' => $asset['allocated_person'] ?? $asset['pc_name'] ?? $asset['user_name'] ?? null,
                'linked_amount_lkr' => (float) ($link['linked_amount_lkr'] ?? 0),
                'removed' => $asset === null,
            ];
        }
        return $out;
    }

    /** @return list<array<string, mixed>> */
    private function loadPayments(int $expId): array
    {
        $stmt = $this->pdo->prepare(
            'SELECT p.*, u.name AS created_by_name
             FROM it_expenditure_payments p
             LEFT JOIN users u ON u.id = p.created_by
             WHERE p.expenditure_id = :id
             ORDER BY p.paid_on ASC, p.id ASC'
        );
        $stmt->execute(['id' => $expId]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
        foreach ($rows as &$r) {
            $r['paid_on_display'] = $this->dmy((string) ($r['paid_on'] ?? ''));
            $r['amount_lkr'] = (float) ($r['amount_lkr'] ?? 0);
        }
        unset($r);
        return $rows;
    }

    /**
     * @param array<string, mixed>|null $existing
     * @return array{header?:array<string,mixed>,error?:string}
     */
    private function parseHeader(Request $request, array $user, ?array $existing): array
    {
        $companyId = (int) $request->input('company_id', $existing['company_id'] ?? $user['company_id'] ?? 0);
        if ($companyId < 1) {
            return ['error' => 'Company is required'];
        }
        Auth::assertCompanyAccess($user, $companyId);

        $date = trim((string) $request->input('expense_date', $request->input('purchase_date', $existing['expense_date'] ?? '')));
        if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
            return ['error' => 'Purchase date is required (YYYY-MM-DD)'];
        }
        if ($date < $this->sync->yearStart()) {
            return ['error' => 'Expenditure Details records purchases from this year only'];
        }
        $invoice = trim((string) $request->input('invoice_no', $existing['invoice_no'] ?? ''));
        if ($invoice === '') {
            return ['error' => 'Invoice number is required'];
        }
        $vendor = trim((string) $request->input('vendor', $request->input('supplier_name', $existing['supplier_name'] ?? '')));
        if ($vendor === '') {
            return ['error' => 'Vendor is required'];
        }
        $description = trim((string) $request->input('description', $existing['expense_category'] ?? ''));
        if ($description === '') {
            return ['error' => 'Description is required'];
        }
        $amount = round((float) $request->input('amount', $request->input('total_lkr', $existing['total_lkr'] ?? 0)), 2);
        if ($amount < 0) {
            return ['error' => 'Amount cannot be negative'];
        }

        $pay = strtolower(trim((string) $request->input('payment_status', $existing['payment_status'] ?? 'pending')));
        if ($pay === 'done') {
            $pay = 'paid';
        }
        if (! in_array($pay, self::PAYMENT, true)) {
            return ['error' => 'Invalid payment status'];
        }
        $payDate = trim((string) $request->input('payment_date', $existing['payment_date'] ?? ''));
        if ($pay === 'paid' && ! preg_match('/^\d{4}-\d{2}-\d{2}$/', $payDate)) {
            return ['error' => 'Payment date is required when the status is Done'];
        }
        if ($pay === 'pending') {
            $payDate = '';
        } elseif ($payDate !== '' && ! preg_match('/^\d{4}-\d{2}-\d{2}$/', $payDate)) {
            return ['error' => 'Payment date must be YYYY-MM-DD'];
        }

        $paidAmt = round((float) $request->input('amount_paid_lkr', $existing['amount_paid_lkr'] ?? 0), 2);
        if ($pay === 'paid') {
            $paidAmt = $amount;
        } elseif ($pay === 'pending') {
            $paidAmt = 0;
        }
        if ($paidAmt - $amount > 0.009) {
            return ['error' => 'Paid amounts cannot exceed the invoice total'];
        }

        $loc = $request->input('location_id', $existing['location_id'] ?? null);
        $dept = $request->input('department_id', $existing['department_id'] ?? null);

        return ['header' => [
            'company_id' => $companyId,
            'location_id' => ((int) $loc) ?: null,
            'department_id' => ((int) $dept) ?: null,
            'supplier_id' => ((int) $request->input('supplier_id', $existing['supplier_id'] ?? 0)) ?: null,
            'supplier_name' => $vendor,
            'invoice_no' => $invoice,
            'po_capex_ref' => trim((string) $request->input('po_no', $request->input('po_capex_ref', $existing['po_capex_ref'] ?? ''))) ?: null,
            'expense_date' => $date,
            'description' => $description,
            'total_lkr' => $amount,
            'purchased_by' => trim((string) $request->input('user', $request->input('purchased_by', $existing['purchased_by'] ?? ''))) ?: null,
            'remarks' => trim((string) $request->input('remarks', $existing['remarks'] ?? '')) ?: null,
            'payment_status' => $pay,
            'payment_date' => $payDate !== '' ? $payDate : null,
            'amount_paid_lkr' => $paidAmt,
            'payment_reference' => trim((string) $request->input('payment_reference', $existing['payment_reference'] ?? '')) ?: null,
            'cheque_no' => trim((string) $request->input('cheque_no', $existing['cheque_no'] ?? '')) ?: null,
            'payment_remarks' => trim((string) $request->input('payment_remarks', $existing['payment_remarks'] ?? '')) ?: null,
        ]];
    }

    /** @param array<string, mixed> $h */
    private function validatePaymentState(array $h, int $id): ?string
    {
        $paid = $this->paidTotal($id, ['amount_paid_lkr' => $h['amount_paid_lkr']]);
        if ($paid - (float) $h['total_lkr'] > 0.009) {
            return 'Paid amounts cannot exceed the invoice total';
        }
        if ($h['payment_status'] === 'paid' && empty($h['payment_date'])) {
            return 'Payment date is required when the status is Done';
        }
        return null;
    }

    /** @param array<string, mixed> $existing */
    private function paidTotal(int $id, array $existing): float
    {
        $stmt = $this->pdo->prepare(
            'SELECT COALESCE(SUM(amount_lkr), 0), COUNT(*) FROM it_expenditure_payments WHERE expenditure_id = :id'
        );
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_NUM) ?: [0, 0];
        if ((int) $row[1] > 0) {
            return round((float) $row[0], 2);
        }
        return round((float) ($existing['amount_paid_lkr'] ?? 0), 2);
    }

    /** @param array<string, mixed> $h */
    private function insertPayment(int $expId, string $paidOn, float $amount, array $h, ?int $uid): void
    {
        $this->pdo->prepare(
            'INSERT INTO it_expenditure_payments
                (expenditure_id, paid_on, amount_lkr, payment_reference, cheque_no, remarks, created_by)
             VALUES (:eid, :paid_on, :amt, :ref, :chq, :remarks, :uid)'
        )->execute([
            'eid' => $expId,
            'paid_on' => $paidOn,
            'amt' => $amount,
            'ref' => $h['payment_reference'] ?? null,
            'chq' => $h['cheque_no'] ?? null,
            'remarks' => $h['payment_remarks'] ?? $h['remarks'] ?? null,
            'uid' => $uid,
        ]);
    }

    private function duplicateInvoice(int $companyId, string $vendor, string $invoice, int $exceptId): bool
    {
        $stmt = $this->pdo->prepare(
            "SELECT id FROM it_expenditures
             WHERE company_id = :cid
               AND is_active = TRUE
               AND COALESCE(is_voided, FALSE) = FALSE
               AND lower(btrim(invoice_no)) = lower(:inv)
               AND lower(COALESCE(supplier_name, '')) = lower(:vendor)
               AND id <> :id
             LIMIT 1"
        );
        $stmt->execute([
            'cid' => $companyId,
            'inv' => $invoice,
            'vendor' => $vendor,
            'id' => $exceptId,
        ]);
        return (bool) $stmt->fetchColumn();
    }

    /** @return list<string> */
    private function vendorOptions(array $user): array
    {
        $sql = "SELECT DISTINCT COALESCE(NULLIF(e.supplier_name, ''), s.name) AS vendor
                FROM it_expenditures e
                LEFT JOIN suppliers s ON s.id = e.supplier_id
                WHERE e.is_active = TRUE AND COALESCE(e.is_voided, FALSE) = FALSE
                  AND e.expense_date >= :year_start
                  AND COALESCE(NULLIF(e.supplier_name, ''), s.name) IS NOT NULL";
        $params = ['year_start' => $this->sync->yearStart()];
        if (! Auth::hasGlobalAccess($user)) {
            $sql .= ' AND e.company_id = :cid';
            $params['cid'] = (int) ($user['company_id'] ?? 0);
        }
        $sql .= ' ORDER BY 1';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        return array_values(array_filter(array_map(
            static fn ($r) => trim((string) ($r['vendor'] ?? '')),
            $stmt->fetchAll(PDO::FETCH_ASSOC) ?: []
        )));
    }

    private function nextReference(): string
    {
        $year = date('Y');
        $stmt = $this->pdo->prepare('SELECT COUNT(*) FROM it_expenditures WHERE reference_no LIKE :pfx');
        $stmt->execute(['pfx' => 'ITX-' . $year . '-%']);
        $n = ((int) $stmt->fetchColumn()) + 1;
        return sprintf('ITX-%s-%04d', $year, $n);
    }

    private function statusLabel(string $status): string
    {
        return match ($status) {
            'paid' => 'Done',
            'partially_paid' => 'Partially Paid',
            'overdue' => 'Overdue',
            default => 'Pending',
        };
    }

    private function companyLabel(string $code): string
    {
        $c = strtoupper($code);
        return match ($c) {
            'IT', 'ITL' => 'ITL',
            'FOTON' => 'Foton',
            default => $c !== '' ? $c : '—',
        };
    }

    private function dmy(string $iso): string
    {
        if (! preg_match('/^(\d{4})-(\d{2})-(\d{2})/', $iso, $m)) {
            return $iso !== '' ? $iso : '—';
        }
        return $m[3] . '-' . $m[2] . '-' . $m[1];
    }

    private function toBool(mixed $v): bool
    {
        return $v === true || $v === 1 || $v === '1' || $v === 't' || $v === 'true';
    }

    /** @param list<string> $headers @param list<list<string>> $rows */
    private function sendExcel(array $headers, array $rows, string $filename): void
    {
        $xmlEscape = static function (mixed $value): string {
            return htmlspecialchars(trim((string) ($value ?? '')), ENT_QUOTES | ENT_XML1, 'UTF-8');
        };
        http_response_code(200);
        header('Content-Type: application/vnd.ms-excel; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $filename . '"');
        header('Cache-Control: no-store');
        echo '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
        echo '<?mso-application progid="Excel.Sheet"?>' . "\n";
        echo '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"' . "\n";
        echo ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' . "\n";
        echo '<Styles><Style ss:ID="header"><Font ss:Bold="1"/></Style></Styles>' . "\n";
        echo '<Worksheet ss:Name="Expenditure"><Table>' . "\n";
        echo '<Row>';
        foreach ($headers as $h) {
            echo '<Cell ss:StyleID="header"><Data ss:Type="String">' . $xmlEscape($h) . '</Data></Cell>';
        }
        echo '</Row>' . "\n";
        foreach ($rows as $row) {
            echo '<Row>';
            foreach ($row as $cell) {
                echo '<Cell><Data ss:Type="String">' . $xmlEscape($cell) . '</Data></Cell>';
            }
            echo '</Row>' . "\n";
        }
        echo '</Table></Worksheet></Workbook>';
    }

    /** @param list<string> $headers @param list<list<string>> $rows */
    private function sendPdf(string $title, array $headers, array $rows, string $filename): void
    {
        $lines = [$title, 'Generated ' . date('d-m-Y H:i'), ''];
        $lines[] = implode(' | ', $headers);
        foreach ($rows as $row) {
            $lines[] = implode(' | ', $row);
        }
        $pages = array_chunk($lines, 48);
        if ($pages === []) {
            $pages = [['No records']];
        }
        $fontObj = 3 + (count($pages) * 2);
        $kids = [];
        $objects = [];
        $objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
        $objNo = 3;
        foreach ($pages as $pageLines) {
            $content = "BT /F1 8 Tf 28 560 Td 11 TL\n";
            foreach ($pageLines as $i => $line) {
                $safe = str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], $this->pdfText($line));
                $content .= $i === 0 ? '(' . $safe . ") Tj\n" : "T* (" . $safe . ") Tj\n";
            }
            $content .= "ET\n";
            $len = strlen($content);
            $pageObj = $objNo;
            $contentObj = $objNo + 1;
            $kids[] = $pageObj . ' 0 R';
            $objects[$pageObj] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Contents ' . $contentObj . ' 0 R /Resources << /Font << /F1 ' . $fontObj . ' 0 R >> >> >>';
            $objects[$contentObj] = "<< /Length {$len} >>\nstream\n{$content}endstream";
            $objNo += 2;
        }
        $objects[2] = '<< /Type /Pages /Kids [' . implode(' ', $kids) . '] /Count ' . count($pages) . ' >>';
        $objects[$fontObj] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
        ksort($objects);

        $pdf = "%PDF-1.4\n";
        $offsets = [];
        $maxObj = $fontObj;
        for ($n = 1; $n <= $maxObj; $n++) {
            $offsets[$n] = strlen($pdf);
            $pdf .= "{$n} 0 obj\n{$objects[$n]}\nendobj\n";
        }
        $xref = strlen($pdf);
        $pdf .= "xref\n0 " . ($maxObj + 1) . "\n0000000000 65535 f \n";
        for ($i = 1; $i <= $maxObj; $i++) {
            $pdf .= sprintf("%010d 00000 n \n", $offsets[$i]);
        }
        $pdf .= "trailer << /Size " . ($maxObj + 1) . " /Root 1 0 R >>\nstartxref\n{$xref}\n%%EOF";

        http_response_code(200);
        header('Content-Type: application/pdf');
        header('Content-Disposition: attachment; filename="' . $filename . '"');
        header('Cache-Control: no-store');
        echo $pdf;
    }

    private function pdfText(string $s): string
    {
        $s = preg_replace('/[^\x20-\x7E]/', '?', $s) ?? $s;
        return substr($s, 0, 140);
    }
}

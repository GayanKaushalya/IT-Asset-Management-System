<?php

declare(strict_types=1);

namespace Indra\Itam\Controllers;

use Indra\Itam\Http\Request;
use Indra\Itam\Http\Response;
use Indra\Itam\Services\CredentialEncryptionService;
use Indra\Itam\Services\SystemAuditService;
use Indra\Itam\Support\Auth;
use InvalidArgumentException;
use PDO;
use PDOException;
use RuntimeException;
use Throwable;

/**
 * CCTV module — recorders (DVR/NVR/SIM), cameras, network devices, service contacts,
 * maintenance log, warranty tracking, QR payloads and reports.
 */
final class CctvController
{
    private const OPERATIONAL = ['working', 'not_working', 'under_maintenance', 'decommissioned'];
    private const MAINT_STATUS = ['open', 'in_progress', 'completed', 'cancelled'];
    private const EQUIPMENT_TYPES = ['recorder', 'camera', 'network'];

    /** Route entity key => table/config. */
    private const ENTITIES = [
        'recorders' => [
            'table' => 'cctv_recorders',
            'kind' => 'equipment',
            'type' => 'recorder',
            'typeCol' => 'device_type',
            'order' => 't.site_name ASC, t.asset_tag ASC, t.id ASC',
            'search' => ['t.asset_tag', 't.site_name', 't.brand', 't.model', 't.serial_number', 't.ip_address',
                't.supplier', 't.device_type', 't.remarks', 'loc.name', 't.additional_specification',
                't.additional_hdd_info', 't.imei', 't.username', 't.hdd_capacity', 't.recording_duration'],
            'fields' => [
                'company_id' => 'int', 'location_id' => 'int', 'site_name' => 'str:200',
                'device_type' => 'str:40', 'brand' => 'str:120', 'model' => 'str:160',
                'serial_number' => 'str:255', 'channel_capacity' => 'int', 'connected_camera_count' => 'int',
                'hdd_capacity' => 'str:60', 'additional_hdd_info' => 'text',
                'recording_duration' => 'str:60', 'recording_duration_days' => 'int',
                'additional_specification' => 'str:120', 'imei' => 'str:32', 'username' => 'str:160',
                'ip_address' => 'str:80',
                'installation_date' => 'date', 'warranty_expiry' => 'date', 'supplier' => 'str:160',
                'operational_status' => 'status', 'remarks' => 'text',
            ],
        ],
        'cameras' => [
            'table' => 'cctv_cameras',
            'kind' => 'equipment',
            'type' => 'camera',
            'typeCol' => 'camera_type',
            'order' => 't.site_name ASC, t.asset_tag ASC, t.id ASC',
            'search' => ['t.asset_tag', 't.site_name', 't.brand', 't.model', 't.serial_number', 't.ip_address',
                't.mac_address', 't.floor', 't.department', 't.physical_location', 't.camera_type',
                't.invoice_no', 't.remarks', 'loc.name', 'rec.asset_tag', 'nd.asset_tag',
                't.additional_specification', 't.lens_specification', 't.resolution', 't.imei'],
            'fields' => [
                'company_id' => 'int', 'location_id' => 'int', 'site_name' => 'str:200',
                'camera_type' => 'str:40', 'floor' => 'str:80', 'department' => 'str:120',
                'physical_location' => 'str:200', 'brand' => 'str:120', 'model' => 'str:160',
                'serial_number' => 'str:255', 'ip_address' => 'str:80', 'mac_address' => 'str:80',
                'additional_specification' => 'str:120', 'lens_specification' => 'str:80',
                'resolution' => 'str:80', 'imei' => 'str:32', 'is_sim_camera' => 'bool',
                'recorder_id' => 'int', 'network_device_id' => 'int', 'switch_port' => 'str:40',
                'installation_date' => 'date', 'warranty_expiry' => 'date', 'invoice_no' => 'str:80',
                'invoice_date' => 'date', 'operational_status' => 'status', 'remarks' => 'text',
            ],
        ],
        'network-devices' => [
            'table' => 'cctv_network_devices',
            'kind' => 'equipment',
            'type' => 'network',
            'typeCol' => 'device_type',
            'order' => 't.site_name ASC, t.asset_tag ASC, t.id ASC',
            'search' => ['t.asset_tag', 't.site_name', 't.brand', 't.model', 't.serial_number', 't.ip_address',
                't.floor', 't.device_type', 't.invoice_no', 't.remarks', 'loc.name'],
            'fields' => [
                'company_id' => 'int', 'location_id' => 'int', 'site_name' => 'str:200',
                'device_type' => 'str:60', 'brand' => 'str:120', 'model' => 'str:160',
                'serial_number' => 'str:255', 'ip_address' => 'str:80', 'port_capacity' => 'int',
                'floor' => 'str:80', 'installation_date' => 'date', 'warranty_expiry' => 'date',
                'invoice_no' => 'str:80', 'invoice_date' => 'date', 'operational_status' => 'status',
                'remarks' => 'text',
            ],
        ],
        'contacts' => [
            'table' => 'cctv_contacts',
            'kind' => 'contact',
            'type' => null,
            'typeCol' => null,
            'order' => 't.site_name ASC, t.id ASC',
            'search' => ['t.site_name', 't.service_person', 't.phone_primary', 't.phone_secondary',
                't.service_provider', 't.remarks', 'loc.name'],
            'fields' => [
                'company_id' => 'int', 'location_id' => 'int', 'site_name' => 'str:200',
                'service_person' => 'str:200', 'phone_primary' => 'str:40', 'phone_secondary' => 'str:40',
                'service_provider' => 'str:160', 'remarks' => 'text',
            ],
        ],
        'maintenance' => [
            'table' => 'cctv_maintenance',
            'kind' => 'maintenance',
            'type' => null,
            'typeCol' => 'equipment_type',
            'order' => 't.reported_date DESC, t.id DESC',
            'search' => ['t.asset_tag', 't.problem', 't.assigned_technician', 't.service_provider',
                't.action_taken', 't.remarks', 'COALESCE(rec.site_name, cam.site_name, nd.site_name)',
                't.equipment_label'],
            'fields' => [
                'problem' => 'text', 'reported_date' => 'date', 'assigned_technician' => 'str:160',
                'service_provider' => 'str:160', 'action_taken' => 'text', 'repair_cost' => 'num',
                'completion_date' => 'date', 'next_maintenance_date' => 'date', 'equipment_label' => 'str:180',
                'maintenance_status' => 'maintstatus', 'remarks' => 'text',
            ],
        ],
    ];

    /** Equipment entity keyed by equipment_type. */
    private const TYPE_ENTITY = [
        'recorder' => 'recorders',
        'camera' => 'cameras',
        'network' => 'network-devices',
    ];

    /** Columns of the recorder import spreadsheet (template order). */
    private const IMPORT_COLUMNS = [
        'location', 'recording_duration', 'hdd', 'additional_specification', 'device_type', 'brand', 'model',
        'channels', 'cameras', 'serial_number', 'username', 'password', 'verification', 'imei',
        'company_code', 'site_name', 'remarks',
    ];

    /** Header alias (normalized) => canonical import column. */
    private const IMPORT_ALIASES = [
        'location_name' => 'location', 'duration' => 'recording_duration',
        'hdd_capacity' => 'hdd', 'additional_spec' => 'additional_specification',
        'type' => 'device_type', 'devicetype' => 'device_type',
        'model_number' => 'model', 'model_no' => 'model',
        'channel' => 'channels', 'channel_capacity' => 'channels',
        'camera_count' => 'cameras', 'connected_camera_count' => 'cameras', 'no_of_cameras' => 'cameras',
        'serial' => 'serial_number', 'serial_no' => 'serial_number', 'serialnumber' => 'serial_number',
        'user' => 'username', 'user_name' => 'username', 'pass' => 'password',
        'verification_code' => 'verification', 'company' => 'company_code',
        'site' => 'site_name', 'remark' => 'remarks', 'note' => 'remarks', 'notes' => 'remarks',
    ];

    private const DEFAULT_RECORDING_WARNING_DAYS = 14;
    private const IMPORT_MAX_ROWS = 2000;

    private ?CredentialEncryptionService $vault = null;

    /** @param callable(): CredentialEncryptionService|null $vaultFactory */
    public function __construct(private readonly PDO $pdo, private $vaultFactory = null)
    {
    }

    /** Lazily resolve the credential vault (only needed when secrets are encrypted / decrypted). */
    private function vault(): CredentialEncryptionService
    {
        if ($this->vault === null) {
            if (! is_callable($this->vaultFactory)) {
                $this->fail('Credential vault is not configured', 500);
            }
            try {
                $vault = ($this->vaultFactory)();
            } catch (RuntimeException) {
                $this->fail('Credential vault is not configured', 500);
            }
            if (! $vault instanceof CredentialEncryptionService) {
                $this->fail('Credential vault is not configured', 500);
            }
            $this->vault = $vault;
        }
        return $this->vault;
    }

    /* ------------------------------------------------------------------ */
    /* Authorization                                                       */
    /* ------------------------------------------------------------------ */

    private function assertAccess(array $user): void
    {
        if (! Auth::canAccessCctv($user)) {
            Response::error('You do not have access to the CCTV module', 403);
            exit;
        }
    }

    private function assertManage(array $user): void
    {
        if (! Auth::canManageCctv($user)) {
            Response::error('You do not have permission to modify CCTV records', 403);
            exit;
        }
    }

    private function fail(string $message, int $status = 422): never
    {
        Response::error($message, $status);
        exit;
    }

    /* ------------------------------------------------------------------ */
    /* GET /api/cctv/overview                                              */
    /* ------------------------------------------------------------------ */

    public function overview(Request $request, array $user): void
    {
        $this->assertAccess($user);
        $f = $this->filtersFrom($request, $user);

        [$conds, $params] = $this->scopeConds($f, $user);
        $statusGiven = false;
        if ($f['status'] !== '') {
            $statusGiven = true;
            $conds[] = 'eq.operational_status = :ov_status';
            $params['ov_status'] = $this->normalizeOperational($f['status']);
        }
        $where = $conds ? 'WHERE ' . implode(' AND ', $conds) : '';
        $from = $this->equipmentFrom() . ' ' . $where;
        $v = $statusGiven ? 'TRUE' : "eq.operational_status <> 'decommissioned'";

        $sql = "SELECT
                COUNT(*) FILTER (WHERE {$v}) AS total_equipment,
                COUNT(*) FILTER (WHERE {$v} AND eq.equipment_type = 'recorder') AS total_recorders,
                COUNT(*) FILTER (WHERE {$v} AND eq.equipment_type = 'recorder' AND UPPER(COALESCE(eq.category, '')) = 'NVR') AS total_nvrs,
                COUNT(*) FILTER (WHERE {$v} AND eq.equipment_type = 'recorder' AND UPPER(COALESCE(eq.category, '')) = 'DVR') AS total_dvrs,
                COUNT(*) FILTER (WHERE {$v} AND eq.equipment_type = 'camera') AS total_cameras,
                COUNT(*) FILTER (WHERE {$v} AND eq.equipment_type = 'network') AS total_network_devices,
                COUNT(DISTINCT COALESCE(eq.location_id::text, NULLIF(LOWER(TRIM(eq.site_name)), ''))) FILTER (WHERE {$v}) AS total_locations,
                COUNT(*) FILTER (WHERE eq.operational_status = 'working') AS working,
                COUNT(*) FILTER (WHERE eq.operational_status = 'not_working') AS not_working,
                COUNT(*) FILTER (WHERE eq.operational_status = 'under_maintenance') AS under_maintenance,
                COUNT(*) FILTER (WHERE eq.operational_status = 'decommissioned') AS decommissioned,
                COUNT(*) FILTER (WHERE {$v} AND eq.warranty_expiry BETWEEN CURRENT_DATE AND CURRENT_DATE + 30) AS warranty_expiring_30,
                COUNT(*) FILTER (WHERE {$v} AND eq.warranty_expiry < CURRENT_DATE) AS warranty_expired
            {$from}";
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: [];
        $data = [];
        foreach ($row as $k => $val) {
            $data[$k] = (int) $val;
        }

        // Contacts + open maintenance respect company/location scope (status filter is equipment-only).
        $scopeOnly = $f;
        $scopeOnly['status'] = '';
        $data['total_contacts'] = count($this->queryList('contacts', $scopeOnly, $user));

        $mConds = ["t.maintenance_status IN ('open', 'in_progress')"];
        [$sc, $sp] = $this->scopeConds($f, $user);
        $mConds = array_merge($mConds, $sc);
        $mStmt = $this->pdo->prepare(
            'SELECT COUNT(*) ' . $this->baseFrom('maintenance') . ' WHERE ' . implode(' AND ', $mConds)
        );
        $mStmt->execute($sp);
        $data['open_maintenance'] = (int) $mStmt->fetchColumn();

        $data = array_merge($data, $this->overviewRecordingStats($f, $user));

        // Breakdowns
        $stmt = $this->pdo->prepare(
            "SELECT eq.company_code, eq.company,
                    COUNT(*) FILTER (WHERE eq.equipment_type = 'recorder') AS recorders,
                    COUNT(*) FILTER (WHERE eq.equipment_type = 'camera') AS cameras,
                    COUNT(*) FILTER (WHERE eq.equipment_type = 'network') AS network
             FROM (SELECT eq.*, c.code AS company_code, COALESCE(NULLIF(c.short_name, ''), c.name) AS company,
                          loc.name AS location_name
                   {$from}) eq
             WHERE {$this->visibleExpr($statusGiven)}
             GROUP BY eq.company_code, eq.company
             ORDER BY eq.company_code NULLS LAST"
        );
        $stmt->execute($params);
        $data['by_company'] = array_map(static fn (array $r): array => [
            'company_code' => $r['company_code'],
            'company' => $r['company'],
            'recorders' => (int) $r['recorders'],
            'cameras' => (int) $r['cameras'],
            'network' => (int) $r['network'],
        ], $stmt->fetchAll(PDO::FETCH_ASSOC));

        $stmt = $this->pdo->prepare(
            "SELECT eq.site_name, eq.location_name,
                    COUNT(*) FILTER (WHERE eq.equipment_type = 'recorder') AS recorders,
                    COUNT(*) FILTER (WHERE eq.equipment_type = 'camera') AS cameras,
                    COUNT(*) FILTER (WHERE eq.equipment_type = 'network') AS network
             FROM (SELECT eq.*, loc.name AS location_name
                   {$from}) eq
             WHERE {$this->visibleExpr($statusGiven)}
             GROUP BY eq.site_name, eq.location_name
             ORDER BY COUNT(*) DESC, eq.site_name
             LIMIT 200"
        );
        $stmt->execute($params);
        $data['by_location'] = array_map(static fn (array $r): array => [
            'site_name' => $r['site_name'],
            'location_name' => $r['location_name'],
            'recorders' => (int) $r['recorders'],
            'cameras' => (int) $r['cameras'],
            'network' => (int) $r['network'],
        ], $stmt->fetchAll(PDO::FETCH_ASSOC));

        $stmt = $this->pdo->prepare(
            "SELECT eq.equipment_type, eq.id, eq.asset_tag, eq.site_name, eq.brand, eq.model, eq.serial_number,
                    eq.warranty_expiry, (eq.warranty_expiry - CURRENT_DATE) AS days_remaining,
                    c.code AS company_code, loc.name AS location_name, eq.operational_status
             {$from}" . ($where === '' ? ' WHERE' : ' AND') . " {$v}
               AND eq.warranty_expiry BETWEEN CURRENT_DATE AND CURRENT_DATE + 60
             ORDER BY eq.warranty_expiry ASC, eq.asset_tag ASC
             LIMIT 25"
        );
        $stmt->execute($params);
        $data['expiring_warranty'] = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $recent = $f;
        $recent['status'] = '';
        $data['recent_maintenance'] = $this->queryList('maintenance', $recent, $user, 10, 0, 't.created_at DESC, t.id DESC');

        Response::json(['data' => $data]);
    }

    private function visibleExpr(bool $statusGiven): string
    {
        return $statusGiven ? 'TRUE' : "eq.operational_status <> 'decommissioned'";
    }

    /**
     * Extra overview stats that depend on the enhance_cctv_module migration. Fails soft (zeros)
     * if the new columns are not available yet.
     *
     * @param array<string, mixed> $f
     * @return array<string, int|float>
     */
    private function overviewRecordingStats(array $f, array $user): array
    {
        $warn = $this->recordingWarningDays();
        $out = [
            'total_sim_cameras' => 0,
            'missing_recording_info' => 0,
            'low_recording_count' => 0,
            'recorders_with_hdd' => 0,
            'total_hdd_tb' => 0.0,
            'recording_warning_days' => $warn,
        ];

        $scope = $f;
        $scope['q'] = '';
        $scope['type'] = '';
        $scope['recorder_id'] = null;
        $scope['network_device_id'] = null;
        $scope['id'] = null;

        try {
            [$rWhere, $rParams] = $this->listWhere('recorders', $scope, $user);
            $stmt = $this->pdo->prepare(
                "SELECT
                    COUNT(*) FILTER (WHERE t.device_type ILIKE '%sim%') AS sim_recorders,
                    COUNT(*) FILTER (WHERE t.recording_duration_days IS NULL
                        AND (t.recording_duration IS NULL OR TRIM(t.recording_duration) = '')) AS missing_recording_info,
                    COUNT(*) FILTER (WHERE t.recording_duration_days > 0
                        AND t.recording_duration_days <= :ov_warn) AS low_recording_count,
                    COUNT(*) FILTER (WHERE t.hdd_capacity IS NOT NULL AND TRIM(t.hdd_capacity) <> '') AS recorders_with_hdd
                 " . $this->baseFrom('recorders') . " {$rWhere}"
            );
            $stmt->execute($rParams + ['ov_warn' => $warn]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: [];
            $simRecorders = (int) ($row['sim_recorders'] ?? 0);
            $out['missing_recording_info'] = (int) ($row['missing_recording_info'] ?? 0);
            $out['low_recording_count'] = (int) ($row['low_recording_count'] ?? 0);
            $out['recorders_with_hdd'] = (int) ($row['recorders_with_hdd'] ?? 0);

            $hdd = $this->pdo->prepare(
                'SELECT t.hdd_capacity ' . $this->baseFrom('recorders') . " {$rWhere}"
                . ($rWhere === '' ? ' WHERE' : ' AND') . " t.hdd_capacity IS NOT NULL AND TRIM(t.hdd_capacity) <> ''"
            );
            $hdd->execute($rParams);
            $tb = 0.0;
            foreach ($hdd->fetchAll(PDO::FETCH_COLUMN) as $cap) {
                $tb += $this->hddToTb((string) $cap);
            }
            $out['total_hdd_tb'] = round($tb, 2);

            [$cWhere, $cParams] = $this->listWhere('cameras', $scope, $user);
            $stmt = $this->pdo->prepare(
                'SELECT COUNT(*) ' . $this->baseFrom('cameras') . " {$cWhere}"
                . ($cWhere === '' ? ' WHERE' : ' AND') . " (t.is_sim_camera = TRUE OR t.camera_type ILIKE '%sim%')"
            );
            $stmt->execute($cParams);
            $out['total_sim_cameras'] = $simRecorders + (int) $stmt->fetchColumn();
        } catch (PDOException) {
            // Migration not applied yet — keep zeros.
        }

        return $out;
    }

    /** Approximate terabytes in a free-text HDD description ("4TB", "2TB + 500GB"). */
    private function hddToTb(string $text): float
    {
        $tb = 0.0;
        if (preg_match_all('/(\d+(?:\.\d+)?)\s*(TB|T|GB|G)\b/i', $text, $m, PREG_SET_ORDER)) {
            foreach ($m as $hit) {
                $v = (float) $hit[1];
                $tb += strtoupper($hit[2][0]) === 'T' ? $v : $v / 1000;
            }
        }
        return $tb;
    }

    /* ------------------------------------------------------------------ */
    /* Settings                                                            */
    /* ------------------------------------------------------------------ */

    private function recordingWarningDays(): int
    {
        try {
            $stmt = $this->pdo->prepare('SELECT setting_value FROM cctv_settings WHERE setting_key = :k');
            $stmt->execute(['k' => 'recording_warning_days']);
            $val = $stmt->fetchColumn();
            if ($val !== false && preg_match('/^\d{1,4}$/', trim((string) $val)) && (int) $val > 0) {
                return (int) $val;
            }
        } catch (PDOException) {
            // fall through to default
        }
        return self::DEFAULT_RECORDING_WARNING_DAYS;
    }

    /** GET /api/cctv/settings */
    public function settings(Request $request, array $user): void
    {
        $this->assertAccess($user);
        Response::json(['data' => ['recording_warning_days' => $this->recordingWarningDays()]]);
    }

    /** PUT /api/cctv/settings */
    public function updateSettings(Request $request, array $user): void
    {
        $this->assertAccess($user);
        $this->assertManage($user);

        $raw = $request->body['recording_warning_days'] ?? null;
        if (! is_scalar($raw) || ! preg_match('/^\d{1,4}$/', trim((string) $raw))
            || (int) $raw < 1 || (int) $raw > 3650
        ) {
            $this->fail('recording_warning_days must be a whole number between 1 and 3650');
        }
        $days = (int) $raw;

        $this->pdo->prepare(
            'INSERT INTO cctv_settings (setting_key, setting_value, updated_at)
             VALUES (:k, :v, NOW())
             ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()'
        )->execute(['k' => 'recording_warning_days', 'v' => (string) $days]);

        (new SystemAuditService($this->pdo))->log(
            (int) ($user['id'] ?? 0) ?: null,
            'cctv_settings_update',
            $request,
            null,
            ['recording_warning_days' => $days]
        );

        Response::json(['data' => ['recording_warning_days' => $days]]);
    }

    /* ------------------------------------------------------------------ */
    /* CRUD                                                                */
    /* ------------------------------------------------------------------ */

    /** GET /api/cctv/{entity} */
    public function index(Request $request, array $user, string $entity): void
    {
        $this->assertAccess($user);
        $this->entity($entity);
        $f = $this->filtersFrom($request, $user);

        $limit = null;
        $offset = 0;
        $rawLimit = $request->query['limit'] ?? null;
        if (is_scalar($rawLimit) && ctype_digit((string) $rawLimit) && (int) $rawLimit > 0) {
            $limit = min(5000, (int) $rawLimit);
            $page = $request->query['page'] ?? 1;
            $page = is_scalar($page) && ctype_digit((string) $page) ? max(1, (int) $page) : 1;
            $offset = ($page - 1) * $limit;
        }

        if ($limit !== null) {
            $total = $this->countList($entity, $f, $user);
            $rows = $this->queryList($entity, $f, $user, $limit, $offset);
            Response::json(['data' => $rows, 'meta' => [
                'total' => $total, 'count' => count($rows), 'limit' => $limit, 'offset' => $offset,
            ]]);
            return;
        }

        $rows = $this->queryList($entity, $f, $user);
        Response::json(['data' => $rows, 'meta' => ['total' => count($rows)]]);
    }

    /** GET /api/cctv/{entity}/{id} */
    public function show(Request $request, array $user, string $entity, int $id): void
    {
        $this->assertAccess($user);
        $this->entity($entity);
        Response::json(['data' => $this->findOrFail($entity, $id, $user)]);
    }

    /** POST /api/cctv/{entity} */
    public function store(Request $request, array $user, string $entity): void
    {
        $this->assertAccess($user);
        $this->assertManage($user);
        $cfg = $this->entity($entity);
        $body = $request->body;

        $data = $this->collect($entity, $body);
        $raw = [];

        if ($cfg['kind'] === 'maintenance') {
            $type = strtolower(trim((string) ($body['equipment_type'] ?? '')));
            $type = match ($type) { 'recorders' => 'recorder', 'cameras' => 'camera', 'network_device', 'network-device', 'network-devices' => 'network', default => $type };
            if (! in_array($type, self::EQUIPMENT_TYPES, true)) {
                $this->fail('equipment_type must be recorder, camera or network');
            }
            $eqId = $body['equipment_id'] ?? null;
            if (! is_scalar($eqId) || ! ctype_digit((string) $eqId) || (int) $eqId < 1) {
                $this->fail('equipment_id is required');
            }
            $equipment = $this->find(self::TYPE_ENTITY[$type], (int) $eqId, $user);
            if ($equipment === null) {
                $this->fail('Equipment not found', 404);
            }
            if (($data['problem'] ?? null) === null || $data['problem'] === '') {
                $this->fail('problem is required');
            }
            $data['equipment_type'] = $type;
            $data['equipment_id'] = (int) $equipment['id'];
            $data['asset_tag'] = $equipment['asset_tag'];
            $data['created_by'] = (int) ($user['id'] ?? 0) ?: null;
            if (($data['maintenance_status'] ?? 'open') === 'completed' && empty($data['completion_date'])) {
                $raw['completion_date'] = 'CURRENT_DATE';
            }
            if (empty($data['reported_date'])) {
                unset($data['reported_date']);
            }
            if (! isset($data['maintenance_status'])) {
                $data['maintenance_status'] = 'open';
            }
        } else {
            $this->applySiteName($data);
            $this->applyCompanyScope($data, $user);
            if ($cfg['kind'] === 'equipment') {
                $inactive = $this->parseBool($body['is_active'] ?? null);
                $status = $data['operational_status'] ?? 'working';
                if ($status === 'decommissioned' || $inactive === false) {
                    $data['operational_status'] = 'decommissioned';
                    $data['is_active'] = false;
                    $raw['decommissioned_at'] = 'NOW()';
                } else {
                    $data['operational_status'] = $status;
                }
            } else {
                $inactive = $this->parseBool($body['is_active'] ?? null);
                if ($inactive !== null) {
                    $data['is_active'] = $inactive;
                }
            }
        }

        if ($entity === 'recorders'
            && ($data['recording_duration_days'] ?? null) === null
            && ($data['recording_duration'] ?? null) !== null
        ) {
            $days = $this->parseRecordingDays((string) $data['recording_duration']);
            if ($days !== null) {
                $data['recording_duration_days'] = $days;
            }
        }
        if (array_key_exists('is_sim_camera', $data) && $data['is_sim_camera'] === null) {
            unset($data['is_sim_camera']);
        }

        $userTag = null;
        if ($cfg['kind'] === 'equipment') {
            $tag = trim((string) ($body['asset_tag'] ?? ''));
            if (strlen($tag) > 40) {
                $this->fail('asset_tag must be at most 40 characters');
            }
            $userTag = $tag !== '' ? $tag : null;
        }

        $id = 0;
        for ($attempt = 0; $attempt < 5; $attempt++) {
            if ($cfg['kind'] === 'equipment') {
                $data['asset_tag'] = $userTag ?? $this->generateTag($entity, $data);
            }
            try {
                $id = $this->insert($cfg['table'], $data, $raw);
                break;
            } catch (PDOException $e) {
                if ($cfg['kind'] === 'equipment' && $this->sqlState($e) === '23505') {
                    if ($userTag !== null) {
                        $this->fail('Asset tag already exists', 409);
                    }
                    continue; // generated tag collided — retry with the next number
                }
                $this->handleDbError($e);
            }
        }
        if ($id < 1) {
            $this->fail('Could not allocate a unique asset tag', 409);
        }

        Response::json(['data' => $this->findOrFail($entity, $id, $user)], 201);
    }

    /** PUT /api/cctv/{entity}/{id} */
    public function update(Request $request, array $user, string $entity, int $id): void
    {
        $this->assertAccess($user);
        $this->assertManage($user);
        $cfg = $this->entity($entity);
        $existing = $this->findOrFail($entity, $id, $user);
        $body = $request->body;

        $data = $this->collect($entity, $body);
        $raw = [];

        if ($cfg['kind'] === 'maintenance') {
            if (array_key_exists('problem', $data) && ($data['problem'] === null || $data['problem'] === '')) {
                $this->fail('problem cannot be empty');
            }
            if (array_key_exists('reported_date', $data) && $data['reported_date'] === null) {
                unset($data['reported_date']); // NOT NULL column
            }
            if (array_key_exists('maintenance_status', $data) && $data['maintenance_status'] === null) {
                unset($data['maintenance_status']);
            }
            if (($data['maintenance_status'] ?? null) === 'completed'
                && empty($data['completion_date'])
                && empty($existing['completion_date'])
            ) {
                $raw['completion_date'] = 'CURRENT_DATE';
            }
        } else {
            if (array_key_exists('site_name', $data) && $data['site_name'] === null) {
                $data['site_name'] = '';
            }
            if (array_key_exists('company_id', $data)) {
                $this->applyCompanyScope($data, $user);
            }
            $active = $this->parseBool($body['is_active'] ?? null);
            if ($cfg['kind'] === 'equipment') {
                if (array_key_exists('operational_status', $data) && $data['operational_status'] === null) {
                    unset($data['operational_status']);
                }
                $newStatus = $data['operational_status'] ?? null;
                if ($newStatus === 'decommissioned' || $active === false) {
                    $data['operational_status'] = 'decommissioned';
                    $data['is_active'] = false;
                    $raw['decommissioned_at'] = 'COALESCE(decommissioned_at, NOW())';
                } elseif ($newStatus !== null || $active === true) {
                    $data['is_active'] = true;
                    $raw['decommissioned_at'] = 'NULL';
                    if ($newStatus === null && ($existing['operational_status'] ?? '') === 'decommissioned') {
                        $data['operational_status'] = 'working';
                    }
                }
            } elseif ($active !== null) {
                $data['is_active'] = $active;
            }
        }

        if ($entity === 'recorders'
            && array_key_exists('recording_duration', $data)
            && ($data['recording_duration_days'] ?? null) === null
        ) {
            // Keep the numeric days in step with the free-text duration when days is not supplied.
            $data['recording_duration_days'] = $data['recording_duration'] !== null
                ? $this->parseRecordingDays((string) $data['recording_duration'])
                : null;
        }
        if (array_key_exists('is_sim_camera', $data) && $data['is_sim_camera'] === null) {
            unset($data['is_sim_camera']);
        }

        if ($data !== [] || $raw !== []) {
            try {
                $this->updateRow($cfg['table'], $id, $data, $raw);
                if ($entity === 'recorders' && array_key_exists('username', $data)) {
                    $this->syncCredentialUsername($id, $data['username']);
                }
            } catch (PDOException $e) {
                $this->handleDbError($e);
            }
        }

        Response::json(['data' => $this->findOrFail($entity, $id, $user)]);
    }

    /** DELETE /api/cctv/{entity}/{id} — equipment/contacts are soft-removed, maintenance is deleted. */
    public function destroy(Request $request, array $user, string $entity, int $id): void
    {
        $this->assertAccess($user);
        $this->assertManage($user);
        $cfg = $this->entity($entity);
        $this->findOrFail($entity, $id, $user);

        if ($cfg['kind'] === 'maintenance') {
            $this->pdo->prepare('DELETE FROM cctv_maintenance WHERE id = :id')->execute(['id' => $id]);
            Response::json(['data' => ['id' => $id, 'deleted' => true]]);
            return;
        }

        if ($cfg['kind'] === 'equipment') {
            $this->pdo->prepare(
                "UPDATE {$cfg['table']}
                 SET is_active = FALSE, operational_status = 'decommissioned',
                     decommissioned_at = COALESCE(decommissioned_at, NOW()), updated_at = NOW()
                 WHERE id = :id"
            )->execute(['id' => $id]);
        } else {
            $this->pdo->prepare(
                "UPDATE {$cfg['table']} SET is_active = FALSE, updated_at = NOW() WHERE id = :id"
            )->execute(['id' => $id]);
        }

        Response::json(['data' => $this->findOrFail($entity, $id, $user, true)]);
    }

    /* ------------------------------------------------------------------ */
    /* Warranty                                                            */
    /* ------------------------------------------------------------------ */

    /** GET /api/cctv/warranty?filter=active|expiring_30|expiring_60|expired */
    public function warranty(Request $request, array $user): void
    {
        $this->assertAccess($user);
        $filter = strtolower(trim((string) ($this->scalar($request->query['filter'] ?? 'active'))));
        if (! in_array($filter, ['active', 'expiring_30', 'expiring_60', 'expired'], true)) {
            $this->fail('filter must be active, expiring_30, expiring_60 or expired');
        }
        Response::json(['data' => $this->warrantyRows($request, $user, $filter)]);
    }

    /** @return list<array<string, mixed>> */
    private function warrantyRows(Request $request, array $user, string $filter): array
    {
        $f = $this->filtersFrom($request, $user);
        [$conds, $params] = $this->scopeConds($f, $user);
        $conds[] = 'eq.warranty_expiry IS NOT NULL';
        $conds[] = "eq.operational_status <> 'decommissioned'";
        $conds[] = match ($filter) {
            'expiring_30' => 'eq.warranty_expiry BETWEEN CURRENT_DATE AND CURRENT_DATE + 30',
            'expiring_60' => 'eq.warranty_expiry BETWEEN CURRENT_DATE AND CURRENT_DATE + 60',
            'expired' => 'eq.warranty_expiry < CURRENT_DATE',
            'active' => 'eq.warranty_expiry >= CURRENT_DATE',
            default => 'TRUE',
        };
        if ($f['q'] !== '') {
            $like = '%' . addcslashes($f['q'], '%_\\') . '%';
            $parts = [];
            foreach (['eq.asset_tag', 'eq.site_name', 'eq.brand', 'eq.model', 'eq.serial_number'] as $i => $col) {
                $parts[] = "COALESCE({$col}, '') ILIKE :wq{$i}";
                $params["wq{$i}"] = $like;
            }
            $conds[] = '(' . implode(' OR ', $parts) . ')';
        }

        $sql = "SELECT eq.equipment_type, eq.id, eq.asset_tag, eq.site_name, eq.brand, eq.model, eq.serial_number,
                       eq.warranty_expiry, (eq.warranty_expiry - CURRENT_DATE) AS days_remaining,
                       eq.company_id, c.code AS company_code, COALESCE(NULLIF(c.short_name, ''), c.name) AS company,
                       loc.name AS location_name, eq.operational_status
                {$this->equipmentFrom()}
                WHERE " . implode(' AND ', $conds) . '
                ORDER BY eq.warranty_expiry ASC, eq.asset_tag ASC';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        foreach ($rows as &$r) {
            $r['id'] = (int) $r['id'];
            $r['days_remaining'] = $r['days_remaining'] === null ? null : (int) $r['days_remaining'];
        }
        unset($r);
        return $rows;
    }

    /* ------------------------------------------------------------------ */
    /* QR                                                                  */
    /* ------------------------------------------------------------------ */

    /** GET /api/cctv/equipment/{type}/{id}/qr */
    public function equipmentQr(Request $request, array $user, string $type, int $id): void
    {
        $this->assertAccess($user);
        $type = $this->equipmentType($type);
        $row = $this->findOrFail(self::TYPE_ENTITY[$type], $id, $user, true);

        Response::json(['data' => [
            'id' => (int) $row['id'],
            'asset_tag' => $row['asset_tag'],
            'brand' => $row['brand'] ?? null,
            'model' => $row['model'] ?? null,
            'serial_number' => $row['serial_number'] ?? null,
            'type' => $type,
            'site_name' => $row['site_name'] ?? null,
            'url' => '/assets/cctv?type=' . $type . '&id=' . (int) $row['id'],
        ]]);
    }

    /* ------------------------------------------------------------------ */
    /* Reports                                                             */
    /* ------------------------------------------------------------------ */

    /** GET /api/cctv/reports/{type} */
    public function report(Request $request, array $user, string $type): void
    {
        $this->assertAccess($user);
        $type = strtolower($type);
        $f = $this->filtersFrom($request, $user);

        switch ($type) {
            case 'recorders':
                $rows = $this->queryList('recorders', $f, $user);
                break;
            case 'cameras':
                $rows = $this->queryList('cameras', $f, $user);
                break;
            case 'network':
                $rows = $this->queryList('network-devices', $f, $user);
                break;
            case 'contacts':
                $rows = $this->queryList('contacts', $f, $user);
                break;
            case 'maintenance':
                $rows = $this->queryList('maintenance', $f, $user);
                break;
            case 'warranty':
                $rows = $this->warrantyRows($request, $user, 'all');
                break;
            case 'inventory':
                [$conds, $params] = $this->scopeConds($f, $user);
                if ($f['status'] !== '') {
                    $conds[] = 'eq.operational_status = :rp_status';
                    $params['rp_status'] = $this->normalizeOperational($f['status']);
                } else {
                    $conds[] = "eq.operational_status <> 'decommissioned'";
                }
                $stmt = $this->pdo->prepare(
                    "SELECT eq.equipment_type, eq.asset_tag, c.code AS company_code,
                            COALESCE(NULLIF(c.short_name, ''), c.name) AS company,
                            eq.site_name, loc.name AS location_name, eq.category AS device_type,
                            eq.brand, eq.model, eq.serial_number, eq.ip_address,
                            eq.installation_date, eq.warranty_expiry, eq.operational_status
                     {$this->equipmentFrom()}
                     WHERE " . implode(' AND ', $conds) . '
                     ORDER BY c.code NULLS LAST, eq.site_name, eq.equipment_type, eq.asset_tag'
                );
                $stmt->execute($params);
                $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
                break;
            case 'status':
                [$conds, $params] = $this->scopeConds($f, $user);
                $where = $conds ? 'WHERE ' . implode(' AND ', $conds) : '';
                $stmt = $this->pdo->prepare(
                    "SELECT c.code AS company_code, eq.equipment_type, eq.operational_status, COUNT(*) AS total
                     {$this->equipmentFrom()} {$where}
                     GROUP BY c.code, eq.equipment_type, eq.operational_status
                     ORDER BY c.code NULLS LAST, eq.equipment_type, eq.operational_status"
                );
                $stmt->execute($params);
                $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
                foreach ($rows as &$r) {
                    $r['total'] = (int) $r['total'];
                }
                unset($r);
                break;
            default:
                $this->fail('Unknown report type', 404);
        }

        Response::json(['data' => $rows, 'meta' => ['type' => $type, 'total' => count($rows)]]);
    }

    /* ------------------------------------------------------------------ */
    /* Query building                                                      */
    /* ------------------------------------------------------------------ */

    /** @return array<string, mixed> */
    private function entity(string $entity): array
    {
        if (! isset(self::ENTITIES[$entity])) {
            $this->fail('Unknown CCTV resource', 404);
        }
        return self::ENTITIES[$entity];
    }

    private function equipmentType(string $type): string
    {
        $t = strtolower(trim($type));
        $t = match ($t) {
            'recorders' => 'recorder',
            'cameras' => 'camera',
            'network-device', 'network-devices', 'network_device' => 'network',
            default => $t,
        };
        if (! in_array($t, self::EQUIPMENT_TYPES, true)) {
            $this->fail('type must be recorder, camera or network', 422);
        }
        return $t;
    }

    private function scalar(mixed $v): string
    {
        return is_scalar($v) ? trim((string) $v) : '';
    }

    /**
     * @return array{company:string,company_id:?int,location_id:?int,status:string,q:string,include_inactive:bool,
     *               type:string,equipment_type:string,equipment_id:?int,recorder_id:?int,network_device_id:?int,id:?int}
     */
    private function filtersFrom(Request $request, array $user): array
    {
        $q = $request->query;
        $int = static function (mixed $v): ?int {
            return is_scalar($v) && ctype_digit((string) $v) && (int) $v > 0 ? (int) $v : null;
        };

        $companyId = $int($q['company_id'] ?? null);
        if ($companyId !== null) {
            Auth::assertCompanyAccess($user, $companyId);
        }

        $inc = strtolower($this->scalar($q['include_inactive'] ?? ''));

        return [
            'company' => strtoupper($this->scalar($q['company'] ?? '')),
            'company_id' => $companyId,
            'location_id' => $int($q['location_id'] ?? null),
            'status' => strtolower($this->scalar($q['status'] ?? '')),
            'q' => $this->scalar($q['q'] ?? ''),
            'include_inactive' => in_array($inc, ['1', 'true', 'yes', 'on'], true),
            'type' => $this->scalar($q['device_type'] ?? ($q['camera_type'] ?? ($q['type'] ?? ''))),
            'equipment_type' => strtolower($this->scalar($q['equipment_type'] ?? '')),
            'equipment_id' => $int($q['equipment_id'] ?? null),
            'recorder_id' => $int($q['recorder_id'] ?? null),
            'network_device_id' => $int($q['network_device_id'] ?? null),
            'id' => null,
        ];
    }

    /**
     * Company / location / tenancy conditions. Expects aliases `c` (companies) and `loc` (locations).
     *
     * @param array<string, mixed> $f
     * @return array{0: list<string>, 1: array<string, mixed>}
     */
    private function scopeConds(array $f, array $user): array
    {
        $conds = [];
        $params = [];

        $company = (string) $f['company'];
        if ($company !== '' && $company !== 'ALL') {
            if ($company === 'ITL') {
                $company = 'IT';
            }
            $conds[] = '(UPPER(c.code) = :sc_code OR UPPER(c.short_name) = :sc_short)';
            $params['sc_code'] = $company;
            $params['sc_short'] = $company;
        }
        if ($f['company_id'] !== null) {
            $conds[] = 'c.id = :sc_cid';
            $params['sc_cid'] = (int) $f['company_id'];
        }
        if ($f['location_id'] !== null) {
            $conds[] = 'loc.id = :sc_loc';
            $params['sc_loc'] = (int) $f['location_id'];
        }
        if (! Auth::hasGlobalAccess($user)) {
            $conds[] = 'c.id = :sc_own';
            $params['sc_own'] = (int) ($user['company_id'] ?? 0);
        }

        return [$conds, $params];
    }

    /** FROM clause over the three equipment tables (aliases eq, c, loc). */
    private function equipmentFrom(): string
    {
        $status = "CASE WHEN is_active = FALSE THEN 'decommissioned'
                        WHEN operational_status = 'faulty' THEN 'not_working'
                        ELSE operational_status END";
        $union = "SELECT 'recorder'::text AS equipment_type, id, asset_tag, company_id, location_id, site_name,
                         device_type AS category, brand, model, serial_number, ip_address, installation_date,
                         warranty_expiry, {$status} AS operational_status FROM cctv_recorders
                  UNION ALL
                  SELECT 'camera'::text, id, asset_tag, company_id, location_id, site_name,
                         camera_type, brand, model, serial_number, ip_address, installation_date,
                         warranty_expiry, {$status} FROM cctv_cameras
                  UNION ALL
                  SELECT 'network'::text, id, asset_tag, company_id, location_id, site_name,
                         device_type, brand, model, serial_number, ip_address, installation_date,
                         warranty_expiry, {$status} FROM cctv_network_devices";

        return "FROM ({$union}) eq
                LEFT JOIN companies c ON c.id = eq.company_id
                LEFT JOIN locations loc ON loc.id = eq.location_id";
    }

    private function baseSelect(string $entity): string
    {
        $company = "c.code AS company_code, COALESCE(NULLIF(c.short_name, ''), c.name) AS company, loc.name AS location_name";
        return match ($entity) {
            'recorders' => "t.*, {$company},
                          EXISTS (SELECT 1 FROM cctv_credentials cr WHERE cr.recorder_id = t.id) AS has_credentials",
            'cameras' => "t.*, {$company}, rec.asset_tag AS recorder_asset_tag,
                          nd.asset_tag AS network_asset_tag, nd.asset_tag AS network_device_asset_tag",
            'maintenance' => "t.*, {$company},
                          COALESCE(rec.site_name, cam.site_name, nd.site_name) AS site_name,
                          COALESCE(rec.company_id, cam.company_id, nd.company_id) AS company_id,
                          COALESCE(rec.location_id, cam.location_id, nd.location_id) AS location_id",
            default => "t.*, {$company}",
        };
    }

    private function baseFrom(string $entity): string
    {
        $table = self::ENTITIES[$entity]['table'];
        if ($entity === 'maintenance') {
            return "FROM {$table} t
                LEFT JOIN cctv_recorders rec ON t.equipment_type = 'recorder' AND rec.id = t.equipment_id
                LEFT JOIN cctv_cameras cam ON t.equipment_type = 'camera' AND cam.id = t.equipment_id
                LEFT JOIN cctv_network_devices nd ON t.equipment_type = 'network' AND nd.id = t.equipment_id
                LEFT JOIN companies c ON c.id = COALESCE(rec.company_id, cam.company_id, nd.company_id)
                LEFT JOIN locations loc ON loc.id = COALESCE(rec.location_id, cam.location_id, nd.location_id)";
        }
        $from = "FROM {$table} t
                LEFT JOIN companies c ON c.id = t.company_id
                LEFT JOIN locations loc ON loc.id = t.location_id";
        if ($entity === 'cameras') {
            $from .= "
                LEFT JOIN cctv_recorders rec ON rec.id = t.recorder_id
                LEFT JOIN cctv_network_devices nd ON nd.id = t.network_device_id";
        }
        return $from;
    }

    /**
     * @param array<string, mixed> $f
     * @return array{0: string, 1: array<string, mixed>}
     */
    private function listWhere(string $entity, array $f, array $user): array
    {
        $cfg = self::ENTITIES[$entity];
        [$conds, $params] = $this->scopeConds($f, $user);
        $kind = $cfg['kind'];
        $status = (string) $f['status'];
        if ($status === 'faulty') {
            $status = 'not_working';
        }

        if ($f['id'] !== null) {
            $conds[] = 't.id = :l_id';
            $params['l_id'] = (int) $f['id'];
        }

        if ($kind === 'equipment') {
            if ($status === 'decommissioned') {
                $conds[] = "(t.operational_status = 'decommissioned' OR t.is_active = FALSE)";
            } else {
                if (! $f['include_inactive']) {
                    $conds[] = 't.is_active = TRUE';
                }
                if ($status === 'not_working') {
                    $conds[] = "t.operational_status IN ('not_working', 'faulty')";
                } elseif ($status !== '') {
                    $conds[] = 't.operational_status = :l_status';
                    $params['l_status'] = $status;
                }
            }
            if ($f['type'] !== '' && $cfg['typeCol'] !== null) {
                $conds[] = "LOWER(t.{$cfg['typeCol']}) = :l_type";
                $params['l_type'] = strtolower((string) $f['type']);
            }
            if ($entity === 'cameras') {
                if ($f['recorder_id'] !== null) {
                    $conds[] = 't.recorder_id = :l_rec';
                    $params['l_rec'] = (int) $f['recorder_id'];
                }
                if ($f['network_device_id'] !== null) {
                    $conds[] = 't.network_device_id = :l_nd';
                    $params['l_nd'] = (int) $f['network_device_id'];
                }
            }
        } elseif ($kind === 'contact') {
            if ($status === 'decommissioned') {
                $conds[] = 't.is_active = FALSE';
            } elseif (! $f['include_inactive']) {
                $conds[] = 't.is_active = TRUE';
            }
        } else { // maintenance
            if ($status !== '') {
                $conds[] = 't.maintenance_status = :l_status';
                $params['l_status'] = $status;
            }
            if ($f['equipment_type'] !== '') {
                $conds[] = 't.equipment_type = :l_etype';
                $params['l_etype'] = $f['equipment_type'];
            } elseif ($f['type'] !== '') {
                $conds[] = 't.equipment_type = :l_etype';
                $params['l_etype'] = strtolower((string) $f['type']);
            }
            if ($f['equipment_id'] !== null) {
                $conds[] = 't.equipment_id = :l_eid';
                $params['l_eid'] = (int) $f['equipment_id'];
            }
        }

        if ($f['q'] !== '') {
            $like = '%' . addcslashes((string) $f['q'], '%_\\') . '%';
            $parts = [];
            foreach ($cfg['search'] as $i => $col) {
                $parts[] = "COALESCE(({$col})::text, '') ILIKE :l_q{$i}";
                $params["l_q{$i}"] = $like;
            }
            $conds[] = '(' . implode(' OR ', $parts) . ')';
        }

        return [$conds ? 'WHERE ' . implode(' AND ', $conds) : '', $params];
    }

    /**
     * @param array<string, mixed> $f
     * @return list<array<string, mixed>>
     */
    private function queryList(
        string $entity,
        array $f,
        array $user,
        ?int $limit = null,
        int $offset = 0,
        ?string $order = null,
    ): array {
        [$where, $params] = $this->listWhere($entity, $f, $user);
        $sql = 'SELECT ' . $this->baseSelect($entity) . ' ' . $this->baseFrom($entity) . " {$where} ORDER BY "
            . ($order ?? self::ENTITIES[$entity]['order']);
        if ($limit !== null) {
            $sql .= ' LIMIT ' . (int) $limit . ' OFFSET ' . (int) $offset;
        }
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        return array_map(fn (array $r): array => $this->normalizeRow($entity, $r), $stmt->fetchAll(PDO::FETCH_ASSOC));
    }

    /** @param array<string, mixed> $f */
    private function countList(string $entity, array $f, array $user): int
    {
        [$where, $params] = $this->listWhere($entity, $f, $user);
        $stmt = $this->pdo->prepare('SELECT COUNT(*) ' . $this->baseFrom($entity) . " {$where}");
        $stmt->execute($params);
        return (int) $stmt->fetchColumn();
    }

    /** @return array<string, mixed>|null */
    private function find(string $entity, int $id, array $user, bool $anyState = true): ?array
    {
        $f = $this->emptyFilters();
        $f['id'] = $id;
        $f['include_inactive'] = $anyState;
        $rows = $this->queryList($entity, $f, $user, 1);
        return $rows[0] ?? null;
    }

    /** @return array<string, mixed> */
    private function findOrFail(string $entity, int $id, array $user, bool $anyState = true): array
    {
        $row = $this->find($entity, $id, $user, $anyState);
        if ($row === null) {
            $this->fail('Record not found', 404);
        }
        return $row;
    }

    /** @return array<string, mixed> */
    private function emptyFilters(): array
    {
        return [
            'company' => '', 'company_id' => null, 'location_id' => null, 'status' => '', 'q' => '',
            'include_inactive' => false, 'type' => '', 'equipment_type' => '', 'equipment_id' => null,
            'recorder_id' => null, 'network_device_id' => null, 'id' => null,
        ];
    }

    /** @param array<string, mixed> $row @return array<string, mixed> */
    private function normalizeRow(string $entity, array $row): array
    {
        if (($row['operational_status'] ?? null) === 'faulty') {
            $row['operational_status'] = 'not_working';
        }
        foreach (['is_active', 'has_credentials', 'is_sim_camera'] as $flag) {
            if (array_key_exists($flag, $row)) {
                $row[$flag] = $row[$flag] === true || $row[$flag] === 't' || $row[$flag] === 1 || $row[$flag] === '1';
            }
        }
        // Never expose ciphertext, even if a future query selects it.
        unset($row['password_ciphertext'], $row['verification_ciphertext']);
        return $row;
    }

    /* ------------------------------------------------------------------ */
    /* Writes                                                              */
    /* ------------------------------------------------------------------ */

    /**
     * Pick + validate writable fields present in the request body.
     *
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    private function collect(string $entity, array $body): array
    {
        $out = [];
        foreach (self::ENTITIES[$entity]['fields'] as $name => $spec) {
            if (! array_key_exists($name, $body)) {
                continue;
            }
            $v = $body[$name];
            if (is_array($v) || is_object($v)) {
                $this->fail("{$name} is invalid");
            }
            $value = $this->coerce($name, $spec, $v);
            if ($value === null && $spec === 'bool') {
                continue; // NOT NULL flag columns: absent/blank keeps the current / default value
            }
            $out[$name] = $value;
        }
        return $out;
    }

    private function coerce(string $name, string $spec, mixed $v): mixed
    {
        $max = null;
        if (str_starts_with($spec, 'str:')) {
            $max = (int) substr($spec, 4);
            $spec = 'str';
        }
        if ($v === null || (is_string($v) && trim($v) === '')) {
            return null;
        }
        switch ($spec) {
            case 'str':
                $s = trim((string) $v);
                if ($max !== null && mb_strlen($s) > $max) {
                    $this->fail("{$name} must be at most {$max} characters");
                }
                return $s;
            case 'text':
                return trim((string) $v);
            case 'int':
                $s = trim((string) $v);
                if (! preg_match('/^\d{1,9}$/', $s)) {
                    $this->fail("{$name} must be a non-negative whole number");
                }
                return (int) $s;
            case 'num':
                if (! is_numeric($v) || (float) $v < 0) {
                    $this->fail("{$name} must be a non-negative number");
                }
                return (string) $v;
            case 'date':
                $s = trim((string) $v);
                $s = strlen($s) > 10 ? substr($s, 0, 10) : $s;
                if (! preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $s, $m) || ! checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
                    $this->fail("{$name} must be a valid date (YYYY-MM-DD)");
                }
                return $s;
            case 'bool':
                $b = $this->parseBool($v);
                if ($b === null) {
                    $this->fail("{$name} must be true or false");
                }
                return $b;
            case 'status':
                return $this->normalizeOperational((string) $v, true);
            case 'maintstatus':
                $s = strtolower(str_replace([' ', '-'], '_', trim((string) $v)));
                if (! in_array($s, self::MAINT_STATUS, true)) {
                    $this->fail('maintenance_status must be one of: ' . implode(', ', self::MAINT_STATUS));
                }
                return $s;
        }
        return $v;
    }

    private function normalizeOperational(string $v, bool $strict = false): string
    {
        $s = strtolower(str_replace([' ', '-'], '_', trim($v)));
        if ($s === 'faulty') {
            $s = 'not_working';
        }
        if ($strict && ! in_array($s, self::OPERATIONAL, true)) {
            $this->fail('operational_status must be one of: ' . implode(', ', self::OPERATIONAL) . ' (or faulty)');
        }
        return $s;
    }

    private function parseBool(mixed $v): ?bool
    {
        if ($v === null || $v === '') {
            return null;
        }
        if (is_bool($v)) {
            return $v;
        }
        $s = strtolower(trim((string) $v));
        if (in_array($s, ['1', 'true', 'yes', 'on', 't'], true)) {
            return true;
        }
        if (in_array($s, ['0', 'false', 'no', 'off', 'f'], true)) {
            return false;
        }
        return null;
    }

    /** @param array<string, mixed> $data */
    private function applySiteName(array &$data): void
    {
        $site = trim((string) ($data['site_name'] ?? ''));
        if ($site === '' && ! empty($data['location_id'])) {
            $stmt = $this->pdo->prepare('SELECT name FROM locations WHERE id = :id');
            $stmt->execute(['id' => (int) $data['location_id']]);
            $site = (string) ($stmt->fetchColumn() ?: '');
        }
        if ($site === '') {
            $this->fail('site_name is required');
        }
        $data['site_name'] = $site;
    }

    /** @param array<string, mixed> $data */
    private function applyCompanyScope(array &$data, array $user): void
    {
        if (Auth::hasGlobalAccess($user)) {
            return;
        }
        $own = (int) ($user['company_id'] ?? 0);
        if (empty($data['company_id'])) {
            $data['company_id'] = $own;
            return;
        }
        Auth::assertCompanyAccess($user, (int) $data['company_id']);
    }

    /** @param array<string, mixed> $data */
    private function generateTag(string $entity, array $data): string
    {
        $prefix = match ($entity) {
            'cameras' => 'CCTV-CAM-',
            'network-devices' => 'CCTV-NET-',
            default => match (true) {
                str_contains(strtoupper((string) ($data['device_type'] ?? 'DVR')), 'NVR') => 'CCTV-NVR-',
                str_contains(strtoupper((string) ($data['device_type'] ?? 'DVR')), 'SIM') => 'CCTV-SIM-',
                default => 'CCTV-DVR-',
            },
        };
        $table = self::ENTITIES[$entity]['table'];
        $stmt = $this->pdo->prepare(
            "SELECT COALESCE(MAX(CAST(SUBSTRING(asset_tag FROM CAST(:pattern AS TEXT)) AS INTEGER)), 0)
             FROM {$table} WHERE asset_tag LIKE :prefix"
        );
        $stmt->execute(['pattern' => '^' . $prefix . '([0-9]+)$', 'prefix' => $prefix . '%']);
        $next = (int) $stmt->fetchColumn() + 1;

        return $prefix . str_pad((string) $next, 4, '0', STR_PAD_LEFT);
    }

    /**
     * @param array<string, mixed> $data
     * @param array<string, string> $raw column => SQL expression
     */
    private function insert(string $table, array $data, array $raw): int
    {
        $cols = [];
        $vals = [];
        $params = [];
        $i = 0;
        foreach ($data as $col => $val) {
            $cols[] = $col;
            $ph = 'w' . $i++;
            $vals[] = ':' . $ph;
            $params[$ph] = $val;
        }
        foreach ($raw as $col => $expr) {
            $cols[] = $col;
            $vals[] = $expr;
        }
        $stmt = $this->pdo->prepare(
            "INSERT INTO {$table} (" . implode(', ', $cols) . ') VALUES (' . implode(', ', $vals) . ') RETURNING id'
        );
        foreach ($params as $ph => $val) {
            $this->bind($stmt, $ph, $val);
        }
        $stmt->execute();
        return (int) $stmt->fetchColumn();
    }

    /**
     * @param array<string, mixed> $data
     * @param array<string, string> $raw
     */
    private function updateRow(string $table, int $id, array $data, array $raw): void
    {
        $sets = [];
        $params = [];
        $i = 0;
        foreach ($data as $col => $val) {
            $ph = 'w' . $i++;
            $sets[] = "{$col} = :{$ph}";
            $params[$ph] = $val;
        }
        foreach ($raw as $col => $expr) {
            $sets[] = "{$col} = {$expr}";
        }
        $sets[] = 'updated_at = NOW()';
        $stmt = $this->pdo->prepare("UPDATE {$table} SET " . implode(', ', $sets) . ' WHERE id = :id');
        foreach ($params as $ph => $val) {
            $this->bind($stmt, $ph, $val);
        }
        $stmt->bindValue(':id', $id, PDO::PARAM_INT);
        $stmt->execute();
    }

    private function bind(\PDOStatement $stmt, string $ph, mixed $val): void
    {
        $type = match (true) {
            $val === null => PDO::PARAM_NULL,
            is_bool($val) => PDO::PARAM_BOOL,
            is_int($val) => PDO::PARAM_INT,
            default => PDO::PARAM_STR,
        };
        $stmt->bindValue(':' . $ph, $val, $type);
    }

    private function sqlState(PDOException $e): string
    {
        return (string) ($e->errorInfo[0] ?? $e->getCode());
    }

    private function handleDbError(PDOException $e): never
    {
        $state = $this->sqlState($e);
        if ($state === '23505') {
            $this->fail('Duplicate value (asset tag must be unique)', 409);
        }
        if ($state === '23503') {
            $this->fail('Referenced company, location, recorder or network device does not exist', 422);
        }
        if (in_array($state, ['23502', '23514', '22001', '22003', '22007', '22P02'], true)) {
            $this->fail('Invalid or missing field value', 422);
        }
        throw $e;
    }

    /* ------------------------------------------------------------------ */
    /* Recording duration parsing                                          */
    /* ------------------------------------------------------------------ */

    /** "19 Days" / "19" => 19, "2 weeks" => 14, "1 month" => 30. Unparseable => null. */
    private function parseRecordingDays(?string $text): ?int
    {
        $s = strtolower(trim((string) $text));
        if ($s === '' || ! preg_match('/^\D*?(\d{1,4})(?:\.\d+)?\s*([a-z]*)/', $s, $m)) {
            return null;
        }
        $n = (int) $m[1];
        $unit = $m[2];
        if ($unit !== '' && $unit[0] === 'h') {
            return null; // hours are not whole days
        }
        $days = match (true) {
            $unit !== '' && $unit[0] === 'w' => $n * 7,
            str_starts_with($unit, 'mo') || $unit === 'm' => $n * 30,
            $unit !== '' && $unit[0] === 'y' => $n * 365,
            default => $n,
        };
        return $days > 0 && $days <= 36500 ? $days : null;
    }

    /** Keep cctv_credentials.username aligned with cctv_recorders.username (non-secret). */
    private function syncCredentialUsername(int $recorderId, mixed $username): void
    {
        $this->pdo->prepare(
            'UPDATE cctv_credentials SET username = :u, updated_at = NOW() WHERE recorder_id = :id'
        )->execute(['u' => $username, 'id' => $recorderId]);
    }

    /* ------------------------------------------------------------------ */
    /* Recorder credentials (encrypted)                                    */
    /* ------------------------------------------------------------------ */

    /** GET /api/cctv/recorders/{id}/credentials — metadata only, never secrets. */
    public function getCredentials(Request $request, array $user, int $recorderId): void
    {
        $this->assertAccess($user);
        $recorder = $this->findOrFail('recorders', $recorderId, $user);

        $stmt = $this->pdo->prepare(
            "SELECT username,
                    (password_ciphertext IS NOT NULL AND password_ciphertext <> '') AS has_password,
                    (verification_ciphertext IS NOT NULL AND verification_ciphertext <> '') AS has_verification,
                    updated_at
             FROM cctv_credentials WHERE recorder_id = :id"
        );
        $stmt->execute(['id' => $recorderId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        Response::json(['data' => [
            'recorder_id' => $recorderId,
            'username' => ($row['username'] ?? null) ?: ($recorder['username'] ?? null),
            'has_password' => $row ? $this->isTrue($row['has_password']) : false,
            'has_verification' => $row ? $this->isTrue($row['has_verification']) : false,
            'updated_at' => $row['updated_at'] ?? null,
        ]]);
    }

    /** PUT /api/cctv/recorders/{id}/credentials */
    public function upsertCredentials(Request $request, array $user, int $recorderId): void
    {
        $this->assertAccess($user);
        if (! Auth::canAccessCctvCredentials($user) || ! Auth::canWrite($user)) {
            $this->fail('You do not have permission to modify CCTV credentials', 403);
        }
        $this->findOrFail('recorders', $recorderId, $user);

        $body = $request->body;
        $setUsername = array_key_exists('username', $body);
        $username = null;
        if ($setUsername) {
            $username = $this->importScalar($body['username'], 'username');
            if (mb_strlen($username) > 160) {
                $this->fail('username must be at most 160 characters');
            }
            $username = $username === '' ? null : $username;
        }
        $password = $this->secretFrom($body['password'] ?? null, 'password');
        $verification = $this->secretFrom($body['verification'] ?? null, 'verification');

        if (! $setUsername && $password === null && $verification === null) {
            $this->fail('Provide username, password or verification');
        }

        $passwordCt = $password !== null ? $this->vault()->encrypt($password) : null;
        $verificationCt = $verification !== null ? $this->vault()->encrypt($verification) : null;
        unset($password, $verification);

        $this->pdo->beginTransaction();
        try {
            $credId = $this->saveCredentials($recorderId, $setUsername, $username, $passwordCt, $verificationCt, $user);
            if ($setUsername) {
                $this->pdo->prepare('UPDATE cctv_recorders SET username = :u, updated_at = NOW() WHERE id = :id')
                    ->execute(['u' => $username, 'id' => $recorderId]);
            }
            $this->logCredentialAccess($credId, 'update', $request, $user);
            $this->pdo->commit();
        } catch (PDOException $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            $this->handleDbError($e);
        }

        (new SystemAuditService($this->pdo))->log(
            (int) ($user['id'] ?? 0) ?: null,
            'cctv_credential_update',
            $request,
            null,
            [
                'recorder_id' => $recorderId,
                'username_changed' => $setUsername,
                'password_changed' => $passwordCt !== null,
                'verification_changed' => $verificationCt !== null,
            ]
        );

        $this->getCredentials($request, $user, $recorderId);
    }

    /** POST /api/cctv/recorders/{id}/credentials/reveal */
    public function revealCredentials(Request $request, array $user, int $recorderId): void
    {
        $this->assertAccess($user);
        if (! Auth::canAccessCctvCredentials($user)) {
            $this->fail('You do not have permission to view CCTV credentials', 403);
        }
        $recorder = $this->findOrFail('recorders', $recorderId, $user);

        $stmt = $this->pdo->prepare(
            'SELECT id, username, password_ciphertext, verification_ciphertext
             FROM cctv_credentials WHERE recorder_id = :id'
        );
        $stmt->execute(['id' => $recorderId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (! $row) {
            $this->fail('No credentials stored for this recorder', 404);
        }

        try {
            $password = ($row['password_ciphertext'] ?? '') !== '' && $row['password_ciphertext'] !== null
                ? $this->vault()->decrypt((string) $row['password_ciphertext']) : null;
            $verification = ($row['verification_ciphertext'] ?? '') !== '' && $row['verification_ciphertext'] !== null
                ? $this->vault()->decrypt((string) $row['verification_ciphertext']) : null;
        } catch (RuntimeException) {
            $this->fail('Unable to decrypt stored credentials', 500);
        }

        // The access log is mandatory: do not reveal secrets if it cannot be recorded.
        try {
            $this->logCredentialAccess((int) $row['id'], 'view_decrypt', $request, $user);
        } catch (PDOException) {
            $this->fail('Could not record credential access', 500);
        }
        (new SystemAuditService($this->pdo))->log(
            (int) ($user['id'] ?? 0) ?: null,
            'cctv_credential_reveal',
            $request,
            null,
            ['recorder_id' => $recorderId]
        );

        header('Cache-Control: no-store');
        Response::json(['data' => [
            'recorder_id' => $recorderId,
            'username' => ($row['username'] ?? null) ?: ($recorder['username'] ?? null),
            'password' => $password,
            'verification' => $verification,
        ]]);
    }

    /** Non-empty secret string (kept verbatim, only blank => "unchanged"), or null. */
    private function secretFrom(mixed $v, string $name): ?string
    {
        if ($v === null) {
            return null;
        }
        if (! is_scalar($v) || is_bool($v)) {
            $this->fail("{$name} is invalid");
        }
        $s = (string) $v;
        if (trim($s) === '') {
            return null;
        }
        if (strlen($s) > 1000) {
            $this->fail("{$name} is too long");
        }
        return $s;
    }

    /**
     * Insert / update the credentials row. NULL ciphertext arguments leave the stored value untouched.
     *
     * @return int credential id
     */
    private function saveCredentials(
        int $recorderId,
        bool $setUsername,
        ?string $username,
        ?string $passwordCt,
        ?string $verificationCt,
        array $user,
    ): int {
        $uid = (int) ($user['id'] ?? 0) ?: null;
        $stmt = $this->pdo->prepare(
            'INSERT INTO cctv_credentials
                (recorder_id, username, password_ciphertext, verification_ciphertext, created_by, updated_by)
             VALUES (:rid, :uname, :pw, :ver, :cby, :uby)
             ON CONFLICT (recorder_id) DO UPDATE SET
                username = CASE WHEN :set_u = 1 THEN EXCLUDED.username ELSE cctv_credentials.username END,
                password_ciphertext = COALESCE(EXCLUDED.password_ciphertext, cctv_credentials.password_ciphertext),
                verification_ciphertext = COALESCE(EXCLUDED.verification_ciphertext, cctv_credentials.verification_ciphertext),
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()
             RETURNING id'
        );
        $this->bind($stmt, 'rid', $recorderId);
        $this->bind($stmt, 'uname', $username);
        $this->bind($stmt, 'pw', $passwordCt);
        $this->bind($stmt, 'ver', $verificationCt);
        $this->bind($stmt, 'cby', $uid);
        $this->bind($stmt, 'uby', $uid);
        $this->bind($stmt, 'set_u', $setUsername ? 1 : 0);
        $stmt->execute();
        return (int) $stmt->fetchColumn();
    }

    /** Record who touched a credential (never stores secrets). */
    private function logCredentialAccess(int $credentialId, string $action, Request $request, array $user): void
    {
        $ua = $request->userAgent();
        $ip = $request->ip();
        $stmt = $this->pdo->prepare(
            'INSERT INTO cctv_credential_access_logs (credential_id, actor_user_id, action, ip_address, user_agent)
             VALUES (:cid, :uid, :action, :ip, :ua)'
        );
        $this->bind($stmt, 'cid', $credentialId);
        $this->bind($stmt, 'uid', (int) ($user['id'] ?? 0) ?: null);
        $this->bind($stmt, 'action', $action);
        $this->bind($stmt, 'ip', $ip !== null ? substr($ip, 0, 45) : null);
        $this->bind($stmt, 'ua', $ua !== null ? substr($ua, 0, 255) : null);
        $stmt->execute();
    }

    private function isTrue(mixed $v): bool
    {
        return $v === true || $v === 't' || $v === 1 || $v === '1';
    }

    /* ------------------------------------------------------------------ */
    /* CSV export / import template                                        */
    /* ------------------------------------------------------------------ */

    /** GET /api/cctv/export — recorders CSV. Secrets are never exported. */
    public function exportCsv(Request $request, array $user): void
    {
        $this->assertAccess($user);
        $f = $this->filtersFrom($request, $user);
        $rows = $this->queryList('recorders', $f, $user);

        $withCreds = $this->parseBool($this->scalar($request->query['include_credentials'] ?? '')) === true
            && Auth::canAccessCctvCredentials($user);

        $creds = [];
        if ($withCreds) {
            $stmt = $this->pdo->query(
                "SELECT recorder_id, username,
                        (password_ciphertext IS NOT NULL AND password_ciphertext <> '') AS has_password,
                        (verification_ciphertext IS NOT NULL AND verification_ciphertext <> '') AS has_verification
                 FROM cctv_credentials"
            );
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $c) {
                $creds[(int) $c['recorder_id']] = $c;
            }
        }

        $header = ['asset_tag', 'company_code', 'company', 'location', 'site_name', 'device_type', 'brand', 'model',
            'serial_number', 'channels', 'cameras', 'hdd', 'additional_hdd_info', 'additional_specification',
            'recording_duration', 'recording_duration_days', 'imei', 'ip_address', 'installation_date',
            'warranty_expiry', 'supplier', 'operational_status', 'remarks'];
        if ($withCreds) {
            array_push($header, 'username', 'has_password', 'has_verification');
        }

        $out = [];
        foreach ($rows as $r) {
            $line = [
                $r['asset_tag'] ?? '', $r['company_code'] ?? '', $r['company'] ?? '', $r['location_name'] ?? '',
                $r['site_name'] ?? '', $r['device_type'] ?? '', $r['brand'] ?? '', $r['model'] ?? '',
                $r['serial_number'] ?? '', $r['channel_capacity'] ?? '', $r['connected_camera_count'] ?? '',
                $r['hdd_capacity'] ?? '', $r['additional_hdd_info'] ?? '', $r['additional_specification'] ?? '',
                $r['recording_duration'] ?? '', $r['recording_duration_days'] ?? '', $r['imei'] ?? '',
                $r['ip_address'] ?? '', $r['installation_date'] ?? '', $r['warranty_expiry'] ?? '',
                $r['supplier'] ?? '', $r['operational_status'] ?? '', $r['remarks'] ?? '',
            ];
            if ($withCreds) {
                $c = $creds[(int) $r['id']] ?? null;
                $line[] = ($c['username'] ?? null) ?: ($r['username'] ?? '');
                $line[] = $c && $this->isTrue($c['has_password']) ? 'yes' : 'no';
                $line[] = $c && $this->isTrue($c['has_verification']) ? 'yes' : 'no';
            }
            $out[] = $line;
        }

        $this->sendCsv('cctv-recorders-' . date('Ymd') . '.csv', $header, $out);
    }

    /** GET /api/cctv/import-template */
    public function importTemplate(Request $request, array $user): void
    {
        $this->assertAccess($user);
        $example = ['Main Office - Server Room', '19 Days', '4TB', '2.8MM', 'NVR', 'Hikvision', 'DS-7608NI-K2',
            '8', '6', 'DS-7608NI-K2/0820200101AAWRE12345678', 'admin', '', '', '', 'IT', '', 'Example row - delete me'];
        $this->sendCsv('cctv-import-template.csv', self::IMPORT_COLUMNS, [$example], false);
    }

    /**
     * @param list<string> $header
     * @param list<list<mixed>> $rows
     */
    private function sendCsv(string $filename, array $header, array $rows, bool $guardFormulas = true): void
    {
        http_response_code(200);
        header('Content-Type: text/csv; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $filename . '"');
        header('Cache-Control: no-store');

        $fh = fopen('php://output', 'w');
        fwrite($fh, "\xEF\xBB\xBF"); // UTF-8 BOM so Excel opens it correctly
        fputcsv($fh, $header, ',', '"', '');
        foreach ($rows as $row) {
            $cells = [];
            foreach ($row as $cell) {
                if ($cell === null) {
                    $cell = '';
                } elseif (is_bool($cell)) {
                    $cell = $cell ? 'yes' : 'no';
                }
                $cell = (string) $cell;
                // Neutralise spreadsheet formula injection from user-entered text.
                if ($guardFormulas && $cell !== '' && in_array($cell[0], ['=', '+', '-', '@', "\t", "\r"], true)) {
                    $cell = "'" . $cell;
                }
                $cells[] = $cell;
            }
            fputcsv($fh, $cells, ',', '"', '');
        }
        fclose($fh);
    }

    /* ------------------------------------------------------------------ */
    /* Bulk import                                                         */
    /* ------------------------------------------------------------------ */

    /** POST /api/cctv/import — body {rows: [...], dry_run?: bool} */
    public function importRows(Request $request, array $user): void
    {
        $this->assertAccess($user);
        $this->assertManage($user);

        $rows = $request->body['rows'] ?? null;
        if (! is_array($rows) || $rows === []) {
            $this->fail('rows must be a non-empty array');
        }
        if (count($rows) > self::IMPORT_MAX_ROWS) {
            $this->fail('At most ' . self::IMPORT_MAX_ROWS . ' rows can be imported at once');
        }
        $dryRun = $this->parseBool($request->body['dry_run'] ?? null) === true;
        $canCreds = Auth::canAccessCctvCredentials($user);

        $summary = ['created' => 0, 'updated' => 0, 'skipped' => 0, 'errors' => [], 'warnings' => []];
        $cache = ['company' => [], 'location' => []];

        // Run everything in one transaction with a savepoint per row; dry runs are rolled back,
        // so counts reflect exactly what a real import would do.
        $this->pdo->beginTransaction();
        try {
            $n = 0;
            foreach ($rows as $raw) {
                $n++;
                if (! is_array($raw)) {
                    $summary['errors'][] = ['row' => $n, 'message' => 'Row must be an object'];
                    continue;
                }
                $this->pdo->exec('SAVEPOINT cctv_import_row');
                try {
                    $res = $this->importOne($raw, $user, $request, $canCreds, $cache);
                    $this->pdo->exec('RELEASE SAVEPOINT cctv_import_row');
                    $summary[$res['status']]++;
                    foreach ($res['warnings'] as $w) {
                        $summary['warnings'][] = ['row' => $n, 'message' => $w];
                    }
                } catch (Throwable $e) {
                    $this->pdo->exec('ROLLBACK TO SAVEPOINT cctv_import_row');
                    $summary['errors'][] = ['row' => $n, 'message' => $this->importErrorMessage($e)];
                }
            }
            if ($dryRun) {
                $this->pdo->rollBack();
            } else {
                $this->pdo->commit();
            }
        } catch (Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }

        if (! $dryRun) {
            (new SystemAuditService($this->pdo))->log(
                (int) ($user['id'] ?? 0) ?: null,
                'cctv_import',
                $request,
                null,
                [
                    'created' => $summary['created'],
                    'updated' => $summary['updated'],
                    'skipped' => $summary['skipped'],
                    'errors' => count($summary['errors']),
                ]
            );
        }

        $summary['dry_run'] = $dryRun;
        $summary['total'] = $n;
        Response::json(['data' => $summary]);
    }

    private function importErrorMessage(Throwable $e): string
    {
        if ($e instanceof InvalidArgumentException) {
            return $e->getMessage();
        }
        if ($e instanceof PDOException) {
            return match ($this->sqlState($e)) {
                '23505' => 'Duplicate value (asset tag must be unique)',
                '23503' => 'Referenced company or location does not exist',
                default => 'Invalid or missing field value',
            };
        }
        if ($e instanceof RuntimeException) {
            return 'Credential vault is not available';
        }
        return 'Unexpected error while importing this row';
    }

    /**
     * @param array<string, mixed> $raw
     * @param array{company: array<string, int>, location: array<string, ?int>} $cache
     * @return array{status: string, warnings: list<string>}
     */
    private function importOne(array $raw, array $user, Request $request, bool $canCreds, array &$cache): array
    {
        $r = $this->normalizeImportRow($raw);
        $warnings = [];

        if (implode('', $r) === '') {
            return ['status' => 'skipped', 'warnings' => []];
        }

        // --- company ---------------------------------------------------
        $own = (int) ($user['company_id'] ?? 0);
        $code = strtoupper($r['company_code']);
        if ($code === '') {
            if (! Auth::hasGlobalAccess($user)) {
                $companyId = $own;
            } else {
                throw new InvalidArgumentException('company_code is required (IT, ITL, IMS or ISP)');
            }
        } else {
            if (! in_array($code, ['IT', 'ITL', 'IMS', 'ISP'], true)) {
                throw new InvalidArgumentException("Unknown company_code '{$r['company_code']}' (use IT, ITL, IMS or ISP)");
            }
            $companyId = $this->importCompanyId($code, $cache);
        }
        if (! Auth::hasGlobalAccess($user) && $companyId !== $own) {
            throw new InvalidArgumentException('Cross-company import denied');
        }

        // --- location / site -------------------------------------------
        $locationId = null;
        if ($r['location'] !== '') {
            $locationId = $this->importLocationId($companyId, $r['location'], $cache);
            if ($locationId === null) {
                $warnings[] = "Location '{$r['location']}' not matched to a company location; stored as site name only";
            }
        }
        $site = $r['site_name'] !== '' ? $r['site_name'] : $r['location'];
        if ($site === '') {
            throw new InvalidArgumentException('location or site_name is required');
        }

        // --- field validation ------------------------------------------
        $limits = ['site_name' => 200, 'brand' => 120, 'model' => 160, 'hdd' => 60, 'recording_duration' => 60,
            'additional_specification' => 120, 'imei' => 32, 'username' => 160, 'device_type' => 40];
        foreach ($limits as $key => $max) {
            $val = $key === 'site_name' ? $site : $r[$key];
            if (mb_strlen($val) > $max) {
                if ($key === 'hdd') {
                    continue; // handled below (overflow goes to additional_hdd_info)
                }
                throw new InvalidArgumentException("{$key} must be at most {$max} characters");
            }
        }

        // Multiple serials: "A / B / C" => primary A, remainder noted in remarks.
        $serials = array_values(array_filter(array_map('trim', explode('/', $r['serial_number'])), static fn (string $s): bool => $s !== ''));
        $serial = $serials[0] ?? '';
        $extraNote = count($serials) > 1 ? 'Additional serials: ' . implode(', ', array_slice($serials, 1)) : '';
        if (mb_strlen($serial) > 255) {
            throw new InvalidArgumentException('serial_number must be at most 255 characters');
        }

        $deviceType = $this->importDeviceType($r['device_type']);

        $data = ['company_id' => $companyId, 'site_name' => $site];
        if ($locationId !== null) {
            $data['location_id'] = $locationId;
        }
        if ($deviceType !== '') {
            $data['device_type'] = $deviceType;
        }
        foreach (['brand' => 'brand', 'model' => 'model', 'additional_specification' => 'additional_specification',
            'imei' => 'imei', 'username' => 'username', 'recording_duration' => 'recording_duration'] as $src => $col) {
            if ($r[$src] !== '') {
                $data[$col] = $r[$src];
            }
        }
        if ($serial !== '') {
            $data['serial_number'] = $serial;
        }
        if ($r['hdd'] !== '') {
            $data['hdd_capacity'] = mb_substr($r['hdd'], 0, 60);
            if (mb_strlen($r['hdd']) > 60) {
                $data['additional_hdd_info'] = $r['hdd'];
                $warnings[] = 'hdd longer than 60 characters; full text kept in additional_hdd_info';
            }
        }
        if ($r['additional_hdd_info'] !== '') {
            $data['additional_hdd_info'] = $r['additional_hdd_info'];
        }
        foreach (['channels' => 'channel_capacity', 'cameras' => 'connected_camera_count'] as $src => $col) {
            if ($r[$src] === '') {
                continue;
            }
            if (preg_match('/^\d{1,9}$/', $r[$src])) {
                $data[$col] = (int) $r[$src];
            } else {
                $warnings[] = "{$src} '{$r[$src]}' is not a whole number and was ignored";
            }
        }
        if ($r['recording_duration_days'] !== '' && preg_match('/^\d{1,5}$/', $r['recording_duration_days'])) {
            $data['recording_duration_days'] = (int) $r['recording_duration_days'];
        } elseif (isset($data['recording_duration'])) {
            $days = $this->parseRecordingDays($data['recording_duration']);
            if ($days !== null) {
                $data['recording_duration_days'] = $days;
            }
        }

        // --- find existing recorder ------------------------------------
        $existing = null;
        if ($serial !== '') {
            $stmt = $this->pdo->prepare(
                'SELECT * FROM cctv_recorders
                 WHERE company_id = :cid AND LOWER(TRIM(serial_number)) = LOWER(:sn)
                 ORDER BY id LIMIT 1'
            );
            $stmt->execute(['cid' => $companyId, 'sn' => $serial]);
            $existing = $stmt->fetch(PDO::FETCH_ASSOC) ?: null;
        } else {
            $stmt = $this->pdo->prepare(
                'SELECT * FROM cctv_recorders
                 WHERE company_id = :cid AND LOWER(TRIM(site_name)) = LOWER(:site)
                   AND LOWER(TRIM(device_type)) = LOWER(:dt)
                 ORDER BY id LIMIT 2'
            );
            $stmt->execute(['cid' => $companyId, 'site' => $site, 'dt' => $deviceType !== '' ? $deviceType : 'DVR']);
            $matches = $stmt->fetchAll(PDO::FETCH_ASSOC);
            if (count($matches) > 1) {
                throw new InvalidArgumentException(
                    'Several recorders match this site and device type; add a serial_number to disambiguate'
                );
            }
            $existing = $matches[0] ?? null;
        }

        // --- remarks ---------------------------------------------------
        $remarks = $r['remarks'] !== '' ? $r['remarks'] : (string) ($existing['remarks'] ?? '');
        if ($extraNote !== '' && ! str_contains($remarks, $extraNote)) {
            $remarks = $remarks === '' ? $extraNote : $remarks . "\n" . $extraNote;
        }
        if ($remarks !== '' && ($existing === null || $remarks !== (string) ($existing['remarks'] ?? ''))) {
            $data['remarks'] = $remarks;
        }

        // --- write -----------------------------------------------------
        $changed = false;
        if ($existing === null) {
            $data['operational_status'] = 'working';
            $recorderId = $this->importInsert($data);
            $status = 'created';
        } else {
            $recorderId = (int) $existing['id'];
            $diff = [];
            foreach ($data as $col => $val) {
                if ((string) ($existing[$col] ?? '') !== (string) $val) {
                    $diff[$col] = $val;
                }
            }
            if ($diff !== []) {
                $this->updateRow('cctv_recorders', $recorderId, $diff, []);
                $changed = true;
            }
            $status = 'updated';
        }

        // --- credentials -----------------------------------------------
        $password = $r['password'];
        $verification = $r['verification'];
        if ($r['username'] !== '' && $existing !== null) {
            $this->syncCredentialUsername($recorderId, $r['username']);
        }
        if ($password !== '' || $verification !== '') {
            if (! $canCreds) {
                $warnings[] = 'Password/verification ignored: no permission to manage CCTV credentials';
            } else {
                $credId = $this->saveCredentials(
                    $recorderId,
                    $r['username'] !== '',
                    $r['username'] !== '' ? $r['username'] : null,
                    $password !== '' ? $this->vault()->encrypt($password) : null,
                    $verification !== '' ? $this->vault()->encrypt($verification) : null,
                    $user
                );
                $this->logCredentialAccess($credId, 'import', $request, $user);
                $changed = true;
            }
        }
        unset($password, $verification);

        if ($status === 'updated' && ! $changed) {
            $status = 'skipped';
        }
        return ['status' => $status, 'warnings' => $warnings];
    }

    /** Insert a recorder with a generated asset tag, retrying on tag collisions. */
    private function importInsert(array $data): int
    {
        for ($attempt = 0; $attempt < 5; $attempt++) {
            $data['asset_tag'] = $this->generateTag('recorders', $data);
            $this->pdo->exec('SAVEPOINT cctv_import_tag');
            try {
                $id = $this->insert('cctv_recorders', $data, []);
                $this->pdo->exec('RELEASE SAVEPOINT cctv_import_tag');
                return $id;
            } catch (PDOException $e) {
                $this->pdo->exec('ROLLBACK TO SAVEPOINT cctv_import_tag');
                if ($this->sqlState($e) !== '23505') {
                    throw $e;
                }
            }
        }
        throw new InvalidArgumentException('Could not allocate a unique asset tag');
    }

    /**
     * Canonicalise a spreadsheet row: normalised header names, trimmed scalar strings.
     *
     * @param array<string, mixed> $raw
     * @return array<string, string>
     */
    private function normalizeImportRow(array $raw): array
    {
        $out = array_fill_keys(self::IMPORT_COLUMNS, '');
        $out['additional_hdd_info'] = '';
        $out['recording_duration_days'] = '';

        foreach ($raw as $key => $val) {
            $k = trim((string) preg_replace('/[^a-z0-9]+/', '_', strtolower(trim((string) $key))), '_');
            $k = self::IMPORT_ALIASES[$k] ?? $k;
            if (! array_key_exists($k, $out)) {
                continue;
            }
            $out[$k] = is_scalar($val) && ! is_bool($val) ? trim((string) $val) : '';
        }
        return $out;
    }

    private function importDeviceType(string $v): string
    {
        $s = trim($v);
        if ($s === '') {
            return '';
        }
        $u = strtoupper($s);
        return match (true) {
            str_contains($u, 'SIM') => 'SIM Camera',
            $u === 'HYBRID' => 'Hybrid',
            in_array($u, ['DVR', 'NVR', 'XVR'], true) => $u,
            default => $s,
        };
    }

    /** @param array{company: array<string, int>, location: array<string, ?int>} $cache */
    private function importCompanyId(string $code, array &$cache): int
    {
        if (isset($cache['company'][$code])) {
            return $cache['company'][$code];
        }
        $cands = $code === 'IT' || $code === 'ITL' ? ['IT', 'ITL'] : [$code];
        $params = [];
        $ph = [];
        foreach ($cands as $i => $c) {
            $params["cc{$i}"] = $c;
            $ph[] = ":cc{$i}";
        }
        $list = implode(', ', $ph);
        $stmt = $this->pdo->prepare(
            "SELECT id FROM companies
             WHERE UPPER(code) IN ({$list}) OR UPPER(short_name) IN ({$list})
             ORDER BY (UPPER(code) = :exact) DESC, id LIMIT 1"
        );
        $stmt->execute($params + ['exact' => $code]);
        $id = $stmt->fetchColumn();
        if ($id === false) {
            throw new InvalidArgumentException("Company '{$code}' was not found");
        }
        return $cache['company'][$code] = (int) $id;
    }

    /** @param array{company: array<string, int>, location: array<string, ?int>} $cache */
    private function importLocationId(int $companyId, string $name, array &$cache): ?int
    {
        $ck = $companyId . '|' . strtolower($name);
        if (array_key_exists($ck, $cache['location'])) {
            return $cache['location'][$ck];
        }
        $stmt = $this->pdo->prepare(
            'SELECT id FROM locations WHERE company_id = :cid AND LOWER(TRIM(name)) = LOWER(:n) ORDER BY id LIMIT 2'
        );
        $stmt->execute(['cid' => $companyId, 'n' => $name]);
        $ids = $stmt->fetchAll(PDO::FETCH_COLUMN);
        if ($ids === []) {
            $like = '%' . addcslashes($name, '%_\\') . '%';
            $stmt = $this->pdo->prepare(
                'SELECT id FROM locations WHERE company_id = :cid AND name ILIKE :n ORDER BY id LIMIT 2'
            );
            $stmt->execute(['cid' => $companyId, 'n' => $like]);
            $ids = $stmt->fetchAll(PDO::FETCH_COLUMN);
        }
        // Only accept an unambiguous match.
        return $cache['location'][$ck] = count($ids) === 1 ? (int) $ids[0] : null;
    }

    /** Scalar -> trimmed string for ad-hoc request fields (fails on arrays / objects). */
    private function importScalar(mixed $v, string $name): string
    {
        if ($v === null) {
            return '';
        }
        if (! is_scalar($v) || is_bool($v)) {
            $this->fail("{$name} is invalid");
        }
        return trim((string) $v);
    }
}

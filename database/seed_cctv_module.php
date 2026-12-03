<?php

declare(strict_types=1);

/**
 * Create CCTV tables (if needed) and seed from the existing static directory.
 * Idempotent: skips rows already imported by legacy_source_id / serial_number.
 *
 * Usage: php database/seed_cctv_module.php
 */

require dirname(__DIR__) . '/backend/bootstrap.php';
require dirname(__DIR__) . '/backend/config/load_config.php';

use Indra\Itam\Database\Connection;

$pdo = Connection::make(itam_config()['db']);
$sqlFile = __DIR__ . '/migrations/create_cctv_module.sql';
$pdo->exec((string) file_get_contents($sqlFile));
echo "Schema ensured.\n";

$codeToId = [];
foreach ($pdo->query('SELECT id, code FROM companies')->fetchAll(PDO::FETCH_ASSOC) as $c) {
    $codeToId[(string) $c['code']] = (int) $c['id'];
}

$locations = $pdo->query('SELECT id, company_id, name FROM locations')->fetchAll(PDO::FETCH_ASSOC);

$guessCompany = static function (string $site) use ($codeToId): ?int {
    $s = strtoupper($site);
    if (str_contains($s, 'FOTON')) {
        return $codeToId['FOTON'] ?? $codeToId['IT'] ?? null;
    }
    if (str_contains($s, 'ISP') || str_contains($s, 'BYD') || str_contains($s, 'SERVICE')) {
        return $codeToId['ISP'] ?? null;
    }
    if (str_contains($s, 'IMS') || preg_match('/\b(201|140|43|GAMPOLA|EMBILIPITIYA|HYDE|AMBATANNA)\b/', $s)) {
        return $codeToId['IMS'] ?? null;
    }
    return $codeToId['IT'] ?? null;
};

$guessLocationId = static function (string $site, ?int $companyId) use ($locations): ?int {
    $needle = strtolower(trim($site));
    $best = null;
    foreach ($locations as $loc) {
        if ($companyId && (int) $loc['company_id'] !== $companyId) {
            continue;
        }
        $name = strtolower((string) $loc['name']);
        if ($name === $needle || str_contains($needle, $name) || str_contains($name, $needle)) {
            return (int) $loc['id'];
        }
        // fuzzy tokens
        foreach (['kelaniya', 'negombo', 'matara', 'mathara', 'anuradhapura', 'kandy', 'colombo', 'gampola', 'embilipitiya', 'hydepark', 'hyde'] as $tok) {
            if (str_contains($needle, $tok) && str_contains($name, $tok === 'hyde' ? 'hyde' : $tok)) {
                $best = (int) $loc['id'];
            }
        }
        if (str_contains($needle, '201') && preg_match('/\b201\b/', $name)) {
            $best = (int) $loc['id'];
        }
        if (str_contains($needle, '140') && preg_match('/\b140\b/', $name)) {
            $best = (int) $loc['id'];
        }
        if (str_contains($needle, '43') && preg_match('/\b43\b/', $name)) {
            $best = (int) $loc['id'];
        }
        if ((str_contains($needle, 'head office') || $needle === 'head office') && str_contains($name, 'head office')) {
            $best = (int) $loc['id'];
        }
    }
    return $best;
};

$parseWarrantyExpiry = static function (?string $warranty, ?string $invoiceDate): ?string {
    $w = strtoupper(trim((string) $warranty));
    $start = trim((string) $invoiceDate);
    if ($start === '' || ! preg_match('/^\d{4}-\d{2}-\d{2}/', $start)) {
        return null;
    }
    $years = 0;
    if (preg_match('/(\d+)\s*Y/', $w, $m)) {
        $years = (int) $m[1];
    } elseif ($w === '2Y' || $w === '2') {
        $years = 2;
    }
    if ($years < 1) {
        return null;
    }
    $dt = new DateTimeImmutable(substr($start, 0, 10));
    return $dt->modify("+{$years} years")->format('Y-m-d');
};

$statusFromRemark = static function (string $remark): string {
    $r = strtolower($remark);
    if (str_contains($r, 'not working') || str_contains($r, 'faulty')) {
        return 'faulty';
    }
    if (str_contains($r, 'maintenance') || str_contains($r, 'repair')) {
        return 'under_maintenance';
    }
    return 'working';
};

// --- Contacts (from cctvDirectory.ts) ---
$contacts = [
    [1, 'Head Office', 'Mr Ajith / Danushaka', '0777161663', '0769927649'],
    [2, 'Colombo Branch', 'Mr Suranga', '0787688228', ''],
    [3, 'Kelaniya Branch', 'Mr Ajith / Suranga', '0777161663', '0787688228'],
    [4, 'Kelaniya ISP', 'Mr Ajith / Suranga', '0777161663', '0787688228'],
    [5, 'Kelaniya Foton', 'Mr Danushka', '0769927649', ''],
    [6, 'Negombo Branch', 'Mr Charith', '0778925299', ''],
    [7, 'Matara ISP / IMS', 'Mr Ajith / Sahan', '0777161663', '0724108082'],
    [8, 'Matara Branch', 'Mr Ajith / Sahan', '0777161663', '0724108082'],
    [9, 'Anuradhapura ISP-BR', 'Mr Ajith', '0777161663', ''],
    [10, 'Kandy ISP', 'Mr Ajith', '0777161663', ''],
    [11, '201 IMS', 'Mr Ajith', '0777161663', ''],
    [12, '140 IMS', 'Mr Ajith', '0777161663', ''],
    [13, '43 IMS', 'Mr Ajith', '0777161663', ''],
    [14, 'Ambatanna IMS', 'Mr Ajith', '0777161663', ''],
    [15, 'Gampola IMS', 'Mr Ajith', '0777161663', ''],
    [16, 'HydePark IMS', 'Mr Suranga', '0787688228', ''],
    [17, 'Embilipitiya IMS', 'Mr Senaka', '0770058663', ''],
    [18, 'Kurunegala', 'Mr Ajith', '0777161663', ''],
    [19, 'BYD Showroom', '', '', ''],
    [20, 'BYD Yard', 'Mr Ajith', '0777161663', ''],
    [21, 'New Property (near BYD Showroom)', 'Mr Ajith', '0777161663', ''],
];

$insContact = $pdo->prepare(
    'INSERT INTO cctv_contacts (
        company_id, location_id, site_name, service_person, phone_primary, phone_secondary,
        service_provider, remarks, legacy_source_id, is_active
     ) SELECT :company_id, :location_id, :site_name, :service_person, :phone_primary, :phone_secondary,
              NULL, NULL, :legacy_source_id, TRUE
     WHERE NOT EXISTS (
        SELECT 1 FROM cctv_contacts c
        WHERE c.legacy_source_id = :legacy_source_id2
           OR (LOWER(c.site_name) = LOWER(:site_name2) AND COALESCE(c.phone_primary, \'\') = COALESCE(:phone_primary2, \'\'))
     )'
);

$cIns = 0;
foreach ($contacts as $row) {
    [$lid, $site, $person, $p1, $p2] = $row;
    $cid = $guessCompany($site);
    $locId = $guessLocationId($site, $cid);
    $insContact->execute([
        'company_id' => $cid,
        'location_id' => $locId,
        'site_name' => $site,
        'service_person' => $person !== '' ? $person : null,
        'phone_primary' => $p1 !== '' ? $p1 : null,
        'phone_secondary' => $p2 !== '' ? $p2 : null,
        'legacy_source_id' => $lid,
        'legacy_source_id2' => $lid,
        'site_name2' => $site,
        'phone_primary2' => $p1 !== '' ? $p1 : null,
    ]);
    $cIns += $insContact->rowCount();
}
echo "Contacts inserted={$cIns}\n";

// --- Recorders / systems ---
$systems = [
    [1, 'Head Office', '19 Days', '4TB', 'DVR', 'Hikvision', 'DS-7116HGHI-F1', '16', '9', '1620170724CCWR801957092WCVU', ''],
    [2, 'Colombo Branch', '8 Days', '4TB', 'NVR', 'Hikvision', 'DS-7632NXI-K2(D)', '32', '32', 'FY5844459', ''],
    [3, 'Kelaniya Branch', '24 Days', '', 'DVR', 'Hikvision', 'DS-7116HGHI-K1', '16', '', '1620210420CCWRF88352172WCVU / F88352172', ''],
    [4, 'Kelaniya ISP', '15 Days', '', 'DVR/NVR', 'Hikvision', 'DS-7232HGHI-M2', '32', '21', '03220200410CCWRE33362315WCVU / AZ7400725', ''],
    [5, 'Negombo Branch', '28 Days', '', 'DVR', 'Hikvision', 'DS-7108HQHI-K1', '8', '6', '0820200921CCWRB78164493WCVU / B78164493', ''],
    [6, 'Matara Branch', '20 Days', '', 'DVR', 'Hikvision', 'DS-7216HGHI-K1', '16', '11', '1620190812CCWRD49777412WCVU / D49777412', ''],
    [7, 'Matara ISP / IMS', '21 Days', '', 'DVR', 'Hikvision', 'DS-7108HQHI-K1', '8', '', '0820210105CCWRF37297684WCVU / F37297684', ''],
    [8, 'Anuradhapura ISP-BR', '12 Days', '', 'DVR', 'Hikvision', 'DS-7108HGHI-M1', '8', '8', '0820230624CCWRAC9440748WCVU / AC9440748', ''],
    [9, 'Kandy ISP', '26 Days', '6TB', 'DVR', 'Hikvision', 'DS-7232HGHI-M2', '32', '25', '3220250716CCWRGC9816804WCVU / GC9816804', ''],
    [10, '201 IMS', '24 Days', '', 'DVR', 'Hikvision', 'DS-7108HGHI-K1', '16', '11', '1620221230CCWRL16616063WCVU / L16616063', ''],
    [11, '140 IMS', '23 Days', '', 'DVR', 'Hikvision', 'DS-7108HGHI-F1/N', '8', '6', '0820210105CCWRF37306448WCVU / F37306448', ''],
    [12, '43 IMS', '21 Days', '', 'DVR', 'Hikvision', 'DS-7108HGHI-F1/N', '8', '8', '0820210105CCWRF37306306WCVU / F37306306', ''],
    [13, 'Ambatanna IMS', '26 Days', '', 'DVR', 'Hikvision', 'DS-7108HGHI-K1', '8', '5', '0820230526CCWRL52765398WCVU / L52765398', 'Not working'],
    [14, 'Gampola IMS', '98 Days', '', 'DVR', 'Hikvision', 'DS-7108HGHI-K1', '8', '6', '0820230526CCWRL52765514WCVU / L52765514', ''],
    [15, 'HydePark IMS', '21 Days', '', 'DVR', 'Hikvision', 'DS-7108HQHI-K1', '8', '6', '0820171101CCWR124380304WCVU / 124380304', ''],
    [16, 'Embilipitiya IMS', '56 Days', '', 'DVR', 'Hikvision', 'DS-7216HGHI-K1', '8', '5', 'K05101790', ''],
    [17, 'Kurunegala 1', '', '', 'DVR', 'Hikvision', '', '', '', '', ''],
    [18, 'Kurunegala 2', '16 Days', '', 'DVR', 'Hikvision', 'iDS-7116HQHI-M1/S', '16', '11', 'FN7572022', ''],
    [19, '2nd floor WiFi Camera', '', '', 'SIM Camera', 'EZVIZ', 'CS-H8c', '1', '1', 'BE8768064', ''],
    [20, 'BYD Yard (Ra Kade)', '', '', 'SIM Camera', 'V380 Pro', '', '1', '2', '105100283', ''],
    [21, 'BYD Yard (Ra Kade)', '', '', 'SIM Camera', 'V380 Pro', '', '1', '2', '105049321', ''],
    [22, '4th Floor (Head Office)', '8 Days', '2TB', 'NVR', 'Hikvision', 'DS-7632NXI-K2(D)', '32', '13', 'GB8873262', ''],
    [23, 'IMP Doors', '', '320GB', 'DVR', 'Hikvision', 'DS-7104HGHI-F1', '4', '4', '0420200603AAWRE47412446WCVU', ''],
    [24, 'Foton Kelaniya', '34 Days', '6TB', 'NVR', 'Hikvision', 'DS-7616NI-K2/16P', '16', '16', 'J05551125', ''],
    [25, 'BYD Showroom', '22 Days', '', 'DVR', 'Hikvision', 'DS-7116HGHI-M1/T', '', '', 'GD0572152', ''],
    [26, 'New Property (near BYD Showroom)', '16 Days', '', 'SIM Camera', 'Hikvision', 'DS-2DE2C200MWG-4G', '1', '1', 'GD4183384', 'IMEI 867156064779707'],
    [27, 'New Property (near BYD Showroom)', '16 Days', '', 'SIM Camera', 'Hikvision', 'DS-2DE2C200MWG-4G', '1', '1', 'GD4183372', 'IMEI 867156064819743'],
    [28, 'New Property (near BYD Showroom)', '16 Days', '', 'SIM Camera', 'Hikvision', 'DS-2DE2C200MWG-4G', '1', '1', 'GD4183365', 'IMEI 867156064810627'],
];

$nextTag = static function (PDO $pdo, string $prefix): string {
    $stmt = $pdo->query("SELECT asset_tag FROM cctv_recorders WHERE asset_tag LIKE '{$prefix}-%' ORDER BY id DESC LIMIT 1");
    $last = $stmt ? $stmt->fetchColumn() : false;
    $n = 1;
    if (is_string($last) && preg_match('/(\d+)$/', $last, $m)) {
        $n = (int) $m[1] + 1;
    }
    return sprintf('%s-%04d', $prefix, $n);
};

$insRec = $pdo->prepare(
    'INSERT INTO cctv_recorders (
        asset_tag, company_id, location_id, site_name, device_type, brand, model, serial_number,
        channel_capacity, connected_camera_count, hdd_capacity, recording_duration,
        operational_status, remarks, legacy_source_id, is_active
     ) SELECT :asset_tag, :company_id, :location_id, :site_name, :device_type, :brand, :model, :serial_number,
              :channel_capacity, :connected_camera_count, :hdd_capacity, :recording_duration,
              :operational_status, :remarks, :legacy_source_id, TRUE
     WHERE NOT EXISTS (
        SELECT 1 FROM cctv_recorders r
        WHERE r.legacy_source_id = :legacy_source_id2
           OR (NULLIF(TRIM(r.serial_number), \'\') IS NOT NULL AND LOWER(TRIM(r.serial_number)) = LOWER(TRIM(:serial_number2)))
     )'
);

$rIns = 0;
foreach ($systems as $row) {
    [$lid, $site, $recDur, $hdd, $dtype, $brand, $model, $ch, $cams, $sn, $remark] = $row;
    $cid = $guessCompany($site);
    $locId = $guessLocationId($site, $cid);
    $prefix = str_contains(strtoupper($dtype), 'NVR') ? 'CCTV-NVR' : (str_contains(strtoupper($dtype), 'SIM') ? 'CCTV-SIM' : 'CCTV-DVR');
    $tag = $nextTag($pdo, $prefix);
    $insRec->execute([
        'asset_tag' => $tag,
        'company_id' => $cid,
        'location_id' => $locId,
        'site_name' => $site,
        'device_type' => $dtype,
        'brand' => $brand !== '' ? $brand : null,
        'model' => $model !== '' ? $model : null,
        'serial_number' => $sn !== '' ? $sn : null,
        'channel_capacity' => $ch !== '' && ctype_digit($ch) ? (int) $ch : null,
        'connected_camera_count' => $cams !== '' && ctype_digit($cams) ? (int) $cams : null,
        'hdd_capacity' => $hdd !== '' ? $hdd : null,
        'recording_duration' => $recDur !== '' ? $recDur : null,
        'operational_status' => $statusFromRemark($remark),
        'remarks' => $remark !== '' ? $remark : null,
        'legacy_source_id' => $lid,
        'legacy_source_id2' => $lid,
        'serial_number2' => $sn !== '' ? $sn : '___none___',
    ]);
    $rIns += $insRec->rowCount();
}
echo "Recorders inserted={$rIns}\n";

// Link HO 4th floor NVR for cameras
$hoNvrId = $pdo->query(
    "SELECT id FROM cctv_recorders WHERE serial_number ILIKE '%GB8873262%' OR (site_name ILIKE '%4th Floor%' AND device_type ILIKE '%NVR%') LIMIT 1"
)->fetchColumn();
$hoNvrId = $hoNvrId !== false ? (int) $hoNvrId : null;

// --- HO IP register: cameras + network devices ---
$ipRows = [
    [1, '4th', 'POE Switch', '', '22446R3001969', 'MS110P', 'Mercusys', '8 Port', '2Y', '2025-11-13', ''],
    [2, '4th', 'NVR', '', 'GB8873262', 'DS-7632NXI-K2(D)', 'Hikvision', '32 channel', '2Y', '2025-11-14', ''],
    [3, '4th', 'Camera', '', 'FY2412330', 'DS-2CD1327G2H-LIU (2.8mm)', 'Hikvision', '192.168.10.131', '2Y', '2025-11-07', 'Lobby'],
    [4, '4th', 'Camera', '', 'FY1924496', 'DS-2CD1327G2H-LIU (2.8mm)', 'Hikvision', '192.168.10.132', '2Y', '2025-11-08', 'HR'],
    [5, '4th', 'Camera', '', 'FY1924813', 'DS-2CD1327G2H-LIU (2.8mm)', 'Hikvision', '192.168.10.133', '2Y', '2025-11-09', 'Legal'],
    [6, '4th', 'Camera', '', 'FY2412665', 'DS-2CD1327G2H-LIU (2.8mm)', 'Hikvision', '192.168.10.134', '2Y', '2025-11-10', 'Training room'],
    [7, '4th', 'Camera', '', 'FY2412555', 'DS-2CD1327G2H-LIU (2.8mm)', 'Hikvision', '192.168.10.135', '2Y', '2025-11-11', 'Admin'],
    [8, '4th', 'Camera', '', 'FY1924809', 'DS-2CD1327G2H-LIU (2.8mm)', 'Hikvision', '192.168.10.136', '2Y', '2025-11-12', 'Audit'],
    [9, '2nd', 'Camera', '', 'GF3542045', 'DS-2CD1321G2-LIU (2.8mm)', 'Hikvision', '192.168.10.137', '2Y', '2026-01-21', 'RMV Document Room'],
    [10, 'Ground', 'POE Switch', 'AIS 00472', 'GH9236352', 'DS-3E1318P-EI/M-130', 'Hikvision', '16 Port', '2Y', '2026-01-27', ''],
    [11, 'Ground', 'Camera', 'AN005222', 'GL9534481', 'DS-2CD1027G3-LIU 2MP 30M IR', 'Hikvision', '192.168.10.138', '2Y', '2026-01-27', 'Front 2nd Gate'],
    [12, 'Ground', 'Camera', 'AN005222', 'GL9534210', 'DS-2CD1027G3-LIU 2MP 30M IR', 'Hikvision', '192.168.10.139', '2Y', '2026-01-27', 'Front Entrance'],
    [13, 'Ground', 'Camera', 'AN005222', 'GL9534153', 'DS-2CD1027G3-LIU 2MP 30M IR', 'Hikvision', '192.168.10.143', '2Y', '2026-01-27', 'Staff Bike Yard'],
    [14, 'Ground', 'Camera', 'AN005222', 'GL9534149', 'DS-2CD1027G3-LIU 2MP 30M IR', 'Hikvision', '192.168.10.142', '2Y', '2026-01-27', '1st Floor Vehicle Entrance'],
    [15, 'Ground', 'Camera', 'AN005222', 'GL9534886', 'DS-2CD1027G3-LIU 2MP 30M IR', 'Hikvision', '192.168.10.140', '2Y', '2026-01-27', 'Ground Floor Yard'],
    [16, 'Ground', 'Camera', 'AN005222', 'GL9534439', 'DS-2CD1027G3-LIU 2MP 30M IR', 'Hikvision', '192.168.10.141', '2Y', '2026-01-27', 'Front 1st Gate'],
    [17, '3rd', 'Camera', '', 'GL7533453', 'DS-2CD1327G3-LIU (2.8mm)', 'Hikvision', '192.168.10.145', '2Y', '2026-02-21', 'Call Center'],
];

$nextNetTag = static function (PDO $pdo): string {
    $stmt = $pdo->query("SELECT asset_tag FROM cctv_network_devices WHERE asset_tag LIKE 'CCTV-NET-%' ORDER BY id DESC LIMIT 1");
    $last = $stmt ? $stmt->fetchColumn() : false;
    $n = 1;
    if (is_string($last) && preg_match('/(\d+)$/', $last, $m)) {
        $n = (int) $m[1] + 1;
    }
    return sprintf('CCTV-NET-%04d', $n);
};
$nextCamTag = static function (PDO $pdo): string {
    $stmt = $pdo->query("SELECT asset_tag FROM cctv_cameras WHERE asset_tag LIKE 'CCTV-CAM-%' ORDER BY id DESC LIMIT 1");
    $last = $stmt ? $stmt->fetchColumn() : false;
    $n = 1;
    if (is_string($last) && preg_match('/(\d+)$/', $last, $m)) {
        $n = (int) $m[1] + 1;
    }
    return sprintf('CCTV-CAM-%04d', $n);
};

$insNet = $pdo->prepare(
    'INSERT INTO cctv_network_devices (
        asset_tag, company_id, location_id, site_name, device_type, brand, model, serial_number,
        ip_address, port_capacity, floor, installation_date, warranty_expiry, invoice_no, invoice_date,
        operational_status, legacy_source_id, is_active
     ) SELECT :asset_tag, :company_id, :location_id, :site_name, :device_type, :brand, :model, :serial_number,
              :ip_address, :port_capacity, :floor, :installation_date, :warranty_expiry, :invoice_no, :invoice_date,
              \'working\', :legacy_source_id, TRUE
     WHERE NOT EXISTS (
        SELECT 1 FROM cctv_network_devices n
        WHERE n.legacy_source_id = :legacy_source_id2
           OR (NULLIF(TRIM(n.serial_number), \'\') IS NOT NULL AND LOWER(TRIM(n.serial_number)) = LOWER(TRIM(:serial_number2)))
     ) RETURNING id'
);

$insCam = $pdo->prepare(
    'INSERT INTO cctv_cameras (
        asset_tag, company_id, location_id, site_name, camera_type, floor, department, physical_location,
        brand, model, serial_number, ip_address, recorder_id, installation_date, warranty_expiry,
        invoice_no, invoice_date, operational_status, legacy_source_id, is_active
     ) SELECT :asset_tag, :company_id, :location_id, :site_name, \'IP\', :floor, :department, :physical_location,
              :brand, :model, :serial_number, :ip_address, :recorder_id, :installation_date, :warranty_expiry,
              :invoice_no, :invoice_date, \'working\', :legacy_source_id, TRUE
     WHERE NOT EXISTS (
        SELECT 1 FROM cctv_cameras c
        WHERE c.legacy_source_id = :legacy_source_id2
           OR (NULLIF(TRIM(c.serial_number), \'\') IS NOT NULL AND LOWER(TRIM(c.serial_number)) = LOWER(TRIM(:serial_number2)))
     )'
);

$hoCompany = $codeToId['IT'] ?? null;
$hoLoc = $guessLocationId('Head Office - Kandy', $hoCompany) ?? $guessLocationId('Head Office', $hoCompany);
$nIns = 0;
$camIns = 0;
$switchByFloor = [];

foreach ($ipRows as $row) {
    [$lid, $floor, $item, $inv, $sn, $type, $brand, $ip, $warr, $invDate, $room] = $row;
    $expiry = $parseWarrantyExpiry($warr, $invDate);
    $install = preg_match('/^\d{4}-\d{2}-\d{2}/', $invDate) ? substr($invDate, 0, 10) : null;

    if (strcasecmp($item, 'POE Switch') === 0) {
        $ports = null;
        if (preg_match('/(\d+)\s*Port/i', $ip, $m)) {
            $ports = (int) $m[1];
        }
        $insNet->execute([
            'asset_tag' => $nextNetTag($pdo),
            'company_id' => $hoCompany,
            'location_id' => $hoLoc,
            'site_name' => 'Head Office',
            'device_type' => 'PoE Switch',
            'brand' => $brand,
            'model' => $type,
            'serial_number' => $sn,
            'ip_address' => null,
            'port_capacity' => $ports,
            'floor' => $floor,
            'installation_date' => $install,
            'warranty_expiry' => $expiry,
            'invoice_no' => $inv !== '' ? $inv : null,
            'invoice_date' => $install,
            'legacy_source_id' => $lid,
            'legacy_source_id2' => $lid,
            'serial_number2' => $sn,
        ]);
        $newId = $insNet->fetchColumn();
        if ($newId) {
            $nIns++;
            $switchByFloor[$floor] = (int) $newId;
        } else {
            $existing = $pdo->prepare('SELECT id FROM cctv_network_devices WHERE serial_number = :s LIMIT 1');
            $existing->execute(['s' => $sn]);
            $eid = $existing->fetchColumn();
            if ($eid) {
                $switchByFloor[$floor] = (int) $eid;
            }
        }
        continue;
    }

    if (strcasecmp($item, 'NVR') === 0) {
        // Already seeded via systems (serial GB8873262) — do not duplicate.
        continue;
    }

    if (strcasecmp($item, 'Camera') === 0) {
        $insCam->execute([
            'asset_tag' => $nextCamTag($pdo),
            'company_id' => $hoCompany,
            'location_id' => $hoLoc,
            'site_name' => 'Head Office',
            'floor' => $floor,
            'department' => $room !== '' ? $room : null,
            'physical_location' => $room !== '' ? $room : null,
            'brand' => $brand,
            'model' => $type,
            'serial_number' => $sn,
            'ip_address' => str_starts_with($ip, '192.') ? $ip : null,
            'recorder_id' => $hoNvrId,
            'installation_date' => $install,
            'warranty_expiry' => $expiry,
            'invoice_no' => $inv !== '' ? $inv : null,
            'invoice_date' => $install,
            'legacy_source_id' => $lid,
            'legacy_source_id2' => $lid,
            'serial_number2' => $sn,
        ]);
        $camIns += $insCam->rowCount();
    }
}

echo "Network devices inserted={$nIns}\n";
echo "Cameras inserted={$camIns}\n";
echo "Done.\n";

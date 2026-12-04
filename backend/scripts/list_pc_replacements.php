<?php

declare(strict_types=1);

require dirname(__DIR__) . '/bootstrap.php';
require dirname(__DIR__) . '/config/load_config.php';

use Indra\Itam\Database\Connection;

$pdo = Connection::make(itam_config()['db']);
$rows = $pdo->query(
    "SELECT r.id, r.pc_id, c.code, p.asset_tag, r.replace_reason
     FROM pc_hardware_replacements r
     LEFT JOIN pcs p ON p.id = r.pc_id
     LEFT JOIN companies c ON c.id = r.company_id
     ORDER BY r.id"
)->fetchAll(PDO::FETCH_ASSOC);
foreach ($rows as $r) {
    echo ($r['id'] ?? '') . '|' . ($r['code'] ?? '') . '|' . ($r['asset_tag'] ?? '') . '|' . ($r['replace_reason'] ?? '') . PHP_EOL;
}
echo 'disposals_total=' . $pdo->query('SELECT COUNT(*) FROM asset_disposals')->fetchColumn() . PHP_EOL;
echo 'repl_disposals=' . $pdo->query('SELECT COUNT(*) FROM asset_disposals WHERE is_replacement')->fetchColumn() . PHP_EOL;

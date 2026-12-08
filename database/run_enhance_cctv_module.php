<?php

declare(strict_types=1);

require dirname(__DIR__) . '/backend/bootstrap.php';
require dirname(__DIR__) . '/backend/config/load_config.php';

use Indra\Itam\Database\Connection;

$pdo = Connection::make(itam_config()['db']);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

$sql = file_get_contents(__DIR__ . '/migrations/enhance_cctv_module.sql');
if ($sql === false) {
    fwrite(STDERR, "Failed to read enhance_cctv_module.sql\n");
    exit(1);
}

$pdo->exec($sql);
echo "OK: CCTV module enhancements applied.\n";

$cols = $pdo->query(
    "SELECT column_name FROM information_schema.columns
     WHERE table_name = 'cctv_recorders'
       AND column_name IN ('additional_specification','imei','recording_duration_days','username')
     ORDER BY 1"
)->fetchAll(PDO::FETCH_COLUMN);
echo 'recorders extras: ' . implode(', ', $cols) . PHP_EOL;

$tables = $pdo->query(
    "SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name IN ('cctv_credentials','cctv_credential_access_logs','cctv_settings')
     ORDER BY 1"
)->fetchAll(PDO::FETCH_COLUMN);
echo 'new tables: ' . implode(', ', $tables) . PHP_EOL;

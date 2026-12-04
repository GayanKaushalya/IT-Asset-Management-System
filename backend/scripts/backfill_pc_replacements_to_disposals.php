<?php

declare(strict_types=1);

require dirname(__DIR__) . '/bootstrap.php';
require dirname(__DIR__) . '/config/load_config.php';

use Indra\Itam\Controllers\DisposeController;
use Indra\Itam\Database\Connection;

$config = itam_config();
$pdo = Connection::make($config['db']);
$dispose = new DisposeController($pdo);
$dispose->ensureTable();
$n = $dispose->backfillPcReplacements();
$total = (int) $pdo->query('SELECT COUNT(*) FROM asset_disposals WHERE is_replacement')->fetchColumn();
echo "imported={$n} replacement_disposals={$total}\n";

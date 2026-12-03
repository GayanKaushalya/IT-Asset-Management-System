<?php

declare(strict_types=1);

require dirname(__DIR__) . '/bootstrap.php';
require dirname(__DIR__) . '/config/load_config.php';

use Indra\Itam\Controllers\DisposeController;
use Indra\Itam\Database\Connection;

$config = itam_config();
$pdo = Connection::make($config['db']);
(new DisposeController($pdo))->ensureTable();
echo "asset_disposals ready\n";

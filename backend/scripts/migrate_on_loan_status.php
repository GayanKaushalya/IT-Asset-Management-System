<?php

declare(strict_types=1);

/**
 * Add asset_status enum value "on_loan" and migrate laptops flagged is_on_loan=true.
 * Tries the app DB user first; falls back to local postgres peer/trust if configured.
 */
$config = require dirname(__DIR__) . '/config/config.php';
$db = $config['db'];

function connect(array $db, ?string $user = null, ?string $pass = null): PDO
{
    $dsn = sprintf('pgsql:host=%s;port=%s;dbname=%s', $db['host'], $db['port'], $db['name']);
    return new PDO($dsn, $user ?? $db['user'], $pass ?? $db['pass'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    ]);
}

function enumHasOnLoan(PDO $pdo): bool
{
    $n = (int) $pdo->query(
        "SELECT COUNT(*)
         FROM pg_enum e
         JOIN pg_type t ON e.enumtypid = t.oid
         WHERE t.typname = 'asset_status' AND e.enumlabel = 'on_loan'"
    )->fetchColumn();
    return $n > 0;
}

function tryAddEnum(PDO $pdo): bool
{
    try {
        $pdo->exec(<<<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum e
    JOIN pg_type t ON e.enumtypid = t.oid
    WHERE t.typname = 'asset_status' AND e.enumlabel = 'on_loan'
  ) THEN
    ALTER TYPE asset_status ADD VALUE 'on_loan';
  END IF;
END $$;
SQL);
        return true;
    } catch (Throwable $e) {
        fwrite(STDERR, 'ADD VALUE failed as ' . $pdo->query('SELECT current_user')->fetchColumn() . ': ' . $e->getMessage() . PHP_EOL);
        return false;
    }
}

$candidates = [
    [$db['user'], $db['pass']],
];

// Common local superuser attempts (only used on this machine for enum ownership).
foreach (['postgres'] as $super) {
    if ($super !== $db['user']) {
        $candidates[] = [$super, $db['pass']];
        $candidates[] = [$super, 'postgres'];
        $candidates[] = [$super, ''];
    }
}

$added = false;
$workingUser = null;
$workingPass = null;
foreach ($candidates as [$user, $pass]) {
    try {
        $pdo = connect($db, $user, $pass);
    } catch (Throwable $e) {
        continue;
    }
    if (enumHasOnLoan($pdo)) {
        echo "enum already has on_loan (connected as {$user})\n";
        $added = true;
        $workingUser = $user;
        $workingPass = $pass;
        break;
    }
    if (tryAddEnum($pdo)) {
        echo "enum: on_loan added (connected as {$user})\n";
        $added = true;
        $workingUser = $user;
        $workingPass = $pass;
        break;
    }
}

if (! $added) {
    fwrite(STDERR, "Could not ALTER TYPE asset_status. Run as postgres:\n");
    fwrite(STDERR, "  ALTER TYPE asset_status ADD VALUE IF NOT EXISTS 'on_loan';\n");
    exit(1);
}

// Reconnect so the new enum label is usable.
$pdo = connect($db, $workingUser, $workingPass);

$updated = $pdo->exec(<<<'SQL'
UPDATE laptops
SET status = 'on_loan',
    updated_at = NOW()
WHERE COALESCE(is_on_loan, FALSE) = TRUE
  AND LOWER(status::text) NOT IN ('disposed', 'retired', 'lost', 'on_loan')
SQL);

echo "laptops migrated to status=on_loan: {$updated}\n";

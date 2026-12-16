<?php
declare(strict_types=1);

// REMS_WORKSPACE_ISOLATION_V1. Workspace identifiers are server-derived, never POST/GET fields.
function remsAdditionalAdminWorkspace(string $username): string
{
    return 'shop_' . substr(hash('sha256', strtolower($username)), 0, 27);
}

function remsValidateWorkspace(string $workspace): string
{
    if ($workspace !== 'shop' && !preg_match('/\Ashop_[a-f0-9]{27}\z/', $workspace)) {
        throw new RuntimeException('Invalid shop workspace.');
    }
    return $workspace;
}

function remsStaffWorkspace(array $staff): string
{
    // Pre-existing, unassigned staff belong to the original shop.
    return remsValidateWorkspace((string)($staff['workspace'] ?? 'shop'));
}

function remsAdminWorkspace(string $username): string
{
    static $cache = [];
    $key = strtolower($username);
    if (!isset($cache[$key])) {
        $record = remsFindAdminAccount($username);
        if (!$record) throw new RuntimeException('Administrator workspace not found.');
        $cache[$key] = remsValidateWorkspace((string)$record['workspace']);
    }
    return $cache[$key];
}

function remsSetRequestWorkspace(string $workspace): string
{
    $GLOBALS['remsRequestWorkspace'] = remsValidateWorkspace($workspace);
    return $GLOBALS['remsRequestWorkspace'];
}

function remsRequestWorkspace(): string
{
    // Customers, guests and Super Admin use the original shop. Authentication
    // sets the admin/staff workspace before routed storage is accessed.
    if (!isset($_SESSION['admin']) && !isset($_SESSION['staff'])) return 'shop';
    if (!isset($GLOBALS['remsRequestWorkspace'])) {
        throw new RuntimeException('Shop workspace has not been authenticated.');
    }
    return remsValidateWorkspace($GLOBALS['remsRequestWorkspace']);
}

function remsWorkspaceEmptyState(): array
{
    return [
        'revision' => 0,
        'shop' => [
            'products' => [],
            'records' => [
                'Customers' => [], 'Pets' => [], 'Grooming & Pet Hotel' => [],
                'Reports' => [], 'User Management' => [], 'Product Categories' => []
            ]
        ],
        'requests' => [], 'customerAccounts' => [], 'customerOrders' => [],
        'groomingReservations' => [], 'hotelTestReservations' => [], 'auditLog' => []
    ];
}

function remsWithWorkspaceData(string $workspace, bool $write, callable $operation): array
{
    $database = remsDatabase();
    if (!$database) throw new RuntimeException('MySQL is required for isolated shop workspaces.');
    return withDatabaseState($database, $workspace, $write, 'remsWorkspaceEmptyState',
        static function (array &$data) use ($database, $operation): array {
            // Read original-shop maintenance while holding a shared row lock.
            // Global maintenance cannot be overridden in a tenant snapshot.
            $select = $database->prepare("SELECT payload FROM rems_state WHERE name = ? LOCK IN SHARE MODE");
            $select->execute(['shop']);
            $payload = $select->fetchColumn();
            $select->closeCursor();
            if ($payload === false) throw new RuntimeException('Global maintenance state unavailable.');
            $main = json_decode($payload, true, 512, JSON_THROW_ON_ERROR);
            $data['maintenance'] = $main['maintenance'] ?? [];
            try {
                return $operation($data);
            } finally {
                // Global configuration is never persisted back into this workspace.
                unset($data['maintenance']);
            }
        });
}

function remsVisibleStaffAccounts(array $accounts, array $actor): array
{
    if ($actor['role'] === 'super_admin') return $accounts;
    $workspace = remsValidateWorkspace((string)($actor['workspace'] ?? 'shop'));
    return array_filter($accounts, static fn(array $row): bool => remsStaffWorkspace($row) === $workspace);
}

function remsStaffForSession(string $username): ?array
{
    // Avoid opening nested database transactions during account audit callbacks.
    static $cache = [];
    $key = strtolower($username);
    if (!array_key_exists($key, $cache)) $cache[$key] = staffAccounts()[$key] ?? null;
    return $cache[$key];
}

function remsAllWorkspaceAuditEntries(): array
{
    $account = currentAccount();
    if (!$account || $account['role'] !== 'super_admin') authResponse(403, 'Only the Super Admin can view audit logs.');
    $entries = withMainShopData(false, static fn(array $data): array => $data['auditLog'] ?? []);
    $database = remsDatabase();
    if ($database) {
        $statement = $database->query("SELECT name, payload FROM rems_state WHERE LEFT(name, 5) = 'shop_'");
        while ($row = $statement->fetch(PDO::FETCH_ASSOC)) {
            if (!preg_match('/\Ashop_[a-f0-9]{27}\z/', $row['name'])) continue;
            $data = json_decode($row['payload'], true, 512, JSON_THROW_ON_ERROR);
            foreach ($data['auditLog'] ?? [] as $entry) $entries[] = $entry;
        }
        $statement->closeCursor();
    }
    usort($entries, static fn(array $a, array $b): int => strcmp($a['timestamp'], $b['timestamp']));
    return $entries;
}

<?php
declare(strict_types=1);

// REMS_SUPER_ADMIN_ACCOUNT_STATUS_V1
function remsAdminProfileInput(): array
{
    $profile = [];
    foreach (['first_name' => 'firstName', 'middle_name' => 'middleName', 'last_name' => 'lastName',
        'email' => 'email', 'contact_number' => 'contactNumber'] as $field => $key) {
        $value = $_POST[$field] ?? '';
        if (!is_string($value)) authResponse(422, 'Enter valid personal information.');
        $profile[$key] = trim($value);
    }
    if ($profile['firstName'] === '' || $profile['lastName'] === '' ||
        strlen($profile['firstName']) > 80 || strlen($profile['middleName']) > 80 ||
        strlen($profile['lastName']) > 80 ||
        !preg_match('//u', $profile['firstName'] . $profile['middleName'] . $profile['lastName'])) {
        authResponse(422, 'Enter a valid first and last name.');
    }
    if (strlen($profile['email']) > 254 || !filter_var($profile['email'], FILTER_VALIDATE_EMAIL))
        authResponse(422, 'Enter a valid email address.');
    if (!preg_match('/\A[0-9]{11}\z/', $profile['contactNumber']))
        authResponse(422, 'Contact number must contain 11 digits.');
    return $profile;
}

function remsFindAdminAccount(string $username): ?array
{
    foreach (adminAccountRecords() as $account) {
        if (strcasecmp($account['username'], $username) === 0) return $account;
    }
    return null;
}

function remsAdminSessionEnabled(string $username, string $version): bool
{
    // The first check is before opening any request's write transaction.
    static $cache = [];
    $key = strtolower($username) . ':' . $version;
    if (!array_key_exists($key, $cache)) {
        $row = remsFindAdminAccount($username);
        $cache[$key] = $row !== null && ($row['active'] ?? true) === true &&
            ($row['statusVersion'] ?? 'legacy') === $version;
    }
    return $cache[$key];
}

function remsCustomerStatusSessionEnabled(array $session): bool
{
    static $cache = [];
    $username = strtolower((string)($session['username'] ?? ''));
    $version = (string)($session['statusVersion'] ?? 'legacy');
    if ($username === '') return false;
    $key = $username . ':' . $version;
    if (!array_key_exists($key, $cache)) {
        $result = withShopData(false, static function (array $data) use ($username, $version): array {
            $row = $data['customerAccounts'][$username] ?? null;
            return ['allowed' => is_array($row) && ($row['active'] ?? true) === true &&
                ($row['statusVersion'] ?? 'legacy') === $version];
        });
        $cache[$key] = $result['allowed'];
    }
    return $cache[$key];
}

function remsHandleSuperAdminAccountChange(string $action): never
{
    $actor = currentAccount();
    if (!$actor || $actor['role'] !== 'super_admin') authResponse(403, 'Only the Super Admin can manage these accounts.');
    $username = $_POST['username'] ?? '';
    if (!is_string($username) || !preg_match('/\A[A-Za-z0-9._-]{3,32}\z/', trim($username)))
        authResponse(422, 'Choose a valid username.');
    $username = trim($username);
    $profile = $action === 'edit_admin_profile' ? remsAdminProfileInput() : [];
    $active = null;
    if ($action !== 'edit_admin_profile') {
        $value = $_POST['active'] ?? '';
        if (!in_array($value, ['0', '1'], true)) authResponse(422, 'Choose an account status.');
        $active = $value === '1';
    }

    if ($action === 'set_customer_status') {
        $result = withShopData(true, static function (array &$data) use ($actor, $username, $active): array {
            $key = strtolower($username);
            $row = $data['customerAccounts'][$key] ?? null;
            if (!is_array($row)) return ['found' => false];
            if (($row['active'] ?? true) !== $active) {
                $row['active'] = $active;
                $row['statusVersion'] = bin2hex(random_bytes(16));
                $data['customerAccounts'][$key] = $row;
                recordShopAudit($data, $actor, 'User Management', ($active ? 'Activated ' : 'Deactivated ') . 'customer ' . $username . '.');
                $data['revision']++;
            }
            return ['found' => true];
        });
        if (!$result['found']) authResponse(404, 'Customer account not found.');
        authResponse(200, $active ? 'Customer account activated.' : 'Customer account deactivated.');
    }

    $database = remsDatabase();
    if ($database === null) authResponse(503, 'Start REMS with its MySQL connection.');
    $changed = withDatabaseState($database, 'admin', true, 'fileAdminCredentials',
        static function (?array &$admin) use ($username, $action, $active, $profile): array {
            if ($admin === null) return ['found' => false, 'changed' => false];
            $change = static function (array &$row) use ($action, $active, $profile): bool {
                if ($action === 'edit_admin_profile') {
                    $row = array_replace($row, $profile);
                    return true;
                }
                if (($row['active'] ?? true) === $active) return false;
                $row['active'] = $active;
                // Revokes all earlier sessions, even if the account is reactivated later.
                $row['statusVersion'] = bin2hex(random_bytes(16));
                return true;
            };
            if (strcasecmp($admin['username'], $username) === 0)
                return ['found' => true, 'changed' => $change($admin)];
            foreach ($admin['additional'] ?? [] as $index => $row) {
                if (strcasecmp($row['username'], $username) !== 0) continue;
                $changed = $change($row);
                $admin['additional'][$index] = $row;
                return ['found' => true, 'changed' => $changed];
            }
            return ['found' => false, 'changed' => false];
        });
    if (!$changed['found']) authResponse(404, 'Administrator account not found.');
    if ($changed['changed']) {
        try {
            withShopData(true, static function (array &$data) use ($actor, $action, $username, $active): array {
                $activity = $action === 'edit_admin_profile' ? 'Updated administrator profile ' :
                    ($active ? 'Activated administrator ' : 'Deactivated administrator ');
                recordShopAudit($data, $actor, 'User Management', $activity . $username . '.');
                return [];
            });
        } catch (RuntimeException | JsonException $error) {
            error_log('REMS administrator account audit: ' . $error->getMessage());
        }
    }
    authResponse(200, $action === 'edit_admin_profile' ? 'Admin information updated.' :
        ($active ? 'Admin account activated.' : 'Admin account deactivated.'));
}

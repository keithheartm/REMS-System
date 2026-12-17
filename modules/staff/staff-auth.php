<?php
// Staff credentials and session role resolution.
declare(strict_types=1);

const STAFF_FILE = __DIR__ . '/../../staff.credentials.php';

// Read Staff accounts
function readStaffAccounts($file): array
{
    rewind($file);
    $header = fgets($file);

    if ($header === false && feof($file)) {
        return [];
    }

    if ($header !== ADMIN_FILE_HEADER) {
        throw new RuntimeException('Invalid staff credential file.');
    }

    $accounts = [];

    while (($line = fgets($file)) !== false) {
        $entry = json_decode($line, true, 512, JSON_THROW_ON_ERROR);
        $key = strtolower($entry['username']);

        if (isset($entry['hash'])) {
            $accounts[$key] = $entry;
        } elseif (isset($accounts[$key])) {
            $accounts[$key]['active'] = $entry['active'];
            $accounts[$key]['version'] = $entry['version'];
        }
    }

    return $accounts;
}

// Load Staff accounts
function staffAccounts(): array
{
    $database = remsDatabase();

    if ($database !== null) {
        return withDatabaseState(
            $database,
            'staff',
            false,
            'fileStaffAccounts',
            static fn(array $accounts): array => $accounts
        );
    }

    return fileStaffAccounts();
}

// Local Staff accounts
function fileStaffAccounts(): array
{
    if (!is_file(STAFF_FILE)) {
        return [];
    }

    $file = fopen(STAFF_FILE, 'rb');

    if ($file === false) {
        throw new RuntimeException('Cannot read staff credentials.');
    }

    try {
        if (!flock($file, LOCK_SH)) {
            throw new RuntimeException('Cannot lock staff credentials.');
        }

        return readStaffAccounts($file);

    } finally {
        fclose($file);
    }
}

// Current account and role
function currentAccount(): ?array
{
    if (isset($_SESSION['super_admin'])) {
        return [
            'username' => $_SESSION['super_admin'],
            'role' => 'super_admin'
        ];
    }

    if (isset($_SESSION['admin'])) {
        if (!remsAdminSessionEnabled($_SESSION['admin'], (string)($_SESSION['admin_status_version'] ?? 'legacy'))) {
            unset($_SESSION['admin'], $_SESSION['admin_status_version']);
            return null;
        }
        $workspace = remsSetRequestWorkspace(remsAdminWorkspace($_SESSION['admin']));
        return [
            'username' => $_SESSION['admin'],
            'role' => 'admin',
            'workspace' => $workspace
        ];
    }

    if (isset($_SESSION['customer'])) {
        if (!remsCustomerStatusSessionEnabled($_SESSION['customer'])) {
            unset($_SESSION['customer']);
            return null;
        }
        return $_SESSION['customer'] + [
            'role' => 'customer'
        ];
    }

    if (!isset($_SESSION['staff'])) {
        return null;
    }

    $staff = remsStaffForSession($_SESSION['staff']);

    if (
        $staff &&
        $staff['active'] &&
        $staff['version'] === ($_SESSION['staff_version'] ?? null)
    ) {
        $workspace = remsSetRequestWorkspace(remsStaffWorkspace($staff));
        return [
            'username' => $staff['username'],
            'role' => 'staff',
            'staffRole' => $staff['staffRole'] ?? 'unassigned',
            'workspace' => $workspace
        ];
    }

    unset($_SESSION['staff'], $_SESSION['staff_version']);

    return null;
}

// Staff account list
function staffAccountList(array $accounts): array
{
    ksort($accounts);

    return array_values(array_map(
        static fn(array $account): array => [
            'username' => $account['username'],
            'active' => $account['active'],
            'firstName' => $account['firstName'] ?? '',
            'middleName' => $account['middleName'] ?? '',
            'lastName' => $account['lastName'] ?? '',
            'email' => $account['email'] ?? '',
            'contactNumber' => $account['contactNumber'] ?? '',
            'staffRole' => $account['staffRole'] ?? 'unassigned'
        ],
        $accounts
    ));
}

// Manage Staff accounts
function handleStaffAccountRequest(string $action): never
{
    $account = currentAccount();

    // Admin and Super Admin only
    if (
        !$account ||
        !in_array($account['role'], ['admin', 'super_admin'], true)
    ) {
        authResponse(403, 'Only administrators can manage staff accounts.');
    }

    // Staff list
    if ($action === 'list_staff') {
        authResponse(200, '', [
            'accounts' => staffAccountList(remsVisibleStaffAccounts(staffAccounts(), $account))
        ]);
    }

    $username = $_POST['username'] ?? '';

    if (!is_string($username)) {
        authResponse(422, 'Enter a valid staff username.');
    }

    $username = trim($username);
    $key = strtolower($username);
    $create = $action === 'create_staff';
    $edit = $action === 'edit_staff';
    $password = '';
    $profile = [];

    // Create Staff account
    if ($create) {

        $password = $_POST['password'] ?? '';

        if (
            !is_string($password) ||
            strlen($password) > 72 ||
            str_contains($password, "\0")
        ) {
            authResponse(
                422,
                'Choose a password of at least 12 characters and at most 72 bytes.'
            );
        }
    }

    if ($create || $edit) {

        $profile = [];

        foreach ([
            'first_name' => 'firstName',
            'middle_name' => 'middleName',
            'last_name' => 'lastName',
            'email' => 'email',
            'contact_number' => 'contactNumber',
            'staff_role' => 'staffRole'
        ] as $field => $keyName) {
            $value = $_POST[$field] ?? '';

            if (!is_string($value)) {
                authResponse(422, 'Invalid staff information.');
            }

            $profile[$keyName] = trim($value);
        }

        if (
            $profile['firstName'] === '' ||
            $profile['lastName'] === '' ||
            strlen($profile['firstName']) > 80 ||
            strlen($profile['middleName']) > 80 ||
            strlen($profile['lastName']) > 80
        ) {
            authResponse(422, 'Enter complete staff name.');
        }

        if (
            strlen($profile['email']) > 254 ||
            !filter_var($profile['email'], FILTER_VALIDATE_EMAIL)
        ) {
            authResponse(422, 'Enter a valid email address.');
        }

        if (!preg_match('/^[0-9]{11}$/D', $profile['contactNumber'])) {
            authResponse(422, 'Contact number must contain 11 digits.');
        }

        if (!in_array(
            $profile['staffRole'],
            ['cashier', 'inventory', 'booking'],
            true
        )) {
            authResponse(422, 'Select a valid staff role.');
        }

        if ($create && ($_POST['confirmation'] ?? null) !== $password) {
            authResponse(422, 'Passwords do not match.');
        }

        if ($create) validateNewCredentials($username, $password);

        // Check duplicate username across all roles
        if ($create && remsUsernameInUse($username)) {
            authResponse(409, 'That username is already used.');
        }

    } elseif (!in_array($_POST['active'] ?? '', ['0', '1'], true)) {

        authResponse(422, 'Choose a valid account status.');
    }

    // Staff created by an Admin belong to that Admin's workspace.
    // Super Admin-created staff remain assigned to the original shop.
    $workspace = $account['role'] === 'admin'
        ? remsValidateWorkspace($account['workspace']) : 'shop';

    // Save account changes
    $change = static function (
        array &$accounts
    ) use (
        $key,
        $username,
        $create,
        $edit,
        $password,
        $profile,
        $account,
        $workspace
    ): array {

        $existing = $accounts[$key] ?? null;

        if ($create && $existing) {
            authResponse(409, 'That username is already used.');
        }

        if (!$create && (!$existing || ($account['role'] === 'admin' &&
            remsStaffWorkspace($existing) !== $workspace))) {
            authResponse(404, 'Staff account not found.');
        }

        $entry = [
            'username' => $existing['username'] ?? $username,
            'active' => $edit ? $existing['active'] : ($create || $_POST['active'] === '1'),
            'version' => bin2hex(random_bytes(16)),
        ];

        // Password hashing
        if ($create) {
            $entry = array_replace($entry, $profile);
            $entry['workspace'] = $workspace;
            $entry['hash'] = password_hash(
                $password,
                PASSWORD_DEFAULT
            );
        }

        if ($edit) {
            $entry = array_replace($existing, $entry, $profile);
        }

        $accounts[$key] = array_replace(
            $existing ?? [],
            $entry
        );

        return [$entry, $accounts];
    };

    // Database storage
    $database = remsDatabase();

    [$entry, $accounts] = $database !== null
        ? withDatabaseState(
            $database,
            'staff',
            true,
            'fileStaffAccounts',
            $change
        )
        : changeStaffFile($create, $change);

    // Audit log
    try {

        withShopData(
            true,
            static function (
                array &$data
            ) use (
                $account,
                $entry,
                $create
            ): array {

                $activity = $create
                    ? 'Added staff account ' . $entry['username']
                    : (isset($entry['staffRole']) ? 'Updated staff profile and role: ' . $entry['staffRole'] . ' - ' : 'Updated staff account ') .
                      $entry['username'] .
                      ' to ' .
                      ($entry['active'] ? 'active' : 'disabled');

                recordShopAudit(
                    $data,
                    $account,
                    'User Management',
                    $activity . '.'
                );

                return [];
            }
        );

    } catch (RuntimeException | JsonException $error) {

        error_log(
            'REMS staff account audit: ' .
            $error->getMessage()
        );
    }

    authResponse(
        200,
        $create
            ? 'Staff account created.'
            : (
                $entry['active']
                    ? (isset($entry['staffRole']) ? 'Staff information updated.' : 'Staff account enabled.')
                    : (isset($entry['staffRole']) ? 'Staff information updated.' : 'Staff account disabled.')
            ),
        [
            'accounts' => staffAccountList(remsVisibleStaffAccounts($accounts, $account))
        ]
    );
}

// Update local Staff file
function changeStaffFile(bool $create, callable $change): array
{
    if (!$create && !is_file(STAFF_FILE)) {
        authResponse(404, 'Staff account not found.');
    }

    $file = fopen(
        STAFF_FILE,
        $create ? 'c+b' : 'r+b'
    );

    if ($file === false) {
        throw new RuntimeException('Cannot open staff credentials.');
    }

    try {

        if (!flock($file, LOCK_EX)) {
            throw new RuntimeException('Cannot lock staff credentials.');
        }

        $accounts = readStaffAccounts($file);

        [$entry, $accounts] = $change($accounts);

        fseek($file, 0, SEEK_END);

        $offset = ftell($file);

        if ($offset === false) {
            throw new RuntimeException(
                'Cannot locate end of staff credentials.'
            );
        }

        $line = ($offset === 0 ? ADMIN_FILE_HEADER : '') .
            json_encode($entry, JSON_THROW_ON_ERROR) .
            "\n";

        if (
            fwrite($file, $line) !== strlen($line) ||
            !fflush($file)
        ) {
            ftruncate($file, $offset);

            throw new RuntimeException(
                'Cannot save staff credentials.'
            );
        }

        return [$entry, $accounts];

    } finally {
        fclose($file);
    }
}

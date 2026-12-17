<?php
declare(strict_types=1);

// REMS customer-only account security. Credentials and OTPs never appear in portal responses.
function remsCustomerSecurityView(array $account): array
{
    return [
        'username' => (string)($account['username'] ?? ''),
        'email' => (string)($account['email'] ?? ''),
        'emailVerified' => ($account['emailVerified'] ?? false) === true,
        'passwordUpdatedAt' => $account['passwordUpdatedAt'] ?? null,
    ];
}

function remsCustomerAuthVersion(array $account): int
{
    return max(0, (int)($account['authVersion'] ?? 0));
}

function remsCustomerClearSession(): void
{
    $_SESSION = [];
    if (!session_regenerate_id(true)) throw new RuntimeException('Unable to renew session.');
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
}

// Called at index.php before rendering or processing POST, only for a customer session.
function remsEnsureCustomerSession(): void
{
    if (!isset($_SESSION['customer'])) return;
    try {
        $session = $_SESSION['customer'];
        $valid = is_array($session) && withShopData(false, static function (array $data) use ($session): array {
            $key = strtolower((string)($session['username'] ?? ''));
            $row = $data['customerAccounts'][$key] ?? null;
            return ['valid' => is_array($row) && remsCustomerAuthVersion($row) === remsCustomerAuthVersion($session)];
        })['valid'];
        if (!$valid) remsCustomerClearSession();
    } catch (RuntimeException | JsonException $error) {
        error_log('REMS customer session validation failed.');
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') authResponse(503, 'Your account is temporarily unavailable.');
        http_response_code(503);
        exit('Your account is temporarily unavailable.');
    }
}

function remsCustomerEmailValue(mixed $value): ?string
{
    if (!is_string($value) || strlen($value) > 150) return null;
    $value = strtolower(trim($value));
    return filter_var($value, FILTER_VALIDATE_EMAIL) ? $value : null;
}

function remsCustomerPasswordValue(mixed $value): bool
{
    return is_string($value) && $value !== '' && strlen($value) <= 72 && !str_contains($value, "\0");
}

function remsCustomerNewPassword(mixed $password, mixed $confirmation): string
{
    if (!remsCustomerPasswordValue($password) || trim($password) === '' || preg_match_all('/./us', $password) < 12) {
        authResponse(422, 'Choose a password with at least 12 characters and at most 72 bytes.');
    }
    if (!is_string($confirmation) || $password !== $confirmation) authResponse(422, 'The passwords do not match.');
    return $password;
}

// Call under the shop write lock. Errors are returned so failed-attempt counters commit.
function remsCustomerCheckPassword(array &$row, mixed $password, int $now): array
{
    $attempt = $row['securityPasswordAttempts'] ?? [];
    if (($attempt['lockedUntil'] ?? 0) > $now) return ['status' => 429, 'message' => 'Too many attempts. Try again in five minutes.'];
    if (($attempt['until'] ?? 0) <= $now) $attempt = ['count' => 0, 'until' => $now + 300, 'lockedUntil' => 0];
    if (!remsCustomerPasswordValue($password) || !password_verify($password, (string)($row['hash'] ?? ''))) {
        $attempt['count'] = (int)($attempt['count'] ?? 0) + 1;
        if ($attempt['count'] >= 5) $attempt['lockedUntil'] = $now + 300;
        $row['securityPasswordAttempts'] = $attempt;
        return ['status' => 403, 'message' => 'The current password is incorrect.'];
    }
    unset($row['securityPasswordAttempts']);
    return ['status' => 200];
}

// Existing customer record names are legacy pet ownership keys. Never rename them automatically.
function remsSyncCustomerContact(array &$data, string $username, array $fields): void
{
    if (!is_array($data['shop']['records']['Customers'] ?? null)) return;
    $id = 'CUST-WEB-' . strtolower($username);
    foreach ($data['shop']['records']['Customers'] as &$row) {
        if (($row[8] ?? '') !== $id) continue;
        if (isset($fields['phone'])) $row[1] = $fields['phone'];
        if (isset($fields['address'])) $row[3] = $fields['address'];
        if (isset($fields['email'])) {
            $duplicate = false;
            foreach ($data['shop']['records']['Customers'] as $other) {
                if (($other[8] ?? '') !== $id && strcasecmp((string)($other[2] ?? ''), $fields['email']) === 0) $duplicate = true;
            }
            // Keep duplicate manual customer records untouched.
            $row[2] = $duplicate ? '' : $fields['email'];
        }
        break;
    }
    unset($row);
}

function remsCustomerEmailAvailable(array $data, string $key, string $email): bool
{
    foreach ($data['customerAccounts'] ?? [] as $otherKey => $other) {
        if (strtolower((string)$otherKey) !== $key && strcasecmp((string)($other['email'] ?? ''),$email) === 0) return false;
    }
    return true;
}

function remsCustomerInstallPassword(array &$data, string $key, string $password, string $event): void
{
    $row = &$data['customerAccounts'][$key];
    $hash = password_hash($password, PASSWORD_DEFAULT);
    $row['hash'] = $hash;
    $row['authVersion'] = remsCustomerAuthVersion($row) + 1;
    $row['passwordUpdatedAt'] = gmdate('c');
    $row['updatedAt'] = gmdate('c');
    unset($row['securityPasswordAttempts']);
    $data['revision']++;
    recordShopAudit($data, ['username' => $row['username'], 'role' => 'customer'], 'Authentication', $event);
}

function remsCustomerSecurityOtp(array $binding, string $purpose, string $code, int $now): array
{
    return $binding + ['purpose' => $purpose, 'codeHash' => password_hash($code,PASSWORD_DEFAULT), 'expires' => $now + 300, 'attempts' => 0];
}

function remsCustomerCheckOtp(string $purpose, mixed $code, int $now): array
{
    $otp = $_SESSION['remsCustomerSecurityOtp'] ?? null;
    if (!is_array($otp) || ($otp['purpose'] ?? '') !== $purpose || ($otp['expires'] ?? 0) <= $now || ($otp['attempts'] ?? 0) >= 5) {
        unset($_SESSION['remsCustomerSecurityOtp']);
        authResponse(422, 'Request a new verification code.');
    }
    $_SESSION['remsCustomerSecurityOtp']['attempts']++;
    if (!is_string($code) || !preg_match('/\A[0-9]{6}\z/', $code) || !password_verify($code, $otp['codeHash'])) {
        authResponse(422, 'Invalid or expired verification code.');
    }
    return $otp;
}

function remsCustomerSecuritySend(string $email, string $purpose, string $code): bool
{
    $title = $purpose === 'recovery' ? 'REMS Password Recovery' : 'REMS Account Email Verification';
    try {
        return remsSendEmail($email,$title,"Your REMS verification code is: $code\n\nThis code expires in 5 minutes. Do not share it. If you did not request this, ignore this email.");
    } catch (Throwable $error) {
        error_log('REMS account email delivery failed.');
        return false;
    }
}

function remsCustomerSecurityResult(array $result): void
{
    if (($result['status'] ?? 500) !== 200) authResponse((int)($result['status'] ?? 500), (string)($result['message'] ?? 'Unable to complete the request.'));
}

function remsHandleCustomerSecurity(string $operation, array $account): never
{
    $key = strtolower($account['username']);
    $now = time();
    if ($operation === 'security_read') {
        $result = withShopData(false, static function (array $data) use ($key): array {
            $row = $data['customerAccounts'][$key] ?? null;
            return is_array($row) ? ['profile' => remsCustomerSecurityView($row)] : [];
        });
        if (!$result) authResponse(404, 'Customer account not found.');
        authResponse(200, '', $result);
    }

    if ($operation === 'password_change') {
        $password = remsCustomerNewPassword($_POST['new_password'] ?? null, $_POST['confirmation'] ?? null);
        $current = $_POST['current_password'] ?? null;
        $result = withShopData(true, static function (array &$data) use ($key,$password,$current,$now): array {
            if (!isset($data['customerAccounts'][$key])) return ['status' => 404, 'message' => 'Account not found.'];
            $row = &$data['customerAccounts'][$key];
            $result = remsCustomerCheckPassword($row,$current,$now);
            if ($result['status'] !== 200) return $result;
            if (password_verify($password,$row['hash'])) return ['status' => 422, 'message' => 'Choose a different password.'];
            remsCustomerInstallPassword($data,$key,$password,'Customer changed password.');
            return ['status' => 200];
        });
        remsCustomerSecurityResult($result);
        remsCustomerClearSession();
        authResponse(200, 'Password changed. Sign in again with your new password.', ['signInAgain' => true]);
    }

    if ($operation === 'email_request') {
        $email = remsCustomerEmailValue($_POST['email'] ?? null);
        $current = $_POST['current_password'] ?? null;
        if ($email === null) authResponse(422,'Enter a valid email address.');
        $result = withShopData(true, static function (array &$data) use ($key,$email,$current,$now): array {
            if (!isset($data['customerAccounts'][$key])) return ['status' => 404, 'message' => 'Account not found.'];
            $row = &$data['customerAccounts'][$key];
            $result = remsCustomerCheckPassword($row,$current,$now);
            if ($result['status'] !== 200) return $result;
            if (!remsCustomerEmailAvailable($data,$key,$email)) return ['status' => 409, 'message' => 'That email is already registered.'];
            if (($row['emailVerified'] ?? false) === true && strcasecmp($row['email'],$email) === 0) return ['status' => 409, 'message' => 'This email is already verified.'];
            if (!function_exists('remsReserveOtpRate') || !remsReserveOtpRate($data,$key,$email,$now)['allowed']) return ['status' => 429, 'message' => 'Please wait before requesting another code.'];
            return ['status' => 200, 'binding' => ['username' => $key, 'email' => $email, 'previousEmail' => (string)$row['email'], 'version' => remsCustomerAuthVersion($row)]];
        });
        remsCustomerSecurityResult($result);
        unset($_SESSION['remsCustomerSecurityOtp']);
        $code = (string)random_int(100000,999999);
        if (!remsCustomerSecuritySend($email,'email',$code)) authResponse(503,'The verification email could not be sent. Try again later.');
        $_SESSION['remsCustomerSecurityOtp'] = remsCustomerSecurityOtp($result['binding'],'email',$code,time());
        authResponse(200,'Verification code sent. Check your inbox or Spam.');
    }

    if ($operation === 'email_confirm') {
        $otp = remsCustomerCheckOtp('email',$_POST['code'] ?? null,$now);
        $current = $_POST['current_password'] ?? null;
        if ($otp['username'] !== $key || remsCustomerEmailValue($_POST['email'] ?? null) !== $otp['email']) authResponse(422,'Request a code for this email.');
        $result = withShopData(true, static function (array &$data) use ($key,$otp,$current,$now): array {
            if (!isset($data['customerAccounts'][$key])) return ['status' => 404, 'message' => 'Account not found.'];
            $row = &$data['customerAccounts'][$key];
            if (remsCustomerAuthVersion($row) !== $otp['version'] || $row['email'] !== $otp['previousEmail']) return ['status' => 409, 'message' => 'Account changed. Request a new code.'];
            $result = remsCustomerCheckPassword($row,$current,$now);
            if ($result['status'] !== 200) return $result;
            if (!remsCustomerEmailAvailable($data,$key,$otp['email'])) return ['status' => 409, 'message' => 'That email is already registered.'];
            $row['email'] = $otp['email'];
            $row['emailVerified'] = true;
            $row['emailVerifiedAt'] = gmdate('c');
            $row['updatedAt'] = gmdate('c');
            remsSyncCustomerContact($data,$key,['email' => $row['email']]);
            $data['revision']++;
            recordShopAudit($data,['username' => $row['username'], 'role' => 'customer'],'Authentication','Customer verified account email.');
            return ['status' => 200, 'profile' => remsCustomerSecurityView($row)];
        });
        remsCustomerSecurityResult($result);
        unset($_SESSION['remsCustomerSecurityOtp']);
        authResponse(200,'Email verified successfully. You can now use it for password recovery.',['profile' => $result['profile']]);
    }
    authResponse(422, 'Unknown account operation.');
}

function remsHandleCustomerRecovery(string $operation): never
{
    if (isset($_SESSION['customer']) || isset($_SESSION['admin']) || isset($_SESSION['staff']) || isset($_SESSION['super_admin'])) authResponse(403,'Sign out first.');
    $key = strtolower(trim(is_string($_POST['username'] ?? null) ? $_POST['username'] : ''));
    $email = remsCustomerEmailValue($_POST['email'] ?? null);
    if (!preg_match('/\A[A-Za-z0-9._-]{3,32}\z/',$key) || $email === null) authResponse(422,'Enter a valid username and email address.');
    $now = time();

    if ($operation === 'recovery_request') {
        $result = withShopData(true,static function (array &$data) use ($key,$email,$now): array {
            // Rate-count matching and non-matching requests alike. Never disclose account existence.
            if (!function_exists('remsReserveOtpRate') || !remsReserveOtpRate($data,$key,$email,$now)['allowed']) return ['status' => 429];
            $row = $data['customerAccounts'][$key] ?? null;
            if (!is_array($row) || ($row['emailVerified'] ?? false) !== true || strcasecmp((string)$row['email'],$email) !== 0) return ['status' => 200];
            return ['status' => 200, 'binding' => ['username' => $key, 'email' => $email, 'version' => remsCustomerAuthVersion($row)]];
        });
        if ($result['status'] !== 200) authResponse(429,'Please wait before requesting another code.');
        unset($_SESSION['remsCustomerSecurityOtp']);
        if (isset($result['binding'])) {
            $code = (string)random_int(100000,999999);
            if (remsCustomerSecuritySend($email,'recovery',$code)) $_SESSION['remsCustomerSecurityOtp'] = remsCustomerSecurityOtp($result['binding'],'recovery',$code,time());
        }
        authResponse(200,'If these details match a verified customer account, a recovery code can arrive in your email. Check your inbox or Spam.');
    }

    if ($operation === 'recovery_confirm') {
        $password = remsCustomerNewPassword($_POST['new_password'] ?? null,$_POST['confirmation'] ?? null);
        $otp = remsCustomerCheckOtp('recovery',$_POST['code'] ?? null,$now);
        if ($otp['username'] !== $key || $otp['email'] !== $email) authResponse(422,'Request a new verification code.');
        $result = withShopData(true,static function (array &$data) use ($key,$email,$otp,$password): array {
            $row = $data['customerAccounts'][$key] ?? null;
            if (!is_array($row) || ($row['emailVerified'] ?? false) !== true || strcasecmp((string)$row['email'],$email) !== 0 || remsCustomerAuthVersion($row) !== $otp['version']) return ['status' => 422, 'message' => 'Request a new verification code.'];
            if (password_verify($password,$row['hash'])) return ['status' => 422, 'message' => 'Choose a different password.'];
            remsCustomerInstallPassword($data,$key,$password,'Customer recovered password.');
            return ['status' => 200];
        });
        remsCustomerSecurityResult($result);
        remsCustomerClearSession();
        authResponse(200,'Password reset successfully. Sign in with your new password.',['signInAgain' => true]);
    }
    authResponse(422,'Unknown recovery operation.');
}

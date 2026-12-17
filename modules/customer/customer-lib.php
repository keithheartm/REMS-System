<?php
// Customer portal endpoints
declare(strict_types=1);

require_once __DIR__ . '/../../services/notifications/customer-email.php';
require_once __DIR__ . '/../../services/notifications/sms.php';
require_once __DIR__ . '/account-security.php';

const CUSTOMER_SLOTS = ['09:00', '10:00', '11:00', '13:00', '14:00'];
const DAILY_BOOKING_LIMIT = 5;
const APPOINTMENTS = 'Grooming & Pet Hotel';
const CUSTOMER_PET_SPECIES = ['Dog', 'Cat', 'Bird', 'Rabbit'];

// Manila time
function manilaNow(): DateTimeImmutable
{
    return new DateTimeImmutable('now', new DateTimeZone('Asia/Manila'));
}

// Booking count
function bookingCounts(array $appointments): array
{
    $days = [];

    foreach ($appointments as $row) {
        if (($row[1] ?? '') === 'Pet Hotel Check-in') continue;
        if (!isset($row[2], $row[3]) || in_array($row[4] ?? '', ['Cancelled', 'Rejected', 'Request expired', 'Cancelled - No-show'], true)) continue;

        $date = $row[2];
        $time = $row[3];

        $days[$date]['total'] = ($days[$date]['total'] ?? 0) + 1;
        $days[$date]['slots'][$time] = ($days[$date]['slots'][$time] ?? 0) + 1;
    }

    return $days;
}

// Check appointment changes
function checkAppointmentChanges(array $old, array $new, array $data = []): void
{
    $managed = static function (array $rows): array {
        $result = [];

        foreach ($rows as $row) {
            if (!empty($row[7])) $result[$row[6]] = array_slice($row, 1);
        }

        ksort($result);
        return $result;
    };

    if ($managed($old) !== $managed($new)) {
        authResponse(409, 'Use the appointment actions to update online bookings.');
    }

    // Protect hotel stays from legacy manual schedule edits
    $manualHotel = static function (array $rows): array {
        $result = [];
        foreach ($rows as $row) {
            if (($row[1] ?? '') === 'Pet Hotel Check-in' && empty($row[7])) {
                $result[] = json_encode(array_slice($row, 1), JSON_THROW_ON_ERROR);
            }
        }
        sort($result);
        return $result;
    };
    if ($manualHotel($old) !== $manualHotel($new)) {
        authResponse(409, 'Manual Pet Hotel changes are unavailable until hotel management is updated.');
    }

    $before = remsGroomingScheduleCounts($data, $old);

    foreach (remsGroomingScheduleCounts($data, $new) as $date => $day) {

        if ($day['total'] > max(DAILY_BOOKING_LIMIT, $before[$date]['total'] ?? 0)) {
            authResponse(409, 'That day already has five appointments. Choose another date.');
        }

        foreach ($day['slots'] as $time => $count) {
            if ($count > max(1, $before[$date]['slots'][$time] ?? 0)) {
                authResponse(409, 'That time is already booked. Choose another time.');
            }
        }
    }
}

// Customer identity
function customerIdentity(array &$data, string $username): array
{
    $key = strtolower($username);
    $account = $data['customerAccounts'][$key];
    $records = &$data['shop']['records']['Customers'];
    $id = 'CUST-WEB-' . $key;
    $email = $account['email'];

    foreach ($records as $row) {
        if (($row[8] ?? null) === $id) return $row;

        if ($account['email'] !== '' && strcasecmp($row[2] ?? '', $account['email']) === 0) {
            $email = '';
        }
    }

    $name = $account['name'];

    $names = array_map(
        static fn(array $row): string => strtolower($row[0]),
        $records
    );

    if (in_array(strtolower($name), $names, true)) {
        $name .= ' (' . $username . ')';
    }

    if (in_array(strtolower($name), $names, true)) {
        authResponse(409, 'Ask the shop to resolve this duplicate customer name.');
    }

    $row = [
        $name,
        $account['phone'] ?? '',
        $email,
        $account['address'] ?? '',
        'Active',
        0,
        '',
        manilaNow()->format('Y-m-d'),
        $id
    ];

    array_unshift($records, $row);

    return $row;
}

// Product label
function customerProductLabel(array $product): string
{
    $unit = $product[8]['unit'] ?? '';

    return $unit === ''
        ? $product[0]
        : $product[0] . ' · ' . $unit;
}

// Check pet registration
function customerPetRegistered(array $pet): bool
{
    return ($pet[3] ?? '') !== '' &&
           ($pet[5] ?? '') !== '' &&
           ($pet[6] ?? '') !== '';
}

// Customer portal
require_once __DIR__ . '/../shared/backend/grooming-pricing.php';
require_once __DIR__ . '/../shared/backend/grooming-payment.php';
require_once __DIR__ . '/../shared/backend/hotel-quotation.php';

function customerPortal(array $data, string $username, bool $includePetPhotos = false): array
{
    $shop = $data['shop'];
    $now = manilaNow();
    $base = $now->setTime(0, 0);

    $appointments = $shop['records'][APPOINTMENTS] ?? [];

    $bookings = array_values(array_filter(
        $appointments,
        static fn(array $row): bool => ($row[7] ?? '') === $username
    ));

    $counts = remsGroomingScheduleCounts(
        $data,
        $appointments
    );
    $days = [];

    for ($i = 0; $i < 60; $i++) {

        $date = $base->modify('+' . $i . ' days')->format('Y-m-d');

        $day = $counts[$date] ?? [
            'total' => 0,
            'slots' => []
        ];

        $full = $day['total'] >= DAILY_BOOKING_LIMIT;

        $days[] = [
            'date' => $date,
            'remaining' => max(0, DAILY_BOOKING_LIMIT - $day['total']),
            'slots' => array_map(
                static fn(string $time): array => [
                    'time' => $time,
                    'available' => !$full &&
                        !isset($day['slots'][$time]) &&
                        ($date . ' ' . $time) > $now->format('Y-m-d H:i'),
                ],
                CUSTOMER_SLOTS
            ),
        ];
    }

    // Separate hotel availability by night
    $hotelCapacity = 10;
    $hotelDays = [];
    for ($i = 0; $i < 60; $i++) {
        $date = $base->modify('+' . $i . ' days')->format('Y-m-d');
        $remaining = remsHotelTestAvailability($data, $appointments, $date, $now);
        $hotelDays[] = [
            'date' => $date,
            'remaining' => $remaining,
            'slots' => array_map(
                static fn(string $time): array => [
                    'time' => $time,
                    'available' => $remaining > 0 && ($date . ' ' . $time) > $now->format('Y-m-d H:i')
                ],
                CUSTOMER_SLOTS
            )
        ];
    }

    $owner = null;

    foreach ($shop['records']['Customers'] ?? [] as $row) {
        if (($row[8] ?? '') === 'CUST-WEB-' . strtolower($username)) {
            $owner = $row[0];
        }
    }

    return [
        'ready' => $shop !== null,

        'ownerEmail' => $data['customerAccounts'][strtolower($username)]['email'] ?? '',
        'pausedModules' => pausedModules(
            maintenanceSettings($data)
        ),

        'products' => array_map(
            static fn(array $row): array => [
                'id' => $row[6],
                'name' => customerProductLabel($row),
                'productName' => $row[0],
                'unit' => $row[8]['unit'] ?? '',
                'category' => $row[1],
                'price' => $row[2],
                'stock' => $row[3],
                'expiryDate' => $row[8]['expiryDate'] ?? '',
                'icon' => $row[4] ?? '🐾',
                'photo' => $row[5] ?? '',
            ],
            $shop['products'] ?? []
        ),

        'days' => $days,
        'hotelCapacity' => $hotelCapacity,
        'hotelTestRates' => ['Small' => 30000, 'Medium' => 40000, 'Large' => 50000],
        'groomingCatalog' => remsGroomingCatalog(),
        'groomingReservations' => remsCustomerGroomingReservations($data,$username),
        'hotelDays' => $hotelDays,
        'hotelReservations' => remsCustomerHotelReservations($data, $username, $now),
        'hotelMaxCheckoutDate' => $base->modify('+60 days')->format('Y-m-d'),

        'pets' => array_map(
            static fn(array $row): array => [
                'name' => $row[0],
                'species' => $row[2],
                'breed' => $row[3] ?? '',
                'marking' => $row[6] ?? '',
                'size' => match ($data['customerAccounts'][strtolower($username)]['petSizes'][strtolower($row[0])] ?? '') {
                    'Extra Small' => 'Small', 'Extra Large' => 'Large', default => $data['customerAccounts'][strtolower($username)]['petSizes'][strtolower($row[0])] ?? ''
                },
                'weightKg' => $data['customerAccounts'][strtolower($username)]['petWeights'][strtolower($row[0])] ?? null,
                ...array_intersect_key($data['customerAccounts'][strtolower($username)]['petDetails'][strtolower($row[0])] ?? [], array_flip(['gender', 'birthday', 'estimatedAgeMonths', 'ageReferenceDate'])),
                'photo' => $includePetPhotos ? ($row[5] ?? '') : '',
            ],
            array_values(array_filter(
                $shop['records']['Pets'] ?? [],
                static fn(array $row): bool =>
                    $owner !== null && $row[1] === $owner
            ))
        ),

        'bookings' => $bookings,

        'bookingNotices' => customerBookingNotices(
            $bookings,
            $now,
            $data['customerAccounts'][strtolower($username)]['readBookingNotices'] ?? []
        ),

        'orders' => array_map(
            'displayPickupOrder',
            array_values(array_filter(
                $data['customerOrders'],
                static fn(array $row): bool => $row['username'] === $username
            ))
        ),
    ];
}

// Verify Customer login
function verifyCustomer(string $username, string $password): ?array
{
    return withMainShopData(
        false,
        static function (array $data) use ($username, $password): array {

            $account = $data['customerAccounts'][strtolower($username)] ?? null;

            if (!$account || ($account['active'] ?? true) !== true || !password_verify($password, $account['hash'])) {
                return [];
            }

            return [
                'username' => $account['username'],
                'name' => $account['name'],
                'authVersion' => remsCustomerAuthVersion($account),
                'statusVersion' => $account['statusVersion'] ?? 'legacy'
            ];
        }
    ) ?: null;
}

// Customer registration
function remsSendSignupOtp(): never
{
    if (isset($_SESSION['customer']) ||
        isset($_SESSION['super_admin']) ||
        isset($_SESSION['admin']) ||
        isset($_SESSION['staff'])) {
        authResponse(403, 'Sign out before creating an account.');
    }

    $username = $_POST['username'] ?? '';
    $email = $_POST['email'] ?? '';

    if (!is_string($username) ||
        !preg_match('/\A[A-Za-z0-9._-]{3,32}\z/', trim($username))) {
        authResponse(422, 'Enter a valid username first.');
    }

    if (!is_string($email) || strlen($email) > 150 ||
        !filter_var(trim($email), FILTER_VALIDATE_EMAIL)) {
        authResponse(422, 'Enter a valid email address.');
    }

    $username = strtolower(trim($username));
    $email = strtolower(trim($email));
    $now = time();

    $rate = withShopData(
        true,
        static function (array &$data) use ($username, $email, $now): array {
            return remsReserveOtpRate($data, $username, $email, $now);
        }
    );

    if (!$rate['allowed']) {
        authResponse(429, 'Please wait before requesting another code.');
    }

    unset($_SESSION['remsSignupOtp']);

    $code = (string) random_int(100000, 999999);

    $sent = remsSendEmail(
        $email,
        'REMS Account Verification Code',
        "Your REMS account verification code is: $code\n\n" .
        "This code expires in 5 minutes. Do not share it.\n\n" .
        "If you did not request this code, ignore this email."
    );

    if (!$sent) {
        authResponse(503, 'Unable to send the verification code. Try again later.');
    }

    $_SESSION['remsSignupOtp'] = [
        'username' => $username,
        'email' => $email,
        'hash' => password_hash($code, PASSWORD_DEFAULT),
        'expires' => time() + 300,
        'attempts' => 0
    ];

    authResponse(200, 'Verification code sent. Check your inbox or Spam.');
}

function remsValidateSignupOtp(string $username, string $email): void
{
    $otp = $_SESSION['remsSignupOtp'] ?? null;
    $code = $_POST['signup_otp'] ?? '';

    if (!is_array($otp) ||
        $otp['username'] !== strtolower(trim($username)) ||
        $otp['email'] !== strtolower(trim($email)) ||
        $otp['expires'] <= time() ||
        $otp['attempts'] >= 5) {
        authResponse(422, 'Request a new email verification code.');
    }

    $_SESSION['remsSignupOtp']['attempts']++;

    if (!is_string($code) ||
        !preg_match('/\A[0-9]{6}\z/', $code) ||
        !password_verify($code, $otp['hash'])) {
        authResponse(422, 'Incorrect verification code.');
    }
    // Consume a successful code before creating any account. It cannot be replayed.
    unset($_SESSION['remsSignupOtp']);
}

// REMS_SIGNUP_EMAIL_VERIFICATION_V2
function handleCustomerSignup(): never
{
    if (isset($_SESSION['customer']) || isset($_SESSION['super_admin']) ||
        isset($_SESSION['admin']) || isset($_SESSION['staff'])) {
        authResponse(403, 'Sign out before creating an account.');
    }
    $username = $_POST['username'] ?? '';
    $password = $_POST['password'] ?? '';

    if (!is_string($username) || !is_string($password) || strlen($password) > 72 || str_contains($password, "\0")) {
        authResponse(422, 'Enter a valid username and password.');
    }

    $username = trim($username);
    $key = strtolower($username);

    $firstName = $_POST['first_name'] ?? '';
    $middleName = $_POST['middle_name'] ?? '';
    $lastName = $_POST['last_name'] ?? '';
    $phone = $_POST['phone'] ?? '';
    $address = $_POST['address'] ?? '';

    foreach ([$firstName, $middleName, $lastName, $phone, $address] as $field) {
        if (!is_string($field)) {
            authResponse(422, 'Enter valid customer information.');
        }
    }

    $firstName = trim($firstName);
    $middleName = trim($middleName);
    $lastName = trim($lastName);
    $phone = preg_replace('/[\s-]+/', '', trim($phone));
    $address = trim($address);

    if ($firstName === '' || $lastName === '' ||
        strlen($firstName) > 50 ||
        strlen($middleName) > 50 ||
        strlen($lastName) > 50) {
        authResponse(422, 'Enter a valid first and last name.');
    }

    if (!preg_match('/\A0(9[0-9]{9})\z/', $phone, $phoneParts)) {
        authResponse(422, 'Enter a valid 11-digit mobile number starting with 09.');
    }

    $phone = '+63' . $phoneParts[1];

    if ($address === '' || strlen($address) > 255) {
        authResponse(422, 'Enter your complete address.');
    }

    $name = implode(' ', array_filter(
        [$firstName, $middleName, $lastName],
        static fn(string $part): bool => $part !== ''
    ));

    $confirmation = $_POST['confirmation'] ?? '';

    if (!is_string($confirmation) || $password !== $confirmation) {
        authResponse(422, 'Passwords do not match.');
    }
    $email = $_POST['email'] ?? '';

    validateNewCredentials($username, $password);

    if (!is_string($name) || trim($name) === '' || strlen($name) > 100 ||
        !is_string($email) || strlen($email) > 150 || !filter_var(trim($email), FILTER_VALIDATE_EMAIL)) {

        authResponse(422, 'Enter your name and a valid email address.');
    }

    $confirmEmail = $_POST['confirm_email'] ?? '';

    if (!is_string($confirmEmail) ||
        strcasecmp(trim($email), trim($confirmEmail)) !== 0) {
        authResponse(422, 'Email addresses do not match.');
    }

    foreach (['agree_ownership', 'agree_privacy', 'agree_terms'] as $agreement) {
        if (($_POST[$agreement] ?? '') !== '1') {
            authResponse(422, 'Please accept all required declarations and agreements.');
        }
    }

    // Check duplicate username across all roles
    if (remsUsernameInUse($username)) {
        authResponse(409, 'That username is already used.');
    }

    // Required on the server even if a client bypasses the registration form.
    remsValidateSignupOtp($username, $email);

    $account = withShopData(
        true,
        static function (array &$data) use ($key, $username, $password, $name, $email, $firstName, $middleName, $lastName, $phone, $address): array {

            if (isset($data['customerAccounts'][$key])) {
                authResponse(409, 'That customer username is already in use.');
            }

            foreach ($data['customerAccounts'] as $existing) {
                if (strcasecmp($existing['email'], trim($email)) === 0) {
                    authResponse(409, 'That customer email is already registered.');
                }
            }

            // Save Customer account
            $data['customerAccounts'][$key] = [
                'username' => $username,
                'name' => trim($name),
                'email' => trim($email),
                'emailVerified' => true,
                'emailVerifiedAt' => gmdate('c'),
                'agreements' => [
                    'ownership' => true,
                    'privacy' => true,
                    'terms' => true,
                    'version' => '1.0-draft',
                    'acceptedAt' => gmdate('c')
                ],
                'firstName' => $firstName,
                'middleName' => $middleName,
                'lastName' => $lastName,
                'phone' => $phone,
                'address' => $address,
                'hash' => password_hash($password, PASSWORD_DEFAULT),
                'authVersion' => 0,
                'created' => gmdate('c'),
            ];

            if ($data['shop'] !== null) {
                customerIdentity($data, $username);
                $data['revision']++;
            }

            return [
                'username' => $username,
                'name' => trim($name),
                'authVersion' => 0
            ];
        }
    );

    if (!session_regenerate_id(true)) {
        throw new RuntimeException('Cannot rotate customer session.');
    }

    $_SESSION = [
        'customer' => $account,
        'csrf' => bin2hex(random_bytes(32))
    ];

    authResponse(200);
}

// Pet registration
function registerCustomerPet(array &$data, string $username, ?array &$mail = null): string
{
    $input = shopInput('pet', 460_000);

    $ownerEmail = remsRegisteredAccountEmail($data, $username, '');
    if ($ownerEmail === null) authResponse(403, 'Your account must have a valid email address.');
    $weight = $input['weightKg'] ?? null;

    if ((!is_int($weight) && !is_float($weight)) ||
        !is_finite((float) $weight) ||
        $weight < 0.01 || $weight > 150) {
        authResponse(422, 'Enter a valid estimated weight in kilograms.');
    }

    $input['weightKg'] = round((float) $weight, 2);

    $limits = ['Dog' => [10, 25], 'Cat' => [4, 6], 'Bird' => [0.1, 0.5], 'Rabbit' => [2, 4]];
    $species = $input['species'] ?? '';
    if (!is_string($species) || !isset($limits[$species])) authResponse(422, 'Choose a valid species.');
    $rank = count(array_filter($limits[$species], static fn($limit) => $input['weightKg'] > $limit));
    $input['size'] = ['Small', 'Medium', 'Large'][$rank];
    $gender = $input['gender'] ?? '';
    if (!in_array($gender, ['Male', 'Female'], true)) authResponse(422, 'Choose a valid gender.');
    $birthday = $input['birthday'] ?? null;
    $estimated = $input['estimatedAgeMonths'] ?? null;
    $today = manilaNow()->format('Y-m-d');
    if ($birthday !== null) {
        $date = is_string($birthday) ? DateTimeImmutable::createFromFormat('!Y-m-d', $birthday) : false;
        if (!$date || $date->format('Y-m-d') !== $birthday || $birthday > $today || $estimated !== null) authResponse(422, 'Enter a valid birthday.');
    } elseif (!is_int($estimated) || $estimated < 0 || $estimated > 1200) {
        authResponse(422, 'Enter an estimated age in whole months.');
    }
    $details = ['gender' => $gender, 'birthday' => $birthday, 'estimatedAgeMonths' => $estimated, 'ageReferenceDate' => $birthday === null ? $today : null];

    foreach (['name', 'breed', 'marking'] as $field) {
        $value = $input[$field] ?? '';

        if (!is_string($value) || !preg_match('/\A.{1,100}\z/us', trim($value))) {
            authResponse(422, 'Enter a pet name, breed, and marking of up to 100 characters each.');
        }

        $input[$field] = trim($value);
    }

    if (!in_array($input['species'] ?? '', CUSTOMER_PET_SPECIES, true)) {
        authResponse(422, 'Choose a valid species.');
    }

    $editName = $input['editName'] ?? null;
    $editIndex = null;
    if ($editName !== null) {
        if (!is_string($editName) || $editName === '') authResponse(422, 'Choose a valid pet.');
        $owner = customerIdentity($data, $username)[0];
        foreach ($data['shop']['records']['Pets'] as $i => $row) {
            if ($row[1] === $owner && $row[0] === $editName) {
                $editIndex = $i;
                break;
            }
        }
        if ($editIndex === null) authResponse(404, 'Pet not found in your account.');
        if ($input['name'] !== $editName) authResponse(422, 'Pet names cannot be changed online. Contact the shop.');
    }
    $photo = $input['photo'] ?? '';
    if ($editIndex !== null && $photo === '') {
        $photo = $data['shop']['records']['Pets'][$editIndex][5] ?? '';
    }
    $keepPhoto = $editIndex !== null && ($input['photo'] ?? '') === '' && $photo !== '';
    if (!$keepPhoto) {
        if (!is_string($photo) || strlen($photo) > 450_000 ||
            !preg_match('/\Adata:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+\/]+=*)\z/', $photo, $parts)) {
            authResponse(422, 'Choose a valid picture of your pet.');
        }

        $bytes = base64_decode($parts[2], true);

        $image = $bytes === false || $bytes === ''
            ? false
            : @getimagesizefromstring($bytes);

        if ($image === false || $image['mime'] !== $parts[1] || max($image[0], $image[1]) > 480) {
            authResponse(422, 'Choose a valid picture of your pet.');
        }

    }
    $owner = customerIdentity($data, $username)[0];
    $pets = &$data['shop']['records']['Pets'];
    if ($editIndex !== null) {
        $pets[$editIndex][2] = $input['species'];
        $pets[$editIndex][3] = $input['breed'];
        $pets[$editIndex][5] = $photo;
        $pets[$editIndex][6] = $input['marking'];
        $account = &$data['customerAccounts'][strtolower($username)];
        $key = strtolower($editName);
        $previous = $account['petDetails'][$key] ?? [];
        if ($birthday === null && ($previous['birthday'] ?? null) === null && ($previous['estimatedAgeMonths'] ?? null) === $estimated && !empty($previous['ageReferenceDate'])) {
            $details['ageReferenceDate'] = $previous['ageReferenceDate'];
        }
        $account['petSizes'][$key] = $input['size'];
        $account['petWeights'][$key] = $input['weightKg'];
        $account['petDetails'][$key] = $details;
        $data['revision']++;
        return 'Pet profile updated successfully.';
    }

    // Complete existing pet registration
    foreach ($pets as $index => $pet) {
        if (strcasecmp($pet[0], $input['name']) !== 0) continue;

        if ($pet[1] !== $owner) {
            authResponse(409, 'That pet name is already in use. Try adding your surname.');
        }

        if (customerPetRegistered($pet)) {
            authResponse(409, 'This pet is already registered.');
        }

        $pets[$index] = [
            $pet[0],
            $owner,
            $input['species'],
            $input['breed'],
            $pet[4] ?? '',
            $photo,
            $input['marking']
        ];

        $data['customerAccounts'][strtolower($username)]['petSizes'][strtolower($pet[0])] = $input['size'];
        $data['customerAccounts'][strtolower($username)]['petWeights'][strtolower($pet[0])] = $input['weightKg'];
        $data['customerAccounts'][strtolower($username)]['petDetails'][strtolower($pet[0])] = $details;
        $data['revision']++;
        $mail = remsPetRegistrationMail($ownerEmail, $pet[0], [
            'owner' => $owner,
            'species' => $input['species'],
            'breed' => $input['breed'],
            'gender' => $gender,
            'weight' => $input['weightKg'],
            'size' => $input['size'],
            'marking' => $input['marking']
        ]);
        return 'Pet registration completed.';
    }

    // Save new pet
    $pets[] = [
        $input['name'],
        $owner,
        $input['species'],
        $input['breed'],
        '',
        $photo,
        $input['marking']
    ];

    $data['customerAccounts'][strtolower($username)]['petSizes'][strtolower($input['name'])] = $input['size'];
    $data['customerAccounts'][strtolower($username)]['petWeights'][strtolower($input['name'])] = $input['weightKg'];
    $data['customerAccounts'][strtolower($username)]['petDetails'][strtolower($input['name'])] = $details;
    $data['revision']++;
    $mail = remsPetRegistrationMail($ownerEmail, $input['name'], [
        'owner' => $owner,
        'species' => $input['species'],
        'breed' => $input['breed'],
        'gender' => $gender,
        'weight' => $input['weightKg'],
        'size' => $input['size'],
        'marking' => $input['marking']
    ]);
    return 'Pet registered successfully.';
}

// Verify an existing pet's saved email without changing its registration.
function remsVerifyExistingPetEmail(array &$data, string $username): string
{
    $input = shopInput('contact', 1500);
    $pet = $input['pet'] ?? null;
    if (!is_string($pet) || strlen($pet) > 400) authResponse(422, 'Choose a registered pet.');
    $owner = customerIdentity($data, $username)[0];
    $found = false;
    foreach ($data['shop']['records']['Pets'] ?? [] as $row) {
        if (($row[1] ?? null) === $owner && ($row[0] ?? null) === $pet) {
            $found = true;
            break;
        }
    }
    if (!$found) authResponse(404, 'Pet not found in your account.');
    $account = &$data['customerAccounts'][strtolower($username)];
    $key = strtolower($pet);
    $contact = $account['petNotifications'][$key] ?? ['method' => 'email'];
    $email = remsCustomerGmail($contact['email'] ?? $account['petEmails'][$key] ?? $account['email'] ?? null);
    if (($contact['method'] ?? '') !== 'email' || $email === null) authResponse(422, 'This pet does not have a valid saved Gmail contact.');
    remsCheckCustomerEmailOtp($username, $email, $input['code'] ?? null);
    $account['petNotifications'][$key] = ['method' => 'email', 'email' => $email, 'phone' => '', 'verified' => true];
    $account['petEmails'][$key] = $email;
    $data['revision']++;
    return 'Pet email verified successfully.';
}

// Customer booking
function bookCustomerAppointment(array &$data, string $username, ?array &$mail = null, ?array $staffInput = null): string
{
    $input = $staffInput ?? shopInput('booking', 3000);
    $date = $input['date'] ?? '';
    $time = $input['time'] ?? '';
    $service = $input['service'] ?? '';
    $pet = $input['pet'] ?? '';
    $checkout = $input['checkoutDate'] ?? '';

    if (!is_string($date) || !preg_match('/\A\d{4}-\d{2}-\d{2}\z/', $date) ||
        !in_array($time, CUSTOMER_SLOTS, true) ||
        !in_array($service, ['Grooming', 'Pet Hotel Check-in'], true) ||
        !is_string($pet) || !preg_match('/\A.{1,100}\z/us', trim($pet))) {
        authResponse(422, 'Choose a valid date, time, service and pet.');
    }

    $now = manilaNow();
    $parsed = DateTimeImmutable::createFromFormat('!Y-m-d', $date, $now->getTimezone());
    if (!$parsed || $parsed->format('Y-m-d') !== $date ||
        $date > $now->modify('+59 days')->format('Y-m-d') ||
        $date . ' ' . $time <= $now->format('Y-m-d H:i')) {
        authResponse(422, 'Choose an available future appointment.');
    }

    $appointments = &$data['shop']['records'][APPOINTMENTS];
    // Rescheduling uses the same transaction and availability validation as a new booking.
    $rescheduleRef = $input['rescheduleRef'] ?? '';
    $rescheduleIndex = null;
    $availableAppointments = $appointments;
    if ($rescheduleRef !== '') {
        if (!is_string($rescheduleRef) || !preg_match('/\ABK-[A-Z0-9]+\z/', $rescheduleRef)) {
            authResponse(422, 'Choose a valid booking reference.');
        }
        foreach ($appointments as $index => $existing) {
            if (($existing[6] ?? '') !== $rescheduleRef || ($existing[7] ?? '') !== $username) continue;
            $rescheduleIndex = $index;
            break;
        }
        if ($rescheduleIndex === null) authResponse(404, 'Booking not found.');
        $existing = $appointments[$rescheduleIndex];
        if (($existing[4] ?? '') !== 'Scheduled' || ($existing[2] . ' ' . $existing[3]) <= $now->format('Y-m-d H:i')) {
            authResponse(409, 'Only upcoming confirmed bookings can be rescheduled.');
        }
        if ($existing[1] !== $service || strcasecmp($existing[0], trim($pet)) !== 0) {
            authResponse(422, 'The pet and service cannot be changed when rescheduling.');
        }
        if (($input['expectedDate'] ?? '') !== $existing[2] || ($input['expectedTime'] ?? '') !== $existing[3] ||
            ($input['expectedCheckout'] ?? '') !== ($existing[8]['checkoutDate'] ?? '')) {
            authResponse(409, 'This booking has changed. Refresh and try again.');
        }
        if ($date === $existing[2] && $time === $existing[3] && ($service === 'Grooming' || $checkout === ($existing[8]['checkoutDate'] ?? ''))) {
            authResponse(422, 'Choose a different schedule.');
        }
        unset($availableAppointments[$rescheduleIndex]);
    }
    $owner = customerIdentity($data, $username)[0];
    $registeredPet = null;
    foreach ($data['shop']['records']['Pets'] as $row) {
        if ($row[1] === $owner && strcasecmp($row[0], trim($pet)) === 0) {
            $registeredPet = $row[0];
            break;
        }
    }
    if ($registeredPet === null) {
        authResponse(422, 'Choose a pet registered in your account.');
    }

    $metadata = [
        'decision' => 'approved',
        'decidedAt' => $now->format(DATE_ATOM),
        'confirmedBy' => 'system'
    ];

    if ($service === 'Grooming') {
        // Grooming slots only
        $day = remsGroomingScheduleCounts(
            $data,
            $availableAppointments
        )[$date] ?? ['total' => 0, 'slots' => []];
        if ($day['total'] >= DAILY_BOOKING_LIMIT || isset($day['slots'][$time])) {
            authResponse(409, 'That date or time is full. Pick another available slot.');
        }
    } else {
        // Hotel capacity must be configured first
        $capacity = hotelCapacity();
        if ($capacity < 1) {
            authResponse(409, 'Pet Hotel booking is not available yet.');
        }
        $end = hotelDate($checkout);
        if ($end === null || $end <= $parsed || $end > $now->setTime(0, 0)->modify('+60 days')) {
            authResponse(422, 'Choose a valid check-out date after check-in within the booking period.');
        }

        // Check the same pet for every night
        $petBookings = array_filter($availableAppointments, static fn(array $row): bool =>
            strcasecmp((string) ($row[0] ?? ''), $registeredPet) === 0);
        for ($night = $parsed; $night < $end; $night = $night->modify('+1 day')) {
            if (hotelOccupiedOn($petBookings, $night->format('Y-m-d'), $now) > 0) {
                authResponse(409, 'This pet already has a hotel stay during the selected dates.');
            }
        }
        // A legacy stay has no numbered cage assignment; do not overlap active test allocations.
        for ($night = $parsed; $night < $end; $night = $night->modify('+1 day')) {
            if (remsHotelHeldCount($data, $night->format('Y-m-d'), $now) > 0) {
                authResponse(409, 'A temporary hotel reservation is holding this date. Choose another stay.');
            }
        }
        // Check all nights under the existing write lock
        if (!hotelStayAvailable($availableAppointments, $date, $checkout, $now, $capacity)) {
            authResponse(409, 'Pet Hotel is full on one or more selected nights.');
        }
        $metadata['checkoutDate'] = $checkout;
        $metadata['nights'] = $parsed->diff($end)->days;
    }

    // Save confirmed booking
    $id = $rescheduleIndex === null ? 'BK-' . strtoupper(bin2hex(random_bytes(5))) : $rescheduleRef;
    if ($rescheduleIndex !== null) {
        $metadata['rescheduledAt'] = $now->format(DATE_ATOM);
        $metadata['rescheduleCount'] = (int)($existing[8]['rescheduleCount'] ?? 0) + 1;
    }
    $row = [$registeredPet, $service, $date, $time, 'Scheduled', '', $id, $username, $metadata];
    if ($rescheduleIndex === null) {
        $appointments[] = $row;
    } else {
        $appointments[$rescheduleIndex] = $row;
        // Reset inbox read state for the new schedule.
        unset($data['customerAccounts'][strtolower($username)]['readBookingNotices'][$id . ':decision']);
        unset($data['customerAccounts'][strtolower($username)]['readBookingNotices'][$id . ':reminder']);
    }
    $email = remsRegisteredAccountEmail($data, $username, $registeredPet);
    if ($email !== null) {
        $mail = remsAppointmentConfirmationMail($email, $row);
        if ($rescheduleIndex !== null) {
            $mail['subject'] = $service === 'Grooming' ? 'REMS - Grooming Appointment Rescheduled' : 'REMS - Pet Hotel Reservation Rescheduled';
            $mail['body'] = str_replace('has been confirmed.', 'has been rescheduled and confirmed.', $mail['body']);
            $mail['body'] = str_replace('Your booking confirmation is attached', 'Your updated booking confirmation is attached', $mail['body']);
        }
    }
    $data['revision']++;
    $start = $parsed->setTime((int) substr($time, 0, 2), (int) substr($time, 3, 2));
    $message = $service === 'Grooming'
        ? 'Your grooming appointment has been confirmed!'
        : 'Your pet hotel reservation has been confirmed!';
    if ($rescheduleIndex !== null) $message = $service === 'Grooming' ? 'Your grooming appointment has been rescheduled!' : 'Your pet hotel reservation has been rescheduled!';
    $message .= "\nReference: " . $id;
    if ($service === 'Grooming') {
        $message .= "\nAppointment: " . $start->format('M j, Y, g:i A') . ' (Philippine time)';
    } else {
        $message .= "\nCheck-in: " . $start->format('M j, Y, g:i A') . ' (Philippine time)';
        $message .= "\nCheck-out: " . $end->format('M j, Y');
        $message .= "\nDuration: " . $metadata['nights'] . ($metadata['nights'] === 1 ? ' night' : ' nights');
    }
    if ($email === null) {
        $message .= "\n\nYour account email is not verified. Contact the shop for help.";
    }
    return $message;
}

// Customer order
function placeCustomerOrder(array &$data, string $username): string
{
    $input = shopInput('cart', 20000);

    $lines = $input['lines'] ?? [];
    $checkout = $input['checkout'] ?? '';

    if (!is_string($checkout) ||
        !preg_match('/\A[a-zA-Z0-9-]{8,64}\z/', $checkout) ||
        !is_array($lines) ||
        !$lines ||
        count($lines) > 50) {

        authResponse(422, 'Add products to your cart before checking out.');
    }

    foreach ($data['customerOrders'] as $order) {

        if ($order['username'] === $username && ($order['checkout'] ?? '') === $checkout) {

            return 'Reservation ' .
                $order['id'] .
                ' · ' .
                displayPickupOrder($order)['status'] .
                '.';
        }
    }

    $items = [];
    $seen = [];
    $total = 0;

    $products = &$data['shop']['products'];

    // Validate FEFO allocation
    remsValidateFefo($products, $lines);

    foreach ($lines as $line) {

        if (!is_array($line) ||
            !isset($line[0], $line[1], $line[2]) ||
            !is_string($line[0]) ||
            !is_int($line[1]) ||
            $line[1] < 1 ||
            $line[1] > 1000 ||
            !is_int($line[2]) ||
            isset($seen[$line[0]])) {

            authResponse(422, 'One of the cart quantities or prices is invalid.');
        }

        [$id, $quantity, $quotedPrice] = $line;

        $seen[$id] = true;

        $index = array_search(
            $id,
            array_column($products, 6),
            true
        );

        if ($index === false || $products[$index][3] < $quantity) {

            authResponse(
                409,
                'Stock changed. Review your cart before ordering.'
            );
        }

        $product = &$products[$index];

        // Check expiration date
        $expiryDate = $product[8]['expiryDate'] ?? '';

        $today = manilaNow()->format('Y-m-d');

        // Prevent expired reservation
        if ($expiryDate !== '' && $expiryDate < $today) {

            authResponse(
                422,
                'Cannot reserve ' . $product[0] .
                ' because this product is already expired.'
            );
        }

        // Check product price
        $price = (int) round($product[2] * 100);

        if ($price !== $quotedPrice) {

            authResponse(
                409,
                'A product price changed. Review your cart before ordering.'
            );
        }

        // Calculate total
        $total += $price * $quantity;

        // Save reserved batch
        $items[] = [
            'id' => $id,
            'name' => customerProductLabel($product),
            'quantity' => $quantity,
            'price' => $price / 100,
            'expiryDate' => $expiryDate
        ];

        // Deduct reserved stock
        $product[3] -= $quantity;

        unset($product);
    }

    $customer = customerIdentity($data, $username);

    $id = 'ORD-' . strtoupper(bin2hex(random_bytes(5)));

    // Save reservation
    $data['customerOrders'][] = [
        'id' => $id,
        'username' => $username,
        'customer' => $customer[0],
        'customerId' => $customer[8],
        'items' => $items,
        'total' => $total / 100,
        'status' => 'Pending acceptance',
        'created' => gmdate('c'),
        'checkout' => $checkout
    ];

    $data['revision']++;

    return 'Reservation sent for staff acceptance. Reference ' . $id . '.';
}

// Handle Customer requests

function remsUpdateCustomerProfile(): never
{
    $csrf = $_POST['csrf'] ?? '';

    if (!is_string($csrf) || !is_string($_SESSION['csrf'] ?? null) ||
        !hash_equals($_SESSION['csrf'], $csrf)) {
        authResponse(403, 'Your session expired. Refresh and try again.');
    }

    if (maintenanceStatus()['system']['enabled']) {
        authResponse(503, 'The system is temporarily unavailable.');
    }

    $operation = $_POST['operation'] ?? 'profile';
    if (!is_string($operation)) authResponse(422, 'Invalid account operation.');
    if (in_array($operation, ['recovery_request', 'recovery_confirm'], true)) {
        remsHandleCustomerRecovery($operation);
    }
    $account = currentAccount();
    if (!$account || $account['role'] !== 'customer') authResponse(403, 'Sign in as a customer to continue.');
    if ($operation !== 'profile') remsHandleCustomerSecurity($operation, $account);

    $fields = [
        'firstName' => ['first_name', 50],
        'middleName' => ['middle_name', 50],
        'lastName' => ['last_name', 50],
        'phone' => ['phone', 20],
        'address' => ['address', 250]
    ];

    $profile = [];

    foreach ($fields as $key => [$field, $limit]) {
        $value = $_POST[$field] ?? '';

        if (!is_string($value)) {
            authResponse(422, 'Invalid profile information.');
        }

        $value = trim($value);

        if (strlen($value) > $limit ||
            preg_match('/[\x00-\x1F\x7F]/', $value)) {
            authResponse(422, 'Invalid or excessively long profile information.');
        }

        if ($key !== 'middleName' && $value === '') {
            authResponse(422, 'Complete all required fields.');
        }

        $profile[$key] = $value;
    }

    foreach (['firstName', 'middleName', 'lastName'] as $key) {
        if ($profile[$key] !== '' &&
            !preg_match("/\A[\p{L}\p{M} .'-]+\z/u", $profile[$key])) {
            authResponse(422, 'Enter a valid name.');
        }
    }

    $phone = preg_replace('/[\s-]+/', '', $profile['phone']);

    if (preg_match('/\A09[0-9]{9}\z/', $phone)) {
        $phone = '+63' . substr($phone, 1);
    }

    if (!preg_match('/\A\+639[0-9]{9}\z/', $phone)) {
        authResponse(422, 'Enter a valid Philippine mobile number.');
    }

    $profile['phone'] = $phone;

    $profile['name'] = implode(' ', array_filter([
        $profile['firstName'],
        $profile['middleName'],
        $profile['lastName']
    ]));

    if (strlen($profile['name']) > 100) {
        authResponse(422, 'Your complete name is too long.');
    }

    $username = $account['username'];

    $saved = withShopData(
        true,
        static function (array &$data) use ($username, $profile): bool {
            $key = strtolower($username);

            if (!isset($data['customerAccounts'][$key])) {
                return false;
            }

            foreach ($profile as $field => $value) {
                $data['customerAccounts'][$key][$field] = $value;
            }

            $data['customerAccounts'][$key]['updatedAt'] = gmdate('c');
            remsSyncCustomerContact($data, $username, $profile);
            recordShopAudit($data, ['username' => $username, 'role' => 'customer'], 'Customer account', 'Customer updated personal information.');

            $data['revision']++;

            return true;
        }
    );

    if (!$saved) {
        authResponse(404, 'Customer account not found.');
    }

    $_SESSION['customer']['name'] = $profile['name'];

    authResponse(
        200,
        'Your profile has been updated successfully.',
        ['profile' => $profile]
    );
}

function remsHandleGroomingQuote(): never
{
    $account = currentAccount();

    if (!$account || $account['role'] !== 'customer') {
        authResponse(403, 'Sign in as a customer.');
    }

    require_once __DIR__ . '/../shared/backend/grooming-reservation.php';

    $input = shopInput('quotation', 30000);

    $result = withShopData(
        false,
        static function (array $data) use ($account, $input): array {
            requireModuleOnline($data, 'booking');

            return [
                'quotation' => remsGroomingQuotation(
                    $data,
                    $account['username'],
                    $input
                )
            ];
        }
    );

    authResponse(200, '', $result);
}

function handleCustomerPortal(string $action): never
{
    if ($action === 'customer_grooming_test') {
        $account = currentAccount();
        if (!$account || $account['role'] !== 'customer') authResponse(403, 'Sign in as a customer.');
        // Local development only; never accept money through this endpoint.
        if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) || !in_array($_SERVER['HTTP_HOST'] ?? '', ['127.0.0.1:8081', 'localhost:8081'], true)) authResponse(403, 'Local testing only.');
        $input = shopInput('quotation', 7100000);
        $input['developmentTest'] = true;
        $input['paymentMethod'] ??= 'cash';
        $result = withShopData(true, static function (array &$data) use ($account,$input): array {
            requireModuleOnline($data, 'booking');
            remsExpireGroomingReservations($data);
            if (($input['operation'] ?? '') === 'cancel') {
                $reason = $input['reason'] ?? '';
                if (!is_string($reason) || trim($reason) === '' || strlen($reason) > 500) authResponse(422, 'Enter a cancellation reason (maximum 500 bytes).');
                foreach ($data['groomingReservations'] ?? [] as $index => $candidate) {
                    if (($candidate['id'] ?? '') !== ($input['reference'] ?? null) || ($candidate['username'] ?? '') !== strtolower($account['username'])) continue;
                    if (($candidate['developmentTest'] ?? false) !== true || !in_array($candidate['status'], ['Awaiting Payment', 'Pending Payment Verification', 'Payment Rejected', 'Test Confirmed'], true)) authResponse(409, 'This reservation cannot be cancelled here.');
                    $candidate = remsApplyTestCancellation($candidate, $reason, manilaNow(), strtolower($account['username']), 'customer');
                    $data['groomingReservations'][$index] = $candidate;
                    $data['revision']++;
                    return ['reference' => $candidate['id'], 'portal' => customerPortal($data,$account['username'],true)];
                }
                authResponse(404, 'Reservation not found.');
            }
            if (($input['operation'] ?? '') === 'resubmit') {
                $row = remsResubmitGroomingProof($data, $account['username'], $input);
            } else {
                $row = remsCreateGroomingReservation($data, $account['username'], $input);
            }
            return ['reference' => $row['id'], 'portal' => customerPortal($data,$account['username'],true)];
        });
        authResponse(200, '', $result);
    }
    if ($action === 'customer_hotel_quote' || $action === 'customer_hotel_hold') {
        $account = currentAccount();
        if (!$account || $account['role'] !== 'customer') authResponse(403, 'Sign in as a customer.');
        require_once __DIR__ . '/../shared/backend/hotel-quotation.php';
        $input = shopInput('quotation', $action === 'customer_hotel_hold' ? 7100000 : 30000);
        $result = withShopData($action === 'customer_hotel_hold', static function (array &$data) use ($account, $input, $action): array {
            if ($action === 'customer_hotel_hold' && ($input['operation'] ?? '') === 'cancel') {
                // Allow cancellation even while new bookings are paused, to release the customer's active test hold.
                $row = remsCancelHotelTestHold($data, $account['username'], $input, manilaNow());
                return ['reservation' => $row, 'portal' => customerPortal($data, $account['username'], true)];
            }
            requireModuleOnline($data, 'booking');
            if ($action === 'customer_hotel_hold') {
                if (isset($input['operation'])) authResponse(422, 'Invalid hotel reservation operation.');
                $row = remsHotelCreateTestHold($data, $account['username'], $input);
                return ['reservation' => $row, 'portal' => customerPortal($data, $account['username'], true)];
            }
            return ['quotation' => remsHotelQuotation($data, $account['username'], $input)];
        });
        authResponse(200, '', $result);
    }
    if ($action === 'customer_grooming_quote') {
        remsHandleGroomingQuote();
    }

    $account = currentAccount();

    if (!$account) {
        authResponse(403, 'Sign in to continue.');
    }

    $requiredRole = match ($action) {
        'customer_admin_list' => 'admin',

        'customer_booking_status',
        'customer_order_list',
        'customer_order_status' => 'staff',

        default => 'customer',
    };

    if ($account['role'] !== $requiredRole) {
        authResponse(403, 'This action is unavailable for your account.');
    }

    // REMS_STAFF_ACTION_PERMISSIONS_V1
    if ($account['role'] === 'staff') {
        $staffRole = $account['staffRole'] ?? 'unassigned';

        $requiredStaffRole = match ($action) {
            'customer_order_list',
            'customer_order_status' => 'cashier',

            'customer_booking_status' => 'booking',

            default => null,
        };

        if (
            $requiredStaffRole !== null &&
            $staffRole !== $requiredStaffRole
        ) {
            authResponse(
                403,
                'You do not have permission to perform this action.'
            );
        }
    }

    if (in_array($action, ['customer_email_otp', 'customer_sms_otp', 'customer_verify_pet_email', 'customer_verify_pet_sms'], true)) {
        authResponse(410, 'Pet contact verification has been replaced by account email verification.');
    }

    refreshBookingDeadlines();

    $write = in_array($action, [
        'customer_register_pet',
        'customer_verify_pet_email',
        'customer_verify_pet_sms',
        'customer_book',
        'customer_order',
        'customer_order_status',
        'customer_booking_status',
        'customer_read_notifications'
    ], true);

    $result = withShopData(
        $write,
        static function (array &$data) use ($action, $account, $write): array {

            // Maintenance
            if (in_array($action, [
                'customer_book',
                'customer_booking_status'
            ], true)) {
                requireModuleOnline($data, 'booking');
            }

            if (in_array($action, [
                'customer_order',
                'customer_order_status'
            ], true)) {
                requireModuleOnline($data, 'pickup');
            }

            if ($write && $data['shop'] === null && $action !== 'customer_read_notifications') {
                authResponse(409, 'The shop is getting ready. Try again later.');
            }

            $previousRevision = $data['revision'];
            $message = '';
            $mail = null;

            if ($action === 'customer_register_pet') {
                $message = registerCustomerPet($data, $account['username'], $mail);
            }

            if ($action === 'customer_verify_pet_email') {
                $message = remsVerifyExistingPetEmail($data, $account['username']);
            }
            if ($action === 'customer_verify_pet_sms') {
                $message = remsVerifyExistingPetSms($data, $account['username']);
            }

            if ($action === 'customer_book') {

                // REMS_GROOMING_PAYMENT_GUARD
                $bookingInput = shopInput('booking', 3000);

                if (($bookingInput['service'] ?? '') !== 'Pet Hotel Check-in') {
                    authResponse(
                        409,
                        'Please use the Grooming Reservation and Payment workflow.'
                    );
                }

                if (empty($bookingInput['rescheduleRef'])) {
                    authResponse(409, 'New hotel reservations are temporarily disabled while the test payment workflow is being prepared.');
                }
                $message = bookCustomerAppointment(
                    $data,
                    $account['username'],
                    $mail
                );
            }

            if ($action === 'customer_order') {
                $message = placeCustomerOrder($data, $account['username']);
            }

            if ($action === 'customer_order_status') {
                $message = resolveCustomerOrder($data);
            }

            if ($action === 'customer_booking_status') {
                if (($_POST['status'] ?? '') === 'Reschedule') {
                    $id = $_POST['id'] ?? '';
                    $requested = shopInput('booking', 3000);
                    $existing = null;
                    foreach ($data['shop']['records'][APPOINTMENTS] as $row) {
                        if (($row[6] ?? '') === $id && !empty($row[7])) {
                            $existing = $row;
                            break;
                        }
                    }
                    if ($existing === null) authResponse(404, 'Booking not found.');
                    // Derive owner, pet and service from the stored booking, never from staff input.
                    $input = [
                        'rescheduleRef' => $id,
                        'pet' => $existing[0], 'service' => $existing[1],
                        'date' => $requested['date'] ?? '', 'time' => $requested['time'] ?? '',
                        'checkoutDate' => $requested['checkoutDate'] ?? '',
                        'expectedDate' => $requested['expectedDate'] ?? '',
                        'expectedTime' => $requested['expectedTime'] ?? '',
                        'expectedCheckout' => $requested['expectedCheckout'] ?? '',
                    ];
                    $message = bookCustomerAppointment($data, $existing[7], $mail, $input);
                } else {
                    if (($_POST['status'] ?? '') === 'Reschedule') {
                        $id = $_POST['id'] ?? '';
                        $requested = shopInput('booking', 3000);
                        $existing = null;
                        foreach ($data['shop']['records'][APPOINTMENTS] as $row) {
                            if (($row[6] ?? '') === $id && !empty($row[7])) {
                                $existing = $row;
                                break;
                            }
                        }
                        if ($existing === null) authResponse(404, 'Booking not found.');
                        // Derive owner, pet and service from the stored booking, never from staff input.
                        $input = [
                            'rescheduleRef' => $id,
                            'pet' => $existing[0], 'service' => $existing[1],
                            'date' => $requested['date'] ?? '', 'time' => $requested['time'] ?? '',
                            'checkoutDate' => $requested['checkoutDate'] ?? '',
                            'expectedDate' => $requested['expectedDate'] ?? '',
                            'expectedTime' => $requested['expectedTime'] ?? '',
                            'expectedCheckout' => $requested['expectedCheckout'] ?? '',
                        ];
                        $message = bookCustomerAppointment($data, $existing[7], $mail, $input);
                    } else {
                        $message = resolveCustomerBooking($data);
                    }
                }
            }

            // Notifications
            if ($action === 'customer_read_notifications') {

                $ids = shopInput('notifications', 1_000_000);

                $submitted = array_flip(
                    array_filter($ids, 'is_string')
                );

                $username = $account['username'];

                $bookings = array_values(array_filter(
                    $data['shop']['records'][APPOINTMENTS] ?? [],
                    static fn(array $row): bool =>
                        ($row[7] ?? '') === $username
                ));

                foreach (customerBookingNotices($bookings, manilaNow()) as $notice) {

                    if (isset($submitted[$notice['id']])) {

                        $data['customerAccounts'][strtolower($username)]
                            ['readBookingNotices'][$notice['id']] = true;
                    }
                }

                return [
                    'notice' => 'Notifications marked as read.'
                ];
            }

            // Audit log
            if ($data['revision'] !== $previousRevision) {

                if ($action === 'customer_order_status' && $_POST['status'] === 'Completed') {

                    $data['transactionDetails'][$_POST['id']] = [
                        'processedBy' => $account['username'],
                        'timestamp' => gmdate('c')
                    ];
                }

                $area = match ($action) {
                    'customer_register_pet', 'customer_verify_pet_email', 'customer_verify_pet_sms' => 'Pets',

                    'customer_book',
                    'customer_booking_status' => 'Booking',

                    default => 'Pickup Orders',
                };

                $activity = in_array($action, [
                    'customer_order_status',
                    'customer_booking_status'
                ], true)
                    ? $message . ' ' . $_POST['id']
                    : $message;

                recordShopAudit(
                    $data,
                    $account,
                    $area,
                    $activity
                );
            }

            // Customer response
            if ($account['role'] === 'customer') {

                $includePetPhotos = in_array($action, ['customer_register_pet', 'customer_verify_pet_email', 'customer_verify_pet_sms'], true) ||
                    ($_POST['includePetPhotos'] ?? '') === 'true';

                return [
                    'notice' => $message,
                    '_email' => $mail,
                    'portal' => customerPortal(
                        $data,
                        $account['username'],
                        $includePetPhotos
                    )
                ];
            }

            if ($action === 'customer_booking_status') {
                return [
                    'notice' => $message,
                    '_email' => $mail
                ] + shopResult($data, false, 'booking');
            }

            // Staff response
            if ($account['role'] === 'staff') {

                return [
                    'notice' => $message,
                    'orders' => array_map(
                        'displayPickupOrder',
                        array_reverse($data['customerOrders'])
                    )
                ];
            }

            // Admin response
            $accounts = array_map(
                static fn(array $row): array => [
                    'username' => $row['username'],
                    'name' => $row['name'],
                    'email' => $row['email'],
                    'created' => $row['created'],
                ],
                array_values($data['customerAccounts'])
            );

            return [
                'notice' => $message,
                'accounts' => $accounts
            ];
        }
    );

    // The database write has committed. SMTP cannot undo a saved pet or appointment.
    $mail = $result['_email'] ?? null;
    unset($result['_email']);
    if (($action === 'customer_register_pet' && $mail !== null) || $action === 'customer_verify_pet_email') {
        unset($_SESSION['remsPetEmailOtp']);
    }
    if (($action === 'customer_register_pet' && ($mail['channel'] ?? '') === 'sms') || $action === 'customer_verify_pet_sms') unset($_SESSION['remsPetSmsOtp']);
    if (($mail['channel'] ?? '') === 'sms') {
        $status = remsSubmitSms($mail['recipient'], $mail['body']);
        $result['smsStatus'] = $status;
        $result['notice'] .= $status === 'queued' ? "\n\nConfirmation SMS submitted for sending." : "\n\nSaved successfully. SMS delivery could not be confirmed. Check your portal.";
    } elseif ($mail !== null) {
        $sent = remsSendEmail($mail['recipient'], $mail['subject'], $mail['body'], $mail['booking'] ?? null);
        $result['emailStatus'] = $sent ? 'sent' : 'failed';
        if ($action === 'customer_book') {
            $result['notice'] .= $sent
                ? "\n\nA confirmation email has been sent to your registered email address."
                : "\n\nYour booking is confirmed, but the confirmation email could not be sent.";
        } else {
            $result['notice'] .= $sent ? ' Confirmation email sent.' : ' Saved successfully, but confirmation email could not be sent.';
        }
    } elseif ($action === 'customer_book') {
        $result['emailStatus'] = 'not_sent';
        // The booking response already explains the unavailable contact channel.
    }
    authResponse(200, '', $result);
}

// Update Customer order
function resolveCustomerOrder(array &$data): string
{
    $id = $_POST['id'] ?? '';
    $status = $_POST['status'] ?? '';

    if (!in_array($status, ['Accepted', 'Completed', 'Cancelled'], true)) {
        authResponse(422, 'Choose a valid order status.');
    }

    $index = array_search(
        $id,
        array_column($data['customerOrders'], 'id'),
        true
    );

    $current = $index === false
        ? null
        : displayPickupOrder($data['customerOrders'][$index])['status'];

    $allowed = match ($current) {
        'Pending acceptance' => ['Accepted', 'Cancelled'],
        'Accepted' => ['Completed', 'Cancelled'],
        default => [],
    };

    if (!in_array($status, $allowed, true)) {

        if ($current === 'Pending acceptance' && $status === 'Completed') {
            authResponse(409, 'Accept this reservation before completing pickup.');
        }

        authResponse(409, 'This order has already been updated or no longer exists.');
    }

    $order = &$data['customerOrders'][$index];

    // Check expiry before accepting or completing pickup
    if (in_array($status, ['Accepted', 'Completed'], true)) {

        $today = manilaNow()->format('Y-m-d');

        $productsById = array_column(
            $data['shop']['products'] ?? [],
            null,
            6
        );

        foreach ($order['items'] as $line) {

            $product = $productsById[$line['id']] ?? null;

            if ($product === null) {
                authResponse(
                    409,
                    'A reserved product is missing.'
                );
            }

            $expiryDate = $product[8]['expiryDate'] ?? '';

            if ($expiryDate !== '' && $expiryDate < $today) {
                authResponse(
                    422,
                    'This reservation contains an expired product. Please cancel the order.'
                );
            }
        }
    }

    // Cancel order
    if ($status === 'Cancelled') {

        $products = &$data['shop']['products'];

        foreach ($order['items'] as $line) {

            $product = array_search(
                $line['id'],
                array_column($products, 6),
                true
            );

            if ($product === false) {
                authResponse(409, 'A product is missing. Restore it before cancelling this order.');
            }

            // Return stock
            $products[$product][3] += $line['quantity'];
        }

    } elseif ($status === 'Completed') {

        $records = &$data['shop']['records'];

        $date = manilaNow()->format('Y-m-d');
        $name = $order['customer'];

        foreach ($records['Customers'] as &$customer) {

            if (($customer[8] ?? null) !== $order['customerId']) continue;

            $name = $customer[0];

            $customer[5] = round(
                ($customer[5] ?? 0) + $order['total'],
                2
            );

            $customer[6] = $date;

            break;
        }

        unset($customer);

        $details = implode(
            ', ',
            array_map(
                static fn(array $line): string =>
                    $line['quantity'] . ' × ' . $line['name'],
                $order['items']
            )
        );

        // Save sales report
        array_unshift($records['Reports'], [
            $id,
            $name,
            $date,
            $details,
            $order['total']
        ]);
    }

    $order['status'] = $status;

    $data['revision']++;

    return 'Order ' . strtolower($status) . '.';
}

function displayPickupOrder(array $order): array
{
    if ($order['status'] === 'Awaiting pickup') {
        $order['status'] = 'Pending acceptance';
    }

    return $order;
}

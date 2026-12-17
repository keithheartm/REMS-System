<?php
declare(strict_types=1);

require_once __DIR__ . '/test-cancellation.php';

// REMS_GROOMING_PAYMENT_STORAGE_V1

require_once __DIR__ . '/grooming-reservation.php';

function remsCreateGroomingReservation(
    array &$data,
    string $username,
    array $input
): array {
    $method = $input['paymentMethod'] ?? '';

    if (!in_array($method, ['cash', 'gcash', 'qrph'], true)) {
        authResponse(422, 'Choose a valid payment method.');
    }

    $quote = remsGroomingQuotation(
        $data,
        $username,
        $input
    );

    $slots = remsValidateGroomingCapacity($data, $quote);

    // Explicit development requests never represent a real payment.
    $test = ($input['developmentTest'] ?? false) === true;
    // Prevent real reservations using unapproved prices.
    if (!$test && ($quote['pricingApproved'] ?? false) !== true) {
        authResponse(
            409,
            'Grooming prices are awaiting shop approval.'
        );
    }

    // Keep online payments unavailable until configured.
    if (!$test) {
        authResponse(
            409,
            'Online payment is not yet available.'
        );
    }

    $proof = null;
    $transaction = null;
    if ($method !== 'cash') {
        $transaction = $input['transactionReference'] ?? null;
        $encoded = $input['paymentProof'] ?? null;
        if (!is_string($transaction) || !preg_match('/\ATEST-[A-Z0-9-]{4,64}\z/', $transaction)) {
            authResponse(422, 'Use a fictional reference starting with TEST-.');
        }
        if (!is_string($encoded) || strlen($encoded) > 7000000 || !preg_match('~\Adata:(image/(?:jpeg|png));base64,([A-Za-z0-9+/]+=*)\z~', $encoded, $parts)) {
            authResponse(422, 'Choose a JPG or PNG test image up to 5 MB.');
        }
        $bytes = base64_decode($parts[2], true);
        $image = $bytes === false ? false : @getimagesizefromstring($bytes);
        if ($image === false || strlen($bytes) > 5242880 || $image['mime'] !== $parts[1] || $image[0] * $image[1] > 20000000) {
            authResponse(422, 'Invalid test image or image exceeds limits.');
        }
        $proof = ['mime' => $parts[1], 'sha256' => hash('sha256', $bytes), 'bytes' => strlen($bytes), 'imageData' => $encoded];
        foreach ($data['groomingReservations'] ?? [] as $previous) {
            if (($previous['transactionReference'] ?? null) === $transaction) authResponse(409, 'Test reference already used.');
        }
    }
    $now = manilaNow();

    $start = new DateTimeImmutable(
        $quote['date'] . ' ' . $quote['time'],
        $now->getTimezone()
    );

    $expires = $now->modify('+30 minutes');

    if ($expires > $start) {
        $expires = $start;
    }

    $key = strtolower($username);

    $data['groomingReservations'] ??= [];

    foreach ($data['groomingReservations'] as $existing) {

        if (!in_array(
            $existing['status'] ?? '',
            ['Awaiting Payment', 'Pending Payment Verification'],
            true
        )) {
            continue;
        }

        if (($existing['expiresAt'] ?? '') === '') {
            continue;
        }

        $deadline = new DateTimeImmutable(
            $existing['expiresAt']
        );

        if ($deadline <= $now) {
            continue;
        }

        if (($existing['username'] ?? '') === $key) {
            authResponse(
                409,
                'You already have an active unpaid grooming request.'
            );
        }

        if (($existing['date'] ?? '') === $quote['date'] &&
            ($existing['time'] ?? '') === $quote['time']) {
            authResponse(
                409,
                'That schedule already has an active grooming request.'
            );
        }
    }

    $reference = 'GR-' . strtoupper(
        bin2hex(random_bytes(8))
    );

    $reservation = [
        'id' => $reference,
        'username' => $key,
        'customer' => $quote['customer'],
        'service' => 'Grooming',
        'date' => $quote['date'],
        'time' => $quote['time'],
        'pets' => $quote['pets'],
        'slots' => $slots,
        'developmentTest' => true,
        'pricingVersion' => $quote['pricingVersion'],
        'total' => $quote['total'],
        'downPaymentPercent' => $quote['downPaymentPercent'],
        'downPayment' => $quote['downPayment'],
        'remaining' => $quote['remaining'],
        'amountPaid' => 0,
        'paymentMethod' => $method,
        'paymentStatus' => $method === 'cash' ? 'Unpaid' : 'Test Proof Submitted',
        'status' => $method === 'cash' ? 'Awaiting Payment' : 'Pending Payment Verification',
        'transactionReference' => $transaction,
        'paymentProof' => $proof,
        'verifiedBy' => null,
        'verifiedAt' => null,
        'rejectionReason' => null,
        'agreementAccepted' => true,
        'agreementAcceptedAt' => $now->format(DATE_ATOM),
        'createdAt' => $now->format(DATE_ATOM),
        'expiresAt' => $expires->format(DATE_ATOM),
        'history' => [
            [
                'action' => 'Reservation created',
                'actor' => $key,
                'date' => $now->format(DATE_ATOM)
            ]
        ]
    ];

    $data['groomingReservations'][] = $reservation;
    $data['revision']++;

    return $reservation;
}

function remsExpireGroomingReservations(
    array &$data
): int {
    if (!isset($data['groomingReservations'])) {
        return 0;
    }

    $now = manilaNow();
    $count = 0;

    foreach ($data['groomingReservations'] as &$row) {

        if (!in_array($row['status'] ?? '', ['Awaiting Payment', 'Pending Payment Verification'], true)) {
            continue;
        }

        if (($row['expiresAt'] ?? '') === '') {
            continue;
        }

        $expires = new DateTimeImmutable(
            $row['expiresAt']
        );

        if ($expires > $now) {
            continue;
        }

        $row['status'] = 'Expired';

        $row['history'][] = [
            'action' => 'Reservation expired',
            'actor' => 'system',
            'date' => $now->format(DATE_ATOM)
        ];

        $count++;
    }

    unset($row);

    if ($count > 0) {
        $data['revision']++;
    }

    return $count;
}

function remsCustomerGroomingReservations(
    array $data,
    string $username
): array {
    $key = strtolower($username);
    $result = [];

    foreach ($data['groomingReservations'] ?? [] as $row) {

        if (($row['username'] ?? '') !== $key) {
            continue;
        }

        $result[] = [
            'id' => $row['id'],
            'date' => $row['date'],
            'time' => $row['time'],
            'pets' => $row['pets'],
            'slots' => $row['slots'] ?? [$row['time']],
            'developmentTest' => $row['developmentTest'] ?? false,
            'total' => $row['total'],
            'downPayment' => $row['downPayment'],
            'remaining' => $row['remaining'],
            'amountPaid' => $row['amountPaid'],
            'paymentMethod' => $row['paymentMethod'],
            'paymentStatus' => $row['paymentStatus'],
            'status' => $row['status'],
            'expiresAt' => $row['expiresAt'],
            'createdAt' => $row['createdAt'],
            'transactionReference' => $row['transactionReference'] ?? null,
            'rejectionReason' => $row['rejectionReason'] ?? null,
            'cancellationReason' => $row['cancellationReason'] ?? null,
            'canCancel' => remsTestCancellationAllowed($row, manilaNow(), 'customer'),
            'testRefundAmount' => $row['testRefundAmount'] ?? null,
            'testRefundStatus' => $row['testRefundStatus'] ?? null
        ];
    }

    return array_reverse($result);
}

// REMS_GROOMING_CAPACITY_V1

function remsActiveGroomingHolds(array $data): array
{
    $now = manilaNow();
    $holds = [];

    foreach ($data['groomingReservations'] ?? [] as $row) {

        if (!in_array(
            $row['status'] ?? '',
            ['Awaiting Payment', 'Pending Payment Verification'],
            true
        )) {
            continue;
        }

        if (empty($row['expiresAt'])) {
            continue;
        }

        try {
            $expires = new DateTimeImmutable($row['expiresAt']);
        } catch (Exception $error) {
            continue;
        }

        if ($expires <= $now) {
            continue;
        }

        $holds[] = $row;
    }

    return $holds;
}

function remsGroomingScheduleCounts(
    array $data,
    array $appointments
): array {
    $counts = bookingCounts($appointments);

    // REMS_CASHIER_TEST_PAYMENT_V1: confirmed test bookings retain their slots.
    $holds = remsActiveGroomingHolds($data);
    foreach ($data['groomingReservations'] ?? [] as $confirmed) {
        if (($confirmed['developmentTest'] ?? false) === true &&
            ($confirmed['status'] ?? '') === 'Test Confirmed') {
            $holds[] = $confirmed;
        }
    }
    foreach ($holds as $row) {

        $date = $row['date'];
        $time = $row['time'];

        $units = max(1, count($row['pets'] ?? []));

        $counts[$date]['total'] =
            ($counts[$date]['total'] ?? 0) + $units;

        foreach ($row['slots'] ?? [$time] as $heldSlot) {
            $counts[$date]['slots'][$heldSlot] = ($counts[$date]['slots'][$heldSlot] ?? 0) + 1;
        }
    }

    return $counts;
}

// REMS_CONSECUTIVE_V2
function remsValidateGroomingCapacity(array $data, array $quote): array
{
    $counts = remsGroomingScheduleCounts($data, $data['shop']['records'][APPOINTMENTS] ?? []);
    $day = $counts[$quote['date']] ?? ['total' => 0, 'slots' => []];
    $index = array_search($quote['time'], CUSTOMER_SLOTS, true);
    $n = count($quote['pets']);
    if ($index === false || $n < 1 || $index + $n > count(CUSTOMER_SLOTS) || $day['total'] + $n > DAILY_BOOKING_LIMIT) {
        authResponse(409, 'Not enough consecutive grooming slots. Choose an earlier time or another date.');
    }
    $slots = array_slice(CUSTOMER_SLOTS, $index, $n);
    foreach ($slots as $slot) {
        if (!empty($day['slots'][$slot])) authResponse(409, 'A required consecutive slot is occupied. Choose another time.');
    }
    return $slots;
}

// Customer test resubmission: retain reservation and recheck capacity under write lock.
function remsResubmitGroomingProof(array &$data, string $username, array $input): array
{
    $key = strtolower($username);
    $now = manilaNow();
    foreach ($data['groomingReservations'] ?? [] as $index => $row) {
        if (($row['id'] ?? null) !== ($input['reference'] ?? null) || ($row['username'] ?? '') !== $key) continue;
        if (($row['developmentTest'] ?? false) !== true || ($row['status'] ?? '') !== 'Payment Rejected' || ($row['amountPaid'] ?? 0) !== 0) authResponse(409, 'This reservation is not eligible for test resubmission.');
        $start = new DateTimeImmutable($row['date'].' '.$row['time'], $now->getTimezone());
        if ($start <= $now || empty($row['expiresAt']) || new DateTimeImmutable($row['expiresAt']) <= $now) authResponse(409, 'The original hold expired. Create a new booking.');
        foreach (remsActiveGroomingHolds($data) as $hold) {
            if (($hold['username'] ?? '') === $key) authResponse(409, 'You already have an active payment hold.');
        }
        $slots = remsValidateGroomingCapacity($data, $row);
        if ($slots !== ($row['slots'] ?? [$row['time']])) authResponse(409, 'Original slots are no longer available.');
        $method = $input['paymentMethod'] ?? '';
        $transaction = $input['transactionReference'] ?? '';
        $encoded = $input['paymentProof'] ?? '';
        if (!in_array($method, ['gcash', 'qrph'], true) || !is_string($transaction) || !preg_match('/\ATEST-[A-Z0-9-]{4,64}\z/', $transaction)) authResponse(422, 'Choose an online method and fictional TEST- reference.');
        if (!is_string($encoded) || strlen($encoded) > 7000000 || !preg_match('~\Adata:(image/(?:jpeg|png));base64,([A-Za-z0-9+/]+=*)\z~', $encoded, $parts)) authResponse(422, 'Choose a JPG or PNG test image up to 5 MB.');
        $bytes = base64_decode($parts[2], true);
        $image = $bytes === false ? false : @getimagesizefromstring($bytes);
        if ($image === false || strlen($bytes) > 5242880 || $image['mime'] !== $parts[1] || $image[0] * $image[1] > 20000000) authResponse(422, 'Invalid test image.');
        foreach ($data['groomingReservations'] as $previous) {
            if (($previous['transactionReference'] ?? null) === $transaction || in_array($transaction, $previous['usedTestReferences'] ?? [], true)) authResponse(409, 'Use a new fictional reference.');
        }
        if (!empty($row['transactionReference'])) $row['usedTestReferences'][] = $row['transactionReference'];
        $row['history'][] = ['action' => 'Test proof resubmitted', 'actor' => $key, 'date' => $now->format(DATE_ATOM), 'previousRejection' => $row['rejectionReason'] ?? null];
        $row['paymentMethod'] = $method;
        $row['transactionReference'] = $transaction;
        $row['paymentProof'] = ['mime' => $parts[1], 'sha256' => hash('sha256',$bytes), 'bytes' => strlen($bytes), 'imageData' => $encoded];
        $row['status'] = 'Pending Payment Verification';
        $row['paymentStatus'] = 'Test Proof Submitted';
        $row['rejectionReason'] = null;
        $row['verifiedBy'] = null;
        $row['verifiedAt'] = null;
        $data['groomingReservations'][$index] = $row;
        $data['revision']++;
        return $row;
    }
    authResponse(404, 'Reservation not found.');
}

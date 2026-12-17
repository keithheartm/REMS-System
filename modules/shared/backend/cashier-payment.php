<?php
declare(strict_types=1);

// REMS_CASHIER_TEST_PAYMENT_V1 -- simulation only; never a sale or real payment.
require_once __DIR__ . '/grooming-payment.php';
require_once __DIR__ . '/hotel-quotation.php';

function remsCashierTestPending(array $row, DateTimeImmutable $now): bool
{
    $expiry = strtotime((string)($row['expiresAt'] ?? ''));
    return ($row['developmentTest'] ?? false) === true
        && in_array($row['status'] ?? '', ['Awaiting Payment', 'Pending Payment Verification'], true)
        && ($row['amountPaid'] ?? null) === 0
        && $expiry !== false && $expiry > $now->getTimestamp();
}

// REMS_TEST_FINAL_BALANCE_V1: only verified local test deposits are eligible.
function remsCashierTestBalancePending(array $row): bool
{
    $total = $row['total'] ?? null;
    $paid = $row['amountPaid'] ?? null;
    $remaining = $row['remaining'] ?? null;
    return ($row['developmentTest'] ?? false) === true
        && ($row['paymentStatus'] ?? '') === 'Test Verified'
        && in_array($row['status'] ?? '', ['Test Confirmed', 'Test Checked In', 'Test Completed'], true)
        && is_int($total) && is_int($paid) && is_int($remaining)
        && $total > 0 && $paid > 0 && $remaining > 0 && $total - $paid === $remaining
        && $paid === ($row['downPayment'] ?? null) && !isset($row['balancePayment']);
}

function remsCashierTestSummary(array $row, string $collection): array
{
    return array_intersect_key($row, array_flip([
        'id', 'customer', 'date', 'time', 'checkout', 'total', 'downPayment', 'remaining',
        'amountPaid', 'paymentMethod', 'paymentStatus', 'status', 'transactionReference', 'expiresAt'
    ])) + [
        'service' => $collection === 'groomingReservations' ? 'Grooming' : 'Pet Hotel',
        'petNames' => array_column($row['pets'] ?? [], 'name'),
        'hasProof' => !empty($row['paymentProof']['imageData']),
        'proofHash' => $row['paymentProof']['sha256'] ?? null
    ];
}

function remsCashierTestProof(array $row): array
{
    $encoded = $row['paymentProof']['imageData'] ?? '';
    if (!is_string($encoded) || strlen($encoded) > 7000000 ||
        !preg_match('~\Adata:(image/(?:jpeg|png));base64,([A-Za-z0-9+/]+=*)\z~', $encoded, $parts)) {
        authResponse(409, 'No valid proof stored. Reject and request a new test submission.');
    }
    $bytes = base64_decode($parts[2], true);
    $image = $bytes === false ? false : @getimagesizefromstring($bytes);
    if ($image === false || strlen($bytes) > 5242880 || $image['mime'] !== $parts[1] ||
        $image[0] * $image[1] > 20000000 ||
        hash('sha256', $bytes) !== ($row['paymentProof']['sha256'] ?? '')) {
        authResponse(409, 'Invalid stored test proof.');
    }
    return ['imageData' => $encoded, 'sha256' => hash('sha256', $bytes),
        'transactionReference' => $row['transactionReference'] ?? null];
}

function remsCashierTestCapacity(array $data, string $collection, int $index, array $row, DateTimeImmutable $now): void
{
    // Only omit this request, not any other live reservation.
    unset($data[$collection][$index]);
    $start = new DateTimeImmutable($row['date'] . ' ' . $row['time'], $now->getTimezone());
    if ($start <= $now) authResponse(409, 'The appointment has already started.');
    if ($collection === 'groomingReservations') {
        $slots = remsValidateGroomingCapacity($data, $row);
        if ($slots !== ($row['slots'] ?? [$row['time']])) authResponse(409, 'The original grooming slots are no longer available.');
        return;
    }
    $from = hotelDate($row['date']);
    $to = hotelDate($row['checkout']);
    if (!$from || !$to || $to <= $from) authResponse(409, 'Invalid hotel stay.');
    $cages = [];
    foreach ($row['pets'] ?? [] as $pet) {
        $cage = $pet['cage'] ?? '';
        if (!preg_match('/\AC-(?:0[1-9]|10)\z/', $cage) || isset($cages[$cage])) authResponse(409, 'Invalid cage allocation.');
        $cages[$cage] = true;
    }
    if (!$cages) authResponse(409, 'No cages allocated.');
    // REMS_BOOKING_STAFF_TEST_V1
    if (array_intersect_key($cages, remsHotelMaintenanceCages($data)))
        authResponse(409, 'An assigned cage is under maintenance.');
    foreach (remsHotelActiveHolds($data, $now) as $hold) {
        if ($hold['date'] >= $row['checkout'] || $hold['checkout'] <= $row['date']) continue;
        foreach ($hold['pets'] as $pet) {
            if (isset($cages[$pet['cage']])) authResponse(409, 'An assigned cage is no longer available.');
            if (($hold['username'] ?? '') === $row['username']) {
                foreach ($row['pets'] as $selected) {
                    if (strcasecmp($pet['name'], $selected['name']) === 0) authResponse(409, 'A pet has another overlapping stay.');
                }
            }
        }
    }
    for ($night = $from; $night < $to; $night = $night->modify('+1 day')) {
        if (remsHotelTestAvailability($data, $data['shop']['records'][APPOINTMENTS] ?? [], $night->format('Y-m-d'), $now) < count($cages))
            authResponse(409, 'Insufficient accommodation capacity for the assigned test cages.');
    }
}

function remsHandleCashierTestPayment(string $action): never
{
    $account = currentAccount();
    if (!$account || $account['role'] !== 'staff' || ($account['staffRole'] ?? '') !== 'booking')
        authResponse(403, 'Only Booking Staff can manage grooming and pet hotel test payments.');
    if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) ||
        !in_array($_SERVER['HTTP_HOST'] ?? '', ['127.0.0.1:8081', 'localhost:8081'], true))
            authResponse(403, 'Local testing only.');
    header('Cache-Control: no-store');
    $input = $action === 'cashier_test_payment_list' ? [] : shopInput('payment', 8000);
    $result = withShopData(in_array($action, ['cashier_test_payment_decide', 'cashier_test_balance_collect'], true),
        static function (array &$data) use ($account, $action, $input): array {
            requireModuleOnline($data, 'booking');
            $now = manilaNow();
            $collections = ['groomingReservations', 'hotelTestReservations'];
            if ($action === 'cashier_test_payment_list') {
                $rows = [];
                $balances = [];
                foreach ($collections as $collection) {
                    foreach ($data[$collection] ?? [] as $row) {
                        if (!is_array($row)) continue;
                        if (remsCashierTestPending($row, $now)) $rows[] = remsCashierTestSummary($row, $collection);
                        if (remsCashierTestBalancePending($row)) $balances[] = array_intersect_key(
                            remsCashierTestSummary($row, $collection),
                            array_flip(['id', 'date', 'time', 'checkout', 'service', 'total', 'amountPaid', 'remaining', 'status'])
                        );
                    }
                }
                usort($rows, static fn($a,$b) => strcmp($a['expiresAt'], $b['expiresAt']));
                usort($balances, static fn($a,$b) => strcmp($a['date'], $b['date']));
                return ['payments' => $rows, 'balances' => $balances];
            }
            $id = $input['id'] ?? null;
            if (!is_string($id) || !preg_match('/\A(?:GR|HT)-[A-F0-9]{16}\z/', $id)) authResponse(422, 'Invalid test reservation.');
            $collection = str_starts_with($id, 'GR-') ? 'groomingReservations' : 'hotelTestReservations';
            foreach ($data[$collection] ?? [] as $index => $row) {
                if (($row['id'] ?? '') !== $id) continue;
                if ($action === 'cashier_test_balance_collect') {
                    if (!remsCashierTestBalancePending($row))
                        authResponse(409, 'This test balance cannot be collected or has already been recorded.');
                    $amount = $input['amountCents'] ?? null;
                    if (!is_int($amount) || $amount !== $row['remaining'])
                        authResponse(422, 'Enter the exact remaining test balance.');
                    $row['balancePayment'] = [
                        'amount' => $amount, 'method' => 'cash',
                        'recordedBy' => $account['username'], 'recordedByRole' => 'booking', 'recordedAt' => $now->format(DATE_ATOM)
                    ];
                    $row['amountPaid'] += $amount;
                    $row['remaining'] = 0;
                    $row['history'][] = ['action' => 'Test final balance recorded', 'actor' => $account['username'],
                        'date' => $row['balancePayment']['recordedAt']];
                    $data[$collection][$index] = $row;
                    recordShopAudit($data, $account, 'Booking', 'TEST final balance recorded: ' . $id);
                    $data['revision']++;
                    return ['reservation' => remsCashierTestSummary($row, $collection)];
                }
                if (!remsCashierTestPending($row, $now)) authResponse(409, 'This test payment is no longer pending.');
                if ($action === 'cashier_test_payment_proof') return remsCashierTestProof($row);
                $decision = $input['decision'] ?? '';
                if (!in_array($decision, ['approve', 'reject'], true)) authResponse(422, 'Choose approve or reject.');
                $method = $row['paymentMethod'] ?? '';
                // A stale screen cannot act on a different submission.
                if (($input['reference'] ?? null) !== ($row['transactionReference'] ?? null) ||
                    ($input['method'] ?? null) !== $method ||
                    ($input['proofHash'] ?? null) !== ($row['paymentProof']['sha256'] ?? null))
                        authResponse(409, 'The submission changed. Refresh the list.');
                $reason = null;
                if ($decision === 'reject') {
                    $reason = $input['reason'] ?? '';
                    if (!is_string($reason) || trim($reason) === '' || strlen($reason) > 500) authResponse(422, 'Enter a rejection reason (maximum 500 bytes).');
                    $row['status'] = 'Payment Rejected';
                    $row['paymentStatus'] = 'Test Rejected';
                } else {
                    $amount = $input['amountCents'] ?? null;
                    $total = $row['total'] ?? null;
                    $deposit = $row['downPayment'] ?? null;
                    if (!is_int($deposit) || !is_int($total) || $deposit <= 0 || $deposit > $total ||
                        !is_int($amount) || $amount !== $deposit) authResponse(422, 'Enter the exact test down payment.');
                    if (!in_array($method, ['cash', 'gcash', 'qrph'], true)) authResponse(422, 'Invalid test payment method.');
                    if ($method !== 'cash') {
                        $proof = remsCashierTestProof($row);
                        if (($input['reviewedHash'] ?? null) !== $proof['sha256'])
                            authResponse(409, 'Open and review the current proof first.');
                        $ref = $row['transactionReference'] ?? '';
                        if (!is_string($ref) || !preg_match('/\ATEST-[A-Z0-9-]{4,64}\z/', $ref)) authResponse(422, 'Invalid fictional reference.');
                        foreach ($collections as $otherCollection) {
                            foreach ($data[$otherCollection] ?? [] as $otherIndex => $other) {
                                if ($otherCollection === $collection && $otherIndex === $index) continue;
                                if (($other['transactionReference'] ?? null) === $ref || in_array($ref, $other['usedTestReferences'] ?? [], true))
                                    authResponse(409, 'Duplicate test reference. Reject and request a unique reference.');
                            }
                        }
                    }
                    remsCashierTestCapacity($data, $collection, $index, $row, $now);
                    $row['status'] = 'Test Confirmed';
                    $row['paymentStatus'] = 'Test Verified';
                    $row['amountPaid'] = $amount;
                    $row['remaining'] = $total - $amount;
                }
                $row['verifiedBy'] = $account['username'];
                $row['verifiedByRole'] = 'booking';
                $row['verifiedAt'] = $now->format(DATE_ATOM);
                $row['rejectionReason'] = $reason === null ? null : trim($reason);
                $row['history'][] = ['action' => $decision === 'approve' ? 'Test payment approved' : 'Test payment rejected',
                    'actor' => $account['username'], 'date' => $row['verifiedAt'], 'reason' => $row['rejectionReason']];
                $data[$collection][$index] = $row;
                recordShopAudit($data, $account, 'Booking', 'TEST payment ' . $decision . ': ' . $id);
                $data['revision']++;
                return ['reservation' => remsCashierTestSummary($row, $collection)];
            }
            authResponse(404, 'Test reservation not found.');
        });
    authResponse(200, '', $result);
}

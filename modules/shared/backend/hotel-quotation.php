<?php
declare(strict_types=1);

require_once __DIR__ . '/test-cancellation.php';
// Provisional quote only; never reserves a cage or collects money.
function remsHotelQuotation(array $data, string $username, array $input): array
{
    $now = new DateTimeImmutable('now', new DateTimeZone('Asia/Manila'));
    $start = hotelDate($input['date'] ?? null);
    $end = hotelDate($input['checkout'] ?? null);
    $time = $input['time'] ?? '';
    if (!$start || !$end || $end <= $start || $end > $now->setTime(0,0)->modify('+60 days') || !in_array($time, CUSTOMER_SLOTS, true) || appointmentStart(['', '', ''.$start->format('Y-m-d'), $time]) <= $now) authResponse(422, 'Choose a valid future stay.');
    $account = $data['customerAccounts'][strtolower($username)] ?? null;
    $owner = null;
    foreach ($data['shop']['records']['Customers'] ?? [] as $row) if (($row[8] ?? '') === 'CUST-WEB-'.strtolower($username)) {
        $owner = $row[0];
        break;
    }
    if (!$account || $owner === null) authResponse(403, 'Customer record not found.');
    $items = $input['pets'] ?? null;
    if (!is_array($items) || !array_is_list($items) || count($items) < 1 || count($items) > 10) authResponse(422,'Select valid pets.');
    $rates = ['Small' => 30000, 'Medium' => 40000, 'Large' => 50000];
    $nights = $start->diff($end)->days;
    $seen = [];
    $pets = [];
    $total = 0;
    $appointments = $data['shop']['records'][APPOINTMENTS] ?? [];
    foreach ($items as $item) {
        if (!is_array($item) || !is_string($item['pet'] ?? null)) authResponse(422,'Invalid pet.');
        $key = strtolower(trim($item['pet']));
        $pet = null;
        foreach ($data['shop']['records']['Pets'] ?? [] as $row) if (($row[1] ?? null) === $owner && strtolower($row[0]) === $key && customerPetRegistered($row)) {
            $pet = $row;
            break;
        }
        $size = match ($account['petSizes'][$key] ?? '') {
            'Extra Small' => 'Small',
            'Extra Large' => 'Large',
            default => $account['petSizes'][$key] ?? ''
        };
        if (!$pet || isset($seen[$key]) || !in_array($pet[2],['Dog', 'Cat'],true) || !isset($rates[$size])) authResponse(422,'Choose distinct eligible registered pets.');
        $weight = $account['petWeights'][$key] ?? null;
        $maximum = $pet[2] === 'Dog' ? 40 : 8;
        if (!is_numeric($weight) || !is_finite((float)$weight) || (float)$weight <= 0 || (float)$weight > $maximum)
            authResponse(422,'This pet requires accommodation assessment by the shop.');
        $seen[$key] = true;
        $food = $item['food'] ?? '';
        $health = $item['health'] ?? '';
        $feeding = $item['feeding'] ?? '';
        $care = $item['care'] ?? '';
        if ($food !== 'own') {
            authResponse(422, $pet[0] . ': Standard online reservations require customer-provided food. Contact staff for other food arrangements.');
        }

        if ($health !== 'healthy') {
            authResponse(422, $pet[0] . ': Contact staff regarding the declared health condition before reserving.');
        }

        if (($item['declaration'] ?? false) !== true) {
            authResponse(422, $pet[0] . ': Please confirm the health and care declaration.');
        }

        if (!is_string($feeding) || strlen($feeding) > 500 ||
            !is_string($care) || strlen($care) > 500) {
            authResponse(422, $pet[0] . ': Check the additional care instructions.');
        }
        $subtotal = $rates[$size] * $nights;
        $total += $subtotal;
        $details = [];
        foreach (['diet' => 20, 'dietDetails' => 80, 'frequency' => 10, 'portion' => 80, 'schedule' => 100, 'healthDetails' => 200] as $field => $limit) {
            $value = $item[$field] ?? '';
            if (!is_string($value) || strlen($value) > $limit) authResponse(422,'Invalid care details.');
            $details[$field] = trim($value);
        }
        if (!in_array($details['diet'],['dry', 'wet', 'mixed', 'special', 'other'],true) || !in_array($details['frequency'],['1', '2', '3', 'custom'],true) || $details['portion'] === '' || (in_array($details['diet'],['special', 'other'],true) && $details['dietDetails'] === '') || ($details['frequency'] === 'custom' && $details['schedule'] === '')) authResponse(422,$pet[0].': Please complete the feeding requirements.');
        $pets[] = ['name' => $pet[0], 'size' => $size, 'rate' => $rates[$size], 'subtotal' => $subtotal, 'food' => $food, 'feeding' => $feeding, 'health' => $health, 'care' => $care, 'declaration' => true] + $details;
        $existing = array_filter($appointments,static fn($r) => strcasecmp((string)($r[0] ?? ''),$pet[0]) === 0);
        for ($night = $start; $night < $end; $night = $night->modify('+1 day')) if (hotelOccupiedOn($existing,$night->format('Y-m-d'),$now) > 0) authResponse(409,'A selected pet already has a stay during these dates.');
    }
    $remaining = 10;
    for ($night = $start; $night < $end; $night = $night->modify('+1 day')) $remaining = min($remaining,remsHotelTestAvailability($data,$appointments,$night->format('Y-m-d'),$now));
    foreach (remsHotelActiveHolds($data,$now) as $hold) {
        if ($hold['date'] >= $end->format('Y-m-d') || $hold['checkout'] <= $start->format('Y-m-d')) continue;
        if ($hold['username'] === strtolower($username)) foreach ($hold['pets'] as $held) if (isset($seen[strtolower($held['name'])])) authResponse(409,'A selected pet already has a test hold during this stay.');
    }
    if ($remaining < count($pets)) authResponse(409,'Not enough estimated accommodation capacity.');
    return ['customer' => $owner, 'pets' => $pets, 'nights' => $nights, 'total' => $total, 'downPayment' => intdiv($total,2), 'remaining' => $total - intdiv($total,2), 'available' => $remaining, 'provisional' => true];
}

// Test holds use a separate state collection, never real appointment or sales rows.
function remsHotelActiveHolds(array $data, DateTimeImmutable $now): array
{
    // REMS_BOOKING_STAFF_TEST_V1
    $holds = [];
    foreach ($data['hotelTestReservations'] ?? [] as $row) {
        if (!is_array($row) || !remsHotelHoldIsActive($row, $now)) continue;
        if (($row['status'] ?? '') === 'Test Checked In' && $row['checkout'] <= $now->format('Y-m-d')) {
            // Do not release an overdue occupied cage before actual check-out.
            // This is an availability copy; the original checkout date remains unchanged.
            $row['checkout'] = '9999-12-31';
        }
        $holds[] = $row;
    }
    return $holds;
}
function remsHotelMaintenanceCages(array $data): array
{
    $maintenance = [];
    foreach ($data['hotelCageMaintenance'] ?? [] as $id => $enabled) {
        if ($enabled === true && is_string($id) && preg_match('/\AC-(?:0[1-9]|10)\z/', $id)) {
            $maintenance[$id] = true;
        }
    }
    return $maintenance;
}

function remsHotelHeldCount(array $data,string $night,DateTimeImmutable $now): int
{
    $count = 0;
    foreach (remsHotelActiveHolds($data,$now) as $r) if ($r['date'] <= $night && $night < $r['checkout']) $count += count($r['pets']);
    return $count;
}
function remsHotelCreateTestHold(array &$data,string $username,array $input): array
{
    if (($input['developmentTest'] ?? false) !== true || ($input['agreement'] ?? false) !== true) authResponse(422,'Accept the test reservation agreement.');
    $now = new DateTimeImmutable('now',new DateTimeZone('Asia/Manila'));
    $method = $input['paymentMethod'] ?? '';
    if (!in_array($method,['cash', 'gcash', 'qrph'],true)) authResponse(422,'Select a test payment method.');
    $transaction = null;
    $proof = null;
    if ($method !== 'cash') {
        $transaction = $input['transactionReference'] ?? null;
        $encoded = $input['paymentProof'] ?? null;
        if (!is_string($transaction) || !preg_match('/\ATEST-[A-Z0-9-]{4,64}\z/',$transaction)) authResponse(422,'Use a fictional TEST- reference.');
        if (!is_string($encoded) || strlen($encoded) > 7000000 || !preg_match('~\Adata:(image/(?:jpeg|png));base64,([A-Za-z0-9+/]+=*)\z~',$encoded,$parts)) authResponse(422,'Choose a JPG or PNG test image up to 5 MB.');
        $bytes = base64_decode($parts[2],true);
        $image = $bytes === false ? false : @getimagesizefromstring($bytes);
        if ($image === false || strlen($bytes) > 5242880 || $image['mime'] !== $parts[1] || $image[0] * $image[1] > 20000000) authResponse(422,'Invalid test image.');
        foreach (['hotelTestReservations', 'groomingReservations'] as $collection) foreach ($data[$collection] ?? [] as $previous) if (($previous['transactionReference'] ?? null) === $transaction) authResponse(409,'Test reference already used.');
        $proof = ['mime' => $parts[1], 'sha256' => hash('sha256',$bytes), 'bytes' => strlen($bytes), 'imageData' => $encoded];
    }
    $q = remsHotelQuotation($data,$username,$input);
    $start = $input['date'];
    $end = $input['checkout'];
    $used = remsHotelMaintenanceCages($data);
    $legacy = 0;
    foreach (remsHotelActiveHolds($data,$now) as $r) if ($r['date'] < $end && $r['checkout'] > $start) foreach ($r['pets'] as $p) $used[$p['cage']] = true;
    // Reserve provisional capacity for legacy stays throughout the test reservation.
    for ($d = hotelDate($start); $d < hotelDate($end); $d = $d->modify('+1 day')) $legacy = max($legacy,hotelOccupiedOn($data['shop']['records'][APPOINTMENTS] ?? [],$d->format('Y-m-d'),$now));
    // Legacy capacity is deducted from the free cage pool below.
    $free = [];
    for ($i = 1; $i <= 10; $i++) {
        $c = sprintf('C-%02d',$i);
        if (!isset($used[$c]))$free[] = $c;
    }
    $free = array_slice($free, 0, max(0, count($free) - $legacy));
    if (count($free) < count($q['pets'])) authResponse(409,'Not enough cages available throughout the stay.');
    foreach ($data['hotelTestReservations'] ?? [] as $i => $r) if (is_array($r) && ($r['developmentTest'] ?? false) === true && remsHotelEffectiveStatus($r,$now) === 'Expired' && ($r['status'] ?? '') !== 'Expired') $data['hotelTestReservations'][$i]['status'] = 'Expired';
    foreach ($q['pets'] as $i => &$p) $p['cage'] = $free[$i];
    unset($p);
    $expires = min($now->modify('+30 minutes')->getTimestamp(),appointmentStart(['', '', $start, $input['time']])->getTimestamp());
    $r = $q + ['id' => 'HT-'.strtoupper(bin2hex(random_bytes(8))), 'username' => strtolower($username), 'date' => $start, 'checkout' => $end, 'time' => $input['time'], 'status' => $method === 'cash' ? 'Awaiting Payment' : 'Pending Payment Verification', 'paymentStatus' => $method === 'cash' ? 'Unpaid' : 'Test Proof Submitted', 'paymentMethod' => $method, 'transactionReference' => $transaction, 'paymentProof' => $proof, 'amountPaid' => 0, 'developmentTest' => true, 'agreementAcceptedAt' => $now->format(DATE_ATOM), 'expiresAt' => date(DATE_ATOM,$expires), 'createdAt' => $now->format(DATE_ATOM)];
    $data['hotelTestReservations'][] = $r;
    $data['revision']++;
    return remsHotelPublicReservation($r, $now);
}

// Customer-facing test reservation lifecycle. No real payment or confirmation is generated.
function remsHotelEffectiveStatus(array $row, DateTimeImmutable $now): string
{
    $status = (string)($row['status'] ?? 'Unknown');
    if (in_array($status, ['Test Hold', 'Awaiting Payment', 'Pending Payment Verification'], true)) {
        $expires = strtotime((string)($row['expiresAt'] ?? ''));
        if ($expires === false || $expires <= $now->getTimestamp()) return 'Expired';
    }
    return $status;
}

function remsHotelHoldIsActive(array $row, DateTimeImmutable $now): bool
{
    return ($row['developmentTest'] ?? false) === true
        // REMS_CASHIER_TEST_PAYMENT_V1: keep confirmed cages until checkout.
        && (in_array(remsHotelEffectiveStatus($row, $now), ['Test Hold', 'Awaiting Payment', 'Pending Payment Verification'], true)
            || (($row['status'] ?? '') === 'Test Confirmed' && ($row['checkout'] ?? '') > $now->format('Y-m-d'))
            || ($row['status'] ?? '') === 'Test Checked In');
}

function remsHotelTestAvailableCageIds(array $data, array $appointments, string $night, DateTimeImmutable $now): array
{
    // Local simulation only: unnumbered legacy stays reserve capacity, not actual cage IDs.
    $used = remsHotelMaintenanceCages($data);

    foreach (remsHotelActiveHolds($data, $now) as $row) {
        if ($row['date'] <= $night && $night < $row['checkout']) {
            foreach ($row['pets'] ?? [] as $pet) {
                if (!empty($pet['cage'])) $used[$pet['cage']] = true;
            }
        }
    }

    $free = [];
    for ($i = 1; $i <= 10; $i++) {
        $id = sprintf('C-%02d', $i);
        if (!isset($used[$id])) $free[] = $id;
    }

    $capacity = max(0, 10
        - count(remsHotelMaintenanceCages($data))
        - remsHotelHeldCount($data, $night, $now)
        - hotelOccupiedOn($appointments, $night, $now));

    return array_slice($free, 0, $capacity);
}

function remsHotelTestAvailability(array $data, array $appointments, string $night, DateTimeImmutable $now): int
{
    return count(remsHotelTestAvailableCageIds($data, $appointments, $night, $now));
}

function remsHotelTestCapacityValid(array $data, array $appointments, string $night, DateTimeImmutable $now): bool
{
    return count(remsHotelMaintenanceCages($data))
        + remsHotelHeldCount($data, $night, $now)
        + hotelOccupiedOn($appointments, $night, $now) <= 10;
}

function remsHotelPublicReservation(array $row, DateTimeImmutable $now): array
{
    $fields = ['id', 'customer', 'date', 'checkout', 'time', 'nights', 'total', 'downPayment', 'remaining', 'amountPaid',
        'paymentMethod', 'paymentStatus', 'transactionReference', 'status', 'expiresAt', 'createdAt', 'developmentTest',
        'cancellationReason', 'cancelledAt', 'provisional', 'rejectionReason', 'testRefundAmount', 'testRefundStatus', 'testCancellationPolicy'];
    $public = array_intersect_key($row, array_flip($fields));
    $public['status'] = remsHotelEffectiveStatus($row, $now);
    $public['canCancel'] = remsTestCancellationAllowed($row, $now, 'customer');
    $petFields = ['name', 'size', 'rate', 'subtotal', 'food', 'feeding', 'health', 'care', 'declaration',
        'diet', 'dietDetails', 'frequency', 'portion', 'schedule', 'healthDetails'];
    $public['pets'] = array_values(array_map(
        static fn(array $pet): array => array_intersect_key($pet, array_flip($petFields)),
        $row['pets'] ?? []
    ));
    return $public;
}

function remsCustomerHotelReservations(array $data, string $username, DateTimeImmutable $now): array
{
    $rows = [];
    foreach ($data['hotelTestReservations'] ?? [] as $row) {
        if (!is_array($row) || ($row['username'] ?? '') !== strtolower($username) || ($row['developmentTest'] ?? false) !== true) continue;
        $rows[] = remsHotelPublicReservation($row, $now);
    }
    return array_reverse($rows);
}

function remsCancelHotelTestHold(array &$data, string $username, array $input, DateTimeImmutable $now): array
{
    $reference = $input['reference'] ?? null;
    $reason = $input['reason'] ?? null;
    if (!is_string($reference) || !preg_match('/\AHT-[A-F0-9]{16}\z/', $reference)) authResponse(422, 'Choose a valid hotel reservation.');
    if (!is_string($reason) || trim($reason) === '' || strlen($reason) > 500) authResponse(422, 'Enter a cancellation reason (maximum 500 bytes).');
    foreach ($data['hotelTestReservations'] ?? [] as $index => $row) {
        if (!is_array($row) || ($row['id'] ?? '') !== $reference || ($row['username'] ?? '') !== strtolower($username)) continue;
        $row = remsApplyTestCancellation($row, $reason, $now, strtolower($username), 'customer');
        $data['hotelTestReservations'][$index] = $row;
        $data['revision']++;
        return remsHotelPublicReservation($row, $now);
    }
    authResponse(404, 'Reservation not found.');
}

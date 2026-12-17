<?php
declare(strict_types=1);

// REMS_BOOKING_STAFF_TEST_V1 - test reservations stay separate from actual shop records.
require_once __DIR__ . '/grooming-payment.php';
require_once __DIR__ . '/hotel-quotation.php';

function remsBookingTestLegacyWithinHorizon(array $data, DateTimeImmutable $now): bool
{
    $appointments = $data['shop']['records'][APPOINTMENTS] ?? [];
    for ($day = 0; $day <= 60; $day++) {
        if (hotelOccupiedOn($appointments, $now->modify("+$day days")->format('Y-m-d'), $now) > 0) return true;
    }
    return false;
}

function remsBookingTestMaintenanceCapacity(array $data, string $id, DateTimeImmutable $now): bool
{
    $data['hotelCageMaintenance'][$id] = true;
    $appointments = $data['shop']['records'][APPOINTMENTS] ?? [];

    for ($i = 0; $i <= 60; $i++) {
        $night = $now->modify("+$i days")->format('Y-m-d');
        if (!remsHotelTestCapacityValid($data, $appointments, $night, $now)) return false;
    }

    return true;
}

function remsBookingTestCages(array $data, DateTimeImmutable $now, string $night): array
{
    $maintenance = remsHotelMaintenanceCages($data);
    $active = remsHotelActiveHolds($data, $now);
    $legacy = hotelOccupiedOn($data['shop']['records'][APPOINTMENTS] ?? [], $night, $now) > 0;
    $availableIds = remsHotelTestAvailableCageIds($data, $data['shop']['records'][APPOINTMENTS] ?? [], $night, $now);
    $today = $now->format('Y-m-d');
    $cages = [];
    for ($i = 1; $i <= 10; $i++) {
        $id = sprintf('C-%02d', $i);
        $inUse = false;
        $occupants = [];
        foreach ($active as $row) {
            foreach ($row['pets'] ?? [] as $pet) {
                if (($pet['cage'] ?? '') !== $id) continue;
                $inUse = true;
                if ($row['date'] <= $night && $night < $row['checkout']) {
                    $occupants[] = [
                        'reference' => $row['id'],
                        'occupied' => ($row['status'] ?? '') === 'Test Checked In' && $night === $today
                    ];
                }
            }
        }
        $status = 'Available';
        if (isset($maintenance[$id])) $status = 'Under Maintenance';
        elseif ($occupants) $status = in_array(true, array_column($occupants, 'occupied'), true) ? 'Occupied' : 'Reserved';
        elseif (!in_array($id, $availableIds, true)) $status = 'Legacy capacity reserved';
        $cages[] = [
            'id' => $id, 'status' => $status,
            'references' => array_values(array_unique(array_column($occupants, 'reference'))),
            'canMaintain' => !$inUse && !isset($maintenance[$id]) && remsBookingTestMaintenanceCapacity($data, $id, $now),
            'canReopen' => isset($maintenance[$id])
        ];
    }
    return $cages;
}

function remsBookingTestRows(array $data, DateTimeImmutable $now): array
{
    $rows = [];
    foreach (['groomingReservations', 'hotelTestReservations'] as $collection) {
        foreach ($data[$collection] ?? [] as $row) {
            if (($row['developmentTest'] ?? false) !== true ||
                !in_array($row['status'] ?? '', ['Test Confirmed', 'Test Checked In', 'Test Completed'], true) ||
                ($row['paymentStatus'] ?? '') !== 'Test Verified') continue;
            $hotel = $collection === 'hotelTestReservations';
            $fields = ['id', 'customer', 'date', 'time', 'checkout', 'total', 'downPayment', 'amountPaid', 'remaining', 'status', 'paymentStatus'];
            $public = array_intersect_key($row, array_flip($fields));
            $public['service'] = $hotel ? 'Pet Hotel' : 'Grooming';
            $public['pets'] = [];
            foreach ($row['pets'] ?? [] as $pet) {
                $public['pets'][] = array_intersect_key($pet, array_flip(['name', 'pet', 'size', 'cage']));
            }
            $today = $now->format('Y-m-d');
            $public['canCheckIn'] = $hotel && $row['status'] === 'Test Confirmed' &&
                $row['date'] <= $today && $row['checkout'] > $today;
            $public['canCheckOut'] = $hotel && $row['status'] === 'Test Checked In';
            $public['canLateCancel'] = remsTestCancellationAllowed($row, $now, 'late_cancel');
            $public['canNoShow'] = remsTestCancellationAllowed($row, $now, 'no_show');
            $rows[] = $public;
        }
    }
    usort($rows, static fn($a,$b) => strcmp($b['date'] . ' ' . $b['time'], $a['date'] . ' ' . $a['time']));
    return $rows;
}

function remsHandleBookingStaffTest(string $action): never
{
    $account = currentAccount();
    if (!$account || $account['role'] !== 'staff' || ($account['staffRole'] ?? '') !== 'booking')
        authResponse(403, 'Only Booking Staff can manage test bookings and cage statuses.');
    if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) ||
        !in_array($_SERVER['HTTP_HOST'] ?? '', ['127.0.0.1:8081', 'localhost:8081'], true))
            authResponse(403, 'Local testing only.');
    header('Cache-Control: no-store');
    $input = shopInput('booking', 8000);
    $result = withShopData($action !== 'booking_test_read',
        static function (array &$data) use ($account, $action, $input): array {
            requireModuleOnline($data, 'booking');
            $now = manilaNow();
            $today = $now->format('Y-m-d');
            if ($action === 'booking_test_read') {
                $night = $input['night'] ?? $today;
                if (!is_string($night) || !hotelDate($night) || $night < $today ||
                    $night > $now->modify('+60 days')->format('Y-m-d')) authResponse(422, 'Choose a date within the next 60 days.');
                return ['bookings' => remsBookingTestRows($data, $now),
                    'night' => $night, 'today' => $today, 'maxNight' => $now->modify('+60 days')->format('Y-m-d'),
                    'cages' => remsBookingTestCages($data, $now, $night)];
            }
            if ($action === 'booking_test_cage_status') {
                $id = $input['id'] ?? '';
                $target = $input['status'] ?? '';
                if (!is_string($id) || !preg_match('/\AC-(?:0[1-9]|10)\z/', $id) ||
                    !in_array($target, ['Under Maintenance', 'Available'], true)) authResponse(422, 'Invalid cage or status.');
                $maintenance = remsHotelMaintenanceCages($data);
                if ($target === 'Under Maintenance') {
                    if (isset($maintenance[$id])) authResponse(409, 'Cage is already under maintenance.');
                    foreach (remsHotelActiveHolds($data, $now) as $hold) {
                        foreach ($hold['pets'] ?? [] as $pet)
                            if (($pet['cage'] ?? '') === $id) authResponse(409, 'Cage has a live hold or reservation. Release the booking first.');
                    }
                    if (!remsBookingTestMaintenanceCapacity($data, $id, $now))
                        authResponse(409, 'Maintenance would leave insufficient accommodation capacity.');
                    $data['hotelCageMaintenance'][$id] = true;
                } else {
                    if (!isset($maintenance[$id])) authResponse(409, 'Cage is not under maintenance.');
                    unset($data['hotelCageMaintenance'][$id]);
                }
                recordShopAudit($data, $account, 'Booking', 'TEST cage ' . $id . ': ' . $target);
                $data['revision']++;
                return ['notice' => 'Test cage status updated.'];
            }
            if ($action === 'booking_test_close_reservation') {
                $id = $input['id'] ?? '';
                $mode = $input['operation'] ?? '';
                if (!is_string($id) || !preg_match('/\A(?:GR|HT)-[A-F0-9]{16}\z/', $id) || !in_array($mode, ['late_cancel', 'no_show'], true))
                    authResponse(422, 'Invalid test cancellation action.');
                $collection = str_starts_with($id, 'HT-') ? 'hotelTestReservations' : 'groomingReservations';
                foreach ($data[$collection] ?? [] as $index => $row) {
                    if (($row['id'] ?? '') !== $id) continue;
                    $row = remsApplyTestCancellation($row, $input['reason'] ?? null, $now, $account['username'], $mode);
                    $data[$collection][$index] = $row;
                    recordShopAudit($data, $account, 'Booking', 'TEST ' . $mode . ': ' . $id);
                    $data['revision']++;
                    return ['notice' => 'Test cancellation recorded. No real refund.'];
                }
                authResponse(404, 'Test booking not found.');
            }
            $id = $input['id'] ?? '';
            $operation = $input['operation'] ?? '';
            if (!is_string($id) || !preg_match('/\AHT-[A-F0-9]{16}\z/', $id) ||
                !in_array($operation, ['checkin', 'checkout'], true)) authResponse(422, 'Invalid hotel booking action.');
            foreach ($data['hotelTestReservations'] ?? [] as $index => $row) {
                if (($row['id'] ?? '') !== $id) continue;
                if (($row['developmentTest'] ?? false) !== true || ($row['paymentStatus'] ?? '') !== 'Test Verified' ||
                    (int)($row['amountPaid'] ?? 0) <= 0) authResponse(409, 'Only verified test bookings can be managed here.');
                if ($operation === 'checkin') {
                    if (($row['status'] ?? '') !== 'Test Confirmed' || $row['date'] > $today || $row['checkout'] <= $today)
                        authResponse(409, 'Check-in is allowed only during the reserved stay.');
                    $cages = [];
                    foreach ($row['pets'] ?? [] as $pet) {
                        $cage = $pet['cage'] ?? '';
                        if (!preg_match('/\AC-(?:0[1-9]|10)\z/', $cage) || isset($cages[$cage])) authResponse(409, 'Invalid cage assignment.');
                        $cages[$cage] = true;
                    }
                    if (!$cages || array_intersect_key($cages, remsHotelMaintenanceCages($data))) authResponse(409, 'An assigned cage is unavailable.');
                    if (!remsHotelTestCapacityValid($data, $data['shop']['records'][APPOINTMENTS] ?? [], $today, $now))
                        authResponse(409, 'Insufficient accommodation capacity for check-in.');
                    foreach (remsHotelActiveHolds($data, $now) as $hold) {
                        if (($hold['id'] ?? '') === $id) continue;
                        // An overdue occupant must check out before another pet can enter the cage.
                        if (($hold['status'] ?? '') !== 'Test Checked In' &&
                            !($hold['date'] <= $today && $today < $hold['checkout'])) continue;
                        foreach ($hold['pets'] ?? [] as $pet)
                            if (isset($cages[$pet['cage'] ?? ''])) authResponse(409, 'Another booking is using an assigned cage.');
                    }
                    $row['status'] = 'Test Checked In';
                    $row['checkedInAt'] = $now->format(DATE_ATOM);
                } else {
                    if (($row['status'] ?? '') !== 'Test Checked In') authResponse(409, 'Only checked-in test stays can be checked out.');
                    $row['status'] = 'Test Completed';
                    $row['checkedOutAt'] = $now->format(DATE_ATOM);
                }
                $row['history'][] = ['action' => $operation === 'checkin' ? 'Test hotel check-in' : 'Test hotel check-out',
                    'actor' => $account['username'], 'date' => $now->format(DATE_ATOM)];
                $data['hotelTestReservations'][$index] = $row;
                recordShopAudit($data, $account, 'Booking', 'TEST hotel ' . $operation . ': ' . $id);
                $data['revision']++;
                return ['notice' => $operation === 'checkin' ? 'Test stay checked in.' : 'Test stay checked out.'];
            }
            authResponse(404, 'Test booking not found.');
        });
    authResponse(200, '', $result);
}

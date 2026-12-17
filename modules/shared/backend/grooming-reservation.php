<?php
declare(strict_types=1);

require_once __DIR__ . '/grooming-pricing.php';

function remsGroomingQuotation(
    array $data,
    string $username,
    array $input
): array {
    $account = $data['customerAccounts'][strtolower($username)] ?? null;

    if (!$account) {
        authResponse(403, 'Customer account not found.');
    }

    $catalog = remsGroomingCatalog();
    $items = $input['pets'] ?? [];

    if (!is_array($items) ||
        !array_is_list($items) ||
        count($items) < 1 ||
        count($items) > 10) {
        authResponse(422, 'Select valid registered pets.');
    }

    if (($input['agreement'] ?? false) !== true) {
        authResponse(422, 'Accept the Grooming Agreement.');
    }

    $owner = null;

    foreach ($data['shop']['records']['Customers'] ?? [] as $row) {
        if (($row[8] ?? '') === 'CUST-WEB-' . strtolower($username)) {
            $owner = $row[0];
            break;
        }
    }

    if ($owner === null) {
        authResponse(422, 'Customer record not found.');
    }

    $registered = [];

    foreach ($data['shop']['records']['Pets'] ?? [] as $row) {
        if (($row[1] ?? '') !== $owner) {
            continue;
        }

        if (!customerPetRegistered($row)) {
            continue;
        }

        $key = strtolower($row[0]);

        $registered[$key] = [
            'name' => $row[0],
            'species' => $row[2],
            'breed' => $row[3] ?? '',
            'size' => match ($account['petSizes'][$key] ?? '') {
                'Extra Small' => 'Small', 'Extra Large' => 'Large', default => $account['petSizes'][$key] ?? ''
            },
            'weightKg' => $account['petWeights'][$key] ?? null
        ];
    }

    $seen = [];
    $details = [];
    $total = 0;

    foreach ($items as $item) {
        if (!is_array($item)) {
            authResponse(422, 'Invalid pet details.');
        }

        $name = $item['pet'] ?? '';
        $service = $item['service'] ?? '';
        $style = $item['style'] ?? '';
        $health = $item['health'] ?? '';
        $addons = $item['addons'] ?? '';
        $instructions = $item['instructions'] ?? '';
        if (!is_string($instructions) || strlen($instructions) > 500) authResponse(422, 'Invalid grooming instructions.');

        foreach ([$name, $service, $style, $health, $addons] as $value) {
            if (!is_string($value) || strlen($value) > 500) {
                authResponse(422, 'Invalid grooming information.');
            }
        }

        $key = strtolower(trim($name));

        if (!isset($registered[$key])) {
            authResponse(422, 'Choose a pet registered in your account.');
        }

        if (isset($seen[$key])) {
            authResponse(422, 'A pet cannot be selected twice.');
        }

        $seen[$key] = true;
        $pet = $registered[$key];

        if (str_contains($service, 'Full Grooming') &&
            trim($style) === '') {
            authResponse(422, 'Choose a grooming style.');
        }

        if ($health !== 'No known concerns' ||
            trim($addons) !== '') {
            authResponse(422, 'This pet requires staff assessment or a quotation.');
        }

        if (($item['declaration'] ?? false) !== true) {
            authResponse(422, 'Complete the pet health declaration.');
        }

        $price = remsGroomingPrice($pet, $service);

        if ($price === null || $price <= 0) {
            authResponse(422, 'A grooming service requires staff quotation.');
        }

        $details[] = array_merge($pet, [
            'service' => $service,
            'style' => trim($style),
            'instructions' => trim($instructions),
            'health' => $health,
            'declaration' => true,
            'subtotal' => $price
        ]);

        $total += $price;
    }

    $date = $input['date'] ?? '';
    $time = $input['time'] ?? '';
    $now = manilaNow();

    if (!is_string($date) ||
        !preg_match('/\A\d{4}-\d{2}-\d{2}\z/', $date) ||
        !in_array($time, CUSTOMER_SLOTS, true)) {
        authResponse(422, 'Choose a valid appointment schedule.');
    }

    $parsed = DateTimeImmutable::createFromFormat(
        '!Y-m-d',
        $date,
        $now->getTimezone()
    );

    if (!$parsed ||
        $parsed->format('Y-m-d') !== $date ||
        $date > $now->modify('+59 days')->format('Y-m-d') ||
        $date . ' ' . $time <= $now->format('Y-m-d H:i')) {
        authResponse(422, 'Choose an available future appointment.');
    }

    $counts = remsGroomingScheduleCounts(
        $data,
        $data['shop']['records'][APPOINTMENTS] ?? []
    );

    $day = $counts[$date] ?? [
        'total' => 0,
        'slots' => []
    ];

    if ($day['total'] >= DAILY_BOOKING_LIMIT ||
        isset($day['slots'][$time])) {
        authResponse(409, 'That schedule is no longer available.');
    }

    $slots = remsValidateGroomingCapacity($data, ['date' => $date, 'time' => $time, 'pets' => $details]);
    return [
        'slots' => $slots,
        'customer' => $account['name'],
        'date' => $date,
        'time' => $time,
        'service' => 'Grooming',
        'pets' => $details,
        'pricingVersion' => $catalog['version'],
        'pricingApproved' => $catalog['approved'],
        'downPaymentPercent' => $catalog['downPaymentPercent'],
        'agreementAccepted' => true,
        'paymentStatus' => 'Unpaid',
        'bookingStatus' => 'Draft',
        ...remsGroomingPaymentBreakdown($total)
    ];
}

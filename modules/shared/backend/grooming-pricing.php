<?php
declare(strict_types=1);

function remsGroomingCatalog(): array
{
    return [
        'version' => 'development-3-sizes',
        'approved' => false,
        'downPaymentPercent' => 50,

        'services' => [
            'Dog Full Grooming' => [
                'species' => 'Dog',
                'pricing' => 'size',
                'rates' => [
                    'Small' => 70000,
                    'Medium' => 90000,
                    'Large' => 110000,
                ],
            ],

            'Bath & Blow-Dry' => [
                'species' => 'Dog',
                'pricing' => 'size',
                'maxWeightKg' => 40,
                'rates' => [
                    'Small' => 35000,
                    'Medium' => 55000,
                    'Large' => 75000,
                ],
            ],

            'Dematting' => [
                'species' => 'Dog',
                'pricing' => 'size',
                'maxWeightKg' => 40,
                'rates' => [
                    'Small' => 60000,
                    'Medium' => 80000,
                    'Large' => 100000,
                ],
            ],

            'Cat Full Grooming' => [
                'species' => 'Cat',
                'pricing' => 'size',
                'maxWeightKg' => 10,
                'rates' => [
                    'Small' => 90000,
                    'Medium' => 90000,
                    'Large' => 110000,
                ],
            ],

            'Medicated Bath & Blow-Dry' => [
                'species' => 'Dog',
                'pricing' => 'size',
                'maxWeightKg' => 30,
                'rates' => [
                    'Small' => 30000,
                    'Medium' => 50000,
                    'Large' => 70000,
                ],
            ],
        ],
    ];
}

function remsGroomingPrice(
    array $pet,
    string $service
): ?int {
    $catalog = remsGroomingCatalog();
    $entry = $catalog['services'][$service] ?? null;

    if (!$entry ||
        ($pet['species'] ?? '') !== $entry['species']) {
        return null;
    }

    if ($entry['pricing'] === 'size') {
        $weight = $pet['weightKg'] ?? null;
        if (!is_numeric($weight) || !is_finite((float)$weight) ||
            (float)$weight <= 0 || (float)$weight > ($entry['maxWeightKg'] ?? 150)) {
            return null;
        }
        return $entry['rates'][$pet['size'] ?? ''] ?? null;
    }

    $weight = $pet['weightKg'] ?? null;

    if (!is_numeric($weight) || (float) $weight <= 0) {
        return null;
    }

    $weight = round((float) $weight, 2);

    foreach ($entry['bands'] as $band) {
        $withinMaximum = !empty($band['exclusiveMax'])
            ? $weight < $band['max']
            : $weight <= $band['max'];

        if ($weight >= $band['min'] && $withinMaximum) {
            return $band['price'];
        }
    }

    return null;
}

function remsGroomingPaymentBreakdown(int $total): array
{
    if ($total < 0) {
        throw new InvalidArgumentException('Invalid grooming total.');
    }

    $percent = remsGroomingCatalog()['downPaymentPercent'];

    $downPayment = intdiv(($total * $percent) + 50, 100);

    return [
        'total' => $total,
        'downPayment' => $downPayment,
        'remaining' => $total - $downPayment,
    ];
}

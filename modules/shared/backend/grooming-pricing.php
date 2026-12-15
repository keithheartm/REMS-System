<?php
declare(strict_types=1);

function remsGroomingCatalog(): array
{
    return [
        'version' => 'development-1',
        'approved' => false,
        'downPaymentPercent' => 50,

        'services' => [
            'Dog Full Grooming' => [
                'species' => 'Dog',
                'pricing' => 'size',
                'rates' => [
                    'Extra Small' => 70000,
                    'Small' => 70000,
                    'Medium' => 90000,
                    'Large' => 110000,
                    'Extra Large' => 140000,
                ],
            ],

            'Bath & Blow-Dry' => [
                'species' => 'Dog',
                'pricing' => 'size',
                'rates' => [
                    'Extra Small' => 35000,
                    'Small' => 35000,
                    'Medium' => 55000,
                    'Large' => 75000,
                ],
            ],

            'Dematting' => [
                'species' => 'Dog',
                'pricing' => 'size',
                'rates' => [
                    'Extra Small' => 60000,
                    'Small' => 60000,
                    'Medium' => 80000,
                    'Large' => 100000,
                ],
            ],

            'Cat Full Grooming' => [
                'species' => 'Cat',
                'pricing' => 'weight',
                'bands' => [
                    ['min' => 0.01, 'max' => 6, 'price' => 90000, 'exclusiveMax' => true],
                    ['min' => 6, 'max' => 10, 'price' => 110000],
                ],
            ],

            'Medicated Bath & Blow-Dry' => [
                'species' => 'Dog',
                'pricing' => 'weight',
                'bands' => [
                    ['min' => 0.01, 'max' => 10, 'price' => 30000],
                    ['min' => 10.01, 'max' => 20, 'price' => 50000],
                    ['min' => 20.01, 'max' => 30, 'price' => 70000],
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
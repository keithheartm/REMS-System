<?php
declare(strict_types=1);

// REMS_TEST_CANCELLATION_V1. Amounts are integer centavos; no real refund or sale is written.
function remsTestCancellationLocal(): bool
{
    return in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)
        && in_array($_SERVER['HTTP_HOST'] ?? '', ['127.0.0.1:8081', 'localhost:8081'], true);
}

function remsTestCancellationStart(array $row): ?DateTimeImmutable
{
    $date = $row['date'] ?? null;
    $time = $row['time'] ?? null;
    if (!is_string($date) || !is_string($time)) return null;
    $value = $date . ' ' . $time;
    if (!preg_match('/\A[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}\z/', $value)) return null;
    $start = DateTimeImmutable::createFromFormat('!Y-m-d H:i', $value, new DateTimeZone('Asia/Manila'));
    return $start && $start->format('Y-m-d H:i') === $value ? $start : null;
}

function remsTestCancellationAllowed(array $row, DateTimeImmutable $now, string $mode): bool
{
    if (!remsTestCancellationLocal() || ($row['developmentTest'] ?? false) !== true || isset($row['cancelledAt'])) return false;
    $start = remsTestCancellationStart($row);
    if (!$start) return false;
    $seconds = $start->getTimestamp() - $now->getTimestamp();
    $status = $row['status'] ?? '';
    $paid = $row['amountPaid'] ?? null;
    if ($status !== 'Test Confirmed') {
        $expires = strtotime((string)($row['expiresAt'] ?? ''));
        return $mode === 'customer' && $paid === 0 && $seconds > 0 && $expires !== false && $expires > $now->getTimestamp()
            && in_array($status, ['Test Hold', 'Awaiting Payment', 'Pending Payment Verification', 'Payment Rejected'], true);
    }
    $deposit = $row['downPayment'] ?? null;
    $total = $row['total'] ?? null;
    $remaining = $row['remaining'] ?? null;
    if (($row['paymentStatus'] ?? '') !== 'Test Verified' || !is_int($paid) || !is_int($deposit) || !is_int($total) || !is_int($remaining)
        || $deposit <= 0 || $paid < $deposit || $paid > $total || $remaining !== $total - $paid) return false;
    return match ($mode) {
        'customer' => $seconds >= 86400,
        'late_cancel' => $seconds > 0 && $seconds < 86400,
        'no_show' => $seconds <= -900,
        default => false
    };
}

function remsApplyTestCancellation(array $row, mixed $reason, DateTimeImmutable $now, string $actor, string $mode): array
{
    if (!remsTestCancellationLocal()) authResponse(403, 'Local testing only.');
    if (!is_string($reason) || trim($reason) === '' || strlen($reason) > 500)
        authResponse(422, 'Enter a cancellation reason (maximum 500 bytes).');
    if (!remsTestCancellationAllowed($row, $now, $mode))
        authResponse(409, 'This reservation cannot be cancelled here. Confirmed bookings need at least 24 hours notice; Booking Staff handles late cancellations and no-shows.');
    $paid = $row['amountPaid'];
    $refund = $mode === 'customer' ? $paid : max(0, $paid - $row['downPayment']);
    $row['status'] = $mode === 'no_show' ? 'Cancelled - No-show' : 'Cancelled';
    $row['cancellationReason'] = trim($reason);
    $row['cancelledAt'] = $now->format(DATE_ATOM);
    $row['testRefundAmount'] = $refund;
    $row['testRefundStatus'] = $refund > 0 ? 'Test refund recorded' : ($paid > 0 ? 'Test deposit retained' : 'No payment to refund');
    $event = match ($mode) {
        'customer' => 'Customer cancelled',
        'late_cancel' => 'Test late cancellation',
        'no_show' => 'Test no-show'
    };
    $row['testCancellationPolicy'] = 'Test only: 24-hour notice, 50% deposit retained for late cancellation or no-show.';
    $row['history'][] = ['action' => $event, 'actor' => $actor, 'date' => $row['cancelledAt']];
    // Preserve gross paid and original payment attribution. Reports subtract simulated refunds separately.
    return $row;
}

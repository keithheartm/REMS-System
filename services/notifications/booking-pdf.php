<?php
declare(strict_types=1);

// Create a compact booking PDF in memory; no public files or payment claims.
function remsBookingPdfText(string $value): string
{
    $value = preg_replace('/[\x00-\x1f\x7f]/u', ' ', $value) ?? '';
    $encoded = function_exists('iconv') ? @iconv('UTF-8', 'Windows-1252//TRANSLIT', $value) : false;
    if ($encoded === false) $encoded = preg_replace('/[^\x20-\x7e]/u', '?', $value) ?? '';
    return $encoded;
}

function remsBookingDateLabel(string $date, ?string $time = null): string
{
    $tz = new DateTimeZone('Asia/Manila');
    $value = $time === null ? $date : $date . ' ' . $time;
    $format = $time === null ? '!Y-m-d' : '!Y-m-d H:i';
    $parsed = DateTimeImmutable::createFromFormat($format, $value, $tz);
    return $parsed === false ? $value : $parsed->format($time === null ? 'F j, Y' : 'F j, Y, g:i A');
}

function remsBookingPdf(array $row): string
{
    $hotel = ($row[1] ?? '') === 'Pet Hotel Check-in';
    $reference = (string) ($row[6] ?? '');
    $registration = ($row['documentType'] ?? '') === 'pet-registration';
    $commands = [];
    $logoBytes = null;
    $logoWidth = 0;
    $logoHeight = 0;

    $logoPath = dirname(__DIR__, 2) . '/assets/rems-logo.png';

    if (is_file($logoPath) && function_exists('imagecreatefrompng')) {
        $original = @imagecreatefrompng($logoPath);

        if ($original !== false) {
            $logoWidth = imagesx($original);
            $logoHeight = imagesy($original);

            $canvas = imagecreatetruecolor($logoWidth, $logoHeight);
            $white = imagecolorallocate($canvas, 255, 255, 255);
            imagefill($canvas, 0, 0, $white);
            imagealphablending($canvas, true);

            imagecopy(
                $canvas, $original, 0, 0, 0, 0,
                $logoWidth, $logoHeight
            );

            ob_start();
            imagejpeg($canvas, null, 92);
            $logoBytes = ob_get_clean();
        }
    }
    $text = static function (float $x, float $y, string $value, int $size = 12, bool $bold = false, string $color = '0.29 0.21 0.17') use (&$commands): void {
        $value = str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], remsBookingPdfText($value));
        $font = $bold ? 'F2' : 'F1';
        $commands[] = "BT /$font $size Tf $color rg 1 0 0 1 $x $y Tm ($value) Tj ET";
    };
    $rect = static function (int $x, int $y, int $w, int $h, string $color) use (&$commands): void {
        $commands[] = "$color rg $x $y $w $h re f";
    };
    $line = static function (int $y) use (&$commands): void {
        $commands[] = "0.90 0.85 0.79 RG 0.7 w 48 $y m 547 $y l S";
    };
    $rect(0, 834, 595, 8, '0.65 0.27 0.14');
    if (is_string($logoBytes) && $logoBytes !== '') {
        $scale = min(130 / $logoWidth, 62 / $logoHeight);
        $w = round($logoWidth * $scale, 2);
        $h = round($logoHeight * $scale, 2);
        $logoY = 820 - $h;
        $commands[] = "q $w 0 0 $h 48 $logoY cm /Logo Do Q";
        $text(200, 788, 'REMS PET SUPPLIES', 15, true, '0.65 0.27 0.14');
    } else {
        $text(48, 785, 'REMS PET SUPPLIES', 15, true, '0.65 0.27 0.14');
    }
    $text(48, 743, ($registration ? 'Pet registration confirmation' : 'Booking confirmation'), 24, true);
    $text(48, 716, ($registration ? 'Customer pet registration record' : ($hotel ? 'Pet Hotel Reservation' : 'Grooming Appointment')), 13);
    $rect(48, 651, 499, 42, '0.98 0.94 0.89');
    $text(61, 675, ($registration ? 'REGISTERED' : 'CONFIRMED'), 12, true, '0.65 0.27 0.14');
    $text(61, 660, ($registration ? 'Pet registration completed.' : 'Your reservation is confirmed.'), 10);
    $text(345, 675, ($registration ? 'DOCUMENT TYPE' : 'BOOKING REFERENCE'), 9, true, '0.65 0.27 0.14');
    $text(345, 659, $registration ? "Pet registration" : $reference, 12, true);
    $rows = ['Pet name' => (string) ($row[0] ?? ''), 'Service' => $hotel ? 'Pet Hotel' : 'Grooming'];
    if ($hotel) {
        $rows['Check-in'] = remsBookingDateLabel((string) ($row[2] ?? ''), (string) ($row[3] ?? ''));
        $rows['Check-out'] = remsBookingDateLabel((string) ($row[8]['checkoutDate'] ?? ''));
        $nights = (int) ($row[8]['nights'] ?? 0);
        $rows['Duration'] = $nights . ($nights === 1 ? ' night' : ' nights');
    } else {
        $rows['Appointment'] = remsBookingDateLabel((string) ($row[2] ?? ''), (string) ($row[3] ?? ''));
    }
    if ($registration) {
        $rows = [
            'Registered owner' => (string) ($row['owner'] ?? ''),
            'Pet name' => (string) ($row['pet'] ?? ''),
            'Species / Breed' => (string) ($row['species'] ?? '') . ' / ' . (string) ($row['breed'] ?? ''),
            'Gender' => (string) ($row['gender'] ?? ''),
            'Weight / Size' => (string) ($row['weight'] ?? '') . ' kg / ' . (string) ($row['size'] ?? ''),
            'Color / Markings' => (string) ($row['marking'] ?? ''),
            'Registered on' => (string) ($row['registeredOn'] ?? ''),
        ];
    }

    $y = 620;
    foreach ($rows as $label => $value) {
        $text(48, $y, $label, 11, true, '0.46 0.38 0.32');
        // Conservative wrap for long pet names, including unbroken names.
        $lines = explode("\n", wordwrap(remsBookingPdfText($value), 42, "\n", true));
        foreach ($lines as $i => $part) {
            // The wrapped bytes are already WinAnsi; escape directly.
            $part = str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], $part);
            $yy = $y - 14 * $i;
            $commands[] = "BT /F1 12 Tf 0.29 0.21 0.17 rg 1 0 0 1 205 $yy Tm ($part) Tj ET";
        }
        $y -= 14 * (count($lines) - 1) + 14;
        $line($y);
        $y -= 17;
    }
    $text(48, $y, 'All times are Philippine time (PHT).', 10, false, '0.46 0.38 0.32');
    $y -= 35;
    $text(48, $y, ($registration ? 'Important information' : 'Before your visit'), 13, true);
    $text(48, $y - 21, $registration ? 'Pet weight and size are subject to staff verification.' : ($hotel ? 'Please keep your booking reference available at check-in.' : 'Please keep your booking reference available upon arrival.'), 11);
    $text(48, $y - 39, ($registration ? 'Manage your pet information through your REMS account.' : 'Check your REMS customer portal for the latest booking status.'), 11);
    $line(100);
    $text(48, 78, 'Thank you for choosing REMS Pet Supplies.', 11, true, '0.65 0.27 0.14');
    $text(48, 59, ($registration ? 'System-generated pet registration record.' : 'This is a booking confirmation, not a payment receipt.'), 10, false, '0.46 0.38 0.32');
    $stream = implode("\n", $commands) . "\n";
    $objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
        '<< /Length ' . strlen($stream) . ">>\nstream\n" . $stream . 'endstream',
    ];
    if (is_string($logoBytes) && $logoBytes !== '') {
        $objects[2] = str_replace(
            '/Contents 6 0 R',
            '/Contents 6 0 R',
            $objects[2]
        );

        $objects[2] = str_replace(
            '/F2 5 0 R >> >>',
            '/F2 5 0 R >> /XObject << /Logo 7 0 R >> >>',
            $objects[2]
        );

        $objects[] = '<< /Type /XObject /Subtype /Image'
            . ' /Width ' . $logoWidth
            . ' /Height ' . $logoHeight
            . ' /ColorSpace /DeviceRGB /BitsPerComponent 8'
            . ' /Filter /DCTDecode /Length ' . strlen($logoBytes)
            . " >>\nstream\n" . $logoBytes . "\nendstream";
    }

    $pdf = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
    $offsets = [0];
    foreach ($objects as $index => $object) {
        $offsets[] = strlen($pdf);
        $number = $index + 1;
        $pdf .= "$number 0 obj\n$object\nendobj\n";
    }
    $xref = strlen($pdf);
    $pdf .= "xref\n0 " . count($offsets) . "\n0000000000 65535 f \n";
    foreach (array_slice($offsets, 1) as $offset) $pdf .= sprintf("%010d 00000 n \n", $offset);
    return $pdf . 'trailer << /Size ' . count($offsets) . " /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n";
}

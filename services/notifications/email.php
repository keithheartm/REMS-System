<?php
declare(strict_types=1);

// Send email notification
function remsSendEmail(
    string $recipient,
    string $subject,
    string $message,
    ?array $booking = null
): bool {
    if (!filter_var($recipient, FILTER_VALIDATE_EMAIL)) {
        return false;
    }

    $username = getenv('REMS_MAIL_USER');
    $password = getenv('REMS_MAIL_PASSWORD');
    $ca = getenv('REMS_MAIL_CA');

    if (!$username || !$password || !$ca || !is_file($ca)) {
        error_log('REMS SMTP CHECK: User=' . ($username ? 'Available' : 'Missing')
            . ', Password=' . ($password ? 'Available' : 'Missing')
            . ', CA=' . ($ca && is_file($ca) ? 'Available' : 'Missing'));
        error_log('REMS: SMTP configuration or CA certificate unavailable.');
        return false;
    }

    try {
        require_once dirname(__DIR__, 2) . '/vendor/autoload.php';

        $mail = new \PHPMailer\PHPMailer\PHPMailer(true);

        $mail->isSMTP();
        $mail->Host = 'smtp.gmail.com';
        $mail->SMTPAuth = true;
        $mail->Username = $username;
        $mail->Password = $password;
        $mail->SMTPSecure = 'tls';
        $mail->Port = 587;
        $mail->Timeout = 15;
        $mail->CharSet = 'UTF-8';

        $mail->SMTPOptions = [
            'ssl' => [
                'cafile' => $ca,
                'verify_peer' => true,
                'verify_peer_name' => true,
                'allow_self_signed' => false
            ]
        ];

        $mail->setFrom($username, 'REMS Pet Supplies');
        $mail->addAddress($recipient);

        $mail->isHTML(true);
        $mail->Subject = $subject;
        $mail->AltBody = $message;

        $logo = dirname(__DIR__, 2) . '/assets/rems-logo.png';
        $hasLogo = is_file($logo);

        if ($hasLogo) {
            $mail->addEmbeddedImage(
                $logo,
                'rems-brand-logo',
                'rems-logo.png',
                'base64',
                'image/png'
            );
        }

        $safeSubject = htmlspecialchars(
            $subject, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'
        );

        $safeMessage = nl2br(htmlspecialchars(
            $message, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'
        ));

        $heading = str_replace('REMS - ', '', $safeSubject);

        $logoHtml = $hasLogo
            ? '<img src="cid:rems-brand-logo" alt="REMS Pet Supplies" width="150" style="display:block;width:150px;max-width:100%;height:auto;margin:auto;">'
            : '<h1 style="color:#a74623;">REMS Pet Supplies</h1>';

        $mail->Body = '
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
        </head>
        <body style="margin:0;padding:0;background:#f1ebe3;font-family:Arial,sans-serif;color:#49372c;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1ebe3;">
        <tr><td align="center" style="padding:24px 12px;">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e5dbcf;">
            <tr>
                <td align="center" style="background:#fff5e7;padding:30px;border-bottom:4px solid #a74623;">
                    '.$logoHtml.'
                </td>
            </tr>
            <tr>
                <td style="padding:32px 26px;">
                    <p style="font-size:11px;letter-spacing:2px;color:#a74623;font-weight:bold;">
                        REMS CUSTOMER CARE
                    </p>
                    <h2 style="font-size:23px;line-height:1.4;color:#914020;margin:12px 0 24px;">
                        '.$heading.'
                    </h2>
                    <div style="font-size:15px;line-height:1.8;color:#49372c;">
                        '.$safeMessage.'
                    </div>
                    <div style="background:#faf3e9;border-left:4px solid #a74623;padding:16px;margin-top:26px;font-size:13px;line-height:1.6;">
                        Keep this email for your records.
                        You may check your REMS account for the latest information.
                    </div>
                </td>
            </tr>
            <tr>
                <td align="center" style="background:#914020;color:#ffffff;padding:24px;font-size:13px;line-height:1.7;">
                    <strong>REMS Pet Supplies</strong><br>
                    Caring for every paw.<br>
                    <span style="font-size:11px;color:#f4ded0;">
                        This is an automated system notification.
                    </span>
                </td>
            </tr>
        </table>
        </td></tr>
        </table>
        </body>
        </html>';

        if ($booking !== null && ($booking['documentType'] ?? '') === 'pet-registration') {
            require_once __DIR__ . '/booking-pdf.php';

            if (!$mail->addStringAttachment(
                remsBookingPdf($booking),
                'REMS-Pet-Registration.pdf',
                'base64',
                'application/pdf'
            )) {
                throw new RuntimeException('Pet registration PDF attachment failed.');
            }
        } elseif ($booking !== null) {
            require_once __DIR__ . '/booking-pdf.php';
            $reference = (string) ($booking[6] ?? '');
            if (!preg_match('/\ABK-[A-Z0-9]+\z/', $reference)) {
                throw new RuntimeException('Invalid booking reference.');
            }
            if (!$mail->addStringAttachment(remsBookingPdf($booking), 'Booking-' . $reference . '.pdf', 'base64', 'application/pdf')) {
                throw new RuntimeException('Booking PDF attachment failed.');
            }
        }

        return $mail->send();

    } catch (Throwable $error) {
        error_log('REMS EMAIL ERROR: ' . get_class($error) . ': ' . $error->getMessage());
        return false;
    }
}

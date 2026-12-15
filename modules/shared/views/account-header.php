<?php
// Shared dashboard header actions. The authenticated account determines the label.
$headerRole = match ($account['role']) {
    'super_admin' => 'Super Admin',
    'admin' => 'Admin',
    'staff' => 'Staff',
    default => 'Account',
};
$headerUsername = htmlspecialchars((string)$account['username'], ENT_QUOTES, 'UTF-8');
$headerLabel = htmlspecialchars($headerRole, ENT_QUOTES, 'UTF-8');
$headerIsSuper = $account['role'] === 'super_admin';
$headerAllowedModules = match ($account['role']) {
    'admin' => ['inventory'],
    'staff' => ['booking', 'pickup', 'pos'],
    default => [],
};
$headerIcon = static function (string $name, int $size = 20): string {
    $paths = [
        'bell' => '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/>',
        'user' => '<circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
        'chevron' => '<path d="m6 9 6 6 6-6"/>',
        'dashboard' => '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
        'settings' => '<circle cx="12" cy="12" r="3"/><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1M18.4 5.6l-2.1 2.1m-8.6 8.6-2.1 2.1"/>',
        'moon' => '<path d="M20 15.1A8.5 8.5 0 0 1 8.9 4 8.5 8.5 0 1 0 20 15.1Z"/>',
        'logout' => '<path d="M10 17l5-5-5-5M15 12H3M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7"/>',
        'alert' => '<path d="M12 9v4m0 3h.01M10.3 4.6 3.1 17a2 2 0 0 0 1.7 3h14.4a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0Z"/>',
    ];
    return '<svg width="'.$size.'" height="'.$size.'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'.$paths[$name].'</svg>';
};
?>
<div class="rems-header-actions" data-rems-header>
    <details id="rems-dashboard-notifications" class="rems-header-disclosure">
        <summary class="rems-header-trigger rems-header-bell" aria-label="Notifications">
            <?= $headerIcon('bell') ?>
            <span class="rems-header-count" hidden></span>
        </summary>
        <section class="rems-header-panel rems-header-notification-panel" aria-labelledby="rems-header-notifications-title">
            <h2 id="rems-header-notifications-title">Notifications</h2>
            <p class="rems-header-subtitle">Current operational alerts</p>
            <ul class="rems-header-alert-list">
                <?php foreach (MAINTENANCE_MODULES as $key => [, $label]): ?>
                    <?php if (!$headerIsSuper && !in_array($key, $headerAllowedModules, true)) continue; ?>
                    <li data-rems-maintenance="<?= htmlspecialchars($key, ENT_QUOTES, 'UTF-8') ?>"
                        <?= empty($maintenance[$key]['enabled']) ? 'hidden' : '' ?>>
                        <?= $headerIcon('alert', 18) ?>
                        <span><strong><?= htmlspecialchars($label, ENT_QUOTES, 'UTF-8') ?></strong><small>Maintenance is active.</small></span>
                    </li>
                <?php endforeach; ?>
                <?php if ($account['role'] === 'staff'): ?>
                    <li data-rems-booking-alert hidden>
                        <?= $headerIcon('bell', 18) ?>
                        <span><strong>Booking requests</strong><small data-rems-booking-text></small>
                        <button class="rems-header-text-button" type="button" data-section="Booking">View bookings</button></span>
                    </li>
                <?php endif; ?>
            </ul>
            <p class="rems-header-empty" data-rems-empty-alerts hidden>No active alerts.</p>
            <?php if ($headerIsSuper): ?>
                <a class="rems-header-text-button" href="?maintenance=overview">View maintenance overview</a>
            <?php endif; ?>
        </section>
    </details>
    <details class="profile-menu rems-header-disclosure rems-shared-account" id="profile-menu">
        <summary class="rems-header-trigger rems-header-account" aria-label="<?= $headerLabel ?> account, <?= $headerUsername ?>">
            <?= $headerIcon('user') ?>
            <span class="rems-header-role"><?= $headerLabel ?></span>
            <?= $headerIcon('chevron', 14) ?>
        </summary>
        <div class="profile-panel rems-header-panel rems-header-account-panel">
            <div class="rems-header-identity">
                <div class="rems-header-avatar"><?= $headerIcon('user', 23) ?></div>
                <div>
                    <strong class="rems-header-username"><?= $headerUsername ?></strong>
                    <small><?= $headerLabel ?> Account</small>
                    <?php if (!$headerIsSuper): ?>
                        <small class="profile-name rems-header-display-name" hidden><?= $headerUsername ?></small>
                    <?php endif; ?>
                </div>
            </div>
            <?php if ($headerIsSuper): ?>
                <a class="rems-header-option" href="?maintenance=overview"><?= $headerIcon('dashboard', 18) ?>Dashboard</a>
                <form method="post" class="rems-header-logout-form">
                    <input type="hidden" name="action" value="logout">
                    <input type="hidden" name="csrf" value="<?= $authToken ?>">
                    <button class="rems-header-option rems-header-logout" type="submit"><?= $headerIcon('logout', 18) ?>Logout</button>
                </form>
            <?php else: ?>
                <button type="button" class="rems-header-option" data-section="Dashboard"><?= $headerIcon('dashboard', 18) ?>Dashboard</button>
                <button type="button" class="rems-header-option" data-section="Settings"><?= $headerIcon('settings', 18) ?>Settings</button>
                <button type="button" class="rems-header-option" id="quick-theme" role="switch" aria-label="Dark mode" aria-checked="false">
                    <?= $headerIcon('moon', 18) ?><span id="quick-theme-label">Switch to dark mode</span><span class="theme-switch" aria-hidden="true"></span>
                </button>
                <div class="rems-header-separator"></div>
                <button type="button" id="profile-logout" class="rems-header-option rems-header-logout"><?= $headerIcon('logout', 18) ?>Logout</button>
            <?php endif; ?>
        </div>
    </details>
</div>

<?php
// Super Admin user management
if (empty($isSuperAdmin)) {
    http_response_code(404);
    exit;
}

$escape = static fn(string $value): string => htmlspecialchars($value, ENT_QUOTES, 'UTF-8');

try {
    $administrators = adminAccountRecords();
    $customers = withShopData(false, static fn(array $data): array => array_values($data['customerAccounts'] ?? []));
    usort($customers, static fn(array $left, array $right): int => strcasecmp($left['username'], $right['username']));
} catch (RuntimeException | JsonException $error) {
    error_log('REMS Super Admin user list: ' . $error->getMessage());
    $administrators = null;
    $customers = null;
}
?>

<h1>User Management</h1>

<div id="rems-super-admin-users">

<!-- Administrator Accounts -->
<section class="staff-accounts" aria-labelledby="administrator-accounts-heading">

    <div class="staff-accounts-heading">
        <div>
            <h2 id="administrator-accounts-heading">Administrator Accounts</h2>
            <p>Manage administrator information and account status.</p>
        </div>
        <?php if ($administrators !== null && $administrators): ?>
            <button type="button" class="primary" id="open-admin-account">
                <?= remsNavigationIcon('users') ?>
                Add Admin Account
            </button>
        <?php endif; ?>
    </div>

    <div class="staff-account-row">
        <strong><?= $escape($account['username']) ?></strong>
        <span>Super Admin</span>
        <span class="operation-badge active">Active</span>
    </div>

    <?php if ($administrators === null): ?>

        <p role="alert">Administrator accounts are temporarily unavailable.</p>

    <?php else: ?>

        <?php foreach ($administrators as $administrator): ?>

            <?php
                $activeAdmin = ($administrator['active'] ?? true) === true;
                $adminName = trim(implode(' ', array_filter([
                    $administrator['firstName'] ?? '', $administrator['middleName'] ?? '', $administrator['lastName'] ?? ''
                ])));
            ?>
            <div class="staff-account-row">
                <div>
                    <strong><?= $escape($administrator['username']) ?></strong>
                    <small><?= $escape($adminName !== '' ? $adminName : 'Personal information not recorded') ?></small>
                    <?php if (!empty($administrator['email'])): ?>
                        <small><?= $escape($administrator['email']) ?></small>
                    <?php endif; ?>
                    <?php if (!empty($administrator['contactNumber'])): ?>
                        <small><?= $escape($administrator['contactNumber']) ?></small>
                    <?php endif; ?>
                </div>
                <span>Administrator</span>
                <span class="operation-badge <?= $activeAdmin ? 'active' : 'inactive' ?>"><?= $activeAdmin ? 'Active' : 'Disabled' ?></span>
                <div class="customer-order-actions">
                    <button class="filter" type="button" data-rems-edit-admin
                        data-username="<?= $escape($administrator['username']) ?>"
                        data-first-name="<?= $escape($administrator['firstName'] ?? '') ?>"
                        data-middle-name="<?= $escape($administrator['middleName'] ?? '') ?>"
                        data-last-name="<?= $escape($administrator['lastName'] ?? '') ?>"
                        data-email="<?= $escape($administrator['email'] ?? '') ?>"
                        data-contact-number="<?= $escape($administrator['contactNumber'] ?? '') ?>"
                        aria-label="Edit <?= $escape($administrator['username']) ?>">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 3 5 5L8 21H3v-5L16 3ZM13 6l5 5"/></svg>
                        Edit
                    </button>
                    <button class="filter" type="button" data-rems-account-status="admin"
                        data-username="<?= $escape($administrator['username']) ?>"
                        data-active="<?= $activeAdmin ? '0' : '1' ?>"><?= $activeAdmin ? 'Disable' : 'Enable' ?></button>
                </div>
            </div>

        <?php endforeach; ?>

        <?php if (!$administrators): ?>
            <p>No administrator accounts yet.</p>
        <?php endif; ?>

    <?php endif; ?>

    <p id="admin-account-message" role="status"></p>

</section>

<!-- Add Admin Dialog -->
<dialog id="admin-account-dialog" aria-labelledby="admin-account-title">

    <button type="button" class="close" aria-label="Close">&times;</button>

    <h2 id="admin-account-title">Add Admin Account</h2>

    <form id="admin-account-form" method="post">

        <input type="hidden" name="csrf" value="<?= $escape((string) $_SESSION['csrf']) ?>">
        <input type="hidden" name="action" value="create_admin">

        <label>
            First Name
            <input name="first_name" maxlength="80" autocomplete="given-name" required>
        </label>
        <label>
            Middle Name (Optional)
            <input name="middle_name" maxlength="80" autocomplete="additional-name">
        </label>
        <label>
            Last Name
            <input name="last_name" maxlength="80" autocomplete="family-name" required>
        </label>
        <label>
            Email Address
            <input name="email" type="email" maxlength="254" autocomplete="email" required>
        </label>
        <label>
            Contact Number
            <input name="contact_number" type="tel" inputmode="numeric" pattern="[0-9]{11}" maxlength="11" autocomplete="tel" required>
        </label>

        <label>
            Username
            <input
                name="username"
                autocomplete="off"
                minlength="3"
                maxlength="32"
                pattern="[A-Za-z0-9._\-]+"
                placeholder="Enter username"
                required>
        </label>

        <label>
            Password
            <input
                name="password"
                type="password"
                autocomplete="new-password"
                minlength="12"
                maxlength="72"
                placeholder="Minimum 12 characters"
                required>
        </label>

        <label>
            Confirm Password
            <input
                name="confirmation"
                type="password"
                autocomplete="new-password"
                minlength="12"
                maxlength="72"
                placeholder="Confirm password"
                required>
        </label>

        <p id="admin-account-error" role="alert"></p>

        <button type="submit" class="primary">
            Add Admin Account
        </button>

    </form>

</dialog>

<?php require __DIR__ . '/../../shared/views/staff-accounts.php'; ?>
<?php require __DIR__ . '/../../shared/views/staff-account-dialog.php'; ?>

<!-- Customer Accounts -->
<section class="staff-accounts" aria-labelledby="customer-accounts-heading">

    <h2 id="customer-accounts-heading">Customer Accounts</h2>
    <p id="customer-account-message" role="status"></p>

    <?php if ($customers === null): ?>

        <p role="alert">Account details are temporarily unavailable.</p>

    <?php elseif (!$customers): ?>

        <p>No customer accounts yet.</p>

    <?php else: ?>

        <div class="maintenance-history-table">

            <table aria-labelledby="customer-accounts-heading">

                <thead>
                    <tr>
                        <th scope="col">Username</th>
                        <th scope="col">Name</th>
                        <th scope="col">Email</th>
                        <th scope="col">Status</th>
                        <th scope="col">Action</th>
                    </tr>
                </thead>

                <tbody>

                    <?php foreach ($customers as $customer): ?>

                        <tr>
                            <td><?= $escape($customer['username']) ?></td>
                            <td><?= $escape($customer['name']) ?></td>
                            <td><?= $escape($customer['email']) ?></td>
                            <?php $activeCustomer = ($customer['active'] ?? true) === true; ?>
                            <td><span class="operation-badge <?= $activeCustomer ? 'active' : 'inactive' ?>"><?= $activeCustomer ? 'Active' : 'Disabled' ?></span></td>
                            <td><button type="button" class="filter" data-rems-account-status="customer"
                                data-username="<?= $escape($customer['username']) ?>"
                                data-active="<?= $activeCustomer ? '0' : '1' ?>"><?= $activeCustomer ? 'Disable' : 'Enable' ?></button></td>
                        </tr>

                    <?php endforeach; ?>

                </tbody>

            </table>

        </div>

    <?php endif; ?>

</section>

</div>

<script src="assets/js/super-admin/admin-accounts.js" defer></script>
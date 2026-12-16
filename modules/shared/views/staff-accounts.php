<?php
// Shared Staff Accounts panel. The browser fills the list with active and disabled accounts.
if (empty($isAdmin) && empty($isSuperAdmin)) {
    http_response_code(404);
    exit;
}
?>
<section id="staff-accounts" class="staff-accounts" <?= $isSuperAdmin ? '' : 'hidden' ?> aria-labelledby="staff-accounts-title">
    <div class="staff-accounts-heading">
        <div><h2 id="staff-accounts-title">Staff Accounts</h2><p>Manage staff login accounts, roles, and account status.</p></div>
        <button id="open-staff-account" type="button" class="primary">
    <svg width="18" height="18" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" stroke-width="1.75"
        stroke-linecap="round" stroke-linejoin="round"
        aria-hidden="true"
        style="vertical-align:middle;margin-right:6px">
        <circle cx="9" cy="7" r="4"/>
        <path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M19 8v6M16 11h6"/>
    </svg>
    <?= $isSuperAdmin ? 'Add Staff Account' : 'Create Staff Account' ?>
</button>
    </div>
    <p id="staff-account-message" role="status"></p>
    <div id="staff-account-list"></div>
</section>

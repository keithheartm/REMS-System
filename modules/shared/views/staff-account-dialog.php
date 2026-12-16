<?php
if (empty($isAdmin) && empty($isSuperAdmin)) {
    http_response_code(404);
    exit;
}
?>
<dialog id="staff-account-dialog" aria-labelledby="staff-account-title">

    <button type="button" class="close" aria-label="Close">&times;</button>

    <h2 id="staff-account-title">Create Staff Account</h2>
    <p class="sam-subtitle">Enter staff information and assign responsibilities.</p>

    <form id="staff-account-form" method="post">

        <input type="hidden" name="csrf" value="<?= $authToken ?>">
        <input type="hidden" name="action" value="create_staff">

        <div class="sam-grid">

            <label>
                <span>First Name <b>*</b></span>
                <input name="first_name" placeholder="First name" maxlength="80" required>
            </label>

            <label>
                <span>Middle Name</span>
                <input name="middle_name" placeholder="Optional" maxlength="80">
            </label>

            <label class="sam-full">
                <span>Last Name <b>*</b></span>
                <input name="last_name" placeholder="Last name" maxlength="80" required>
            </label>

            <label>
                <span>Email Address <b>*</b></span>
                <input name="email" type="email" placeholder="Email address" maxlength="254" required>
            </label>

            <label>
                <span>Contact Number <b>*</b></span>
                <input name="contact_number" type="tel" inputmode="numeric"
                    placeholder="09XXXXXXXXX" pattern="[0-9]{11}"
                    minlength="11" maxlength="11" required>
            </label>

        </div>

        <div class="sam-role-section">

            <label>
                <span>Staff Role <b>*</b></span>

                <select name="staff_role" class="rems-staff-role" required>
                    <option value="">Select Staff Role</option>
                    <option value="cashier">Cashier</option>
                    <option value="inventory">Inventory Staff</option>
                    <option value="booking">Booking Staff</option>
                </select>
            </label>

            <div id="sam-role-preview" class="sam-role-preview" hidden>
                <span id="sam-role-icon" class="sam-role-icon"></span>
                <div>
                    <strong id="sam-role-name"></strong>
                    <p id="sam-role-description"></p>
                </div>
            </div>

        </div>

        <label>
            <span>Username <b>*</b></span>
            <input name="username" placeholder="Username"
                autocomplete="off" minlength="3" maxlength="32"
                pattern="[A-Za-z0-9._\-]+" required>
        </label>

        <div id="sam-password-section">

            <div class="sam-grid">

                <label>
                    <span>Password <b>*</b></span>
                    <input name="password" type="password"
                        placeholder="Password" autocomplete="new-password"
                        minlength="12" maxlength="72" required>
                </label>

                <label>
                    <span>Confirm Password <b>*</b></span>
                    <input name="confirmation" type="password"
                        placeholder="Confirm password" autocomplete="new-password"
                        minlength="12" maxlength="72" required>
                </label>

            </div>

            <p class="sam-password-note">Use at least 12 characters for the password.</p>

        </div>

        <p id="staff-account-error" role="alert"></p>

        <div class="sam-footer">
            <button type="button" id="sam-cancel">Cancel</button>
            <button type="submit" class="primary">Create Staff Account</button>
        </div>

    </form>
</dialog>
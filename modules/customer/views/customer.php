<?php
// Customer portal template for shopping, appointment booking, pet registration, order history and the notification inbox.
if (empty($isCustomer)) {
    http_response_code(404);
    exit;
}
?>
<?php
$customerProfile = [];

try {
    $customerProfile = withShopData(
        false,
        static function (array $data) use ($account): array {
            $record = $data['customerAccounts'][
                strtolower($account['username'])
            ] ?? [];

            return array_intersect_key(
                $record,
                array_flip([
                    'name',
                    'firstName',
                    'middleName',
                    'lastName',
                    'phone',
                    'address',
                    'email',
                    'username',
                    'created'
                ])
            );
        }
    );
} catch (RuntimeException | JsonException $error) {
    error_log('REMS customer profile: ' . $error->getMessage());
}

$profileText = static function ($value): string {
    $value = is_string($value) ? trim($value) : '';

    return htmlspecialchars(
        $value !== '' ? $value : 'Not provided',
        ENT_QUOTES,
        'UTF-8'
    );
};

$customerDisplayName = $customerProfile['name']
    ?? $account['name']
    ?? $account['username'];

$profileCreated = $customerProfile['created'] ?? '';
$profileTimestamp = is_string($profileCreated)
    ? strtotime($profileCreated)
    : false;

$profileMemberSince = $profileTimestamp
    ? date('F j, Y', $profileTimestamp)
    : 'Not provided';
?>
<div class="customer-portal" id="customer-portal" data-csrf="<?= $authToken ?>" data-paused-modules="<?= $pausedModules ?>">
    <header class="portal-header">
        <?= logo() ?>
        <nav aria-label="Customer navigation">
            <button type="button" data-portal-page="home" aria-current="page">Home</button>
            <button type="button" data-portal-page="shop">Shop</button>
            <button type="button" data-portal-page="booking">Book a Visit</button>
            <button type="button" data-portal-page="pets">Pet Management</button>
            <button type="button" data-portal-page="history">My Activity</button>
        </nav>
        <div class="portal-header-actions">
            <!-- The inbox uses a native disclosure so the bell is usable with a keyboard. -->
            <details id="portal-notifications" class="portal-notifications">
                <summary class="filter" aria-label="Appointment notifications">
                    <svg class="portal-header-icon"
    xmlns="http://www.w3.org/2000/svg"
    width="20" height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true">
    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/>
    <path d="M10 21h4"/>
</svg>
                    <span class="portal-notification-count" id="portal-notification-count" hidden></span>
                </summary>
                <section class="portal-card portal-notification-panel" aria-labelledby="portal-booking-notices-title">
                    <header>
                        <h2 id="portal-booking-notices-title">Notifications</h2>
                        <button type="button" class="link" id="portal-notification-read" disabled>Mark all as read</button>
                    </header>
                    <ul id="portal-booking-notice-list"></ul>
                    <p id="portal-notification-status" class="portal-help" role="status"></p>
                </section>
            </details>
            <details class="portal-account-menu" id="portal-account-menu">
    <summary class="portal-account-trigger"
        aria-label="My Account">

        <svg width="20" height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            aria-hidden="true">
            <circle cx="12" cy="8" r="3.5"/>
            <path d="M5 21v-2a7 7 0 0 1 14 0v2"/>
        </svg>

        <span>My Account</span>

        <svg width="14" height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true">
            <path d="m6 9 6 6 6-6"/>
        </svg>
    </summary>

    <div class="portal-account-panel">

        <div class="portal-account-identity">
            <div class="portal-profile-avatar">
                <svg width="23" height="23"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    aria-hidden="true">
                    <circle cx="12" cy="8" r="3.5"/>
                    <path d="M5 21v-2a7 7 0 0 1 14 0v2"/>
                </svg>
            </div>

            <div>
                <strong id="portal-account-display-name"><?= $profileText($customerDisplayName) ?></strong>
                <small>Customer Account</small>
            </div>
        </div>

        <button type="button"
            class="portal-account-option"
            id="portal-open-profile">

            <svg width="18" height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                aria-hidden="true">
                <circle cx="12" cy="8" r="3.5"/>
                <path d="M5 21v-2a7 7 0 0 1 14 0v2"/>
            </svg>

            My Profile
        </button>

        <form method="post">
                <input type="hidden" name="action" value="logout">
                <input type="hidden" name="csrf" value="<?= $authToken ?>">
                <button class="filter portal-logout-button" type="submit">
    <svg class="portal-header-icon"
        xmlns="http://www.w3.org/2000/svg"
        width="18" height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true">
        <path d="M10 17l5-5-5-5"/>
        <path d="M15 12H3"/>
        <path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7"/>
    </svg>
    <span>Logout</span>
</button>
            </form>

    </div>
</details>
        </div>
    </header>
    <dialog id="portal-profile-dialog"
    class="portal-profile-dialog"
    aria-labelledby="portal-profile-title">

    <div class="portal-profile-heading">
        <div>
            <h2 id="portal-profile-title">My Profile</h2>
            <p>View your personal and account information.</p>
        </div>

        <button type="button"
            id="portal-profile-close"
            class="portal-profile-close"
            aria-label="Close profile">
            &times;
        </button>
    </div>

    <div class="portal-profile-banner">

        <div class="portal-profile-avatar large">
            <svg width="32" height="32"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                aria-hidden="true">
                <circle cx="12" cy="8" r="3.5"/>
                <path d="M5 21v-2a7 7 0 0 1 14 0v2"/>
            </svg>
        </div>

        <div>
            <h3 id="portal-profile-display-name"><?= $profileText($customerDisplayName) ?></h3>
            <p>@<?= $profileText($account['username']) ?></p>
            <span class="portal-profile-status">
                Signed in
            </span>
        </div>
    </div>

    <section class="portal-profile-section">

    <div class="portal-profile-section-heading">
        <h3>Personal Information</h3>

        <button type="button"
            id="portal-profile-edit"
            class="portal-profile-edit-button">

            <svg width="15" height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true">
                <path d="m16 3 5 5-12 12-6 1 1-6Z"/>
                <path d="m14 5 5 5"/>
            </svg>

            Edit Details
        </button>
    </div>

    <?php
    $editableProfileFields = [
        ['firstName', 'first_name', 'First name', 50],
        ['middleName', 'middle_name', 'Middle name (optional)', 50],
        ['lastName', 'last_name', 'Last name', 50],
        ['phone', 'phone', 'Mobile number', 20],
        ['address', 'address', 'Complete address', 250]
    ];
    ?>

    <div class="portal-profile-grid"
        id="portal-profile-read">

        <?php foreach ($editableProfileFields as [$key, $field, $label, $limit]): ?>

            <div class="<?= $key === 'address' ? 'portal-profile-full' : '' ?>">
                <span><?= $label ?></span>
                <strong data-profile-value="<?= $key ?>">
                    <?= $profileText($customerProfile[$key] ?? '') ?>
                </strong>
            </div>

        <?php endforeach; ?>

    </div>

    <form id="portal-profile-edit-form" hidden>

        <input type="hidden"
            name="action"
            value="customer_update_profile">

        <input type="hidden"
            name="csrf"
            value="<?= htmlspecialchars($_SESSION['csrf'], ENT_QUOTES, 'UTF-8') ?>">

        <div class="portal-profile-grid">

            <?php foreach ($editableProfileFields as [$key, $field, $label, $limit]): ?>

                <label class="<?= $key === 'address' ? 'portal-profile-full' : '' ?>">

                    <span><?= $label ?></span>

                    <input
                        name="<?= $field ?>"
                        data-profile-field="<?= $key ?>"
                        type="<?= $key === 'phone' ? 'tel' : 'text' ?>"
                        maxlength="<?= $limit ?>"
                        value="<?= htmlspecialchars((string) ($customerProfile[$key] ?? ''), ENT_QUOTES, 'UTF-8') ?>"
                        <?= $key !== 'middleName' ? 'required' : '' ?>>

                </label>

            <?php endforeach; ?>

        </div>

        <div class="portal-profile-edit-actions">

            <button type="button"
                class="filter"
                id="portal-profile-cancel">
                Cancel
            </button>

            <button type="submit"
                id="portal-profile-save">
                Save Changes
            </button>

        </div>

    </form>

    <p id="portal-profile-message"
        role="status"
        aria-live="polite"
        hidden></p>

</section>

    <section class="portal-profile-section">
        <h3>Account Information</h3>

        <div class="portal-profile-grid">

            <div>
                <span>Username</span>
                <strong><?= $profileText($account['username']) ?></strong>
            </div>

            <div>
                <span>Member since</span>
                <strong><?= $profileText($profileMemberSince) ?></strong>
            </div>

            <div class="portal-profile-full">
                <span>Registered email address</span>
                <strong><?= $profileText($customerProfile['email'] ?? '') ?></strong>
            </div>

        </div>
    </section>

    <p class="portal-profile-note">
        Your account information is used to manage your
        pet records, orders and service bookings.
    </p>

    <button type="button"
        class="filter portal-profile-done"
        id="portal-profile-done">
        Done
    </button>

</dialog>
<main class="portal-content">
        <p class="portal-status" id="portal-status" role="status"></p>
        <p class="maintenance-notice" id="portal-booking-maintenance" role="status" hidden>Appointments are under maintenance. Please try again later.</p>
        <!-- The catalog and pickup cart are rendered from customer_read data. -->
        <section id="portal-home" aria-labelledby="portal-home-title">

    <div class="rems-home-hero">

        <div class="rems-home-hero-content">

            <span class="rems-home-eyebrow">
                WELCOME TO REM'S
            </span>

            <h1 id="portal-home-title">
                Hello, <?= $profileText($customerProfile['firstName'] ?? $customerDisplayName) ?>!
            </h1>

            <p>
                A little more care for your favorite companions.
                Shop, book a visit, and manage your pets in one place.
            </p>

            <div class="rems-home-actions">

                <button type="button"
                    class="primary"
                    data-home-target="booking">
                    Book a Visit
                </button>

                <button type="button"
                    class="filter"
                    data-home-target="shop">
                    Explore Shop
                </button>

            </div>

        </div>

        <svg class="rems-home-paw"
            viewBox="0 0 100 100"
            fill="currentColor"
            aria-hidden="true">

            <ellipse cx="20" cy="35" rx="11" ry="15"
                transform="rotate(-25 20 35)"/>

            <ellipse cx="41" cy="21" rx="11" ry="15"/>

            <ellipse cx="65" cy="23" rx="11" ry="15"/>

            <ellipse cx="83" cy="40" rx="10" ry="14"
                transform="rotate(25 83 40)"/>

            <path d="M20 75 Q20 60 38 49 Q50 40 64 51
                Q86 66 80 80 Q74 94 55 84
                Q47 79 35 86 Q20 91 20 75Z"/>

        </svg>

    </div>

    <div class="rems-home-section-heading">

        <h2>At a glance</h2>

        <p>Keep track of your pets and activities.</p>

    </div>

    <div class="rems-home-stats">

        <button type="button"
            class="rems-home-stat"
            data-home-target="pets">

            <svg viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                aria-hidden="true">

                <ellipse cx="5" cy="8" rx="2" ry="3"/>
                <ellipse cx="10" cy="5" rx="2" ry="3"/>
                <ellipse cx="15" cy="5" rx="2" ry="3"/>
                <ellipse cx="20" cy="9" rx="2" ry="3"/>

                <path d="M5 18Q5 14 12 11Q19 14 19 18
                    Q19 22 12 19Q5 22 5 18Z"/>

            </svg>

            <strong id="home-pet-count">--</strong>

            <span>Registered Pets</span>

            <small>Manage your pets</small>

        </button>

        <button type="button"
            class="rems-home-stat"
            data-home-target="history">

            <svg viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                aria-hidden="true">

                <rect x="3" y="5" width="18" height="16" rx="2"/>

                <path d="M7 3v4M17 3v4M3 10h18"/>

            </svg>

            <strong id="home-appointment-count">--</strong>

            <span>Appointments</span>

            <small>View your booked visits</small>

        </button>

        <button type="button"
            class="rems-home-stat"
            data-home-target="history">

            <svg viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                aria-hidden="true">

                <rect x="4" y="7" width="16" height="14" rx="2"/>

                <path d="M8 9V6a4 4 0 0 1 8 0v3"/>

            </svg>

            <strong id="home-order-count">--</strong>

            <span>Pickup Orders</span>

            <small>Track your reservations</small>

        </button>

    </div>

    <div class="rems-home-section-heading">

        <h2>My Pets</h2>

        <button type="button"
            class="filter"
            data-home-target="pets">
            View all pets
        </button>

    </div>

    <div id="home-pet-list"
        class="rems-home-pets">
    </div>

</section>
<section id="portal-shop" aria-labelledby="portal-shop-title" hidden>
            <div class="portal-heading">
                <div><h1 id="portal-shop-title">Shop Pet Supplies</h1><p>Reserve products online and pay when you pick them up.</p></div>
                <button type="button" class="filter" id="portal-refresh">Refresh availability</button>
            </div>
            <div class="portal-shop-grid">
                <div>
            <div class="portal-shop-filters">

                <label class="retail-search portal-search">
                    <span aria-hidden="true">&#8981;</span>
                    <input
                        type="search"
                        id="portal-search"
                        placeholder="Search products"
                        aria-label="Search products"
                    >
                </label>

                <select
                    id="portal-category-filter"
                    class="portal-category-filter"
                    aria-label="Filter by category"
                >
                    <option value="">All Categories</option>
                </select>

            </div>
                    <div id="portal-products" class="catalog-products"></div>
                </div>
                <aside class="portal-card portal-cart">
                    <h2>Your Cart <span id="portal-cart-count"></span></h2>
                    <div id="portal-cart-lines"></div>
                    <p class="portal-total"><span>Total</span><strong id="portal-cart-total"></strong></p>
                    <p class="maintenance-notice" id="portal-pickup-maintenance" hidden>Pickup reservations are under maintenance.</p>
                    <button type="button" class="primary" id="portal-order" disabled>Reserve for Pickup</button>
                </aside>
            </div>
        </section>
        <!-- Customers choose an available time and a pet from their own saved profiles. -->
<!-- Booking -->
<section id="portal-booking"
         aria-labelledby="portal-booking-title"
         hidden>

    <div class="portal-heading">
        <div>
            <h1 id="portal-booking-title">
                Book a Visit
            </h1>

            <p>Choose a service for your pet.</p>
        </div>
    </div>

<div class="portal-service-options">
    <button
        type="button"
        class="portal-service-card" aria-pressed="true"
        id="portal-grooming-card"
        data-booking-service="Grooming"
    >
        <span class="portal-service-icon grooming" aria-hidden="true">
            <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
                <circle cx="22" cy="18" r="7" fill="currentColor" opacity=".18"/>
                <circle cx="42" cy="18" r="7" fill="currentColor" opacity=".18"/>
                <path d="M17 43L29 31" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>
                <path d="M35 37L47 49" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>
                <path d="M29 31L36 38" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>
                <circle cx="17" cy="45" r="6" stroke="currentColor" stroke-width="4"/>
                <circle cx="47" cy="49" r="6" stroke="currentColor" stroke-width="4"/>
            </svg>
        </span>
        <strong>Pet Grooming</strong>
        <small>Schedule a grooming appointment</small>
    </button>

    <button
        type="button"
        class="portal-service-card" aria-pressed="false"
        id="portal-hotel-card"
        data-booking-service="Pet Hotel Check-in"
    >
        <span class="portal-service-icon hotel" aria-hidden="true">
            <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M12 30L32 14L52 30" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
                <path d="M18 28V50H46V28" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/>
                <path d="M24 50V38H40V50" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/>
                <circle cx="45" cy="20" r="4" fill="currentColor" opacity=".18"/>
                <circle cx="52" cy="25" r="3" fill="currentColor" opacity=".18"/>
            </svg>
        </span>
        <strong>Pet Hotel</strong>
        <small>Reserve overnight accommodation</small>
    </button>
</div>

    <div class="portal-booking-grid">

        <!-- Calendar -->
        <article class="portal-card portal-calendar">

            <div class="portal-calendar-header">

                <button class="filter"
                        type="button"
                        id="month-back"
                        aria-label="Previous month">
                    ‹
                </button>

                <h2 id="calendar-month"></h2>

                <button class="filter"
                        type="button"
                        id="month-next"
                        aria-label="Next month">
                    ›
                </button>

            </div>

            <div class="portal-calendar-days"
                 id="calendar-days">
            </div>

            <p class="portal-help"
               id="booking-calendar-help">

                Choose an available appointment date.
                All times are Manila time.

            </p>

        </article>

        <!-- Booking form -->
        <article class="portal-card">

            <h2 id="booking-form-title">
                Grooming Appointment
            </h2>

            <form class="portal-booking-form"
                  id="portal-booking-form">

                <input type="hidden"
                       name="service"
                       value="Grooming">

                <label class="retail-select-picker
                              retail-select-pet">

                    <span>Pet name</span>

                    <select name="pet"
                            aria-label="Pet name"
                            required>

                        <option value="">
                            Choose your pet
                        </option>

                    </select>

                </label>

                <p class="portal-help"
                   id="booking-pet-help"
                   hidden>

                    Register a pet in Pet Management
                    before booking.

                </p>

                <div id="booking-pet-details"
                     aria-live="polite"
                     hidden>
                </div>

                <p class="portal-grace-note">Please arrive on time. If no check-in is recorded within 15 minutes after your scheduled time, your booking will be cancelled as a no-show.</p>
                <p id="booking-selected-date">
                    Choose a date to see available times.
                </p>

                <div id="booking-slots"
                     class="booking-slots"
                     aria-label="Appointment times">
                </div>

                <!-- Pet Hotel duration -->
                <div id="portal-hotel-fields" hidden>

                    <label>
                        Check-out Date

                        <input type="date"
                               name="checkout_date"
                               id="portal-hotel-checkout">
                    </label>

                    <div class="portal-stay-summary">

                        <span>Total Stay</span>

                        <strong id="portal-stay-nights">
                            0 nights
                        </strong>

                    </div>

                    <p class="portal-help"
                       id="portal-hotel-setup-notice">

                        Pet Hotel availability is not
                        configured yet.

                    </p>

                </div>

                <button type="submit"
                        class="primary"
                        id="portal-book"
                        disabled>

                    Book Grooming

                </button>

            </form>

        </article>

    </div>

</section>
        <!-- Registration collects mandatory pet details and supplies them to the owner’s profile and booking choices. -->
        <section id="portal-pet-management"
    aria-labelledby="portal-pet-title" hidden>

    <div class="portal-heading rems-pet-heading">

        <div>
            <h1 id="portal-pet-title">Pet Management</h1>
            <p>Register and manage your favorite companions.</p>
        </div>

        <button type="button"
            class="primary"
            id="portal-open-add-pet">
            + Add New Pet
        </button>

    </div>

    <article class="portal-card rems-my-pets">

        <div class="rems-my-pets-heading">
            <h2>My Pets</h2>
            <p>Your registered pets and their information.</p>
        </div>

        <div id="portal-registered-pets"></div>

        <nav id="portal-pet-pagination"
            class="portal-pet-pagination"
            aria-label="My Pets pagination">
        </nav>

    </article>

    <dialog id="portal-add-pet-dialog"
        class="rems-add-pet-dialog"
        aria-labelledby="portal-add-pet-title">

        <div class="rems-add-pet-content">

            <div class="rems-add-pet-header">

                <div>
                    <h2 id="portal-add-pet-title">
                        Add New Pet
                    </h2>
                    <p>Register your furry or feathered companion.</p>
                </div>

                <button type="button"
                    id="portal-close-add-pet"
                    class="rems-pet-modal-close"
                    aria-label="Close">
                    &times;
                </button>

            </div>

            <form class="portal-booking-form" id="portal-pet-form">
    <div class="rems-photo-field">
        <label class="rems-pet-photo-preview" for="rems-pet-photo">
            <img id="portal-new-pet-preview" alt="Pet photo preview" hidden>
            <span id="portal-pet-photo-placeholder"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 7h4l2-3h4l2 3h4v13H4z"/><circle cx="12" cy="13" r="3"/></svg>Upload Photo</span>
        </label>
        <input id="rems-pet-photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp,image/gif" required>
        <small>Pet photo</small>
    </div>
    <label>Pet name *<input name="name" maxlength="100" placeholder="e.g. Charlie" required></label>
    <div class="rems-species-choice"><label for="rems-species-native">Species *</label><select id="rems-species-native" tabindex="-1" name="species" required><option value="">Choose a species</option><?php foreach (CUSTOMER_PET_SPECIES as $species): ?><option><?= htmlspecialchars($species, ENT_QUOTES, 'UTF-8') ?></option><?php endforeach; ?></select><button type="button" class="rems-species-trigger" aria-expanded="false">Choose a species</button><div class="rems-combo-list" hidden></div></div>
    <div class="rems-combo"><label>Breed *<input name="breed" id="portal-pet-breed" maxlength="100" placeholder="Search or enter breed" autocomplete="off" required></label><button type="button" class="rems-combo-toggle" aria-label="Show breeds" aria-expanded="false"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><datalist id="portal-breed-options"></datalist><div class="rems-combo-list" hidden></div></div>
    <div class="rems-pet-fields">
        <label>Pet birthday<input type="date" name="birthday" max="<?= manilaNow()->format('Y-m-d') ?>" required></label>
        <label>Age<input name="age_display" placeholder="Auto-calculated" readonly><input name="estimated_age" type="number" min="0" max="1200" step="1" placeholder="Estimated months" hidden disabled></label>
        <label class="rems-unknown-birthday"><input type="checkbox" name="unknown_birthday"> I don't know my pet's exact birthday.</label>
        <div class="rems-species-choice"><label for="rems-gender-trigger">Gender *</label><select id="rems-gender-native" name="gender" tabindex="-1" required><option value="">Select gender</option><option>Male</option><option>Female</option></select><button id="rems-gender-trigger" type="button" class="rems-species-trigger" aria-expanded="false">Select gender</button><div class="rems-combo-list" hidden></div></div>
        <label>Color / Markings *<input name="marking" maxlength="100" placeholder="e.g. Light brown" required></label>
        <div class="rems-combo"><label>Weight (kg) *<input type="number" name="weight_kg" min="0.01" max="150" step="0.01" placeholder="e.g. 5.5" required></label><button type="button" class="rems-combo-toggle" aria-label="Show weights" aria-expanded="false"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><div class="rems-combo-list" hidden></div></div>
        <label>Pet size<input name="size" placeholder="Auto-calculated" readonly></label>
    </div>
    <p class="portal-help">Pet size is automatically determined by weight and is subject to staff verification.</p>
    <div class="rems-pet-actions"><button type="button" class="filter" id="rems-cancel-pet">Cancel</button><button type="submit" class="primary" id="portal-register-pet">Register Pet</button></div>
</form>

        </div>

    </dialog>

</section>
        <!-- Activity shows order receipts and appointment decisions returned for this account. -->
        <section id="portal-history" aria-labelledby="portal-history-title" hidden>
            <div class="portal-heading"><div><h1 id="portal-history-title">My Activity</h1><p>Check your pickup orders and booked visits.</p></div><button type="button" class="filter" id="refresh-activity">Refresh</button></div>
            <section class="portal-card portal-activity-calendar" id="portal-activity-calendar" aria-label="My Appointment Calendar"></section>
            <div class="portal-booking-grid">
                <article class="portal-card"><h2>Pickup Orders</h2><div id="portal-orders"></div></article>
                <article class="portal-card"><h2>Appointments</h2><div id="portal-appointments"></div></article>
            </div>
        </section>
    </main>

  <!-- Customer Receipt -->
<dialog class="portal-receipt" id="portal-receipt" aria-labelledby="portal-receipt-title">

    <div class="portal-receipt-card modern-receipt">

        <button type="button" class="close" aria-label="Close">×</button>

        <div class="portal-receipt-header">
            <div class="receipt-logo-wrap">
                <?= logo() ?>
            </div>

            <h2 id="portal-receipt-title">Pickup Order Receipt</h2>

            <p class="receipt-shop-name">Rem’s Pet Supplies &amp; Accessories Shop</p>

            <p class="receipt-meta" id="portal-receipt-datetime"></p>
        </div>

        <div class="receipt-divider"></div>

        <div class="portal-receipt-body" id="portal-receipt-content"></div>

        <div class="portal-receipt-footer">
            <p>Thank you for your reservation! Come back soon for more goodies for your furbabies.</p>
        </div>

        <form method="dialog" class="portal-receipt-actions">
            <button class="filter" autofocus>Close</button>
            <button type="button" class="primary" id="portal-receipt-download">Download PDF</button>
            <button type="button" class="primary" id="portal-receipt-print">Print Receipt</button>
        </form>

    </div>

</dialog>

<!-- Printable Receipt -->
<section class="portal-receipt-printout" aria-labelledby="portal-print-title">

    <div class="portal-receipt-paper modern-receipt">

        <div class="portal-receipt-header">
            <div class="receipt-logo-wrap">
                <?= logo() ?>
            </div>

            <h1 id="portal-print-title">Pickup Order Receipt</h1>

            <p class="receipt-shop-name">Rem’s Pet Supplies &amp; Accessories Shop</p>

            <p class="receipt-meta" id="portal-print-datetime"></p>
        </div>

        <div class="receipt-divider"></div>

        <div class="portal-receipt-body" id="portal-print-content"></div>

        <div class="portal-receipt-footer">
            <p>Thank you for your reservation! Come back soon for more goodies for your furbabies.</p>
        </div>

    </div>

</section>
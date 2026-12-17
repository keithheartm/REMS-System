/* Shared JavaScript for Admin and Super Admin staff account forms, including account creation and enable or disable actions. */

const staffAccountsPanel = document.querySelector('#staff-accounts');
const staffAccountListDisplay = document.querySelector('#staff-account-list');
const staffAccountDialog = document.querySelector('#staff-account-dialog');
const staffAccountForm = document.querySelector('#staff-account-form');
const staffAccountMessage = document.querySelector('#staff-account-message');
const staffAccountError = document.querySelector('#staff-account-error');

// Sends a form-encoded staff account request to the authenticated server endpoint.
async function staffAccountRequest(payload) {
    const response = await fetch(location.pathname, { method: 'POST', body: payload });
    const result = await response.json();
    if (!response.ok)
        throw new Error(result.message || 'Staff accounts are temporarily unavailable.');
    return result;
}

// Builds the action and CSRF fields used by staff list and status requests.
function staffActionData(action) {
    return new URLSearchParams({ action, csrf: staffAccountForm.elements.csrf.value });
}

// Creates a text-only element for the staff account list.
function staffAccountElement(tag, className, text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

// Displays staff account statuses and offers an enable or disable action for each entry.

/* PawREM Staff Modal presentation */

function initStaffRoleDropdown() {
    const select = staffAccountForm.elements.staff_role;

    const roles = {
        cashier: {
            name: 'Cashier',
            desc: 'POS, sales and payment verification.',
            icon: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M15 14h3"/>'
        },
        inventory: {
            name: 'Inventory Staff',
            desc: 'Inventory, stock levels and restocking.',
            icon: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 8v8l9 5 9-5V8M12 13v8"/>'
        },
        booking: {
            name: 'Booking Staff',
            desc: 'Grooming and pet hotel reservations.',
            icon: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18m-13 5 3 3 5-5"/>'
        }
    };

    const svg = (path) =>
        '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        path +
        '</svg>';

    const wrapper = document.createElement('div');
    wrapper.className = 'sam-select';

    select.before(wrapper);
    wrapper.append(select);

    select.classList.add('sam-select-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'sam-select-trigger';
    trigger.setAttribute('aria-label', 'Staff Role');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', 'sam-role-options');

    const menu = document.createElement('div');
    menu.id = 'sam-role-options';
    menu.className = 'sam-select-menu';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', 'Staff roles');
    menu.hidden = true;

    wrapper.append(trigger, menu);

    function closeMenu(restoreFocus = false) {
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus) trigger.focus();
    }

    function refreshDropdown() {
        const role = roles[select.value];

        trigger.innerHTML =
            (role ? svg(role.icon) : '') +
            '<span class="sam-select-value">' +
            (role ? role.name : 'Select Staff Role') +
            '</span><span class="sam-select-chevron">' +
            svg('<path d="m6 9 6 6 6-6"/>') +
            '</span>';

        trigger.setAttribute(
            'aria-label',
            'Staff Role: ' + (role ? role.name : 'Select Staff Role')
        );

        menu.querySelectorAll('[role="option"]').forEach((option) => {
            option.setAttribute('aria-selected', String(option.dataset.value === select.value));
        });
    }

    Object.entries(roles).forEach(([value, role]) => {
        const option = document.createElement('button');

        option.type = 'button';
        option.className = 'sam-select-option';
        option.dataset.value = value;
        option.setAttribute('role', 'option');

        option.innerHTML =
            svg(role.icon) +
            '<span class="sam-option-text"><strong>' +
            role.name +
            '</strong><small>' +
            role.desc +
            '</small></span>';

        option.addEventListener('click', () => {
            select.value = value;

            select.dispatchEvent(new Event('change', { bubbles: true }));

            closeMenu(true);
        });

        menu.append(option);
    });

    function openMenu() {
        menu.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');

        const option =
            menu.querySelector('[aria-selected="true"]') || menu.querySelector('[role="option"]');

        option?.focus();
    }

    trigger.addEventListener('click', () => {
        if (menu.hidden) openMenu();
        else closeMenu();
    });

    trigger.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openMenu();
        }
    });

    menu.addEventListener('keydown', (event) => {
        const options = [...menu.querySelectorAll('[role="option"]')];
        const index = options.indexOf(document.activeElement);

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const offset = event.key === 'ArrowDown' ? 1 : -1;
            options[(index + offset + options.length) % options.length].focus();
        }

        if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            options[event.key === 'Home' ? 0 : options.length - 1].focus();
        }

        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeMenu(true);
        }

        if (event.key === 'Tab') {
            closeMenu();
        }
    });

    document.addEventListener('pointerdown', (event) => {
        if (!wrapper.contains(event.target)) closeMenu();
    });

    select.addEventListener('change', refreshDropdown);

    select.addEventListener('invalid', (event) => {
        event.preventDefault();
        staffAccountError.textContent = 'Please select a Staff Role.';
        trigger.focus();
    });

    staffAccountForm.addEventListener('reset', () => {
        queueMicrotask(refreshDropdown);
        closeMenu();
    });

    staffAccountDialog.addEventListener('close', () => closeMenu());

    staffAccountForm.refreshRoleDropdown = refreshDropdown;

    refreshDropdown();
}

initStaffRoleDropdown();

function syncStaffModal() {
    staffAccountForm.refreshRoleDropdown?.();
    const fields = staffAccountForm.elements;
    const editing = fields.action.value === 'edit_staff';

    document.querySelector('#sam-password-section').hidden = editing;

    staffAccountDialog.querySelector('.sam-subtitle').textContent = editing
        ? 'Update staff information and assigned responsibilities.'
        : 'Enter staff information and assign responsibilities.';

    const roles = {
        cashier: {
            name: 'Cashier',
            description: 'POS, sales and payment verification.',
            icon: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M15 14h3"/>'
        },
        inventory: {
            name: 'Inventory Staff',
            description: 'Product inventory, stock levels and restocking.',
            icon: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 8v8l9 5 9-5V8M12 13v8"/>'
        },
        booking: {
            name: 'Booking Staff',
            description: 'Grooming, pet hotel bookings and reservations.',
            icon: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18m-13 5 3 3 5-5"/>'
        }
    };

    const role = roles[fields.staff_role.value];
    const preview = document.querySelector('#sam-role-preview');

    preview.hidden = !role;

    if (!role) return;

    document.querySelector('#sam-role-name').textContent = role.name;
    document.querySelector('#sam-role-description').textContent = role.description;

    document.querySelector('#sam-role-icon').innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        role.icon +
        '</svg>';
}

staffAccountForm.elements.staff_role.addEventListener('change', syncStaffModal);

document.querySelector('#sam-cancel').addEventListener('click', () => {
    staffAccountDialog.close();
});

function openStaffEdit(account) {
    staffAccountForm.reset();
    staffAccountError.textContent = '';

    const fields = staffAccountForm.elements;

    fields.action.value = 'edit_staff';
    fields.username.value = account.username;
    fields.username.readOnly = true;

    fields.first_name.value = account.firstName || '';
    fields.middle_name.value = account.middleName || '';
    fields.last_name.value = account.lastName || '';
    fields.email.value = account.email || '';
    fields.contact_number.value = account.contactNumber || '';
    fields.staff_role.value = account.staffRole === 'unassigned' ? '' : account.staffRole;

    for (const field of ['password', 'confirmation']) {
        fields[field].disabled = true;
        fields[field].required = false;
        fields[field].value = '';
    }

    const heading = staffAccountDialog.querySelector('h2');
    if (heading) heading.textContent = 'Edit Staff Account';

    staffAccountForm.querySelector('button[type="submit"]').textContent = 'Save Changes';

    syncStaffModal();
    staffAccountDialog.showModal();
}
/* REMS_ADMIN_STAFF_MANAGEMENT_V2 */

const remsAdminStaffState = {
    accounts: [],
    search: '',
    role: '',
    page: 1,
    pageSize: 5,
    controls: null
};

function remsAdminStaffView() {
    return document.querySelector('#admin')?.dataset.role === 'admin';
}

function remsInitAdminStaffControls() {
    const state = remsAdminStaffState;
    if (state.controls) return state.controls;

    const block = staffAccountElement('div', 'rems-admin-staff-controls');
    const stats = staffAccountElement('div', 'rems-admin-staff-stats');

    const totalCard = staffAccountElement('div', 'rems-admin-staff-stat');
    const activeCard = staffAccountElement('div', 'rems-admin-staff-stat');

    const total = staffAccountElement('strong', '', '0');
    const active = staffAccountElement('strong', '', '0');

    totalCard.append(
        staffAccountElement('span', '', 'Staff Members'),
        total
    );

    activeCard.append(
        staffAccountElement('span', '', 'Active Staff'),
        active
    );

    stats.append(totalCard, activeCard);

    const toolbar = staffAccountElement('div', 'rems-admin-staff-toolbar');

    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Search by name, email, or role';
    search.setAttribute('aria-label', 'Search staff accounts');

    const dropdown = document.createElement('details');
    dropdown.className = 'rems-admin-role-dropdown';

    const trigger = document.createElement('summary');

    const title = staffAccountElement('span', '', 'All roles');

    const arrow = document.createElement('span');
    arrow.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

    trigger.append(title, arrow);

    const menu = staffAccountElement('div', 'rems-admin-role-menu');

    const roles = {
        '': 'All roles',
        cashier: 'Cashier',
        inventory: 'Inventory Staff',
        booking: 'Booking Staff',
        unassigned: 'Unassigned'
    };

    for (const [value, label] of Object.entries(roles)) {
        const option = staffAccountElement('button', '', label);
        option.type = 'button';
        option.dataset.value = value;
        option.setAttribute('aria-pressed', String(value === state.role));

        option.addEventListener('click', () => {
            state.role = value;
            state.page = 1;
            title.textContent = label;
            dropdown.open = false;

            for (const item of menu.querySelectorAll('button')) {
                item.setAttribute(
                    'aria-pressed',
                    String(item.dataset.value === state.role)
                );
            }

            renderStaffAccounts(state.accounts);
            trigger.focus();
        });

        menu.append(option);
    }

    dropdown.append(trigger, menu);

    document.addEventListener('pointerdown', event => {
        if (!dropdown.contains(event.target)) dropdown.open = false;
    });

    dropdown.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            dropdown.open = false;
            trigger.focus();
        }
    });

    search.addEventListener('input', () => {
        state.search = search.value.trim().toLowerCase();
        state.page = 1;
        renderStaffAccounts(state.accounts);
    });

    toolbar.append(search, dropdown);
    block.append(stats, toolbar);

    staffAccountListDisplay.before(block);

    const footer = staffAccountElement('div', 'rems-admin-staff-footer');
    staffAccountListDisplay.after(footer);

    state.controls = { total, active, footer, roles };

    return state.controls;
}

function remsFilterAdminStaff(accounts) {
    const state = remsAdminStaffState;
    const controls = remsInitAdminStaffControls();

    state.accounts = accounts;

    controls.total.textContent = String(accounts.length);

    controls.active.textContent = String(
        accounts.filter(account => account.active).length
    );

    const filtered = accounts.filter(account => {
        const role = account.staffRole || 'unassigned';

        const searchable = [
            account.firstName,
            account.middleName,
            account.lastName,
            account.username,
            account.email,
            account.contactNumber,
            controls.roles[role]
        ].filter(Boolean).join(' ').toLowerCase();

        return (!state.role || role === state.role) &&
               (!state.search || searchable.includes(state.search));
    });

    const pages = Math.max(1, Math.ceil(filtered.length / state.pageSize));

    state.page = Math.max(1, Math.min(state.page, pages));

    const start = (state.page - 1) * state.pageSize;

    const count = staffAccountElement(
        'span',
        '',
        filtered.length
            ? 'Showing ' + (start + 1) + '-' +
              Math.min(start + state.pageSize, filtered.length) +
              ' of ' + filtered.length + ' staff accounts'
            : '0 staff accounts'
    );

    const nav = staffAccountElement('div', 'rems-admin-staff-pages');

    function addPage(label, page, disabled) {
        const button = staffAccountElement('button', 'filter', label);
        button.type = 'button';
        button.disabled = disabled;

        button.addEventListener('click', () => {
            state.page = page;
            renderStaffAccounts(state.accounts);
        });

        nav.append(button);
    }

    addPage('Previous', state.page - 1, state.page === 1);
    nav.append(staffAccountElement('span', '', state.page + ' / ' + pages));
    addPage('Next', state.page + 1, state.page === pages);

    controls.footer.replaceChildren(count, nav);

    return filtered.slice(start, start + state.pageSize);
}

function renderStaffAccounts(accounts) {
    if (remsAdminStaffView()) {
        accounts = remsFilterAdminStaff(accounts);
    }
    staffAccountListDisplay.replaceChildren();
    if (!accounts.length) {
        staffAccountListDisplay.append(
            staffAccountElement('p', 'staff-account-empty', (remsAdminStaffView() && remsAdminStaffState.accounts.length ? 'No staff accounts match your filters.' : 'No staff login accounts yet.'))
        );
    }
    for (const account of accounts) {
        const row = staffAccountElement('div', 'staff-account-row');
        const roleLabels = {
            cashier: 'Cashier',
            inventory: 'Inventory Staff',
            booking: 'Booking Staff',
            unassigned: 'Unassigned'
        };

        const fullName = [account.firstName, account.middleName, account.lastName]
            .filter(Boolean)
            .join(' ');

        const roleLabel = roleLabels[account.staffRole] || 'Unassigned';

        const name = staffAccountElement(
            'strong',
            '',
            (fullName ? fullName + ' (' + account.username + ')' : account.username) +
                ' - ' +
                roleLabel
        );
        const status = staffAccountElement(
            'span',
            'operation-badge ' + (account.active ? 'active' : 'inactive'),
            account.active ? 'Active' : 'Disabled'
        );
        const button = staffAccountElement(
            'button',
            'filter',
            account.active ? 'Disable' : 'Enable'
        );
        button.type = 'button';
        button.addEventListener('click', async () => {
            button.disabled = true;
            staffAccountMessage.textContent = '';
            const data = staffActionData('set_staff_status');
            data.set('username', account.username);
            data.set('active', account.active ? '0' : '1');
            try {
                const result = await staffAccountRequest(data);
                renderStaffAccounts(result.accounts);
                staffAccountMessage.textContent = result.message;
            } catch (error) {
                staffAccountMessage.textContent = error.message;
                button.disabled = false;
            }
        });
        button.setAttribute('aria-label', button.textContent + ' ' + account.username);
        const editButton = staffAccountElement('button', 'filter');
        editButton.type = 'button';
        editButton.innerHTML =
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 3 5 5L8 21H3v-5L16 3ZM13 6l5 5"/></svg> Edit';
        editButton.setAttribute('aria-label', 'Edit ' + account.username);
        editButton.addEventListener('click', () => openStaffEdit(account));

        /* REMS_ADMIN_STAFF_UI_V1 */
        if (document.querySelector('#admin')?.dataset.role === 'admin') {
            const actionLabel = account.active ? 'Disable' : 'Enable';
            const actionIcon = account.active
                ? '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>'
                : '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>';

            button.innerHTML =
                '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                actionIcon +
                '</svg><span>' + actionLabel + '</span>';

            const actions = staffAccountElement(
                'div',
                'rems-admin-staff-actions'
            );

            actions.append(button, editButton);
            row.append(name, status, actions);
        } else {
            row.append(name, status, editButton, button);
        }
        staffAccountListDisplay.append(row);
    }
}

document.querySelector('#open-staff-account').addEventListener('click', () => {
    const fields = staffAccountForm.elements;

    fields.action.value = 'create_staff';
    fields.username.readOnly = false;

    for (const field of ['password', 'confirmation']) {
        fields[field].disabled = false;
        fields[field].required = true;
    }

    const heading = staffAccountDialog.querySelector('h2');
    if (heading) heading.textContent = 'Create Staff Account';

    staffAccountForm.querySelector('button[type="submit"]').textContent = 'Create Staff Account';
    staffAccountForm.reset();
    staffAccountError.textContent = '';
    syncStaffModal();
    staffAccountDialog.showModal();
});

// Submit the account creation form once, then refresh the active and disabled account list.
staffAccountForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = staffAccountForm.querySelector('button[type="submit"]');
    if (button.disabled) return;
    staffAccountError.textContent = '';
    button.disabled = true;
    try {
        const result = await staffAccountRequest(new FormData(staffAccountForm));
        renderStaffAccounts(result.accounts);
        staffAccountDialog.close();
        staffAccountForm.reset();
        staffAccountMessage.textContent = result.message;
    } catch (error) {
        staffAccountError.textContent = error.message;
    } finally {
        button.disabled = false;
    }
});

let staffListLoaded = false;
// Loads the staff list once when its page is first opened and reports failures in the panel.
async function loadStaffAccounts() {
    if (staffListLoaded && !remsAdminStaffView()) return;
    staffAccountMessage.textContent = 'Loading staff accounts…';
    try {
        const result = await staffAccountRequest(staffActionData('list_staff'));
        renderStaffAccounts(result.accounts);
        staffAccountMessage.textContent = '';
        staffListLoaded = true;
    } catch (error) {
        staffAccountMessage.textContent = error.message;
    }
}

if (document.querySelector('#admin').dataset.role === 'super_admin') {
    staffAccountDialog
        .querySelector('.close')
        .addEventListener('click', () => staffAccountDialog.close());
    loadStaffAccounts();
} else {
    document.addEventListener('rems:section', (event) => {
        staffAccountsPanel.hidden = event.detail !== 'User Management';
        if (!staffAccountsPanel.hidden) loadStaffAccounts();
    });
}

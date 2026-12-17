// REMS_SUPER_ADMIN_ACCOUNT_STATUS_V1
(() => {
    const openButton = document.querySelector('#open-admin-account');
    const dialog = document.querySelector('#admin-account-dialog');
    const form = document.querySelector('#admin-account-form');
    const title = document.querySelector('#admin-account-title');
    const errorMessage = document.querySelector('#admin-account-error');
    const successMessage = document.querySelector('#admin-account-message');
    if (!dialog || !form || !title || !errorMessage || !successMessage) return;

    const closeButton = dialog.querySelector('.close');
    const submitButton = form.querySelector('button[type="submit"]');
    const passwords = [form.elements.password, form.elements.confirmation];
    const profileFields = ['first_name', 'middle_name', 'last_name', 'email', 'contact_number'];

    function openEditor(button = null) {
        form.reset();
        const editing = button !== null;
        form.elements.action.value = editing ? 'edit_admin_profile' : 'create_admin';
        form.elements.username.readOnly = editing;
        form.elements.username.value = editing ? button.dataset.username : '';
        const keys = ['firstName', 'middleName', 'lastName', 'email', 'contactNumber'];
        profileFields.forEach((field, index) => {
            form.elements[field].value = editing ? button.dataset[keys[index]] || '' : '';
        });
        for (const field of passwords) {
            field.disabled = editing;
            field.required = !editing;
            field.closest('label').hidden = editing;
        }
        title.textContent = editing ? 'Edit Admin Account' : 'Add Admin Account';
        submitButton.textContent = editing ? 'Save Changes' : 'Add Admin Account';
        errorMessage.textContent = '';
        successMessage.textContent = '';
        dialog.showModal();
    }

    openButton?.addEventListener('click', () => openEditor());
    closeButton.addEventListener('click', () => {
        if (!submitButton.disabled) dialog.close();
    });
    dialog.addEventListener('cancel', (event) => {
        if (submitButton.disabled) event.preventDefault();
    });

    async function send(data) {
        const response = await fetch(location.pathname, {
            method: 'POST',
            body: data,
            headers: { Accept: 'application/json' }
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || 'Account request failed.');
        return result;
    }

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (submitButton.disabled) return;
        errorMessage.textContent = '';
        const editing = form.elements.action.value === 'edit_admin_profile';
        if (!editing) {
            const password = form.elements.password.value;
            if (password !== form.elements.confirmation.value) {
                errorMessage.textContent = 'Passwords do not match.';
                return;
            }
            if (new TextEncoder().encode(password).length > 72) {
                errorMessage.textContent = 'Password must not exceed 72 bytes.';
                return;
            }
        }
        submitButton.disabled = closeButton.disabled = true;
        submitButton.textContent = 'Saving...';
        try {
            const result = await send(new FormData(form));
            successMessage.textContent = result.message;
            dialog.close();
            location.reload();
        } catch (error) {
            errorMessage.textContent = error.message;
        } finally {
            submitButton.disabled = closeButton.disabled = false;
            submitButton.textContent = editing ? 'Save Changes' : 'Add Admin Account';
        }
    });

    document.addEventListener('click', async (event) => {
        const edit = event.target.closest('[data-rems-edit-admin]');
        if (edit) {
            openEditor(edit);
            return;
        }
        const button = event.target.closest('[data-rems-account-status]');
        if (!button || button.disabled) return;
        const active = button.dataset.active === '1';
        const customer = button.dataset.remsAccountStatus === 'customer';
        const targetMessage = customer
            ? document.querySelector('#customer-account-message')
            : successMessage;
        if (!window.confirm((active ? 'Activate ' : 'Deactivate ') + button.dataset.username + '?'))
            return;
        button.disabled = true;
        try {
            const data = new FormData();
            data.set('csrf', form.elements.csrf.value);
            data.set('action', customer ? 'set_customer_status' : 'set_admin_status');
            data.set('username', button.dataset.username);
            data.set('active', active ? '1' : '0');
            const result = await send(data);
            if (targetMessage) targetMessage.textContent = result.message;
            location.reload();
        } catch (error) {
            if (targetMessage) targetMessage.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });
})();

// REMS_SUPER_ADMIN_PAGINATION_V1
(() => {
    const pageSize = 10;

    function attachPager(container, getRows, insertPager) {
        if (!container) return;

        let page = 1;
        const previous = document.createElement('button');
        const next = document.createElement('button');
        const info = document.createElement('span');
        const pager = document.createElement('nav');
        const originalDisplay = new WeakMap();

        pager.className = 'pagination';
        previous.className = 'filter';
        next.className = 'filter';

        previous.type = next.type = 'button';
        previous.textContent = 'Previous';
        next.textContent = 'Next';

        pager.append(previous, info, next);
        insertPager(pager);

        function render() {
            const rows = getRows();
            const pages = Math.max(1, Math.ceil(rows.length / pageSize));

            page = Math.min(page, pages);

            rows.forEach((row, index) => {
                if (!originalDisplay.has(row)) {
                    originalDisplay.set(row, row.style.display);
                }

                const visible = index >= (page - 1) * pageSize && index < page * pageSize;

                row.style.display = visible ? originalDisplay.get(row) : 'none';
            });

            const pageText = 'Page ' + page + ' of ' + pages;
            if (info.textContent !== pageText) info.textContent = pageText;
            previous.disabled = page === 1;
            next.disabled = page === pages;
            pager.style.display = pages > 1 ? '' : 'none';
        }

        previous.addEventListener('click', () => {
            page = Math.max(1, page - 1);
            render();
        });

        next.addEventListener('click', () => {
            page++;
            render();
        });

        new MutationObserver(render).observe(container, {
            childList: true,
            subtree: true
        });

        render();
    }

    const admins = document.querySelector('[aria-labelledby="administrator-accounts-heading"]');

    attachPager(
        admins,
        () => [...admins.querySelectorAll('.staff-account-row')].slice(1),
        (pager) => admins.append(pager)
    );

    const staff = document.querySelector('#staff-account-list');

    attachPager(
        staff,
        () => [...staff.querySelectorAll('.staff-account-row')],
        (pager) => staff.after(pager)
    );

    const customers = document.querySelector('[aria-labelledby="customer-accounts-heading"] tbody');

    attachPager(
        customers,
        () => [...customers.querySelectorAll('tr')],
        (pager) => customers.closest('table').after(pager)
    );
})();

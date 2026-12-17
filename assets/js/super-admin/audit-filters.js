(() => {
    const form = document.querySelector('#rems-super-admin-audit-filters');
    if (!form) return;

    const dropdowns = [];

    for (const [index, select] of [...form.querySelectorAll('select')].entries()) {
        const label = select.closest('label');
        if (!label) continue;

        const field = document.createElement('div');
        field.className = 'rems-audit-field';

        const caption = document.createElement('span');
        caption.textContent = [...label.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent.trim())
            .join(' ')
            .trim();

        caption.id = 'rems-audit-label-' + index;

        const control = document.createElement('div');
        control.className = 'rems-audit-control';

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'rems-audit-trigger filter';
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');

        const value = document.createElement('span');
        value.id = 'rems-audit-value-' + index;
        trigger.append(value);
        trigger.setAttribute('aria-labelledby', caption.id + ' ' + value.id);

        const menu = document.createElement('div');
        menu.id = 'rems-audit-options-' + index;
        menu.className = 'rems-audit-options';
        menu.setAttribute('role', 'listbox');
        menu.setAttribute('aria-labelledby', caption.id);
        menu.hidden = true;

        trigger.setAttribute('aria-controls', menu.id);

        function close(restoreFocus = false) {
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            if (restoreFocus) trigger.focus();
        }

        function sync() {
            value.textContent = select.selectedOptions[0]?.textContent.trim() || 'All';

            for (const button of menu.querySelectorAll('[role="option"]')) {
                button.setAttribute(
                    'aria-selected',
                    String(Number(button.dataset.index) === select.selectedIndex)
                );
            }
        }

        function open() {
            dropdowns.forEach((dropdown) => dropdown.close());

            menu.replaceChildren();

            [...select.options].forEach((option, optionIndex) => {
                if (option.disabled) return;

                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'rems-audit-option';
                button.setAttribute('role', 'option');
                button.tabIndex = -1;
                button.dataset.index = String(optionIndex);
                button.textContent = option.textContent;

                button.addEventListener('click', () => {
                    select.selectedIndex = optionIndex;
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    close(true);
                });

                menu.append(button);
            });

            sync();
            menu.hidden = false;
            trigger.setAttribute('aria-expanded', 'true');

            (menu.querySelector('[aria-selected="true"]') || menu.querySelector('button'))?.focus();
        }

        trigger.addEventListener('click', () => {
            if (menu.hidden) open();
            else close(true);
        });

        control.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                close(true);
                return;
            }

            if (event.key === 'Tab') {
                close();
                return;
            }

            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();

                if (menu.hidden) {
                    open();
                    return;
                }

                const options = [...menu.querySelectorAll('button')];
                if (!options.length) return;

                const current = options.indexOf(document.activeElement);
                let next = current;

                if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = options.length - 1;
                else if (event.key === 'ArrowDown') next = (current + 1) % options.length;
                else next = (current + options.length - 1) % options.length;

                options[next]?.focus();
            }
        });

        const nativeLabel = document.createElement('label');
        nativeLabel.textContent = caption.textContent;
        nativeLabel.hidden = true;

        label.replaceWith(field);
        field.append(caption, select, control);
        control.append(trigger, menu);

        select.hidden = true;
        select.tabIndex = -1;
        select.addEventListener('change', sync);

        dropdowns.push({ control, close });
        sync();
    }

    document.addEventListener('click', (event) => {
        dropdowns.forEach((dropdown) => {
            if (!dropdown.control.contains(event.target)) dropdown.close();
        });
    });

    document.addEventListener('focusin', (event) => {
        dropdowns.forEach((dropdown) => {
            if (!dropdown.control.contains(event.target)) dropdown.close();
        });
    });
})();

// Keep Audit Logs pagination visible at normal browser zoom.
(() => {
    const table = document.querySelector('#rems-audit-table-scroll');
    const pagination = document.querySelector('#rems-audit-pagination');

    if (!table || !pagination) return;

    function fitAuditTable() {
        const top = Math.max(0, table.getBoundingClientRect().top);
        const footer = pagination.getBoundingClientRect().height;

        const available = Math.max(96, Math.floor(window.innerHeight - top - footer - 18));

        table.style.setProperty('--audit-scroll-height', available + 'px');
    }

    window.addEventListener('resize', fitAuditTable);
    window.addEventListener('load', fitAuditTable);

    if ('ResizeObserver' in window) {
        const observer = new ResizeObserver(fitAuditTable);
        const filters = document.querySelector('#rems-super-admin-audit-filters');

        if (filters) observer.observe(filters);
        observer.observe(pagination);
    }

    document.fonts?.ready.then(fitAuditTable);
    fitAuditTable();
})();

// REMS - dependent audit staff role filter.
(() => {
    function initStaffRoleFilter() {
        const form = document.querySelector('form[aria-label="Audit log filters"]');
        if (!form) return;

        const role = form.querySelector('select[name="role"]');
        const field = form.querySelector('[data-audit-staff-role]');
        const staff = field?.querySelector('select');

        if (!role || !field || !staff) return;

        function sync() {
            const visible = role.value === 'staff';
            field.hidden = !visible;

            if (!visible && staff.value !== '') {
                staff.value = '';
                staff.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }

        role.addEventListener('change', sync);
        sync();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initStaffRoleFilter);
    } else {
        initStaffRoleFilter();
    }
})();

// REMS - cascading role menu.
(() => {
    function initNestedRole() {
        const root = document.querySelector('.rems-audit-nested-role');
        if (!root) return;

        const role = root.querySelector('[name="role"]');
        const staff = root.querySelector('[name="staffRole"]');
        const trigger = root.querySelector('.rems-role-trigger');
        const current = root.querySelector('[data-role-current]');
        const main = root.querySelector('#rems-role-menu');
        const submenu = root.querySelector('#rems-staff-menu');
        const staffOption = main.querySelector('[data-main-role="staff"]');

        function update() {
            const active = [...main.querySelectorAll('button')].find(
                (b) => b.dataset.mainRole === role.value
            );

            const selectedStaff = [...submenu.querySelectorAll('button')].find(
                (b) => b.dataset.subRole === staff.value
            );

            current.textContent =
                role.value === 'staff' && staff.value
                    ? 'Staff / ' + selectedStaff.textContent.trim()
                    : active?.textContent.trim() || 'All roles';

            for (const b of main.querySelectorAll('button')) {
                b.classList.toggle('selected', b.dataset.mainRole === role.value);
            }

            for (const b of submenu.querySelectorAll('button')) {
                b.classList.toggle('selected', b.dataset.subRole === staff.value);
            }

            trigger.title = current.textContent;
            trigger.setAttribute('aria-label', 'Role: ' + current.textContent);
        }

        function closeSub() {
            submenu.hidden = true;
            staffOption.setAttribute('aria-expanded', 'false');
        }

        function closeMenus(focus = false) {
            main.hidden = true;
            closeSub();
            trigger.setAttribute('aria-expanded', 'false');
            if (focus) trigger.focus();
        }

        function openSub() {
            submenu.hidden = false;
            staffOption.setAttribute('aria-expanded', 'true');

            let left = main.offsetLeft + main.offsetWidth + 5;
            const bounds = root.getBoundingClientRect();

            if (bounds.left + left + submenu.offsetWidth > innerWidth - 12) {
                left = main.offsetLeft - submenu.offsetWidth - 5;
            }

            submenu.style.left = Math.max(8 - bounds.left, left) + 'px';
            submenu.style.top = main.offsetTop + staffOption.offsetTop - main.scrollTop + 'px';
        }

        function openMain() {
            main.hidden = false;
            trigger.setAttribute('aria-expanded', 'true');
        }

        trigger.onclick = () => {
            if (main.hidden) {
                openMain();
                main.querySelector('.selected')?.focus();
            } else {
                closeMenus();
            }
        };

        trigger.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                openMain();
                main.querySelector('button')?.focus();
            }
        });

        main.addEventListener('click', (e) => {
            const button = e.target.closest('[data-main-role]');
            if (!button) return;

            const value = button.dataset.mainRole;

            if (value === 'staff') {
                if (role.value !== 'staff') staff.value = '';
                role.value = 'staff';
                update();
                openSub();
                submenu.querySelector('.selected')?.focus();
                return;
            }

            role.value = value;
            staff.value = '';
            update();
            closeMenus(true);
        });

        submenu.addEventListener('click', (e) => {
            const button = e.target.closest('[data-sub-role]');
            if (!button) return;
            role.value = 'staff';
            staff.value = button.dataset.subRole;
            update();
            closeMenus(true);
        });

        root.addEventListener('keydown', (e) => {
            const menu = e.target.closest('.rems-role-menu');
            if (!menu) return;

            const buttons = [...menu.querySelectorAll('button')];
            const index = buttons.indexOf(document.activeElement);

            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const step = e.key === 'ArrowDown' ? 1 : -1;
                buttons[(index + step + buttons.length) % buttons.length]?.focus();
            }

            if (e.key === 'ArrowRight' && e.target === staffOption) {
                e.preventDefault();
                staffOption.click();
            }

            if (e.key === 'ArrowLeft' && menu === submenu) {
                e.preventDefault();
                closeSub();
                staffOption.focus();
            }

            if (e.key === 'Escape') {
                e.preventDefault();
                closeMenus(true);
            }
        });

        document.addEventListener('click', (e) => {
            if (!root.contains(e.target)) closeMenus();
        });

        root.addEventListener('focusout', (e) => {
            if (e.relatedTarget && !root.contains(e.relatedTarget)) {
                closeMenus();
            }
        });

        update();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initNestedRole);
    } else {
        initNestedRole();
    }
})();

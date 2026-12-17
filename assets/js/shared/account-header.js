/* Shared account header. Role identity comes from the authenticated PHP session. */
(() => {
    'use strict';
    const script = document.currentScript;
    if (!script) return;
    if (script.dataset.role === 'customer') {
        const menu = document.getElementById('portal-account-menu');
        const summary = menu?.querySelector('summary');
        const label = summary?.querySelector('span');
        const accountName = menu?.querySelector('#portal-account-display-name');
        const identity = accountName?.parentElement;
        if (!label || !identity) return;
        label.textContent = 'My Account';
        summary.setAttribute('aria-label', 'My Account, ' + script.dataset.username);
        const username = document.createElement('small');
        username.className = 'rems-customer-account-username';
        username.textContent = '@' + script.dataset.username;
        identity.append(username);
        remsCustomerTheme(menu, script.dataset.username);
        // Preserve customer inbox, existing profile management and notification read state.
        return;
    }
    const header = document.querySelector('[data-rems-header]');
    if (!header) return;
    const inbox = header.querySelector('#rems-dashboard-notifications');
    const menus = [...header.querySelectorAll('details')];
    for (const menu of menus) {
        menu.addEventListener('toggle', () => {
            if (menu.open) for (const other of menus) if (other !== menu) other.open = false;
        });
        menu.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && menu.open) {
                event.preventDefault();
                menu.open = false;
                menu.querySelector('summary').focus();
            }
        });
    }
    document.addEventListener('click', (e) => {
        for (const menu of menus) if (menu.open && !menu.contains(e.target)) menu.open = false;
    });
    document.addEventListener('rems:section', () =>
        menus.forEach((menu) => {
            menu.open = false;
        })
    );
    const maintenanceRows = [...inbox.querySelectorAll('[data-rems-maintenance]')];
    const bookingRow = inbox.querySelector('[data-rems-booking-alert]');
    const bookingBadge = document.querySelector('#booking-nav-count');
    const shop = document.querySelector('#admin');
    const count = inbox.querySelector('.rems-header-count');
    const empty = inbox.querySelector('[data-rems-empty-alerts]');
    function updateCount() {
        const active =
            maintenanceRows.filter((row) => !row.hidden).length +
            Number(Boolean(bookingRow && !bookingRow.hidden));
        count.hidden = active === 0;
        count.textContent = String(active);
        empty.hidden = active !== 0;
        inbox
            .querySelector('summary')
            .setAttribute(
                'aria-label',
                active ? 'Notifications, ' + active + ' active alerts' : 'Notifications'
            );
    }
    function updateBooking() {
        if (!bookingRow || !bookingBadge) return;
        const value = bookingBadge.textContent.trim();
        const valid =
            /^([1-9]\d*\+?)$/.test(value) &&
            !bookingBadge.hidden &&
            getComputedStyle(bookingBadge).display !== 'none';
        bookingRow.hidden = !valid;
        bookingRow.querySelector('[data-rems-booking-text]').textContent = valid
            ? value + ' booking requests shown in your Booking queue.'
            : '';
        updateCount();
    }
    if (bookingBadge && bookingRow) {
        new MutationObserver(updateBooking).observe(bookingBadge, {
            attributes: true,
            childList: true,
            characterData: true,
            subtree: true
        });
        updateBooking();
    }
    function updateMaintenanceFromShop() {
        if (!shop?.dataset.pausedModules) return;
        try {
            const paused = JSON.parse(shop.dataset.pausedModules);
            if (!Array.isArray(paused)) return;
            for (const row of maintenanceRows)
                row.hidden = !paused.includes(row.dataset.remsMaintenance);
            updateCount();
        } catch {
            /* Keep server-rendered status if the state is not available. */
        }
    }
    if (shop?.hasAttribute('data-paused-modules')) {
        new MutationObserver(updateMaintenanceFromShop).observe(shop, {
            attributes: true,
            attributeFilter: ['data-paused-modules']
        });
        updateMaintenanceFromShop();
    }
    document.addEventListener('rems:maintenance-changed', (event) => {
        const { module, enabled } = event.detail || {};
        if (typeof enabled !== 'boolean') return;
        const row = maintenanceRows.find((item) => item.dataset.remsMaintenance === module);
        if (row) row.hidden = !enabled;
        updateCount();
    });
    updateCount();
    remsDashboardTheme(header, script.dataset.role, script.dataset.username);
})();

/* Shared screen-only palette engine: no layout, image URLs or print styles are changed. */
function remsCreateThemeEngine(mode) {
    const root = document.documentElement;
    const attribute = mode === 'customer' ? 'remsCustomerTheme' : 'remsDashboardTheme';
    const generated = document.createElement('style');
    generated.id = 'rems-' + mode + '-dark-generated';
    const scope =
        mode === 'customer'
            ? 'html[data-rems-customer-theme="dark"]'
            : 'html[data-rems-dashboard-theme="dark"]';
    let observer;
    let frame = 0;
    let isDark = false;

    // Use the same warm brand palette for every existing customer screen. Soft colors
    // are mapped by their semantic hue; photographs and backgrounds with URLs are untouched.
    function components(r, g, b) {
        const values = [r, g, b].map((n) => n / 255);
        const mx = Math.max(...values),
            mn = Math.min(...values),
            d = mx - mn;
        const l = (mx + mn) / 2;
        let h = 0;
        if (d) {
            if (mx === values[0]) h = ((values[1] - values[2]) / d + 6) % 6;
            else if (mx === values[1]) h = (values[2] - values[0]) / d + 2;
            else h = (values[0] - values[1]) / d + 4;
        }
        return [h * 60, d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
    }
    function palette(r, g, b, kind) {
        const [h, s, l] = components(r, g, b);
        const warm = h >= 16 && h < 67;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        const gold = h >= 33 && h < 67 && s >= 0.25 && chroma >= 30;
        const green = h >= 67 && h <= 169 && s >= 0.15 && chroma >= 8;
        const cool = h > 169 && h < 290 && s >= 0.2 && chroma >= 10;
        const red = (h < 8 || h >= 340) && s >= 0.3 && chroma >= 20;
        const orange = h >= 8 && h < 33 && s >= 0.4 && chroma >= 28;
        if (kind === 'shadow') return '#00000066';
        if (kind === 'text') {
            if (l >= 0.87) return '#f8eddd';
            if (green) return '#acd5b1';
            if (cool) return '#a9cce6';
            if (red) return '#ffae9f';
            if (orange) return '#f4aa88';
            if (gold && s > 0.45 && l < 0.8) return '#eac577';
            if (l < 0.34) return '#f3e7d8';
            return '#cbb8a5';
        }
        if (kind === 'border') {
            if (green) return '#57745d';
            if (cool) return '#526e85';
            if (red || orange) return '#a96a53';
            if (gold && s > 0.42 && l < 0.86) return '#9e7945';
            return l > 0.8 ? '#55453a' : '#77604e';
        }
        if (green) return l > 0.72 ? '#293c2c' : '#38563f';
        if (cool) return l > 0.72 ? '#293947' : '#34495d';
        if ((red || orange) && l < 0.76) return red ? '#923b32' : '#9c4429';
        if (red) return '#482d28';
        if (gold && l < 0.93) return '#4c3826';
        if (l >= 0.95) return '#302620';
        if (l >= 0.84) return '#392d24';
        if (l >= 0.64) return '#423328';
        if (warm || s < 0.25) return '#2b211c';
        return '#352923';
    }
    function convert(value, kind) {
        if (/url\s*\(/i.test(value)) return value;
        // Shared brand variables are used for both text and background in the legacy CSS.
        // In dark mode choose the corresponding accessible accent or button surface.
        value = value.replace(
            /var\(\s*--(rust|retail-orange|sc-orange|gold|retail-gold)\s*(?:,[^)]*)?\)/gi,
            (whole, name) => {
                const gold = /gold/i.test(name);
                if (kind === 'text')
                    return gold ? 'var(--rems-dark-gold)' : 'var(--rems-dark-accent)';
                if (kind === 'border') return gold ? '#9e7945' : '#a96a53';
                if (kind === 'background') return gold ? '#4c3826' : 'var(--rems-dark-rust)';
                return whole;
            }
        );
        // CSSOM typically normalizes hex colors into rgb()/rgba().
        let out = value.replace(
            /#([\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\da-f])/gi,
            (whole, hex) => {
                if (hex.length === 3 || hex.length === 4)
                    hex = [...hex].map((ch) => ch + ch).join('');
                const alpha = hex.length === 8 ? hex.slice(6) : '';
                if (alpha === '00') return whole;
                const color = palette(
                    parseInt(hex.slice(0, 2), 16),
                    parseInt(hex.slice(2, 4), 16),
                    parseInt(hex.slice(4, 6), 16),
                    kind
                );
                if (kind === 'shadow') return color;
                return color + alpha;
            }
        );
        out = out.replace(
            /rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*\.?\d+))?\s*\)/gi,
            (whole, r, g, b, a) => {
                const alpha = a === undefined ? 1 : Number(a);
                if (alpha === 0) return whole;
                if (kind === 'shadow')
                    return 'rgba(0,0,0,' + Math.min(0.65, Math.max(0.15, alpha)) + ')';
                const color = palette(Number(r), Number(g), Number(b), kind);
                if (alpha < 1)
                    return (
                        color +
                        Math.round(alpha * 255)
                            .toString(16)
                            .padStart(2, '0')
                    );
                return color;
            }
        );
        out = out.replace(/\b(white|black)\b/gi, (word) =>
            palette(...(word.toLowerCase() === 'white' ? [255, 255, 255] : [0, 0, 0]), kind)
        );
        return out;
    }
    function splitSelectors(s) {
        const parts = [];
        let from = 0,
            depth = 0,
            quote = '',
            escaped = false;
        for (let i = 0; i < s.length; i++) {
            const ch = s[i];
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                escaped = true;
                continue;
            }
            if (quote) {
                if (ch === quote) quote = '';
                continue;
            }
            if (ch === '"' || ch === "'") {
                quote = ch;
                continue;
            }
            if (ch === '(' || ch === '[') depth++;
            else if (ch === ')' || ch === ']') depth--;
            else if (ch === ',' && depth === 0) {
                parts.push(s.slice(from, i).trim());
                from = i + 1;
            }
        }
        parts.push(s.slice(from).trim());
        return parts.filter(Boolean);
    }
    function scopeRule(s) {
        if (/^(?:html|:root)(?=$|[\s.:[>+~])/.test(s)) return s.replace(/^(?:html|:root)/, scope);
        if (/^\[data-theme(?:[=\s\]])/.test(s)) return scope + s;
        return scope + ' ' + s;
    }
    function kindFor(property) {
        if (/^--sc-(?:ink|muted|green)$/.test(property)) return 'text';
        if (property === '--sc-line') return 'border';
        if (
            property === 'color' ||
            property === 'text-decoration-color' ||
            property === 'caret-color' ||
            property === 'fill' ||
            property === 'stroke'
        )
            return 'text';
        if (
            property === 'background' ||
            property === 'background-color' ||
            property === 'background-image'
        )
            return 'background';
        if (property === 'box-shadow' || property === 'text-shadow') return 'shadow';
        if (
            /^(?:border(?:-(?:top|bottom|left|right|block|inline|block-start|block-end|inline-start|inline-end))?(?:-color)?|outline(?:-color)?|column-rule(?:-color)?)$/.test(
                property
            )
        )
            return 'border';
        return null;
    }
    function transformRules(rules) {
        let result = '';
        for (const rule of rules) {
            if (rule.selectorText && rule.style) {
                // Printing is handled by original receipt styles; screen colors are not applied to PDF.
                if (
                    /portal-receipt-printout|receipt-printout|print-only|print-area/.test(
                        rule.selectorText
                    )
                )
                    continue;
                const declarations = [];
                for (let i = 0; i < rule.style.length; i++) {
                    const prop = rule.style.item(i),
                        kind = kindFor(prop);
                    if (!kind) continue;
                    const value = rule.style.getPropertyValue(prop);
                    declarations.push(
                        prop +
                            ':' +
                            convert(value, kind) +
                            (rule.style.getPropertyPriority(prop) ? '!important' : '') +
                            ';'
                    );
                }
                if (declarations.length)
                    result +=
                        splitSelectors(rule.selectorText).map(scopeRule).join(',') +
                        '{' +
                        declarations.join('') +
                        '}\n';
            } else if (rule.cssRules) {
                const header = rule.cssText.split('{', 1)[0].trim();
                if (/^@media\b/i.test(header) && /\bprint\b/i.test(header)) continue;
                if (!/^@(media|supports)\b/i.test(header)) continue;
                result += header + '{' + transformRules(rule.cssRules) + '}\n';
            }
        }
        return result;
    }
    function refreshColors() {
        frame = 0;
        if (!isDark) return;
        let rules = '';
        for (const sheet of document.styleSheets) {
            if (sheet.ownerNode === generated || sheet.disabled) continue;
            // All four local CSS files and current inline styles from the booking UI are eligible.
            if (
                sheet.href &&
                !/\/assets\/css\/(?:customer\/customer|shared\/(?:style|retail))\.css(?:[?#]|$)/i.test(
                    sheet.href
                )
            )
                continue;
            try {
                rules += transformRules(sheet.cssRules);
            } catch {
                /* External/inaccessible styles are not changed. */
            }
        }
        generated.textContent = '@media screen{' + rules + '}';
        if (!generated.isConnected) document.head.append(generated);
    }
    function scheduleRefresh() {
        if (isDark && !frame) frame = requestAnimationFrame(refreshColors);
    }
    function selectTheme(enabled) {
        isDark = enabled;
        root.dataset[attribute] = enabled ? 'dark' : 'light';
        if (enabled) {
            refreshColors();
            if (!observer)
                observer = new MutationObserver((records) => {
                    if (
                        records.some(
                            (record) =>
                                record.target !== generated &&
                                (record.target.nodeName === 'STYLE' ||
                                    [...record.addedNodes, ...record.removedNodes].some(
                                        (node) =>
                                            node !== generated &&
                                            (node.nodeName === 'STYLE' || node.nodeName === 'LINK')
                                    ))
                        )
                    )
                        scheduleRefresh();
                });
            observer.observe(document.head, { childList: true, subtree: true });
        } else {
            observer?.disconnect();
            if (frame) {
                cancelAnimationFrame(frame);
                frame = 0;
            }
        }
    }
    return selectTheme;
}

function remsInstallThemeSwitch(menu, username, mode) {
    const panel = menu.querySelector(
        mode === 'customer' ? '.portal-account-panel' : '.rems-header-account-panel'
    );
    const logout = panel?.querySelector('form');
    if (!panel || !logout) return;
    const root = document.documentElement;
    const key =
        'rems-' + (mode === 'customer' ? 'customer' : 'super-admin') + '-appearance:' + username;
    const button = document.createElement('button');
    button.type = 'button';
    button.className =
        (mode === 'customer' ? 'portal-account-option' : 'rems-header-option') +
        ' rems-customer-theme-switch';
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-label', 'Dark mode');
    // Static icon and switch graphic. No account or input values are interpolated.
    button.innerHTML =
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 15.1A8.5 8.5 0 0 1 8.9 4 8.5 8.5 0 1 0 20 15.1Z"/></svg><span>Dark mode</span><span class="rems-customer-theme-track" aria-hidden="true"></span>';
    panel.insertBefore(button, logout);
    const apply = remsCreateThemeEngine(mode === 'customer' ? 'customer' : 'dashboard');
    let isDark = false;
    function selectTheme(enabled, remember = true) {
        isDark = enabled;
        if (mode !== 'customer') root.dataset.theme = enabled ? 'dark' : 'light';
        apply(enabled);
        button.setAttribute('aria-checked', String(enabled));
        if (remember)
            try {
                localStorage.setItem(key, enabled ? 'dark' : 'light');
            } catch {}
    }
    let saved = 'light';
    try {
        saved = localStorage.getItem(key) || 'light';
    } catch {}
    selectTheme(saved === 'dark', false);
    button.addEventListener('click', () => selectTheme(!isDark));
}
function remsCustomerTheme(menu, username) {
    remsInstallThemeSwitch(menu, username, 'customer');
}
function remsDashboardTheme(header, role, username) {
    const root = document.documentElement;
    if (!root || !['admin', 'staff', 'super_admin'].includes(role)) return;
    if (role === 'super_admin') {
        const menu = header.querySelector('#profile-menu');
        if (menu) remsInstallThemeSwitch(menu, username, 'super_admin');
        return;
    }
    // Staff and Admin already have a working Settings / Follow device toggle.
    // Observe that existing state rather than introducing a second control.
    const apply = remsCreateThemeEngine('dashboard');
    const sync = () => apply(root.dataset.theme === 'dark');
    new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    sync();
}

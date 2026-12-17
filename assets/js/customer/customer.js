/* Customer portal controller. It handles catalog variants, pickup checkout, pet registration, appointment requests and the notification inbox. */

const portal = document.querySelector('#customer-portal');
const getPortal = (selector) => portal.querySelector(selector);
const currency = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' });
const portalDate = new Intl.DateTimeFormat('en-PH', {
    dateStyle: 'medium',
    timeZone: 'Asia/Manila'
});
const monthFormat = new Intl.DateTimeFormat('en-PH', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
});
const dayFormat = new Intl.DateTimeFormat('en-PH', {
    day: 'numeric',
    month: 'long',
    weekday: 'long',
    timeZone: 'UTC'
});
const priceCents = (amount) => Math.round(Number(amount) * 100);
const formatMoney = (amount) => currency.format(amount);
const portalDateObject = (value) => new Date(value + 'T00:00:00Z');
const bookingForm = getPortal('#portal-booking-form');
const petForm = getPortal('#portal-pet-form');
const notificationInbox = getPortal('#portal-notifications');
const markNotificationsRead = getPortal('#portal-notification-read');
const receiptDialog = getPortal('#portal-receipt');
// Cart keys are exact inventory variant IDs so two sizes of the same product can be reserved separately.
const cart = new Map();
const shopVariantSelections = new Map();
let data = {
    products: [],
    days: [],
    hotelDays: [],
    hotelCapacity: 0,
    hotelReservations: [],
    orders: [],
    bookings: [],
    pets: [],
    ready: false,
    pausedModules: JSON.parse(portal.dataset.pausedModules)
};
let date = '';
let time = '';
let month = '';
let checkoutId = '';
let loading = false;
let saving = false;
let activePage = 'home';
let displayedBookingPet;
let markingNotifications = false;
let renderedNotificationList;

// Creates a portal element and sets its optional class and text without interpreting customer input as markup.
function element(tag, className = '', text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// Creates a non-submit portal button and registers its click handler.
function portalButton(text, action, className = 'filter') {
    const button = element('button', className, text);
    button.type = 'button';
    button.addEventListener('click', action);
    return button;
}

// Shows feedback in the portal status area and marks errors visually.
function notice(text, isError = false) {
    const line = getPortal('#portal-status');
    line.classList.toggle('portal-error', isError);
    line.textContent = text;
}

// Sends the portal action and CSRF token to index.php and turns a failed JSON response into a readable error.
async function request(action, fields = {}) {
    const body = new FormData();
    body.set('action', action);
    body.set('csrf', portal.dataset.csrf);
    for (const [key, value] of Object.entries(fields)) body.set(key, JSON.stringify(value));
    const response = await fetch(location.pathname, { method: 'POST', body });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'Please try again.');
    return result;
}

// Switches the active customer tab, updates its accessibility state and rerenders the portal.
function showPortalPage(page) {
    activePage = page;
    for (const button of portal.querySelectorAll('[data-portal-page]')) {
        if (button.dataset.portalPage === page) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    }
    renderPortal();
}

// Shows an approved file or inline photo source and falls back to the catalog icon if the image fails.
function productImage(product) {
    const frame = element('div', 'retail-product-picture', product.icon);
    if (
        /^(?:assets\/catalog-[1-6]\.jpg|data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*)$/.test(
            product.photo
        )
    ) {
        const image = element('img');
        image.alt = '';
        image.src = product.photo;
        image.addEventListener('error', () => {
            frame.textContent = product.icon;
        });
        frame.replaceChildren(image);
    }
    return frame;
}

// Match the same product, unit and price
function customerFefoKey(product) {
    return JSON.stringify([
        String(product.productName ?? product.name)
            .trim()
            .toLowerCase(),
        String(product.category).trim().toLowerCase(),
        product.unit ?? '',
        priceCents(product.price)
    ]);
}

function customerFefoBatches(product) {
    const key = customerFefoKey(product);

    return data.products.filter((item) => customerFefoKey(item) === key);
}

// Available batches
function customerFefoAvailable(product) {
    return customerFefoBatches(product)
        .filter((item) => item.stock > 0 && !catalogIsExpired(item))
        .sort((a, b) => {
            const first = a.expiryDate || '9999-12-31';

            const second = b.expiryDate || '9999-12-31';

            if (first !== second) {
                return first < second ? -1 : 1;
            }

            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });
}

// Combined stock
function customerFefoStock(product) {
    return customerFefoAvailable(product).reduce((sum, item) => sum + Number(item.stock), 0);
}

// Combined cart quantity
function customerFefoQuantity(product) {
    return customerFefoBatches(product).reduce((sum, item) => sum + (cart.get(item.id) ?? 0), 0);
}

// Allocate earliest expiry first
function customerFefoPlan(product, quantity) {
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1000) {
        return null;
    }

    const plan = new Map();

    let needed = quantity;

    for (const batch of customerFefoAvailable(product)) {
        if (!needed) break;

        const take = Math.min(Number(batch.stock), needed);

        plan.set(batch.id, take);

        needed -= take;
    }

    return needed === 0 ? plan : null;
}

// Check correct batch allocation
function customerFefoMatches(product) {
    const plan = customerFefoPlan(product, customerFefoQuantity(product));

    return (
        plan !== null &&
        customerFefoBatches(product).every(
            (batch) => (cart.get(batch.id) ?? 0) === (plan.get(batch.id) ?? 0)
        )
    );
}

// Set cart quantity
function setCartQuantity(id, quantity) {
    if (saving) return false;

    const product = data.products.find((item) => item.id === id);

    if (!product) return false;

    const plan = customerFefoPlan(product, quantity);

    if (!plan) {
        notice('Check the available stock and quantity.', true);

        return false;
    }

    const next = new Map(cart);

    // Remove old allocation
    for (const batch of customerFefoBatches(product)) {
        next.delete(batch.id);
    }

    // Apply new allocation
    for (const [key, value] of plan) {
        next.set(key, value);
    }

    if (next.size > 50) {
        notice('Too many items in the reservation.', true);

        return false;
    }

    const changed =
        next.size !== cart.size || [...next].some(([key, value]) => cart.get(key) !== value);

    if (changed) {
        checkoutId = '';

        cart.clear();

        for (const [key, value] of next) {
            cart.set(key, value);
        }
    }

    notice('');

    return true;
}

// Adjust quantity
function adjustCart(id, delta) {
    if (saving) return;

    const product = data.products.find((item) => item.id === id);

    if (product && setCartQuantity(id, customerFefoQuantity(product) + delta)) {
        renderShop();
    }
}

/// Category filter
function updateShopCategoryFilter() {
    const select = getPortal('#portal-category-filter');
    const selected = select.value;

    const categories = [
        ...new Set(
            data.products.map((product) => String(product.category ?? '').trim()).filter(Boolean)
        )
    ].sort((a, b) => a.localeCompare(b));

    const current = [...select.options].slice(1).map((option) => option.value);

    if (JSON.stringify(current) !== JSON.stringify(categories)) {
        select.replaceChildren(new Option('All Categories', ''));

        for (const category of categories) {
            select.add(new Option(category, category));
        }

        select.value = categories.includes(selected) ? selected : '';
    }

    return select.value;
}

// Combined stock in catalog
function renderShopCatalog() {
    const query = getPortal('#portal-search').value.toLowerCase().trim();

    const category = updateShopCategoryFilter();

    const list = getPortal('#portal-products');

    const grouped = new Map();

    for (const product of data.products) {
        grouped.set(customerFefoKey(product), product);
    }

    const variants = [...grouped.values()].map((product) => {
        const selected = customerFefoAvailable(product)[0] ?? product;

        return {
            ...selected,

            name: selected.productName ?? selected.name,

            label: selected.name,

            stock: customerFefoStock(product)
        };
    });

    // Search and category filter
    const matches = groupCatalogVariants(
        variants,

        (variant) => {
            const matchesSearch = (variant.label + ' ' + variant.category)
                .toLowerCase()
                .includes(query);

            const matchesCategory = category === '' || String(variant.category).trim() === category;

            return matchesSearch && matchesCategory;
        },

        shopVariantSelections
    );

    list.replaceChildren();

    if (!matches.length) {
        list.append(
            element(
                'p',
                'operation-empty',

                data.ready ? 'No matching products.' : 'The catalog is getting ready.'
            )
        );
    }

    for (const group of matches) {
        list.append(
            catalogVariantCard(group, {
                selections: shopVariantSelections,

                formatPrice: formatMoney,

                picture: productImage,

                stockText: (stock) => (stock ? stock + ' in stock' : 'Out of stock'),

                canAdd: (variant) =>
                    !saving && Math.min(1000, variant.stock) > customerFefoQuantity(variant),

                addVariant: (id) => adjustCart(id, 1)
            })
        );
    }
}

// Render customer cart
function renderShop() {
    renderShopCatalog();

    const lines = getPortal('#portal-cart-lines');

    lines.replaceChildren();

    const grouped = new Map();

    for (const [id] of cart) {
        const product = data.products.find((item) => item.id === id);

        if (!product) {
            const row = element('div', 'portal-cart-line');

            const remove = portalButton('Remove', () => {
                cart.delete(id);

                checkoutId = '';

                renderShop();
            });

            remove.disabled = saving;

            row.append(element('strong', '', 'Unavailable product'), remove);

            lines.append(row);

            continue;
        }

        grouped.set(customerFefoKey(product), product);
    }

    for (const product of grouped.values()) {
        const id = product.id;

        const quantity = customerFefoQuantity(product);

        const stock = customerFefoStock(product);

        const max = Math.min(1000, stock);

        const row = element('div', 'portal-cart-line');

        const controls = element('div', 'quantity-buttons');

        // Quantity buttons
        const less = portalButton('−', () => adjustCart(id, -1), '');

        const more = portalButton('+', () => adjustCart(id, 1), '');

        less.disabled = saving;

        more.disabled = saving || quantity >= max;

        // Quantity input
        const input = element('input', 'cart-quantity');

        input.type = 'number';
        input.inputMode = 'numeric';
        input.min = '1';
        input.max = String(max);
        input.step = '1';
        input.required = true;
        input.value = String(quantity);
        input.disabled = saving;

        input.setAttribute('aria-label', 'Quantity for ' + product.name);

        // Stock warning
        const warning = element('p', 'stock-warning');

        const updateWarning = () => {
            warning.textContent = !input.validity.valid
                ? 'Enter a quantity from 1 to ' + max + '.'
                : !customerFefoMatches(product)
                  ? 'Stock changed. Remove and add this product again.'
                  : '';

            warning.hidden = !warning.textContent;
        };

        // Update quantity
        input.addEventListener('input', () => {
            if (input.validity.valid) {
                if (setCartQuantity(id, input.valueAsNumber)) {
                    more.disabled = input.valueAsNumber >= max;

                    renderShopCatalog();
                } else {
                    input.value = String(customerFefoQuantity(product));
                }
            }

            updateWarning();

            updateCartSummary();
        });

        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();

                input.blur();
            }
        });

        // Remove product
        const remove = portalButton('Remove', () => {
            if (setCartQuantity(id, 0)) {
                renderShop();
            }
        });

        remove.disabled = saving;

        updateWarning();

        controls.append(less, input, more);

        row.append(
            element('strong', '', product.name),

            controls,

            element('small', '', 'Available stock: ' + stock),

            warning,

            remove
        );

        lines.append(row);
    }

    if (!cart.size) {
        lines.append(element('p', 'portal-help', 'Your cart is empty.'));
    }

    updateCartSummary();
}

// Validate and calculate cart total
function updateCartSummary() {
    let total = 0;

    let invalid =
        cart.size > 50 || Boolean(getPortal('#portal-cart-lines').querySelector('input:invalid'));

    for (const [id, quantity] of cart) {
        const product = data.products.find((item) => item.id === id);

        if (
            !product ||
            catalogIsExpired(product) ||
            !Number.isSafeInteger(quantity) ||
            quantity < 1 ||
            quantity > product.stock ||
            !customerFefoMatches(product)
        ) {
            invalid = true;
        }

        total += priceCents(product?.price ?? 0) * quantity;
    }

    getPortal('#portal-cart-count').textContent = cart.size
        ? '(' + [...cart.values()].reduce((a, b) => a + b, 0) + ')'
        : '';

    getPortal('#portal-cart-total').textContent = formatMoney(total / 100);

    const pickupPaused = data.pausedModules.includes('pickup');

    getPortal('#portal-pickup-maintenance').hidden = !pickupPaused;

    getPortal('#portal-order').disabled =
        pickupPaused || saving || !cart.size || invalid || !data.ready;
}
// Moves the booking calendar by whole months using UTC arithmetic to keep date-only values stable.
function monthOffset(offset) {
    const start = portalDateObject(month + '-01');
    start.setUTCMonth(start.getUTCMonth() + offset);
    return start.toISOString().slice(0, 7);
}

// Select the availability for the chosen service.
function isHotelBooking() {
    return bookingForm.elements.service.value === 'Pet Hotel Check-in';
}

function bookingDays() {
    return isHotelBooking() ? (data.hotelDays ?? []) : data.days;
}

// Validate every reserved night, excluding checkout day.
function hotelNightsAvailable(days, start, end, maxDate, capacity) {
    if (!(capacity > 0) || !start || !end || !maxDate || end <= start || end > maxDate)
        return false;
    const from = portalDateObject(start);
    const to = portalDateObject(end);
    if (
        !Number.isFinite(+from) ||
        !Number.isFinite(+to) ||
        from.toISOString().slice(0, 10) !== start ||
        to.toISOString().slice(0, 10) !== end
    )
        return false;
    const byDate = new Map(days.map((day) => [day.date, day.remaining]));
    for (const day = from; day < to; day.setUTCDate(day.getUTCDate() + 1)) {
        if (!(byDate.get(day.toISOString().slice(0, 10)) > 0)) return false;
    }
    return true;
}

// Pet Hotel range selection: first click check-in, second click check-out.
function hotelRangeEnd() {
    return getPortal('#portal-hotel-checkout').value;
}

function resetHotelDates() {
    date = '';
    time = '';
    getPortal('#portal-hotel-checkout').value = '';
}

function calendarDateAvailable(value, days, hotel, checkout) {
    if (!data.ready || saving || data.pausedModules.includes('booking')) return false;
    const canStart = days.get(value)?.slots.some((slot) => slot.available) ?? false;
    if (!hotel) return canStart;
    if (!bookingForm.elements.pet.value || Number(data.hotelCapacity) < 1) return false;
    if (date && !checkout && value > date) {
        return hotelNightsAvailable(
            data.hotelDays ?? [],
            date,
            value,
            data.hotelMaxCheckoutDate,
            Number(data.hotelCapacity)
        );
    }
    return canStart || value === date;
}

// Calendar uses the existing server-provided availability for each service.
function renderCalendar() {
    const calendar = getPortal('#calendar-days');
    calendar.replaceChildren();
    const availableDays = bookingDays();
    const hotel = isHotelBooking();
    const checkout = hotel ? hotelRangeEnd() : '';
    calendar.classList.toggle('hotel-range-calendar', hotel);
    if (!month || !availableDays.length) {
        getPortal('#month-back').disabled = getPortal('#month-next').disabled = true;
        return;
    }
    const days = new Map(availableDays.map((row) => [row.date, row]));
    const first = portalDateObject(month + '-01');
    const lastDate = hotel
        ? data.hotelMaxCheckoutDate || availableDays.at(-1).date
        : availableDays.at(-1).date;
    getPortal('#calendar-month').textContent = monthFormat.format(first);
    getPortal('#month-back').disabled = saving || month <= availableDays[0].date.slice(0, 7);
    getPortal('#month-next').disabled = saving || month >= lastDate.slice(0, 7);
    for (const weekday of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
        calendar.append(element('span', 'calendar-weekday', weekday));
    for (let i = 0; i < first.getUTCDay(); i++) calendar.append(element('span'));
    for (
        let cursor = first;
        cursor.toISOString().slice(0, 7) === month;
        cursor.setUTCDate(cursor.getUTCDate() + 1)
    ) {
        const value = cursor.toISOString().slice(0, 10);
        const available = calendarDateAvailable(value, days, hotel, checkout);
        const isStart = value === date;
        const isEnd = hotel && value === checkout;
        const inRange = hotel && checkout && value > date && value < checkout;
        const dateButton = portalButton(
            cursor.getUTCDate(),
            () => {
                if (!calendarDateAvailable(value, days, hotel, hotel ? hotelRangeEnd() : ''))
                    return;
                if (hotel && date && !hotelRangeEnd() && value > date) {
                    getPortal('#portal-hotel-checkout').value = value;
                } else if (hotel && value === date && !hotelRangeEnd()) {
                    resetHotelDates();
                } else {
                    date = value;
                    time = '';
                    getPortal('#portal-hotel-checkout').value = '';
                }
                renderCalendar();
                renderSlots();
                if (hotel) {
                    calendar.querySelector('[data-date="' + value + '"]')?.focus();
                } else {
                    getPortal('#booking-slots button:not(:disabled)')?.focus();
                }
            },
            'calendar-day'
        );
        dateButton.dataset.date = value;
        dateButton.disabled = !available;
        dateButton.classList.toggle('hotel-range-start', hotel && isStart);
        dateButton.classList.toggle('hotel-range-end', hotel && isEnd);
        dateButton.classList.toggle('hotel-range-middle', Boolean(inRange));
        dateButton.setAttribute(
            'aria-label',
            dayFormat.format(cursor) +
                (hotel && isStart
                    ? ', check-in'
                    : isEnd
                      ? ', check-out'
                      : inRange
                        ? ', reserved night in selected stay'
                        : '') +
                (available ? '' : ', unavailable for selection')
        );
        dateButton.setAttribute('aria-pressed', isStart || isEnd || inRange ? 'true' : 'false');
        calendar.append(dateButton);
    }
}

// Displays the chosen day’s appointment times and keeps the current slot selection visible.
function renderSlots() {
    const selected = bookingDays().find((day) => day.date === date);
    const area = getPortal('#booking-slots');
    area.replaceChildren();
    getPortal('#booking-selected-date').textContent = selected
        ? dayFormat.format(portalDateObject(date)) +
          ' · ' +
          selected.remaining +
          (isHotelBooking() ? ' accommodation(s) left for this night' : ' booking(s) left')
        : 'Choose a date to see available times.';
    for (const slot of selected?.slots ?? []) {
        const button = portalButton(slot.time, () => {
            time = slot.time;
            for (const option of area.children)
                option.setAttribute('aria-pressed', option === button ? 'true' : 'false');
            updateBookingSubmit();
        });
        button.disabled = !slot.available || saving;
        button.setAttribute('aria-pressed', time === slot.time ? 'true' : 'false');
        area.append(button);
    }
    updateBookingSubmit();
}

// Replace manual checkout typing with a calendar-controlled date summary.
function setupHotelRange() {
    const checkout = getPortal('#portal-hotel-checkout');
    const fields = getPortal('#portal-hotel-fields');
    const label =
        checkout.closest('label') || fields.querySelector('label[for="portal-hotel-checkout"]');
    if (label) label.classList.add('hotel-range-original-input');
    checkout.type = 'hidden';
    checkout.required = false;
    const summary = element('div', 'hotel-range-summary');
    const makeDate = (label, id) => {
        const item = element('div', 'hotel-range-date');
        const value = element('strong', '', 'Select date');
        value.id = id;
        item.append(element('small', '', label), value);
        return item;
    };
    summary.append(
        makeDate('Check-in', 'hotel-range-checkin'),
        makeDate('Check-out', 'hotel-range-checkout')
    );
    const reset = portalButton(
        'Clear dates',
        () => {
            if (saving) return;
            resetHotelDates();
            renderCalendar();
            renderSlots();
        },
        'hotel-range-reset'
    );
    reset.id = 'hotel-range-reset';
    fields.prepend(summary, reset);
}

function updateBookingSubmit() {
    const selected = bookingDays().find((day) => day.date === date);
    const isHotel = isHotelBooking();
    const checkout = getPortal('#portal-hotel-checkout');
    const setup = getPortal('#portal-hotel-setup-notice');
    const capacity = Number(data.hotelCapacity ?? 0);
    const maxDate = data.hotelMaxCheckoutDate ?? '';
    const petSelected = Boolean(bookingForm.elements.pet.value);
    let nights = 0;
    let stayAvailable = false;
    if (!isHotel || !date) checkout.value = '';
    if (isHotel && date && checkout.value) {
        stayAvailable = hotelNightsAvailable(
            data.hotelDays ?? [],
            date,
            checkout.value,
            maxDate,
            capacity
        );
        nights = Math.round((portalDateObject(checkout.value) - portalDateObject(date)) / 86400000);
    }
    getPortal('#hotel-range-checkin').textContent =
        isHotel && date ? dayFormat.format(portalDateObject(date)) : 'Select date';
    getPortal('#hotel-range-checkout').textContent =
        isHotel && checkout.value
            ? dayFormat.format(portalDateObject(checkout.value))
            : 'Select date';
    getPortal('#hotel-range-reset').disabled = saving || !date;
    getPortal('#portal-stay-nights').textContent =
        Math.max(0, nights) + (nights === 1 ? ' night' : ' nights');
    const instruction =
        capacity < 1
            ? 'Pet Hotel availability is not configured yet.'
            : !petSelected
              ? 'Select your pet first.'
              : !date
                ? 'Select a check-in date on the calendar.'
                : !checkout.value
                  ? 'Select a later check-out date on the same calendar.'
                  : !stayAvailable
                    ? 'One or more selected nights are unavailable. Clear dates and try again.'
                    : !time
                      ? 'All nights available. Choose a check-in time.'
                      : 'Accommodation is available for all selected nights.';
    if (setup) setup.textContent = instruction;
    getPortal('#booking-calendar-help').textContent = isHotel
        ? instruction
        : 'Choose an available appointment date.';
    getPortal('#portal-book').disabled =
        saving ||
        !data.ready ||
        data.pausedModules.includes('booking') ||
        !petSelected ||
        !selected?.slots.some((slot) => slot.time === time && slot.available) ||
        (isHotel && !stayAvailable);
}

// Displays the pickup receipt details and prepares the same text for download and printing.
// Current receipt
let currentReceiptDetails = '';

// Escape text
function escapeReceiptHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

// Modern receipt
function renderModernReceipt(order, targetId, datetimeId) {
    const target = getPortal(targetId);
    const dateTarget = getPortal(datetimeId);

    const orderDate = new Intl.DateTimeFormat('en-PH', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Manila'
    }).format(new Date(order.created));

    dateTarget.textContent = orderDate;

    const itemsHtml = order.items
        .map((item) => {
            const quantity = Number(item.quantity);

            const unitPrice = priceCents(item.price);

            const amount = (quantity * unitPrice) / 100;

            return `
            <div class="receipt-item">

                <span style="width:35px; flex-shrink:0;">
                    ${quantity}
                </span>

                <div class="receipt-item-name">

                    ${escapeReceiptHtml(item.name)}

                    <div style="font-size:12px; font-weight:400;">
                        ${formatMoney(unitPrice / 100)} each
                    </div>

                </div>

                <span class="receipt-item-amount">
                    ${formatMoney(amount)}
                </span>

            </div>
        `;
        })
        .join('');

    let note = '';

    if (order.status === 'Pending acceptance') {
        note = 'Waiting for staff to accept your reservation.';
    } else if (order.status === 'Accepted') {
        note = 'Pay when you pick up your order.';
    } else if (order.status === 'Completed') {
        note = 'Your order has been completed.';
    } else if (order.status === 'Cancelled') {
        note = 'This reservation has been cancelled.';
    }

    target.innerHTML = `

        <div class="receipt-section">

            <div style="display:flex; justify-content:space-between; gap:12px;">

                <span>Order No.</span>

                <strong>
                    ${escapeReceiptHtml(order.id)}
                </strong>

            </div>

            <div style="display:flex; justify-content:space-between; gap:12px;">

                <span>Status</span>

                <strong>
                    ${escapeReceiptHtml(order.status)}
                </strong>

            </div>

        </div>

        <div class="receipt-section">

            <div class="receipt-label-row"
                style="border-bottom:2px solid #111; padding-bottom:8px;">

                <span>QTY</span>

                <span style="flex:1;">DESCRIPTION</span>

                <span>AMOUNT</span>

            </div>

            <div class="receipt-items">

                ${itemsHtml}

            </div>

        </div>

        <div class="receipt-summary"
            style="border-top:1px solid #111; padding-top:16px; max-width:100%;">

            <div class="receipt-summary-row total">

                <span>ORDER TOTAL</span>

                <span>
                    ${formatMoney(order.total)}
                </span>

            </div>

        </div>

        ${
            note
                ? `
            <div class="receipt-note">
                ${escapeReceiptHtml(note)}
            </div>
        `
                : ''
        }

    `;
}

// Current order
let currentReceiptOrder = null;

// View receipt
function viewOrderReceipt(order) {
    currentReceiptOrder = order;

    const items = order.items.map((item) => {
        const unitPrice = priceCents(item.price);

        return (
            item.quantity +
            ' × ' +
            item.name +
            ' @ ' +
            formatMoney(unitPrice / 100) +
            ' = ' +
            formatMoney((item.quantity * unitPrice) / 100)
        );
    });

    currentReceiptDetails = [
        'Rem’s Pet Supplies & Accessories Shop',
        'Order ' + order.id,
        portalDate.format(new Date(order.created)) + ' · ' + order.status,
        '',
        ...items,
        '',
        'Order total ' + formatMoney(order.total)
    ].join('\n');

    renderModernReceipt(order, '#portal-receipt-content', '#portal-receipt-datetime');

    renderModernReceipt(order, '#portal-print-content', '#portal-print-datetime');

    getPortal('#portal-receipt-download').dataset.orderId = order.id;

    receiptDialog.showModal();
}

// Modern PDF receipt
async function downloadModernOrderReceipt(order) {
    const { jsPDF } = window.jspdf;

    const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4'
    });

    const pageWidth = pdf.internal.pageSize.getWidth();

    const pageHeight = pdf.internal.pageSize.getHeight();

    const width = 110;

    const left = (pageWidth - width) / 2;

    const right = left + width;

    const bottom = pageHeight - 20;

    let y = 15;

    // Currency
    const money = (value) =>
        'PHP ' +
        Number(value).toLocaleString('en-PH', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });

    // Black and white logo
    const image = await loadReceiptLogo();

    const canvas = document.createElement('canvas');

    const scale = Math.min(1, 960 / image.naturalWidth);

    canvas.width = Math.round(image.naturalWidth * scale);

    canvas.height = Math.round(image.naturalHeight * scale);

    const ctx = canvas.getContext('2d');

    ctx.filter = 'grayscale(100%) contrast(125%)';

    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    const logo = canvas.toDataURL('image/png');

    const logoScale = Math.min(65 / canvas.width, 30 / canvas.height);

    const logoWidth = canvas.width * logoScale;

    const logoHeight = canvas.height * logoScale;

    // Order date
    const orderDate = new Intl.DateTimeFormat('en-PH', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Manila'
    }).format(new Date(order.created));

    // Divider
    function divider(thickness = 0.3) {
        pdf.setDrawColor(0, 0, 0);

        pdf.setLineWidth(thickness);

        pdf.line(left, y, right, y);
    }

    // Metadata
    function metadata(label, value) {
        pdf.setFontSize(10);
        pdf.setFont('helvetica', 'bold');

        const lines = pdf.splitTextToSize(String(value), width - 34);

        pdf.setFont('helvetica', 'normal');

        pdf.text(label, left, y);

        pdf.setFont('helvetica', 'bold');

        lines.forEach((line, index) => {
            pdf.text(line, right, y + index * 5, { align: 'right' });
        });

        y += Math.max(1, lines.length) * 5 + 2;
    }

    // Receipt header
    function drawHeader() {
        y = 15;

        pdf.setTextColor(0, 0, 0);

        pdf.addImage(logo, 'PNG', (pageWidth - logoWidth) / 2, y, logoWidth, logoHeight);

        y += logoHeight + 10;

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(17);

        pdf.text('PICKUP ORDER RECEIPT', pageWidth / 2, y, { align: 'center' });

        y += 7;

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(11);

        pdf.text("Rem's Pet Supplies &", pageWidth / 2, y, { align: 'center' });

        y += 5;

        pdf.text('Accessories Shop', pageWidth / 2, y, { align: 'center' });

        y += 9;

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(10);

        pdf.text(orderDate, pageWidth / 2, y, { align: 'center' });

        y += 8;

        divider();

        y += 7;

        // Order information
        metadata('Order No.', order.id);

        metadata('Status', order.status);

        y += 5;

        // Item columns
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(10);

        pdf.text('QTY', left, y);

        pdf.text('DESCRIPTION', left + 14, y);

        pdf.text('AMOUNT', right, y, { align: 'right' });

        y += 3;

        divider(0.6);

        y += 7;
    }

    // New page
    function newPage() {
        pdf.addPage();

        drawHeader();
    }

    drawHeader();

    // Order items
    for (const item of order.items) {
        const quantity = Number(item.quantity);

        const unitPrice = priceCents(item.price);

        const amount = (quantity * unitPrice) / 100;

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(10);

        const nameLines = pdf.splitTextToSize(String(item.name), 60);

        let offset = 0;

        while (offset < nameLines.length) {
            const available = Math.floor((bottom - y - 12) / 5);

            if (available < 1) {
                newPage();

                continue;
            }

            const count = Math.min(available, nameLines.length - offset);

            pdf.setFont('helvetica', 'bold');
            pdf.setFontSize(10);

            if (offset === 0) {
                pdf.text(String(quantity), left, y);

                pdf.text(money(amount), right, y, { align: 'right' });
            }

            nameLines.slice(offset, offset + count).forEach((line, index) => {
                pdf.text(line, left + 14, y + index * 5);
            });

            y += count * 5;

            offset += count;
        }

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);

        pdf.text(money(unitPrice / 100) + ' each', left + 14, y);

        y += 9;
    }

    // Space for summary
    if (y + 60 > bottom) {
        newPage();
    }

    y += 5;

    divider(0.6);

    y += 9;

    // Total
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(12);

    pdf.text('ORDER TOTAL', left, y);

    pdf.text(money(order.total), right, y, { align: 'right' });

    y += 8;

    divider();

    // Order status note
    const notes = {
        'Pending acceptance': 'Waiting for staff to accept your reservation.',

        'Accepted': 'Pay when you pick up your order.',

        'Completed': 'Your order has been completed.',

        'Cancelled': 'This reservation has been cancelled.'
    };

    const note = notes[order.status] || '';

    if (note) {
        y += 8;

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(10);

        const lines = pdf.splitTextToSize(note, width);

        pdf.text(lines, left, y);

        y += lines.length * 5;
    }

    // Thank you message
    y += 20;

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(11);

    const footer = [
        'Thank you for your reservation!',
        'Come back soon for more goodies',
        'for your furbabies.'
    ];

    pdf.text(footer, pageWidth / 2, y, { align: 'center' });

    // Page numbers
    const totalPages = pdf.getNumberOfPages();

    if (totalPages > 1) {
        for (let page = 1; page <= totalPages; page++) {
            pdf.setPage(page);

            pdf.setFont('helvetica', 'normal');
            pdf.setFontSize(9);

            pdf.text('Page ' + page + ' of ' + totalPages, pageWidth / 2, pageHeight - 10, {
                align: 'center'
            });
        }
    }

    // Download PDF
    pdf.save(order.id + '-receipt.pdf');
}

// Download PDF
getPortal('#portal-receipt-download').addEventListener('click', async (event) => {
    if (!currentReceiptOrder) return;

    const button = event.currentTarget;

    const order = currentReceiptOrder;

    button.disabled = true;

    button.textContent = 'Generating PDF...';

    try {
        await downloadModernOrderReceipt(order);
    } catch (error) {
        console.error(error);

        alert('Could not download receipt: ' + error.message);
    } finally {
        button.disabled = false;

        button.textContent = 'Download PDF';
    }
});

// Print modern receipt
getPortal('#portal-receipt-print').addEventListener('click', async () => {
    const receipt = document.querySelector('.portal-receipt-paper');

    if (!receipt) {
        alert('Receipt not found.');
        return;
    }

    const printWindow = window.open('', '_blank', 'width=800,height=900');

    if (!printWindow) {
        alert('Please allow pop-ups to print the receipt.');
        return;
    }

    try {
        printWindow.document.open();

        printWindow.document.write(`
                <!DOCTYPE html>
                <html lang="en">

                <head>

                    <meta charset="UTF-8">

                    <title>REMS Pickup Order Receipt</title>

                    <style>

                        @page {
                            size: A4 portrait;
                            margin: 15mm;
                        }

                        * {
                            box-sizing: border-box;
                        }

                        body {
                            margin: 0;
                            padding: 20px;
                            background: #ffffff;
                            color: #111111;
                            font-family: Arial, sans-serif;
                            font-size: 14px;
                        }

                        .portal-receipt-paper {
                            width: 100%;
                            max-width: 430px;
                            margin: 0 auto;
                            padding: 20px 10px;
                            background: #ffffff;
                        }

                        /* Header */
                        .portal-receipt-header {
                            text-align: center;
                            margin-bottom: 28px;
                        }

                        .receipt-logo-wrap,
                        .logo {
                            display: flex;
                            justify-content: center;
                            align-items: center;
                            width: 100%;
                            margin: 0 auto 15px;
                        }

                        .brand-logo {
                            display: block;
                            width: 230px !important;
                            max-width: 100%;
                            height: auto !important;
                            object-fit: contain;
                        }

                        .portal-receipt-header h1 {
                            font-size: 24px;
                            font-weight: 800;
                            text-transform: uppercase;
                            margin: 18px 0 10px;
                        }

                        .receipt-shop-name {
                            font-size: 13px;
                            line-height: 1.6;
                            margin: 0;
                        }

                        .receipt-meta {
                            font-size: 13px;
                            font-weight: 600;
                            margin-top: 15px;
                        }

                        /* Divider */
                        .receipt-divider {
                            border-top: 1px solid #111111;
                            margin: 20px 0;
                        }

                        .receipt-section {
                            margin-bottom: 25px;
                            line-height: 1.8;
                        }

                        /* Items header */
                        .receipt-label-row {
                            display: grid !important;
                            grid-template-columns:
                                40px minmax(0, 1fr) 95px;
                            align-items: center;
                            gap: 10px;
                            font-size: 12px;
                            font-weight: 800;
                            padding-bottom: 10px;
                            border-bottom: 2px solid #111111;
                        }

                        .receipt-label-row span:last-child {
                            text-align: right;
                        }

                        /* Product rows */
                        .receipt-items {
                            padding-top: 12px;
                            padding-bottom: 15px;
                        }

                        .receipt-item {
                            display: grid !important;
                            grid-template-columns:
                                40px minmax(0, 1fr) 95px;
                            align-items: start;
                            gap: 10px;
                            font-size: 13px;
                            line-height: 1.6;
                            margin-bottom: 12px;
                            break-inside: avoid;
                        }

                        .receipt-item-name {
                            font-weight: 600;
                            overflow-wrap: anywhere;
                        }

                        .receipt-item-amount {
                            text-align: right;
                            font-weight: 700;
                            white-space: nowrap;
                        }

                        /* Total */
                        .receipt-summary {
                            width: 100%;
                            margin: 25px 0 0 auto;
                            padding-top: 15px;
                            border-top: 2px solid #111111;
                        }

                        .receipt-summary-row {
                            display: flex !important;
                            justify-content: space-between;
                            align-items: center;
                            gap: 12px;
                        }

                        .receipt-summary-row.total {
                            font-size: 18px;
                            font-weight: 800;
                        }

                        /* Order note */
                        .receipt-note {
                            margin-top: 20px;
                            font-size: 12px;
                            line-height: 1.6;
                            color: #333333;
                        }

                        /* Footer */
                        .portal-receipt-footer {
                            margin-top: 50px;
                            text-align: center;
                            font-size: 13px;
                            line-height: 1.8;
                        }

                        .portal-receipt-actions,
                        button {
                            display: none !important;
                        }

                        @media print {

                            body {
                                padding: 0;
                            }

                            .portal-receipt-paper {
                                width: 110mm;
                                max-width: 100%;
                                margin: 0 auto;
                                padding: 0;
                            }
                        }

                    </style>

                </head>

                <body></body>

                </html>
            `);

        printWindow.document.close();

        // Copy receipt
        const printReceipt = printWindow.document.importNode(receipt, true);

        printWindow.document.body.appendChild(printReceipt);

        // Convert logo to black and white
        const originalLogo = receipt.querySelector('.brand-logo');

        const printedLogo = printReceipt.querySelector('.brand-logo');

        if (originalLogo && printedLogo) {
            await originalLogo.decode();

            const canvas = document.createElement('canvas');

            const scale = Math.min(1, 800 / originalLogo.naturalWidth);

            canvas.width = Math.round(originalLogo.naturalWidth * scale);

            canvas.height = Math.round(originalLogo.naturalHeight * scale);

            const ctx = canvas.getContext('2d');

            ctx.filter = 'grayscale(100%) contrast(125%)';

            ctx.drawImage(originalLogo, 0, 0, canvas.width, canvas.height);

            printedLogo.src = canvas.toDataURL('image/png');

            await printedLogo.decode();
        }

        printWindow.focus();

        printWindow.print();
    } catch (error) {
        console.error(error);

        printWindow.close();

        alert('Could not print receipt: ' + error.message);
    }
});

// Close receipt
getPortal('#portal-receipt')
    .querySelector('.close')
    ?.addEventListener('click', () => {
        receiptDialog.close();
    });

// Reschedule an upcoming booking without changing its pet, service or reference.
function openReschedule(booking) {
    if (saving || document.getElementById('portal-reschedule-dialog')) return;
    const [pet, service, oldDate, oldTime, , , id, , metadata] = booking;
    const hotel = service === 'Pet Hotel Check-in';
    const dialog = element('dialog', 'portal-card');
    dialog.id = 'portal-reschedule-dialog';
    dialog.style.width = 'min(440px, 90vw)';
    dialog.setAttribute('aria-labelledby', 'reschedule-title');
    const title = element('h2', '', 'Reschedule booking');
    title.id = 'reschedule-title';
    const form = element('form', 'portal-booking-form');
    const makeField = (label, control) => {
        const field = element('label');
        field.append(element('span', '', label), control);
        form.append(field);
    };
    const nextDate = element('input');
    nextDate.type = 'date';
    nextDate.required = true;
    nextDate.value = oldDate;
    const days = hotel ? data.hotelDays : data.days;
    nextDate.min = days[0]?.date || oldDate;
    nextDate.max = days[days.length - 1]?.date || oldDate;
    makeField(hotel ? 'New check-in date' : 'New appointment date', nextDate);
    const nextTime = element('select');
    nextTime.required = true;
    for (const slot of ['09:00', '10:00', '11:00', '13:00', '14:00']) {
        const option = element('option', '', slot);
        option.value = slot;
        nextTime.append(option);
    }
    nextTime.value = oldTime;
    makeField('New time (Philippine time)', nextTime);
    const checkout = element('input');
    checkout.type = 'date';
    checkout.required = hotel;
    if (hotel) {
        checkout.value = metadata?.checkoutDate || '';
        makeField('New check-out date', checkout);
    }
    const feedback = element(
        'p',
        'portal-help',
        'Your original booking stays confirmed if the new schedule is unavailable.'
    );
    feedback.setAttribute('role', 'status');
    const submit = element('button', 'primary', 'Confirm new schedule');
    submit.type = 'submit';
    const cancel = portalButton('Keep current booking', () => dialog.close());
    form.append(feedback, submit, cancel);
    dialog.append(
        title,
        element('p', '', pet + ' · ' + (hotel ? 'Pet Hotel' : service) + ' · ' + id),
        form
    );
    portal.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.addEventListener('cancel', (event) => {
        if (saving) event.preventDefault();
    });
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saving) return;
        saving = true;
        submit.disabled = true;
        cancel.disabled = true;
        feedback.textContent = 'Checking availability...';
        try {
            const result = await request('customer_book', {
                booking: {
                    pet,
                    service,
                    date: nextDate.value,
                    time: nextTime.value,
                    checkoutDate: hotel ? checkout.value : '',
                    rescheduleRef: id,
                    expectedDate: oldDate,
                    expectedTime: oldTime,
                    expectedCheckout: metadata?.checkoutDate || ''
                }
            });
            acceptPortal(result.portal);
            dialog.close();
            showPortalPage('history');
            notice(result.notice);
        } catch (error) {
            feedback.textContent = error.message;
        } finally {
            saving = false;
            submit.disabled = false;
            cancel.disabled = false;
            renderPortal();
        }
    });
    dialog.showModal();
}

// Personal appointment calendar (uses only this customer's portal data).
let activityMonth = '';
let activityDay = '';
let activityFingerprint = '';
const activityDateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'UTC' });
function activityToday() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const part = (key) => parts.find((p) => p.type === key).value;
    return part('year') + '-' + part('month') + '-' + part('day');
}
function activityTerminal(row) {
    return [
        'Completed',
        'Cancelled',
        'Cancelled - No-show',
        'Rejected',
        'Request expired',
        'Expired'
    ].includes(row[4]);
}
function activityStatus(row) {
    if (row[4] === 'Cancelled - No-show') return 'No-show';
    if (row[4] === 'Checked in') return 'Checked In';
    if (row[4] === 'Scheduled') {
        const start = new Date(row[2] + 'T' + row[3] + ':00+08:00').getTime();
        return Date.now() >= start ? 'Awaiting Check-in' : 'Confirmed';
    }
    return row[4] || 'Unknown';
}
function activityMatches(row, day) {
    if (row[2] === day) return true;
    if (row[8]?.hotelTest)
        return !activityTerminal(row) && day >= row[2] && day <= row[8].checkoutDate;
    // Cancelled/no-show reservations show on the original check-in date only.
    return (
        row[1] === 'Pet Hotel Check-in' &&
        ['Scheduled', 'Checked in', 'Completed'].includes(row[4]) &&
        /^\d{4}-\d{2}-\d{2}$/.test(row[8]?.checkoutDate || '') &&
        day >= row[2] &&
        day <= row[8].checkoutDate
    );
}
function activityTime(value) {
    const match = /^(\d{2}):(\d{2})$/.exec(value || '');
    if (!match) return value || '';
    const h = Number(match[1]);
    return (h % 12 || 12) + ':' + match[2] + (h >= 12 ? ' PM' : ' AM');
}
function activityDetails(row) {
    const hotel = row[1] === 'Pet Hotel Check-in';
    const card = element(
        'div',
        'portal-activity-event ' + (hotel ? 'hotel-event' : 'grooming-event')
    );
    const header = element('div', 'portal-activity-event-head');
    if (row[8]?.hotelTest) {
        header.append(
            element('strong', '', 'Pet Hotel · Test reservation'),
            element('span', 'portal-activity-status', row[4])
        );
        card.append(
            header,
            element('p', '', row[0]),
            element('p', '', 'Pets: ' + row[8].petNames.join(', ')),
            element(
                'p',
                '',
                'Check-in: ' +
                    activityDateFormat.format(portalDateObject(row[2])) +
                    ' · ' +
                    activityTime(row[3])
            ),
            element(
                'p',
                '',
                'Check-out: ' + activityDateFormat.format(portalDateObject(row[8].checkoutDate))
            ),
            element('p', 'portal-help', row[6] + ' · No real booking or payment')
        );
        return card;
    }
    header.append(
        element('strong', '', (hotel ? 'Pet Hotel' : row[1]) + ' · ' + row[0]),
        element('span', 'portal-activity-status', activityStatus(row))
    );
    card.append(
        header,
        element(
            'p',
            '',
            (hotel ? 'Check-in: ' : 'Appointment: ') +
                activityDateFormat.format(portalDateObject(row[2])) +
                ' · ' +
                activityTime(row[3])
        )
    );
    if (hotel && row[8]?.checkoutDate) {
        card.append(
            element(
                'p',
                '',
                'Check-out: ' +
                    activityDateFormat.format(portalDateObject(row[8].checkoutDate)) +
                    (row[8].nights
                        ? ' · ' + row[8].nights + (row[8].nights === 1 ? ' night' : ' nights')
                        : '')
            )
        );
    }
    card.append(element('p', 'portal-help', 'Reference: ' + row[6]));
    if (row[4] === 'Cancelled - No-show')
        card.append(element('p', 'portal-help', 'No check-in was recorded within 15 minutes.'));
    if (
        row[4] === 'Scheduled' &&
        activityStatus(row) === 'Confirmed' &&
        typeof openReschedule === 'function' &&
        !saving &&
        !data.pausedModules.includes('booking')
    ) {
        card.append(portalButton('Reschedule', () => openReschedule(row)));
    }
    if (activityCanBookAgain(row))
        card.append(portalButton('Book Again', () => activityBookAgain(row)));
    return card;
}
function activityCanBookAgain(row) {
    return (
        ['Cancelled', 'Cancelled - No-show', 'Rejected', 'Request expired', 'Completed'].includes(
            row[4]
        ) &&
        ['Grooming', 'Pet Hotel Check-in'].includes(row[1]) &&
        !saving &&
        !data.pausedModules.includes('booking') &&
        data.pets.some((p) => p.name === row[0])
    );
}
function activityBookAgain(row) {
    if (!activityCanBookAgain(row)) return;
    showPortalPage('booking');
    const serviceButton = [...portal.querySelectorAll('[data-booking-service]')].find(
        (button) => button.dataset.bookingService === row[1]
    );
    serviceButton?.click();
    bookingForm.elements.pet.value = row[0];
    resetHotelDates();
    month = bookingDays()[0]?.date.slice(0, 7) || '';
    renderPortal();
    notice('Choose a new available date and time for your pet.');
    refreshPortal();
}
function renderActivityCalendar() {
    const target = getPortal('#portal-activity-calendar');
    if (!target) return;
    const today = activityToday();
    if (!activityDay) activityDay = today;
    if (!activityMonth) activityMonth = activityDay.slice(0, 7);
    const hotelRows = (data.hotelReservations || []).map((row) => [
        row.customer || 'Registered customer',
        'Pet Hotel Check-in',
        row.date,
        row.time,
        remsHotelActivityStatus(row),
        '',
        row.id,
        '',
        { hotelTest: true, checkoutDate: row.checkout, petNames: row.pets.map((p) => p.name) }
    ]);
    const rows = [...data.bookings, ...hotelRows].filter((row) =>
        /^\d{4}-\d{2}-\d{2}$/.test(row[2] || '')
    );
    const fingerprint = JSON.stringify([
        activityMonth,
        activityDay,
        today,
        rows.map((row) => [row, activityStatus(row)]),
        saving,
        data.pausedModules,
        data.pets.map((p) => p.name)
    ]);
    if (fingerprint === activityFingerprint) return;
    activityFingerprint = fingerprint;
    target.replaceChildren();
    const heading = element('div', 'portal-activity-heading');
    heading.append(
        element('h2', '', 'My Appointment Calendar'),
        element('p', 'portal-help', 'Select a date to see your own appointments.')
    );
    const body = element('div', 'portal-activity-layout');
    const left = element('div', 'portal-activity-month');
    const nav = element('div', 'portal-calendar-header');
    const first = portalDateObject(activityMonth + '-01');
    const move = (delta) => {
        const next = new Date(first);
        next.setUTCMonth(next.getUTCMonth() + delta);
        activityMonth = next.toISOString().slice(0, 7);
        activityDay = activityMonth + '-01';
        renderActivityCalendar();
    };
    const back = portalButton('‹', () => move(-1));
    back.setAttribute('aria-label', 'Previous month');
    const next = portalButton('›', () => move(1));
    next.setAttribute('aria-label', 'Next month');
    nav.append(back, element('h3', '', monthFormat.format(first)), next);
    const grid = element('div', 'portal-activity-days');
    for (const name of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
        grid.append(element('span', 'portal-activity-weekday', name));
    for (let i = 0; i < first.getUTCDay(); i++) grid.append(element('span'));
    const last = new Date(first);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    for (let d = 1; d <= last.getUTCDate(); d++) {
        const key = activityMonth + '-' + String(d).padStart(2, '0');
        const events = rows.filter((row) => activityMatches(row, key));
        const button = portalButton(
            String(d),
            () => {
                activityDay = key;
                renderActivityCalendar();
                getPortal('#portal-activity-calendar button[data-date="' + key + '"]').focus();
            },
            'portal-activity-day'
        );
        button.dataset.date = key;
        button.setAttribute('aria-pressed', String(key === activityDay));
        button.setAttribute(
            'aria-label',
            activityDateFormat.format(portalDateObject(key)) +
                ', ' +
                events.length +
                ' appointment(s)'
        );
        if (key === today) button.classList.add('is-today');
        const dots = element('span', 'portal-activity-dots');
        if (events.some((r) => !activityTerminal(r) && r[1] === 'Grooming'))
            dots.append(element('i', 'grooming-dot'));
        if (events.some((r) => !activityTerminal(r) && r[1] === 'Pet Hotel Check-in'))
            dots.append(element('i', 'hotel-dot'));
        if (events.some(activityTerminal)) dots.append(element('i', 'history-dot'));
        button.append(dots);
        grid.append(button);
    }
    const legend = element('div', 'portal-activity-legend');
    for (const [cls, label] of [
        ['grooming-dot', 'Grooming'],
        ['hotel-dot', 'Pet Hotel'],
        ['history-dot', 'Past / closed']
    ]) {
        const item = element('span');
        item.append(element('i', cls), document.createTextNode(label));
        legend.append(item);
    }
    left.append(
        nav,
        grid,
        legend,
        portalButton('Today', () => {
            activityDay = activityToday();
            activityMonth = activityDay.slice(0, 7);
            renderActivityCalendar();
        })
    );
    const detail = element('div', 'portal-activity-detail');
    detail.append(element('h3', '', activityDateFormat.format(portalDateObject(activityDay))));
    const events = rows
        .filter((row) => activityMatches(row, activityDay))
        .sort((a, b) => a[3].localeCompare(b[3]));
    for (const row of events) detail.append(activityDetails(row));
    if (!events.length)
        detail.append(element('p', 'portal-help', 'You have no appointments on this date.'));
    body.append(left, detail);
    target.append(heading, body);
}

// Hotel reservations are grouped under one owner and one reference, not individual bookings.
function remsHotelActivityStatus(row, now = Date.now()) {
    if (['Test Hold', 'Awaiting Payment', 'Pending Payment Verification'].includes(row.status)) {
        const expires = Date.parse(row.expiresAt);
        if (!Number.isFinite(expires) || expires <= now) return 'Expired';
    }
    return row.status || 'Unknown';
}

function remsHotelActivityCard(row) {
    const status = remsHotelActivityStatus(row);
    const pending = ['Test Hold', 'Awaiting Payment', 'Pending Payment Verification'].includes(
        status
    );
    const card = element('article', 'portal-history-row rems-activity-card ra-hotel-reservation');
    card.dataset.reservationId = row.id;
    card.dataset.reservationStatus = status;
    const money = (cents) => formatMoney(Number(cents || 0) / 100);
    const nights = row.nights + (row.nights === 1 ? ' night' : ' nights');
    const petCount = row.pets.length + (row.pets.length === 1 ? ' pet' : ' pets');
    card.append(element('strong', '', 'Pet Hotel - ' + status));
    const owner = element('div', 'ra-hotel-owner');
    owner.append(
        element('small', '', 'Reservation under'),
        element('b', '', row.customer || 'Registered customer'),
        element('p', 'ra-hotel-ref', row.id + ' · ' + petCount + ' · ' + nights)
    );
    card.append(owner);
    const dates = element('div', 'ra-hotel-dates');
    for (const [label, value, extra] of [
        ['Check-in', row.date, activityTime(row.time)],
        ['Check-out', row.checkout, '']
    ]) {
        const cell = element('div', 'ra-hotel-date');
        cell.append(
            element('small', '', label),
            element('b', '', activityDateFormat.format(portalDateObject(value)))
        );
        if (extra) cell.append(element('span', '', extra));
        dates.append(cell);
    }
    card.append(dates);
    const pets = element('div', 'ra-hotel-pets');
    for (const pet of row.pets) {
        const line = element('div', 'ra-hotel-line');
        const identity = element('div');
        identity.append(
            element('b', '', pet.name),
            element('small', '', pet.size + ' · ' + money(pet.rate) + '/night')
        );
        line.append(identity, element('b', '', money(pet.subtotal)));
        pets.append(line);
    }
    card.append(pets);
    const total = element('div', 'ra-hotel-line ra-hotel-total');
    total.append(element('span', '', 'Estimated stay total'), element('b', '', money(row.total)));
    card.append(total);
    const details = document.createElement('details');
    details.dataset.detailKey = 'hotel-details';
    details.append(element('summary', '', 'Payment & care details'));
    const fields = element('div', 'ra-hotel-payment');
    const method =
        { cash: 'Cash at store', gcash: 'GCash', qrph: 'QR Ph' }[row.paymentMethod] ||
        'Not specified';
    for (const [label, value] of [
        ['Payment method', method],
        ['Payment status', row.paymentStatus || 'Unpaid'],
        ['Test reference', row.transactionReference || 'Not submitted'],
        ['Proposed deposit (50%)', money(row.downPayment)],
        [
            'Balance after proposed deposit',
            ['Cancelled', 'Cancelled - No-show'].includes(status)
                ? 'Closed - no amount due'
                : money(row.remaining)
        ],
        ['Recorded payment', money(row.amountPaid)]
    ]) {
        const line = element('div', 'ra-hotel-line');
        line.append(element('span', '', label), element('b', '', value));
        fields.append(line);
    }
    details.append(fields);
    const dietLabels = {
        dry: 'Dry food',
        wet: 'Wet food',
        mixed: 'Mixed food',
        special: 'Special diet',
        other: 'Other'
    };
    const frequencyLabels = {
        '1': 'Once a day',
        '2': 'Twice a day',
        '3': 'Three times a day',
        custom: 'Custom schedule'
    };
    for (const pet of row.pets) {
        const care = element('section', 'ra-hotel-care');
        care.append(element('h4', '', pet.name + ' · Care details'));
        for (const [label, value] of [
            ['Food arrangement', pet.food === 'own' ? 'Customer-provided food' : pet.food],
            [
                'Diet',
                [dietLabels[pet.diet] || pet.diet, pet.dietDetails].filter(Boolean).join(' · ')
            ],
            ['Feeding frequency', frequencyLabels[pet.frequency] || pet.frequency],
            ['Portion per meal', pet.portion],
            ['Feeding schedule', pet.schedule],
            ['Feeding instructions', pet.feeding],
            ['Health', pet.health === 'healthy' ? 'No known health concerns' : pet.health],
            ['Health details', pet.healthDetails],
            ['Special care', pet.care]
        ]) {
            if (value) care.append(element('p', '', label + ': ' + value));
        }
        details.append(care);
    }
    if (row.cancellationReason)
        details.append(element('p', '', 'Cancellation reason: ' + row.cancellationReason));
    if (row.testRefundStatus)
        details.append(
            element(
                'p',
                '',
                'Refund: ' + row.testRefundStatus + ' | ' + money(row.testRefundAmount)
            )
        );
    card.append(
        details,
        element('p', 'portal-help', 'Test reservation only. No real booking or money collected.')
    );
    if (status === 'Test Confirmed')
        card.append(
            element(
                'p',
                'portal-help',
                'Test policy: confirmed reservations may be cancelled at least 24 hours before the first appointment or hotel check-in, with a simulated refund of recorded payments. For late cancellations or no-shows, the 50% test deposit is retained; any recorded final-balance payment is simulated as refunded. Unpaid holds may be released before the appointment. No real money is collected or refunded.'
            )
        );
    if (pending) {
        const clock = element('p', 'ra-hotel-clock');
        card.append(clock);
        const tick = () => {
            const seconds = Math.max(0, Math.ceil((Date.parse(row.expiresAt) - Date.now()) / 1000));
            clock.textContent = seconds
                ? 'Hold expires in ' +
                  Math.floor(seconds / 60) +
                  ':' +
                  String(seconds % 60).padStart(2, '0')
                : 'Hold expired.';
            return seconds;
        };
        tick();
        const timer = setInterval(() => {
            if (!card.isConnected) {
                clearInterval(timer);
                return;
            }
            if (!tick()) {
                clearInterval(timer);
                if (activePage === 'history') renderHistory();
            }
        }, 1000);
    }
    if (row.canCancel) {
        const cancel = portalButton(
            'Cancel test reservation',
            async () => {
                if (saving) return;
                const reason = await remsCancellationDialog(row, true);
                if (!reason || saving) return;
                saving = true;
                cancel.disabled = true;
                try {
                    const result = await request('customer_hotel_hold', {
                        quotation: { operation: 'cancel', reference: row.id, reason }
                    });
                    acceptPortal(result.portal);
                    remsSelectActivityFilters('History', 'Pet Hotel');
                    showPortalPage('history');
                    notice('Test reservation cancelled. Its accommodation hold has been released.');
                } catch (error) {
                    alert(error.message);
                } finally {
                    saving = false;
                    cancel.disabled = false;
                    refreshPortal();
                }
            },
            'filter ra-hotel-cancel'
        );
        card.append(cancel);
    } else if (
        ['Expired', 'Cancelled', 'Cancelled - No-show'].includes(status) &&
        !data.pausedModules.includes('booking')
    ) {
        card.append(
            portalButton(
                'Book a new stay',
                () => {
                    showPortalPage('booking');
                    portal.querySelector('[data-booking-service="Pet Hotel Check-in"]')?.click();
                    notice(
                        'Choose new stay dates and review each pet before making another test reservation.'
                    );
                    refreshPortal();
                },
                'filter ra-hotel-cancel'
            )
        );
    }
    return card;
}

// Lists the signed-in customer’s pickup orders and appointment statuses.
function renderHistory() {
    const orders = getPortal('#portal-orders');
    const appointments = getPortal('#portal-appointments');
    orders.replaceChildren();
    appointments.replaceChildren();
    for (const row of data.hotelReservations || []) appointments.append(remsHotelActivityCard(row));
    for (const row of data.groomingReservations || []) {
        const card = element('article', 'portal-history-row rems-activity-card');
        card.dataset.reservationId = row.id;
        const pending = ['Awaiting Payment', 'Pending Payment Verification'].includes(row.status);
        const expired = pending && Date.parse(row.expiresAt) <= Date.now();
        const status = expired ? 'Expired' : row.status;
        const money = (cents) =>
            new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(
                cents / 100
            );
        card.append(
            element('strong', '', 'Pet Grooming - ' + status),
            element('p', '', row.id),
            element('p', '', row.date)
        );
        for (const [i, pet] of row.pets.entries()) {
            card.append(
                element(
                    'p',
                    '',
                    pet.name +
                        ' | ' +
                        pet.service +
                        ' | ' +
                        (row.slots || [row.time])[i] +
                        ' | ' +
                        money(pet.subtotal)
                )
            );
        }
        card.append(
            element('p', '', 'Total: ' + money(row.total)),
            element('p', '', 'Required down payment: ' + money(row.downPayment)),
            element(
                'p',
                '',
                'Balance: ' +
                    (['Cancelled', 'Cancelled - No-show'].includes(status)
                        ? 'Closed - no amount due'
                        : money(row.remaining))
            )
        );
        const details = document.createElement('details');
        details.append(
            element('summary', '', 'View Details'),
            element('p', '', 'Payment method: ' + row.paymentMethod.toUpperCase()),
            element('p', '', 'Payment status: ' + row.paymentStatus),
            element(
                'p',
                '',
                'Transaction reference: ' + (row.transactionReference || 'Not provided')
            ),
            element('p', '', 'Recorded payment: ' + money(row.amountPaid))
        );
        if (row.rejectionReason)
            details.append(element('p', '', 'Rejection reason: ' + row.rejectionReason));
        if (row.cancellationReason)
            details.append(element('p', '', 'Cancellation reason: ' + row.cancellationReason));
        if (row.testRefundStatus)
            details.append(
                element(
                    'p',
                    '',
                    'Refund: ' + row.testRefundStatus + ' | ' + money(row.testRefundAmount)
                )
            );
        if (row.developmentTest && status === 'Test Confirmed')
            card.append(
                element(
                    'p',
                    'portal-help',
                    'Test policy: confirmed reservations may be cancelled at least 24 hours before the first appointment or hotel check-in, with a simulated refund of recorded payments. For late cancellations or no-shows, the 50% test deposit is retained; any recorded final-balance payment is simulated as refunded. Unpaid holds may be released before the appointment. No real money is collected or refunded.'
                )
            );
        for (const pet of row.pets)
            if (pet.instructions)
                details.append(element('p', '', pet.name + ' instructions: ' + pet.instructions));
        card.append(details);
        if (row.developmentTest)
            card.append(element('p', 'portal-help', 'Test only. No actual money collected.'));
        if (pending && !expired) {
            const clock = element('p', 'portal-help');
            card.append(clock);
            const tick = () => {
                const seconds = Math.max(
                    0,
                    Math.ceil((Date.parse(row.expiresAt) - Date.now()) / 1000)
                );
                clock.textContent = seconds
                    ? 'Reservation hold: ' +
                      Math.floor(seconds / 60) +
                      ':' +
                      String(seconds % 60).padStart(2, '0')
                    : 'Hold expired. Refresh to update status.';
                return seconds;
            };
            tick();
            const timer = setInterval(() => {
                if (!card.isConnected || !tick()) clearInterval(timer);
            }, 1000);
        }
        if (row.developmentTest && !expired && row.canCancel) {
            const cancel = portalButton('Cancel Reservation', async () => {
                const reason = await remsCancellationDialog(row);
                if (!reason || !reason.trim()) return;
                cancel.disabled = true;
                try {
                    const result = await request('customer_grooming_test', {
                        quotation: { operation: 'cancel', reference: row.id, reason: reason.trim() }
                    });
                    acceptPortal(result.portal);
                    showPortalPage('history');
                } catch (error) {
                    alert(error.message);
                    cancel.disabled = false;
                }
            });
            card.append(cancel);
        }
        if (
            row.developmentTest &&
            row.status === 'Payment Rejected' &&
            Date.parse(row.expiresAt) > Date.now()
        ) {
            card.append(portalButton('Resubmit Test Proof', () => remsResubmitDialog(row)));
        }
        appointments.append(card);
    }
    for (const order of [...data.orders].reverse()) {
        const card = element('div', 'portal-history-row');
        card.append(
            element('strong', '', order.id + ' · ' + order.status),
            element(
                'p',
                '',
                portalDate.format(new Date(order.created)) + ' · ' + formatMoney(order.total)
            ),
            element(
                'p',
                '',
                order.items.map((item) => item.quantity + ' × ' + item.name).join(', ')
            )
        );
        const receiptButton = portalButton(
            'View Receipt',
            () => viewOrderReceipt(order),
            'filter portal-receipt-button'
        );
        receiptButton.setAttribute('aria-label', 'View receipt for ' + order.id);
        card.append(receiptButton);
        orders.append(card);
    }
    renderActivityCalendar();
    const upcoming = element('div', 'portal-activity-group');
    const past = element('div', 'portal-activity-group');
    upcoming.append(element('h3', '', 'Upcoming & active'));
    past.append(element('h3', '', 'Past & closed'));
    appointments.append(upcoming, past);
    const sortedBookings = [...data.bookings].sort((a, b) =>
        (a[2] + ' ' + a[3]).localeCompare(b[2] + ' ' + b[3])
    );
    const orderedBookings = [
        ...sortedBookings.filter((row) => !activityTerminal(row)),
        ...sortedBookings.filter(activityTerminal).reverse()
    ];
    for (const booking of orderedBookings) {
        const appointments = activityTerminal(booking) ? past : upcoming;
        const [pet, service, when, slot, status, , id, , metadata] = booking;
        const card = element('div', 'portal-history-row');
        const isHotel = service === 'Pet Hotel Check-in';
        const displayStatus = activityStatus(booking);
        card.append(
            element('strong', '', (isHotel ? 'Pet Hotel' : service) + ' · ' + pet),
            element(
                'p',
                '',
                (isHotel ? 'Check-in: ' : '') +
                    dayFormat.format(portalDateObject(when)) +
                    ' · ' +
                    slot +
                    ' · ' +
                    displayStatus
            )
        );
        if (isHotel && metadata?.checkoutDate) {
            card.append(
                element(
                    'p',
                    '',
                    'Check-out: ' +
                        dayFormat.format(portalDateObject(metadata.checkoutDate)) +
                        ' · ' +
                        metadata.nights +
                        (metadata.nights === 1 ? ' night' : ' nights')
                )
            );
        }
        if (status === 'Cancelled - No-show')
            card.append(element('p', 'portal-help', 'No check-in was recorded within 15 minutes.'));
        if (activityCanBookAgain(booking))
            card.append(portalButton('Book Again', () => activityBookAgain(booking)));
        card.append(element('p', '', id));
        if (
            status === 'Scheduled' &&
            new Date(when + 'T' + slot + ':00+08:00').getTime() > Date.now() &&
            !data.pausedModules.includes('booking')
        ) {
            const button = portalButton('Reschedule', () => openReschedule(booking));
            button.disabled = saving;
            card.append(button);
        }
        appointments.append(card);
    }
    if (!orders.children.length) orders.append(element('p', 'portal-help', 'No orders yet.'));
    if (upcoming.children.length === 1)
        upcoming.append(element('p', 'portal-help', 'No upcoming appointments.'));
    if (past.children.length === 1)
        past.append(element('p', 'portal-help', 'No past appointments.'));
}

// Presents the saved pet photo, species, breed and markings in either Pet Management or the appointment form.
function registeredPetCard(pet) {
    const card = element('article', 'portal-registered-pet');
    if (/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(pet.photo)) {
        const picture = element('img');
        picture.src = pet.photo;
        picture.alt = 'Photo of ' + pet.name;
        card.append(picture);
    }

    const details = element('div');
    details.append(element('strong', '', pet.name));

    for (const [label, value] of [
        ['Species', pet.species],
        ['Breed', pet.breed],
        ['Marking', pet.marking],
        ['Weight', pet.weightKg != null ? pet.weightKg + ' kg (estimated)' : 'Not specified'],
        ['Size', pet.size || 'Not specified']
    ]) {
        if (value) details.append(element('p', '', label + ': ' + value));
    }

    card.append(details);
    return card;
}

// Displays saved pets for the signed-in customer and an empty state when none exist.
let currentPetPage = 1;
const petsPerPage = 5;

function renderRegisteredPets() {
    const list = getPortal('#portal-registered-pets');
    const totalPages = Math.max(1, Math.ceil(data.pets.length / petsPerPage));
    currentPetPage = Math.max(1, Math.min(currentPetPage, totalPages));

    const start = (currentPetPage - 1) * petsPerPage;
    const visiblePets = data.pets.slice(start, start + petsPerPage);

    list.replaceChildren(...visiblePets.map(remsModernPetCard));
    if (!data.pets.length) {
        list.append(element('p', 'portal-help', 'No pets registered yet.'));
    }

    renderPetPagination();
}

// Shows the selected pet’s saved details and avoids reannouncing an unchanged card during polling.
function renderPetPagination() {
    const container = getPortal('#portal-pet-pagination');
    if (!container) return;

    container.replaceChildren();

    const total = data.pets.length;
    const totalPages = Math.max(1, Math.ceil(total / petsPerPage));

    container.hidden = total === 0;
    if (!total) return;

    const first = (currentPetPage - 1) * petsPerPage + 1;
    const last = Math.min(currentPetPage * petsPerPage, total);

    const summary = element(
        'p',
        'portal-pet-page-summary',
        `Showing ${first}-${last} of ${total} pets`
    );

    const controls = element('div', 'portal-pet-page-controls');

    const goToPage = (page) => {
        currentPetPage = page;
        renderRegisteredPets();
    };

    const previous = portalButton('Previous', () => goToPage(currentPetPage - 1), 'filter');

    previous.disabled = currentPetPage === 1;
    previous.textContent = String.fromCharCode(8249);
    previous.setAttribute('aria-label', 'Previous page');
    controls.append(previous);

    const startPage = Math.max(1, currentPetPage - 2);
    const endPage = Math.min(totalPages, currentPetPage + 2);

    for (let page = startPage; page <= endPage; page++) {
        const button = portalButton(String(page), () => goToPage(page), 'filter');

        if (page === currentPetPage) {
            button.classList.add('is-active');
            button.setAttribute('aria-current', 'page');
        }

        controls.append(button);
    }

    const next = portalButton('Next', () => goToPage(currentPetPage + 1), 'filter');

    next.disabled = currentPetPage === totalPages;
    next.textContent = String.fromCharCode(8250);
    next.setAttribute('aria-label', 'Next page');
    controls.append(next);

    container.append(summary);

    container.append(controls);
}

function renderBookingPetDetails() {
    const pet = data.pets.find((item) => item.name === bookingForm.elements.pet.value);
    const details = getPortal('#booking-pet-details');
    details.hidden = !pet;
    if (
        pet === displayedBookingPet ||
        (pet &&
            displayedBookingPet &&
            ['name', 'species', 'breed', 'marking', 'photo', 'size'].every(
                (key) => pet[key] === displayedBookingPet[key]
            ))
    )
        return;
    displayedBookingPet = pet;
    details.replaceChildren(...(pet ? [registeredPetCard(pet)] : []));
}

// Fills the appointment dropdown from the customer’s saved pets and keeps a valid selection after refresh.
function renderBookingPets() {
    const select = bookingForm.elements.pet;
    const names = data.pets.map((pet) => pet.name);
    const selected = select.value;
    if (
        select.options.length !== names.length + 1 ||
        names.some((name, index) => select.options[index + 1].value !== name)
    ) {
        select.replaceChildren(
            new Option('Choose your pet', ''),
            ...names.map((name) => new Option(name, name))
        );
        select.value = names.includes(selected) ? selected : '';
    }
    select.disabled = !names.length;
    if (isHotelBooking() && !select.value) resetHotelDates();
    getPortal('#booking-pet-help').hidden = Boolean(names.length);
    renderBookingPetDetails();
}

// Stores the latest server response and clears an appointment date or time if it is no longer available.
function acceptPortal(portalData) {
    data = portalData;
    const days = bookingDays();
    const firstMonth = days[0]?.date.slice(0, 7) ?? '';
    const lastMonth =
        (isHotelBooking()
            ? data.hotelMaxCheckoutDate || days.at(-1)?.date
            : days.at(-1)?.date
        )?.slice(0, 7) ?? '';
    if (!month || month < firstMonth || month > lastMonth) month = firstMonth;
    const day = days.find((day) => day.date === date);
    if (!day?.slots.some((slot) => slot.available)) resetHotelDates();
    if (
        isHotelBooking() &&
        date &&
        hotelRangeEnd() &&
        !hotelNightsAvailable(
            data.hotelDays ?? [],
            date,
            hotelRangeEnd(),
            data.hotelMaxCheckoutDate,
            Number(data.hotelCapacity)
        )
    ) {
        getPortal('#portal-hotel-checkout').value = '';
    }
    if (!date || !day.slots.some((slot) => slot.time === time && slot.available)) time = '';
}

// Updates the unread badge and inbox rows, skipping unchanged message lists during polling.
function renderNotifications() {
    const notices = data.bookingNotices ?? [];
    const unread = notices.filter((item) => !item.read).length;
    const badge = getPortal('#portal-notification-count');
    badge.hidden = !unread;
    badge.textContent = unread > 99 ? '99+' : String(unread);
    notificationInbox
        .querySelector('summary')
        .setAttribute(
            'aria-label',
            unread
                ? 'Appointment notifications, ' + unread + ' unread'
                : 'Appointment notifications'
        );
    markNotificationsRead.disabled = !unread || markingNotifications;
    const fingerprint = JSON.stringify(notices);
    if (fingerprint === renderedNotificationList) return;
    renderedNotificationList = fingerprint;
    const list = getPortal('#portal-booking-notice-list');
    list.replaceChildren(
        ...notices.map((item) => {
            const row = element('li', item.read ? '' : 'notification-unread');
            row.append(element('p', '', item.message));
            if (item.sentAt) {
                const timestamp = element(
                    'time',
                    '',
                    notificationTime.format(new Date(item.sentAt))
                );
                timestamp.dateTime = item.sentAt;
                row.append(timestamp);
            }
            return row;
        })
    );
    if (!notices.length) list.append(element('li', 'portal-help', 'No notifications yet.'));
}

// Renders the active customer tab and shows maintenance feedback for paused booking or pickup features.
function renderPortal() {
    renderNotifications();
    const bookingPaused = data.pausedModules.includes('booking');
    getPortal('#portal-home').hidden = activePage !== 'home';
    if (activePage === 'home') renderRemsHome();
    getPortal('#portal-shop').hidden = activePage !== 'shop';
    getPortal('#portal-pet-management').hidden = activePage !== 'pets';
    getPortal('#portal-history').hidden = activePage !== 'history';
    getPortal('#portal-booking').hidden = activePage !== 'booking' || bookingPaused;
    getPortal('#portal-booking-maintenance').hidden = activePage !== 'booking' || !bookingPaused;
    if (activePage === 'shop') renderShop();
    if (activePage === 'booking' && !bookingPaused) {
        renderBookingPets();
        renderCalendar();
        renderSlots();
    }
    if (activePage === 'history') renderHistory();
    if (activePage === 'pets') renderRegisteredPets();
}

// Fetches current portal data without overlapping an active refresh or save. Pet photos are requested on relevant tabs.
async function refreshPortal() {
    const editingQuantity = () =>
        document.activeElement?.matches('#portal-cart-lines .cart-quantity');
    if (loading || saving || markingNotifications || editingQuantity()) return;
    loading = true;
    try {
        const result = await request('customer_read', {
            includePetPhotos:
                activePage === 'home' || activePage === 'pets' || activePage === 'booking'
        });
        if (saving || editingQuantity()) return;
        acceptPortal(result.portal);
        renderPortal();
    } catch (error) {
        notice(error.message, true);
    } finally {
        loading = false;
    }
}

const notificationTime = new Intl.DateTimeFormat('en-PH', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Manila'
});
// Send the currently unread IDs. The server verifies that each ID belongs to this customer.
markNotificationsRead.addEventListener('click', async () => {
    if (markingNotifications) return;
    const ids = new Set(
        (data.bookingNotices ?? []).filter((item) => !item.read).map((item) => item.id)
    );
    if (!ids.size) return;
    markingNotifications = true;
    const status = getPortal('#portal-notification-status');
    status.textContent = '';
    renderNotifications();
    try {
        await request('customer_read_notifications', { notifications: [...ids] });
        for (const item of data.bookingNotices ?? []) {
            if (ids.has(item.id)) item.read = true;
        }
        status.textContent = 'Marked as read.';
    } catch (error) {
        status.textContent = error.message;
    } finally {
        markingNotifications = false;
        renderNotifications();
    }
});
document.addEventListener('click', (event) => {
    if (notificationInbox.open && !notificationInbox.contains(event.target))
        notificationInbox.open = false;
});
notificationInbox.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !notificationInbox.open) return;
    event.preventDefault();
    notificationInbox.open = false;
    notificationInbox.querySelector('summary').focus();
});

for (const button of portal.querySelectorAll('[data-portal-page]')) {
    button.addEventListener('click', () => {
        notice('');
        showPortalPage(button.dataset.portalPage);
        refreshPortal();
    });
}
for (const id of ['#portal-refresh', '#refresh-activity'])
    getPortal(id).addEventListener('click', refreshPortal);
getPortal('#portal-search').addEventListener('input', renderShopCatalog);

getPortal('#portal-category-filter').addEventListener('change', renderShopCatalog);
// Switch booking service
for (const button of portal.querySelectorAll('[data-booking-service]')) {
    button.addEventListener('click', () => {
        if (saving) return;

        const service = button.dataset.bookingService;

        const isHotel = service === 'Pet Hotel Check-in';

        bookingForm.elements.service.value = service;

        for (const option of portal.querySelectorAll('[data-booking-service]')) {
            option.setAttribute('aria-pressed', option === button ? 'true' : 'false');
        }

        getPortal('#booking-form-title').textContent = isHotel
            ? 'Pet Hotel Reservation'
            : 'Grooming Appointment';

        getPortal('#portal-hotel-fields').hidden = !isHotel;

        getPortal('#booking-calendar-help').textContent = isHotel
            ? 'Choose your preferred check-in date.'
            : 'Choose an available appointment date.';

        getPortal('#portal-book').textContent = isHotel ? 'Book Pet Hotel' : 'Book Grooming';

        // Reset schedule
        date = '';
        time = '';

        getPortal('#portal-hotel-checkout').value = '';

        notice('');
        const days = bookingDays();
        const last = (
            isHotel ? data.hotelMaxCheckoutDate || days.at(-1)?.date : days.at(-1)?.date
        )?.slice(0, 7);
        if (last && month > last) month = last;

        renderCalendar();
        renderSlots();
        updateBookingSubmit();
    });
}

// Set up the calendar-controlled date range.
setupHotelRange();

getPortal('#month-back').addEventListener('click', () => {
    month = monthOffset(-1);
    renderCalendar();
});
getPortal('#month-next').addEventListener('click', () => {
    month = monthOffset(1);
    renderCalendar();
});
bookingForm.elements.pet.addEventListener('change', () => {
    renderBookingPetDetails();
    if (isHotelBooking()) {
        resetHotelDates();
        renderCalendar();
        renderSlots();
    } else {
        updateBookingSubmit();
    }
});

// Creates an idempotency token so retrying the same pickup reservation does not reserve stock again.
function freshCheckoutId() {
    return (
        globalThis.crypto?.randomUUID?.() ??
        Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
    );
}

// Sends a portal write, runs its success handler and refreshes the customer’s data after the server responds.
async function savePortal(action, fields, onSuccess, successPage = 'history') {
    if (saving) return;
    saving = true;
    notice('');
    renderPortal();
    try {
        const result = await request(action, fields);
        acceptPortal(result.portal);
        onSuccess();
        showPortalPage(successPage);
        notice(result.notice);
    } catch (error) {
        notice(error.message, true);
    } finally {
        saving = false;
        renderPortal();
        refreshPortal();
    }
}

getPortal('#portal-order').addEventListener('click', () => {
    const lines = [...cart].map(([id, quantity]) => [
        id,
        quantity,
        priceCents(data.products.find((item) => item.id === id)?.price)
    ]);
    checkoutId ||= freshCheckoutId();
    savePortal('customer_order', { cart: { checkout: checkoutId, lines } }, () => {
        cart.clear();
        checkoutId = '';
    });
});

// Submit the selected service
bookingForm.addEventListener('submit', (event) => {
    event.preventDefault();
    updateBookingSubmit();
    if (saving || getPortal('#portal-book').disabled) return;
    const values = new FormData(bookingForm);
    const booking = {
        date,
        time,
        service: values.get('service'),
        pet: values.get('pet')
    };
    if (isHotelBooking()) booking.checkoutDate = getPortal('#portal-hotel-checkout').value;
    savePortal('customer_book', { booking }, () => {
        date = '';
        time = '';
        bookingForm.elements.pet.value = '';
        getPortal('#portal-hotel-checkout').value = '';
    });
});

let remsEditingPet = null;
// Pet registration uses the registered account email on the server.
petForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = petForm.querySelector('button[type="submit"]');
    if (button.disabled || saving) return;
    const values = new FormData(petForm);
    const [name, breed, marking] = ['name', 'breed', 'marking'].map((key) =>
        String(values.get(key) ?? '').trim()
    );
    const size = remsCalculatePetSize(values.get('species'), Number(values.get('weight_kg')));
    if (!name || !breed || !marking || !size) {
        notice('Complete all pet details and choose a size.', true);
        return;
    }
    button.disabled = true;
    notice('');
    try {
        const photo =
            remsEditingPet && !values.get('photo')?.size
                ? ''
                : await prepareRecordPhoto(values.get('photo'));
        await savePortal(
            'customer_register_pet',
            {
                pet: {
                    editName: remsEditingPet?.name ?? null,
                    name,
                    species: values.get('species'),
                    breed,
                    marking,
                    size,
                    weightKg: Number(values.get('weight_kg')),
                    birthday: values.get('unknown_birthday') ? null : values.get('birthday'),
                    estimatedAgeMonths: values.get('unknown_birthday')
                        ? Number(values.get('estimated_age'))
                        : null,
                    gender: values.get('gender'),
                    photo
                }
            },
            () => petForm.reset(),
            'pets'
        );
    } catch (error) {
        notice(error.message || 'Choose a readable picture of your pet.', true);
    } finally {
        button.disabled = false;
    }
});

// Load customer data
renderPortal();
refreshPortal();

// Refresh while the tab is visible
setInterval(() => {
    if (!document.hidden) refreshPortal();
}, 10000);

document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshPortal();
});

// REMS customer account and profile interaction.
(() => {
    const menu = document.querySelector('#portal-account-menu');
    const dialog = document.querySelector('#portal-profile-dialog');
    const notifications = document.querySelector('#portal-notifications');

    if (!menu || !dialog) return;

    const openProfile = document.querySelector('#portal-open-profile');

    openProfile.addEventListener('click', () => {
        menu.open = false;
        if (!dialog.open) dialog.showModal();
    });

    document.querySelector('#portal-profile-close').addEventListener('click', () => dialog.close());

    document.querySelector('#portal-profile-done').addEventListener('click', () => dialog.close());

    document.addEventListener('click', (event) => {
        if (!menu.contains(event.target)) {
            menu.open = false;
        }
    });

    menu.addEventListener('toggle', () => {
        if (menu.open && notifications) {
            notifications.open = false;
        }
    });

    notifications?.addEventListener('toggle', () => {
        if (notifications.open) menu.open = false;
    });

    menu.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            menu.open = false;
            menu.querySelector('summary').focus();
        }
    });

    dialog.addEventListener('close', () => {
        menu.querySelector('summary').focus();
    });
})();

// REMS editable customer profile.
(() => {
    const dialog = document.querySelector('#portal-profile-dialog');
    const form = document.querySelector('#portal-profile-edit-form');
    const edit = document.querySelector('#portal-profile-edit');
    const read = document.querySelector('#portal-profile-read');
    const cancel = document.querySelector('#portal-profile-cancel');
    const save = document.querySelector('#portal-profile-save');
    const message = document.querySelector('#portal-profile-message');

    if (!dialog || !form || !edit || !read) return;

    let saving = false;

    function showMessage(text, type) {
        message.textContent = text;
        message.className = type;
        message.hidden = false;
    }

    function setEditing(editing) {
        read.hidden = editing;
        form.hidden = !editing;
        edit.hidden = editing;
    }

    edit.addEventListener('click', () => {
        form.reset();
        message.hidden = true;
        setEditing(true);
        form.elements.first_name.focus();
    });

    cancel.addEventListener('click', () => {
        if (saving) return;

        form.reset();
        message.hidden = true;
        setEditing(false);
        edit.focus();
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();

        if (saving || !form.reportValidity()) return;

        saving = true;
        save.disabled = true;
        cancel.disabled = true;
        save.textContent = 'Saving...';
        message.hidden = true;

        try {
            const response = await fetch(location.pathname, {
                method: 'POST',
                body: new FormData(form)
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.message || 'Unable to update profile.');
            }

            const profile = result.profile;

            for (const field of form.querySelectorAll('[data-profile-field]')) {
                const key = field.dataset.profileField;
                const value = profile[key] ?? '';

                field.value = value;
                field.defaultValue = value;

                const output = read.querySelector(`[data-profile-value="${key}"]`);

                if (output) {
                    output.textContent = value || 'Not provided';
                }
            }

            for (const id of ['portal-profile-display-name', 'portal-account-display-name']) {
                const element = document.getElementById(id);

                if (element) {
                    element.textContent = profile.name;
                }
            }

            setEditing(false);

            showMessage('Your profile has been updated successfully.', 'success');
        } catch (error) {
            showMessage(error.message || 'Unable to save changes.', 'error');
        } finally {
            saving = false;
            save.disabled = false;
            cancel.disabled = false;
            save.textContent = 'Save Changes';
        }
    });

    dialog.addEventListener('cancel', (event) => {
        if (saving) event.preventDefault();
    });

    dialog.addEventListener('close', () => {
        form.reset();
        setEditing(false);
        message.hidden = true;
    });
})();

/* REMS Customer Home Dashboard */

function renderRemsHome() {
    const pets = Array.isArray(data.pets) ? data.pets : [];

    const appointments = data.appointments ?? data.bookings;

    const orders = data.orders;

    getPortal('#home-pet-count').textContent = Array.isArray(data.pets) ? pets.length : '--';

    getPortal('#home-appointment-count').textContent = Array.isArray(appointments)
        ? appointments.length
        : '--';

    getPortal('#home-order-count').textContent = Array.isArray(orders) ? orders.length : '--';

    const list = getPortal('#home-pet-list');

    list.replaceChildren();

    for (const pet of pets.slice(0, 4)) {
        const card = element('article', 'rems-home-pet');

        const picture = element('div', 'rems-home-pet-picture');

        if (
            typeof pet.photo === 'string' &&
            /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(pet.photo)
        ) {
            const image = document.createElement('img');

            image.src = pet.photo;

            image.alt = pet.name || 'Registered pet';

            picture.append(image);
        } else {
            picture.textContent = (pet.name || 'Pet').charAt(0).toUpperCase();
        }

        card.append(
            picture,

            element('strong', '', pet.name || 'Registered pet'),

            element('span', '', pet.breed || pet.species || ''),

            element('small', '', pet.size || 'Size not specified')
        );

        list.append(card);
    }

    const add = portalButton(
        '+ Add New Pet',
        () => {
            showPortalPage('pets');

            getPortal('#portal-open-add-pet').click();
        },
        'rems-home-add-pet'
    );

    list.append(add);
}

portal.addEventListener('click', (event) => {
    const button = event.target.closest('[data-home-target]');

    if (!button) return;

    showPortalPage(button.dataset.homeTarget);

    window.scrollTo({
        top: 0,
        behavior: 'smooth'
    });
});

/* End REMS Customer Home Dashboard */

/* REMS Pet Management Modal */

(() => {
    const dialog = document.getElementById('portal-add-pet-dialog');

    const form = document.getElementById('portal-pet-form');

    if (!dialog || !form) return;

    const openButton = document.getElementById('portal-open-add-pet');

    const closeButton = document.getElementById('portal-close-add-pet');

    openButton.addEventListener('click', () => {
        if (!dialog.open) dialog.showModal();
    });

    closeButton.addEventListener('click', () => {
        dialog.close();
    });

    const breeds = {
        Dog: [
            'Aspin',
            'Beagle',
            'Chihuahua',
            'Chow Chow',
            'Dachshund',
            'Doberman',
            'French Bulldog',
            'German Shepherd',
            'Golden Retriever',
            'Jack Russell Terrier',
            'Labrador Retriever',
            'Maltese',
            'Pomeranian',
            'Poodle',
            'Pug',
            'Rottweiler',
            'Shih Tzu',
            'Siberian Husky',
            'Yorkshire Terrier',
            'Mixed Breed'
        ],

        Cat: [
            'Puspin',
            'American Shorthair',
            'British Shorthair',
            'Bengal',
            'Maine Coon',
            'Persian',
            'Ragdoll',
            'Russian Blue',
            'Scottish Fold',
            'Siamese',
            'Sphynx',
            'Mixed Breed'
        ],

        Bird: [
            'Budgerigar',
            'Canary',
            'Cockatiel',
            'Cockatoo',
            'Finch',
            'Lovebird',
            'Parrot',
            'Parakeet'
        ],

        Rabbit: [
            'Dutch',
            'Holland Lop',
            'Lionhead',
            'Mini Rex',
            'Netherland Dwarf',
            'New Zealand',
            'Mixed Breed'
        ]
    };

    const species = form.elements.namedItem('species');

    const breed = form.elements.namedItem('breed');

    const breedOptions = document.getElementById('portal-breed-options');

    function updateBreeds() {
        breedOptions.replaceChildren();

        for (const name of breeds[species.value] || []) {
            const option = document.createElement('option');

            option.value = name;

            breedOptions.append(option);
        }
    }

    species.addEventListener('change', () => {
        breed.value = '';

        updateBreeds();
    });

    updateBreeds();

    // Pet photo preview

    const photoInput = form.elements.namedItem('photo');

    const preview = document.getElementById('portal-new-pet-preview');

    const placeholder = document.getElementById('portal-pet-photo-placeholder');

    let previewUrl = null;

    function clearPreview() {
        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
            previewUrl = null;
        }

        preview.removeAttribute('src');

        preview.hidden = true;

        placeholder.hidden = false;
    }

    photoInput.addEventListener('change', () => {
        clearPreview();

        const file = photoInput.files[0];

        if (!file || !file.type.startsWith('image/')) {
            return;
        }

        previewUrl = URL.createObjectURL(file);

        preview.src = previewUrl;

        preview.hidden = false;

        placeholder.hidden = true;
    });

    const weight = form.elements.weight_kg;
    const birthday = form.elements.birthday;
    const unknown = form.elements.unknown_birthday;
    const estimated = form.elements.estimated_age;
    const age = form.elements.age_display;
    function updateFields() {
        form.elements.size.value = remsCalculatePetSize(species.value, Number(weight.value));
        birthday.disabled = unknown.checked;
        birthday.required = !unknown.checked;
        estimated.hidden = !unknown.checked;
        estimated.disabled = !unknown.checked;
        estimated.required = unknown.checked;
        age.hidden = unknown.checked;
        age.value = remsPetAge(birthday.value);
    }
    form.addEventListener('input', updateFields);
    form.addEventListener('change', updateFields);
    form.addEventListener('reset', () => queueMicrotask(updateFields));
    document.getElementById('rems-cancel-pet').addEventListener('click', () => dialog.close());
    const speciesWrap = species.closest('.rems-species-choice');
    const speciesTrigger = speciesWrap.querySelector('.rems-species-trigger');
    const speciesList = speciesWrap.querySelector('.rems-combo-list');
    const menus = [];
    function closeMenus(except) {
        for (const menu of menus) if (menu !== except) menu();
    }
    function closeSpecies() {
        speciesList.hidden = true;
        speciesTrigger.setAttribute('aria-expanded', 'false');
    }
    menus.push(closeSpecies);
    function syncSpecies() {
        speciesTrigger.textContent = species.value || 'Choose a species';
    }
    for (const option of species.options) {
        if (!option.value) continue;
        const item = document.createElement('button');
        item.type = 'button';
        item.textContent = option.textContent;
        item.addEventListener('click', () => {
            species.value = option.value;
            species.dispatchEvent(new Event('change', { bubbles: true }));
            syncSpecies();
            speciesTrigger.focus();
            closeSpecies();
        });
        speciesList.append(item);
    }
    speciesTrigger.addEventListener('click', () => {
        if (!speciesList.hidden) return closeSpecies();
        closeMenus(closeSpecies);
        speciesList.hidden = false;
        speciesTrigger.setAttribute('aria-expanded', 'true');
    });
    species.addEventListener('invalid', (e) => {
        e.preventDefault();
        speciesTrigger.focus();
        speciesTrigger.click();
    });
    species.addEventListener('change', syncSpecies);
    speciesWrap.addEventListener('focusout', (e) => {
        if (!speciesWrap.contains(e.relatedTarget)) closeSpecies();
    });
    speciesWrap.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !speciesList.hidden) {
            e.preventDefault();
            e.stopPropagation();
            speciesTrigger.focus();
            closeSpecies();
        }
    });
    form.addEventListener('reset', () => {
        closeSpecies();
        queueMicrotask(syncSpecies);
    });
    const genderSelect = form.elements.namedItem('gender');
    const genderWrap = genderSelect.closest('.rems-species-choice');
    const genderTrigger = genderWrap.querySelector('.rems-species-trigger');
    const genderList = genderWrap.querySelector('.rems-combo-list');
    function closeGender() {
        genderList.hidden = true;
        genderTrigger.setAttribute('aria-expanded', 'false');
    }
    function syncGender() {
        genderTrigger.textContent = genderSelect.value || 'Select gender';
    }
    function openGender() {
        closeMenus(closeGender);
        genderList.hidden = false;
        genderTrigger.setAttribute('aria-expanded', 'true');
    }
    menus.push(closeGender);
    for (const option of genderSelect.options) {
        if (!option.value) continue;
        const item = document.createElement('button');
        item.type = 'button';
        item.textContent = option.textContent;
        item.addEventListener('click', () => {
            genderSelect.value = option.value;
            genderSelect.dispatchEvent(new Event('change', { bubbles: true }));
            syncGender();
            genderTrigger.focus();
            closeGender();
        });
        genderList.append(item);
    }
    genderTrigger.addEventListener('click', () =>
        genderList.hidden ? openGender() : closeGender()
    );
    genderSelect.addEventListener('change', syncGender);
    genderSelect.addEventListener('invalid', (e) => {
        e.preventDefault();
        genderTrigger.focus();
        openGender();
    });
    genderWrap.addEventListener('focusout', (e) => {
        if (!genderWrap.contains(e.relatedTarget)) closeGender();
    });
    genderWrap.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !genderList.hidden) {
            e.preventDefault();
            e.stopPropagation();
            genderTrigger.focus();
            closeGender();
        }
    });
    form.addEventListener('reset', () => {
        closeGender();
        queueMicrotask(syncGender);
    });
    syncGender();
    function combo(input, choices) {
        const wrap = input.closest('.rems-combo');
        const toggle = wrap.querySelector('button');
        const list = wrap.querySelector('.rems-combo-list');
        function close() {
            list.hidden = true;
            toggle.setAttribute('aria-expanded', 'false');
        }
        menus.push(close);
        function show(filter) {
            closeMenus(close);
            list.replaceChildren();
            const values = choices().filter(
                (v) => !filter || String(v).toLowerCase().includes(input.value.toLowerCase())
            );
            for (const value of values) {
                const item = document.createElement('button');
                item.type = 'button';
                item.textContent = String(value) + (input === weight ? ' kg' : '');
                item.addEventListener('pointerdown', (e) => e.preventDefault());
                item.addEventListener('click', () => {
                    input.value = value;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.focus();
                    close();
                });
                list.append(item);
            }
            if (!values.length && input === breed) {
                const hint = document.createElement('div');
                hint.className = 'rems-combo-hint';
                hint.textContent = species.value ? 'Type your own breed' : 'Choose a species first';
                list.append(hint);
            }
            list.hidden = !list.childElementCount;
            toggle.setAttribute('aria-expanded', String(!list.hidden));
        }
        toggle.addEventListener('click', () => (list.hidden ? show(false) : close()));
        input.addEventListener('input', () => show(true));
        input.addEventListener('click', () => show(false));
        wrap.addEventListener('focusout', (e) => {
            if (!wrap.contains(e.relatedTarget)) close();
        });
        wrap.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !list.hidden) {
                e.preventDefault();
                e.stopPropagation();
                input.focus();
                close();
            }
        });
        form.addEventListener('reset', close);
        species.addEventListener('change', close);
    }
    combo(breed, () => breeds[species.value] || []);
    combo(weight, () => [
        ...Array.from({ length: 50 }, (_, i) => i + 1),
        ...Array.from({ length: 20 }, (_, i) => 55 + i * 5)
    ]);
    dialog.addEventListener('click', (e) => {
        if (!e.target.closest('.rems-combo, .rems-species-choice')) closeMenus();
    });
    dialog.addEventListener('close', () => closeMenus());
    updateFields();

    // Existing successful registration resets the form.

    form.addEventListener('reset', () => {
        clearPreview();

        if (dialog.open) dialog.close();

        queueMicrotask(updateBreeds);
    });
})();

/* End REMS Pet Management Modal */

/* REMS Modern Pet Profile Cards */

function remsPetWeight(pet) {
    const weight = Number(pet.weightKg);

    return Number.isFinite(weight) && weight > 0 ? weight + ' kg' : 'Not specified';
}

function remsPetAvatar(pet) {
    const avatar = element('div', 'rems-pet-avatar');

    if (
        typeof pet.photo === 'string' &&
        /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(pet.photo)
    ) {
        const image = document.createElement('img');

        image.src = pet.photo;
        image.alt = 'Photo of ' + pet.name;

        avatar.append(image);
    } else {
        avatar.textContent = (pet.name || 'Pet').charAt(0).toUpperCase();
    }

    return avatar;
}

function remsPetInfoRow(label, value) {
    const row = element('div', 'rems-pet-info-row');

    row.append(
        element('span', 'rems-pet-info-label', label),
        element('strong', 'rems-pet-info-value', value || 'Not specified')
    );

    return row;
}

function remsModernPetCard(pet) {
    const card = element('article', 'rems-modern-pet-card');

    const header = element('div', 'rems-pet-card-header');

    const identity = element('div', 'rems-pet-identity');

    identity.append(
        element('h3', 'rems-pet-name', pet.name),

        element('p', 'rems-pet-breed', [pet.species, pet.breed].filter(Boolean).join(' \u00B7 ')),

        element('span', 'rems-pet-size-label', pet.size || 'Size not specified')
    );

    header.append(remsPetAvatar(pet), identity);

    const information = element('div', 'rems-pet-information');

    information.append(
        remsPetInfoRow('Weight', remsPetWeight(pet)),

        remsPetInfoRow('Marking', pet.marking)
    );

    const viewButton = portalButton(
        'View Profile',
        () => remsOpenPetProfile(pet),
        'rems-view-pet-button'
    );

    card.append(header, information, viewButton);

    return card;
}

/* Read-only pet profile modal */

function remsOpenPetProfile(pet) {
    const previous = document.getElementById('rems-pet-profile-dialog');

    if (previous) previous.remove();

    const dialog = element('dialog', 'rems-pet-profile-dialog');

    dialog.id = 'rems-pet-profile-dialog';

    dialog.setAttribute('aria-labelledby', 'rems-pet-profile-title');

    const content = element('div', 'rems-pet-profile-content');

    const heading = element('div', 'rems-pet-profile-heading');

    const title = element('h2', '', 'Pet Profile');

    title.id = 'rems-pet-profile-title';

    const close = portalButton('\u00D7', () => dialog.close(), 'rems-pet-modal-close');

    close.setAttribute('aria-label', 'Close pet profile');

    heading.append(title, close);

    const identity = element('div', 'rems-profile-pet-identity');

    identity.append(
        remsPetAvatar(pet),

        element('h2', '', pet.name),

        element('p', '', [pet.species, pet.breed].filter(Boolean).join(' \u00B7 '))
    );

    const information = element('div', 'rems-profile-pet-information');

    information.append(
        remsPetInfoRow('Pet name', pet.name),

        remsPetInfoRow('Species', pet.species),

        remsPetInfoRow('Breed', pet.breed),

        remsPetInfoRow('Marking', pet.marking),

        remsPetInfoRow('Weight', remsPetWeight(pet)),

        remsPetInfoRow('Size', pet.size),
        remsPetInfoRow('Gender', pet.gender),
        remsPetInfoRow('Birthday', pet.birthday),
        remsPetInfoRow(
            'Age',
            remsPetAge(pet.birthday, pet.estimatedAgeMonths ?? null, pet.ageReferenceDate)
        )
    );

    const done = portalButton('Done', () => dialog.close(), 'primary rems-profile-done');

    const edit = portalButton(
        'Edit Profile',
        () => {
            dialog.close();
            remsEditPet(pet);
        },
        'primary rems-profile-done'
    );
    content.append(heading, identity, information, edit, done);

    dialog.append(content);

    dialog.addEventListener('close', () => {
        dialog.remove();
    });

    portal.append(dialog);

    dialog.showModal();
}

function remsEditPet(pet) {
    const dialog = document.getElementById('portal-add-pet-dialog');
    const form = document.getElementById('portal-pet-form');
    const f = form.elements;
    remsEditingPet = pet;
    f.name.value = pet.name;
    f.name.readOnly = true;
    f.name.title = 'Contact the shop to change the pet name.';
    f.species.value = pet.species;
    f.species.dispatchEvent(new Event('change', { bubbles: true }));
    f.breed.value = pet.breed || '';
    f.marking.value = pet.marking || '';
    f.gender.value = pet.gender || '';
    f.gender.dispatchEvent(new Event('change', { bubbles: true }));
    f.weight_kg.value = pet.weightKg ?? '';
    f.birthday.value = pet.birthday || '';
    f.unknown_birthday.checked = !pet.birthday && pet.estimatedAgeMonths != null;
    f.estimated_age.value = pet.estimatedAgeMonths ?? '';
    f.photo.value = '';
    f.photo.required = !pet.photo;
    const preview = document.getElementById('portal-new-pet-preview');
    const placeholder = document.getElementById('portal-pet-photo-placeholder');
    if (pet.photo) {
        preview.src = pet.photo;
        preview.hidden = false;
        placeholder.hidden = true;
    }
    form.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('portal-add-pet-title').textContent = 'Edit Pet Profile';
    document.getElementById('portal-register-pet').textContent = 'Save Changes';
    dialog.showModal();
}

document.getElementById('portal-add-pet-dialog').addEventListener('close', () => {
    if (!remsEditingPet) return;
    remsEditingPet = null;
    const form = document.getElementById('portal-pet-form');
    form.elements.name.readOnly = false;
    form.elements.name.removeAttribute('title');
    form.elements.photo.required = true;
    form.reset();
    document.getElementById('portal-add-pet-title').textContent = 'Add New Pet';
    document.getElementById('portal-register-pet').textContent = 'Register Pet';
});
/* End REMS Modern Pet Profile Cards */

function remsCalculatePetSize(species, kg) {
    const limits = { Dog: [10, 25], Cat: [4, 6], Bird: [0.1, 0.5], Rabbit: [2, 4] };
    if (!limits[species] || !Number.isFinite(kg) || kg < 0.01 || kg > 150) return '';
    kg = Math.round((kg + Number.EPSILON) * 100) / 100;
    return ['Small', 'Medium', 'Large'][limits[species].filter((n) => kg > n).length];
}
function remsPetAge(birthday, estimated = null, reference = null) {
    const start = birthday || reference;
    if (!start) return '';
    const [y, m, d] = start.split('-').map(Number);
    const [ty, tm, td] = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    })
        .formatToParts(new Date())
        .filter((p) => ['year', 'month', 'day'].includes(p.type))
        .reduce((a, p) => {
            a[{ year: 0, month: 1, day: 2 }[p.type]] = Number(p.value);
            return a;
        }, []);
    const elapsed = (ty - y) * 12 + tm - m - (td < d ? 1 : 0);
    if (!Number.isFinite(elapsed) || elapsed < 0) return '';
    const months = elapsed + (estimated ?? 0);
    return (
        (estimated !== null ? 'Approx. ' : '') +
        (months >= 12 ? Math.floor(months / 12) + ' yr ' + (months % 12) + ' mo' : months + ' mo')
    );
}

// REMS_GROOMING_PHASE_ONE
// Customer grooming form only.

(function () {
    const form = bookingForm;
    const originalPet = form.elements.pet;
    const originalLabel = originalPet.closest('label');
    const bookButton = getPortal('#portal-book');

    if (!originalLabel) return;

    const panel = document.createElement('div');
    panel.id = 'rems-grooming-details';
    panel.innerHTML = `
        <div class="rems-grooming-intro">
            Select your pets and customize their grooming services.
        </div>

        <div id="rems-grooming-pets"></div>

        <button type="button"
                class="rems-grooming-add"
                id="rems-add-grooming-pet">
            + Add Another Pet
        </button>

        <div class="rems-grooming-note"
             id="rems-grooming-status"
             role="status">
            Complete the pet and service details first.
        </div>

        <p class="rems-grooming-preview">
            Grooming configuration preview.
            Reservation submission will be enabled
            after scheduling and payment integration.
        </p>
    `;

    originalLabel.after(panel);

    const list = panel.querySelector('#rems-grooming-pets');
    const addButton = panel.querySelector('#rems-add-grooming-pet');

    function makeOptions(select, values, placeholder) {
        select.replaceChildren(new Option(placeholder, ''));

        for (const value of values) {
            select.add(new Option(value, value));
        }
    }

    // REMS_GROOMING_FLEXIBLE_SCHEDULE

    function hasSelectedPet() {
        return [...list.querySelectorAll('.rg-pet')].some((select) => Boolean(select.value));
    }

    function resetSchedule() {
        if (isHotelBooking()) return;

        if (!hasSelectedPet()) {
            date = '';
            time = '';
        } else {
            const day = bookingDays().find((item) => item.date === date);

            if (date && !day) {
                date = '';
                time = '';
            } else if (time && !day?.slots?.some((slot) => slot.time === time && slot.available)) {
                time = '';
            }
        }

        numberCards();
        renderCalendar();
        renderSlots();
        updateBookingSubmit();
    }

    function refreshPetOptions() {
        const pets = Array.isArray(data?.pets) ? data.pets : [];
        const selectors = [...list.querySelectorAll('.rg-pet')];

        for (const select of selectors) {
            const current = select.value;

            const selectedElsewhere = selectors
                .filter((other) => other !== select)
                .map((other) => other.value);

            select.replaceChildren(new Option('Choose your pet', ''));

            for (const pet of pets) {
                if (selectedElsewhere.includes(pet.name)) continue;

                const label = [pet.name, pet.species, pet.size].filter(Boolean).join(' - ');

                select.add(new Option(label, pet.name));
            }

            select.value = current;
        }

        addButton.disabled = selectors.length >= pets.length;
    }

    function detailsComplete() {
        const cards = [...list.querySelectorAll('.rg-card')];

        return (
            cards.length > 0 &&
            cards.every((card) => {
                const value = (name) => card.querySelector('.rg-' + name).value;

                const service = value('service');
                const health = value('health');

                return Boolean(
                    value('pet') &&
                    service &&
                    (!service.includes('Full Grooming') || value('style')) &&
                    health === 'No known concerns' &&
                    card.querySelector('.rg-declaration').checked
                );
            })
        );
    }

    function addPet() {
        const card = document.createElement('section');
        card.className = 'rg-card';

        card.innerHTML = `
            <div class="rg-heading">
                <strong class="rg-title">Select a Pet</strong>
                <button type="button" class="rg-remove">
                    Remove
                </button>
            </div>

            <label>Pet Name *
                <select class="rg-pet"></select>
            </label>

            <div class="rg-services" hidden>

                <label>Grooming Service *
                    <select class="rg-service"></select>
                </label>

                <div class="rg-customization" hidden>

                    <label class="rg-style-field" hidden>
                        Preferred Hairstyle *
                        <select class="rg-style">
                            <option value="">Choose hairstyle</option>
                            <option>Teddy Bear Cut</option>
                            <option>Puppy Cut</option>
                            <option>Summer Cut</option>
                            <option>Natural Trim</option>
                            <option>Customized Cut</option>
                            <option>Groomer's Recommendation</option>
                        </select>
                    </label>

                    <details class="rg-extra">
                        <summary>Additional Services and Instructions</summary>

                        <label>
                            Requested additional services
                            <textarea class="rg-addons"
                                maxlength="300"
                                placeholder="e.g. Nail trimming, ear cleaning"></textarea>
                        </label>

                        <label>Special Instructions
                            <textarea class="rg-instructions"
                                maxlength="500"
                                placeholder="Tell us your grooming preferences."></textarea>
                        </label>
                    </details>

                    <div class="rg-health">
                        <strong>Health &amp; Safety</strong>

                        <label>
                            Does your pet have any health or safety concerns? *

                            <small class="rg-help">
                                Medication in the past 72 hours,
                                allergies, skin conditions,
                                fleas or ticks, pregnancy,
                                vaccination concerns, or unusual behavior.
                            </small>

                            <select class="rg-health-answer rg-health-select">
                                <option value="">Select answer</option>
                                <option>No known concerns</option>
                                <option>Yes, my pet has a concern</option>
                                <option>I'm not sure</option>
                            </select>
                        </label>

                        <label class="rg-concern-field" hidden>
                            Please describe your concerns *
                            <textarea class="rg-health-notes"
                                maxlength="500"
                                placeholder="Tell us what our grooming staff should know."></textarea>
                        </label>

                        <div class="rg-assessment" hidden>
                            Staff assessment is required before
                            scheduling and payment.
                        </div>

                        <label class="rg-check">
                            <input type="checkbox"
                                   class="rg-declaration">
                            <span>
                                I certify that the pet information
                                and health declarations provided
                                are accurate and complete.
                            </span>
                        </label>
                    </div>
                </div>
            </div>
        `;

        // Keep health container and health answer distinct.
        card.querySelector('.rg-health').className = 'rg-health-section';

        card.querySelector('.rg-health-select').classList.add('rg-health');

        list.append(card);

        const petSelect = card.querySelector('.rg-pet');
        const serviceSelect = card.querySelector('.rg-service');

        petSelect.addEventListener('change', () => {
            const pet = data.pets.find((item) => item.name === petSelect.value);

            let services = [];

            if (pet?.species === 'Dog') {
                services = [
                    'Dog Full Grooming',
                    'Bath & Blow-Dry',
                    'Dematting',
                    'Medicated Bath & Blow-Dry'
                ];
            } else if (pet?.species === 'Cat') {
                services = ['Cat Full Grooming'];
            }

            makeOptions(
                serviceSelect,
                services,
                services.length
                    ? 'Choose grooming service'
                    : 'No configured service for this species'
            );

            card.querySelector('.rg-services').hidden = !pet;
            card.querySelector('.rg-customization').hidden = true;

            refreshPetOptions();
        });

        serviceSelect.addEventListener('change', () => {
            card.querySelector('.rg-customization').hidden = !serviceSelect.value;

            card.querySelector('.rg-style-field').hidden =
                serviceSelect.value !== 'Dog Full Grooming';

            card.querySelector('.rg-style').value =
                serviceSelect.value === 'Cat Full Grooming' ? "Groomer's Recommendation" : '';
        });

        card.querySelector('.rg-health-select').addEventListener('change', (event) => {
            const needsReview = Boolean(
                event.target.value && event.target.value !== 'No known concerns'
            );

            card.querySelector('.rg-concern-field').hidden = !needsReview;

            card.querySelector('.rg-assessment').hidden = !needsReview;
        });

        card.querySelector('.rg-remove').addEventListener('click', () => {
            if (list.children.length === 1) return;

            card.remove();
            refreshPetOptions();
            numberCards();
            resetSchedule();
        });

        card.addEventListener('change', resetSchedule);
        card.addEventListener('input', (event) => {
            if (event.target.tagName === 'TEXTAREA') {
                resetSchedule();
            }
        });

        refreshPetOptions();
        numberCards();
        resetSchedule();
    }

    function numberCards() {
        const cards = [...list.children];

        cards.forEach((card, index) => {
            const selectedName = card.querySelector('.rg-pet').value;

            card.querySelector('.rg-title').textContent = selectedName || 'Select a Pet';

            card.querySelector('.rg-remove').hidden = cards.length === 1;
        });
    }

    addButton.addEventListener('click', addPet);

    const previousCalendar = renderCalendar;

    renderCalendar = function () {
        previousCalendar();

        if (isHotelBooking()) return;

        if (!hasSelectedPet()) {
            for (const button of portal.querySelectorAll(
                '.calendar-day, #month-back, #month-next'
            )) {
                button.disabled = true;
            }
        }
    };

    const previousUpdate = updateBookingSubmit;

    updateBookingSubmit = function () {
        previousUpdate();

        const hotel = isHotelBooking();

        panel.hidden = hotel;
        originalLabel.hidden = !hotel;

        if (hotel) return;

        bookButton.textContent = 'Review Booking';
        bookButton.disabled = true;

        const selected = hasSelectedPet();

        getPortal('#booking-calendar-help').textContent = selected
            ? 'Choose your preferred appointment date.'
            : 'Select a pet to view available dates.';

        panel.querySelector('#rems-grooming-status').textContent = !selected
            ? 'Select a pet to view available schedules.'
            : detailsComplete()
              ? 'Complete your preferred schedule.'
              : 'You may select a schedule while completing your grooming details.';
    };

    const previousRenderPets = renderBookingPets;

    renderBookingPets = function () {
        previousRenderPets();
        refreshPetOptions();
    };

    form.addEventListener(
        'submit',
        (event) => {
            if (!isHotelBooking()) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        },
        true
    );

    addPet();
    updateBookingSubmit();
})();

// REMS_GROOMING_SIMPLIFIED

(function () {
    const root = document.getElementById('rems-grooming-details');

    if (!root) return;

    const controls = new WeakMap();
    let dropdownId = 0;

    function closeAll(except = null) {
        root.querySelectorAll('.rg-dropdown').forEach((wrapper) => {
            if (wrapper === except) return;

            wrapper.querySelector('.rg-dropdown-list').hidden = true;
            wrapper.querySelector('.rg-dropdown-button').setAttribute('aria-expanded', 'false');
        });
    }

    function enhance(select) {
        if (controls.has(select)) {
            controls.get(select)();
            return;
        }

        const wrapper = document.createElement('div');
        wrapper.className = 'rg-dropdown';

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'rg-dropdown-button';
        button.setAttribute('aria-expanded', 'false');

        const list = document.createElement('div');
        list.className = 'rg-dropdown-list';
        list.id = 'rg-dropdown-list-' + ++dropdownId;
        list.hidden = true;

        button.setAttribute('aria-controls', list.id);

        const label = document.createElement('span');
        label.className = 'rg-dropdown-value';

        const arrow = document.createElement('span');
        arrow.className = 'rg-dropdown-arrow';
        arrow.setAttribute('aria-hidden', 'true');

        button.append(label, arrow);

        select.before(wrapper);
        wrapper.append(select, button, list);

        select.classList.add('rg-native-select');
        select.tabIndex = -1;
        select.setAttribute('aria-hidden', 'true');

        function sync() {
            const selected = select.selectedOptions[0];

            label.textContent = selected?.textContent || 'Select an option';

            button.classList.toggle('rg-placeholder', !select.value);

            button.disabled = select.disabled;

            const fieldLabel = select.closest('label');
            const fieldName = fieldLabel
                ? [...fieldLabel.childNodes]
                      .filter((node) => node.nodeType === 3)
                      .map((node) => node.textContent.trim())
                      .filter(Boolean)
                      .join(' ')
                : '';

            button.setAttribute(
                'aria-label',
                (fieldName || 'Select option') + ': ' + label.textContent
            );
        }

        function openList() {
            closeAll(wrapper);
            list.replaceChildren();

            for (const option of select.options) {
                if (!option.value || option.disabled) continue;

                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'rg-dropdown-option';
                item.textContent = option.textContent;

                if (option.value === select.value) {
                    item.classList.add('is-selected');
                }

                item.addEventListener('click', () => {
                    select.value = option.value;

                    select.dispatchEvent(new Event('change', { bubbles: true }));

                    sync();
                    closeAll();
                    button.focus();
                });

                list.append(item);
            }

            if (!list.children.length) {
                const empty = document.createElement('p');
                empty.textContent = 'No available options.';
                empty.className = 'rg-dropdown-empty';
                list.append(empty);
            }

            list.hidden = false;
            button.setAttribute('aria-expanded', 'true');
        }

        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();

            if (list.hidden) {
                openList();
            } else {
                closeAll();
            }
        });

        wrapper.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                closeAll();
                button.focus();
                return;
            }

            if (!['ArrowDown', 'ArrowUp'].includes(event.key)) {
                return;
            }

            event.preventDefault();

            if (list.hidden) openList();

            const options = [...list.querySelectorAll('button')];

            if (!options.length) return;

            const index = options.indexOf(document.activeElement);

            const next =
                event.key === 'ArrowDown'
                    ? (index + 1) % options.length
                    : index <= 0
                      ? options.length - 1
                      : index - 1;

            options[next].focus();
        });

        wrapper.addEventListener('focusout', (event) => {
            if (!wrapper.contains(event.relatedTarget)) {
                list.hidden = true;
                button.setAttribute('aria-expanded', 'false');
            }
        });

        select.addEventListener('change', sync);

        new MutationObserver(sync).observe(select, {
            childList: true,
            subtree: true,
            attributes: true
        });

        controls.set(select, sync);
        sync();
    }

    function refreshDropdowns() {
        root.querySelectorAll('select').forEach(enhance);
    }

    document.addEventListener('click', (event) => {
        if (!event.target.closest('.rg-dropdown')) {
            closeAll();
        }
    });

    root.addEventListener('change', refreshDropdowns);

    const addPetButton = root.querySelector('#rems-add-grooming-pet');

    addPetButton.addEventListener('click', refreshDropdowns);

    refreshDropdowns();
})();

// REMS_GROOMING_TIME_LAYOUT

(function () {
    const booking = document.getElementById('portal-booking');

    if (!booking) return;

    const calendar = booking.querySelector('.portal-calendar');
    const selectedDate = booking.querySelector('#booking-selected-date');
    const slots = booking.querySelector('#booking-slots');

    if (!calendar || !selectedDate || !slots) return;

    // Preserve the original Pet Hotel positions.
    const dateAnchor = document.createComment('Original date position');
    const slotsAnchor = document.createComment('Original slots position');

    selectedDate.before(dateAnchor);
    slots.before(slotsAnchor);

    const schedule = document.createElement('section');
    schedule.id = 'rems-grooming-time-panel';
    schedule.hidden = true;

    const heading = document.createElement('h3');
    heading.textContent = 'Available Time';

    const note = document.createElement('p');
    note.className = 'rems-time-note';
    note.textContent = 'All times are Philippine time. Subject to grooming availability.';

    schedule.append(heading, note);
    calendar.append(schedule);

    function formatTimeLabels() {
        if (isHotelBooking()) return;

        slots.querySelectorAll('button').forEach((button) => {
            const value = button.textContent.trim();

            const match = value.match(/^(\d{1,2}):(\d{2})$/);

            if (!match) return;

            const hour = Number(match[1]);
            const minute = match[2];

            if (hour > 23) return;

            button.textContent = (hour % 12 || 12) + ':' + minute + (hour >= 12 ? ' PM' : ' AM');
        });
    }

    function updateTimeLayout() {
        const hotel = isHotelBooking();

        if (hotel) {
            if (selectedDate.parentNode === schedule) {
                dateAnchor.after(selectedDate);
                slotsAnchor.after(slots);
            }

            schedule.hidden = true;
            return;
        }

        schedule.hidden = false;

        if (selectedDate.parentNode !== schedule) {
            schedule.insertBefore(selectedDate, note);
            schedule.insertBefore(slots, note);
        }

        formatTimeLabels();
    }

    const previousRenderSlots = renderSlots;

    renderSlots = function () {
        previousRenderSlots();
        updateTimeLayout();
    };

    const previousBookingUpdate = updateBookingSubmit;

    updateBookingSubmit = function () {
        previousBookingUpdate();
        updateTimeLayout();
    };

    updateTimeLayout();
})();

// REMS_GROOMING_PRICING

(function () {
    const root = document.getElementById('rems-grooming-details');

    if (!root) return;

    const addButton = root.querySelector('#rems-add-grooming-pet');

    if (!addButton) return;

    const summary = document.createElement('section');

    summary.id = 'rems-grooming-summary';
    summary.hidden = true;

    summary.innerHTML = `
        <h3>Booking Summary</h3>

        <div class="rg-price-row">
            <span>Selected pets</span>
            <strong data-rg-count>0</strong>
        </div>

        <div class="rg-price-row">
            <span>Estimated total</span>
            <strong data-rg-total>--</strong>
        </div>

        <div class="rg-price-row rg-down-payment">
            <span data-rg-percent>Down payment</span>
            <strong data-rg-down>--</strong>
        </div>

        <div class="rg-price-row">
            <span>Remaining balance</span>
            <strong data-rg-balance>--</strong>
        </div>

        <p class="rg-price-note" data-rg-note></p>
    `;

    addButton.after(summary);

    const money = (cents) =>
        new Intl.NumberFormat('en-PH', {
            style: 'currency',
            currency: 'PHP'
        }).format(cents / 100);

    function getPrice(pet, service, catalog) {
        const entry = catalog?.services?.[service];

        if (!entry || !pet || entry.species !== pet.species) {
            return null;
        }

        if (entry.pricing === 'size') {
            return Number(pet.weightKg) > 0 && Number(pet.weightKg) <= (entry.maxWeightKg ?? 150)
                ? (entry.rates?.[pet.size] ?? null)
                : null;
        }

        if (pet.weightKg === null || pet.weightKg === undefined || pet.weightKg === '') {
            return null;
        }

        const weight = Math.round(Number(pet.weightKg) * 100) / 100;

        if (!Number.isFinite(weight) || weight <= 0) {
            return null;
        }

        const band = entry.bands?.find(
            (item) =>
                weight >= item.min && (item.exclusiveMax ? weight < item.max : weight <= item.max)
        );

        return band?.price ?? null;
    }

    function updatePrices() {
        if (isHotelBooking()) {
            summary.hidden = true;
            return;
        }

        const catalog = data?.groomingCatalog;
        const pets = data?.pets ?? [];

        const cards = [...root.querySelectorAll('.rg-card')];

        let total = 0;
        let count = 0;
        let complete = cards.length > 0;
        let quotationRequired = false;

        for (const card of cards) {
            const petName = card.querySelector('.rg-pet')?.value;

            const service = card.querySelector('.rg-service')?.value;

            const pet = pets.find((item) => item.name === petName);

            let subtotal = card.querySelector('.rg-pet-subtotal');

            if (!subtotal) {
                subtotal = document.createElement('div');
                subtotal.className = 'rg-pet-subtotal';

                subtotal.innerHTML = `
                    <span>Subtotal</span>
                    <strong></strong>
                `;

                card.append(subtotal);
            }

            subtotal.hidden = !pet || !service;

            if (!pet) {
                complete = false;
                continue;
            }

            count++;

            if (!service) {
                complete = false;
                continue;
            }

            const price = getPrice(pet, service, catalog);

            if (!Number.isSafeInteger(price) || price < 0) {
                subtotal.querySelector('strong').textContent = 'Requires quotation';

                complete = false;
                quotationRequired = true;
                continue;
            }

            subtotal.querySelector('strong').textContent = money(price);

            total += price;

            const requestedAddons = card.querySelector('.rg-addons')?.value.trim();

            if (requestedAddons) {
                complete = false;
                quotationRequired = true;
            }
        }

        summary.hidden = count === 0;

        const percent = Number(catalog?.downPaymentPercent ?? 50);

        const downPayment = Math.round((total * percent) / 100);

        summary.querySelector('[data-rg-count]').textContent = count;

        summary.querySelector('[data-rg-percent]').textContent = `Down payment (${percent}%)`;

        summary.querySelector('[data-rg-total]').textContent = complete ? money(total) : '--';

        summary.querySelector('[data-rg-down]').textContent = complete ? money(downPayment) : '--';

        summary.querySelector('[data-rg-balance]').textContent = complete
            ? money(total - downPayment)
            : '--';

        const notes = [];

        if (!catalog) {
            notes.push('Pricing is currently unavailable.');
        } else if (quotationRequired) {
            notes.push('Some services require a staff quotation before payment.');
        } else if (!complete) {
            notes.push('Select a grooming service for each pet.');
        }

        if (catalog && !catalog.approved) {
            notes.push('Development estimate only. Rates are not yet approved for payment.');
        }

        summary.querySelector('[data-rg-note]').textContent = notes.join(' ');
    }

    root.addEventListener('change', updatePrices);
    root.addEventListener('input', updatePrices);

    root.addEventListener('click', () => {
        queueMicrotask(updatePrices);
    });

    const previousUpdate = updateBookingSubmit;

    updateBookingSubmit = function () {
        previousUpdate();
        updatePrices();
    };

    const previousRenderPets = renderBookingPets;

    renderBookingPets = function () {
        previousRenderPets();
        updatePrices();
    };

    updatePrices();
})();

// REMS_GROOMING_PRICE_GUIDE

(function () {
    const root = document.getElementById('rems-grooming-details');

    const schedule = document.getElementById('rems-grooming-time-panel');

    if (!root || !schedule) {
        console.warn('REMS: Grooming price guide unavailable.');
        return;
    }

    const guide = document.createElement('section');

    guide.id = 'rems-grooming-price-guide';

    guide.innerHTML = `
        <div class="rg-guide-heading">
            <span class="rg-guide-icon" aria-hidden="true">
                <svg width="22" height="22"
                     viewBox="0 0 24 24"
                     fill="none"
                     stroke="currentColor"
                     stroke-width="1.6"
                     stroke-linecap="round"
                     stroke-linejoin="round">
                    <rect x="5" y="4" width="14"
                          height="17" rx="2"/>
                    <rect x="9" y="2" width="6"
                          height="4" rx="1"/>
                    <path d="M9 10h6M9 14h6M9 18h4"/>
                </svg>
            </span>

            <div>
                <h3>Grooming Price Guide</h3>
                <p>
                    Explore our grooming services and rates
                    based on your pet's size and weight.
                </p>
            </div>
        </div>

        <button type="button" id="rg-open-price-list">
            View Grooming Price List
        </button>

        <p class="rg-guide-note">
            Applicable rates are automatically calculated
            when you select a pet and grooming service.
        </p>
    `;

    schedule.append(guide);

    const dialog = document.createElement('dialog');

    dialog.id = 'rems-grooming-price-dialog';

    dialog.setAttribute('aria-labelledby', 'rg-price-dialog-title');

    dialog.innerHTML = `
        <div class="rg-price-dialog-header">
            <div>
                <h2 id="rg-price-dialog-title">
                    Grooming Price List
                </h2>
                <p>
                    Find the applicable grooming rate
                    for your pet.
                </p>
            </div>

            <button type="button"
                    class="rg-price-close"
                    aria-label="Close price list">
                &times;
            </button>
        </div>

        <div class="rg-price-tabs"
             aria-label="Pet species">

            <button type="button"
                    data-price-species="Dog"
                    aria-pressed="true">
                Dog Grooming
            </button>

            <button type="button"
                    data-price-species="Cat"
                    aria-pressed="false">
                Cat Grooming
            </button>
        </div>

        <div id="rg-price-list-content"></div>

        <p class="rg-price-disclaimer"></p>

        <div class="rg-price-dialog-footer">
            <button type="button" class="rg-price-done">
                Done
            </button>
        </div>
    `;

    document.body.append(dialog);

    let activeSpecies = 'Dog';

    const money = (cents) =>
        new Intl.NumberFormat('en-PH', {
            style: 'currency',
            currency: 'PHP'
        }).format(cents / 100);

    function catalog() {
        return data?.groomingCatalog ?? null;
    }

    function getApplicableRate(pet, service) {
        const entry = catalog()?.services?.[service];

        if (!pet || !entry || pet.species !== entry.species) {
            return null;
        }

        if (entry.pricing === 'size') {
            const price =
                Number(pet.weightKg) > 0 && Number(pet.weightKg) <= (entry.maxWeightKg ?? 150)
                    ? entry.rates?.[pet.size]
                    : null;

            return Number.isSafeInteger(price) ? { price, basis: pet.size } : null;
        }

        if (pet.weightKg === null || pet.weightKg === undefined || pet.weightKg === '') {
            return null;
        }

        const weight = Math.round(Number(pet.weightKg) * 100) / 100;

        if (!Number.isFinite(weight) || weight <= 0) {
            return null;
        }

        const band = entry.bands?.find(
            (item) =>
                weight >= item.min && (item.exclusiveMax ? weight < item.max : weight <= item.max)
        );

        return band && Number.isSafeInteger(band.price)
            ? { price: band.price, basis: weight + ' kg' }
            : null;
    }

    function bandLabel(band) {
        if (band.exclusiveMax) {
            return 'Below ' + band.max + ' kg';
        }

        if (band.min <= 0.01) {
            return 'Up to ' + band.max + ' kg';
        }

        return band.min + ' - ' + band.max + ' kg';
    }

    function makePriceRow(label, amount) {
        const row = document.createElement('div');
        row.className = 'rg-guide-rate-row';

        const name = document.createElement('span');
        name.textContent = label;

        const price = document.createElement('strong');

        price.textContent = Number.isSafeInteger(amount) ? money(amount) : 'Requires quotation';

        row.append(name, price);

        return row;
    }

    function renderPriceList() {
        const content = dialog.querySelector('#rg-price-list-content');

        content.replaceChildren();

        const currentCatalog = catalog();

        dialog.querySelectorAll('[data-price-species]').forEach((button) => {
            button.setAttribute(
                'aria-pressed',
                String(button.dataset.priceSpecies === activeSpecies)
            );
        });

        if (!currentCatalog) {
            const message = document.createElement('p');
            message.textContent = 'Pricing is currently unavailable.';
            content.append(message);
        } else {
            const sizes = ['Small', 'Medium', 'Large'];

            for (const [name, entry] of Object.entries(currentCatalog.services ?? {})) {
                if (entry.species !== activeSpecies) {
                    continue;
                }

                const group = document.createElement('section');
                group.className = 'rg-guide-rate-group';

                const heading = document.createElement('h3');
                heading.textContent = name;

                group.append(heading);

                if (entry.pricing === 'size') {
                    for (const size of sizes) {
                        group.append(makePriceRow(size, entry.rates?.[size]));
                    }
                } else {
                    for (const band of entry.bands ?? []) {
                        group.append(makePriceRow(bandLabel(band), band.price));
                    }
                }

                content.append(group);
            }
        }

        dialog.querySelector('.rg-price-disclaimer').textContent = !currentCatalog
            ? 'Please contact the shop for pricing.'
            : currentCatalog.approved
              ? 'Additional services and unlisted sizes may require a quotation.'
              : 'Development rates only. Prices and accommodation suitability are subject to shop approval.';
    }

    guide.querySelector('#rg-open-price-list').addEventListener('click', () => {
        renderPriceList();

        if (!dialog.open) {
            dialog.showModal();
        }
    });

    dialog.querySelectorAll('[data-price-species]').forEach((button) => {
        button.addEventListener('click', () => {
            activeSpecies = button.dataset.priceSpecies;
            renderPriceList();
        });
    });

    dialog.querySelector('.rg-price-close').addEventListener('click', () => dialog.close());

    dialog.querySelector('.rg-price-done').addEventListener('click', () => dialog.close());

    // Enhance service labels without changing their values
    // or replacing the existing custom dropdowns.

    function updateApplicableRates() {
        if (isHotelBooking()) {
            if (dialog.open) dialog.close();
            return;
        }

        const pets = data?.pets ?? [];

        for (const card of root.querySelectorAll('.rg-card')) {
            const petName = card.querySelector('.rg-pet')?.value;

            const select = card.querySelector('.rg-service');

            if (!select) continue;

            const pet = pets.find((item) => item.name === petName);

            for (const option of select.options) {
                if (!option.value) continue;

                const rate = getApplicableRate(pet, option.value);

                const label =
                    option.value + (rate ? ' - ' + money(rate.price) : ' - Requires quotation');

                if (option.textContent !== label) {
                    option.textContent = label;
                }
            }

            const wrapper = select.closest('.rg-dropdown');

            const visibleLabel = wrapper?.querySelector('.rg-dropdown-value');

            if (visibleLabel && select.selectedOptions[0]) {
                visibleLabel.textContent = select.selectedOptions[0].textContent;
            }

            let explanation = card.querySelector('.rg-applicable-rate');

            if (!explanation) {
                explanation = document.createElement('div');
                explanation.className = 'rg-applicable-rate';

                const field = select.closest('label');

                if (!field) continue;

                field.after(explanation);
            }

            explanation.hidden = !pet || !select.value;

            if (explanation.hidden) continue;

            const rate = getApplicableRate(pet, select.value);

            explanation.replaceChildren();

            const basis = document.createElement('span');

            basis.textContent = rate
                ? 'Applicable rate: ' + rate.basis
                : 'Staff quotation required';

            const amount = document.createElement('strong');

            amount.textContent = rate ? money(rate.price) : '';

            explanation.append(basis, amount);

            if (
                rate &&
                pet.size === 'Extra Small' &&
                catalog()?.approved === false &&
                catalog()?.services?.[select.value]?.pricing === 'size'
            ) {
                const note = document.createElement('small');

                note.textContent = 'Temporary XS rate based on Small pricing.';

                explanation.append(note);
            }
        }
    }

    root.addEventListener('change', updateApplicableRates);

    root.addEventListener('click', () => {
        queueMicrotask(updateApplicableRates);
    });

    const previousRenderPets = renderBookingPets;

    renderBookingPets = function () {
        previousRenderPets();
        updateApplicableRates();
    };

    const previousUpdate = updateBookingSubmit;

    updateBookingSubmit = function () {
        previousUpdate();
        updateApplicableRates();
    };

    updateApplicableRates();
})();

// REMS_GROOMING_REVIEW_V1

(function () {
    const root = document.getElementById('rems-grooming-details');

    const button = document.getElementById('portal-book');

    if (!root || !button) return;

    const dialog = document.createElement('dialog');

    dialog.id = 'rems-grooming-review';

    dialog.setAttribute('aria-labelledby', 'rg-review-title');

    dialog.innerHTML = `
        <header class="rg-review-header">
            <div>
                <h2 id="rg-review-title">Review Booking</h2>
                <p>Review your grooming appointment details.</p>
            </div>
            <button type="button"
                    class="rg-review-close"
                    aria-label="Close review">&times;</button>
        </header>

        <div class="rg-review-schedule"></div>

        <div class="rg-review-pets"></div>

        <section class="rg-review-payment">
            <h3>Payment Summary</h3>

            <div>
                <span>Estimated total</span>
                <strong data-review-total></strong>
            </div>

            <div>
                <span data-review-percent>Down payment</span>
                <strong data-review-down></strong>
            </div>

            <div>
                <span>Remaining balance</span>
                <strong data-review-balance></strong>
            </div>
        </section>

        <section class="rg-review-agreement">
            <h3>Grooming Agreement</h3>

            <ul>
                <li>Appointment confirmation requires payment verification.</li>
                <li>Confirmed test reservations may be cancelled at least 24 hours before the first appointment with a simulated refund of recorded payments. A reason is required.</li>
                <li>For late cancellations or no-shows confirmed by staff at least 15 minutes after the scheduled start, the 50% test deposit is retained. Additional test balance payments are simulated as refunded. No real money is collected or refunded.</li>
                <li>A 15-minute grace period applies.</li>
                <li>Shop cancellations qualify for a refund or rescheduling.</li>
                <li>Additional charges require customer approval.</li>
            </ul>

            <label class="rg-review-check">
                <input type="checkbox" id="rg-review-agree">
                <span>I have read and agree to the Grooming Agreement.</span>
            </label>
        </section>

        <p class="rg-review-notice" role="status"></p>

        <footer class="rg-review-actions">
            <button type="button" class="rg-review-edit">
                Edit Booking
            </button>

            <button type="button"
                    class="rg-review-next" disabled>
                Proceed to Payment
            </button>
        </footer>
    `;

    document.body.append(dialog);

    const agreement = dialog.querySelector('#rg-review-agree');

    const next = dialog.querySelector('.rg-review-next');

    function readSummary(key) {
        return root.querySelector('[data-rg-' + key + ']')?.textContent.trim() ?? '';
    }

    function canReview() {
        if (isHotelBooking() || saving || !date || !time) {
            return false;
        }

        const cards = [...root.querySelectorAll('.rg-card')];

        const selectedNames = cards.map((card) => card.querySelector('.rg-pet')?.value);

        if (!cards.length || new Set(selectedNames).size !== cards.length) {
            return false;
        }

        const selectedDay = bookingDays().find((item) => item.date === date);

        if (!selectedDay?.slots?.some((slot) => slot.time === time && slot.available)) {
            return false;
        }

        const total = readSummary('total');

        if (!total || total === '--') return false;

        return cards.every((card) => {
            const value = (name) => card.querySelector('.rg-' + name)?.value ?? '';

            const service = value('service');

            return Boolean(
                value('pet') &&
                service &&
                (!service.includes('Full Grooming') || value('style')) &&
                value('health') === 'No known concerns' &&
                card.querySelector('.rg-declaration')?.checked &&
                !value('addons').trim()
            );
        });
    }

    function syncReviewButton() {
        if (isHotelBooking()) {
            if (dialog.open) dialog.close();
            return;
        }

        button.disabled = !canReview();
    }

    function appendText(parent, tag, text) {
        const item = document.createElement(tag);
        item.textContent = text;
        parent.append(item);
        return item;
    }

    function openReview() {
        if (!canReview()) return;

        const schedule = dialog.querySelector('.rg-review-schedule');

        schedule.replaceChildren();

        const formattedDate = new Intl.DateTimeFormat('en-PH', {
            dateStyle: 'full',
            timeZone: 'UTC'
        }).format(new Date(date + 'T00:00:00Z'));

        const formattedTime = new Intl.DateTimeFormat('en-PH', {
            hour: 'numeric',
            minute: '2-digit',
            timeZone: 'UTC'
        }).format(new Date('2000-01-01T' + time + ':00Z'));

        appendText(schedule, 'strong', formattedDate);
        appendText(schedule, 'p', formattedTime + ' - Pet Grooming');

        const list = dialog.querySelector('.rg-review-pets');

        list.replaceChildren();

        for (const card of root.querySelectorAll('.rg-card')) {
            const value = (name) => card.querySelector('.rg-' + name)?.value ?? '';

            const pet = data.pets.find((item) => item.name === value('pet'));

            if (!pet) return;

            const item = document.createElement('article');
            item.className = 'rg-review-pet';

            const heading = document.createElement('div');
            heading.className = 'rg-review-pet-heading';

            appendText(heading, 'strong', pet.name);

            appendText(
                heading,
                'strong',
                card.querySelector('.rg-pet-subtotal strong')?.textContent ?? ''
            );

            item.append(heading);

            appendText(
                item,
                'small',
                [pet.species, pet.size, pet.breed].filter(Boolean).join(' - ')
            );

            appendText(item, 'p', value('service'));

            if (value('style')) {
                appendText(item, 'small', 'Hairstyle: ' + value('style'));
            }

            appendText(item, 'small', 'Health declaration: ' + value('health'));

            if (value('instructions').trim()) {
                appendText(item, 'small', 'Instructions: ' + value('instructions'));
            }

            list.append(item);
        }

        for (const key of ['total', 'percent', 'down', 'balance']) {
            dialog.querySelector('[data-review-' + key + ']').textContent = readSummary(key);
        }

        agreement.checked = false;
        next.disabled = true;

        dialog.querySelector('.rg-review-notice').textContent = data.groomingCatalog?.approved
            ? 'Payment integration is not yet available. No reservation will be submitted.'
            : 'Development estimate only. Rates require shop approval before payment.';

        if (!dialog.open) dialog.showModal();
    }

    button.addEventListener(
        'click',
        (event) => {
            if (isHotelBooking()) return;

            event.preventDefault();
            event.stopImmediatePropagation();

            openReview();
        },
        true
    );

    agreement.addEventListener('change', () => {
        next.disabled = !agreement.checked || !canReview();
    });

    dialog.querySelector('.rg-review-close').addEventListener('click', () => dialog.close());

    dialog.querySelector('.rg-review-edit').addEventListener('click', () => dialog.close());

    const previousUpdate = updateBookingSubmit;

    updateBookingSubmit = function () {
        previousUpdate();
        syncReviewButton();
    };

    root.addEventListener('change', () => {
        queueMicrotask(syncReviewButton);
    });

    root.addEventListener('input', () => {
        queueMicrotask(syncReviewButton);
    });

    root.addEventListener('click', () => {
        queueMicrotask(syncReviewButton);
    });

    syncReviewButton();
})();

// REMS_GROOMING_PAYMENT_V1
(function () {
    const review = document.getElementById('rems-grooming-review');
    const root = document.getElementById('rems-grooming-details');

    if (!review || !root) return;

    const proceed = review.querySelector('.rg-review-next');
    const agreement = review.querySelector('#rg-review-agree');
    const notice = review.querySelector('.rg-review-notice');

    const payment = document.createElement('dialog');
    payment.id = 'rems-grooming-payment';

    payment.setAttribute('aria-labelledby', 'rg-payment-title');

    payment.innerHTML = `
        <header class="rgp-header">
            <div>
                <h2 id="rg-payment-title">Payment Details</h2>
                <p>Choose your preferred payment method.</p>
            </div>
            <button type="button" class="rgp-close"
                    aria-label="Close payment">&times;</button>
        </header>

        <section class="rgp-summary">
            <div class="rgp-row">
                <span>Estimated total</span>
                <strong data-pay-total></strong>
            </div>

            <div class="rgp-required">
                <span data-pay-percent>Required down payment</span>
                <strong data-pay-down></strong>
            </div>

            <div class="rgp-row">
                <span>Remaining balance</span>
                <strong data-pay-balance></strong>
            </div>
        </section>

        <h3>Payment Method</h3>

        <div class="rgp-methods">
            <button type="button" data-method="cash">
                <strong>Cash</strong>
                <small>Pay at the physical store.</small>
            </button>

            <button type="button" data-method="gcash">
                <strong>GCash</strong>
                <small>Pay using your GCash account.</small>
            </button>

            <button type="button" data-method="qrph">
                <strong>QR Ph</strong>
                <small>Pay using a supported bank or e-wallet.</small>
            </button>
        </div>

        <section class="rgp-instructions" hidden>
            <h3 data-method-title></h3>
            <p data-method-description></p>

            <div class="rgp-online" hidden>
                <div class="rgp-qr-placeholder">
                    <div class="rems-demo-qr-slot" data-demo-qr></div>
                </div>

                <label for="rgp-reference">
                    Transaction Reference Number
                </label>

                <input id="rgp-reference"
                       type="text"
                       maxlength="80"
                       placeholder="Enter transaction reference"
                       disabled>

                <label for="rgp-proof">
                    Proof of Payment
                </label>

                <input id="rgp-proof"
                       type="file"
                       accept="image/jpeg,image/png"
                       disabled>

                <small>JPG or PNG - maximum 5 MB</small>
            </div>
        </section>

        <p class="rgp-warning" role="status">
            Development mode. Do not transfer money.
            No reservation or payment will be submitted.
        </p>

        <footer class="rgp-actions">
            <button type="button" class="rgp-back">
                Back to Review
            </button>

            <button type="button" class="rgp-submit" disabled>
                Submit Payment
            </button>
        </footer>
    `;

    document.body.append(payment);

    const money = (cents) =>
        new Intl.NumberFormat('en-PH', {
            style: 'currency',
            currency: 'PHP'
        }).format(cents / 100);

    const methodButtons = [...payment.querySelectorAll('[data-method]')];

    function selectMethod(method) {
        for (const button of methodButtons) {
            const selected = button.dataset.method === method;

            button.classList.toggle('selected', selected);
            button.setAttribute('aria-pressed', String(selected));
        }

        const instructions = payment.querySelector('.rgp-instructions');

        instructions.hidden = false;

        payment.querySelector('.rgp-online').hidden = method === 'cash';

        const qrSlot = payment.querySelector('[data-demo-qr]');
        qrSlot.replaceChildren();

        if (method !== 'cash') {
            qrSlot.append(remsPaymentQrPreview(method));
        }

        const title = payment.querySelector('[data-method-title]');
        const description = payment.querySelector('[data-method-description]');

        if (method === 'cash') {
            title.textContent = 'Pay at the Store';

            description.textContent = 'Cash payments must be recorded by authorized staff.';
        } else {
            title.textContent = method === 'gcash' ? 'GCash Payment' : 'QR Ph Payment';

            description.textContent =
                'Simulation only. Use a fictional TEST- reference and a non-sensitive sample image. Do not transfer money.';
        }

        payment.querySelector('.rgp-submit').textContent =
            method === 'cash' ? 'Save Test Reservation' : 'Submit Test Proof';
        selectedMethod = method;
        payment.querySelector('#rgp-reference').disabled = method === 'cash';
        payment.querySelector('#rgp-proof').disabled = method === 'cash';
        payment.querySelector('.rgp-submit').disabled = !testInput;
    }

    for (const button of methodButtons) {
        button.addEventListener('click', () => {
            selectMethod(button.dataset.method);
        });
    }

    let testInput = null;
    let selectedMethod = 'cash';
    const testButton = payment.querySelector('.rgp-submit');
    testButton.addEventListener('click', async () => {
        if (!testInput || testButton.disabled) return;
        testButton.disabled = true;
        try {
            const payload = { ...testInput, paymentMethod: selectedMethod };
            if (selectedMethod !== 'cash') {
                const file = payment.querySelector('#rgp-proof').files[0];
                const reference = payment
                    .querySelector('#rgp-reference')
                    .value.trim()
                    .toUpperCase();
                if (!/^TEST-[A-Z0-9-]{4,64}$/.test(reference))
                    throw new Error('Enter a fictional reference such as TEST-123456.');
                if (
                    !file ||
                    !['image/jpeg', 'image/png'].includes(file.type) ||
                    file.size > 5242880
                )
                    throw new Error('Choose a JPG or PNG test image up to 5 MB.');
                payload.transactionReference = reference;
                payload.paymentProof = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => reject(new Error('Cannot read test image.'));
                    reader.readAsDataURL(file);
                });
            }
            const result = await request('customer_grooming_test', { quotation: payload });
            testInput = null;
            payment.close();
            acceptPortal(result.portal);
            showPortalPage('history');
            alert('Test reservation saved: ' + result.reference + '. No payment collected.');
        } catch (error) {
            payment.querySelector('.rgp-warning').textContent = error.message;
            testButton.disabled = false;
        }
    });
    let loading = false;

    proceed.addEventListener('click', async () => {
        if (loading || !agreement.checked || isHotelBooking()) {
            return;
        }

        const pets = [...root.querySelectorAll('.rg-card')].map((card) => {
            const value = (name) => card.querySelector('.rg-' + name)?.value ?? '';

            return {
                pet: value('pet'),
                service: value('service'),
                style: value('style'),
                health: value('health'),
                addons: value('addons'),
                instructions: value('instructions'),
                declaration: Boolean(card.querySelector('.rg-declaration')?.checked)
            };
        });

        loading = true;
        proceed.disabled = true;
        proceed.textContent = 'Checking Booking...';

        try {
            const result = await request('customer_grooming_quote', {
                quotation: {
                    date,
                    time,
                    pets,
                    agreement: agreement.checked
                }
            });

            const quote = result.quotation;

            if (
                !quote ||
                !Number.isInteger(quote.total) ||
                !Number.isInteger(quote.downPayment) ||
                !Number.isInteger(quote.remaining)
            ) {
                throw new Error('Invalid server quotation.');
            }

            if (!review.open || !agreement.checked) return;

            payment.querySelector('[data-pay-total]').textContent = money(quote.total);

            payment.querySelector('[data-pay-down]').textContent = money(quote.downPayment);

            payment.querySelector('[data-pay-balance]').textContent = money(quote.remaining);

            payment.querySelector('[data-pay-percent]').textContent =
                'Required down payment (' + quote.downPaymentPercent + '%)';

            testInput = { date, time, pets, agreement: true };
            payment.querySelector('#rgp-reference').value = '';
            payment.querySelector('#rgp-proof').value = '';
            payment.querySelector('.rgp-warning').textContent =
                'LOCAL TEST ONLY - no money collected. Slots: ' +
                quote.slots.join(', ') +
                '. Hold expires after 30 minutes or at appointment time.';
            selectMethod('cash');

            review.close();
            payment.showModal();
        } catch (error) {
            notice.textContent =
                error.message || 'Unable to validate the booking. Please try again.';
        } finally {
            loading = false;
            proceed.disabled = !agreement.checked;
            proceed.textContent = 'Proceed to Payment';
        }
    });

    function backToReview() {
        payment.close();

        if (!review.open && !isHotelBooking()) {
            review.showModal();
        }
    }

    payment.querySelector('.rgp-back').addEventListener('click', backToReview);

    payment.querySelector('.rgp-close').addEventListener('click', backToReview);

    payment.addEventListener('cancel', (event) => {
        event.preventDefault();
        backToReview();
    });
})();

// REMS_GROOMING_REMINDER_POSITION_V1
(function () {
    const panel = document.getElementById('rems-grooming-time-panel');

    const guide = document.getElementById('rems-grooming-price-guide');

    if (!panel || !guide) return;

    const reminderText =
        'Please arrive on time. If no check-in is recorded within 15 minutes after your scheduled time, your booking will be cancelled as a no-show.';

    const normalize = (text) => text.replace(/\s+/g, ' ').trim();

    const candidates = [...document.querySelectorAll('p, div, aside, section')].filter(
        (element) => normalize(element.textContent) === reminderText && !element.closest('dialog')
    );

    const reminder = candidates.find(
        (element) => !candidates.some((other) => other !== element && other.contains(element))
    );

    if (!reminder || reminder.contains(panel)) return;

    const originalParent = reminder.parentNode;
    const originalNext = reminder.nextSibling;

    function positionReminder() {
        if (isHotelBooking()) {
            if (reminder.parentNode !== originalParent) {
                originalParent.insertBefore(
                    reminder,
                    originalNext?.parentNode === originalParent ? originalNext : null
                );
            }

            return;
        }

        if (guide.parentNode !== panel) return;

        if (reminder.parentNode !== panel || reminder.nextElementSibling !== guide) {
            panel.insertBefore(reminder, guide);
        }
    }

    const previousUpdate = updateBookingSubmit;

    updateBookingSubmit = function () {
        previousUpdate();
        positionReminder();
    };

    document.addEventListener('change', () => {
        queueMicrotask(positionReminder);
    });

    document.addEventListener('click', () => {
        queueMicrotask(positionReminder);
    });

    positionReminder();
})();

// REMS_CONSECUTIVE_UI_V1
(function () {
    const root = document.getElementById('rems-grooming-details');

    const panel = document.getElementById('rems-grooming-time-panel');

    const slots = document.getElementById('booking-slots');

    const review = document.getElementById('rems-grooming-review');

    const book = document.getElementById('portal-book');

    if (!root || !panel || !slots || !review || !book) return;

    const summary = document.createElement('section');

    summary.id = 'rems-assigned-schedule';
    summary.hidden = true;

    slots.after(summary);

    const scheduleTimes = ['09:00', '10:00', '11:00', '13:00', '14:00'];

    function formatTime(value) {
        const [hour, minute] = value.split(':').map(Number);

        return (
            (hour % 12 || 12) + ':' + String(minute).padStart(2, '0') + (hour >= 12 ? ' PM' : ' AM')
        );
    }

    function selectedPets() {
        return [...root.querySelectorAll('.rg-card')]
            .map((card) => ({
                card,
                name: card.querySelector('.rg-pet')?.value || '',
                service: card.querySelector('.rg-service')?.value || ''
            }))
            .filter((pet) => pet.name);
    }

    function allocate(start, count) {
        const day = bookingDays().find((item) => item.date === date);

        const index = scheduleTimes.indexOf(start);

        if (
            !day ||
            !count ||
            index < 0 ||
            Number(day.remaining) < count ||
            index + count > scheduleTimes.length
        ) {
            return [];
        }

        const assigned = scheduleTimes.slice(index, index + count);

        const available = assigned.every((value) =>
            day.slots.some((slot) => slot.time === value && slot.available)
        );

        return available ? assigned : [];
    }

    function clearPetLabels() {
        root.querySelectorAll('.rg-assigned-time').forEach((item) => item.remove());
    }

    function updateSchedule() {
        summary.replaceChildren();
        summary.hidden = true;

        clearPetLabels();

        const buttons = [...slots.querySelectorAll('button')];

        if (isHotelBooking()) {
            buttons.forEach((button) => {
                button.classList.remove('rg-consecutive-slot');
            });

            return;
        }

        const pets = selectedPets();

        const day = bookingDays().find((item) => item.date === date);

        buttons.forEach((button, index) => {
            const slot = day?.slots?.[index];

            button.classList.remove('rg-consecutive-slot');

            if (!slot) return;

            button.disabled =
                saving ||
                !slot.available ||
                !pets.length ||
                !allocate(slot.time, pets.length).length;
        });

        if (!pets.length || !date) return;

        let assigned = allocate(time, pets.length);

        if (time && !assigned.length) {
            time = '';

            buttons.forEach((button) => button.setAttribute('aria-pressed', 'false'));
        }

        if (!assigned.length) {
            summary.hidden = false;

            const note = document.createElement('p');

            note.textContent =
                pets.length > 1
                    ? 'Choose a starting time with enough consecutive slots for all selected pets.'
                    : 'Choose an available appointment time.';

            summary.append(note);
            book.disabled = true;

            return;
        }

        summary.hidden = false;

        const heading = document.createElement('h4');

        heading.textContent = 'Assigned Grooming Schedule';

        summary.append(heading);

        pets.forEach((pet, index) => {
            const assignedTime = assigned[index];

            const row = document.createElement('div');

            row.className = 'rg-schedule-row';

            const name = document.createElement('div');

            const strong = document.createElement('strong');
            strong.textContent = pet.name;

            const service = document.createElement('small');

            service.textContent = pet.service || 'Select grooming service';

            name.append(strong, service);

            const label = document.createElement('strong');

            label.textContent = formatTime(assignedTime);

            row.append(name, label);
            summary.append(row);

            const petLabel = document.createElement('p');

            petLabel.className = 'rg-assigned-time';

            petLabel.textContent = 'Appointment time: ' + formatTime(assignedTime);

            const select = pet.card.querySelector('.rg-pet');

            const field = select?.closest('.rg-field');

            if (field) {
                field.after(petLabel);
            } else {
                pet.card.append(petLabel);
            }

            const buttonIndex = day.slots.findIndex((slot) => slot.time === assignedTime);

            const button = buttons[buttonIndex];

            if (button && index > 0) {
                button.classList.add('rg-consecutive-slot');
            }
        });

        const note = document.createElement('p');

        note.textContent = 'Time slots are automatically assigned to each selected pet.';

        summary.append(note);
    }

    function updateReviewSchedule() {
        if (!review.open || isHotelBooking()) return;

        const pets = selectedPets();
        const assigned = allocate(time, pets.length);

        if (assigned.length !== pets.length) return;

        const items = review.querySelectorAll('.rg-review-pet');

        items.forEach((item, index) => {
            item.querySelector('.rg-review-assigned-time')?.remove();

            if (!assigned[index]) return;

            const label = document.createElement('small');

            label.className = 'rg-review-assigned-time';

            label.textContent = 'Appointment time: ' + formatTime(assigned[index]);

            const heading = item.querySelector('.rg-review-pet-heading');

            if (heading) {
                heading.after(label);
            } else {
                item.prepend(label);
            }
        });

        const schedule = review.querySelector('.rg-review-schedule p');

        if (schedule && assigned.length) {
            schedule.textContent =
                formatTime(assigned[0]) + ' starting time - ' + pets.length + ' pet(s)';
        }
    }

    const previousUpdate = updateBookingSubmit;

    updateBookingSubmit = function () {
        previousUpdate();
        updateSchedule();
    };

    const previousRender = renderSlots;

    renderSlots = function () {
        previousRender();
        updateSchedule();
    };

    root.addEventListener('change', () => {
        queueMicrotask(() => updateBookingSubmit());
    });

    root.addEventListener('click', () => {
        queueMicrotask(() => updateBookingSubmit());
    });

    const observer = new MutationObserver(() => {
        if (review.open) updateReviewSchedule();
    });

    observer.observe(review, {
        attributes: true,
        attributeFilter: ['open']
    });

    updateSchedule();
})();

// REMS_GROOMING_ACCORDION_V1
(function () {
    const root = document.getElementById('rems-grooming-details');

    const list = document.getElementById('rems-grooming-pets');

    if (!root || !list) return;

    const known = new WeakSet();

    let activeCard = null;
    let scheduled = false;

    const progress = document.createElement('div');

    progress.className = 'rg-accordion-progress';

    progress.innerHTML = `
        <strong data-rga-count></strong>
        <span data-rga-completed></span>
    `;

    list.before(progress);

    function cards() {
        return [...list.children].filter((card) => card.classList.contains('rg-card'));
    }

    function value(card, name) {
        return card.querySelector('.rg-' + name)?.value || '';
    }

    function isComplete(card) {
        const service = value(card, 'service');

        const subtotal = card.querySelector('.rg-pet-subtotal strong')?.textContent.trim() || '';

        return Boolean(
            value(card, 'pet') &&
            service &&
            (!service.includes('Full Grooming') || value(card, 'style')) &&
            value(card, 'health') === 'No known concerns' &&
            card.querySelector('.rg-declaration')?.checked &&
            !value(card, 'addons').trim() &&
            subtotal &&
            subtotal !== '--'
        );
    }

    function setText(element, text) {
        if (element && element.textContent !== text) {
            element.textContent = text;
        }
    }

    function expand(card) {
        activeCard = activeCard === card ? null : card;
        sync();
    }

    function prepare(card) {
        const heading = card.querySelector('.rg-heading');

        if (!heading) return;

        const toggle = document.createElement('button');

        toggle.type = 'button';
        toggle.className = 'rg-accordion-toggle';

        toggle.innerHTML = `
            <span class="rg-accordion-indicator"></span>
            <svg width="15" height="15"
                 viewBox="0 0 24 24"
                 fill="none"
                 stroke="currentColor"
                 stroke-width="1.8"
                 stroke-linecap="round"
                 stroke-linejoin="round"
                 aria-hidden="true">
                <path d="m6 9 6 6 6-6"/>
            </svg>
        `;

        heading.append(toggle);

        const summary = document.createElement('div');

        summary.className = 'rg-accordion-summary';

        summary.innerHTML = `
            <div class="rg-accordion-meta"></div>
            <div class="rg-accordion-service"></div>
            <div class="rg-accordion-bottom">
                <span class="rg-accordion-time"></span>
                <strong class="rg-accordion-price"></strong>
            </div>
        `;

        heading.after(summary);

        toggle.addEventListener('click', (event) => {
            event.stopPropagation();
            expand(card);
        });

        heading.addEventListener('click', (event) => {
            if (event.target.closest('button')) return;
            expand(card);
        });

        summary.addEventListener('click', () => {
            expand(card);
        });

        known.add(card);
    }

    function sync() {
        const items = cards();

        if (!items.length) return;

        if (activeCard && !items.includes(activeCard)) {
            activeCard = items[items.length - 1];
        }

        for (const card of items) {
            if (!known.has(card)) {
                prepare(card);
                activeCard = card;
            }
        }

        let completed = 0;
        let selected = 0;

        for (const card of items) {
            const name = value(card, 'pet');
            const service = value(card, 'service');

            const pet = data.pets.find((item) => item.name === name);

            const complete = isComplete(card);
            const expanded = activeCard === card;

            if (name) selected++;
            if (complete) completed++;

            card.classList.toggle('rg-accordion-collapsed', !expanded);

            card.classList.toggle('rg-accordion-expanded', expanded);

            const toggle = card.querySelector('.rg-accordion-toggle');

            if (!toggle) continue;

            toggle.setAttribute('aria-expanded', String(expanded));

            toggle.setAttribute(
                'aria-label',
                (expanded ? 'Collapse ' : 'Expand ') + (name || 'pet details')
            );

            const indicator = toggle.querySelector('.rg-accordion-indicator');

            indicator.classList.toggle('rg-accordion-complete', complete);

            setText(indicator, complete ? '\u2713' : '!');

            indicator.title = complete ? 'Required details completed' : 'Complete required details';

            const summary = card.querySelector('.rg-accordion-summary');

            const subtotal =
                card.querySelector('.rg-pet-subtotal strong')?.textContent.trim() || '--';

            const assigned =
                card.querySelector('.rg-assigned-time')?.textContent.trim() ||
                'Schedule not selected';

            setText(
                summary.querySelector('.rg-accordion-meta'),
                pet
                    ? [pet.species, pet.size].filter(Boolean).join(' - ')
                    : 'Choose a registered pet'
            );

            setText(
                summary.querySelector('.rg-accordion-service'),
                service || 'Select grooming service'
            );

            setText(summary.querySelector('.rg-accordion-time'), assigned);

            setText(summary.querySelector('.rg-accordion-price'), subtotal);
        }

        setText(progress.querySelector('[data-rga-count]'), 'Selected Pets (' + selected + ')');

        setText(
            progress.querySelector('[data-rga-completed]'),
            completed + ' of ' + items.length + ' completed'
        );
    }

    function queueSync() {
        if (scheduled) return;

        scheduled = true;

        queueMicrotask(() => {
            scheduled = false;
            sync();
        });
    }

    root.addEventListener('change', queueSync);
    root.addEventListener('input', queueSync);
    root.addEventListener('click', queueSync);

    const previousUpdate = updateBookingSubmit;

    updateBookingSubmit = function () {
        previousUpdate();
        queueSync();
    };

    const observer = new MutationObserver(queueSync);

    observer.observe(list, {
        childList: true,
        subtree: true,
        characterData: true
    });

    const addButton = document.getElementById('rems-add-grooming-pet');

    addButton?.addEventListener('click', () => {
        queueMicrotask(() => {
            sync();

            if (activeCard) {
                list.scrollTop = activeCard.offsetTop - list.offsetTop;
            }
        });
    });

    sync();
})();

// REMS_ACTIVITY_MODERN_V2
let remsSelectActivityFilters = () => {};
(() => {
    const original = renderHistory;
    let filter = 'Upcoming';
    let serviceFilter = 'All Services';
    let changeFilter = false;
    remsSelectActivityFilters = (status, service) => {
        filter = status;
        serviceFilter = service;
        changeFilter = true;
    };
    renderHistory = function () {
        const previousList = getPortal('#portal-appointments');
        const scroll = previousList?.scrollTop || 0;
        const open = new Set(
            [...(previousList?.querySelectorAll('[data-reservation-id] details[open]') || [])].map(
                (d) => d.closest('[data-reservation-id]').dataset.reservationId
            )
        );
        original();
        const root = getPortal('#portal-history'),
            list = getPortal('#portal-appointments'),
            orders = getPortal('#portal-orders');
        if (!root || !list || !orders) return;
        const cards = [...list.querySelectorAll('.portal-history-row')];
        const classify = (card) => {
            const title = card.querySelector('strong')?.textContent || '';
            if (card.classList.contains('rems-activity-card')) {
                const status =
                    card.dataset.reservationStatus ||
                    title.replace(/^(?:Pet Grooming|Pet Hotel) - /, '');
                if (
                    /Test Hold|Awaiting Payment|Pending Payment Verification|Payment Rejected/i.test(
                        status
                    )
                )
                    return 'Pending Payment';
                if (/Expired|Cancelled|Completed|Rejected/i.test(status)) return 'History';
                return 'Upcoming';
            }
            const id = [...card.querySelectorAll('p')]
                .map((p) => p.textContent)
                .find((t) => data.bookings.some((b) => b[6] === t));
            const booking = data.bookings.find((b) => b[6] === id);
            return booking && activityTerminal(booking) ? 'History' : 'Upcoming';
        };
        const groups = cards.map((card) => ({
            card,
            kind: classify(card),
            service: /^Pet Hotel/i.test(card.querySelector('strong')?.textContent || '')
                ? 'Pet Hotel'
                : 'Pet Grooming'
        }));
        for (const { card, kind, service } of groups) {
            card.classList.add('ra-modern-card');
            card.dataset.kind = kind;
            card.dataset.service = service;
            const strong = card.querySelector('strong');
            if (strong && card.classList.contains('rems-activity-card')) {
                const status = strong.textContent.replace(/^(?:Pet Grooming|Pet Hotel) - /, '');
                strong.textContent = service;
                const head = element('div', 'ra-card-head');
                strong.replaceWith(head);
                head.append(strong, element('span', 'ra-status', status));
            }
        }
        const rank = { 'Upcoming': 0, 'Pending Payment': 1, 'History': 2 };
        groups.sort((a, b) => rank[a.kind] - rank[b.kind]);
        for (const { card } of groups) list.append(card);
        list.querySelectorAll('.portal-activity-group').forEach((g) => g.remove());
        const panel = list.parentElement;
        panel.querySelector('.ra-filters')?.remove();
        const filters = element('div', 'ra-filters');
        const apply = (reset = true) => {
            for (const { card, kind, service } of groups)
                card.hidden =
                    (filter !== 'All' && kind !== filter) ||
                    (serviceFilter !== 'All Services' && service !== serviceFilter);
            for (const group of list.querySelectorAll('.portal-activity-group'))
                group.hidden = ![...group.querySelectorAll('.portal-history-row')].some(
                    (c) => !c.hidden
                );
            for (const b of filters.querySelectorAll('button'))
                b.setAttribute(
                    'aria-pressed',
                    String(
                        b.dataset.service
                            ? b.dataset.service === serviceFilter
                            : b.dataset.filter === filter
                    )
                );
            count.textContent = groups.filter((x) => !x.card.hidden).length + ' bookings shown';
            if (reset) list.scrollTop = 0;
            empty.hidden = groups.some(({ card }) => !card.hidden);
        };
        const empty = element('p', 'ra-empty', 'No appointments in this category.');
        list.append(empty);
        const services = element('div', 'ra-filter-line');
        services.append(element('span', 'ra-filter-label', 'Service'));
        for (const name of ['All Services', 'Pet Grooming', 'Pet Hotel']) {
            const b = portalButton(
                name,
                () => {
                    serviceFilter = name;
                    apply();
                },
                'ra-filter'
            );
            b.dataset.service = name;
            services.append(b);
        }
        filters.append(services);
        const statuses = element('div', 'ra-filter-line');
        statuses.append(element('span', 'ra-filter-label', 'Status'));
        for (const name of ['Upcoming', 'Pending Payment', 'History', 'All']) {
            const b = portalButton(
                name === 'Upcoming' ? 'Upcoming & Active' : name,
                () => {
                    filter = name;
                    apply();
                },
                'ra-filter'
            );
            b.dataset.filter = name;
            statuses.append(b);
        }
        filters.append(statuses);
        const count = element('p', 'ra-filter-count');
        count.setAttribute('aria-live', 'polite');
        filters.append(count);
        panel.insertBefore(filters, list);
        root.querySelector('.ra-summary')?.remove();
        const summary = element('div', 'ra-summary');
        for (const [label, count] of [
            ['Upcoming appointments', groups.filter((x) => x.kind === 'Upcoming').length],
            ['Pending payments', groups.filter((x) => x.kind === 'Pending Payment').length],
            ['Past & closed', groups.filter((x) => x.kind === 'History').length],
            ['Pickup orders', data.orders.length]
        ]) {
            const tile = element('div', 'ra-tile');
            tile.append(element('span', '', label), element('strong', '', String(count)));
            summary.append(tile);
        }
        root.insertBefore(summary, getPortal('#portal-activity-calendar'));
        list.setAttribute('tabindex', '0');
        list.setAttribute('aria-label', 'Scrollable appointments');
        for (const card of cards)
            if (open.has(card.dataset.reservationId)) {
                const detail = card.querySelector('details');
                if (detail) detail.open = true;
            }
        apply(changeFilter);
        if (!changeFilter) list.scrollTop = scroll;
        changeFilter = false;
    };
})();

function remsActivityDialog(title) {
    const dialog = document.createElement('dialog');
    dialog.className = 'rems-action-dialog';
    const form = document.createElement('form');
    form.method = 'dialog';
    form.append(element('h2', '', title));
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    return { dialog, form };
}
function remsCancellationDialog(row, hotel = false) {
    return new Promise((resolve) => {
        const { dialog, form } = remsActivityDialog('Cancel Reservation');
        form.append(
            element(
                'p',
                '',
                row.id +
                    ' | ' +
                    row.date +
                    (hotel ? ' to ' + row.checkout : '') +
                    ' | ' +
                    row.pets.map((p) => p.name).join(', ')
            )
        );
        const select = document.createElement('select');
        select.required = true;
        for (const reason of [
            '',
            'Change of schedule',
            'Personal emergency',
            'Pet health concern',
            'Booked by mistake',
            'Other reason'
        ])
            select.add(new Option(reason || 'Choose cancellation reason', reason));
        select.setAttribute('aria-label', 'Cancellation reason');
        const notes = document.createElement('textarea');
        notes.placeholder = 'Additional details (optional)';
        notes.maxLength = 100;
        notes.setAttribute('aria-label', 'Additional details');
        select.onchange = () => {
            notes.required = select.value === 'Other reason';
            notes.placeholder = notes.required
                ? 'Additional details (required)'
                : 'Additional details (optional)';
        };
        const keep = element('button', '', 'Keep Reservation');
        keep.type = 'button';
        keep.onclick = () => dialog.close();
        const confirm = element('button', 'rems-action-primary', 'Confirm Cancellation');
        confirm.type = 'submit';
        form.append(
            select,
            notes,
            element(
                'p',
                '',
                hotel
                    ? 'Cancelling an eligible reservation releases assigned cages. Confirmed test reservations require at least 24 hours notice for a simulated refund. No actual money is refunded.'
                    : 'Confirmed test appointments require at least 24 hours notice for a simulated refund. Unpaid holds may be released before the appointment. No actual money is refunded.'
            ),
            keep,
            confirm
        );
        let result = null;
        form.onsubmit = (e) => {
            e.preventDefault();
            if (notes.required && !notes.value.trim()) {
                notes.setCustomValidity('Enter details');
                notes.reportValidity();
                return;
            }
            result = select.value + (notes.value.trim() ? ': ' + notes.value.trim() : '');
            dialog.close();
        };
        notes.oninput = () => notes.setCustomValidity('');
        dialog.addEventListener('close', () => resolve(result), { once: true });
        dialog.showModal();
    });
}
function remsResubmitDialog(row) {
    const { dialog, form } = remsActivityDialog('Resubmit Test Payment');
    form.append(
        element('p', '', row.id),
        element('p', '', 'Rejection reason: ' + (row.rejectionReason || 'Not provided')),
        element('p', '', 'Use fictional data only. Original hold deadline is unchanged.')
    );
    const method = document.createElement('select');
    method.add(new Option('GCash', 'gcash'));
    method.add(new Option('QR Ph', 'qrph'));
    method.setAttribute('aria-label', 'Payment method');
    const ref = document.createElement('input');
    ref.required = true;
    ref.placeholder = 'TEST-123456';
    ref.pattern = 'TEST-[A-Z0-9-]{4,64}';
    ref.setAttribute('aria-label', 'Fictional transaction reference');
    const proof = document.createElement('input');
    proof.type = 'file';
    proof.accept = 'image/jpeg,image/png';
    proof.required = true;
    proof.setAttribute('aria-label', 'Sample payment image');
    const error = element('p', '', '');
    error.setAttribute('role', 'alert');
    const back = element('button', '', 'Cancel');
    back.type = 'button';
    back.onclick = () => dialog.close();
    const submit = element('button', 'rems-action-primary', 'Resubmit Test Proof');
    submit.type = 'submit';
    form.append(method, ref, proof, error, back, submit);
    form.onsubmit = async (e) => {
        e.preventDefault();
        const file = proof.files[0];
        if (!file || file.size > 5242880 || !['image/jpeg', 'image/png'].includes(file.type)) {
            error.textContent = 'Choose a JPG or PNG up to 5 MB.';
            return;
        }
        submit.disabled = true;
        back.disabled = true;
        try {
            const encoded = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            const result = await request('customer_grooming_test', {
                quotation: {
                    operation: 'resubmit',
                    reference: row.id,
                    paymentMethod: method.value,
                    transactionReference: ref.value,
                    paymentProof: encoded
                }
            });
            dialog.close();
            acceptPortal(result.portal);
            showPortalPage('history');
        } catch (e) {
            error.textContent = e.message || 'Unable to submit.';
            submit.disabled = false;
            back.disabled = false;
        }
    };
    dialog.showModal();
}

// REMS_HOTEL_PREVIEW_V6: estimates only; no booking or payment submission.
(() => {
    const previous = updateBookingSubmit,
        previousPets = renderBookingPets;
    const rates = { Small: 30000, Medium: 40000, Large: 50000 };
    const money = (n) =>
        new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(n / 100);
    const primary = bookingForm.elements.pet,
        label = primary.closest('label');
    const calendar = getPortal('#portal-booking').querySelector('.portal-calendar');
    const slots = getPortal('#booking-slots'),
        selectedDate = getPortal('#booking-selected-date');
    const reminder = getPortal('.portal-grace-note');
    const hotelReminder = element(
        'p',
        'portal-grace-note',
        reminder?.textContent || 'Please arrive within 15 minutes of your scheduled check-in time.'
    );
    if (!primary || !label || !calendar || !slots || !selectedDate)
        throw new Error('REMS Hotel: missing booking controls');
    const fields = getPortal('#portal-hotel-fields');
    const panel = element('section', 'rems-hotel-preview rh2'),
        extra = element('div', 'rhp-extra'),
        summary = element('div', 'rhp-summary');
    const schedule = element('section', 'rh2-schedule');
    schedule.hidden = true;
    schedule.append(
        element('h3', '', 'Check-in time'),
        element('p', 'portal-help', 'Choose your preferred arrival time.')
    );
    calendar.append(schedule);
    schedule.append(hotelReminder);
    const dropdowns = new Map();
    function dropdown(select) {
        const wrapper = element('div', 'rg-dropdown rh2-dropdown'),
            button = portalButton('', () => {}, 'rg-dropdown-button'),
            list = element('div', 'rg-dropdown-list');
        button.onclick = null;
        button.type = 'button';
        list.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        const value = element('span', 'rg-dropdown-value'),
            arrow = element('span', 'rg-dropdown-arrow');
        button.replaceChildren(value, arrow);
        if (select === primary) {
            label.after(wrapper);
            wrapper.append(button, list);
        } else {
            select.before(wrapper);
            wrapper.append(select, button, list);
        }
        select.classList.add('rg-native-select');
        select.tabIndex = -1;
        const close = () => {
            list.hidden = true;
            button.setAttribute('aria-expanded', 'false');
        };
        const sync = () => {
            const p = data.pets.find((p) => p.name === select.value);
            value.replaceChildren();
            if (p) {
                const avatar = element('span', 'rh5-avatar');
                if (/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(p.photo || '')) {
                    const img = document.createElement('img');
                    img.src = p.photo;
                    img.alt = '';
                    avatar.append(img);
                } else {
                    avatar.textContent = p.name.slice(0, 1);
                }
                const info = element('span', 'rh5-info');
                info.append(
                    element('strong', '', p.name),
                    element(
                        'small',
                        '',
                        [p.breed, p.size, p.weightKg ? p.weightKg + ' kg' : '']
                            .filter(Boolean)
                            .join(' / ')
                    )
                );
                const rate = element(
                    'span',
                    'rh6-rate',
                    eligible(p) ? money(rates[p.size]) + ' / night' : 'Assessment required'
                );
                value.append(avatar, info, rate, element('span', 'rh5-change', 'Change Pet'));
            } else {
                value.textContent = 'Choose your pet';
            }
            button.disabled = select.disabled;
            button.setAttribute('aria-label', 'Select registered pet: ' + value.textContent);
        };
        button.addEventListener('click', () => {
            if (!list.hidden) {
                close();
                return;
            }
            for (const d of dropdowns.values()) d.close();
            syncChoices();
            list.replaceChildren();
            for (const option of select.options) {
                if (!option.value || option.disabled) continue;
                const item = portalButton(
                    option.textContent,
                    () => {
                        select.value = option.value;
                        select.dispatchEvent(new Event('change', { bubbles: true }));
                        sync();
                        close();
                        button.focus();
                    },
                    'rg-dropdown-option'
                );
                item.classList.toggle('is-selected', option.selected);
                list.append(item);
            }
            list.hidden = false;
            button.setAttribute('aria-expanded', 'true');
            list.querySelector('button')?.focus();
        });
        wrapper.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                close();
                button.focus();
            }
            if (['ArrowDown', 'ArrowUp'].includes(e.key) && !list.hidden) {
                e.preventDefault();
                const items = [...list.querySelectorAll('button')];
                const i = items.indexOf(document.activeElement);
                items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
            }
        });
        dropdowns.set(select, { sync, close, wrapper, button, list });
        sync();
        return wrapper;
    }
    document.addEventListener('click', (e) => {
        for (const d of dropdowns.values()) if (!d.wrapper.contains(e.target)) d.close();
    });
    const mainDrop = dropdown(primary);
    const mainControl = dropdowns.get(primary);
    const origin = document.createComment('hotel primary dropdown origin');
    mainDrop.before(origin);
    const first = element('div', 'rh2-pet rh4-first');
    first.open = true;
    const firstHeading = element('div', 'rh5-unused', 'Choose your pet');
    const firstBody = element('div', 'rh2-pet-body');
    first.append(firstHeading, firstBody);
    const firstInfo = element('p', 'portal-help');
    firstBody.append(firstInfo);
    const count = element('span', 'rh6-count');
    const title = element('div', 'rh6-title');
    title.append(element('h3', '', 'Pet Accommodation'), count);
    function trash(action) {
        const b = portalButton('', action, 'rh6-remove');
        b.type = 'button';
        b.title = 'Remove pet from reservation';
        b.setAttribute('aria-label', b.title);
        b.innerHTML =
            '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6"/></svg>';
        return b;
    }
    const firstRemove = trash(() => {
        const next = extra.querySelector('.rh2-pet:not(.rh4-first) select');
        if (next) {
            const value = next.value;
            dropdowns.delete(next);
            next.closest('.rh2-pet').remove();
            primary.value = value;
        } else {
            primary.value = '';
        }
        primary.dispatchEvent(new Event('change', { bubbles: true }));
        estimate();
    });
    firstBody.append(firstRemove);
    function eligible(p) {
        return (
            p &&
            ['Dog', 'Cat'].includes(p.species) &&
            rates[p.size] &&
            Number(p.weightKg) > 0 &&
            Number(p.weightKg) <= (p.species === 'Dog' ? 40 : 8)
        );
    }
    function syncChoices() {
        const controls = [primary, ...extra.querySelectorAll('select')];
        for (const s of controls) {
            const used = new Set(
                controls
                    .filter((x) => x !== s)
                    .map((x) => x.value)
                    .filter(Boolean)
            );
            for (const o of s.options) {
                if (o.value) {
                    o.disabled =
                        used.has(o.value) || !eligible(data.pets.find((p) => p.name === o.value));
                    o.hidden = o.disabled;
                }
            }
        }
        const used = new Set(controls.map((s) => s.value).filter(Boolean));
        add.disabled =
            controls.length >= 10 ||
            controls.some((s) => !s.value) ||
            !data.pets.some((p) => eligible(p) && !used.has(p.name));
    }

    function selected() {
        return [
            primary.value,
            ...Array.from(extra.querySelectorAll('select'), (x) => x.value)
        ].filter(Boolean);
    }
    function row(label, value) {
        const r = element('div', 'rh2-line');
        r.append(element('span', '', label), element('strong', '', value));
        return r;
    }
    const review = portalButton(
        'Review Estimated Stay',
        () => {
            const { dialog, form } = remsActivityDialog('Pet Hotel Care Details');
            form.classList.add('rh-care-form');
            dialog.classList.add('rh-care-v2');
            if (!document.getElementById('rh-care-v2-style')) {
                const style = document.createElement('style');
                style.id = 'rh-care-v2-style';
                style.textContent =
                    '.rh-care-v2 .rh-care-check{display:grid!important;grid-template-columns:18px minmax(0,1fr)!important;gap:9px;align-items:start}.rh-care-v2 .rh-care-check input{width:16px!important;height:16px!important;margin:3px 0!important;min-height:0!important;padding:0!important}.rh-care-v2 [hidden]{display:none!important}.rh-care-v2 .rh-care-field input{width:100%;box-sizing:border-box}.rh-care-v2 .rh-care-card{display:grid;gap:10px}.rh-care-v2 .rh2-review{background:#a84425;color:white}';
                document.head.append(style);
            }
            document.getElementById('rh-care-v2-style').textContent +=
                '.rh-care-v2 .rh-care-copy{display:grid;gap:8px;padding:12px;border:1px solid #ded2bf;border-radius:9px;background:#f7f2e8;margin:8px 0}.rh-care-v2 .rh-care-copy button{min-height:36px}.rh-care-v2 .rh-care-copy p:empty{display:none}';
            form.append(
                element(
                    'p',
                    'portal-help',
                    'Complete care details for each pet before checking your estimate.'
                )
            );
            // REMS_HOTEL_CARE_DROPDOWNS_V3
            const careControls = new Map();
            function closeCareMenus() {
                for (const d of careControls.values()) d.close();
            }

            let floatingCare = null;

            function positionCareMenu(menu, anchor) {
                const r = anchor.getBoundingClientRect();
                const bounds = dialog.getBoundingClientRect();

                const bottom = Math.min(innerHeight - 8, bounds.bottom - 8);
                const top = Math.max(8, bounds.top + 8);

                if (r.bottom <= top || r.top >= bottom) {
                    closeCareMenus();
                    return;
                }

                const below = bottom - r.bottom - 5;
                const above = r.top - top - 5;
                const upward = below < 185 && above > below;

                menu.style.setProperty('left', r.left + 'px', 'important');
                menu.style.setProperty('width', r.width + 'px', 'important');

                menu.style.setProperty(
                    'max-height',
                    Math.max(48, Math.min(220, upward ? above : below)) + 'px',
                    'important'
                );

                menu.style.setProperty('top', upward ? 'auto' : r.bottom + 5 + 'px', 'important');

                menu.style.setProperty(
                    'bottom',
                    upward ? innerHeight - r.top + 5 + 'px' : 'auto',
                    'important'
                );
            }

            function openCareMenu(menu, anchor) {
                menu.classList.add('rems-floating-care-options');
                menu.hidden = false;

                floatingCare = { menu, anchor };

                positionCareMenu(menu, anchor);

                if (menu.hidden) return;

                if (typeof menu.showPopover === 'function') {
                    menu.setAttribute('popover', 'manual');

                    try {
                        menu.showPopover();
                    } catch (_) {
                        menu.removeAttribute('popover');
                    }
                }
            }

            function closeCareMenu(menu) {
                if (menu.hasAttribute('popover')) {
                    try {
                        menu.hidePopover();
                    } catch (_) {}
                    menu.removeAttribute('popover');
                }

                menu.hidden = true;

                if (floatingCare?.menu === menu) floatingCare = null;
            }

            function repositionCareMenu() {
                if (floatingCare && !floatingCare.menu.hidden) {
                    positionCareMenu(floatingCare.menu, floatingCare.anchor);
                }
            }

            dialog.addEventListener('scroll', repositionCareMenu, true);
            window.addEventListener('resize', repositionCareMenu);

            dialog.addEventListener(
                'close',
                () => {
                    closeCareMenus();
                    window.removeEventListener('resize', repositionCareMenu);
                },
                { once: true }
            );
            function enhanceCareSelect(s, title) {
                const wrap = element('div', 'rh-care-dropdown');
                s.before(wrap);
                wrap.append(s);
                s.hidden = true;
                s.tabIndex = -1;
                const trigger = element('button', 'rh-care-trigger');
                trigger.type = 'button';
                trigger.setAttribute('aria-label', title);
                trigger.setAttribute('aria-expanded', 'false');
                const value = element('span', 'rh-care-value');
                trigger.append(value, element('span', 'rh-care-chevron'));
                const list = element('div', 'rh-care-options');
                list.hidden = true;
                wrap.append(trigger, list);
                function close() {
                    closeCareMenu(list);
                    trigger.setAttribute('aria-expanded', 'false');
                }
                function sync() {
                    value.textContent = s.selectedOptions[0]?.textContent || 'Choose option';
                    trigger.classList.toggle('rh-care-placeholder', !s.value);
                    trigger.setAttribute('aria-label', title + ': ' + value.textContent);
                }
                trigger.onclick = () => {
                    if (!list.hidden) {
                        close();
                        return;
                    }
                    closeCareMenus();
                    list.replaceChildren();
                    for (const o of s.options) {
                        if (o.disabled || !o.value) continue;
                        const b = element('button', 'rh-care-option', o.textContent);
                        b.type = 'button';
                        b.classList.toggle('is-selected', o.selected);
                        b.onclick = () => {
                            s.value = o.value;
                            s.dispatchEvent(new Event('change', { bubbles: true }));
                            sync();
                            close();
                            trigger.focus();
                        };
                        list.append(b);
                    }
                    openCareMenu(list, trigger);
                    trigger.setAttribute('aria-expanded', 'true');
                    (list.querySelector('.is-selected') || list.querySelector('button'))?.focus();
                };
                wrap.addEventListener('keydown', (e) => {
                    if (e.key === 'Escape' && !list.hidden) {
                        e.preventDefault();
                        e.stopPropagation();
                        close();
                        trigger.focus();
                    } else if (['ArrowDown', 'ArrowUp'].includes(e.key) && !list.hidden) {
                        e.preventDefault();
                        const a = [...list.querySelectorAll('button')];
                        if (a.length)
                            a[
                                (a.indexOf(document.activeElement) +
                                    (e.key === 'ArrowDown' ? 1 : a.length - 1)) %
                                    a.length
                            ].focus();
                    }
                });
                s.addEventListener('change', sync);
                careControls.set(s, { sync, close, trigger });
                sync();
            }
            dialog.addEventListener('click', (e) => {
                if (!e.target.closest('.rh-care-dropdown')) closeCareMenus();
            });
            if (!document.getElementById('rh-care-v3-style')) {
                const st = document.createElement('style');
                st.id = 'rh-care-v3-style';
                st.textContent = `
 .rh-care-v2 .rh-care-profile{display:flex;align-items:center;gap:10px;background:#f3eee2;border-radius:8px;padding:10px;min-width:0}
 .rh-care-v2 .rh-care-avatar{display:flex;align-items:center;justify-content:center;width:40px;height:40px;flex:0 0 40px;border-radius:50%;overflow:hidden;background:#e9dcc4;color:#a6753c}
 .rh-care-v2 .rh-care-avatar img{width:100%;height:100%;object-fit:cover;display:block}
 .rh-care-v2 .rh-care-profile-info{display:grid;gap:3px;min-width:0;line-height:1.35}
 .rh-care-v2 .rh-care-profile-info strong{font-size:14px;overflow-wrap:anywhere}
 .rh-care-v2 .rh-care-profile-info small{font-size:12px;color:#79695b;overflow-wrap:anywhere}
 .rh-care-v2 .rh-care-form{gap:10px!important}
 .rh-care-v2 .rh-care-form > h2,.rh-care-v2 .rh-care-form > p{margin:0!important}
 .rh-care-v2 .rh-care-card{gap:9px!important;padding:12px!important;min-width:0}
 .rh-care-v2 .rh-care-card > h3,.rh-care-v2 .rh-care-card > p{margin:0!important;line-height:1.4}
 .rh-care-v2 .rh-care-card > h4{margin:7px 0 0!important;line-height:1.4}
 .rh-care-v2 .rh-care-field{display:grid!important;gap:4px!important;margin:0!important;min-width:0}
 .rh-care-v2 .rh-care-field[hidden]{display:none!important}
 .rh-care-v2 .rh-care-field > span{line-height:1.4}
 .rh-care-v2 .rh-care-dropdown{width:100%;min-width:0;display:grid;gap:4px}
 .rh-care-v2 .rh-care-trigger{display:flex!important;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:40px;padding:9px 12px!important;margin:0!important;border:1px solid #ded8ce!important;border-radius:6px;background:#fffdf9!important;color:#49372c!important;text-align:left!important;font:inherit;box-sizing:border-box}
 .rh-care-v2 .rh-care-value{flex:1;min-width:0;overflow-wrap:anywhere}
 .rh-care-v2 .rh-care-placeholder .rh-care-value{color:#89786b}
 .rh-care-v2 .rh-care-chevron{width:7px;height:7px;border-right:1.5px solid #79695b;border-bottom:1.5px solid #79695b;transform:rotate(45deg);margin:0 2px 4px;flex:none}
 .rh-care-v2 .rh-care-trigger[aria-expanded=true] .rh-care-chevron{transform:rotate(225deg);margin-bottom:0}
 .rh-care-v2 .rh-care-trigger:focus-visible,.rh-care-v2 .rh-care-trigger[aria-expanded=true]{outline:1px solid #a84425;border-color:#a84425!important}
 .rh-care-v2 .rh-care-options{display:grid;gap:2px;max-height:180px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:4px;border:1px solid #ded8ce;border-radius:7px;background:#fffdf9}
 .rh-care-v2 .rh-care-option{display:block;width:100%;text-align:left!important;padding:9px 10px!important;margin:0!important;min-height:36px;border:0!important;border-radius:5px;background:transparent!important;color:#49372c!important;font:inherit}
 .rh-care-v2 .rh-care-option:hover,.rh-care-v2 .rh-care-option:focus-visible,.rh-care-v2 .rh-care-option.is-selected{background:#f1e2c9!important;color:#914521!important}
 .rh-care-v2 .rh-care-copy{margin:2px 0!important;gap:6px!important;padding:10px!important}
 .rh-care-v2 .rh-care-check{margin:4px 0!important}
 `;
                document.head.append(st);
            }
            const inputs = [];
            const cards = [];
            let step = 0;
            const progress = element('p', 'portal-help');
            form.append(progress);
            for (const name of selected()) {
                const card = element('section', 'rh-care-card');
                const pet = data.pets.find((p) => p.name === name);
                const profile = element('div', 'rh-care-profile');
                const avatar = element('span', 'rh-care-avatar');
                if (
                    /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(pet?.photo || '')
                ) {
                    const img = document.createElement('img');
                    img.src = pet.photo;
                    img.alt = '';
                    avatar.append(img);
                } else {
                    avatar.textContent = '\uD83D\uDC3E';
                    avatar.setAttribute('aria-hidden', 'true');
                }
                const info = element('div', 'rh-care-profile-info');
                info.append(
                    element('strong', '', name),
                    element(
                        'small',
                        '',
                        [pet?.breed, pet?.size, pet?.weightKg ? pet.weightKg + ' kg' : '']
                            .filter(Boolean)
                            .join(' / ')
                    )
                );
                profile.append(avatar, info);
                card.append(profile);
                function field(title, control) {
                    const label = element('label', 'rh-care-field');
                    label.append(element('span', '', title), control);
                    card.append(label);
                    return control;
                }
                function select(title, options) {
                    const s = document.createElement('select');
                    s.required = true;
                    for (const [v, t] of options) s.add(new Option(t, v));
                    field(title, s);
                    enhanceCareSelect(s, title);
                    return s;
                }
                function editableSuggestions(input, title, choices) {
                    const wrap = element('div', 'rh-care-dropdown rh-care-editable');
                    input.before(wrap);
                    const line = element('div', 'rh-care-editable-line');
                    wrap.append(line);
                    line.append(input);
                    input.setAttribute('aria-label', title);
                    input.autocomplete = 'off';
                    const toggle = element('button', 'rh-care-trigger rh-care-edit-toggle');
                    toggle.type = 'button';
                    toggle.setAttribute('aria-label', 'Show ' + title + ' suggestions');
                    toggle.setAttribute('aria-expanded', 'false');
                    toggle.append(element('span', 'rh-care-chevron'));
                    line.append(toggle);
                    const list = element('div', 'rh-care-options');
                    list.hidden = true;
                    wrap.append(list);
                    function close() {
                        closeCareMenu(list);
                        toggle.setAttribute('aria-expanded', 'false');
                    }
                    function show(filter = false) {
                        closeCareMenus();
                        list.replaceChildren();
                        const query = input.value.toLowerCase();
                        for (const option of choices()) {
                            if (filter && !option.toLowerCase().includes(query)) continue;
                            const b = element('button', 'rh-care-option', option);
                            b.type = 'button';
                            b.classList.toggle('is-selected', input.value === option);
                            b.onclick = () => {
                                input.value = option;
                                input.dispatchEvent(new Event('change', { bubbles: true }));
                                close();
                                input.focus();
                            };
                            list.append(b);
                        }
                        if (!list.children.length) {
                            close();
                            return;
                        }
                        openCareMenu(list, line);
                        toggle.setAttribute('aria-expanded', 'true');
                    }
                    toggle.onclick = () => (list.hidden ? show() : close());
                    input.addEventListener('input', () => show(true));
                    wrap.addEventListener('keydown', (e) => {
                        if (e.key === 'Escape' && !list.hidden) {
                            e.preventDefault();
                            e.stopPropagation();
                            close();
                            input.focus();
                        } else if (e.key === 'ArrowDown' && document.activeElement === input) {
                            e.preventDefault();
                            show();
                            list.querySelector('button')?.focus();
                        }
                    });
                    wrap.addEventListener('focusout', (e) => {
                        if (!wrap.contains(e.relatedTarget)) close();
                    });
                    careControls.set(toggle, { close, sync: close, trigger: toggle });
                }
                function text(title, max, required = false) {
                    const t = document.createElement('input');
                    t.type = 'text';
                    t.maxLength = max;
                    t.required = required;
                    return field(title, t);
                }
                if (inputs.length) {
                    const copyBox = element('div', 'rh-care-copy');
                    const source = document.createElement('select');
                    source.setAttribute('aria-label', 'Copy feeding details from pet');
                    inputs.forEach((x, i) => source.add(new Option(x.name, String(i))));
                    source.value = String(inputs.length - 1);
                    const copy = element('button', '', 'Copy Feeding Details');
                    copy.type = 'button';
                    const message = element('p', 'portal-help');
                    message.setAttribute('role', 'status');
                    copyBox.append(
                        element('strong', '', 'Same feeding routine?'),
                        source,
                        copy,
                        message
                    );
                    card.append(copyBox);
                    enhanceCareSelect(source, 'Copy feeding details from');
                    copy.onclick = () => {
                        const from = inputs[Number(source.value)];
                        if (!from) return;
                        if (
                            [
                                'food',
                                'diet',
                                'dietDetails',
                                'frequency',
                                'portion',
                                'schedule',
                                'feeding'
                            ].some(
                                (k) =>
                                    ({
                                        food,
                                        diet,
                                        dietDetails,
                                        frequency,
                                        portion,
                                        schedule,
                                        feeding
                                    })[k].value
                            ) &&
                            !window.confirm('Replace the feeding details for ' + name + '?')
                        )
                            return;
                        const target = {
                            food,
                            diet,
                            dietDetails,
                            frequency,
                            portion,
                            schedule,
                            feeding
                        };
                        for (const key of Object.keys(target)) target[key].value = from[key].value;
                        conditional();
                        for (const d of careControls.values()) d.sync();
                        declaration.checked = false;
                        message.textContent =
                            'Copied from ' +
                            from.name +
                            '. Review the portion and instructions for ' +
                            name +
                            ' before continuing.';
                    };
                }
                card.append(element('h4', '', 'Feeding requirements'));
                const food = select('Food arrangement *', [
                    ['', 'Choose arrangement'],
                    ['own', 'I will provide food'],
                    ['request', 'Request food arrangement']
                ]);
                const diet = select('Food type *', [
                    ['', 'Choose food type'],
                    ['dry', 'Dry food'],
                    ['wet', 'Wet food'],
                    ['mixed', 'Mixed food'],
                    ['special', 'Special diet'],
                    ['other', 'Other']
                ]);
                const dietDetails = text('Specify diet', 80);
                const frequency = select('Feeding frequency *', [
                    ['', 'Choose frequency'],
                    ['1', 'Once a day'],
                    ['2', 'Twice a day'],
                    ['3', 'Three times a day'],
                    ['custom', 'Custom schedule']
                ]);
                const portion = text('Portion per meal *', 80, true);
                portion.placeholder = 'e.g. 50 grams';
                const schedule = text('Feeding schedule', 100);
                schedule.placeholder = 'Select or enter feeding times';
                portion.placeholder = 'Select or enter portion';
                editableSuggestions(portion, 'portion', () => [
                    '25 grams',
                    '50 grams',
                    '75 grams',
                    '100 grams',
                    '150 grams',
                    '200 grams',
                    '1/4 cup',
                    '1/2 cup',
                    '3/4 cup',
                    '1 cup',
                    '1 1/2 cups',
                    '2 cups'
                ]);
                editableSuggestions(schedule, 'feeding schedule', () => {
                    const schedules = {
                        '1': ['7:00 AM', '8:00 AM', '12:00 PM', '5:00 PM', '6:00 PM'],
                        '2': ['7:00 AM and 5:00 PM', '8:00 AM and 6:00 PM', '9:00 AM and 7:00 PM'],
                        '3': ['7:00 AM, 12:00 PM and 5:00 PM', '8:00 AM, 1:00 PM and 6:00 PM']
                    };

                    return (
                        schedules[frequency.value] || [
                            ...schedules['1'],
                            ...schedules['2'],
                            ...schedules['3']
                        ]
                    );
                });
                frequency.addEventListener('change', () => {
                    schedule.value = '';
                });
                const feeding = document.createElement('textarea');
                feeding.maxLength = 150;
                feeding.rows = 2;
                field('Additional feeding instructions (optional)', feeding);
                card.append(element('h4', '', 'Health and special care'));
                const health = select('Health condition *', [
                    ['', 'Choose condition'],
                    ['healthy', 'No known health concerns'],
                    ['concern', 'Has health concerns'],
                    ['medication', 'Taking medication'],
                    ['unsure', 'Not sure']
                ]);
                const healthDetails = text('Health details', 200);
                const care = document.createElement('textarea');
                care.maxLength = 500;
                care.rows = 2;
                field('Special care instructions (optional)', care);
                const declaration = document.createElement('input');
                declaration.type = 'checkbox';
                declaration.required = true;
                const check = element('label', 'rh-care-check');
                check.append(
                    declaration,
                    element(
                        'span',
                        '',
                        'I confirm that the health and care information is complete and accurate.'
                    )
                );
                card.append(check);
                function conditional() {
                    for (const [c, show] of [
                        [dietDetails, ['special', 'other'].includes(diet.value)],
                        [healthDetails, !!health.value && health.value !== 'healthy']
                    ]) {
                        c.closest('label').hidden = !show;
                        c.required = show;
                        if (!show) c.value = '';
                    }
                    schedule.required = frequency.value === 'custom';
                }
                card.addEventListener('change', conditional);
                conditional();
                inputs.push({
                    name,
                    food,
                    feeding,
                    health,
                    care,
                    declaration,
                    diet,
                    dietDetails,
                    frequency,
                    portion,
                    schedule,
                    healthDetails
                });
                cards.push(card);
                form.append(card);
            }
            const notice = element('p', 'portal-help');
            notice.setAttribute('role', 'status');
            const next = element('button', 'rh2-review', 'Continue');
            next.type = 'submit';
            const close = element('button', '', 'Back');
            close.type = 'button';
            close.onclick = () => dialog.close();
            const back = element('button', '', 'Previous pet');
            back.type = 'button';
            back.onclick = () => {
                step--;
                showStep();
            };
            form.append(notice, back, next, close);
            form.noValidate = true;
            function showStep() {
                closeCareMenus();
                dialog.scrollTop = 0;
                cards.forEach((c, i) => {
                    c.hidden = i !== step;
                });
                progress.textContent = 'Pet ' + (step + 1) + ' of ' + cards.length;
                back.hidden = step === 0;
                next.textContent = step === cards.length - 1 ? 'Check Estimated Stay' : 'Continue';
            }
            showStep();
            function carePayload(x) {
                return {
                    pet: x.name,
                    food: x.food.value,
                    feeding: x.feeding.value,
                    health: x.health.value,
                    care: x.care.value,
                    declaration: x.declaration.checked,
                    diet: x.diet.value,
                    dietDetails: x.dietDetails.value,
                    frequency: x.frequency.value,
                    portion: x.portion.value,
                    schedule: x.schedule.value,
                    healthDetails: x.healthDetails.value
                };
            }

            function validateHotelCare(index) {
                const pet = inputs[index];

                function invalid(control, message) {
                    if (step !== index) {
                        step = index;
                        showStep();
                    }

                    notice.textContent = pet.name + ': ' + message;

                    const target = careControls.get(control)?.trigger || control;
                    target.focus();

                    if (!careControls.has(control) && !control.checkValidity()) {
                        control.reportValidity();
                    }

                    return false;
                }

                for (const control of cards[index].querySelectorAll('input, select, textarea')) {
                    if (control.closest('label')?.hidden) continue;

                    if (!control.checkValidity()) {
                        const label =
                            control.closest('label')?.querySelector('span')?.textContent ||
                            'required information';

                        return invalid(control, 'Please complete ' + label.replace(' *', '') + '.');
                    }
                }

                if (pet.food.value !== 'own') {
                    return invalid(
                        pet.food,
                        'Please contact staff for shop-provided food arrangements.'
                    );
                }

                if (pet.health.value !== 'healthy') {
                    return invalid(
                        pet.health,
                        'Please contact staff about the declared health condition.'
                    );
                }

                if (!pet.declaration.checked) {
                    return invalid(pet.declaration, 'Confirm the health and care information.');
                }

                return true;
            }
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                if (!validateHotelCare(step)) return;

                if (step === cards.length - 1) {
                    for (let i = 0; i < cards.length; i++) {
                        if (!validateHotelCare(i)) return;
                    }
                }
                notice.textContent = '';
                if (step < cards.length - 1) {
                    step++;
                    showStep();
                    return;
                }
                next.disabled = true;
                notice.textContent = 'Checking availability and rates...';
                try {
                    const result = await request('customer_hotel_quote', {
                        quotation: {
                            date,
                            checkout: hotelRangeEnd(),
                            time,
                            pets: inputs.map(carePayload)
                        }
                    });
                    const q = result.quotation;
                    const output = element('div', 'rh-review-content rh-review-columns');
                    const reservationColumn = element('div', 'rh-review-column');
                    const financialColumn = element('div', 'rh-review-column');
                    output.append(reservationColumn, financialColumn);
                    const schedule = element('section', 'rh-review-panel');
                    schedule.append(
                        element('small', '', 'Reservation under'),
                        element('h3', '', q.customer || 'Registered customer')
                    );
                    const dates = element('div', 'rh-review-dates');
                    for (const [label, value, extra] of [
                        ['Check-in', date, time],
                        ['Check-out', hotelRangeEnd(), '']
                    ]) {
                        const cell = element('div', 'rh-review-date');
                        cell.append(
                            element('small', '', label),
                            element(
                                'strong',
                                '',
                                portalDateObject(value).toLocaleDateString('en-PH', {
                                    month: 'long',
                                    day: 'numeric',
                                    year: 'numeric'
                                })
                            )
                        );
                        if (extra) cell.append(element('small', '', extra));
                        dates.append(cell);
                    }
                    schedule.append(
                        dates,
                        element('p', '', q.nights + ' night(s) · ' + q.pets.length + ' pet(s)')
                    );
                    reservationColumn.append(schedule, element('h3', '', 'Pet accommodation'));
                    for (const p of q.pets) {
                        const pet = data.pets.find((x) => x.name === p.name);
                        const card = element('section', 'rh-review-pet');
                        const top = element('div', 'rh-review-pet-top');
                        const avatar = element('span', 'rh-care-avatar');
                        if (
                            /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(
                                pet?.photo || ''
                            )
                        ) {
                            const img = document.createElement('img');
                            img.src = pet.photo;
                            img.alt = '';
                            avatar.append(img);
                        } else {
                            avatar.textContent = '🐾';
                            avatar.setAttribute('aria-hidden', 'true');
                        }
                        const info = element('div', 'rh-review-info');
                        info.append(
                            element('strong', '', p.name),
                            element(
                                'small',
                                '',
                                [pet?.breed, p.size, pet?.weightKg ? pet.weightKg + ' kg' : '']
                                    .filter(Boolean)
                                    .join(' · ')
                            ),
                            element('small', '', money(p.rate) + ' × ' + q.nights + ' nights')
                        );
                        top.append(avatar, info, element('strong', '', money(p.subtotal)));
                        const details = document.createElement('details');
                        details.append(element('summary', '', 'View care details'));
                        for (const [label, value] of [
                            [
                                'Food arrangement',
                                p.food === 'own'
                                    ? 'Customer-provided food'
                                    : 'Arrangement requested'
                            ],
                            ['Food type', p.diet],
                            ['Diet details', p.dietDetails],
                            ['Meals per day', p.frequency],
                            ['Portion', p.portion],
                            ['Schedule', p.schedule],
                            ['Feeding notes', p.feeding],
                            [
                                'Health',
                                p.health === 'healthy' ? 'No known health concerns' : p.health
                            ],
                            ['Health details', p.healthDetails],
                            ['Special care', p.care]
                        ])
                            if (value) details.append(row(label, value));
                        card.append(top, details);
                        reservationColumn.append(card);
                    }
                    const payment = element('section', 'rh-review-panel');
                    payment.append(
                        element('h3', '', 'Payment summary'),
                        row('Estimated accommodation total', money(q.total)),
                        row('Proposed 50% down payment', money(q.downPayment)),
                        row('Remaining balance', money(q.remaining)),
                        element(
                            'small',
                            '',
                            'Additional services are not included. Rates and cage suitability are provisional.'
                        )
                    );
                    financialColumn.append(
                        payment,
                        element(
                            'p',
                            'portal-help',
                            'Test mode: a temporary hold is not a confirmed booking. No real payment is collected.'
                        )
                    );
                    financialColumn.append(
                        element('h3', '', 'Cancellation and refund policy'),
                        element(
                            'p',
                            'portal-help',
                            'Confirmed test reservations may be cancelled at least 24 hours before check-in with a simulated refund. A reason is required. Unpaid holds can be released before check-in.'
                        ),
                        element(
                            'p',
                            'portal-help',
                            'For late cancellations or no-shows confirmed by staff at least 15 minutes after the scheduled start, the 50% test deposit is retained. Additional test balance payments are simulated as refunded. No real money is collected or refunded.'
                        )
                    );
                    const agreement = document.createElement('input');
                    agreement.type = 'checkbox';
                    const label = element('label', 'rh-care-check');
                    label.append(
                        agreement,
                        element(
                            'span',
                            '',
                            'I agree to the cancellation policy and temporary 30-minute test hold. No real booking or payment is made.'
                        )
                    );
                    const hold = element('button', 'rh2-review', 'Continue to Payment');
                    hold.type = 'button';
                    hold.disabled = true;
                    agreement.onchange = () => (hold.disabled = !agreement.checked);
                    const status = element('p', 'portal-help');
                    status.setAttribute('role', 'status');
                    const payload = {
                        date,
                        checkout: hotelRangeEnd(),
                        time,
                        pets: inputs.map(carePayload),
                        developmentTest: true,
                        agreement: true
                    };
                    hold.onclick = () => {
                        const panel = element('div', 'rh-review-content rh-review-columns');
                        const paymentSummaryColumn = element(
                            'section',
                            'rh-review-panel rh-review-column'
                        );
                        const paymentMethodColumn = element('div', 'rh-review-column');
                        panel.append(paymentSummaryColumn, paymentMethodColumn);
                        const method = document.createElement('select');
                        for (const [v, l] of [
                            ['cash', 'Cash - pay at store'],
                            ['gcash', 'GCash'],
                            ['qrph', 'QR Ph']
                        ]) {
                            const o = document.createElement('option');
                            o.value = v;
                            o.textContent = l;
                            method.append(o);
                        }
                        method.setAttribute('aria-label', 'Payment method');
                        const ref = document.createElement('input');
                        ref.placeholder = 'TEST-12345';
                        ref.setAttribute('aria-label', 'Fictional transaction reference');
                        const file = document.createElement('input');
                        file.type = 'file';
                        file.accept = 'image/jpeg,image/png';
                        file.setAttribute('aria-label', 'Test proof image');
                        const online = element('div', 'rh-review-panel');
                        const qrPreview = element('div', 'rems-demo-qr-slot');
                        online.append(
                            qrPreview,
                            element(
                                'p',
                                '',
                                'Use fictional references and sample images only. Do not transfer money.'
                            ),
                            element('label', '', 'Transaction reference'),
                            ref,
                            element('label', '', 'Test proof (JPG or PNG, max 5 MB)'),
                            file
                        );
                        const msg = element('p', 'portal-help');
                        msg.setAttribute('role', 'status');
                        const submit = element('button', 'rh2-review', 'Reserve in Test Mode');
                        submit.type = 'button';
                        const backPay = element('button', 'rh-review-back', 'Back');
                        backPay.type = 'button';
                        const sync = () => {
                            online.hidden = method.value === 'cash';
                            submit.textContent = online.hidden
                                ? 'Reserve in Test Mode'
                                : 'Submit Test Proof';
                            qrPreview.replaceChildren();
                            if (!online.hidden)
                                qrPreview.append(remsPaymentQrPreview(method.value));
                        };
                        method.onchange = sync;
                        sync();
                        paymentSummaryColumn.append(
                            element('h3', '', 'Payment summary'),
                            row('Accommodation total', money(q.total)),
                            row('Required down payment (50%)', money(q.downPayment)),
                            row('Remaining balance', money(q.remaining)),
                            element(
                                'p',
                                'portal-help',
                                'TEST MODE ONLY. Do not send money. Hold expires within 30 minutes.'
                            )
                        );

                        paymentMethodColumn.append(
                            element('label', '', 'Payment method'),
                            method,
                            online,
                            msg
                        );
                        enhanceCareSelect(method, 'Payment method');
                        const payTrigger = careControls.get(method).trigger;
                        const payFooter = element('div', 'rh-review-footer');
                        payFooter.append(backPay, submit);
                        backPay.onclick = () => {
                            form.replaceChildren(heading, output, footer);
                            dialog.scrollTop = 0;
                        };
                        form.replaceChildren(
                            element('h2', '', 'Reservation Payment'),
                            panel,
                            payFooter
                        );
                        dialog.scrollTop = 0;
                        submit.onclick = async () => {
                            if (saving) return;
                            saving = true;
                            submit.disabled = true;
                            backPay.disabled = true;
                            method.disabled = true;
                            payTrigger.disabled = true;
                            closeCareMenus();
                            ref.disabled = true;
                            file.disabled = true;
                            try {
                                const payment = { ...payload, paymentMethod: method.value };
                                if (method.value !== 'cash') {
                                    payment.transactionReference = ref.value.trim().toUpperCase();
                                    if (
                                        !/^TEST-[A-Z0-9-]{4,64}$/.test(payment.transactionReference)
                                    )
                                        throw new Error('Enter a fictional TEST- reference.');
                                    const f = file.files[0];
                                    if (
                                        !f ||
                                        f.size > 5242880 ||
                                        !['image/jpeg', 'image/png'].includes(f.type)
                                    )
                                        throw new Error(
                                            'Choose a JPG or PNG sample image up to 5 MB.'
                                        );
                                    payment.paymentProof = await new Promise((resolve, reject) => {
                                        const reader = new FileReader();
                                        reader.onload = () => resolve(reader.result);
                                        reader.onerror = () =>
                                            reject(new Error('Cannot read sample image.'));
                                        reader.readAsDataURL(f);
                                    });
                                }
                                const result = await request('customer_hotel_hold', {
                                    quotation: payment
                                });
                                const r = result.reservation;
                                if (result.portal) acceptPortal(result.portal);
                                remsSelectActivityFilters('Pending Payment', 'Pet Hotel');
                                form.classList.remove('rh-review-form');
                                close.classList.remove('rh-review-back');
                                close.textContent = 'Close';
                                close.onclick = () => dialog.close();
                                form.replaceChildren(
                                    element('h2', '', 'Test Reservation Created'),
                                    element('p', '', 'Reference: ' + r.id),
                                    element('p', '', 'Status: ' + r.status),
                                    element(
                                        'p',
                                        '',
                                        'Expires: ' +
                                            new Intl.DateTimeFormat('en-PH', {
                                                dateStyle: 'medium',
                                                timeStyle: 'short',
                                                timeZone: 'Asia/Manila'
                                            }).format(new Date(r.expiresAt))
                                    ),
                                    element(
                                        'p',
                                        'portal-help',
                                        'No real booking or payment. This test hold releases at expiry.'
                                    ),
                                    portalButton(
                                        'View in My Activity',
                                        () => {
                                            dialog.close();
                                            remsSelectActivityFilters(
                                                'Pending Payment',
                                                'Pet Hotel'
                                            );
                                            showPortalPage('history');
                                            refreshPortal();
                                        },
                                        'rh2-review'
                                    ),
                                    close
                                );
                            } catch (err) {
                                msg.textContent = err.message;
                            } finally {
                                saving = false;
                                submit.disabled = false;
                                backPay.disabled = false;
                                method.disabled = false;
                                payTrigger.disabled = false;
                                ref.disabled = false;
                                file.disabled = false;
                            }
                        };
                    };
                    const heading = element('h2', '', 'Review Reservation');
                    const footer = element('div', 'rh-review-footer');
                    close.textContent = 'Back';
                    close.classList.add('rh-review-back');
                    close.onclick = () => {
                        form.classList.remove('rh-review-form');
                        form.replaceChildren(
                            element('h2', '', 'Pet Hotel Care Details'),
                            progress,
                            ...cards,
                            notice,
                            back,
                            next,
                            close
                        );
                        close.classList.remove('rh-review-back');
                        close.onclick = () => dialog.close();
                        showStep();
                    };
                    footer.append(label, status, close, hold);
                    form.classList.add('rh-review-form');
                    form.replaceChildren(heading, output, footer);
                    dialog.scrollTop = 0;
                } catch (err) {
                    notice.textContent = err.message;
                } finally {
                    next.disabled = false;
                }
            });
            dialog.showModal();
        },
        'rh2-review'
    );
    function estimate() {
        const names = selected(),
            pets = names.map((n) => data.pets.find((p) => p.name === n));
        const nights =
            date && hotelRangeEnd()
                ? Math.round(
                      (portalDateObject(hotelRangeEnd()) - portalDateObject(date)) / 86400000
                  )
                : 0;
        const valid =
            names.length > 0 &&
            new Set(names).size === names.length &&
            pets.every((p) => p && ['Dog', 'Cat'].includes(p.species) && rates[p.size]);
        const days = (data.hotelDays || []).filter(
            (d) => d.date >= date && d.date < hotelRangeEnd()
        );
        const available =
            nights > 0 &&
            hotelNightsAvailable(
                data.hotelDays || [],
                date,
                hotelRangeEnd(),
                data.hotelMaxCheckoutDate,
                10
            ) &&
            days.every((d) => d.remaining >= names.length);
        const total =
            valid && nights > 0 ? pets.reduce((n, p) => n + rates[p.size] * nights, 0) : 0;
        const fmt = (d) => (d ? dayFormat.format(portalDateObject(d)) : 'Select date');
        const arrival = time
            ? time.replace(
                  /^(\d{2}):(\d{2})$/,
                  (_, h, m) => (Number(h) % 12 || 12) + ':' + m + (Number(h) >= 12 ? ' PM' : ' AM')
              )
            : 'Select time';
        const dates = element('div', 'rh4-dates');
        for (const [title, value, detail] of [
            ['Check-in', fmt(date), arrival],
            ['Check-out', fmt(hotelRangeEnd()), '']
        ]) {
            const tile = element('div', 'rh4-date');
            tile.append(
                element('span', '', title),
                element('strong', '', value),
                element('small', '', detail)
            );
            dates.append(tile);
        }
        summary.replaceChildren(
            element('h3', '', 'Your stay summary'),
            dates,
            element(
                'p',
                'rh4-duration',
                Math.max(0, nights) + ' night(s) / ' + names.length + ' pet(s)'
            ),
            element('h4', '', 'Accommodation charges')
        );
        const charges = element('div', 'rh5-charges');
        summary.append(charges);
        for (const p of pets)
            if (p) {
                const charge = row(
                    p.name,
                    rates[p.size] && nights > 0 ? money(rates[p.size] * nights) : '--'
                );
                charge.firstChild.append(
                    element(
                        'small',
                        'rh4-rate',
                        p.size +
                            ' / ' +
                            (rates[p.size]
                                ? money(rates[p.size]) + ' x ' + Math.max(0, nights) + ' nights'
                                : 'Assessment required')
                    )
                );
                charges.append(charge);
            }
        summary.append(
            element('hr'),
            row('Estimated total', valid && nights > 0 ? money(total) : '--'),
            row('50% down payment', valid && nights > 0 ? money(total / 2) : '--'),
            row('Remaining balance', valid && nights > 0 ? money(total / 2) : '--'),
            element(
                'p',
                'portal-help',
                !valid
                    ? 'Select distinct eligible dogs or cats.'
                    : !available
                      ? 'Select dates with enough nightly capacity.'
                      : 'Estimated availability: ' +
                        Math.min(...days.map((d) => d.remaining)) +
                        ' accommodations across your stay. Subject to confirmation.'
            )
        );
        review.disabled =
            !valid ||
            !available ||
            !time ||
            saving ||
            !data.ready ||
            data.pausedModules.includes('booking');
        const p0 = data.pets.find((p) => p.name === primary.value);
        firstHeading.textContent = p0
            ? p0.name +
              ' / ' +
              p0.size +
              ' / ' +
              (eligible(p0) ? money(rates[p0.size]) + ' per night' : 'Assessment required')
            : 'Choose your pet';
        firstInfo.textContent = p0
            ? [p0.species, p0.breed, p0.weightKg ? p0.weightKg + ' kg' : '', p0.size]
                  .filter(Boolean)
                  .join(' / ')
            : '';
        count.textContent = names.length + ' pet(s) selected';
        firstRemove.hidden = !primary.value;
        syncChoices();
        for (const [s, d] of dropdowns) {
            d.sync();
            if (s !== primary) {
            }
        }
    }
    const add = portalButton(
        '+ Add Another Pet',
        () => {
            if (extra.children.length >= 10) return;
            const card = element('div', 'rh2-pet');
            for (const c of extra.querySelectorAll('details')) c.open = false;
            card.open = true;
            const heading = element('div', 'rh5-unused', 'Select another pet');
            const body = element('div', 'rh2-pet-body');
            const s = document.createElement('select');
            s.add(new Option('Choose your pet', ''));
            for (const p of data.pets) s.add(new Option(p.name, p.name));
            const remove = trash(() => {
                dropdowns.delete(s);
                card.remove();
                estimate();
            });
            body.append(s, remove);
            card.append(heading, body);
            extra.append(card);
            dropdown(s);
            s.addEventListener('change', estimate);
            estimate();
        },
        'rh2-add'
    );
    extra.append(first);
    panel.append(
        title,
        element('p', 'portal-help rh6-description', 'Standard accommodation / One pet per cage'),
        extra,
        add,
        summary,
        review,
        element(
            'p',
            'portal-help',
            'Development estimate only. Rates and cage suitability require approval.'
        )
    );
    fields.append(panel);
    const movable = [
        fields.querySelector('.hotel-range-summary'),
        getPortal('#hotel-range-reset'),
        fields.querySelector('.portal-stay-summary')
    ].filter(Boolean);
    const anchors = movable.map((n) => {
        const a = document.createComment('hotel schedule origin');
        n.before(a);
        return a;
    });
    function layout() {
        const hotel = isHotelBooking();
        panel.hidden = !hotel;
        schedule.hidden = !hotel;
        mainDrop.hidden = !hotel;
        mainControl.button.hidden = !hotel;
        primary.classList.toggle('rg-native-select', hotel);
        primary.tabIndex = hotel ? -1 : 0;
        label.classList.toggle('rh2-primary', hotel);
        if (reminder) reminder.classList.toggle('rh3-hide-reminder', hotel);
        if (hotel) {
            for (const n of movable) schedule.append(n);
            firstBody.prepend(mainDrop);
            getPortal('#booking-pet-details').classList.add('rh4-hide');
            schedule.insertBefore(selectedDate, hotelReminder);
            schedule.insertBefore(slots, hotelReminder);
            selectedDate.textContent = date
                ? dayFormat.format(portalDateObject(date))
                : 'Select a check-in date';
            for (const b of slots.querySelectorAll('button')) {
                const m = b.textContent.match(/^(\d{1,2}):(\d{2})$/);
                if (m)
                    b.textContent =
                        (Number(m[1]) % 12 || 12) +
                        ':' +
                        m[2] +
                        (Number(m[1]) >= 12 ? ' PM' : ' AM');
            }
            getPortal('#portal-book').disabled = true;
            getPortal('#portal-book').hidden = true;
            estimate();
        } else {
            movable.forEach((n, i) => anchors[i].after(n));
            origin.after(mainDrop);
            getPortal('#booking-pet-details').classList.remove('rh4-hide');
            for (const o of primary.options) {
                o.disabled = false;
                o.hidden = false;
            }
            mainControl.close();
            getPortal('#portal-book').hidden = false;
        }
    }
    updateBookingSubmit = function () {
        previous();
        layout();
    };
    renderBookingPets = function () {
        previousPets();
        mainControl.sync();
    };
    bookingForm.addEventListener('change', () => {
        if (isHotelBooking()) estimate();
    });
    updateBookingSubmit();
})();

/* REMS_HOTEL_REVIEW_V1 */
(() => {
    const st = document.createElement('style');
    st.textContent = `
.rh-care-v2 .rh-review-form{display:flex!important;flex-direction:column;gap:12px!important;max-height:76vh;min-height:0;overflow:hidden}
.rh-care-v2 .rh-review-form h2,.rh-care-v2 .rh-review-form h3,.rh-care-v2 .rh-review-form p{margin:0!important}
.rh-care-v2 .rh-review-content{display:grid;gap:10px;overflow-y:auto;min-height:0;padding:0 4px 4px 0;scrollbar-width:thin}
.rh-care-v2 .rh-review-panel,.rh-care-v2 .rh-review-pet{display:grid;gap:8px;padding:12px;border:1px solid #e0d7c9;border-radius:8px;background:#f5f0e5}
.rh-care-v2 .rh-review-pet{background:#fffdf9}.rh-care-v2 .rh-review-dates{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.rh-care-v2 .rh-review-date{display:grid;gap:3px;padding:8px;background:#fffdf9;border:1px solid #e0d7c9;border-radius:6px}
.rh-care-v2 .rh-review-pet-top{display:flex;align-items:center;gap:8px}.rh-care-v2 .rh-review-info{display:grid;gap:3px;flex:1;min-width:0}.rh-care-v2 .rh-review-content small{color:#79695b}.rh-care-v2 .rh-review-pet details{font-size:.9em;overflow-wrap:anywhere}.rh-care-v2 .rh-review-pet summary{cursor:pointer;color:#914521}.rh-care-v2 .rh-review-footer{display:grid;grid-template-columns:1fr 1fr;gap:8px;flex:none}.rh-care-v2 .rh-review-footer label,.rh-care-v2 .rh-review-footer p{grid-column:1/-1}.rh-care-v2 .rh-review-footer p:empty{display:none}.rh-care-v2 .rh-review-footer button{margin:0!important;width:100%;min-height:40px}.rh-care-v2 .rh-review-back{background:#fffdf9!important;color:#49372c!important;border:1px solid #ded2bf!important}
`;
    document.head.append(st);
})();

/* REMS_HOTEL_EDITABLE_FEEDING_V1 */
(() => {
    const st = document.createElement('style');
    st.textContent = `
.rh-care-v2 .rh-care-editable-line{display:flex;align-items:stretch;gap:4px;min-width:0}
.rh-care-v2 .rh-care-editable-line input{flex:1;min-width:0;width:0!important;margin:0!important}
.rh-care-v2 .rh-care-editable-line .rh-care-edit-toggle{width:38px!important;flex:0 0 38px;justify-content:center;padding:8px!important}
.rh-care-v2 .rh-care-trigger:disabled{opacity:.6;cursor:not-allowed}
`;
    document.head.append(st);
})();

/* REMS_HOTEL_ACTIVITY_V1 — uses the existing My Activity palette and scrollable list. */
(() => {
    const st = document.createElement('style');
    st.textContent = `
#portal-history .ra-hotel-reservation{display:grid;gap:10px}
#portal-history .ra-hotel-owner{display:grid;gap:2px}
#portal-history .ra-hotel-owner small,#portal-history .ra-hotel-date small,#portal-history .ra-hotel-line small{display:block;color:#79695b;font-size:.76rem}
#portal-history .ra-hotel-owner b{font-size:1.04rem;color:#49372c}
#portal-history .ra-hotel-ref{margin:0;font-size:.79rem}
#portal-history .ra-hotel-dates{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
#portal-history .ra-hotel-date{display:grid;gap:4px;padding:9px;background:#faf6ef;border:1px solid #e8ded0;border-radius:8px;font-size:.82rem;min-width:0}
#portal-history .ra-hotel-date b{font-size:.85rem;line-height:1.35}
#portal-history .ra-hotel-pets{display:grid;gap:0;border-top:1px solid #e8ded0;border-bottom:1px solid #e8ded0}
#portal-history .ra-hotel-line{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:8px 0;font-size:.83rem}
#portal-history .ra-hotel-line>div{min-width:0}
#portal-history .ra-hotel-line>b{flex-shrink:0;text-align:right;max-width:55%;overflow-wrap:anywhere}
#portal-history .ra-hotel-pets .ra-hotel-line+.ra-hotel-line{border-top:1px solid #eee7dc}
#portal-history .ra-hotel-total{padding:0;font-weight:600;color:#49372c}
#portal-history .ra-hotel-reservation details{margin:0}
#portal-history .ra-hotel-care{border-top:1px solid #e5d9c8;padding-top:8px;margin-top:8px}
#portal-history .ra-hotel-care h4{font-size:.86rem;margin:0 0 5px}
#portal-history .ra-hotel-clock{background:#faedcf;color:#815317;padding:7px 9px;border-radius:7px;margin:0;font-weight:600}
#portal-history .ra-hotel-cancel{justify-self:start;margin:0}
@media(max-width:420px){#portal-history .ra-hotel-dates{grid-template-columns:minmax(0,1fr)}}
`;
    document.head.append(st);
})();

// PawREM - non-payment demo QR previews
function remsPaymentQrPreview(method) {
    const demoImages = {
        gcash: 'iVBORw0KGgoAAAANSUhEUgAAAJQAAACUAQAAAABdRz15AAABFElEQVR42u2WMZJlIQwD21s/Fzfg/sfiBvIJNAGzyW5NZMIhgXLg4qkl/Cr8u/oP/6/f2o+1qlpV1X2P435KiLRhKRne7wOUqJRoKL3RwCuH7bl+n7vprM4LHh8grMJ7eRGGPCoU6G80QB7lgyRJHEf+Pg95rEWpaNZq1tx/h85iiwDHs34kCIIxMdHse0lkBSQZ2RrrB72sA0vNnufjSKahQzgv8nFWax8atBjzsGzsRAFnzANF4AuaOd/EiRU5tub9IFhgEunF/RQ7uk58oB8iMgR44OfEKSNQxIP8grhExAP9lOg+fsrYf9/zjUNDFxu/mEdsXLFa68l8K6vVm0ZjHtd4F4ef+A/diDzgW7//k6PaFwU92UHh0llOAAAAAElFTkSuQmCC',
        qrph: 'iVBORw0KGgoAAAANSUhEUgAAAJQAAACUAQAAAABdRz15AAABB0lEQVR42u2WsY1lMQwDR4ef0x38/sv6HdAVzAZvccHdZna4igQFAsGhIY/8W/sP/9fv7OfZCwbCppCB9GgfGo0xfrc91TyL+Qx7FrPueODKh/SKfwA7LFl3GFkWn6wWe7hvfPh+y4R0H/JVNTV92p7mJSI0WJPjfW2bxJjaC/pooBSL5/oQaRKb9vx9BFfWByab92FeUJsKwXisD01Im7bxBl9CLRrhAl+E+CyGQ30v6EYIq3d4EIOlaC74Z2KaaBpv+JdYQOBCXlTxyV9u8H2y3Jhwwb/HuKrxOH8vYAKdwh7e9MY9YsjY7Kwr93LVnf1ea87z/Dd4CfUS37bhAt/5/U8ezb4A6kf4nmnkghAAAAAASUVORK5CYII='
    };

    const card = document.createElement('div');
    card.className = 'rems-demo-qr-card';

    const heading = document.createElement('strong');
    heading.textContent = method === 'gcash' ? 'GCash Demo QR' : 'QR Ph Demo QR';

    const image = document.createElement('img');
    image.className = 'rems-demo-qr-image';
    image.alt = heading.textContent;
    image.src = 'data:image/png;base64,' + demoImages[method];

    const warning = document.createElement('small');
    warning.textContent = 'DEMO ONLY - Do not send money.';

    card.append(heading, image, warning);

    const privatePreview =
        ['localhost', '127.0.0.1'].includes(location.hostname) &&
        location.port === '8081' &&
        new URLSearchParams(location.search).get('privateQr') === '1';

    if (privatePreview) {
        fetch('assets/local-demo-payment/previews.json', {
            cache: 'no-store'
        })
            .then((response) => (response.ok ? response.json() : null))
            .then((previews) => {
                const filename = previews?.[method];

                const allowed = ['png', 'jpg', 'jpeg', 'webp'].map(
                    (extension) => method + '.' + extension
                );

                if (!allowed.includes(filename)) return;

                image.addEventListener(
                    'error',
                    () => {
                        image.src = 'data:image/png;base64,' + demoImages[method];
                        heading.textContent =
                            method === 'gcash' ? 'GCash Demo QR' : 'QR Ph Demo QR';
                        warning.textContent = 'DEMO ONLY - Do not send money.';
                    },
                    { once: true }
                );

                image.src = 'assets/local-demo-payment/' + filename;
                heading.textContent =
                    method === 'gcash' ? 'GCash Private Preview' : 'QR Ph Private Preview';
                warning.textContent =
                    'Personal QR - not an official shop merchant QR. DO NOT SEND MONEY.';
            })
            .catch(() => {});
    }

    return card;
}

// REMS - spacious booking pet dropdowns for grooming and hotel.
(() => {
    function initBookingDropdowns() {
        const root = document.querySelector('#portal-booking');
        if (!root) return;

        let queued = false;

        function positionMenus() {
            queued = false;

            for (const wrapper of root.querySelectorAll('.rg-dropdown')) {
                const trigger = wrapper.querySelector('.rg-dropdown-button');
                const menu = wrapper.querySelector('.rg-dropdown-list');

                if (!trigger || !menu) continue;

                wrapper.classList.add('rems-booking-dropdown');
                menu.classList.add('rems-booking-popup');

                trigger.classList.toggle(
                    'rems-pet-required',
                    /^(choose|select)\s+(your\s+|a\s+)?pet\b/i.test(trigger.textContent.trim())
                );

                if (menu.hidden || !trigger.getClientRects().length) {
                    delete menu.dataset.remsPlaced;
                    if (menu.hasAttribute('popover')) {
                        if (typeof menu.hidePopover === 'function') {
                            try {
                                menu.hidePopover();
                            } catch (_) {}
                        }
                        menu.removeAttribute('popover');
                    }
                    continue;
                }

                let rect = trigger.getBoundingClientRect();

                if (!menu.dataset.remsPlaced) {
                    menu.dataset.remsPlaced = '1';

                    if (innerHeight - rect.bottom < 160) {
                        trigger.scrollIntoView({
                            block: 'center',
                            inline: 'nearest',
                            behavior: 'instant'
                        });

                        rect = trigger.getBoundingClientRect();
                    }
                }

                if (rect.bottom <= 0 || rect.top >= innerHeight) {
                    menu.hidden = true;
                    trigger.setAttribute('aria-expanded', 'false');
                    continue;
                }

                const below = innerHeight - rect.bottom - 12;
                const above = rect.top - 12;

                // Prefer downward placement. Flip only if the screen cannot fit it.
                const openAbove = below < 100 && above > below;
                const maxHeight = Math.max(60, Math.min(260, openAbove ? above : below));

                const width = Math.min(Math.max(rect.width, 235), innerWidth - 24);

                const left = Math.max(12, Math.min(rect.left, innerWidth - width - 12));

                menu.style.setProperty('width', width + 'px', 'important');
                menu.style.setProperty('left', left + 'px', 'important');
                menu.style.setProperty('max-height', maxHeight + 'px', 'important');

                menu.style.setProperty(
                    'top',
                    openAbove ? 'auto' : rect.bottom + 6 + 'px',
                    'important'
                );

                menu.style.setProperty(
                    'bottom',
                    openAbove ? innerHeight - rect.top + 6 + 'px' : 'auto',
                    'important'
                );

                // Keep the dropdown outside clipped scrolling containers.
                if (typeof menu.showPopover === 'function' && !menu.hasAttribute('popover')) {
                    menu.setAttribute('popover', 'manual');

                    try {
                        menu.showPopover();
                    } catch (_) {
                        menu.removeAttribute('popover');
                    }
                }
            }

            for (const button of root.querySelectorAll('button')) {
                if (
                    /add another pet|review booking|review estimated stay|change pet|view grooming price list|clear dates/i.test(
                        button.textContent.trim()
                    )
                ) {
                    button.classList.add('rems-booking-visible-action');
                }
            }
        }

        function schedule() {
            if (queued) return;
            queued = true;
            requestAnimationFrame(positionMenus);
        }

        const observer = new MutationObserver(schedule);

        observer.observe(root, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ['hidden', 'aria-expanded']
        });

        root.addEventListener('click', schedule);
        window.addEventListener('resize', schedule);
        window.addEventListener('scroll', schedule, true);

        schedule();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initBookingDropdowns);
    } else {
        initBookingDropdowns();
    }
})();

// REMS - two-column grooming review and payment layouts.
(() => {
    function directChild(parent, child) {
        while (child && child.parentElement !== parent) {
            child = child.parentElement;
        }
        return child;
    }

    function createColumns(parent, leftNodes, rightNodes) {
        if (!leftNodes.length || !rightNodes.length) return false;

        const all = [...leftNodes, ...rightNodes];

        if (all.some((node) => !node || node.parentElement !== parent)) {
            return false;
        }

        const grid = document.createElement('div');
        grid.className = 'rems-grooming-columns';

        const left = document.createElement('div');
        left.className = 'rems-grooming-column';

        const right = document.createElement('div');
        right.className = 'rems-grooming-column';

        parent.insertBefore(grid, leftNodes[0]);
        left.append(...leftNodes);
        right.append(...rightNodes);
        grid.append(left, right);

        return true;
    }

    function arrangeReview() {
        const agreement = document.querySelector('.rg-review-agreement');
        const dialog = agreement?.closest('dialog');

        if (!dialog?.open || dialog.querySelector('.rems-grooming-columns')) return;

        const paymentHeading = [...dialog.querySelectorAll('h3,h4')].find(
            (h) => h.textContent.trim().toLowerCase() === 'payment summary'
        );

        if (!paymentHeading) return;

        const parent = agreement.parentElement;
        const summary = directChild(parent, paymentHeading);
        const header = directChild(parent, dialog.querySelector('h2'));

        const children = [...parent.children];
        const start = header ? children.indexOf(header) + 1 : 0;
        const split = children.indexOf(summary);
        const end = children.indexOf(agreement);

        if (split <= start || end < split) return;

        const left = children.slice(start, split);
        const right = children.slice(split, end + 1);

        if (createColumns(parent, left, right)) {
            dialog.classList.add('rems-grooming-wide-dialog');
        }
    }

    function arrangePayment() {
        const dialog = document.getElementById('rems-grooming-payment');

        if (!dialog?.open || dialog.querySelector('.rems-grooming-columns')) return;

        const summary = dialog.querySelector('.rgp-summary');
        const methods = dialog.querySelector('.rgp-methods');
        const instructions = dialog.querySelector('.rgp-instructions');
        const warning = dialog.querySelector('.rgp-warning');

        const heading = [...dialog.querySelectorAll('h3')].find(
            (h) => h.textContent.trim().toLowerCase() === 'payment method'
        );

        if (!summary || !methods || !instructions || !warning || !heading) return;

        if (
            createColumns(
                summary.parentElement,
                [summary, warning],
                [heading, methods, instructions]
            )
        ) {
            dialog.classList.add('rems-grooming-wide-dialog');
        }
    }

    let queued = false;

    function schedule() {
        if (queued) return;
        queued = true;

        requestAnimationFrame(() => {
            queued = false;
            arrangeReview();
            arrangePayment();
        });
    }

    const observer = new MutationObserver(schedule);

    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open']
    });

    schedule();
})();

// REMS - two-column grooming review and payment layouts.
(() => {
    function directChild(parent, child) {
        while (child && child.parentElement !== parent) {
            child = child.parentElement;
        }
        return child;
    }

    function createColumns(parent, leftNodes, rightNodes) {
        if (!leftNodes.length || !rightNodes.length) return false;

        const all = [...leftNodes, ...rightNodes];

        if (all.some((node) => !node || node.parentElement !== parent)) {
            return false;
        }

        const grid = document.createElement('div');
        grid.className = 'rems-grooming-columns';

        const left = document.createElement('div');
        left.className = 'rems-grooming-column';

        const right = document.createElement('div');
        right.className = 'rems-grooming-column';

        parent.insertBefore(grid, leftNodes[0]);
        left.append(...leftNodes);
        right.append(...rightNodes);
        grid.append(left, right);

        return true;
    }

    function arrangeReview() {
        const agreement = document.querySelector('.rg-review-agreement');
        const dialog = agreement?.closest('dialog');

        if (!dialog?.open || dialog.querySelector('.rems-grooming-columns')) return;

        const paymentHeading = [...dialog.querySelectorAll('h3,h4')].find(
            (h) => h.textContent.trim().toLowerCase() === 'payment summary'
        );

        if (!paymentHeading) return;

        const parent = agreement.parentElement;
        const summary = directChild(parent, paymentHeading);
        const header = directChild(parent, dialog.querySelector('h2'));

        const children = [...parent.children];
        const start = header ? children.indexOf(header) + 1 : 0;
        const split = children.indexOf(summary);
        const end = children.indexOf(agreement);

        if (split <= start || end < split) return;

        const left = children.slice(start, split);
        const right = children.slice(split, end + 1);

        if (createColumns(parent, left, right)) {
            dialog.classList.add('rems-grooming-wide-dialog');
        }
    }

    function arrangePayment() {
        const dialog = document.getElementById('rems-grooming-payment');

        if (!dialog?.open || dialog.querySelector('.rems-grooming-columns')) return;

        const summary = dialog.querySelector('.rgp-summary');
        const methods = dialog.querySelector('.rgp-methods');
        const instructions = dialog.querySelector('.rgp-instructions');
        const warning = dialog.querySelector('.rgp-warning');

        const heading = [...dialog.querySelectorAll('h3')].find(
            (h) => h.textContent.trim().toLowerCase() === 'payment method'
        );

        if (!summary || !methods || !instructions || !warning || !heading) return;

        if (
            createColumns(
                summary.parentElement,
                [summary, warning],
                [heading, methods, instructions]
            )
        ) {
            dialog.classList.add('rems-grooming-wide-dialog');
        }
    }

    let queued = false;

    function schedule() {
        if (queued) return;
        queued = true;

        requestAnimationFrame(() => {
            queued = false;
            arrangeReview();
            arrangePayment();
        });
    }

    const observer = new MutationObserver(schedule);

    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open']
    });

    schedule();
})();

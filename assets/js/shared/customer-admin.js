/* Role-specific customer management. Admins see customer accounts, and staff process pickup reservations and cancellations. */

const canManagePickup = isStaff && admin.dataset.staffRole === 'cashier';
const customerManagementMessage = retail('#reservation-status');
let customerManagementBusy = false;

// Renders the customer account list on the Administrator’s User Management page.

// Shows the next available action for each active reservation.
// REMS_CASHIER_RESERVATION_PAGINATION_V2
let reservationPage = 1;
const reservationPageSize = 5;

const reservationDateFormatter = new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short'
});

function renderReservations(orders, requestedPage = reservationPage) {
    const orderList = retail('#customer-order-list');
    if (!orderList) return;

    const timestamp = (order) => {
        const date = Date.parse(order.created || '');
        return Number.isFinite(date) ? date : -Infinity;
    };

    const sortedOrders = [...orders].sort((a, b) => {
        const first = timestamp(a);
        const second = timestamp(b);
        return first === second ? 0 : second > first ? 1 : -1;
    });

    const totalPages = Math.max(1, Math.ceil(sortedOrders.length / reservationPageSize));

    reservationPage = Math.max(1, Math.min(requestedPage, totalPages));

    const start = (reservationPage - 1) * reservationPageSize;

    const visibleOrders = sortedOrders.slice(start, start + reservationPageSize);

    orderList.replaceChildren();
    orderList.scrollTop = 0;

    for (const order of visibleOrders) {
        const row = retailNode('div', 'customer-management-row customer-order-row');
        const orderInfo = retailNode('div');
        orderInfo.append(
            retailNode('strong', '', order.id + ' · ' + order.customer),
            retailNode(
                'small',
                '',
                order.items.map((item) => item.quantity + ' × ' + item.name).join(', ')
            )
        );
        row.append(
            orderInfo,
            retailNode('strong', '', pesos(order.total)),
            retailNode('span', 'operation-badge', order.status)
        );
        const created = new Date(order.created || '');

        orderInfo.append(
            retailNode(
                'small',
                'reservation-created',
                Number.isFinite(created.getTime())
                    ? reservationDateFormatter.format(created)
                    : 'Reservation date not recorded'
            )
        );

        const pending = order.status === 'Pending acceptance';
        if (pending || order.status === 'Accepted') {
            const actions = retailNode('div', 'customer-order-actions');
            actions.append(
                pending
                    ? retailButton(
                          'Accept Reservation',
                          () => updateCustomerOrder(order.id, 'Accepted'),
                          'primary'
                      )
                    : retailButton(
                          'Mark Paid & Picked Up',
                          () => updateCustomerOrder(order.id, 'Completed'),
                          'filter'
                      ),
                retailButton(
                    'Cancel Order',
                    () => updateCustomerOrder(order.id, 'Cancelled'),
                    'filter'
                )
            );
            row.append(actions);
        }
        orderList.append(row);
    }
    if (!orders.length) {
        orderList.append(retailNode('p', 'retail-empty', 'No pickup orders yet.'));
    }

    let footer = document.querySelector('#cashier-reservation-footer');

    if (!footer) {
        footer = retailNode('footer', 'cashier-reservation-footer');
        footer.id = 'cashier-reservation-footer';
        orderList.after(footer);
    }

    footer.replaceChildren();

    const count = retailNode(
        'span',
        'reservation-count',
        sortedOrders.length
            ? 'Showing ' +
                  (start + 1) +
                  '-' +
                  Math.min(start + reservationPageSize, sortedOrders.length) +
                  ' of ' +
                  sortedOrders.length +
                  ' reservations'
            : '0 reservations'
    );

    count.setAttribute('aria-live', 'polite');

    const nav = retailNode('nav', 'reservation-pages');
    nav.setAttribute('aria-label', 'Reservation pagination');

    function pageButton(label, page, disabled = false) {
        const button = retailButton(
            String(label),
            () => renderReservations(sortedOrders, page),
            'reservation-page-button'
        );

        button.disabled = disabled;

        if (typeof label === 'number' && page === reservationPage) {
            button.setAttribute('aria-current', 'page');
        }

        nav.append(button);
        return button;
    }

    pageButton('Previous', reservationPage - 1, reservationPage === 1);

    const numbers = [
        ...new Set([1, reservationPage - 1, reservationPage, reservationPage + 1, totalPages])
    ]
        .filter((page) => page >= 1 && page <= totalPages)
        .sort((a, b) => a - b);

    let previous = 0;

    for (const page of numbers) {
        if (page - previous > 1) {
            nav.append(retailNode('span', 'reservation-ellipsis', '...'));
        }

        pageButton(page, page);
        previous = page;
    }

    pageButton('Next', reservationPage + 1, reservationPage === totalPages);

    nav.hidden = totalPages <= 1;

    footer.append(count, nav);
}

// Uses the current role to load administrator account information or the staff pickup queue.
async function refreshCustomerManagement() {
    if (!canManagePickup || !customerManagementMessage || customerManagementBusy) return;
    customerManagementBusy = true;
    customerManagementMessage.textContent = 'Loading reservations…';
    try {
        const result = await shopRequest('customer_order_list');
        renderReservations(result.orders, 1);
        customerManagementMessage.textContent = '';
    } catch (error) {
        customerManagementMessage.textContent = error.message;
    } finally {
        customerManagementBusy = false;
    }
}

// Confirms a pickup action, saves it through the server and refreshes the shared stock and sales state.
async function updateCustomerOrder(id, status) {
    if (!canManagePickup || !customerManagementMessage || customerManagementBusy) return;
    if (
        status === 'Completed' &&
        !window.confirm('Confirm that payment was received and this order was picked up.')
    )
        return;
    if (
        status === 'Cancelled' &&
        !window.confirm('Cancel this order and return the reserved quantity to stock?')
    )
        return;
    customerManagementBusy = true;
    try {
        const result = await shopRequest('customer_order_status', { id, status });
        renderReservations(result.orders);
        customerManagementMessage.textContent = result.notice;
        acceptShop(await shopRequest('shop_read'));
        refreshDashboard();
    } catch (error) {
        customerManagementMessage.textContent = error.message;
    } finally {
        customerManagementBusy = false;
    }
}

if (canManagePickup) {
    retail('#refresh-reservations')?.addEventListener('click', refreshCustomerManagement);

    document.addEventListener('rems:section', (event) => {
        if (event.detail === 'Reservation') {
            refreshCustomerManagement();
        }
    });
}

// REMS_CASHIER_TEST_PAYMENT_V1
// Add test payment controls to the existing Reservation panel only.
if (
    isStaff &&
    admin.dataset.staffRole === 'booking' &&
    ['localhost:8081', '127.0.0.1:8081'].includes(location.host)
) {
    const orderList = document.querySelector('#operations');
    if (orderList) {
        const section = retailNode('section', 'staff-accounts');
        section.hidden = true;
        const heading = retailNode('div', 'staff-accounts-heading');
        heading.append(retailNode('h2', '', 'Grooming & Pet Hotel Payments (Test)'));
        const status = retailNode(
            'p',
            'retail-message',
            'Local simulation only. Do not accept real money.'
        );
        status.setAttribute('role', 'status');
        const list = retailNode('div');
        let busy = false;

        async function paymentRequest(action, payload = {}) {
            const response = await fetch(location.pathname, {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                body: new URLSearchParams({
                    action,
                    csrf: admin.dataset.csrf,
                    payment: JSON.stringify(payload)
                })
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.message || 'Payment request failed.');
            return result;
        }

        const formatCents = (n) => pesos(Number(n) / 100);
        function renderPayments(rows) {
            list.replaceChildren();
            if (!rows.length)
                list.append(retailNode('p', 'retail-empty', 'No pending test payments.'));
            for (const row of rows) {
                const item = retailNode('div', 'customer-management-row customer-order-row');
                const info = retailNode('div');
                info.append(
                    retailNode('strong', '', row.service + ' - ' + row.id),
                    retailNode(
                        'small',
                        '',
                        row.customer +
                            ' | ' +
                            row.date +
                            ' ' +
                            row.time +
                            (row.checkout ? ' to ' + row.checkout : '')
                    ),
                    retailNode(
                        'small',
                        '',
                        'Total: ' +
                            formatCents(row.total) +
                            ' | Deposit: ' +
                            formatCents(row.downPayment) +
                            ' | Balance after deposit: ' +
                            formatCents(row.remaining)
                    ),
                    retailNode(
                        'small',
                        '',
                        row.paymentMethod.toUpperCase() +
                            ' | ' +
                            (row.transactionReference || 'Cash test')
                    )
                );
                const actions = retailNode('div', 'customer-order-actions');
                const proofView = retailNode('div');
                let reviewedHash = null;
                const approve = retailButton('Approve Test', () => decide('approve'), 'primary');
                const reject = retailButton('Reject Test', () => decide('reject'), 'filter');
                if (row.paymentMethod !== 'cash') {
                    approve.disabled = true;
                    const view = retailButton(
                        'View Proof',
                        async () => {
                            if (busy) return;
                            busy = true;
                            view.disabled = true;
                            approve.disabled = true;
                            reviewedHash = null;
                            proofView.replaceChildren();
                            try {
                                const proof = await paymentRequest('cashier_test_payment_proof', {
                                    id: row.id
                                });
                                if (
                                    proof.sha256 !== row.proofHash ||
                                    proof.transactionReference !== row.transactionReference
                                )
                                    throw new Error(
                                        'Submission changed. Refresh the payment list.'
                                    );
                                const image = document.createElement('img');
                                image.alt = 'Submitted test payment proof';
                                image.style.maxWidth = '100%';
                                image.style.maxHeight = '320px';
                                image.addEventListener(
                                    'load',
                                    () => {
                                        reviewedHash = proof.sha256;
                                        approve.disabled = false;
                                    },
                                    { once: true }
                                );
                                image.addEventListener(
                                    'error',
                                    () => {
                                        status.textContent = 'Unable to display the test proof.';
                                    },
                                    { once: true }
                                );
                                proofView.append(image);
                                image.src = proof.imageData;
                            } catch (error) {
                                status.textContent = error.message;
                            } finally {
                                busy = false;
                                view.disabled = false;
                            }
                        },
                        'filter'
                    );
                    view.disabled = !row.hasProof;
                    actions.append(view);
                }
                async function decide(decision) {
                    if (busy) return;
                    if (decision === 'approve' && row.paymentMethod !== 'cash' && !reviewedHash)
                        return;
                    const input = {
                        id: row.id,
                        decision,
                        method: row.paymentMethod,
                        reference: row.transactionReference || null,
                        proofHash: row.proofHash || null
                    };
                    if (decision === 'approve') {
                        const raw = window.prompt(
                            'TEST ONLY: enter the exact simulated deposit in pesos. No real payment.',
                            (row.downPayment / 100).toFixed(2)
                        );
                        if (raw === null) return;
                        if (!/^\d+(?:\.\d{1,2})?$/.test(raw.trim())) {
                            status.textContent = 'Enter a valid test amount.';
                            return;
                        }
                        input.amountCents = Math.round(Number(raw) * 100);
                        if (input.amountCents !== row.downPayment) {
                            status.textContent = 'The amount must match the test deposit.';
                            return;
                        }
                        input.reviewedHash = reviewedHash;
                    } else {
                        const reason = window.prompt('Reason for rejecting this test payment:');
                        if (reason === null) return;
                        if (!reason.trim()) {
                            status.textContent = 'A rejection reason is required.';
                            return;
                        }
                        input.reason = reason.trim();
                    }
                    busy = true;
                    approve.disabled = reject.disabled = true;
                    try {
                        await paymentRequest('cashier_test_payment_decide', input);
                        status.textContent =
                            decision === 'approve'
                                ? 'Test payment approved. No real money recorded.'
                                : 'Test payment rejected.';
                        item.remove();
                    } catch (error) {
                        status.textContent = error.message;
                        approve.disabled = row.paymentMethod !== 'cash' && !reviewedHash;
                        reject.disabled = false;
                    } finally {
                        busy = false;
                        if (decision === 'approve' && !item.isConnected) refreshTestPayments();
                    }
                }
                actions.append(approve, reject);
                item.append(
                    info,
                    retailNode('span', 'operation-badge', row.status),
                    actions,
                    proofView
                );
                list.append(item);
            }
        }
        function renderTestBalances(rows) {
            list.append(retailNode('h3', '', 'Remaining Balance (Test Cash)'));
            if (!rows.length)
                list.append(
                    retailNode('p', 'retail-empty', 'No outstanding verified test balances.')
                );
            for (const row of rows) {
                const item = retailNode('div', 'customer-management-row customer-order-row');
                const info = retailNode('div');
                info.append(
                    retailNode('strong', '', row.service + ' - ' + row.id),
                    retailNode('small', '', row.date + ' | ' + row.status),
                    retailNode(
                        'small',
                        '',
                        'Total: ' +
                            formatCents(row.total) +
                            ' | Test paid: ' +
                            formatCents(row.amountPaid) +
                            ' | Remaining: ' +
                            formatCents(row.remaining)
                    )
                );
                const collect = retailButton(
                    'Record Test Cash Balance',
                    async () => {
                        if (busy) return;
                        const raw = window.prompt(
                            'TEST ONLY: enter the exact remaining cash amount in pesos. No real payment.',
                            (row.remaining / 100).toFixed(2)
                        );
                        if (raw === null) return;
                        if (
                            !/^\d+(?:\.\d{1,2})?$/.test(raw.trim()) ||
                            Math.round(Number(raw) * 100) !== row.remaining
                        ) {
                            status.textContent = 'Enter the exact remaining test balance.';
                            return;
                        }
                        busy = true;
                        collect.disabled = true;
                        try {
                            await paymentRequest('cashier_test_balance_collect', {
                                id: row.id,
                                amountCents: row.remaining
                            });
                            info.append(
                                retailNode(
                                    'small',
                                    '',
                                    'Test balance recorded. Remaining: ' + formatCents(0)
                                )
                            );
                            collect.remove();
                            status.textContent = 'Test balance recorded. No real money collected.';
                        } catch (error) {
                            status.textContent = error.message;
                            collect.disabled = false;
                        } finally {
                            busy = false;
                        }
                    },
                    'primary'
                );
                item.append(info, collect);
                list.append(item);
            }
        }
        async function refreshTestPayments() {
            if (busy) return;
            busy = true;
            status.textContent = 'Loading test payments...';
            try {
                const result = await paymentRequest('cashier_test_payment_list');
                renderPayments(result.payments);
                renderTestBalances(result.balances ?? []);
                status.textContent = 'Local simulation only. Do not accept real money.';
            } catch (error) {
                list.replaceChildren();
                status.textContent = error.message;
            } finally {
                busy = false;
            }
        }
        heading.append(retailButton('Refresh', refreshTestPayments, 'filter'));
        section.append(heading, status, list);
        orderList.append(section);

        function showServicePayments(page) {
            section.hidden = page !== 'Booking';

            if (!section.hidden) {
                refreshTestPayments();
            }
        }

        document.addEventListener('rems:section', (event) => {
            showServicePayments(event.detail);
        });

        showServicePayments(admin.dataset.page);
    }
}

// REMS_ADMIN_PICKUP_OVERVIEW_V1
// Admin can view pickup reservations; only assigned Cashier staff can process them.
if (admin.dataset.role === 'admin') {
    (() => {
        const list = retail('#customer-order-list');
        const message = retail('#reservation-status');
        const refreshButton = retail('#refresh-reservations');
        if (!list || !message || !refreshButton) return;
        let busy = false;
        /* REMS_ADMIN_RESERVATION_PAGINATION_V1 */

        const adminPickupPageSize = 5;

        function renderAdminPickupPage(orders, requestedPage = 1) {
            const totalPages = Math.max(
                1,
                Math.ceil(orders.length / adminPickupPageSize)
            );

            const page = Math.max(
                1,
                Math.min(requestedPage, totalPages)
            );

            const start = (page - 1) * adminPickupPageSize;

            const visibleOrders = orders.slice(
                start,
                start + adminPickupPageSize
            );

list.replaceChildren();
                for (const order of visibleOrders) {
                    const row = retailNode('div', 'customer-management-row customer-order-row');
                    const details = retailNode('div');
                    details.append(
                        retailNode('strong', '', order.id + ' - ' + order.customer),
                        retailNode(
                            'small',
                            '',
                            order.items.map((item) => item.quantity + ' x ' + item.name).join(', ')
                        )
                    );
                    row.append(
                        details,
                        retailNode('strong', '', pesos(order.total)),
                        retailNode('span', 'operation-badge', order.status)
                    );
                    list.append(row);
                }
                if (!visibleOrders.length)
                    list.append(retailNode('p', 'retail-empty', 'No pickup reservations yet.'));

            const footer = retailNode(
                'footer',
                'cashier-reservation-footer'
            );

            footer.id = 'admin-reservation-footer';

/* REMS_ADMIN_PAGINATION_FINAL_V3 */
if (!document.getElementById('admin-pagination-final-style')) {
    const style = document.createElement('style');
    style.id = 'admin-pagination-final-style';

    style.textContent = `
        #admin-reservation-footer {
            display: flex !important;
            justify-content: space-between !important;
            align-items: center !important;
            flex-wrap: wrap;
            gap: 12px;
            padding: 15px 0 3px;
            margin-top: 12px;
            border-top: 1px solid #e5dbd0;
        }

        #admin-reservation-footer > span {
            color: #826e5d;
            font-size: 13px;
        }

        #admin-reservation-footer nav {
            display: flex !important;
            align-items: center;
            justify-content: flex-end;
            flex-wrap: wrap;
            gap: 6px;
        }

        #admin-reservation-footer nav[hidden] {
            display: none !important;
        }

        #admin-reservation-footer button {
            appearance: none !important;
            box-sizing: border-box;
            display: inline-flex !important;
            align-items: center;
            justify-content: center;
            width: 34px !important;
            min-width: 34px !important;
            height: 34px !important;
            padding: 0 !important;
            margin: 0 !important;
            border: 1px solid #e1d5c9 !important;
            border-radius: 8px !important;
            background: #fffdf9 !important;
            color: #583c2d !important;
            font-family: inherit !important;
            font-size: 13px !important;
            font-weight: 500;
            cursor: pointer;
            transition: background .15s, color .15s;
        }

        #admin-reservation-footer button:not(:disabled):hover {
            background: #f4e1d1 !important;
            border-color: #c99273 !important;
        }

        #admin-reservation-footer button[aria-current="page"] {
            background: #b65a32 !important;
            border-color: #b65a32 !important;
            color: #ffffff !important;
            font-weight: 600;
        }

        #admin-reservation-footer button:disabled {
            background: #f8f4ee !important;
            color: #b4a89d !important;
            border-color: #e8dfd6 !important;
            cursor: not-allowed;
            opacity: 1;
        }

        #admin-reservation-footer button:focus-visible {
            outline: 2px solid #b65a32;
            outline-offset: 2px;
        }

        @media (max-width: 650px) {
            #admin-reservation-footer {
                justify-content: center !important;
            }

            #admin-reservation-footer > span {
                width: 100%;
                text-align: center;
            }
        }
    `;

    document.head.append(style);
}

queueMicrotask(() => {
    for (const button of footer.querySelectorAll('button')) {
        const label = button.textContent.trim();

        if (label !== 'Previous' && label !== 'Next') continue;

        button.setAttribute('aria-label', label + ' page');
        button.title = label + ' page';

        const iconPath = label === 'Previous'
            ? 'm15 18-6-6 6-6'
            : 'm9 18 6-6-6-6';

        button.innerHTML =
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
            iconPath + '"/></svg>';
    }
});

            const count = retailNode(
                'span',
                'reservation-count',
                orders.length
                    ? 'Showing ' + (start + 1) + '-' +
                      Math.min(start + adminPickupPageSize, orders.length) +
                      ' of ' + orders.length + ' reservations'
                    : '0 reservations'
            );

            count.setAttribute('aria-live', 'polite');

            const nav = retailNode('nav', 'reservation-pages');

            nav.setAttribute(
                'aria-label',
                'Admin reservation pagination'
            );

            function addPage(label, target, disabled = false) {
                const button = retailButton(
                    String(label),
                    () => renderAdminPickupPage(orders, target),
                    'reservation-page-button'
                );

                button.disabled = disabled;

                if (typeof label === 'number' && target === page) {
                    button.setAttribute('aria-current', 'page');
                }

                nav.append(button);
            }

            addPage('Previous', page - 1, page === 1);

            const pages = [
                ...new Set([
                    1,
                    page - 1,
                    page,
                    page + 1,
                    totalPages
                ])
            ].filter(number =>
                number >= 1 && number <= totalPages
            ).sort((a, b) => a - b);

            let previous = 0;

            if (totalPages <= 7) pages.splice(0, pages.length, ...Array.from({ length: totalPages }, (_, i) => i + 1));
for (const number of pages) {
                if (previous && number - previous > 1) {
                    nav.append(
                        retailNode('span', 'reservation-ellipsis', '...')
                    );
                }

                addPage(number, number);
                previous = number;
            }

            addPage('Next', page + 1, page === totalPages);

            nav.hidden = totalPages <= 1;

            footer.append(count, nav);
            list.append(footer);
        }

async function refreshAdminReservations() {
            if (busy) return;
            busy = true;
            message.textContent = 'Loading reservations...';
            try {
                const result = await shopRequest('admin_pickup_read');
                renderAdminPickupPage(result.orders, 1);
                message.textContent = '';
            } catch (error) {
                list.replaceChildren();
                message.textContent = error.message;
            } finally {
                busy = false;
            }
        }
        refreshButton.addEventListener('click', refreshAdminReservations);
        document.addEventListener('rems:section', (event) => {
            if (event.detail === 'Reservation' && !retail('#reservation-page').hidden)
                refreshAdminReservations();
        });
    })();
}

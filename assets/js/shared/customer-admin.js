/* Role-specific customer management. Admins see customer accounts, and staff process pickup reservations and cancellations. */

const canManagePickup = isStaff && admin.dataset.staffRole === 'cashier';
const customerManagementMessage = retail('#reservation-status');
let customerManagementBusy = false;

// Renders the customer account list on the Administrator’s User Management page.


// Shows the next available action for each active reservation.
function renderReservations(orders) {
    const orderList = retail('#customer-order-list');
    orderList.replaceChildren();
    for (const order of orders) {
        const row = retailNode('div', 'customer-management-row customer-order-row');
        const orderInfo = retailNode('div');
        orderInfo.append(retailNode('strong', '', order.id + ' · ' + order.customer),
            retailNode('small', '', order.items.map(item => item.quantity + ' × ' + item.name).join(', ')));
        row.append(orderInfo, retailNode('strong', '', pesos(order.total)), retailNode('span', 'operation-badge', order.status));
        const pending = order.status === 'Pending acceptance';
        if (pending || order.status === 'Accepted') {
            const actions = retailNode('div', 'customer-order-actions');
            actions.append(
                pending
                    ? retailButton('Accept Reservation', () => updateCustomerOrder(order.id, 'Accepted'), 'primary')
                    : retailButton('Mark Paid & Picked Up', () => updateCustomerOrder(order.id, 'Completed'), 'filter'),
                retailButton('Cancel Order', () => updateCustomerOrder(order.id, 'Cancelled'), 'filter')
            );
            row.append(actions);
        }
        orderList.append(row);
    }
    if (!orders.length) orderList.append(retailNode('p', 'retail-empty', 'No pickup orders yet.'));
}

// Uses the current role to load administrator account information or the staff pickup queue.
async function refreshCustomerManagement() {
    if (!canManagePickup || !customerManagementMessage || customerManagementBusy) return;
    customerManagementBusy = true;
    customerManagementMessage.textContent = 'Loading reservations…';
    try {
        const result = await shopRequest('customer_order_list');
        renderReservations(result.orders);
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
    if (status === 'Completed' && !window.confirm('Confirm that payment was received and this order was picked up.')) return;
    if (status === 'Cancelled' && !window.confirm('Cancel this order and return the reserved quantity to stock?')) return;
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
    retail('#refresh-reservations')?.addEventListener(
        'click', refreshCustomerManagement
    );

    document.addEventListener('rems:section', event => {
        if (event.detail === 'Reservation') {
            refreshCustomerManagement();
        }
    });
}

// REMS_CASHIER_TEST_PAYMENT_V1
// Add test payment controls to the existing Reservation panel only.
if (canManagePickup && ['localhost:8081', '127.0.0.1:8081'].includes(location.host)) {
    const orderList = retail('#customer-order-list');
    if (orderList) {
        const section = retailNode('section', 'staff-accounts');
        const heading = retailNode('div', 'staff-accounts-heading');
        heading.append(retailNode('h2', '', 'Service Payment Verification (Test)'));
        const status = retailNode('p', 'retail-message', 'Local simulation only. Do not accept real money.');
        status.setAttribute('role', 'status');
        const list = retailNode('div');
        let busy = false;

        async function paymentRequest(action, payload = {}) {
            const response = await fetch(location.pathname, {
                method: 'POST', credentials: 'same-origin', cache: 'no-store',
                body: new URLSearchParams({ action, csrf: admin.dataset.csrf, payment: JSON.stringify(payload) })
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.message || 'Payment request failed.');
            return result;
        }

        const formatCents = n => pesos(Number(n) / 100);
        function renderPayments(rows) {
            list.replaceChildren();
            if (!rows.length) list.append(retailNode('p', 'retail-empty', 'No pending test payments.'));
            for (const row of rows) {
                const item = retailNode('div', 'customer-management-row customer-order-row');
                const info = retailNode('div');
                info.append(
                    retailNode('strong', '', row.service + ' - ' + row.id),
                    retailNode('small', '', row.customer + ' | ' + row.date + ' ' + row.time + (row.checkout ? ' to ' + row.checkout : '')),
                    retailNode('small', '', 'Total: ' + formatCents(row.total) + ' | Deposit: ' + formatCents(row.downPayment) + ' | Balance after deposit: ' + formatCents(row.remaining)),
                    retailNode('small', '', row.paymentMethod.toUpperCase() + ' | ' + (row.transactionReference || 'Cash test') )
                );
                const actions = retailNode('div', 'customer-order-actions');
                const proofView = retailNode('div');
                let reviewedHash = null;
                const approve = retailButton('Approve Test', () => decide('approve'), 'primary');
                const reject = retailButton('Reject Test', () => decide('reject'), 'filter');
                if (row.paymentMethod !== 'cash') {
                    approve.disabled = true;
                    const view = retailButton('View Proof', async () => {
                        if (busy) return;
                        busy = true;
                        view.disabled = true;
                        approve.disabled = true;
                        reviewedHash = null;
                        proofView.replaceChildren();
                        try {
                            const proof = await paymentRequest('cashier_test_payment_proof', { id: row.id });
                            if (proof.sha256 !== row.proofHash || proof.transactionReference !== row.transactionReference)
                                throw new Error('Submission changed. Refresh the payment list.');
                            const image = document.createElement('img');
                            image.alt = 'Submitted test payment proof';
                            image.style.maxWidth = '100%';
                            image.style.maxHeight = '320px';
                            image.addEventListener('load', () => {
                                reviewedHash = proof.sha256;
                                approve.disabled = false;
                            }, { once: true });
                            image.addEventListener('error', () => {
                                status.textContent = 'Unable to display the test proof.';
                            }, { once: true });
                            proofView.append(image);
                            image.src = proof.imageData;
                        } catch (error) {
                            status.textContent = error.message;
                        } finally {
                            busy = false;
                            view.disabled = false;
                        }
                    }, 'filter');
                    view.disabled = !row.hasProof;
                    actions.append(view);
                }
                async function decide(decision) {
                    if (busy) return;
                    if (decision === 'approve' && row.paymentMethod !== 'cash' && !reviewedHash) return;
                    const input = { id: row.id, decision, method: row.paymentMethod,
                        reference: row.transactionReference || null, proofHash: row.proofHash || null };
                    if (decision === 'approve') {
                        const raw = window.prompt('TEST ONLY: enter the exact simulated deposit in pesos. No real payment.', (row.downPayment / 100).toFixed(2));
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
                        status.textContent = decision === 'approve' ? 'Test payment approved. No real money recorded.' : 'Test payment rejected.';
                        item.remove();
                    } catch (error) {
                        status.textContent = error.message;
                        approve.disabled = row.paymentMethod !== 'cash' && !reviewedHash;
                        reject.disabled = false;
                    } finally {
                        busy = false;
                    }
                }
                actions.append(approve, reject);
                item.append(info, retailNode('span', 'operation-badge', row.status), actions, proofView);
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
        orderList.after(section);
        document.addEventListener('rems:section', event => {
            if (event.detail === 'Reservation') refreshTestPayments();
        });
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
        async function refreshAdminReservations() {
            if (busy) return;
            busy = true;
            message.textContent = 'Loading reservations...';
            try {
                const result = await shopRequest('admin_pickup_read');
                list.replaceChildren();
                for (const order of result.orders) {
                    const row = retailNode('div', 'customer-management-row customer-order-row');
                    const details = retailNode('div');
                    details.append(retailNode('strong', '', order.id + ' - ' + order.customer),
                        retailNode('small', '', order.items.map(item => item.quantity + ' x ' + item.name).join(', ')));
                    row.append(details, retailNode('strong', '', pesos(order.total)),
                        retailNode('span', 'operation-badge', order.status));
                    list.append(row);
                }
                if (!result.orders.length) list.append(retailNode('p', 'retail-empty', 'No pickup reservations yet.'));
                message.textContent = '';
            } catch (error) {
                list.replaceChildren();
                message.textContent = error.message;
            } finally {
                busy = false;
            }
        }
        refreshButton.addEventListener('click', refreshAdminReservations);
        document.addEventListener('rems:section', event => {
            if (event.detail === 'Reservation' && !retail('#reservation-page').hidden) refreshAdminReservations();
        });
    })();
}

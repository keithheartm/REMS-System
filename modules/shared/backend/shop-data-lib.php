<?php
// Shared shop storage, revision checks, staff operations, POS receipt access and the audit log.
declare(strict_types=1);

const SHOP_FILE = __DIR__ . '/../../../shop-data.php';
const SHOP_LOCK = __DIR__ . '/../../../shop-lock.php';

// Inventory rows keep their data in fixed positions for compatibility with older local snapshots.
// Indices 0–3 hold name, category, selling price and stock. Indices 4–8 hold the icon, photo,
// stable product ID, barcode and optional details such as unit, pricing basis and expiry date.

// Runs a callback against shared shop state using configured MySQL or the protected PHP storage file.
function withShopData(bool $write, callable $operation): array
{
    $workspace = remsRequestWorkspace();
    if ($workspace !== 'shop') return remsWithWorkspaceData($workspace, $write, $operation);
    return withMainShopData($write, $operation);
}

function withMainShopData(bool $write, callable $operation): array
{
    $database = remsDatabase();
    if ($database !== null) {
        return withDatabaseState($database, 'shop', $write, static fn(): array =>
            withShopFile(false, static fn(array $data): array => $data), $operation);
    }
    return withShopFile($write, $operation);
}

// Uses a separate lock file to synchronize readers and writers. Writes replace the state file only after encoding succeeds.
function withShopFile(bool $write, callable $operation): array
{
    $lock = fopen(SHOP_LOCK, 'c+b');
    if ($lock === false) {
        throw new RuntimeException('Unable to open shop storage.');
    }
    try {
        if (!flock($lock, $write ? LOCK_EX : LOCK_SH)) {
            throw new RuntimeException('Unable to lock shop storage.');
        }
        $data = ['revision' => 0, 'shop' => null, 'requests' => []];
        if (is_file(SHOP_FILE)) {
            $contents = file_get_contents(SHOP_FILE);
            if ($contents === false || !str_starts_with($contents, ADMIN_FILE_HEADER)) {
                throw new RuntimeException('Unable to read shop data.');
            }
            $data = json_decode(substr($contents, strlen(ADMIN_FILE_HEADER)), true, 512, JSON_THROW_ON_ERROR);
        }
        $data += ['customerAccounts' => [], 'customerOrders' => []];
        $result = $operation($data);
        if ($write) {
            // Write to a sibling file first so a failed write does not truncate the previous shop snapshot.
            $temporary = __DIR__ . '/../../../shop-write-' . bin2hex(random_bytes(12)) . '.php';
            $contents = ADMIN_FILE_HEADER . json_encode($data, JSON_THROW_ON_ERROR);
            try {
                if (file_put_contents($temporary, $contents) !== strlen($contents) || !rename($temporary, SHOP_FILE)) {
                    throw new RuntimeException('Unable to save shop data.');
                }
            } finally {
                if (is_file($temporary)) unlink($temporary);
            }
        }
        return $result;
    } finally {
        fclose($lock);
    }
}

// Builds the dashboard response and restricts reports, user management and receipt information by role.
function shopResult(array $data, bool $admin, string $staffRole = 'unassigned'): array
{
    $shop = $data['shop'];

    // REMS_ROLE_SNAPSHOT_ALLOWLIST_V1: filter the response only, never stored records.
    if (!$admin && $shop !== null) {
        $sourceRecords = $shop['records'] ?? [];
        $booking = $staffRole === 'booking';
        $shop = [
            'products' => in_array($staffRole, ['cashier', 'inventory'], true) ? ($shop['products'] ?? []) : [],
            'records' => [
                'Customers' => $booking ? ($sourceRecords['Customers'] ?? []) : [],
                'Pets' => $booking ? ($sourceRecords['Pets'] ?? []) : [],
                APPOINTMENTS => $booking ? ($sourceRecords[APPOINTMENTS] ?? []) : [],
                'Reports' => [],
                'User Management' => [],
            ],
        ];
    }
    return ['revision' => $data['revision'], 'shop' => $shop,
        'pendingBookings' => !$admin && $staffRole === 'booking' ? pendingBookingCount($data) : 0,
        'transactionDetails' => $admin ? ($data['transactionDetails'] ?? []) : [],
        'saleReceiptIds' => $admin ? array_values(array_unique(array_merge(
            array_keys($data['saleReceipts'] ?? []),
            array_keys($data['cashSales'] ?? [])
        ))) : [],
        'pausedModules' => pausedModules(maintenanceSettings($data))];
}

// Decodes a bounded JSON POST field into an array and returns a validation error for malformed data.
function shopInput(string $key, int $maxBytes): array
{
    $value = $_POST[$key] ?? '';
    if (!is_string($value) || $value === '' || strlen($value) > $maxBytes) {
        authResponse(422, 'The submitted data is empty or too large.');
    }
    try {
        $parsed = json_decode($value, true, 64, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        authResponse(422, 'Invalid submitted data.');
    }
    if (!is_array($parsed)) authResponse(422, 'Invalid submitted data.');
    return $parsed;
}

// Validates the dashboard’s replacement snapshot before it is accepted as shared shop state.
// Validate shop records
function shopSnapshot(array $data, ?array $submittedShop = null): array
{
    $shop = $submittedShop ?? shopInput('shop', 6_000_000);

    if (
        !isset($shop['products'], $shop['records']) ||
        !is_array($shop['products']) ||
        !is_array($shop['records'])
    ) {
        authResponse(422, 'Invalid shop records.');
    }

    foreach ([
        'Customers',
        'Pets',
        'Grooming & Pet Hotel',
        'User Management',
        'Reports'
    ] as $section) {

        if (
            !isset($shop['records'][$section]) ||
            !is_array($shop['records'][$section])
        ) {
            authResponse(422, 'Missing shop records.');
        }
    }

    // Validate categories
    require_once __DIR__ . '/category-lib.php';

    validateShopCategories($data, $shop);

    // Validate inventory
    validateInventoryDetails($shop['products']);

    // Check duplicate product batches
    $batchKeys = [];

    foreach ($shop['products'] as $product) {

        $name = strtolower(trim($product[0]));
        $category = strtolower(trim($product[1]));
        $unit = $product[8]['unit'] ?? '';
        $expiryDate = $product[8]['expiryDate'] ?? '';

        // Unique batch combination
        $batchKey = json_encode([
            $name,
            $category,
            $unit,
            $expiryDate
        ], JSON_THROW_ON_ERROR);

        // Prevent duplicate batches
        if (isset($batchKeys[$batchKey])) {
            authResponse(
                422,
                'This product already has the same unit and expiration date. Edit the existing batch instead.'
            );
        }

        $batchKeys[$batchKey] = true;
    }

    // Get current date in Manila
    $today = manilaNow()->format('Y-m-d');

    // Get existing products
    $previousProducts = array_column(
        $data['shop']['products'] ?? [],
        null,
        6
    );

    // Validate expiration dates
    foreach ($shop['products'] as $product) {

        $expiryDate = $product[8]['expiryDate'] ?? '';
        $productId = $product[6] ?? '';
        $stock = $product[3] ?? 0;

        // Allow products without expiry date
        if ($expiryDate === '') {
            continue;
        }

        // Allow current and future dates
        if ($expiryDate >= $today) {
            continue;
        }

        $previous = $previousProducts[$productId] ?? null;

        // Retain existing expired products
        if (
            $previous !== null &&
            ($previous[8]['expiryDate'] ?? '') === $expiryDate &&
            is_numeric($stock) &&
            $stock >= 0 &&
            $stock <= ($previous[3] ?? 0)
        ) {
            continue;
        }

        // Reject expired products
        authResponse(
            422,
            'Cannot add expired products. Please select a valid expiration date.'
        );
    }

    remsValidateSellingUnits($data, $shop['products']);

    validatePendingPickupProducts(
        $data,
        $shop['products']
    );

    unset(
        $shop['records']['RetailDraft'],
        $shop['records']['SavedSales']
    );

    return $shop;
}

// Prevents deleting inventory that a pending pickup needs so a later cancellation can restore its stock.
// REMS_SELLING_UNITS_V2 - validate new selling units without rewriting old batch measurements.
function remsSellingUnitCategory(string $unit): ?string
{
    if ($unit === '' || strlen($unit) > 24 || trim($unit) !== $unit) return null;
    if (in_array($unit, ['g', 'kg'], true)) return 'Weight';
    if (in_array($unit, ['mL', 'L'], true)) return 'Volume';
    if (preg_match('/\A(\d+(?:\.\d+)?) (g|kg|mL|L)\z/', $unit, $parts)) {
        $amount = (float) $parts[1];
        $digits = in_array($parts[2], ['kg', 'L'], true) ? 3 : 0;
        $fraction = explode('.', $parts[1], 2)[1] ?? '';
        if ($amount <= 0 || !is_finite($amount) || preg_match('/[1-9]/', substr($fraction, $digits)) ||
            $amount * (10 ** $digits) > 9007199254740991) return null;
        return in_array($parts[2], ['g', 'kg'], true) ? 'Weight' : 'Volume';
    }
    return preg_match('/\A[A-Za-z][A-Za-z -]{0,23}\z/', $unit) &&
        !preg_match('/\A(?:g|kg|ml|l)\z/i', $unit) ? 'Count' : null;
}

function remsValidateSellingUnits(array $data, array &$products): void
{
    $previous = array_column($data['shop']['products'] ?? [], null, 6);
    $reserved = [];
    foreach ($data['customerOrders'] ?? [] as $order) {
        if (!in_array($order['status'] ?? '', ['Awaiting pickup', 'Pending acceptance', 'Accepted'], true)) continue;
        foreach ($order['items'] ?? [] as $item) {
            if (is_string($item['id'] ?? null)) $reserved[$item['id']] = true;
        }
    }
    foreach ($products as &$product) {
        $id = $product[6] ?? '';
        $old = $previous[$id] ?? null;
        $priorUnit = $old[8]['unit'] ?? '';
        $unit = $product[8]['unit'] ?? '';
        if ($unit === '' && $priorUnit === '' &&
            ($old !== null || ($data['shop'] ?? null) === null)) continue;
        $category = is_string($unit) ? remsSellingUnitCategory($unit) : null;
        if ($unit !== $priorUnit || $old === null) {
            if ($category === null) authResponse(422, 'Choose a valid selling unit or enter a valid new unit.');
            if ($old !== null && $priorUnit !== '' &&
                (($old[3] ?? 0) > 0 || isset($reserved[$id]))) {
                authResponse(409, 'This batch has stock or a pending reservation. Create a new product variant for a different selling unit.');
            }
        }
        // Keep the original unit string for all existing batches. The category is derived, never trusted from the browser.
        if ($category !== null) $product[8]['unitCategory'] = $category;
        elseif (isset($product[8]['unitCategory'])) unset($product[8]['unitCategory']);
    }
    unset($product);
}

function validatePendingPickupProducts(array $data, array $products): void
{
    $removed = array_diff(array_column($data['shop']['products'] ?? [], 6), array_column($products, 6));
    if (!$removed) return;
    foreach ($data['customerOrders'] ?? [] as $order) {
        if (in_array($order['status'], ['Awaiting pickup', 'Pending acceptance', 'Accepted'], true) &&
            array_intersect($removed, array_column($order['items'], 'id'))) {
            authResponse(409, 'Complete or cancel the pending pickup order before deleting this product.');
        }
    }
}

// Checks inventory metadata such as stock thresholds, expiry dates, pricing details and duplicate barcodes.
// Validate inventory details
function validateInventoryDetails(array $products): void
{
    $barcodes = [];

    foreach ($products as $product) {
        if (
            is_string($product[7] ?? null) &&
            $product[7] !== ''
        ) {
            $barcodes[$product[7]] = true;
        }
    }

    foreach ($products as $product) {

        $specs = $product[8] ?? [];

        // Validate product details
        if (
            !is_array($specs) ||
            (
                isset($specs['minimumStock']) &&
                (
                    !is_int($specs['minimumStock']) ||
                    $specs['minimumStock'] < 0
                )
            ) ||
            (
                isset($specs['retailAmount']) &&
                (
                    (
                        !is_int($specs['retailAmount']) &&
                        !is_float($specs['retailAmount'])
                    ) ||
                    $specs['retailAmount'] < 0
                )
            ) ||
            (
                isset($specs['unit']) &&
                (
                    !is_string($specs['unit']) ||
                    $specs['unit'] === '' ||
                    strlen($specs['unit']) > 24
                )
            )
        ) {
            authResponse(
                422,
                'Check the product price, minimum stock, and unit.'
            );
        }

        // Validate Brand and Product Name
        if (
            array_key_exists('brand', $specs) ||
            array_key_exists('productName', $specs)
        ) {
            $brand = $specs['brand'] ?? '';
            $productName = $specs['productName'] ?? '';

            if (
                !is_string($brand) ||
                !preg_match('/\A.{0,100}\z/u', $brand)
            ) {
                authResponse(
                    422,
                    'Enter a valid brand name.'
                );
            }

            if (
                !is_string($productName) ||
                trim($productName) === ''
            ) {
                authResponse(
                    422,
                    'Enter a valid product name.'
                );
            }

            $expectedName = trim(
                trim($brand) . ' ' . trim($productName)
            );

            if (($product[0] ?? '') !== $expectedName) {
                authResponse(
                    422,
                    'Check the brand and product name.'
                );
            }
        }

        // Validate expiry date
        $expiry = $specs['expiryDate'] ?? '';

        // Validate pricing basis
        $basis = $specs['pricingBasis'] ?? null;

        if (
            $basis !== null &&
            (
                !is_array($basis) ||
                !is_string($basis['unit'] ?? null) ||
                $basis['unit'] === '' ||
                strlen($basis['unit']) > 24 ||
                !is_int($basis['cents'] ?? null) ||
                $basis['cents'] < 0 ||
                $basis['cents'] > 9007199254740991
            )
        ) {
            authResponse(
                422,
                'Check the product reference unit and selling amount.'
            );
        }

        if (
            $expiry !== '' &&
            (
                !is_string($expiry) ||
                !preg_match(
                    '/\A(\d{4})-(\d{2})-(\d{2})\z/',
                    $expiry,
                    $parts
                ) ||
                !checkdate(
                    (int) $parts[2],
                    (int) $parts[3],
                    (int) $parts[1]
                )
            )
        ) {
            authResponse(
                422,
                'Enter a valid product expiry date.'
            );
        }

        // Validate item barcodes
        $items = $specs['itemBarcodes'] ?? [];

        if (
            !is_array($items) ||
            !array_is_list($items)
        ) {
            authResponse(
                422,
                'Invalid item barcode list.'
            );
        }

        foreach ($items as $barcode) {

            if (
                !is_string($barcode) ||
                !preg_match('/\A\d{13}\z/', $barcode)
            ) {
                authResponse(422, 'Invalid item barcode.');
            }

            $sum = 0;

            for ($i = 0; $i < 13; $i++) {
                $sum += (int) $barcode[$i] *
                    ($i % 2 === 0 ? 1 : 3);
            }

            if (
                $sum % 10 !== 0 ||
                isset($barcodes[$barcode])
            ) {
                authResponse(
                    422,
                    'Invalid or duplicate item barcode.'
                );
            }

            $barcodes[$barcode] = true;
        }
    }
}
// Adds an audit entry with the actor, role, module, event description and UTC timestamp.
function recordShopAudit(array &$data, array $account, string $area, string $activity, string $status = 'Success'): void
{
    $data['auditLog'][] = [
        'timestamp' => gmdate('c'), 'account' => $account['username'], 'role' => $account['role'],
        'staffRole' => ($account['role'] === 'staff' &&
            in_array($account['staffRole'] ?? '', ['cashier', 'inventory', 'booking', 'unassigned'], true))
            ? $account['staffRole'] : null,
        'area' => $area, 'activity' => $activity, 'status' => $status,
    ];
}

// Compares existing and proposed shop records and logs the inventory, sales or operational changes it can identify.
function auditShopSave(array &$data, array $account, array $next): void
{
    $previous = $data['shop'];
    if ($previous === null) {
        recordShopAudit($data, $account, 'System', 'Initialized shop records.');
        return;
    }
    if ($previous['records']['Reports'] !== $next['records']['Reports']) {
        $oldRefs = array_column($previous['records']['Reports'], 0);
        foreach ($next['records']['Reports'] as $sale) {
            if (!in_array($sale[0], $oldRefs, true)) {
                $data['transactionDetails'][$sale[0]] = ['processedBy' => $account['username'], 'timestamp' => gmdate('c')];
                recordShopAudit($data, $account, 'Point of Sale', 'Completed transaction ' . $sale[0] . '.');
            }
        }
    } elseif ($previous['products'] !== $next['products']) {
        $oldIds = array_column($previous['products'], 0, 6);
        $newIds = array_column($next['products'], 0, 6);
        $added = array_diff_key($newIds, $oldIds);
        $removed = array_diff_key($oldIds, $newIds);
        foreach ($added as $name) recordShopAudit($data, $account, 'Inventory', 'Added product ' . $name . '.');
        foreach ($removed as $name) recordShopAudit($data, $account, 'Inventory', 'Deleted product ' . $name . '.');
        if (!$added && !$removed) recordShopAudit($data, $account, 'Inventory', 'Updated product records.');
    }
    foreach (['Customers', 'Pets', APPOINTMENTS] as $area) {
        if (($previous['records'][$area] ?? []) !== $next['records'][$area]) {
            recordShopAudit($data, $account, $area, 'Updated ' . strtolower($area) . ' records.');
        }
    }
}

// Builds Manila-date metrics, filter choices and newest-first audit results. Export mode returns all matching rows.
function auditLogResult(array $entries, array $filters, int $page): array
{
    $today = manilaNow();
    $date = $today->format('Y-m-d');
    $since = match ($filters['range']) {
        'today' => $date,
        'week' => $today->modify('-6 days')->format('Y-m-d'),
        'month' => $today->format('Y-m-01'),
        default => '',
    };
    $lists = ['role' => [], 'area' => [], 'event' => []];
    $summary = ['today' => 0, 'logins' => 0, 'critical' => 0, 'admins' => 0];
    $admins = [];
    $matching = [];
    foreach ($entries as $entry) {
        $when = (new DateTimeImmutable($entry['timestamp']))->setTimezone(new DateTimeZone('Asia/Manila'))->format('Y-m-d');
        $description = $entry['activity'];
        $entry['event'] = match (strtok($description, ' ')) {
            'Added' => 'Added record', 'Deleted' => 'Deleted record', 'Updated' => 'Updated record',
            'Completed' => 'Completed transaction', 'Submitted' => 'Submitted request',
            'Approved' => 'Approved request', 'Rejected' => 'Rejected request',
            'Enabled', 'Disabled' => 'Changed maintenance', 'Signed' => 'Sign-in',
            'Failed' => 'Failed sign-in', 'Order' => 'Pickup order', default => 'Other activity',
        };
        $entry['status'] = str_starts_with($description, 'Deleted ') || str_starts_with($description, 'Enabled System-wide ')
            ? 'Critical' : ($entry['status'] ?? 'Success');
        if ($when === $date) {
            $summary['today']++;
            if ($entry['area'] === 'Authentication') $summary['logins']++;
            if ($entry['status'] === 'Critical') $summary['critical']++;
            if (in_array($entry['role'], ['admin', 'super_admin'], true)) $admins[$entry['account']] = true;
        }
        $matches = $when >= $since;

        if (($filters['role'] ?? '') === 'staff' &&
            ($filters['staffRole'] ?? '') !== '' &&
            ($entry['staffRole'] ?? '') !== $filters['staffRole']) {
            $matches = false;
        }
        foreach (array_keys($lists) as $key) {
            $lists[$key][$entry[$key]] = true;
            if ($filters[$key] !== '' && $filters[$key] !== $entry[$key]) $matches = false;
        }
        if ($matches && ($filters['query'] === '' || stripos(implode(' ', $entry), $filters['query']) !== false)) {
            $matching[] = $entry;
        }
    }
    $summary['admins'] = count($admins);
    $facets = array_map(static function (array $list): array {
        $values = array_keys($list);
        sort($values, SORT_NATURAL | SORT_FLAG_CASE);
        return $values;
    }, $lists);
    $total = count($matching);
    $size = 15;
    $pages = max(1, (int) ceil($total / $size));
    $page = min($page, $pages);
    $end = $total - ($page - 1) * $size;
    $start = max(0, $end - $size);
    $selected = $filters['export'] === '1' ? $matching : array_slice($matching, $start, $end - $start);
    return ['entries' => array_reverse($selected), 'page' => $page, 'pages' => $pages, 'total' => $total,
        'summary' => $summary, 'facets' => $facets, 'start' => $total ? $start + 1 : 0, 'end' => $end];
}

// Checks shop permissions and revisions before running dashboard reads and writes.
// REMS_STAFF_ROLE_REPORT_V1 - scoped, read-only reports.
// REMS_INVENTORY_BOOKING_REPORTS_V1
// Store stock changes only from successfully validated inventory-staff saves.
// This is a separate operational ledger, not a disclosure of Super Admin audit logs.
function remsRecordInventoryStaffMovements(array &$data, array $account, array $next): void
{
    if (($account['role'] ?? '') !== 'staff' || ($account['staffRole'] ?? '') !== 'inventory') return;
    $old = [];
    foreach ($data['shop']['products'] ?? [] as $product) {
        if (is_string($product[6] ?? null) && is_int($product[3] ?? null)) $old[$product[6]] = $product;
    }
    $date = manilaNow()->format(DATE_ATOM);
    foreach ($next['products'] ?? [] as $product) {
        $id = $product[6] ?? null;
        $after = $product[3] ?? null;
        if (!is_string($id) || !is_int($after) || $after < 0) continue;
        $before = $old[$id][3] ?? 0;
        if ($before === $after) continue;
        $data['inventoryStaffMovements'][] = [
            'actor' => $account['username'],
            'date' => $date,
            'product' => (string) ($product[0] ?? ''),
            'unit' => (string) ($product[8]['unit'] ?? ''),
            'before' => $before,
            'after' => $after,
        ];
    }
}

function remsDetailedStaffReport(array $account, array $data, string $view): array
{
    $role = $account['staffRole'] ?? '';
    $allowed = [
        'inventory' => ['my_stock_movements', 'product_sales'],
        'booking' => ['grooming_payments', 'hotel_payments', 'my_test_stays'],
    ];
    if (($account['role'] ?? '') !== 'staff' || !in_array($view, $allowed[$role] ?? [], true))
        authResponse(403, 'This report is not available for your staff role.');
    $money = static fn(int $cents): string => "\u{20B1}" . number_format($cents / 100, 2);
    $rows = [];
    $summary = [];
    if ($role === 'inventory') {
        requireModuleOnline($data, 'inventory');
        if ($view === 'my_stock_movements') {
            $title = 'My Stock Movements';
            $description = 'Changes made by your account from the time this report is enabled. Earlier changes have no quantity history.';
            $columns = ['Date and time', 'Product', 'Selling unit', 'Movement', 'Before', 'After', 'Change'];
            $in = 0;
            $out = 0;
            $entries = 0;
            foreach (array_reverse($data['inventoryStaffMovements'] ?? []) as $row) {
                if (!is_array($row) || !is_string($row['actor'] ?? null) ||
                    strcasecmp($row['actor'], $account['username']) !== 0) continue;
                $before = $row['before'] ?? null;
                $after = $row['after'] ?? null;
                if (!is_int($before) || !is_int($after) || $before === $after) continue;
                $delta = $after - $before;
                $entries++;
                if ($delta > 0) $in++;
                else $out++;
                $when = (string) ($row['date'] ?? '');
                $rows[] = [
                    $when !== '' ? str_replace('T', ' ', substr($when, 0, 19)) : 'Not recorded',
                    (string) ($row['product'] ?? ''), (string) ($row['unit'] ?? ''),
                    $delta > 0 ? 'Stock in' : 'Stock out', $before, $after, ($delta > 0 ? '+' : '') . $delta
                ];
            }
            $summary = [['Recorded changes', $entries], ['Stock-in movements', $in], ['Stock-out movements', $out]];
        } else {
            $title = 'Product Sales Performance';
            $description = 'Workspace product totals from saved POS receipts only. Pickup orders and older sales without item-level receipts are excluded. No cashier or customer details.';
            $columns = ['Product / selling unit', 'Quantity sold', 'Gross item sales'];
            $products = [];
            $receiptCount = 0;
            $completed = [];
            foreach ($data['shop']['records']['Reports'] ?? [] as $sale) {
                if (is_string($sale[0] ?? null)) $completed[$sale[0]] = true;
            }
            foreach ($data['cashSales'] ?? [] as $id => $record) {
                if (!isset($completed[$id])) continue;
                $receipt = $record['receipt'] ?? null;
                if (!is_array($receipt) || !is_array($receipt['items'] ?? null)) continue;
                $valid = false;
                foreach ($receipt['items'] as $item) {
                    $label = $item['label'] ?? null;
                    $quantity = $item['quantity'] ?? null;
                    $price = $item['price'] ?? null;
                    if (!is_string($label) || $label === '' || !is_int($quantity) || $quantity <= 0 ||
                        !is_int($price) || $price < 0 || $price > intdiv(PHP_INT_MAX, $quantity)) continue;
                    $products[$label] ??= ['quantity' => 0, 'gross' => 0];
                    $products[$label]['quantity'] += $quantity;
                    $products[$label]['gross'] += $quantity * $price;
                    $valid = true;
                }
                if ($valid) $receiptCount++;
            }
            uasort($products, static fn(array $a, array $b): int => $b['gross'] <=> $a['gross']);
            $gross = 0;
            foreach ($products as $label => $stats) {
                $gross += $stats['gross'];
                $rows[] = [(string) $label, $stats['quantity'], $money($stats['gross'])];
            }
            $summary = [['POS receipts included', $receiptCount], ['Product / unit groups', count($products)],
                ['Gross item sales (before discounts)', $money($gross)]];
        }
    } else {
        requireModuleOnline($data, 'booking');
        // Use the same strict loopback restriction as the existing test payment workflow.
        if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) ||
            !in_array($_SERVER['HTTP_HOST'] ?? '', ['localhost:8081', '127.0.0.1:8081'], true))
                authResponse(403, 'These are local test payment reports only.');
        $own = $view === 'my_test_stays';
        $service = $view === 'grooming_payments' ? 'Grooming' : 'Pet Hotel';

        if (!$own) {
            $report = remsStaffServicePaymentHistory($account, $data, $service);
            $report['title'] = 'My ' . $service . ' Payment Report (Test)';
            return $report;
        }
        $collection = $view === 'grooming_payments' ? 'groomingReservations' : 'hotelTestReservations';
        $title = $own ? 'My Handled Hotel Stays (Test)' : $service . ' Payment Report (Test)';
        $description = $own
            ? 'Only test stays handled by your account (check-in, check-out, late cancellation or no-show). No real money collected.'
            : 'Verified test payments for this service in your workspace. Read-only. No real money collected.';
        $columns = ['Booking reference', 'Booking date', 'Booking status', 'Total bill', 'Test amount paid', 'Test refund', 'Test balance'];
        $paidTotal = 0;
        $refundTotal = 0;
        $billTotal = 0;
        $balanceTotal = 0;
        $completedCount = 0;
        $entries = [];
        foreach ($data[$collection] ?? [] as $row) {
            if (!is_array($row) || ($row['developmentTest'] ?? false) !== true ||
                ($row['paymentStatus'] ?? '') !== 'Test Verified') continue;
            if ($own) {
                $handled = false;
                foreach ($row['history'] ?? [] as $event) {
                    if (is_string($event['actor'] ?? null) &&
                        strcasecmp($event['actor'], $account['username']) === 0 &&
                        in_array($event['action'] ?? '', ['Test hotel check-in', 'Test hotel check-out', 'Test late cancellation', 'Test no-show'], true)) {
                        $handled = true;
                        break;
                    }
                }
                if (!$handled) continue;
            }
            $total = $row['total'] ?? null;
            $paid = $row['amountPaid'] ?? null;
            $balance = $row['remaining'] ?? null;
            if (!is_int($total) || !is_int($paid) || !is_int($balance) ||
                $total <= 0 || $paid <= 0 || $paid > $total || $balance !== $total - $paid ||
                !is_string($row['id'] ?? null) || !is_string($row['date'] ?? null)) continue;
            $status = (string) ($row['status'] ?? '');
            $closed = in_array($status, ['Cancelled', 'Cancelled - No-show'], true);
            $refund = $closed ? ($row['testRefundAmount'] ?? 0) : 0;
            if (!is_int($refund) || $refund < 0 || $refund > $paid) continue;
            $billTotal += $total;
            $paidTotal += $paid;
            $refundTotal += $refund;
            $balanceTotal += $closed ? 0 : $balance;
            if (in_array($status, ['Test Completed', 'Completed'], true)) $completedCount++;
            $entries[] = [$row['id'], $row['date'], $status, $money($total), $money($paid), $money($refund), $closed ? 'Closed' : $money($balance)];
        }
        usort($entries, static fn(array $a, array $b): int => strcmp($b[1], $a[1]));
        $rows = $entries;
        $summary = [['Verified test bookings', count($rows)], ['Completed test bookings', $completedCount],
            ['Test bill total', $money($billTotal)], ['Test payments recorded', $money($paidTotal)],
            ['Simulated refunds', $money($refundTotal)], ['Net test payments', $money($paidTotal - $refundTotal)],
            ['Outstanding test balances', $money($balanceTotal)]];
    }
    return compact('title', 'description', 'columns', 'rows', 'summary');
}

function remsStaffRoleReport(array $account, array $data): array
{
    $role = $account['staffRole'] ?? '';
    $modules = ['cashier' => 'pos', 'inventory' => 'inventory', 'booking' => 'booking'];
    if (($account['role'] ?? '') !== 'staff' || !isset($modules[$role])) {
        authResponse(403, 'This report is reserved for assigned staff.');
    }
    requireModuleOnline($data, $modules[$role]);
    $shop = $data['shop'] ?? [];
    $rows = [];
    $summary = [];
    if ($role === 'cashier') {
        $title = 'Sales Report';
        $description = 'Completed POS sales processed by your account.';
        $columns = ['Reference', 'Date', 'Products', 'Total'];
        $total = 0;
        $cashierSales = [];
        $username = (string) $account['username'];
        foreach ($shop['records']['Reports'] ?? [] as $sale) {
            if (!is_array($sale) || !is_string($sale[0] ?? null) || !is_numeric($sale[4] ?? null)) continue;
            $id = $sale[0];
            $owner = $data['cashSales'][$id]['staff'] ?? $data['transactionDetails'][$id]['processedBy'] ?? '';
            if (!is_string($owner) || $owner === '' || strcasecmp($owner, $username) !== 0) continue;
            $amount = (float) $sale[4];
            $total += $amount;
            $rows[] = [$id, (string) ($sale[2] ?? ''), (string) ($sale[3] ?? ''), "\u{20B1}" . number_format($amount, 2)];
            // The recorded sale total is after any applied discount. Never estimate missing receipt fields.
            if (!is_finite($amount) || $amount < 0 || $amount > PHP_INT_MAX / 100) continue;
            $cents = (int) round($amount * 100);
            $receipt = $data['cashSales'][$id]['receipt'] ?? null;
            $channel = str_starts_with($id, 'ORD-') ? 'Pickup order' :
                (is_array($receipt) || preg_match('/^#?TRX-/', $id) ? 'POS sale' : 'Other sale');
            $discount = null;
            if (is_array($receipt) && ($receipt['total'] ?? null) === $cents &&
                is_int($receipt['discount'] ?? null) && $receipt['discount'] >= 0) {
                $discount = $receipt['discount'];
            }
            $date = (string) ($sale[2] ?? '');
            $cashierSales[] = [
                'reference' => $id,
                'date' => preg_match('/^\d{4}-\d{2}-\d{2}$/D', $date) ? $date : '',
                'channel' => $channel,
                'items' => (string) ($sale[3] ?? ''),
                'totalCents' => $cents,
                'discountCents' => $discount,
            ];
        }
        $summary = [['Completed sales', count($rows)], ['Total sales', "\u{20B1}" . number_format($total, 2)]];
    } elseif ($role === 'inventory') {
        $title = 'Inventory Report';
        $description = 'Current product batches and stock availability.';
        $columns = ['Product', 'Category', 'Selling unit', 'Stock', 'Status'];
        $low = 0;
        $out = 0;
        foreach ($shop['products'] ?? [] as $product) {
            if (!is_array($product) || !is_numeric($product[3] ?? null)) continue;
            $stock = (int) $product[3];
            $threshold = (int) ($product[8]['minimumStock'] ?? 5);
            if ($stock <= 0) {
                $status = 'Out of stock';
                $out++;
            } elseif ($stock <= $threshold) {
                $status = 'Low stock';
                $low++;
            } else {
                $status = 'In stock';
            }
            $rows[] = [(string) ($product[0] ?? ''), (string) ($product[1] ?? ''), (string) ($product[8]['unit'] ?? ''), $stock, $status];
        }
        $summary = [['Product batches', count($rows)], ['Low stock', $low], ['Out of stock', $out]];
    } else {
        $title = 'Booking Report';
        $description = 'Grooming and pet hotel appointment records. Test payments are excluded.';
        $columns = ['Service', 'Date', 'Time', 'Status'];
        $grooming = 0;
        $hotel = 0;
        foreach ($shop['records'][APPOINTMENTS] ?? [] as $appointment) {
            if (!is_array($appointment) || !is_string($appointment[1] ?? null)) continue;
            $service = $appointment[1];
            if (stripos($service, 'grooming') === 0) $grooming++;
            elseif (stripos($service, 'pet hotel') === 0) $hotel++;
            $rows[] = [$service, (string) ($appointment[2] ?? ''), (string) ($appointment[3] ?? ''), (string) ($appointment[4] ?? '')];
        }
        $summary = [['Appointment records', count($rows)], ['Grooming', $grooming], ['Pet hotel', $hotel]];
    }
    $report = compact('title', 'description', 'columns', 'rows', 'summary');
    if ($role === 'cashier') {
        $report['cashierSales'] = $cashierSales;
        $report['reportDate'] = manilaNow()->format('Y-m-d');
    }
    return $report;
}

// REMS_TEST_SERVICE_PAYMENT_HISTORY_V1 - read-only local simulation records.
// Deposits and final payments belong to the cashier who actually recorded each one.
function remsStaffServicePaymentHistory(array $account, array $data, ?string $onlyService = null): array
{
    $role = $account['staffRole'] ?? '';
    $isAdminReader = ($account['role'] ?? '') === 'admin';

    if (!$isAdminReader && (($account['role'] ?? '') !== 'staff' || $role !== 'booking'))
        authResponse(403, 'Service payment history is restricted to Booking Staff and Administrators.');
    requireModuleOnline($data, 'booking');
    $entries = [];
    $paidCents = 0;
    $refundCents = 0;
    $balanceCents = 0;
    $verifiedCount = 0;
    $skipped = 0;
    $username = (string) $account['username'];
    $money = static fn(int $cents): string => "\u{20B1}" . number_format($cents / 100, 2);
    foreach (['groomingReservations' => 'Grooming', 'hotelTestReservations' => 'Pet Hotel'] as $collection => $service) {
        if ($onlyService !== null && $onlyService !== $service) continue;
        foreach ($data[$collection] ?? [] as $row) {
            if (!is_array($row) || ($row['developmentTest'] ?? false) !== true) continue;
            $status = $row['paymentStatus'] ?? '';
            if (!in_array($status, ['Test Verified', 'Test Rejected'], true)) continue;
            $verifier = $row['verifiedBy'] ?? '';
            $total = $row['total'] ?? null;
            $paid = $row['amountPaid'] ?? null;
            $balance = $row['remaining'] ?? null;
            $id = $row['id'] ?? null;
            $verifiedAt = $row['verifiedAt'] ?? null;
            if (!is_string($verifier) || $verifier === '' || !is_int($total) || !is_int($paid) ||
                $total <= 0 || $paid < 0 || $paid > $total ||
                ($status === 'Test Verified' && ($paid <= 0 || !is_int($balance) || $balance !== $total - $paid)) ||
                ($status === 'Test Rejected' && $paid !== 0) ||
                !is_string($id) || !is_string($verifiedAt) || strtotime($verifiedAt) === false) {
                $skipped++;
                continue;
            }
            $method = ['cash' => 'Cash', 'gcash' => 'GCash', 'qrph' => 'QR Ph'][$row['paymentMethod'] ?? ''] ?? 'Unknown';
            $reference = $row['transactionReference'] ?? '';
            if (is_string($reference) && preg_match('/\ATEST-[A-Z0-9-]{4,64}\z/', $reference)) $method .= ' / ' . $reference;
            $final = $row['balancePayment'] ?? null;
            $deposit = $paid;
            if ($final !== null) {
                if ($status !== 'Test Verified' || !is_array($final) ||
                    !is_int($final['amount'] ?? null) || $final['amount'] <= 0 ||
                    !is_string($final['recordedBy'] ?? null) || $final['recordedBy'] === '' ||
                    !is_string($final['recordedAt'] ?? null) || strtotime($final['recordedAt']) === false ||
                    ($final['method'] ?? '') !== 'cash' || $balance !== 0 ||
                    $paid - $final['amount'] !== ($row['downPayment'] ?? null)) {
                    $skipped++;
                    continue;
                }
                $deposit = $paid - $final['amount'];
            }
            $closed = in_array($row['status'] ?? '', ['Cancelled', 'Cancelled - No-show'], true);
            $visible = false;
            if ($isAdminReader || strcasecmp($verifier, $username) === 0) {
                $visible = true;
                if ($status === 'Test Verified') {
                    $verifiedCount++;
                    $paidCents += $deposit;
                }
                $entries[] = ['at' => strtotime($verifiedAt), 'cells' => [
                    $id . ' / ' . $service,
                    (new DateTimeImmutable($verifiedAt))->setTimezone(new DateTimeZone('Asia/Manila'))->format('M j, Y, g:i A'),
                    'Deposit', $method, $money($total), $money($deposit),
                    $status === 'Test Verified' ? ($closed ? 'Closed' : $money($balance)) : 'Not confirmed', $closed ? $row['status'] : $status, $verifier
                ]];
            }
            if (is_array($final) && ($isAdminReader || strcasecmp($final['recordedBy'], $username) === 0)) {
                $visible = true;
                $verifiedCount++;
                $paidCents += $final['amount'];
                $entries[] = ['at' => strtotime($final['recordedAt']), 'cells' => [
                    $id . ' / ' . $service,
                    (new DateTimeImmutable($final['recordedAt']))->setTimezone(new DateTimeZone('Asia/Manila'))->format('M j, Y, g:i A'),
                    'Final balance', 'Test cash', $money($total), $money($final['amount']),
                    $closed ? 'Closed' : $money($balance), $closed ? $row['status'] : 'Test balance recorded', $final['recordedBy']
                ]];
            }
            if ($visible && $status === 'Test Verified' && !$closed) $balanceCents += $balance;
            $refund = $row['testRefundAmount'] ?? 0;
            $cancelledAt = $row['cancelledAt'] ?? null;
            if ($closed && $status === 'Test Verified' && is_int($refund) && $refund > 0 && $refund <= $paid &&
                is_string($cancelledAt) && strtotime($cancelledAt) !== false) {

                if (!$isAdminReader) {
                    $finalRefund = is_array($final) ? min($refund, $final['amount']) : 0;
                    $depositRefund = $refund - $finalRefund;

                    $refund = strcasecmp($verifier, $username) === 0 ? $depositRefund : 0;

                    if (is_array($final) && strcasecmp($final['recordedBy'], $username) === 0) {
                        $refund += $finalRefund;
                    }
                }

                if ($refund <= 0) continue;

                $refundCents += $refund;
                $entries[] = ['at' => strtotime($cancelledAt), 'cells' => [
                    $id . ' / ' . $service,
                    (new DateTimeImmutable($cancelledAt))->setTimezone(new DateTimeZone('Asia/Manila'))->format('M j, Y, g:i A'),
                    'Simulated refund', 'Simulation', $money($total), $money(-$refund), 'Closed', 'Test refund recorded', 'Test cancellation policy'
                ]];
            }
        }
    }
    usort($entries, static fn(array $a, array $b): int => $b['at'] <=> $a['at']);
    $description = $isAdminReader
        ? 'TEST ONLY - consolidated grooming and pet hotel payments in your workspace. No real money collected.'
        : 'TEST ONLY - service deposits and balances recorded by your account. Simulated refunds are attributed to your original recorded payments.';
    if ($skipped) $description .= ' Invalid test entries excluded: ' . $skipped . '.';
    return [
        'title' => 'Service Transaction History (Test)',
        'description' => $description,
        'columns' => ['Booking / Service', 'Recorded at', 'Payment type', 'Method / Reference', 'Booking total', 'Test paid', 'Current balance', 'Payment status', 'Recorded by'],
        'rows' => array_column($entries, 'cells'),
        'summary' => [
            ['Recorded test payments', $verifiedCount],
            ['Test amount paid', $money($paidCents)],
            ['Current test balances', $money($balanceCents)],
            ['Simulated refunds', $money($refundCents)],
            ['Net test payments', $money($paidCents - $refundCents)]
        ]
    ];
}

function handleShopRequest(string $action): never
{
    $account = currentAccount();
    if (!$account || $account['role'] === 'customer') authResponse(403, 'Shop management is reserved for staff and administrators.');
    $admin = $account['role'] === 'admin';
    $inventoryStaff = $account['role'] === 'staff'
        && ($account['staffRole'] ?? '') === 'inventory';
    if ($action === 'staff_service_payment_history') {
        if (($account['role'] ?? '') !== 'admin' &&
            (($account['role'] ?? '') !== 'staff' || ($account['staffRole'] ?? '') !== 'booking')) {
            authResponse(403, 'Service payment history is restricted to Booking Staff and Administrators.');
        }
        if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) ||
            !in_array($_SERVER['HTTP_HOST'] ?? '', ['127.0.0.1:8081', 'localhost:8081'], true)) {
            authResponse(403, 'Local test payment history only.');
        }
        header('Cache-Control: no-store');
        $report = withShopData(false, static function (array $data) use ($account): array {
            return remsStaffServicePaymentHistory($account, $data);
        });
        authResponse(200, '', $report);
    }
    if ($action === 'staff_report_read') {
        if ($account['role'] !== 'staff' || !in_array($account['staffRole'] ?? '', ['cashier', 'inventory', 'booking'], true)) {
            authResponse(403, 'This report is reserved for assigned staff.');
        }
        $view = $_POST['reportView'] ?? '';
        if (!is_string($view) || strlen($view) > 40) authResponse(422, 'Invalid report.');
        $report = withShopData(false, static function (array $data) use ($account, $view): array {
            return $view === '' ? remsStaffRoleReport($account, $data) : remsDetailedStaffReport($account, $data, $view);
        });
        authResponse(200, '', $report);
    }
    if ($action === 'audit_read') {
        if ($account['role'] !== 'super_admin') authResponse(403, 'Only the Super Admin can view audit logs.');
        $page = filter_var($_POST['page'] ?? '1', FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        if ($page === false) authResponse(422, 'Choose a valid audit log page.');
        $filters = [];
        foreach (['query', 'role', 'area', 'event', 'range', 'export'] as $key) {
            $value = $_POST[$key] ?? '';
            if (!is_string($value) || strlen($value) > 240) authResponse(422, 'Invalid audit log filter.');
            $filters[$key] = trim($value);
        }
        $result = auditLogResult(remsAllWorkspaceAuditEntries(), $filters, $page);
        authResponse(200, '', $result);
    }
    // REMS_ADMIN_PICKUP_OVERVIEW_V1
    if ($action === 'admin_pickup_read') {
        if (!$admin) authResponse(403, 'Only administrators can view this reservation overview.');
        $result = withShopData(false, static function (array $data): array {
            requireModuleOnline($data, 'pickup');
            $orders = [];
            foreach ($data['customerOrders'] ?? [] as $order) {
                if (!is_array($order)) continue;
                $public = array_intersect_key($order, array_flip(['id', 'customer', 'total', 'status']));
                $public['items'] = [];
                foreach ($order['items'] ?? [] as $item) {
                    if (is_array($item)) $public['items'][] = array_intersect_key($item, array_flip(['name', 'quantity']));
                }
                $orders[] = $public;
            }
            return ['orders' => array_reverse($orders)];
        });
        authResponse(200, '', $result);
    }
    if ($action === 'sale_receipt_download') {
        if (!$admin) authResponse(403, 'Only administrators can manage sales receipts.');
        downloadStoredSaleReceipt();
    }
    if ($action === 'staff_record_save') {
        authResponse(403, 'Customer and pet profiles are read-only for staff. Customers manage their own profiles.');
    }
    if (($action === 'shop_save' && !$admin && !$inventoryStaff)) {
        authResponse(403, 'This action is reserved for the other account role.');
    }
    refreshBookingDeadlines();
    $result = withShopData(!in_array($action, ['shop_read', 'shop_status'], true), static function (array &$data) use ($action, $admin, $account, $inventoryStaff): array {
        // Return revision and booking count without sending a full snapshot.
        if ($action === 'shop_status') {
            return [
                'revision' => $data['revision'],
                'pendingBookings' => !$admin && ($account['staffRole'] ?? '') === 'booking' ? pendingBookingCount($data) : 0,
                'pausedModules' => pausedModules(maintenanceSettings($data)),
            ];
        }
        if ($action === 'sale_complete') {
            if ($account['role'] !== 'staff' || ($account['staffRole'] ?? '') !== 'cashier') {
                authResponse(403, 'Only Cashier staff can complete sales.');
            }
            $receipt = completeCashSale($data, $account, shopInput('sale', 1_500_000));
            return shopResult($data, $admin, (string) ($account['staffRole'] ?? 'unassigned')) + ['cashSale' => $receipt];
        }
        if ($action === 'staff_record_save') {
            if (($account['staffRole'] ?? '') !== 'booking') {
                authResponse(403, 'Only Booking Staff can manage customer and pet records.');
            }
            saveStaffRecord($data, $account, shopInput('payload', 1_500_000), $_POST['type'] ?? '');
        } elseif ($action === 'shop_save') {
            // Only proposed snapshots based on the current revision may replace the shared records.
            if ((string) $data['revision'] !== ($_POST['revision'] ?? null)) {
                authResponse(409, 'Shop records changed. Refresh and try again.');
            }
            if ($inventoryStaff) {
                requireModuleOnline($data, 'system');

                if ($data['shop'] === null) {
                    authResponse(409, 'Ask your admin to initialize the shop first.');
                }

                $submitted = shopInput('shop', 6_000_000);
                $products = $submitted['products'] ?? null;

                if (!is_array($products) || !array_is_list($products)) {
                    authResponse(422, 'Invalid inventory records.');
                }

                $ids = [];

                foreach ($products as $product) {
                    if (!is_array($product) ||
                        !is_string($product[0] ?? null) ||
                        trim($product[0]) === '' ||
                        !is_string($product[1] ?? null) ||
                        !is_numeric($product[2] ?? null) ||
                        $product[2] < 0 ||
                        !is_int($product[3] ?? null) ||
                        $product[3] < 0 ||
                        !is_string($product[6] ?? null) ||
                        $product[6] === '' ||
                        isset($ids[$product[6]])) {
                        authResponse(422, 'Check the product details, price and stock.');
                    }

                    $ids[$product[6]] = true;
                }

                foreach ($data['shop']['products'] as $existing) {
                    if (!isset($ids[$existing[6]])) {
                        authResponse(403, 'Only administrators can delete products.');
                    }
                }

                // Preserve all non-inventory records from the server.
                $restrictedShop = $data['shop'];
                $restrictedShop['products'] = $products;

                $next = shopSnapshot($data, $restrictedShop);
            } else {
                $next = shopSnapshot($data);
            }
            if ($data['shop'] !== null) {
                $previous = $data['shop'];
                if ($next['records']['Customers'] !== $previous['records']['Customers'] ||
                    $next['records']['Pets'] !== $previous['records']['Pets'] ||
                    $next['records']['Reports'] !== $previous['records']['Reports']) {
                    authResponse(403, 'Operational records are managed by staff.');
                }
            }
            checkShopMaintenance($data, $next);
            if ($admin && $next['records'][APPOINTMENTS] !== ($data['shop']['records'][APPOINTMENTS] ?? [])) {
                authResponse(403, 'Administrators have read-only access to appointment records.');
            }
            checkAppointmentChanges($data['shop']['records'][APPOINTMENTS] ?? [], $next['records'][APPOINTMENTS], $data);
            remsRecordInventoryStaffMovements($data, $account, $next);
            auditShopSave($data, $account, $next);
            $data['shop'] = $next;
            $data['revision']++;
        }
        return shopResult($data, $admin, (string) ($account['staffRole'] ?? 'unassigned'));
    });
    authResponse(200, '', $result);
}

// Applies only staff-managed record changes, using the live shop state under the write lock.
function saveStaffRecord(array &$data, array $account, array $payload, mixed $type): void
{
    $sections = ['pet_add' => 'Pets', 'pet_edit' => 'Pets', 'pet_remove' => 'Pets',
        'customer_add' => 'Customers', 'customer_edit' => 'Customers', 'customer_import' => 'Customers'];
    if (!is_string($type) || !isset($sections[$type])) authResponse(422, 'Choose a valid staff operation.');
    requireModuleOnline($data, 'system');
    if ($data['shop'] === null) authResponse(409, 'Ask the admin to open the dashboard first.');
    $next = $data['shop'];
    $records = &$next['records'];
    $section = $sections[$type];
    $rows = &$records[$section];
    $index = null;
    if (in_array($type, ['pet_edit', 'pet_remove', 'customer_edit'], true)) {
        $before = $payload['before'] ?? null;
        $index = is_array($before) ? array_search($before[0] ?? null, array_column($rows, 0), true) : false;
        if ($index === false || json_encode($rows[$index]) !== json_encode($before)) {
            authResponse(409, 'This record changed. Refresh the page and try again.');
        }
    }
    $original = $index === null ? [] : $rows[$index];
    $entry = $payload['entry'] ?? null;
    if ($type === 'pet_remove') {
        if (in_array($original[0], array_column($records[APPOINTMENTS], 0), true)) {
            authResponse(409, 'This pet is linked to an appointment.');
        }
        array_splice($rows, $index, 1);
    } elseif ($section === 'Pets') {
        $pet = validateStaffPet($entry, $records['Customers']);
        ensureStaffRecordUnique($rows, $pet[0], '', $index);
        if ($index === null) {
            array_unshift($rows, $pet);
        } else {
            $rows[$index] = [...$pet, ...array_slice($original, 6)];
            foreach ($records[APPOINTMENTS] as &$appointment) {
                if ($appointment[0] === $original[0]) $appointment[0] = $pet[0];
            }
            unset($appointment);
        }
    } else {
        $entries = $type === 'customer_import' ? ($payload['entries'] ?? null) : [$entry];
        if (!is_array($entries) || !array_is_list($entries) || !$entries) authResponse(422, 'Enter valid customer records.');
        foreach ($entries as $customer) {
            [$name, $phone, $email, $status] = validateStaffCustomer($customer);
            ensureStaffRecordUnique($rows, $name, $email, $index);
            if ($index === null) {
                array_unshift($rows, [$name, $phone, $email, '', $status, 0, '', manilaNow()->format('Y-m-d'),
                    'CUST-' . strtoupper(bin2hex(random_bytes(4)))]);
            } else {
                $rows[$index] = [$name, $phone, $email, $original[3] ?? '', $status, ...array_slice($original, 5)];
                foreach ($records['Pets'] as &$pet) {
                    if ($pet[1] === $original[0]) $pet[1] = $name;
                }
                unset($pet);
            }
        }
    }
    checkShopMaintenance($data, $next);
    checkAppointmentChanges($data['shop']['records'][APPOINTMENTS], $next['records'][APPOINTMENTS], $data);
    auditShopSave($data, $account, $next);
    $data['shop'] = $next;
    $data['revision']++;
}

function validStaffText(mixed $value, bool $required = false): bool
{
    return is_string($value) && strlen($value) <= 2000 && (!$required || trim($value) !== '');
}

function validateStaffPet(mixed $entry, array $customers): array
{
    if (!is_array($entry) || !validStaffText($entry[0] ?? null, true) ||
        !in_array($entry[1] ?? null, array_column($customers, 0), true) ||
        !validStaffText($entry[2] ?? null, true) || !validStaffText($entry[3] ?? null) ||
        !validStaffText($entry[4] ?? null) || !is_string($entry[5] ?? null) ||
        ($entry[5] !== '' && !preg_match('~\A(?:assets/catalog-[1-6]\.jpg|data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*)\z~', $entry[5]))) {
        authResponse(422, 'Check the pet details, owner and picture.');
    }
    return [trim($entry[0]), $entry[1], trim($entry[2]), $entry[3], $entry[4], $entry[5]];
}

function validateStaffCustomer(mixed $entry): array
{
    if (!is_array($entry) || !validStaffText($entry[0] ?? null, true) || !validStaffText($entry[1] ?? null) ||
        !validStaffText($entry[2] ?? null) || !in_array($entry[4] ?? null, ['Active', 'Inactive'], true)) {
        authResponse(422, 'Check the customer name, contact details and status.');
    }
    $phone = $entry[1];
    $email = $entry[2];
    if (($phone !== '' && (!preg_match('/\A[+0-9 ().-]+\z/', $phone) ||
            !preg_match('/\A\d{7,15}\z/', preg_replace('/\D/', '', $phone)))) ||
        ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL))) {
        authResponse(422, 'Enter a valid phone number and email address.');
    }
    return [trim($entry[0]), $phone, $email, $entry[4]];
}

function ensureStaffRecordUnique(array $rows, string $name, string $email, ?int $index): void
{
    foreach ($rows as $i => $row) {
        if ($i === $index) continue;
        if (strcasecmp($row[0], $name) === 0 || ($email !== '' && strcasecmp($row[2] ?? '', $email) === 0)) {
            authResponse(409, 'That name or email is already in use.');
        }
    }
}

// Records a cash checkout under the shop lock and returns the same receipt if the request is retried.
// Validate earliest expiry allocation
function remsValidateFefo(array $products, array $lines): void
{
    $today = manilaNow()->format('Y-m-d');
    $byId = array_column($products, null, 6);

    $requested = [];
    $allocated = [];

    $batchKey = static function (array $product): array {
        return [
            strtolower(trim($product[0])),
            strtolower(trim($product[1])),
            $product[8]['unit'] ?? '',
            (int) round($product[2] * 100)
        ];
    };

    foreach ($lines as $line) {

        if (!is_array($line) ||
            !isset($line[0], $line[1]) ||
            !is_string($line[0]) ||
            !is_int($line[1]) ||
            $line[1] < 1 ||
            !isset($byId[$line[0]]) ||
            isset($requested[$line[0]])) {

            authResponse(422, 'Invalid cart items.');
        }

        [$id, $quantity] = $line;

        $requested[$id] = $quantity;

        $key = $batchKey($byId[$id]);

        $batches = array_filter(
            $products,
            static function (array $product) use ($key, $batchKey, $today): bool {

                $expiry =
                    $product[8]['expiryDate'] ?? '';

                return $batchKey($product) === $key &&
                    $product[3] > 0 &&
                    ($expiry === '' || $expiry >= $today);
            }
        );

        usort(
            $batches,
            static function (array $a, array $b): int {

                $expiryA =
                    ($a[8]['expiryDate'] ?? '')
                    ?: '9999-12-31';

                $expiryB =
                    ($b[8]['expiryDate'] ?? '')
                    ?: '9999-12-31';

                return strcmp($expiryA, $expiryB)
                    ?: strcmp($a[6], $b[6]);
            }
        );

        $needed = $quantity;

        foreach ($batches as $batch) {

            if ($needed <= 0) break;

            $batchId = $batch[6];

            $used = $allocated[$batchId] ?? 0;

            $available = (int) $batch[3] - $used;

            $take = min($available, $needed);

            if ($take <= 0) continue;

            $allocated[$batchId] = $used + $take;

            $needed -= $take;
        }

        if ($needed > 0) {

            authResponse(
                409,
                'Insufficient unexpired stock.'
            );
        }
    }

    ksort($requested);
    ksort($allocated);

    if ($requested !== $allocated) {

        authResponse(
            409,
            'Stock batches changed. Refresh the cart and select the products again.'
        );
    }
}
function completeCashSale(array &$data, array $account, array $sale): array
{
    $id = $sale['id'] ?? null;
    $discountType = $sale['discountType'] ?? null;
    $cash = $sale['cash'] ?? null;
    $total = $sale['total'] ?? null;
    $lines = $sale['lines'] ?? null;
    if (!is_string($id) || !preg_match('/\A#TRX-[A-Z0-9]{10}\z/', $id) ||
        !in_array($discountType, ['', 'senior', 'pwd'], true) ||
        !is_int($cash) || $cash < 0 || !is_int($total) || $total < 0 ||
        !is_array($lines) || !array_is_list($lines) || !$lines) {
        authResponse(422, 'Check the cart, discount and cash amount.');
    }
    $fingerprint = hash('sha256', json_encode($sale, JSON_THROW_ON_ERROR));
    $previous = $data['cashSales'][$id] ?? null;
    $reports = $data['shop']['records']['Reports'] ?? [];
    if ($previous !== null) {
        if ($previous['staff'] !== $account['username'] || $previous['fingerprint'] !== $fingerprint) {
            authResponse(409, 'This checkout reference is already in use.');
        }
        return $previous['receipt'];
    }
    if (in_array($id, array_column($reports, 0), true)) authResponse(409, 'This checkout reference is already in use.');
    requireModuleOnline($data, 'pos');
    if ($data['shop'] === null) authResponse(409, 'Ask the admin to open the dashboard first.');

    $next = $data['shop'];
    $productIndexes = array_column($next['products'], null, 6);
    $items = [];
    $descriptions = [];
    $subtotal = 0;
    foreach ($lines as $line) {
        if (!is_array($line) || !array_is_list($line) || count($line) !== 2 ||
            !is_string($line[0]) || !is_int($line[1]) || $line[1] < 1 || !isset($productIndexes[$line[0]])) {
            authResponse(422, 'Check the products and quantities in the cart.');
        }
        [$productId, $quantity] = $line;
        $product = $productIndexes[$productId];

        unset($productIndexes[$productId]);

        // Check expiration date
        $expiryDate = $product[8]['expiryDate'] ?? '';

        $today = manilaNow()->format('Y-m-d');

        // Prevent selling expired products
        if ($expiryDate !== '' && $expiryDate < $today) {
            authResponse(
                422,
                'Cannot sell ' . $product[0] .
                ' because this product is already expired.'
            );
        }

        // Check available stock
        if ($product[3] < $quantity) {
            authResponse(
                409,
                'Stock changed. Review the cart and try again.'
            );
        }
        $unit = $product[8]['unit'] ?? '';
        $label = $product[0] . ($unit !== '' ? ' · ' . $unit : '');
        $price = (int) round($product[2] * 100);
        $subtotal += $price * $quantity;
        $items[] = ['label' => $label, 'quantity' => $quantity, 'price' => $price];
        $descriptions[] = $quantity . ' × ' . $label;
        $remainingStock[$productId] = $product[3] - $quantity;
    }
    $discount = $discountType === '' ? 0 : (int) round($subtotal / 5);
    if ($total !== $subtotal - $discount) authResponse(409, 'The total changed. Review the cart and try again.');
    if ($cash < $total) authResponse(422, 'Cash received must cover the total.');

    // Validate FEFO before deducting stock
    remsValidateFefo($next['products'], $lines);

    // Deduct the exact validated batches
    foreach ($next['products'] as &$product) {
        $product[3] =
            $remainingStock[$product[6] ?? '']
            ?? $product[3];
    }

    unset($product);

    unset($product);
    unset($product);
    $date = manilaNow()->format('Y-m-d');
    $receipt = compact('id', 'date', 'items', 'subtotal', 'discountType', 'discount', 'total', 'cash');
    $next['records']['Reports'] = [[$id, 'Walk-in', $date, implode(', ', $descriptions), $total / 100], ...$reports];
    auditShopSave($data, $account, $next);
    $data['shop'] = $next;
    $data['cashSales'][$id] = ['staff' => $account['username'], 'fingerprint' => $fingerprint, 'receipt' => $receipt];
    $data['revision']++;
    return $receipt;
}

// Validates the sale reference and returns an attached receipt only for a recorded transaction.
// Download saved sales receipt
function downloadStoredSaleReceipt(): never
{
    $id = $_POST['id'] ?? '';

    if (
        !is_string($id) ||
        !preg_match('/\A#TRX-[A-Z0-9]{10}\z/', $id)
    ) {
        authResponse(
            422,
            'Choose a valid Point of Sale transaction.'
        );
    }

    $result = withShopData(
        false,
        static function (array $data) use ($id): array {

            requireModuleOnline($data, 'system');

            // Check transaction
            $reports = $data['shop']['records']['Reports'] ?? [];

            if (!in_array($id, array_column($reports, 0), true)) {

                authResponse(
                    404,
                    'The completed sale could not be found.'
                );
            }

            // Get original transaction
            $sale = $data['cashSales'][$id] ?? null;

            if (
                is_array($sale) &&
                isset($sale['receipt']) &&
                is_array($sale['receipt'])
            ) {

                $receipt = $sale['receipt'];

                $receipt['cashier'] =
                    $sale['staff'] ?? 'Not recorded';

                return [
                    'receiptData' => $receipt
                ];
            }

            // Support old PDF receipts
            $receipt = $data['saleReceipts'][$id] ?? null;

            if ($receipt !== null) {

                return [
                    'receipt' => $receipt
                ];
            }

            authResponse(
                404,
                'No receipt is available for this transaction.'
            );
        }
    );

    authResponse(200, '', $result);
}

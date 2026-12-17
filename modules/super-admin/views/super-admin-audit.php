<?php
// Server-rendered Super Admin audit page with validated filters, escaped event text and paginated results.
if (empty($isSuperAdmin)) {
    http_response_code(404);
    exit;
}

$escape = static fn(string $value): string => htmlspecialchars($value, ENT_QUOTES, 'UTF-8');
$filters = [];
foreach (['query', 'role', 'staffRole', 'area', 'event', 'range'] as $field) {
    $value = $_GET[$field] ?? '';
    $filters[$field] = is_string($value) && strlen($value) <= 240 ? trim($value) : '';
}
$filters['export'] = '';
$page = filter_input(INPUT_GET, 'page', FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]) ?: 1;
$roleLabels = ['admin' => 'Administrator', 'staff' => 'Staff', 'customer' => 'Customer', 'super_admin' => 'Super Admin', 'system' => 'System'];
$staffRoleLabels = [
    'cashier' => 'Cashier',
    'inventory' => 'Inventory Staff',
    'booking' => 'Booking Staff',
    'unassigned' => 'Unassigned Staff'
];

if ($filters['role'] !== 'staff' || !isset($staffRoleLabels[$filters['staffRole']])) {
    $filters['staffRole'] = '';
}

$ranges = ['today' => 'Today', 'week' => 'Last 7 days', 'month' => 'This month'];
try {
    $logs = auditLogResult(remsAllWorkspaceAuditEntries(), $filters, $page);
} catch (RuntimeException | JsonException $error) {
    error_log('REMS Super Admin audit logs: ' . $error->getMessage());
    $logs = null;
}
$pageLink = static fn(int $number): string => '?' . http_build_query(
    ['maintenance' => 'audit', 'page' => $number] + array_filter($filters, static fn(string $value): bool => $value !== '')
);
?>
<h1>Audit Logs</h1>
<p class="subtitle">Activity appears newest first. Times are shown in Manila time.</p>
<?php if ($logs === null): ?>
    <p role="alert">Audit logs are temporarily unavailable.</p>
<?php else: ?>
    <!-- Audit filters travel in GET parameters so pagination can retain the chosen criteria. -->
    <form method="get" id="rems-super-admin-audit-filters" class="history-filters" aria-label="Audit log filters">
        <input type="hidden" name="maintenance" value="audit">
        <div class="history-filter-options">
            <label>Search <input class="filter" type="search" name="query" maxlength="80"
                    value="<?= $escape($filters['query']) ?>"></label>
            <div class="rems-audit-nested-role">
                <span class="rems-role-label">Role</span>

                <input type="hidden" name="role" value="<?= $escape($filters['role']) ?>">
                <input type="hidden" name="staffRole" value="<?= $escape($filters['staffRole']) ?>">

                <button type="button" class="filter rems-role-trigger"
                    aria-haspopup="menu" aria-expanded="false" aria-controls="rems-role-menu">
                    <span data-role-current><?= $escape($roleLabels[$filters['role']] ?? 'All roles') ?></span>
                    <span class="rems-role-arrow" aria-hidden="true"></span>
                </button>

                <div id="rems-role-menu" class="rems-role-menu" role="menu" aria-label="Role" hidden>
                    <?php foreach (['' => 'All roles'] + $roleLabels as $value => $name): ?>
                        <button type="button" role="menuitem" data-main-role="<?= $escape($value) ?>"
                            <?php if ($value === 'staff'): ?>aria-haspopup="menu" aria-expanded="false" aria-controls="rems-staff-menu"<?php endif; ?>>
                            <span><?= $escape($name) ?></span>
                            <?php if ($value === 'staff'): ?>
                                <span aria-hidden="true" class="rems-role-side-arrow"></span>
                            <?php endif; ?>
                        </button>
                    <?php endforeach; ?>
                </div>

                <div id="rems-staff-menu" class="rems-role-menu rems-staff-menu" role="menu" aria-label="Staff roles" hidden>
                    <?php foreach (['' => 'All Staff'] + $staffRoleLabels as $value => $name): ?>
                        <button type="button" role="menuitem" data-sub-role="<?= $escape($value) ?>">
                            <?= $escape($name) ?>
                        </button>
                    <?php endforeach; ?>
                </div>
            </div>

            <?php foreach (['area' => 'Module', 'event' => 'Event', 'range' => 'Date range'] as $field => $label): ?>
                <label><?= $label ?>
                    <select class="filter" name="<?= $field ?>">
                        <option value="">All</option>
                        <?php $choices = $field === 'role' ? $roleLabels : ($field === 'range' ? $ranges : array_combine($logs['facets'][$field], $logs['facets'][$field])); ?>
                        <?php foreach ($choices as $value => $name): ?>
                            <option value="<?= $escape((string) $value) ?>" <?= $filters[$field] === (string) $value ? 'selected' : '' ?>><?= $escape($field === 'role' ? ($roleLabels[$value] ?? $name) : $name) ?></option>
                        <?php endforeach; ?>
                    </select>
                </label>



            <?php endforeach; ?>
            <button type="submit" class="primary">Apply Filters</button>
            <a class="rems-audit-clear" href="?maintenance=audit">Clear filters</a>
        </div>
    </form>
    <div id="rems-audit-table-scroll" class="maintenance-history-table" tabindex="0" aria-label="Scrollable audit activity">
        <table aria-label="Audit activity">
            <thead>
                <tr>
                    <th scope="col">Date and time</th>
                    <th scope="col">Account</th>
                    <th scope="col">Role</th>
                    <th scope="col">Module</th>
                    <th scope="col">Activity</th>
                    <th scope="col">Status</th>
                </tr>
            </thead>
            <tbody>
                <?php foreach ($logs['entries'] as $entry): ?>
                    <tr>
                        <td><?= $formatChangeTime($entry['timestamp']) ?></td>
                        <td><?= $escape($entry['account']) ?></td>
                        <td><?= $escape($entry['role'] === 'staff'
    ? ($staffRoleLabels[$entry['staffRole'] ?? ''] ?? 'Staff')
    : ($roleLabels[$entry['role']] ?? $entry['role'])) ?></td>
                        <td><?= $escape($entry['area']) ?></td>
                        <td class="maintenance-history-reason"><?= $escape($entry['activity']) ?></td>
                        <td><?= $escape($entry['status']) ?></td>
                    </tr>
                <?php endforeach; ?>
                <?php if (!$logs['entries']): ?>
                    <tr>
                        <td colspan="6">No matching audit activity.</td>
                    </tr><?php endif; ?>
            </tbody>
        </table>
    </div>
    <?php
        $lastPage = max(1, (int)$logs['pages']);
$currentPage = max(1, min($lastPage, (int)$logs['page']));

$visiblePages = $lastPage <= 7
    ? range(1, $lastPage)
    : array_values(array_unique(array_merge(
        [1],
        range(max(1, $currentPage - 1), min($lastPage, $currentPage + 1)),
        [$lastPage]
    )));

sort($visiblePages);
?>

    <nav id="rems-audit-pagination" aria-label="Audit log pages">
        <span class="rems-audit-page-info">
            Page <?= $currentPage ?> of <?= $lastPage ?>
        </span>

        <div class="rems-audit-page-buttons">
            <?php if ($currentPage > 1): ?>
                <a href="<?= $escape($pageLink($currentPage - 1)) ?>" aria-label="Previous page">&lsaquo;</a>
            <?php else: ?>
                <span class="page-disabled" aria-disabled="true">&lsaquo;</span>
            <?php endif; ?>

            <?php $previous = 0; ?>
            <?php foreach ($visiblePages as $number): ?>
                <?php if ($previous > 0 && $number > $previous + 1): ?>
                    <span class="page-ellipsis">&hellip;</span>
                <?php endif; ?>

                <?php if ($number === $currentPage): ?>
                    <span class="page-active" aria-current="page"><?= $number ?></span>
                <?php else: ?>
                    <a href="<?= $escape($pageLink($number)) ?>"><?= $number ?></a>
                <?php endif; ?>

                <?php $previous = $number; ?>
            <?php endforeach; ?>

            <?php if ($currentPage < $lastPage): ?>
                <a href="<?= $escape($pageLink($currentPage + 1)) ?>" aria-label="Next page">&rsaquo;</a>
            <?php else: ?>
                <span class="page-disabled" aria-disabled="true">&rsaquo;</span>
            <?php endif; ?>
        </div>
    </nav>
<?php endif; ?>
<script src="assets/js/super-admin/audit-filters.js?v=2" defer></script>

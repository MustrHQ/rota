<?php
require_once __DIR__ . '/../helpers.php';
require_admin();
require_once __DIR__ . '/../report_hours.php';
require_once __DIR__ . '/../insights.php';

header('Cache-Control: private, no-store');
$now = new DateTimeImmutable('now', app_tz());
$periods = report_periods($now);
$owner = (int) $_SESSION['admin_id'];
$manager = report_manager(db(), $owner);
$settings = ($_GET['settings'] ?? '') === 'manager';
$export = $_GET['export'] ?? '';
$print = false;

try {
    [$from, $to] = report_dates($_GET, $periods);
    $selected = filter_var($_GET['staff'] ?? 0, FILTER_VALIDATE_INT, ['options'=>['min_range'=>0]]);
    if ($selected === false) throw new InvalidArgumentException('Choose an employee or the whole team.');
    $report = report_data(db(), $from, $to, $selected);
} catch (InvalidArgumentException $error) {
    http_response_code(400);
    admin_header('Reports', 'reports.php');
    echo '<div class="panel" role="alert">'.e($error->getMessage()).' <a href="reports.php">Reset filters</a></div>';
    admin_footer();
    exit;
}
$dates = http_build_query(['from'=>$from,'to'=>$to]);
$query = $dates . '&staff=' . $selected;
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    csrf_token();
    csrf_check();
    try {
        if (!$manager['installed']) throw new InvalidArgumentException('Run the database update to save manager details.');
        save_report_manager(db(), $owner, $_POST);
        flash_set('Manager details saved for your reports.');
        header('Location: reports.php?' . $query, true, 303);
        exit;
    } catch (InvalidArgumentException $error) {
        $settings = true;
        $export = '';
        flash_set($error->getMessage(), 'err');
        if (is_string($_POST['manager'] ?? null)) $managerDraft = $_POST['manager'];
        try { $draftLines = report_strokes(is_string($_POST['strokes'] ?? null) ? $_POST['strokes'] : ''); }
        catch (InvalidArgumentException $ignored) { $draftLines = []; }
    }
}

$activePeriod = $_GET['period'] ?? array_search([$from,$to], array_map(static function ($period) {
    return [$period[1],$period[2]];
}, $periods), true);
$file = 'MustrHQ-' . ($selected ? 'staff-' . $selected : 'team') . '-' . $from . '-to-' . $to;
if ($export === 'csv') {
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="' . $file . '.csv"');
    report_csv(fopen('php://output','w'), $report);
    exit;
}
if ($export === 'pdf') {
    require_once __DIR__ . '/../report_pdf.php';
    try {
        $pdf = (new HoursPdf($manager, $now))->render($report);
        header('Content-Type: application/pdf');
        header('Content-Disposition: attachment; filename="' . $file . '.pdf"');
        header('Content-Length: ' . strlen($pdf));
        echo $pdf;
        exit;
    } catch (UnexpectedValueException $error) {
        // Browser fonts can preserve scripts outside the PDF core font repertoire.
        $print = true;
        flash_set('Choose Save as PDF in the print window to keep all characters in this report.');
    }
}

$people = $report['people'];
$totals = $report['totals'];
$person = $selected ? $people[$selected] : null;
$names = array_count_values(array_column($report['staff'], 'name'));
$label = static function ($p) use ($names) {
    return $p['name'] . ($names[$p['name']] > 1 ? ' #' . $p['id'] : '') . (!$p['is_active'] ? ' (inactive)' : '');
};
admin_header('Reports', 'reports.php', 'Review completed shifts and estimated gross pay before payroll');
flash_render();
?>
<link rel="stylesheet" href="../assets/reports.css<?= asset_v('reports.css') ?>">
<div class="hours" data-autoprint="<?= (int)$print ?>">
    <section class="panel hours-tools">
        <div class="panel-head">
            <h2>Report period</h2>
            <a href="#report-manager" id="manager-link">Manager settings</a>
        </div>
        <nav class="actions" aria-label="Report periods">
            <?php foreach ($periods as $key=>[$title,$start,$end]):
                $active = $key === $activePeriod; ?>
                <a class="btn small<?= $active ? '' : ' ghost' ?>" href="?period=<?= e($key) ?>&amp;staff=<?= $selected ?>"
                   title="<?= e(report_period_label($start,$end)) ?>" <?= $active ? 'aria-current="true"' : '' ?>><?= e($title) ?></a>
            <?php endforeach; ?>
        </nav>
        <form class="filters" method="get" action="reports.php">
            <label class="field">From<input type="date" required name="from" value="<?= e($from) ?>"></label>
            <label class="field">To<input type="date" required name="to" value="<?= e($to) ?>"></label>
            <label class="field hours-choice">Staff
                <select name="staff">
                    <option value="0">Whole team</option>
                    <?php foreach ($report['staff'] as $s): ?>
                        <option value="<?= (int)$s['id'] ?>" <?= $selected === (int)$s['id'] ? 'selected' : '' ?>><?= e($label($s)) ?></option>
                    <?php endforeach; ?>
                </select>
            </label>
            <button class="btn" type="submit">View report</button>
        </form>
    </section>

    <details class="panel hours-tools" id="report-manager" <?= $settings ? 'open' : '' ?>>
        <summary>Manager settings<?= $manager['name'] !== '' ? ' · '.e($manager['name']) : '' ?></summary>
        <?php if (!$manager['installed']): ?>
            <p><a href="upgrade.php">Run the database update</a> to save manager details.</p>
        <?php else: ?>
            <form method="post" action="?<?= e($query) ?>" id="manager-form">
                <?= csrf_field() ?>
                <p>Your saved name appears on every team and staff statement you generate from this account.</p>
                <label>Manager name<input type="text" name="manager" maxlength="90" value="<?= e($managerDraft ?? $manager['name']) ?>"></label>
                <input type="hidden" name="strokes" value="<?= e(json_encode($draftLines ?? $manager['strokes'])) ?>">
                <div class="actions"><strong>Optional signature</strong>
                    <button type="button" id="clear-signature" class="btn small ghost">Clear signature</button>
                </div>
                <canvas id="signature-pad" width="500" height="125" aria-label="Draw your signature with a mouse, pen or finger"></canvas>
                <label><input type="checkbox" name="include_signature" value="1" <?= $manager['enabled'] ? 'checked' : '' ?>>
                    Add my signature automatically to all PDFs and printed reports I generate</label>
                <p>Leave this off for a blank signature line. To remove your saved signature, clear the box and save.</p>
                <button class="btn" type="submit">Save manager details</button>
            </form>
        <?php endif; ?>
    </details>

    <article class="panel" id="hours-report">
        <img class="hours-logo" src="../assets/logo-primary.svg" alt="MustrHQ">
        <div class="panel-head">
            <div>
                <?php if ($person): ?><a class="hours-tools" href="?<?= e($dates) ?>">← Whole team</a><?php endif; ?>
                <h2><?= $person ? 'Hours statement' : 'Team hours &amp; pay' ?></h2>
                <div><?= e($report['period']) ?></div>
            </div>
            <div class="actions hours-tools">
                <a class="btn ghost" href="?<?= e($query) ?>&amp;export=csv">CSV</a>
                <button type="button" class="btn ghost" id="print-hours">Print</button>
                <a class="btn" href="?<?= e($query) ?>&amp;export=pdf">Download <?= $person ? 'staff' : 'team' ?> PDF</a>
            </div>
        </div>
        <?php if ($person): ?>
            <div class="hours-id">
                <?= staff_avatar($person) ?>
                <div><strong><?= e($label($person)) ?></strong>
                    <div><?= e(implode(' · ', array_merge($person['roles'], [report_amount($person['rate']).' per hour']))) ?></div>
                </div>
            </div>
        <?php endif; ?>
        <div class="hours-stats">
            <div>Hours worked<b><?= report_duration($totals['seconds']) ?></b><?= report_decimal($totals['seconds']) ?> decimal hours</div>
            <div>Completed shifts<b><?= $totals['shifts'] ?></b><?= $person ? $person['days'].($person['days']===1 ? ' day worked' : ' days worked') : count($people).' staff' ?></div>
            <?php if ($person): ?>
                <div>Average shift<b><?= report_duration($person['average']) ?></b>Longest <?= report_duration($person['longest']) ?></div>
            <?php endif; ?>
            <div>Estimated gross pay<b><?= e(report_amount($totals['gross'])) ?></b>Before deductions</div>
        </div>
        <?php if ($checks = report_checks($totals)): ?>
            <p class="hours-warning"><strong>Check before paying</strong> · <?= e(implode(' · ', $checks)) ?>.
                <a class="hours-tools" href="timesheets.php?<?= e($query) ?>">Review timecards</a>
            </p>
        <?php endif; ?>
        <?php if ($person): ?>
            <div class="hours-scroll" role="region" tabindex="0" aria-label="Shift detail">
                <table class="hours-detail">
                    <thead><tr><th>Date</th><th>Brand</th><th>In</th><th>Out</th><th>Hours</th><th>Notes</th></tr></thead>
                    <?php if (!$person['weeks']): ?><tbody><tr><td colspan="6">No completed shifts in this period.</td></tr></tbody><?php endif; ?>
                    <?php foreach ($person['weeks'] as $monday=>$week): ?>
                        <tbody>
                            <tr class="hours-week"><th scope="rowgroup" colspan="6">Week of <?= (new DateTimeImmutable($monday))->format('D j M Y') ?></th></tr>
                            <?php foreach ($week['rows'] as $row): ?>
                                <tr>
                                    <td><?= (new DateTimeImmutable($row['date']))->format('D j M') ?></td>
                                    <td><?= e($row['brand']) ?></td>
                                    <td><?= e($row['in']) ?></td><td><?= e($row['out']) ?></td>
                                    <td><?= report_duration($row['seconds']) ?></td><td><?= e($row['notes']) ?></td>
                                </tr>
                            <?php endforeach; ?>
                            <tr class="hours-sub"><th scope="row" colspan="4">Week total</th><td><?= report_duration($week['seconds']) ?></td><td></td></tr>
                        </tbody>
                    <?php endforeach; ?>
                </table>
            </div>
            <p class="hours-note">A +1 clock-out finishes the following day. Each shift belongs to its clock-in date.</p>
        <?php else: ?>
            <div class="hours-scroll" role="region" tabindex="0" aria-label="Team breakdown">
                <table class="hours-team">
                    <thead><tr><th>Employee</th><th>Shifts</th><th>Days</th><th>Hours</th><th>Decimal</th><th>Rate</th><th>Gross pay</th><th class="hours-tools">Statement</th></tr></thead>
                    <tbody>
                    <?php if (!$people): ?><tr><td colspan="8">No employees in this period.</td></tr><?php endif; ?>
                    <?php foreach ($people as $id=>$p): $url = '?'.$dates.'&staff='.$id; ?>
                        <tr>
                            <th scope="row"><a href="<?= e($url) ?>"><?= e($label($p)) ?></a>
                                <?php if ($flags = report_checks($p)): ?><small><?= e(implode(' · ', $flags)) ?></small><?php endif; ?>
                            </th>
                            <td><?= $p['shifts'] ?></td><td><?= $p['days'] ?></td>
                            <td><?= report_duration($p['seconds']) ?></td><td><?= report_decimal($p['seconds']) ?></td>
                            <td><?= e(report_amount($p['rate'])) ?></td><td><strong><?= e(report_amount($p['gross'])) ?></strong></td>
                            <td class="hours-tools"><a aria-label="PDF for <?= e($label($p)) ?>" href="<?= e($url) ?>&amp;export=pdf">PDF</a></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                    <tfoot><tr>
                        <th scope="row">Team total</th><td><?= $totals['shifts'] ?></td><td></td>
                        <td><?= report_duration($totals['seconds']) ?></td><td><?= report_decimal($totals['seconds']) ?></td>
                        <td></td><td><?= e(report_amount($totals['gross'])) ?></td><td class="hours-tools"></td>
                    </tr></tfoot>
                </table>
            </div>
        <?php endif; ?>
        <p class="hours-note">Pay uses recorded seconds at current hourly rates, rounded once per employee. Decimal hours are rounded for display.
            Times are in <?= e(APP_TZ) ?>. Generated <?= $now->format('j M Y, H:i') ?>.</p>
        <div class="hours-sign">
            <?php if ($person): ?><div>Employee signature</div><?php endif; ?>
            <div>
                <?php if ($manager['enabled']): ?>
                    <svg viewBox="0 0 500 125" role="img" aria-label="Saved manager signature">
                        <?php foreach ($manager['strokes'] as $line): ?>
                            <polyline fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"
                                points="<?= e(implode(' ', array_map(static function ($xy) { return implode(',', $xy); }, $line))) ?>"/>
                        <?php endforeach; ?>
                    </svg>
                <?php endif; ?>
                Manager signature<?= $manager['name'] !== '' ? ' · '.e($manager['name']) : '' ?>
            </div>
            <div>Date</div>
        </div>
    </article>
    <?php if ($report['brands']): ?>
        <section class="panel hours-tools">
            <h2>Labour cost by brand</h2>
            <div class="hours-scroll">
                <table>
                    <thead><tr><th>Brand</th><th>Hours</th><th>Decimal</th><th>Gross pay</th></tr></thead>
                    <tbody>
                    <?php foreach ($report['brands'] as $brand): ?>
                        <tr><th scope="row"><?= e($brand['name']) ?></th><td><?= report_duration($brand['seconds']) ?></td>
                            <td><?= report_decimal($brand['seconds']) ?></td><td><?= e(report_amount($brand['gross'])) ?></td></tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        </section>
    <?php endif; ?>
</div>
<script src="../assets/reports.js<?= asset_v('reports.js') ?>"></script>
<?php admin_footer(); ?>

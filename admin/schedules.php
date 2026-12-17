<?php
require_once __DIR__ . '/../helpers.php';
require_admin();

$DAYS = [1 => 'Monday', 2 => 'Tuesday', 3 => 'Wednesday', 4 => 'Thursday', 5 => 'Friday', 6 => 'Saturday', 7 => 'Sunday'];

/* ----------------------------- actions ----------------------------- */
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    csrf_check();
    $staffId = (int) ($_POST['staff_id'] ?? 0);
    if ($staffId > 0) {
        $sched = $_POST['sched'] ?? [];   // dow => "1" if scheduled
        $start = $_POST['start'] ?? [];
        $end   = $_POST['end'] ?? [];

        $up = db()->prepare(
            'INSERT INTO schedules (staff_id, dow, expected_start, expected_end)
             VALUES (?,?,?,?)
             ON DUPLICATE KEY UPDATE expected_start = VALUES(expected_start), expected_end = VALUES(expected_end)'
        );
        $del = db()->prepare('DELETE FROM schedules WHERE staff_id = ? AND dow = ?');

        foreach ($DAYS as $dow => $label) {
            $on = !empty($sched[$dow]);
            $st = trim($start[$dow] ?? '');
            $en = trim($end[$dow] ?? '');
            if ($on && preg_match('/^\d{2}:\d{2}$/', $st)) {
                $enVal = preg_match('/^\d{2}:\d{2}$/', $en) ? $en . ':00' : null;
                $up->execute([$staffId, $dow, $st . ':00', $enVal]);
            } else {
                $del->execute([$staffId, $dow]);
            }
        }
        flash_set('Schedule saved.');
    }
    header('Location: schedules.php?staff=' . $staffId);
    exit;
}

/* ----------------------------- data (overview + export) ------------- */
$activeStaff = db()->query('SELECT id, name FROM staff WHERE is_active = 1 ORDER BY name')->fetchAll();

$rota = []; // staff_id => dow => "HH:MM" or "HH:MM–HH:MM"
foreach (db()->query('SELECT staff_id, dow, expected_start, expected_end FROM schedules')->fetchAll() as $r) {
    $s  = substr($r['expected_start'], 0, 5);
    $en = $r['expected_end'] ? substr($r['expected_end'], 0, 5) : '';
    $rota[(int) $r['staff_id']][(int) $r['dow']] = $en !== '' ? ($s . '–' . $en) : $s;
}

/* CSV export of the whole rota */
if (($_GET['export'] ?? '') === 'csv') {
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="rota.csv"');
    $out = fopen('php://output', 'w');
    fputcsv($out, array_merge(['Staff'], array_values($DAYS)));
    foreach ($activeStaff as $s) {
        $row = [$s['name']];
        foreach ($DAYS as $dow => $label) {
            $row[] = $rota[(int) $s['id']][$dow] ?? '';
        }
        fputcsv($out, $row);
    }
    fclose($out);
    exit;
}

/* Weekly pattern preview. Keep the recurring schedule separate from dated area drafts. */
if (($_GET['view'] ?? '') === 'print') {
    require_once __DIR__ . '/../rota_share.php';
    header('Cache-Control: private, no-store');
    $today = new DateTimeImmutable('today', app_tz());
    $start = $today->modify('-' . $today->format('w') . ' days')->format('Y-m-d');
    $roles = [];
    foreach (db()->query('SELECT sr.staff_id, r.name FROM staff_roles sr JOIN roles r ON r.id=sr.role_id
            WHERE r.is_active=1 ORDER BY r.name') as $row) {
        $roles[$row['staff_id']][] = $row['name'];
    }
    $staff = [];
    foreach ($activeStaff as $s) {
        $staff[] = ['name'=>$s['name'], 'job'=>count($roles[$s['id']] ?? []) > 1 ? 'Multiple roles' : ($roles[$s['id']][0] ?? ''), 'week'=>$rota[$s['id']] ?? []];
    }
    ?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title><?= e(APP_NAME) ?> · Weekly rota</title>
<?php rota_share_assets(['start'=>$start, 'staff'=>$staff]); ?>
</head>
<body>
<noscript>Enable JavaScript to preview the rota or <a href="schedules.php?export=csv">download the CSV</a>.</noscript>
</body>
</html>
    <?php
    exit;
}

/* ----------------------------- per-staff editor -------------------- */
$staffId = (int) ($_GET['staff'] ?? 0);

$existing = [];
if ($staffId) {
    $q = db()->prepare('SELECT dow, expected_start, expected_end FROM schedules WHERE staff_id = ?');
    $q->execute([$staffId]);
    foreach ($q->fetchAll() as $r) {
        $existing[(int) $r['dow']] = [
            'start' => substr($r['expected_start'], 0, 5),
            'end'   => $r['expected_end'] ? substr($r['expected_end'], 0, 5) : '',
        ];
    }
}

admin_header('Rota', 'schedules.php', 'Expected start times, and the weekly rota to share');
flash_render();
?>

<div class="panel">
    <div class="panel-head"><h2>Weekly rota</h2>
        <div class="actions">
            <a class="btn small ghost" href="schedules.php?view=print" target="_blank" rel="noopener">Print / PDF / JPG</a>
            <a class="btn small ghost" href="schedules.php?export=csv">CSV</a>
        </div>
    </div>
    <?php if (!$activeStaff): ?>
        <p class="muted">No active staff yet.</p>
    <?php else: ?>
    <div class="rota-scroll">
    <div class="table-wrap"><table class="grid">
        <thead><tr><th>Staff</th><?php foreach ($DAYS as $d): ?><th><?= e(substr($d, 0, 3)) ?></th><?php endforeach; ?></tr></thead>
        <tbody>
        <?php foreach ($activeStaff as $s): $sid = (int) $s['id']; ?>
            <tr>
                <td><?= e($s['name']) ?></td>
                <?php foreach ($DAYS as $dow => $label): $cell = $rota[$sid][$dow] ?? ''; ?>
                    <td class="mono"><?= $cell !== '' ? e($cell) : '<span class="muted">·</span>' ?></td>
                <?php endforeach; ?>
            </tr>
        <?php endforeach; ?>
        </tbody>
    </table></div>
    </div>
    <?php endif; ?>
</div>

<div class="panel">
    <form method="get" class="filters">
        <div class="field" style="min-width:240px"><label>Staff member
            <select name="staff" onchange="this.form.submit()">
                <option value="0">Choose…</option>
                <?php foreach ($activeStaff as $s): ?>
                    <option value="<?= (int) $s['id'] ?>" <?= (int) $s['id'] === $staffId ? 'selected' : '' ?>><?= e($s['name']) ?></option>
                <?php endforeach; ?>
            </select>
        </label></div>
        <noscript><button class="btn" type="submit">Load</button></noscript>
    </form>

    <?php if (!$staffId): ?>
        <p class="muted">Pick someone to set the days and times they're normally expected to start.</p>
    <?php else: ?>
    <form method="post">
        <?= csrf_field() ?>
        <input type="hidden" name="staff_id" value="<?= $staffId ?>">
        <div class="table-wrap"><table class="grid">
            <thead><tr><th>Day</th><th>Scheduled</th><th>Expected start</th><th>Expected end (optional)</th></tr></thead>
            <tbody>
            <?php foreach ($DAYS as $dow => $label):
                $has = isset($existing[$dow]);
                $st  = $existing[$dow]['start'] ?? '';
                $en  = $existing[$dow]['end'] ?? '';
            ?>
                <tr>
                    <td data-label="Day"><?= e($label) ?></td>
                    <td data-label="Scheduled"><input type="checkbox" name="sched[<?= $dow ?>]" value="1" <?= $has ? 'checked' : '' ?>></td>
                    <td data-label="Expected start"><input type="time" name="start[<?= $dow ?>]" value="<?= e($st) ?>" style="max-width:160px;margin:0"></td>
                    <td data-label="Expected end (optional)"><input type="time" name="end[<?= $dow ?>]" value="<?= e($en) ?>" style="max-width:160px;margin:0"></td>
                </tr>
            <?php endforeach; ?>
            </tbody>
        </table></div>
        <div class="actions" style="margin-top:14px"><button class="btn" type="submit">Save schedule</button></div>
    </form>
    <?php endif; ?>
</div>

<div class="panel">
    <h2>How flagging works</h2>
    <p class="muted" style="max-width:70ch">
        On a scheduled day, a clock-in more than <strong><?= (int) GRACE_MINUTES ?> minutes</strong> after the expected start shows as <span class="badge late">Late</span> on the dashboard.
        If someone hasn't clocked in by <strong><?= (int) NOSHOW_AFTER_MINUTES ?> minutes</strong> past their expected start (or past their expected end, if set), they show as <span class="badge noshow">No-show</span>.
        Anyone without a schedule for the day is never flagged. Times are in <?= e(APP_TZ) ?>.
    </p>
</div>

<?php admin_footer(); ?>

<?php
/** Timecard reports use the clock-in day in the business timezone. */
function report_periods(DateTimeImmutable $today): array
{
    $date = $today->format('Y-m-d');
    $first = $today->modify('first day of this month');
    return [
        'week' => ['This week', $today->modify('monday this week')->format('Y-m-d'), $date],
        'seven' => ['Last 7 days', $today->modify('-6 days')->format('Y-m-d'), $date],
        'month' => ['This month to date', $first->format('Y-m-d'), $date],
        'lastmonth' => ['Last month', $first->modify('-1 month')->format('Y-m-d'), $first->modify('-1 day')->format('Y-m-d')],
        'ninety' => ['Last 90 days', $today->modify('-89 days')->format('Y-m-d'), $date],
    ];
}

function report_dates(array $input, array $periods): array
{
    $key = $input['period'] ?? (isset($input['from']) || isset($input['to']) ? 'custom' : 'week');
    if (is_string($key) && isset($periods[$key])) {
        return [$periods[$key][1], $periods[$key][2]];
    }
    $from = $input['from'] ?? '';
    $to = $input['to'] ?? '';
    foreach ([$from, $to] as $day) {
        if ($key !== 'custom' || !is_string($day) || !preg_match('/^\d{4}-\d\d-\d\d$/D', $day)
            || !checkdate((int) substr($day,5,2), (int) substr($day,8,2), (int) substr($day,0,4))) {
            throw new InvalidArgumentException('Choose valid start and end dates.');
        }
    }
    if ($from > $to) throw new InvalidArgumentException('The start date must come before or on the end date.');
    return [$from, $to];
}

function report_period_label(string $from, string $to): string
{
    $a = new DateTimeImmutable($from);
    $b = new DateTimeImmutable($to);
    return $a->format($a->format('Y') === $b->format('Y') ? 'j M' : 'j M Y') . ' – ' . $b->format('j M Y');
}

function report_duration(int $seconds): string
{
    return sprintf('%dh %02dm', intdiv($seconds,3600), intdiv($seconds%3600,60))
        . ($seconds%60 ? sprintf(' %02ds', $seconds%60) : '');
}

function report_amount(int $pence): string
{
    return CURRENCY . number_format($pence/100, 2);
}

function report_decimal(int $seconds): string
{
    return number_format($seconds/3600, 2, '.', '');
}

function report_data(PDO $db, string $from, string $to, int $selected = 0): array
{
    [$start] = local_day_range($from);
    [, $end] = local_day_range($to);
    $people = [];
    $staff = $db->query('SELECT id, name, hourly_rate, photo, is_active FROM staff ORDER BY name, id')->fetchAll();
    foreach ($staff as $person) {
        $id = (int) $person['id'];
        if ($selected && $id !== $selected) continue;
        $people[$id] = $person + [
            'rate'=>(int) round((float) $person['hourly_rate'] * 100), 'roles'=>[],
            'shifts'=>0, 'days'=>[], 'seconds'=>0, 'longest'=>0, 'weeks'=>[], 'brands'=>[],
            'open'=>0, 'invalid'=>0, 'overlap'=>false, 'last_out'=>'',
        ];
    }
    if ($selected && !$people) throw new InvalidArgumentException('That employee is unavailable. Choose an employee from the list.');
    foreach ($db->query('SELECT sr.staff_id, r.name FROM staff_roles sr JOIN roles r ON sr.role_id=r.id ORDER BY r.name') as $job) {
        if (isset($people[$job['staff_id']])) $people[$job['staff_id']]['roles'][] = $job['name'];
    }

    $query = $db->prepare('SELECT t.id,t.staff_id,t.clock_in,t.clock_out,t.brand_id,t.note,b.name AS brand
        FROM time_entries t LEFT JOIN brands b ON t.brand_id=b.id
        WHERE t.clock_in>=? AND t.clock_in<?' . ($selected ? ' AND t.staff_id=?' : '') .
        ' ORDER BY t.staff_id,t.clock_in,t.id');
    $query->execute($selected ? [$start,$end,$selected] : [$start,$end]);
    $brands = [];
    while ($r = $query->fetch()) {
        $id = (int) $r['staff_id'];
        if (!isset($people[$id])) continue;
        $p = &$people[$id];
        if ($r['clock_out'] === null) {
            $p['open']++;
            continue;
        }
        $secs = duration_seconds($r['clock_in'], $r['clock_out']);
        if (!$secs) {
            $p['invalid']++;
            continue;
        }
        $in = utc_to_local($r['clock_in']);
        $out = utc_to_local($r['clock_out']);
        $day = $in->format('Y-m-d');
        $offset = (int) (new DateTimeImmutable($day))->diff(new DateTimeImmutable($out->format('Y-m-d')))->days;
        $week = (clone $in)->modify('monday this week')->format('Y-m-d');
        $overlap = $r['clock_in'] < $p['last_out'];
        $p['last_out'] = max($p['last_out'], $r['clock_out']);
        $p['overlap'] = $p['overlap'] || $overlap;
        $p['shifts']++;
        $p['seconds'] += $secs;
        $p['longest'] = max($secs, $p['longest']);
        $p['days'][$day] = true;
        $bid = (int) $r['brand_id'];
        $p['brands'][$bid] = ($p['brands'][$bid] ?? 0) + $secs;
        if (!isset($brands[$bid])) $brands[$bid] = ['name'=>$r['brand'] ?? 'No brand','seconds'=>0,'gross'=>0];
        $brands[$bid]['seconds'] += $secs;
        $p['weeks'][$week]['seconds'] = ($p['weeks'][$week]['seconds'] ?? 0) + $secs;
        $time = static function ($dt) { return $dt->format($dt->format('s') === '00' ? 'H:i' : 'H:i:s'); };
        $p['weeks'][$week]['rows'][] = [
            'date'=>$day, 'brand'=>$brands[$bid]['name'], 'in'=>$time($in),
            'out'=>$time($out) . ($offset ? ' +' . $offset : ''), 'seconds'=>$secs,
            'notes'=>trim(($overlap ? 'Overlap. ' : '') . ($in->getOffset() !== $out->getOffset() ? 'Clock change. ' : '') . $r['note']),
        ];
    }
    unset($p);

    $totals = ['shifts'=>0, 'seconds'=>0, 'gross'=>0, 'open'=>0, 'invalid'=>0, 'overlap'=>0, 'unrated'=>0];
    foreach ($people as $id=>&$person) {
        if (!$selected && !$person['is_active'] && !$person['shifts'] && !$person['open'] && !$person['invalid']) {
            unset($people[$id]);
            continue;
        }
        $person['days'] = count($person['days']);
        $person['average'] = $person['shifts'] ? (int) round($person['seconds']/$person['shifts']) : 0;
        // Calculate from unrounded seconds. Round only once per employee, to the nearest penny.
        $person['gross'] = intdiv($person['seconds'] * $person['rate'] + 1800, 3600);
        $person['unrated'] = $person['seconds'] && !$person['rate'];
        foreach ($totals as $field=>$value) $totals[$field] += (int) $person[$field];

        // Allocate leftover pennies to the largest fractions so the brand subtotals reconcile.
        $left = $person['gross'];
        $fractions = [];
        foreach ($person['brands'] as $bid=>$seconds) {
            $units = $seconds * $person['rate'];
            $whole = intdiv($units,3600);
            $brands[$bid]['gross'] += $whole;
            $fractions[$bid] = $units % 3600;
            $left -= $whole;
        }
        arsort($fractions);
        foreach (array_keys($fractions) as $bid) {
            if ($left-- <= 0) break;
            $brands[$bid]['gross']++;
        }
        unset($person['brands'],$person['last_out']);
    }
    unset($person);
    uasort($brands, static function ($a,$b) { return strcasecmp($a['name'],$b['name']); });
    return ['from'=>$from,'to'=>$to,'period'=>report_period_label($from,$to),'people'=>$people,
        'staff'=>$staff,'selected'=>$selected,'totals'=>$totals,'brands'=>$brands];
}

function report_checks(array $p): array
{
    $notes = [];
    if ($p['open']) $notes[] = $p['open'].' open excluded';
    if ($p['invalid']) $notes[] = $p['invalid'].' invalid excluded';
    if ($p['overlap']) $notes[] = 'Overlap included';
    if ($p['unrated']) $notes[] = 'Zero rate';
    return $notes;
}

function report_manager(PDO $db, int $id): array
{
    $blank = ['name'=>'','strokes'=>[],'enabled'=>false,'installed'=>true];
    try {
        $q = $db->prepare('SELECT display_name,signature,include_signature FROM report_managers WHERE admin_id=?');
        $q->execute([$id]);
        $row = $q->fetch();
    } catch (PDOException $e) {
        if (($e->errorInfo[1] ?? 0) !== 1146) throw $e;
        $blank['installed'] = false;
        return $blank;
    }
    if (!$row) return $blank;
    return ['name'=>$row['display_name'],'strokes'=>report_strokes($row['signature']),
        'enabled'=>(bool)$row['include_signature'],'installed'=>true];
}

// Signatures are bounded point lists on a 500 x 125 surface, never executable SVG or an uploaded file.
function report_strokes(string $json): array
{
    $message = 'Draw your signature again or clear the signature box.';
    $lines = strlen($json) <= 48000 ? json_decode($json,true,6) : null;
    if (!is_array($lines) || count($lines)>80) throw new InvalidArgumentException($message);
    $count = 0;
    $result = [];
    foreach ($lines as $line) {
        if (!is_array($line) || count($line)<2) throw new InvalidArgumentException($message);
        $points = [];
        foreach ($line as $xy) {
            if (++$count>3500 || !is_array($xy) || array_keys($xy)!==[0,1] ||
                !is_int($xy[0]) || !is_int($xy[1]) || $xy[0]<0 || $xy[0]>500 || $xy[1]<0 || $xy[1]>125) {
                throw new InvalidArgumentException($message);
            }
            $points[] = $xy;
        }
        $result[] = $points;
    }
    return $result;
}

function save_report_manager(PDO $db, int $id, array $input): void
{
    $name = is_string($input['manager'] ?? null) ? trim($input['manager']) : '';
    if (mb_strlen($name)>90 || preg_match('/[\x00-\x1F\x7F]/u',$name)) {
        throw new InvalidArgumentException('Use a single line of up to 90 characters for the manager name.');
    }
    $lines = report_strokes(is_string($input['strokes'] ?? null) ? $input['strokes'] : '');
    $enabled = !empty($input['include_signature']);
    if (($enabled && !$lines) || ($lines && $name === '')) {
        throw new InvalidArgumentException('Enter the manager name and draw your signature before enabling automatic signing.');
    }
    $db->prepare('INSERT INTO report_managers (admin_id,display_name,signature,include_signature)
        VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE display_name=?,signature=?,include_signature=?')
        ->execute([$id,$name,json_encode($lines),(int)$enabled,$name,json_encode($lines),(int)$enabled]);
}

/** Keep the existing five payroll columns first for spreadsheet imports. */
function report_csv($stream, array $report): void
{
    require_once __DIR__ . '/workforce_domain.php';
    $write = static function (array $row) use ($stream) {
        fputcsv($stream, $row, ',', '"', '');
    };
    $money = static function (int $pence) { return number_format($pence/100,2,'.',''); };
    $write(['Staff','Completed shifts','Hours','Rate ('.CURRENCY.')','Wage ('.CURRENCY.')','Days','Seconds','Review','Staff ID']);
    foreach ($report['people'] as $p) {
        $write([rota_csv_cell($p['name']),$p['shifts'],report_decimal($p['seconds']),$money($p['rate']),
            $money($p['gross']),$p['days'],$p['seconds'],implode(' / ',report_checks($p)),$p['id']]);
    }
    $t = $report['totals'];
    $write(['TOTAL',$t['shifts'],report_decimal($t['seconds']),'',$money($t['gross']),'',$t['seconds'],implode(' / ',report_checks($t)),'']);
    if ($report['selected']) {
        $write([]);
        $write(['Date','Brand','In','Out','Hours','Seconds','Notes']);
        foreach ($report['people'][$report['selected']]['weeks'] as $monday=>$week) {
            foreach ($week['rows'] as $r) {
                $write([$r['date'],rota_csv_cell($r['brand']),$r['in'],$r['out'],report_decimal($r['seconds']),
                    $r['seconds'],rota_csv_cell($r['notes'])]);
            }
            $write(['Week of '.$monday,'','','',report_decimal($week['seconds']),$week['seconds'],'']);
        }
    }
}

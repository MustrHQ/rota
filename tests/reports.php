<?php
/** Run from workforce-http.py after the disposable test database is populated. */
if (PHP_SAPI !== 'cli' || strpos(getenv('ROTA_TEST_DB') ?: '', 'rota_test') !== 0) exit(1);
require_once __DIR__ . '/../helpers.php';
require_once __DIR__ . '/../report_hours.php';
require_once __DIR__ . '/../report_pdf.php';
if (DB_NAME !== getenv('ROTA_TEST_DB') || APP_TZ !== 'Europe/London') exit(1);
function check_report($ok, string $what): void
{
    if (!$ok) throw new RuntimeException($what);
}
function invalid_report_input(callable $fn): void
{
    try { $fn(); } catch (InvalidArgumentException $expected) { return; }
    throw new RuntimeException('Invalid report input accepted');
}
$today = new DateTimeImmutable('2024-03-01 00:30:00',app_tz());
$periods = report_periods($today);
foreach ([
    'week'=>['2024-02-26','2024-03-01'], 'month'=>['2024-03-01','2024-03-01'],
    'seven'=>['2024-02-24','2024-03-01'], 'ninety'=>['2023-12-03','2024-03-01'],
    'lastmonth'=>['2024-02-01','2024-02-29'],
] as $key=>$expected) {
    check_report(report_dates(['period'=>$key],$periods)===$expected,$key);
}
check_report(report_dates(['period'=>'lastmonth'],report_periods($today->modify('-2 months'))) === ['2023-12-01','2023-12-31'],'January');
invalid_report_input(static function () use ($periods) { report_dates(['from'=>'2024-02-30','to'=>'2024-03-01'],$periods); });
invalid_report_input(static function () use ($periods) { report_dates(['from'=>'2024-02-29','to'=>'2024-02-28'],$periods); });
invalid_report_input(static function () { report_strokes('[[[0,0],[501,0]]]'); });
invalid_report_input(static function () { report_strokes('[[[1,1],["2",9]]]'); });

$db = db();
$db->beginTransaction();
try {
    $insert = $db->prepare('INSERT INTO time_entries(staff_id,brand_id,clock_in,clock_out,note,created_at) VALUES(?,?,?,?,?,?)');
    foreach ([
        [1,1,'2032-01-01 23:00:00','2032-01-02 00:00:02','=1+1'],
        [1,2,'2032-01-02 06:00:00','2032-01-02 06:00:01','Prep'],
        [1,1,'2032-01-02 12:00:00',null,'Open'],
        [1,2,'2032-01-02 13:00:00','2032-01-02 12:59:59','Invalid'],
        [2,1,'2032-01-02 08:00:00','2032-01-02 09:00:00',''],
        [2,1,'2032-01-02 08:30:00','2032-01-02 09:30:00',''],
        [2,1,'2032-01-03 00:00:00','2032-01-03 09:30:00','Outside range'],
        [1,1,'2024-03-31 00:30:00','2024-03-31 01:30:00',''],
        [1,1,'2024-03-31 23:30:00','2024-04-01 00:30:00','Next local day'],
    ] as $row) $insert->execute(array_merge($row,[$row[2]]));

    $r = report_data($db,'2032-01-01','2032-01-01',1);
    $p = $r['people'][1];
    check_report($p['gross']===1401 && $p['seconds']===3602 && $p['shifts']===1,'Seconds before rounding');
    check_report(array_values($p['weeks'])[0]['rows'][0]['out']==='00:00:02 +1','Overnight marker');
    $s = fopen('php://memory','r+');
    report_csv($s,$r);
    rewind($s);
    $csv = stream_get_contents($s);
    check_report(strpos($csv,"'=1+1")!==false && strpos($csv,',14.01,')!==false,'Spreadsheet formula and pay');
    $dst = report_data($db,'2024-03-31','2024-03-31',1);
    check_report($dst['totals']['seconds']===3600,'Actual elapsed time on clock change day');
    $db->exec('UPDATE staff SET is_active=0 WHERE id=2');
    $team = report_data($db,'2032-01-01','2032-01-02');
    $t = $team['totals'];
    check_report($t['shifts']===4 && $t['seconds']===10803 && $t['gross']===4201,'Include inactive staff with history');
    check_report($t['open']===1 && $t['invalid']===1 && $t['overlap']===1,'Timecard warnings');
    check_report(array_sum(array_column($team['brands'],'gross'))===$t['gross'],'Reconcile brands');
    check_report($team['people'][1]['days']===2 && $team['people'][2]['days']===1,'Distinct clock-in days');
    $db->exec('UPDATE staff SET hourly_rate=0 WHERE id=2');
    check_report(report_data($db,'2032-01-01','2032-01-02')['totals']['unrated']===1,'Zero rates');
    check_report(!isset(report_data($db,'2032-01-01','2032-01-01')['people'][2]),'Inactive without shifts');
    invalid_report_input(static function () use ($db) { report_data($db,'2032-01-01','2032-01-02',999999); });
    $manager = ['name'=>'Demo Manager','strokes'=>[[[10,10],[30,30]]],'enabled'=>true];
    $pdf = (new HoursPdf($manager,$today))->render($r);
    check_report(strpos($pdf,'%PDF-1.4')===0 && strpos($pdf,bin2hex('Demo Manager'))!==false,'PDF sign-off');
    check_report(strpos($pdf,bin2hex('14.01'))!==false && strpos($pdf,bin2hex('00:00:02 +1'))!==false,'PDF penny and overnight');
    $long = $r;
    $wk = array_keys($p['weeks'])[0];
    $shift = $p['weeks'][$wk]['rows'][0];
    $shift['notes']=str_repeat('W',255);
    $long['people'][1]['weeks'][$wk]['rows']=array_fill(0,30,$shift);
    $pages = (new HoursPdf($manager,$today))->render($long);
    check_report(substr_count($pages,'/Type /Page ')>2 && substr_count($pages,bin2hex('Week total'))===1 &&
        substr_count($pages,bin2hex('00:00:02 +1'))===30,'Long notes and page breaks');
    $team['people'] = array_fill(0,75,$p);
    $large = (new HoursPdf($manager,$today))->render($team);
    check_report(substr_count($large,'/Type /Page ')===1 && substr_count($large,bin2hex($p['name']))===75,'One-page team with all names');
    if ($db->getAttribute(PDO::ATTR_DRIVER_NAME)==='mysql') {
        save_report_manager($db,1,['manager'=>'Demo Manager','strokes'=>'[[[10,10],[30,30]]]','include_signature'=>1]);
        $saved = report_manager($db,1);
        check_report($saved['enabled'] && $saved['strokes']===$manager['strokes'] && report_manager($db,2)['strokes']===[],'Separate signers');
        save_report_manager($db,1,['manager'=>'Demo Manager','strokes'=>'[]']);
        check_report(!report_manager($db,1)['enabled'] && report_manager($db,1)['strokes']===[],'Removal');
    }
    echo "PASS reports: calendar boundaries, payroll rounding, overnight and DST, review flags, CSV, pagination and sign-off\n";
} finally {
    $db->rollBack();
}

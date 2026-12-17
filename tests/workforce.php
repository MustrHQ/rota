<?php
require_once __DIR__ . "/../workforce_service.php";
$passed = 0;
function ok($condition, string $name): void
{
    global $passed;
    if (!$condition) {
        throw new RuntimeException("FAIL: " . $name);
    }
    $passed++;
    echo "PASS $name\n";
}
function fails(callable $fn, string $name): void
{
    try {
        $fn();
    } catch (InvalidArgumentException $e) {
        ok(true, $name);
        return;
    } catch (DomainException $e) {
        ok(true, $name);
        return;
    } catch (UnexpectedValueException $e) {
        ok(true, $name);
        return;
    }
    throw new RuntimeException("FAIL expected rejection: " . $name);
}
$tz = new DateTimeZone("Europe/London");
ok(
    rota_week("2026-12-20") === "2026-12-14",
    "Sunday belongs to preceding Monday",
);
fails(function () {
    rota_date("2026-02-30");
}, "invalid date rejected");
fails(function () use ($tz) {
    rota_instant("2026-03-29T01:30", $tz);
}, "spring clock gap rejected");
fails(function () use ($tz) {
    rota_instant("2026-10-25T01:30", $tz);
}, "ambiguous autumn time requires offset");
ok(
    rota_instant("2026-10-25T01:30", $tz, "+01:00") === "2026-10-25 00:30:00",
    "first autumn occurrence",
);
ok(
    rota_instant("2026-10-25T01:30", $tz, "+00:00") === "2026-10-25 01:30:00",
    "second autumn occurrence",
);
ok(
    rota_minutes(
        rota_instant("2026-03-28T22:00", $tz),
        rota_instant("2026-03-29T06:00", $tz),
    ) === 420,
    "overnight spring shift counts seven elapsed hours",
);
ok(
    rota_minutes(
        rota_instant("2026-10-24T22:00", $tz),
        rota_instant("2026-10-25T06:00", $tz),
    ) === 540,
    "overnight autumn shift counts nine elapsed hours",
);
ok(!rota_overlap("09", "10", "10", "11"), "adjacent shifts do not overlap");
ok(rota_overlap("09", "11", "10", "12"), "crossing shifts overlap");
$segment = function ($a, $b, $type = "regular", $brand = 1, $role = 0) {
    return [
        "type" => $type,
        "start_local" => $a,
        "end_local" => $b,
        "brand_id" => $brand,
        "role_id" => $role,
    ];
};
$segs = rota_segments(
    [
        $segment("2026-12-14T09:00", "2026-12-14T12:00"),
        $segment("2026-12-14T12:00", "2026-12-14T12:30", "break"),
        $segment("2026-12-14T12:30", "2026-12-14T17:00"),
    ],
    $tz,
);
ok(rota_paid_minutes($segs) === 450, "break excluded from paid minutes");
fails(function () use ($segment, $tz) {
    rota_segments(
        [
            $segment("2026-12-14T09:00", "2026-12-14T12:00"),
            $segment("2026-12-14T13:00", "2026-12-14T14:00"),
        ],
        $tz,
    );
}, "segment gaps rejected");
fails(function () use ($segment, $tz) {
    rota_segments([$segment("2026-12-14T09:00", "2026-12-15T10:00")], $tz);
}, "shifts over 24h rejected");
ok(
    rota_request_transition("submitted", "approve") === "approved",
    "approve submitted request",
);
ok(
    rota_request_transition("approved", "request_cancel") ===
        "cancel_submitted",
    "approved cancellation requires a decision",
);
ok(
    rota_request_transition("cancel_submitted", "refuse_cancel") === "approved",
    "refused cancellation restores approval",
);
fails(function () {
    rota_request_transition("refused", "approve");
}, "invalid request transition rejected");
ok(rota_csv_cell("=SUM(A1)") === "'=SUM(A1)", "CSV formula escaped");

$coded = $segment("2026-12-14T10:00", "2026-12-14T11:00", "paycode");
$coded["code_id"] = 1;
$coded["paid"] = true;
$parsed = rota_segments([$coded], $tz);
ok(rota_paid_minutes($parsed) === 0, "browser cannot assert pay-code credit");
$parsed[0]["paid"] = true;
ok(rota_paid_minutes($parsed) === 60 && rota_work_minutes($parsed) === 0, "paid absences never supply worked time");
ok(rota_work_span($parsed) === null, "absence alone has no work or rest boundary");
$part = rota_segments([$coded, $segment("2026-12-14T11:00","2026-12-14T13:00")], $tz);
ok(rota_work_span($part) === ["2026-12-14 11:00:00","2026-12-14 13:00:00"], "work begins after a coded absence");
fails(function () use ($tz, $segment) {
    rota_segments([$segment("2026-12-14T10:00","2026-12-14T11:00","paycode")], $tz);
}, "missing pay code rejected");
fails(function () use ($tz, $segment) {
    rota_segments([$segment("2026-12-14T10:00","2026-12-14T11:00","break")], $tz);
}, "break-only shift rejected");
fails(function () use ($tz, $segment) {
    $g = $segment("2026-12-14T10:00","2026-12-14T11:00");
    $g["tag"] = str_repeat("s",61);
    rota_segments([$g], $tz);
}, "long segment tags rejected");
fails(function () use ($tz, $segment) {
    rota_segments(array_fill(0,21,$segment("2026-12-14T10:00","2026-12-14T11:00")), $tz);
}, "segment limit enforced");

$cap = [["role_id"=>1,"start"=>"08:00","end"=>"11:30"], ["role_id"=>1,"start"=>"12:00","end"=>"14:00"]];
$targets = [["role_id"=>0,"required_people"=>2,"starts_at"=>"09:00","ends_at"=>"14:00"],
            ["role_id"=>1,"required_people"=>1,"starts_at"=>"09:00","ends_at"=>"14:00"]];
$truncated = false;
$missing = rota_uncovered_ranges($targets,$cap,"09:00","14:00",$truncated);
ok($missing === [["11:30","12:00",1],["09:00","14:00",0]],"role-specific break cover stays distinct from all-job demand");
$targets[0]["required_people"]=1000;
ok(count(rota_uncovered_ranges($targets,$cap,"09:00","14:00",$truncated))===100 && $truncated,"large demand previews are bounded");

if (!getenv("ROTA_TEST_DB")) {
    echo "$passed domain tests passed. MySQL integration not requested.\n";
    exit();
}
$name = getenv("ROTA_TEST_DB");
if (strpos($name, "rota_test") !== 0) {
    throw new RuntimeException(
        "Tests require a disposable database named rota_test*.",
    );
}
$pdo = new PDO(
    "mysql:host=" .
        (getenv("ROTA_TEST_HOST") ?: "127.0.0.1") .
        ";dbname=" .
        $name .
        ";charset=utf8mb4",
    getenv("ROTA_TEST_USER") ?: "root",
    getenv("ROTA_TEST_PASS") ?: "",
);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
$pdo->setAttribute(PDO::ATTR_EMULATE_PREPARES, false);
$sql = file_get_contents(__DIR__ . "/../schema.sql");
$sql = preg_replace("#/\*.*?\*/#s", "", $sql);
$sql = preg_replace('/--[^\r\n]*/', "", $sql);
foreach (array_filter(array_map("trim", explode(";", $sql))) as $st) {
    if (
        preg_match("/^INSERT\s+INTO\s+(brands|roles)\b/i", $st, $m) &&
        (int) $pdo->query("SELECT COUNT(*) FROM " . $m[1])->fetchColumn()
    ) {
        continue;
    }
    $pdo->exec($st);
}
foreach (["owner", "area", "kitchen", "outside"] as $u) {
    $pdo->prepare(
        "INSERT INTO admins(username,password_hash,created_at) VALUES(?,?,UTC_TIMESTAMP())",
    )->execute([$u, password_hash("Test-password-37", PASSWORD_DEFAULT)]);
}
$pdo->exec("INSERT INTO rota_areas(id,name) VALUES(1,'Area A'),(2,'Area B')");
$pdo->exec("INSERT INTO rota_kitchens(brand_id,area_id) VALUES(1,1),(2,2)");
$pdo->exec(
    "INSERT INTO rota_accounts(admin_id,access_role) VALUES(2,'area_manager'),(3,'kitchen_manager'),(4,'area_manager')",
);
$pdo->exec(
    "INSERT INTO rota_account_areas(admin_id,area_id) VALUES(2,1),(4,2)",
);
$pdo->exec("INSERT INTO rota_account_kitchens(admin_id,brand_id) VALUES(3,1)");
foreach (["Alex Example", "Sam Sample"] as $n) {
    $pdo->prepare(
        "INSERT INTO staff(name,pin_hash,hourly_rate,created_at) VALUES(?,?,14,UTC_TIMESTAMP())",
    )->execute([$n, password_hash("4938", PASSWORD_DEFAULT)]);
}
$pdo->exec(
    "INSERT INTO staff_brands(staff_id,brand_id) VALUES(1,1),(1,2),(2,1)",
);
$pdo->exec("INSERT INTO staff_roles(staff_id,role_id) VALUES(1,1),(2,1)");
$pdo->exec(
    "INSERT INTO schedules(staff_id,dow,expected_start,expected_end) VALUES(1,1,'09:00','17:00')",
);
$pdo->exec(
    "INSERT INTO time_entries(staff_id,brand_id,clock_in,clock_out,created_at) VALUES(1,1,'2026-12-14 09:00:00','2026-12-14 17:00:00',UTC_TIMESTAMP())",
);
// Re-run all schema DDL to verify additive idempotence on populated tables.
foreach (array_filter(array_map("trim", explode(";", $sql))) as $st) {
    if (!preg_match("/^INSERT\s+/i", $st)) {
        $pdo->exec($st);
    }
}
ok(
    (int) $pdo->query("SELECT COUNT(*) FROM time_entries")->fetchColumn() === 1,
    "upgrade preserves clock-ins",
);
ok(
    (int) $pdo->query("SELECT COUNT(*) FROM schedules")->fetchColumn() === 1,
    "upgrade preserves recurring patterns",
);
$app = new RotaWorkspace($pdo, 2, $tz);
$owner = new RotaWorkspace($pdo, 1, $tz);
$shop = new RotaWorkspace($pdo, 3, $tz);
ok($app->bootstrap()["role"] === "area_manager", "area manager default role");
ok(
    count($app->bootstrap()["kitchens"]) === 1,
    "area sees only assigned kitchen",
);
ok(count($shop->bootstrap()["kitchens"]) === 1, "kitchen manager scope");
fails(function () use ($app) {
    $app->data(2, "2026-12-14");
}, "cross-area read blocked");
$v = 0;
$send = function ($p) use ($app, &$v) {
    $r = $app->mutate(
        array_merge(
            ["brand_id" => 1, "week" => "2026-12-14", "version" => $v],
            $p,
        ),
    );
    $v = $app->data(1, "2026-12-14")["version"];
    return $r;
};
$p = [
    "action" => "save_shift",
    "staff_id" => 1,
    "role_id" => 1,
    "label" => "Morning",
    "comments" => "Synthetic test",
    "segments" => [$segment("2026-12-14T09:00", "2026-12-14T17:00")],
];
fails(function () use ($app, $p) {
    $app->mutate(
        array_merge($p, [
            "brand_id" => 2,
            "week" => "2026-12-14",
            "version" => 0,
        ]),
    );
}, "cross-area write blocked");
$send($p);
$data = $app->data(1, "2026-12-14");
$first = (int) $data["shifts"][0]["id"];
ok(count($data["shifts"]) === 1 && $v === 1, "draft shift saved with version");
fails(function () use ($app, $p) {
    $app->mutate(
        array_merge($p, [
            "brand_id" => 1,
            "week" => "2026-12-14",
            "version" => 0,
        ]),
    );
}, "stale version blocked");
fails(function () use ($send, $p) {
    $send($p);
}, "overlapping staff shift blocked");
ok($app->data(1, "2026-12-14")["version"] === $v, "failed action rolled back");
$bad = $p;
$bad["staff_id"] = 2;
$bad["role_id"] = 2;
fails(function () use ($send, $bad) {
    $send($bad);
}, "unqualified job assignment blocked");
$bad = $p;
$bad["segments"][0]["type"] = "transfer";
$bad["segments"][0]["brand_id"] = 2;
fails(function () use ($send, $bad) {
    $send($bad);
}, "transfer to unauthorised kitchen blocked");
$send(["action" => "publish", "confirmed" => 1]);
ok(
    count($app->data(1, "2026-12-14")["published"]) === 1,
    "publication snapshot created",
);
fails(function () use ($send) {
    $send(["action" => "publish", "confirmed" => 1]);
}, "duplicate publication rejected");
$changed = $p;
$changed["id"] = $first;
$changed["label"] = "Changed draft";
$send($changed);
$data = $app->data(1, "2026-12-14");
ok(
    $data["published"][0]["label"] === "Morning" &&
        $data["shifts"][0]["label"] === "Changed draft",
    "draft changes preserve posted snapshot",
);
$open = $p;
$open["staff_id"] = 0;
$send($open);
$openId = (int) $pdo->query("SELECT MAX(id) FROM rota_shifts")->fetchColumn();
ok(count($app->data(1, "2026-12-14")["shifts"]) === 2, "open shift allowed");
$send([
    "action" => "bulk",
    "mode" => "assign",
    "ids" => [$openId],
    "staff_id" => 2,
]);
$send(["action" => "bulk", "mode" => "swap", "ids" => [$first, $openId]]);
$swapped = $pdo
    ->query("SELECT staff_id FROM rota_shifts WHERE id=" . $first)
    ->fetchColumn();
ok((int) $swapped === 2, "two assignments swapped atomically");
$send(["action" => "bulk", "mode" => "unassign", "ids" => [$openId]]);
ok(
    $pdo
        ->query("SELECT staff_id FROM rota_shifts WHERE id=" . $openId)
        ->fetchColumn() === null,
    "unassign returns shift to open",
);
$send(["action" => "bulk", "mode" => "copy", "ids" => [$first], "days" => 3]);
$copyId = (int) $pdo->query("SELECT MAX(id) FROM rota_shifts")->fetchColumn();
ok(
    (int) $pdo->query("SELECT COUNT(*) FROM rota_shifts")->fetchColumn() === 3,
    "copy shifts within week",
);
$send(["action" => "bulk", "mode" => "delete", "ids" => [$copyId]]);
$send(["action" => "bulk", "mode" => "delete", "ids" => [$openId]]);
$template = $p;
$template["id"] = $first;
$template["staff_id"] = 2;
$template["action"] = "save_template";
$template["name"] = "Morning template";
$send($template);
ok(count($app->data(1, "2026-12-14")["templates"]) === 1, "template saved");
$repeat = $p;
$repeat["staff_id"] = 2;
$repeat["repeat_days"] = 2;
$repeat["segments"] = [$segment("2026-12-17T09:00", "2026-12-17T17:00")];
$send($repeat);
$repeatIds = $pdo
    ->query("SELECT id FROM rota_shifts WHERE starts_at>='2026-12-17 00:00:00'")
    ->fetchAll(PDO::FETCH_COLUMN);
ok(count($repeatIds) === 2, "repeat creates two dated shifts");
$send(["action" => "bulk", "mode" => "delete", "ids" => $repeatIds]);
$repeat["segments"] = [$segment("2026-12-20T09:00", "2026-12-20T17:00")];
fails(function () use ($send, $repeat) {
    $send($repeat);
}, "repeat outside selected week rejected");
ok(
    (int) $pdo->query("SELECT COUNT(*) FROM rota_shifts")->fetchColumn() === 1,
    "failed repeat rolls back first shift too",
);
fails(function () use ($send) {
    $send([
        "action" => "availability",
        "staff_id" => 1,
        "kind" => "unavailable",
        "start_local" => "2026-12-14T09:00",
        "end_local" => "2026-12-14T17:00",
    ]);
}, "posted shift blocks unavailability after draft reassignment");
$outside = $p;
$outside["brand_id"] = 2;
$outside["week"] = "2026-12-14";
$outside["version"] = 0;
$owner->mutate($outside);
fails(function () use ($owner) {
    $owner->mutate([
        "action" => "publish",
        "brand_id" => 2,
        "week" => "2026-12-14",
        "version" => 1,
        "confirmed" => 1,
    ]);
}, "posted overlap across kitchens blocks publication");
$outsideId = (int) $pdo
    ->query("SELECT MAX(id) FROM rota_shifts")
    ->fetchColumn();
$owner->mutate([
    "action" => "bulk",
    "brand_id" => 2,
    "week" => "2026-12-14",
    "version" => 1,
    "mode" => "delete",
    "ids" => [$outsideId],
]);
$send([
    "action" => "request",
    "staff_id" => 2,
    "starts_on" => "2026-12-15",
    "ends_on" => "2026-12-15",
    "paycode" => "Annual leave",
    "reason" => "Test",
]);
$request = (int) $pdo->lastInsertId();
$request = (int) $pdo
    ->query("SELECT MAX(id) FROM rota_requests")
    ->fetchColumn();
$send([
    "action" => "request_transition",
    "id" => $request,
    "request_version" => 0,
    "transition" => "approve",
]);
$onLeave = $p;
$onLeave["staff_id"] = 2;
$onLeave["segments"] = [$segment("2026-12-15T09:00", "2026-12-15T17:00")];
fails(function () use ($send, $onLeave) {
    $send($onLeave);
}, "approved leave blocks shift");
fails(function () use ($send, $request) {
    $send([
        "action" => "request_transition",
        "id" => $request,
        "request_version" => 0,
        "transition" => "request_cancel",
    ]);
}, "stale request decision blocked");
$send([
    "action" => "request_transition",
    "id" => $request,
    "request_version" => 1,
    "transition" => "request_cancel",
]);
fails(function () use ($send, $onLeave) {
    $send($onLeave);
}, "pending cancellation still blocks shift");
$send([
    "action" => "request_transition",
    "id" => $request,
    "request_version" => 2,
    "transition" => "approve_cancel",
]);
$send($onLeave);
$send([
    "action" => "availability",
    "staff_id" => 2,
    "kind" => "unavailable",
    "start_local" => "2026-12-16T09:00",
    "end_local" => "2026-12-16T17:00",
]);
$unavailable = $onLeave;
$unavailable["segments"] = [$segment("2026-12-16T09:00", "2026-12-16T17:00")];
fails(function () use ($send, $unavailable) {
    $send($unavailable);
}, "unavailability blocks shift");
fails(function () use ($send, $first) {
    $send(["action" => "bulk", "mode" => "delete", "ids" => [$first, 999999]]);
}, "mixed invalid bulk rolls back");
ok(
    (bool) $pdo
        ->query("SELECT id FROM rota_shifts WHERE id=" . $first)
        ->fetchColumn(),
    "valid bulk member survives rejected batch",
);
$send([
    "action" => "forecast",
    "day" => "2026-12-14",
    "forecast_sales" => 500,
    "actual_sales" => 490,
    "budget_hours" => 16,
    "forecast_hours" => 17,
    "budget_cost" => 224,
    "opens_at" => "08:00",
    "closes_at" => "22:00",
]);
ok(count($app->data(1, "2026-12-14")["forecasts"]) === 1, "forecast persisted");
ok(
    (int) $pdo->query("SELECT COUNT(*) FROM rota_audit")->fetchColumn() > 10,
    "mutations recorded in audit",
);
// Synthetic schedules in their own week. The workspace may save drafts only.
$week = "2027-01-04";
$draft = [
    "action" => "save_shift", "staff_id" => 1, "role_id" => 1,
    "label" => "Example", "comments" => "",
    "segments" => [
        $segment($week . "T09:00", $week . "T12:00"),
        $segment($week . "T12:00", $week . "T12:30", "break"),
        $segment($week . "T12:30", $week . "T17:00"),
    ],
];
$batch = function ($brand, $version, $changes) use ($week) {
    return ["brand_id" => $brand, "week" => $week, "version" => $version, "changes" => $changes];
};
$workspace = function ($actor, ...$batches) {
    return $actor->mutate(["action" => "save_workspace", "batches" => $batches]);
};
$one = $batch(1, 0, [$draft]);
$two = $batch(2, 0, [$draft]);
fails(function () use ($workspace, $app, $one, $two) {
    $workspace($app, $one, $two);
}, "workspace denies a kitchen outside the assigned area");
fails(function () use ($workspace, $owner, $one) {
    $workspace($owner, $one, $one);
}, "workspace rejects duplicated kitchen/week batches");
fails(function () use ($workspace, $app, $batch) {
    $workspace($app, $batch(1, 0, [["action" => "publish", "confirmed" => 1]]));
}, "workspace never posts a draft");
fails(function () use ($workspace, $owner, $one, $two) {
    $workspace($owner, $one, $two);
}, "overlap in second kitchen aborts the entire workspace");
$afterFailure = $app->data(1, $week);
ok(!$afterFailure["shifts"] && !$afterFailure["version"] && !$pdo->inTransaction(), "rollback leaves no shift or version increment");
$open = array_merge($draft, ["staff_id" => 0]);
$workspace($owner, $batch(2, 0, [$open]), $one);
$saved = $app->data(1, $week);
ok($saved["version"] === 1 && count($saved["shifts"]) === 1 && !$saved["published"], "workspace saves without posting");
ok($saved["shifts"][0]["paid_minutes"] == 450, "workspace persists break and paid time");
ok($owner->data(2, $week)["version"] === 1, "multi-kitchen save commits together");
fails(function () use ($workspace, $owner, $batch, $open, $two) {
    $workspace($owner, $batch(1, 1, [$open]), $two);
}, "stale second kitchen blocks a workspace save");
ok($app->data(1, $week)["version"] === 1, "stale save leaves first week untouched");
$publication = ["action" => "publish", "confirmed" => 1, "week" => $week, "brand_id" => 1, "version" => 1];
$app->mutate($publication);
$sid = $saved["shifts"][0]["id"];
$clear = ["action" => "bulk", "mode" => "unassign", "ids" => [$sid]];
$replacement = array_merge($draft, ["id" => $sid, "staff_id" => 2, "label" => "Second"]);
$workspace($app, $batch(1, 1, [$clear, $replacement]));
$edited = $app->data(1, $week);
ok($edited["shifts"][0]["staff_id"] == 2 && $edited["published"][0]["staff_id"] == 1, "reassignment preserves frozen publication");
$invalid = array_merge($replacement, ["staff_id" => 999999]);
fails(function () use ($workspace, $app, $batch, $edited, $clear, $invalid) {
    $workspace($app, $batch(1, $edited["version"], [$clear, $invalid]));
}, "invalid replacement rejected after temporary unassignment");
ok($app->data(1, $week)["shifts"][0]["staff_id"] == 2, "failed replacement restores the employee");
$withdrawal = array_merge($publication, ["action" => "unpublish", "version" => $edited["version"]]);
fails(function () use ($app, $withdrawal) {
    $app->mutate(array_merge($withdrawal, ["confirmed" => 0]));
}, "withdrawal requires review");
$app->mutate($withdrawal);
$withdrawn = $app->data(1, $week);
ok(!$withdrawn["published"] && $withdrawn["published_version"] === null && count($withdrawn["publications"]) === 1, "withdrawal retains history and removes the active snapshot");
ok($withdrawn["version"] > $edited["version"] && count($withdrawn["shifts"]) === 1, "withdrawal retains draft with new version");
$app->mutate(array_merge($publication, ["version" => $withdrawn["version"]]));
ok(count($app->data(1, $week)["publications"]) === 2, "reposting adds a separate publication");
$available = [
    "action" => "availability_series",
    "staff_id" => 2, "brand_id" => 1, "week" => $week,
    "version" => $app->data(1, $week)["version"],
    "intervals" => [
        ["kind" => "available", "start_local" => "2027-01-05T08:00", "end_local" => "2027-01-05T14:00"],
        ["kind" => "preferred_available", "start_local" => "2027-01-05T14:00", "end_local" => "2027-01-05T18:00"],
    ],
];
$clash = $available;
$clash["intervals"][1]["start_local"] = "2027-01-05T13:00";
fails(function () use ($app, $clash) {
    $app->mutate($clash);
}, "series rejects overlapping availability segments");
$clash["intervals"][1] = ["kind" => "unavailable", "start_local" => "2027-01-04T11:00", "end_local" => "2027-01-04T13:00"];
fails(function () use ($app, $clash) {
    $app->mutate($clash);
}, "series rejects a conflict with a shift in a later segment");
ok(!$app->data(1, $week)["availability"], "a failed availability series rolls back every segment");
$app->mutate($available);
ok(count($app->data(1, $week)["availability"]) === 2, "adjacent availability segments saved together");
// Scheduling catalogue, qualification validity and pay-code accounting.
$period = "2027-02-01";
$change = function ($actor, $item, $brand = 1, $date = "2027-02-01") {
    $data = $actor->data($brand, $date);
    return $actor->mutate(array_merge($item, [
        "brand_id"=>$brand, "week"=>$data["week"], "version"=>$data["version"],
    ]));
};
$addCode = ["action"=>"add_pay_code", "short_name"=>"TRAIN", "name"=>"Training", "paid"=>1];
fails(function () use ($change,$app,$addCode) {
    $change($app,$addCode);
}, "area managers cannot configure pay credit");
$change($owner,$addCode);
$change($owner,array_merge($addCode,["short_name"=>"ABS","name"=>"Unpaid absence","paid"=>0]));
$change($owner,$addCode,2);
fails(function () use ($change,$owner,$addCode) {
    $change($owner,$addCode);
}, "duplicate kitchen pay codes rejected");
$change($owner,["action"=>"add_profile","name"=>"Lead"]);
$catalogue = $app->data(1,$period)["catalogue"];
ok($catalogue["installed"] && count($catalogue["codes"])===2, "catalogue returns only this kitchen's codes");
$codes = array_column($catalogue["codes"],"id","short_name");
$foreign = $owner->data(2,$period)["catalogue"]["codes"][0]["id"];
$profile = $catalogue["profiles"][0]["id"];
$holder = ["action"=>"set_staff_profile","profile_id"=>$profile,"staff_id"=>1,"valid_from"=>$period,
    "valid_until"=>$period,"active"=>1,"revision"=>0];
$change($owner,$holder);
fails(function () use ($change,$owner,$holder) {
    $change($owner,$holder);
}, "stale profile edits rejected");
$night = $segment($period."T22:00","2027-02-02T02:00");
$night["profile_id"] = $profile;
$night["tag"] = "Close";
$nightShift = ["action"=>"save_shift","staff_id"=>1,"role_id"=>1,"segments"=>[$night]];
fails(function () use ($change,$app,$nightShift) {
    $change($app,$nightShift);
}, "qualification must cover the shift after midnight");
$nightShift["segments"][0]["end_local"]="2027-02-02T00:00";
$change($app,$nightShift);
ok($app->data(1,$period)["shifts"][0]["segments"][0]["tag"]==="Close","midnight finish uses preceding date and retains tag");
$change($owner,array_merge($holder,["revision"=>1,"active"=>0]));
fails(function () use ($change,$app) {
    $change($app,["action"=>"publish","confirmed"=>1]);
}, "posting rechecks deactivated certification");
$change($owner,array_merge($holder,["revision"=>2,"valid_until"=>"2027-12-31"]));
$g = $segment($period."T10:00",$period."T11:00","paycode");
$g["paid"] = true;
$g["code_id"] = $codes["ABS"];
$absence = ["action"=>"save_shift","staff_id"=>2,"role_id"=>1,"segments"=>[$g]];
fails(function () use ($change,$app,$absence) {
    $bad = $absence;
    $bad["staff_id"] = 0;
    $change($app,$bad);
}, "open pay code rejected");
fails(function () use ($change,$app,$absence,$foreign) {
    $bad = $absence;
    $bad["segments"][0]["code_id"]=$foreign;
    $change($app,$bad);
}, "cross-kitchen pay code rejected");
$change($app,$absence);
$state = $app->data(1,$period);
$record = $state["shifts"][0];
ok($record["paid_minutes"]===0 && $record["segments"][0]["code_name"]==="Unpaid absence", "pay credit comes from owner settings");
$absence["id"]=$record["id"];
$absence["segments"][0]["code_id"]=$codes["TRAIN"];
$absence["segments"][0]["paid"]=false;
$replace = ["action"=>"save_workspace","batches"=>[[
    "brand_id"=>1,"week"=>$period,"version"=>$state["version"],"changes"=>[$absence],
]]];
$app->mutate($replace);
$change($app,["action"=>"publish","confirmed"=>1]);
$posted = $app->data(1,$period)["published"];
ok($posted[0]["paid_minutes"]===60 && $posted[0]["segments"][0]["short_name"]==="TRAIN","publication preserves approved code and credit");
ok($posted[1]["segments"][0]["profile_name"]==="Lead", "posted snapshot contains qualification name");
$shiftId = $posted[1]["id"];
$badChange = $nightShift;
$badChange["id"] = $shiftId;
$badChange["staff_id"] = 2;
$replace["batches"][0]["version"] = $app->data(1,$period)["version"];
$replace["batches"][0]["changes"] = [["action"=>"bulk","mode"=>"delete","ids"=>[$record["id"]]],$badChange];
fails(function () use ($app,$replace) {
    $app->mutate($replace);
}, "unqualified assignment aborts the entire draft save");
ok(count($app->data(1,$period)["shifts"])===2,"failed reassignment restores removed coded shift");
$replace["batches"][0]["changes"] = [$absence,$absence];
fails(function () use ($app,$replace) {
    $app->mutate($replace);
}, "duplicate shift replacement rejected");
$replace["batches"][0]["changes"] = [["action"=>"bulk","ids"=>[$record["id"]],"mode"=>"unassign"]];
fails(function () use ($app,$replace) {
    $app->mutate($replace);
}, "unpaired temporary release rejected");

// Rest is measured between working segments, including when a shift starts with a code.
$restWeek = "2027-02-08";
$addRestShift = function ($parts) use ($change, $app, $restWeek) {
    $change($app, ["action"=>"save_shift", "staff_id"=>2, "role_id"=>1, "segments"=>$parts], 1, $restWeek);
};
$addRestShift([$segment("2027-02-08T07:00","2027-02-08T09:00")]);
$credit = $segment("2027-02-08T10:00","2027-02-08T11:00","paycode");
$credit["code_id"] = $codes["TRAIN"];
$addRestShift([$credit]);
ok(!$app->data(1, $restWeek)["violations"], "paid non-work entry does not shorten rest");
$credit = $segment("2027-02-08T15:00","2027-02-08T20:00","paycode");
$credit["code_id"] = $codes["TRAIN"];
$addRestShift([$credit, $segment("2027-02-08T20:00","2027-02-08T21:00")]);
ok(!$app->data(1, $restWeek)["violations"], "exactly eleven hours between work segments clears the rest warning");
$addRestShift([$segment("2027-02-09T07:59","2027-02-09T09:00")]);
$restWarnings = array_column($app->data(1, $restWeek)["violations"], "message");
ok(count($restWarnings) === 2 && strpos($restWarnings[0], "Rest between") === 0, "one minute short flags both adjacent working shifts");

// Hourly forecasts and clean rollback of invalid breakdowns.
$forecast = ["action"=>"forecast","day"=>"2026-03-29","forecast_sales"=>23,"hourly_sales"=>array_fill(0,23,"1.00")];
$change($app,$forecast,1,$forecast["day"]);
$hourly = $app->data(1,$forecast["day"])["catalogue"]["hourly"];
ok(count($hourly[$forecast["day"]])===23, "short clock day stores 23 hourly sales");
fails(function () use ($app,$change,$forecast) {
    $change($app,array_merge($forecast,["forecast_sales"=>21]),1,$forecast["day"]);
}, "hourly sales total must match daily sales");
ok((float) $app->data(1,$forecast["day"])["forecasts"][0]["forecast_sales"]===23.0, "invalid total rolls back daily forecast");
$forecast["day"]="2026-10-25";
fails(function () use ($app,$change,$forecast) {
    $change($app,$forecast,1,$forecast["day"]);
}, "weekday-length mismatch rejected on long clock day");
$forecast["hourly_sales"]=array_fill(0,25,"0.92");
$change($app,$forecast,1,$forecast["day"]);
ok(count($app->data(1,$forecast["day"])["catalogue"]["hourly"][$forecast["day"]])===25, "both autumn hours kept");
$forecast["hourly_sales"]=[];
$change($app,$forecast,1,$forecast["day"]);
ok(!$app->data(1,$forecast["day"])["catalogue"]["hourly"], "explicit clear removes only the hourly breakdown");
// Read-only planning. No application or production staff data is used.
$cycle = "2027-02-15";
$preview = function ($opts=[]) use ($app,$cycle) {
    return $app->suggestions(1,$cycle,$opts+["version"=>$app->data(1,$cycle)["version"]]);
};
fails(function () use ($app,$cycle) {
    $app->suggestions(2,$cycle,["version"=>0]);
}, "out of scope plan denied");
fails(function () use ($preview) {
    $preview(["budget"=>"-1"]);
}, "negative planning budget rejected");
fails(function () use ($preview) {
    $preview(["minimum"=>120,"maximum"=>90]);
}, "reversed planning duration limits rejected");
ok(!$preview()["proposals"] && !(int) $pdo->query("SELECT COUNT(*) FROM rota_weeks WHERE week_start='2027-02-15'")->fetchColumn(),"empty preview never materialises a week");
$openSegment=$segment($cycle."T09:00",$cycle."T13:00");
$openSegment["profile_id"]=$profile;
$openJob=["action"=>"save_shift","staff_id"=>0,"role_id"=>1,"segments"=>[$openSegment]];
$change($app,$openJob,1,$cycle);
fails(function () use ($preview) {
    $preview(["version"=>0]);
}, "planning rejects stale saved version");
$view = $preview()["proposals"];
ok(count($view)===1 && $view[0]["staff_id"]===1 && $view[0]["cost"]===5600 && !isset($view[0]["candidates"]), "only qualified candidate and basic wages returned");
ok(!$preview(["budget"=>"55.99"])["proposals"][0]["staff_id"] && $preview(["budget"=>"56"])["proposals"][0]["staff_id"]===1, "wage cap checked at the penny");
ok(!$preview(["available"=>1])["proposals"][0]["staff_id"],"explicit availability is optional and enforceable");
$change($app,["action"=>"availability","staff_id"=>1,"kind"=>"available","start_local"=>$cycle."T09:00","end_local"=>$cycle."T11:00"],1,$cycle);
$change($app,["action"=>"availability","staff_id"=>1,"kind"=>"preferred_available","start_local"=>$cycle."T11:00","end_local"=>$cycle."T13:00"],1,$cycle);
ok($preview(["available"=>1])["proposals"][0]["preference"]===1,"adjacent availability records can cover a shift");
$demand=["action"=>"demand","role_id"=>1,"required_people"=>2,"start_local"=>$cycle."T09:00","end_local"=>$cycle."T13:00"];
$change($app,$demand,1,$cycle);
$beforePlanning=$app->data(1,$cycle);
$plan=$preview(["mode"=>"demand"])["proposals"];
ok(count($plan)===2 && $plan[0]["id"] && $plan[1]["id"]===0 && $plan[1]["staff_id"]===2, "existing opening reserved before filling residual demand");
ok($app->data(1,$cycle)===$beforePlanning, "preview preserves versions, drafts, audit and postings");
$change($app,["action"=>"request","staff_id"=>2,"starts_on"=>$cycle,"ends_on"=>"2027-02-16","paycode"=>"Leave","reason"=>"Private note"],1,$cycle);
$requestId=(int)$pdo->query("SELECT MAX(id) FROM rota_requests")->fetchColumn();
$change($app,["action"=>"request_transition","id"=>$requestId,"request_version"=>0,"transition"=>"approve"],1,$cycle);
ok(!$preview(["mode"=>"demand"])["proposals"][1]["staff_id"],"approved leave blocks a new demand assignment");
$calendar=$app->absenceCalendar(1,"2027-03");
ok(in_array($requestId,array_column($calendar,"id")) && !array_key_exists("reason",$calendar[0]),"three-month calendar includes prior month without private reasons");
ok(!in_array($requestId,array_column($app->absenceCalendar(1,"2027-04"),"id")), "calendar excludes dates outside three months");
fails(function () use ($app) {
    $app->absenceCalendar(2,"2027-02");
}, "calendar respects kitchen scope");
fails(function () use ($app) {
    $app->absenceCalendar(1,"2027-13");
}, "calendar rejects invalid month");
$elsewhere=["action"=>"save_shift","staff_id"=>1,"role_id"=>1,"segments"=>[$segment($cycle."T06:00",$cycle."T08:00","regular",2)]];
$change($owner,$elsewhere,2,$cycle);
ok(!$preview()["proposals"][0]["staff_id"],"cross-area shift with insufficient rest blocks assignment");
$change($owner,["action"=>"publish","confirmed"=>1],2,$cycle);
$other=$owner->data(2,$cycle)["shifts"][0]["id"];
$change($owner,["action"=>"bulk","mode"=>"delete","ids"=>[$other]],2,$cycle);
ok(!$preview()["proposals"][0]["staff_id"],"active posting still protects rest after draft removal");
$change($owner,["action"=>"unpublish","confirmed"=>1],2,$cycle);
$change($app,["action"=>"rules","max_shift_minutes"=>480,"min_rest_minutes"=>660,"max_week_minutes"=>180],1,$cycle);
ok(!$preview()["proposals"][0]["staff_id"],"weekly working limit restricts suggested assignments");
$change($app,["action"=>"rules","max_shift_minutes"=>960,"min_rest_minutes"=>660,"max_week_minutes"=>2880],1,$cycle);
$change($app,["action"=>"availability","staff_id"=>1,"kind"=>"unavailable","start_local"=>$cycle."T12:59","end_local"=>$cycle."T13:30"],1,$cycle);
ok(!$preview()["proposals"][0]["staff_id"],"one minute of hard unavailability blocks suggestions");
$planWeek = "2027-03-01";
$planHere = function ($options=[]) use ($app,$planWeek) {
    return $app->suggestions(1,$planWeek,$options+["version"=>$app->data(1,$planWeek)["version"],"mode"=>"demand"]);
};
$change($app,["action"=>"demand","role_id"=>2,"required_people"=>1,"start_local"=>$planWeek."T08:00","end_local"=>$planWeek."T16:00"],1,$planWeek);
$noRole = $planHere()["proposals"];
ok(count($noRole)===2 && $noRole[0]["minutes"]===240 && !$noRole[0]["staff_id"] && !$noRole[1]["staff_id"],"long gaps split evenly and never receive employees missing the job");
$tooShort=$planHere(["minimum"=>300]);
ok(!$tooShort["proposals"] && $tooShort["skipped"]===1,"unsplittable gaps are reported");
$change($app,["action"=>"demand","role_id"=>1,"required_people"=>1,"start_local"=>"2027-03-02T09:00","end_local"=>"2027-03-02T13:00"],1,$planWeek);
$pdo->exec("UPDATE staff SET hourly_rate=12 WHERE id=2");
$change($app,["action"=>"save_shift","role_id"=>1,"staff_id"=>2,"segments"=>[$segment("2027-03-04T09:00","2027-03-04T11:00")]],1,$planWeek);
$picked = static function ($plan) {
    return array_values(array_filter(array_column($plan["proposals"],"staff_id")));
};
ok($picked($planHere())===[1] && $picked($planHere(["priority"=>"cost"]))===[2], "balancing hours and reducing cost make different choices");
$change($app,["action"=>"availability","staff_id"=>2,"kind"=>"preferred_unavailable","start_local"=>"2027-03-02T09:00","end_local"=>"2027-03-02T13:00"],1,$planWeek);
ok($picked($planHere(["priority"=>"cost"]))===[1],"availability preferences take priority over basic wages");
$pdo->exec("UPDATE staff SET hourly_rate=14 WHERE id=2");
$expiredDay="2028-01-03";
$expired=$segment($expiredDay."T09:00",$expiredDay."T12:00");
$expired["profile_id"]=$profile;
$change($app,["action"=>"save_shift","staff_id"=>0,"role_id"=>1,"segments"=>[$expired]],1,$expiredDay);
ok(!$app->suggestions(1,$expiredDay,["version"=>1])["proposals"][0]["staff_id"], "expired certification does not qualify a person for an opening");
// Persist a deterministic fixture for the read-only browser review.
$checkWeek="2027-02-22";
$change($app,["action"=>"demand","role_id"=>1,"required_people"=>2,"start_local"=>$checkWeek."T09:00","end_local"=>$checkWeek."T13:00"],1,$checkWeek);
$change($app,["action"=>"save_shift","role_id"=>1,"staff_id"=>0,"segments"=>[$segment($checkWeek."T09:00",$checkWeek."T13:00")]],1,$checkWeek);
$capped = $app->suggestions(1,$checkWeek,["version"=>2,"mode"=>"demand","budget"=>"70"]);
ok(count($picked($capped))===1 && !$capped["proposals"][1]["staff_id"], "additional wage limit is shared across all proposed changes");
$pdo->exec("DELETE FROM rota_account_areas WHERE admin_id=2");
$revoked = new RotaWorkspace($pdo, 2, $tz);
fails(function () use ($revoked) {
    $revoked->data(1, "2026-12-14");
}, "area revocation effective next request");
echo "$passed tests passed including MySQL integration.\n";

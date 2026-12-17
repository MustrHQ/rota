<?php
require_once __DIR__ . "/workforce_domain.php";
require_once __DIR__ . "/workforce_access.php";

require_once __DIR__ . "/workforce_catalogue.php";
require_once __DIR__ . "/workforce_planner.php";

class RotaWorkspace
{
    use RotaCatalogue, RotaPlanner;
    private $pdo;
    private $actor;
    private $role;
    private $tz;
    private $kitchens;
    public function __construct(PDO $pdo, int $actor, DateTimeZone $tz)
    {
        $this->pdo = $pdo;
        $this->actor = $actor;
        $this->tz = $tz;
        $this->role = workforce_role($pdo, $actor);
        $this->kitchens = workforce_kitchens($pdo, $actor, $this->role);
    }
    private function rows(string $sql, array $args = []): array
    {
        $q = $this->pdo->prepare($sql);
        $q->execute($args);
        return $q->fetchAll();
    }
    private function run(string $sql, array $args = []): void
    {
        $q = $this->pdo->prepare($sql);
        $q->execute($args);
    }
    public function owner(): void
    {
        if ($this->role !== "owner") {
            throw new DomainException("Owner access required.");
        }
    }
    public function scope(int $brand): void
    {
        if (
            !in_array(
                $brand,
                array_map("intval", array_column($this->kitchens, "id")),
                true,
            )
        ) {
            throw new DomainException("That kitchen is outside your access.");
        }
    }
    private function staff(int $id, int $brand, bool $lock = false): void
    {
        $r = $this->rows(
            "SELECT s.id FROM staff s JOIN staff_brands b ON b.staff_id=s.id WHERE s.id=? AND b.brand_id=? AND s.is_active=1" .
                ($lock ? " FOR UPDATE" : ""),
            [$id, $brand],
        );
        if (!$r) {
            throw new DomainException(
                "The employee must be active and assigned to this kitchen.",
            );
        }
    }
    private function skill(int $staff, int $role): void
    {
        if (!$role) {
            return;
        }
        if (
            !$this->rows("SELECT id FROM roles WHERE id=? AND is_active=1", [
                $role,
            ])
        ) {
            throw new InvalidArgumentException("Choose an active job.");
        }
        if (
            $staff &&
            !$this->rows(
                "SELECT role_id FROM staff_roles WHERE staff_id=? AND role_id=?",
                [$staff, $role],
            )
        ) {
            throw new InvalidArgumentException(
                "This employee is not assigned to that job.",
            );
        }
    }
    private function audit(
        ?int $brand,
        string $action,
        ?int $id,
        $before,
        $after
    ): void {
        $this->run(
            "INSERT INTO rota_audit (brand_id,actor_id,action,entity_id,before_data,after_data,created_at) VALUES (?,?,?,?,?,?,UTC_TIMESTAMP())",
            [
                $brand,
                $this->actor,
                $action,
                $id,
                json_encode($before, JSON_THROW_ON_ERROR),
                json_encode($after, JSON_THROW_ON_ERROR),
            ],
        );
    }
    private function weekLock(int $brand, string $week, int $expected): array
    {
        $this->run(
            "INSERT IGNORE INTO rota_weeks (brand_id,week_start) VALUES (?,?)",
            [$brand, $week],
        );
        $r = $this->rows(
            "SELECT * FROM rota_weeks WHERE brand_id=? AND week_start=? FOR UPDATE",
            [$brand, $week],
        )[0];
        if ((int) $r["version"] !== $expected) {
            throw new UnexpectedValueException(
                "Another manager changed this week. Reload before continuing.",
            );
        }
        return $r;
    }
    private function bump(int $brand, string $week): void
    {
        $this->run(
            "UPDATE rota_weeks SET version=version+1 WHERE brand_id=? AND week_start=?",
            [$brand, $week],
        );
    }
    private function shifts(int $brand, string $week): array
    {
        $rows = $this->rows(
            "SELECT sh.*,s.name AS staff_name,s.hourly_rate,r.name AS job FROM rota_shifts sh LEFT JOIN staff s ON s.id=sh.staff_id LEFT JOIN roles r ON r.id=sh.role_id WHERE sh.brand_id=? AND sh.week_start=? ORDER BY sh.starts_at,sh.id",
            [$brand, $week],
        );
        foreach ($rows as &$r) {
            $r["segments"] = json_decode($r["segments"], true);
            $r["paid_minutes"] = rota_paid_minutes($r["segments"]);
        }
        unset($r);
        return $rows;
    }
    private function postedConflict(
        int $staff,
        string $start,
        string $end,
        int $excludeBrand = 0,
        string $excludeWeek = ""
    ): bool {
        // Read only the latest publication of each kitchen/week. Do not disclose
        // another area's employees or times in a validation response.
        $rows = $this->rows(
            "SELECT p.brand_id,p.week_start,p.payload FROM rota_publications p JOIN rota_weeks w ON w.brand_id=p.brand_id AND w.week_start=p.week_start AND w.published_version=p.version WHERE p.week_start>=? AND p.week_start<=?",
            [
                (new DateTimeImmutable($start, new DateTimeZone("UTC")))
                    ->setTimezone($this->tz)
                    ->modify("-8 days")
                    ->format("Y-m-d"),
                (new DateTimeImmutable($end, new DateTimeZone("UTC")))
                    ->setTimezone($this->tz)
                    ->format("Y-m-d"),
            ],
        );
        foreach ($rows as $r) {
            if (
                (int) $r["brand_id"] === $excludeBrand &&
                $r["week_start"] === $excludeWeek
            ) {
                continue;
            }
            foreach (
                json_decode($r["payload"], true, 512, JSON_THROW_ON_ERROR)
                as $s
            ) {
                if (
                    (int) $s["staff_id"] === $staff &&
                    rota_overlap($start, $end, $s["starts_at"], $s["ends_at"])
                ) {
                    return true;
                }
            }
        }
        return false;
    }
    private function validateShift(
        array $d,
        int $brand,
        string $week,
        int $ignore = 0
    ): array {
        $staff = (int) ($d["staff_id"] ?? 0);
        $role = (int) ($d["role_id"] ?? 0);
        if ($staff) {
            $this->staff($staff, $brand, true);
        }
        $this->skill($staff, $role);
        $seg = rota_segments($d["segments"] ?? [], $this->tz);
        $start = $seg[0]["start"];
        $end = $seg[count($seg) - 1]["end"];
        $local = (new DateTimeImmutable($start, new DateTimeZone("UTC")))
            ->setTimezone($this->tz)
            ->format("Y-m-d");
        if (rota_week($local) !== $week) {
            throw new InvalidArgumentException(
                "Shift must start inside the selected week.",
            );
        }
        foreach ($seg as &$s) {
            $this->checkSegment($brand, $staff, $s);
            if ($s["type"] === "transfer") {
                $this->scope($s["brand_id"]);
                if ($staff) {
                    $this->staff($staff, $s["brand_id"], true);
                }
                $this->skill($staff, $s["role_id"]);
            } else {
                $s["brand_id"] = $brand;
                $s["role_id"] = $role;
            }
        }
        unset($s);
        if ($staff) {
            // The employee row lock serialises edits across kitchens and weeks.
            if (
                $this->rows(
                    "SELECT id FROM rota_shifts WHERE staff_id=? AND id<>? AND starts_at<? AND ends_at>? LIMIT 1 FOR UPDATE",
                    [$staff, $ignore, $end, $start],
                )
            ) {
                throw new InvalidArgumentException(
                    "This employee already has an overlapping draft shift.",
                );
            }
            if (
                $this->rows(
                    "SELECT id FROM rota_availability WHERE staff_id=? AND kind='unavailable' AND starts_at<? AND ends_at>? LIMIT 1 FOR UPDATE",
                    [$staff, $end, $start],
                )
            ) {
                throw new InvalidArgumentException(
                    "The shift overlaps recorded unavailability.",
                );
            }
            $a = (new DateTimeImmutable($start, new DateTimeZone("UTC")))
                ->setTimezone($this->tz)
                ->format("Y-m-d");
            $b = (new DateTimeImmutable($end, new DateTimeZone("UTC")))
                ->modify("-1 second")
                ->setTimezone($this->tz)
                ->format("Y-m-d");
            if (
                $this->rows(
                    "SELECT id FROM rota_requests WHERE staff_id=? AND status IN ('approved','cancel_submitted') AND starts_on<=? AND ends_on>=? LIMIT 1 FOR UPDATE",
                    [$staff, $b, $a],
                )
            ) {
                throw new InvalidArgumentException(
                    "The shift overlaps approved time off.",
                );
            }
        }
        $label = trim((string) ($d["label"] ?? ""));
        $comments = trim((string) ($d["comments"] ?? ""));
        if (mb_strlen($label) > 80 || mb_strlen($comments) > 2000) {
            throw new InvalidArgumentException(
                "Limit labels to 80 characters and comments to 2,000.",
            );
        }
        return [
            "staff_id" => $staff ?: null,
            "role_id" => $role ?: null,
            "starts_at" => $start,
            "ends_at" => $end,
            "label" => $label,
            "comments" => $comments,
            "segments" => json_encode($seg, JSON_THROW_ON_ERROR),
        ];
    }
    private function insertShift(array $d, int $brand, string $week): int
    {
        $this->run(
            "INSERT INTO rota_shifts (brand_id,week_start,staff_id,role_id,starts_at,ends_at,label,comments,segments,created_by,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())",
            array_merge([$brand, $week], array_values($d), [$this->actor]),
        );
        return (int) $this->pdo->lastInsertId();
    }
    public function bootstrap(): array
    {
        $ids = array_map("intval", array_column($this->kitchens, "id"));
        $staff = [];
        if ($ids) {
            $marks = implode(",", array_fill(0, count($ids), "?"));
            $staff = $this->rows(
                "SELECT DISTINCT s.id,s.name FROM staff s JOIN staff_brands b ON b.staff_id=s.id WHERE s.is_active=1 AND b.brand_id IN ($marks) ORDER BY s.name",
                $ids,
            );
        }
        return [
            "role" => $this->role,
            "kitchens" => $this->kitchens,
            "staff" => $staff,
            "roles" => $this->rows(
                "SELECT id,name FROM roles WHERE is_active=1 ORDER BY name",
            ),
            "timezone" => $this->tz->getName(),
        ];
    }
    public function data(int $brand, string $week): array
    {
        $this->scope($brand);
        $week = rota_week($week);
        $to = (new DateTimeImmutable($week))
            ->modify("+7 days")
            ->format("Y-m-d");
        $start = rota_instant($week . "T00:00", $this->tz);
        $end = rota_instant($to . "T00:00", $this->tz);
        // Read the version first. A concurrent write during the rest of the
        // fetch must leave the browser with a stale token, never a newer one.
        $state = $this->rows(
            "SELECT * FROM rota_weeks WHERE brand_id=? AND week_start=?",
            [$brand, $week],
        );
        $shifts = $this->shifts($brand, $week);
        $pub = $this->rows(
            "SELECT p.payload,p.version,p.posted_at FROM rota_publications p JOIN rota_weeks w ON w.brand_id=p.brand_id AND w.week_start=p.week_start AND w.published_version=p.version WHERE p.brand_id=? AND p.week_start=? LIMIT 1",
            [$brand, $week],
        );
        $staff = $this->rows(
            "SELECT s.id,s.name,s.hourly_rate,
                (SELECT CASE WHEN COUNT(*)>1 THEN 'Multiple roles' ELSE MAX(r.name) END
                 FROM staff_roles sr JOIN roles r ON r.id=sr.role_id WHERE sr.staff_id=s.id AND r.is_active=1) AS default_job
             FROM staff s JOIN staff_brands b ON b.staff_id=s.id WHERE b.brand_id=? AND s.is_active=1 ORDER BY s.name",
            [$brand],
        );
        $requests = $this->rows(
            "SELECT q.*,s.name AS staff_name FROM rota_requests q JOIN staff s ON s.id=q.staff_id WHERE q.brand_id=? AND q.starts_on<? AND q.ends_on>=? ORDER BY q.starts_on",
            [$brand, $to, $week],
        );
        $availability = $this->rows(
            "SELECT a.*,s.name AS staff_name FROM rota_availability a JOIN staff s ON s.id=a.staff_id WHERE a.brand_id=? AND a.starts_at<? AND a.ends_at>? ORDER BY a.starts_at",
            [$brand, $end, $start],
        );
        $demand = $this->rows(
            "SELECT * FROM rota_demand WHERE brand_id=? AND starts_at<? AND ends_at>? ORDER BY starts_at",
            [$brand, $end, $start],
        );
        $actuals = $this->rows(
            "SELECT t.staff_id,t.clock_in,t.clock_out,s.name AS staff_name,s.hourly_rate FROM time_entries t JOIN staff s ON s.id=t.staff_id WHERE t.brand_id=? AND t.clock_in<? AND (t.clock_out>? OR t.clock_out IS NULL) ORDER BY t.clock_in",
            [$brand, $end, $start],
        );
        $rules = $this->rows("SELECT * FROM rota_rules WHERE brand_id=?", [
            $brand,
        ]);
        $rules = $rules[0] ?? [
            "max_shift_minutes" => 960,
            "min_rest_minutes" => 660,
            "max_week_minutes" => 2880,
        ];
        return [
            "week" => $week,
            "version" => (int) ($state[0]["version"] ?? 0),
            "published_version" => isset($state[0]["published_version"])
                ? (int) $state[0]["published_version"]
                : null,
            "shifts" => $shifts,
            "published" => $pub ? json_decode($pub[0]["payload"], true) : [],
            "posted_at" => $pub[0]["posted_at"] ?? null,
            "publications" => $this->rows(
                "SELECT version,posted_at FROM rota_publications WHERE brand_id=? AND week_start=? ORDER BY version DESC LIMIT 20",
                [$brand, $week],
            ),
            "staff" => $staff,
            "requests" => $requests,
            "availability" => $availability,
            "demand" => $demand,
            "actuals" => $actuals,
            "rules" => $rules,
            "catalogue" => $this->catalogue($brand, $week, $to),
            "sales_history" => $this->forecastHistory($brand, $week),
            "violations" => $this->violations($brand, $week, $shifts, $rules),
            "forecasts" => $this->rows(
                "SELECT * FROM rota_forecasts WHERE brand_id=? AND day>=? AND day<? ORDER BY day",
                [$brand, $week, $to],
            ),
            "templates" => $this->rows(
                "SELECT * FROM rota_templates WHERE brand_id=? ORDER BY name",
                [$brand],
            ),
            "audit" => $this->rows(
                "SELECT a.id,a.action,a.entity_id,a.before_data,a.after_data,a.created_at,ad.username AS actor FROM rota_audit a LEFT JOIN admins ad ON ad.id=a.actor_id WHERE a.brand_id=? ORDER BY a.id DESC LIMIT 100",
                [$brand],
            ),
        ];
    }
    private function violations(
        int $brand,
        string $week,
        array $shifts,
        array $rules
    ): array {
        $out = [];
        $totals = [];
        foreach ($shifts as $s) {
            $span = rota_work_span($s["segments"]);
            if (!$span) {
                continue;
            }
            [$from, $until] = $span;
            $minutes = rota_work_minutes($s["segments"]);
            if (
                rota_minutes($from, $until) >
                (int) $rules["max_shift_minutes"]
            ) {
                $out[] = [
                    "severity" => "warning",
                    "shift_id" => $s["id"],
                    "message" => "Shift exceeds the configured duration limit.",
                ];
            }
            if (
                $minutes > 360 &&
                !array_filter($s["segments"], function ($x) {
                    return $x["type"] === "break";
                })
            ) {
                $out[] = [
                    "severity" => "warning",
                    "shift_id" => $s["id"],
                    "message" =>
                        "More than six hours of work without a recorded break.",
                ];
            }
            if ($s["staff_id"]) {
                $sid = (int) $s["staff_id"];
                $totals[$sid] = ($totals[$sid] ?? 0) + $minutes;
                $near = $this->rows(
                    "SELECT segments FROM rota_shifts WHERE staff_id=? AND id<>? AND starts_at<? AND ends_at>?",
                    [
                        $sid,
                        $s["id"],
                        gmdate(
                            "Y-m-d H:i:s",
                            strtotime($until . " UTC") +
                                (int) $rules["min_rest_minutes"] * 60,
                        ),
                        gmdate(
                            "Y-m-d H:i:s",
                            strtotime($from . " UTC") -
                                (int) $rules["min_rest_minutes"] * 60,
                        ),
                    ],
                );
                foreach ($near as $n) {
                    $other = rota_work_span(json_decode($n["segments"], true, 512, JSON_THROW_ON_ERROR));
                    if (!$other) {
                        continue;
                    }
                    $gap = max(rota_minutes($other[1], $from), rota_minutes($until, $other[0]));
                    if ($gap >= 0 && $gap < (int) $rules["min_rest_minutes"]) {
                        $out[] = [
                            "severity" => "warning",
                            "shift_id" => $s["id"],
                            "message" =>
                                "Rest between shifts is below the configured minimum.",
                        ];
                        break;
                    }
                }
            }
        }
        foreach ($totals as $sid => $mins) {
            if ($mins > (int) $rules["max_week_minutes"]) {
                $out[] = [
                    "severity" => "warning",
                    "staff_id" => $sid,
                    "message" =>
                        "Scheduled hours in this kitchen exceed the configured weekly threshold.",
                ];
            }
        }
        return $out;
    }
    public function mutate(array $p): array
    {
        $action = (string) ($p["action"] ?? "");
        if ($action === "save_workspace") {
            return $this->saveWorkspace($p);
        }
        $brand = (int) ($p["brand_id"] ?? 0);
        $week = rota_week((string) ($p["week"] ?? ""));
        $this->scope($brand);
        $ownsTransaction = !$this->pdo->inTransaction();
        if ($ownsTransaction) {
            $this->pdo->beginTransaction();
        }
        try {
            $state = $this->weekLock(
                $brand,
                $week,
                (int) ($p["version"] ?? -1),
            );
            if (in_array($action, ["add_profile", "set_staff_profile", "add_pay_code"], true)) {
                $this->changeCatalogue($brand, $action, $p);
            } elseif ($action === "save_shift") {
                $id = (int) ($p["id"] ?? 0);
                $old = null;
                if ($id) {
                    $old =
                        $this->rows(
                            "SELECT * FROM rota_shifts WHERE id=? AND brand_id=? AND week_start=?",
                            [$id, $brand, $week],
                        )[0] ?? null;
                    if (!$old) {
                        throw new DomainException(
                            "Shift not found in this week.",
                        );
                    }
                }
                $d = $this->validateShift($p, $brand, $week, $id);
                if ($id) {
                    $this->run(
                        "UPDATE rota_shifts SET staff_id=?,role_id=?,starts_at=?,ends_at=?,label=?,comments=?,segments=?,updated_at=UTC_TIMESTAMP() WHERE id=?",
                        array_merge(array_values($d), [$id]),
                    );
                } else {
                    $id = $this->insertShift($d, $brand, $week);
                }
                $this->audit($brand, "save_shift", $id, $old, $d);
                $repeat = (int) ($p["repeat_days"] ?? 1);
                if ($repeat < 1 || $repeat > 7) {
                    throw new InvalidArgumentException(
                        "Repeat for 1 to 7 days within the selected week.",
                    );
                }
                for ($day = 1; $day < $repeat; $day++) {
                    $copy = $this->editable($d);
                    foreach ($copy["segments"] as &$seg) {
                        $seg["start_local"] = (new DateTimeImmutable(
                            $seg["start_local"],
                        ))
                            ->modify("+$day days")
                            ->format("Y-m-d\TH:i");
                        $seg["end_local"] = (new DateTimeImmutable(
                            $seg["end_local"],
                        ))
                            ->modify("+$day days")
                            ->format("Y-m-d\TH:i");
                        unset($seg["start_offset"], $seg["end_offset"]);
                    }
                    unset($seg);
                    $valid = $this->validateShift($copy, $brand, $week);
                    $copyId = $this->insertShift($valid, $brand, $week);
                    $this->audit($brand, "repeat_shift", $copyId, null, $valid);
                }
            } elseif ($action === "bulk") {
                $ids = array_values(
                    array_unique(array_map("intval", $p["ids"] ?? [])),
                );
                sort($ids);
                if (!$ids || count($ids) > 100) {
                    throw new InvalidArgumentException(
                        "Select between 1 and 100 shifts.",
                    );
                }
                $mode = (string) ($p["mode"] ?? "");
                if (
                    !in_array(
                        $mode,
                        ["delete", "assign", "unassign", "copy", "swap", "edit"],
                        true,
                    )
                ) {
                    throw new InvalidArgumentException("Unknown bulk action.");
                }
                if ($mode === "swap" && count($ids) !== 2) {
                    throw new InvalidArgumentException(
                        "Select exactly two shifts to swap.",
                    );
                }
                $records = [];
                foreach ($ids as $id) {
                    $r =
                        $this->rows(
                            "SELECT * FROM rota_shifts WHERE id=? AND brand_id=? AND week_start=?",
                            [$id, $brand, $week],
                        )[0] ?? null;
                    if (!$r) {
                        throw new DomainException(
                            "Every selected shift must belong to this kitchen and week.",
                        );
                    }
                    $records[] = $r;
                }
                // Remove swapped assignments inside this transaction before validating both new assignments.
                if ($mode === "swap") {
                    foreach ($records as $r) {
                        $this->run(
                            "UPDATE rota_shifts SET staff_id=NULL WHERE id=?",
                            [$r["id"]],
                        );
                    };
                }
                foreach ($records as $i => $r) {
                    if ($mode === "delete") {
                        $this->run("DELETE FROM rota_shifts WHERE id=?", [
                            $r["id"],
                        ]);
                        $this->audit(
                            $brand,
                            "delete_shift",
                            (int) $r["id"],
                            $r,
                            null,
                        );
                        continue;
                    }
                    $d = $this->editable($r);
                    if ($mode === "edit") {
                        $fields = $p["fields"] ?? [];
                        if (!is_array($fields) || !$fields || array_diff($fields, ["label", "comments", "role_id"])) {
                            throw new InvalidArgumentException("Choose label, comments or job fields to edit.");
                        }
                        foreach ($fields as $field) {
                            $d[$field] = $p[$field] ?? "";
                        }
                    }
                    $d["staff_id"] =
                        $mode === "unassign"
                            ? 0
                            : ($mode === "swap"
                                ? $records[1 - $i]["staff_id"] ?? 0
                                : ($mode === "assign"
                                    ? (int) ($p["staff_id"] ?? 0)
                                    : $r["staff_id"] ?? 0));
                    if ($mode === "assign" && !$d["staff_id"]) {
                        throw new InvalidArgumentException(
                            "Choose an employee.",
                        );
                    }
                    if ($mode === "copy") {
                        $days = (int) ($p["days"] ?? 0);
                        if ($days < 1 || $days > 6) {
                            throw new InvalidArgumentException(
                                "Copy by 1 to 6 days within this week.",
                            );
                        }
                        foreach ($d["segments"] as &$s) {
                            $s["start_local"] = (new DateTimeImmutable(
                                $s["start_local"],
                            ))
                                ->modify("+$days days")
                                ->format("Y-m-d\TH:i");
                            $s["end_local"] = (new DateTimeImmutable(
                                $s["end_local"],
                            ))
                                ->modify("+$days days")
                                ->format("Y-m-d\TH:i");
                            unset($s["start_offset"], $s["end_offset"]);
                        }
                        unset($s);
                    }
                    $v = $this->validateShift(
                        $d,
                        $brand,
                        $week,
                        $mode === "copy" ? 0 : (int) $r["id"],
                    );
                    if ($mode === "copy") {
                        $new = $this->insertShift($v, $brand, $week);
                    } else {
                        $new = (int) $r["id"];
                        $this->run(
                            "UPDATE rota_shifts SET staff_id=?,role_id=?,starts_at=?,ends_at=?,label=?,comments=?,segments=?,updated_at=UTC_TIMESTAMP() WHERE id=?",
                            array_merge(array_values($v), [$new]),
                        );
                    }
                    $this->audit(
                        $brand,
                        $mode . "_shift",
                        $new,
                        $mode === "copy" ? null : $r,
                        $v,
                    );
                }
            } elseif ($action === "publish") {
                $shifts = $this->shifts($brand, $week);
                if (
                    $state["published_version"] !== null &&
                    (int) $state["published_version"] ===
                        (int) $state["version"]
                ) {
                    throw new InvalidArgumentException(
                        "This version is already posted.",
                    );
                }
                if (!in_array($p["confirmed"] ?? null, [true, 1, "1"], true)) {
                    throw new InvalidArgumentException(
                        "Confirm the publication preview.",
                    );
                }
                // Validate again against current staff, leave and availability before posting.
                foreach ($shifts as $s) {
                    $this->validateShift(
                        $this->editable($s),
                        $brand,
                        $week,
                        (int) $s["id"],
                    );
                    if (
                        $s["staff_id"] &&
                        $this->postedConflict(
                            (int) $s["staff_id"],
                            $s["starts_at"],
                            $s["ends_at"],
                            $brand,
                            $week,
                        )
                    ) {
                        throw new InvalidArgumentException(
                            "A shift conflicts with a posted schedule in another kitchen or week. Repost the original schedule after removing that assignment first.",
                        );
                    }
                }
                $this->run(
                    "INSERT INTO rota_publications (brand_id,week_start,version,payload,posted_by,posted_at) VALUES (?,?,?,?,?,UTC_TIMESTAMP())",
                    [
                        $brand,
                        $week,
                        $state["version"],
                        json_encode($shifts, JSON_THROW_ON_ERROR),
                        $this->actor,
                    ],
                );
                $this->run(
                    "UPDATE rota_weeks SET published_version=version,published_at=UTC_TIMESTAMP() WHERE brand_id=? AND week_start=?",
                    [$brand, $week],
                );
                $this->audit($brand, "publish_week", null, null, [
                    "week" => $week,
                    "version" => $state["version"],
                    "shift_count" => count($shifts),
                ]);
                if ($ownsTransaction) {
                    $this->pdo->commit();
                }
                return [
                    "message" =>
                        "Schedule posted. The saved posted snapshot is available in Posted view. No external notifications were sent.",
                ];
            } elseif ($action === "unpublish") {
                if (!in_array($p["confirmed"] ?? null, [true, 1, "1"], true) || $state["published_version"] === null) {
                    throw new InvalidArgumentException("Review a posted schedule before withdrawing it.");
                }
                $this->run("UPDATE rota_weeks SET published_version=NULL,published_at=NULL WHERE brand_id=? AND week_start=?", [$brand, $week]);
                $this->audit($brand, "unpublish_week", null, ["week" => $week, "version" => $state["published_version"]], null);
            } elseif ($action === "remove_template") {
                $id = (int) ($p["id"] ?? 0);
                $old = $this->rows("SELECT * FROM rota_templates WHERE id=? AND brand_id=?", [$id, $brand])[0] ?? null;
                if (!$old) {
                    throw new DomainException("Template not found in this kitchen.");
                }
                $this->run("DELETE FROM rota_templates WHERE id=? AND brand_id=?", [$id, $brand]);
                $this->audit($brand, "remove_template", $id, $old, null);
            } elseif ($action === "import_pattern") {
                if ($this->shifts($brand, $week)) {
                    throw new InvalidArgumentException(
                        "Pattern import requires an empty draft week.",
                    );
                }
                $rows = $this->rows(
                    "SELECT sc.*,sr.role_id FROM schedules sc JOIN staff_brands sb ON sb.staff_id=sc.staff_id JOIN staff st ON st.id=sc.staff_id LEFT JOIN (SELECT staff_id,MIN(role_id) AS role_id FROM staff_roles GROUP BY staff_id) sr ON sr.staff_id=sc.staff_id WHERE sb.brand_id=? AND st.is_active=1 ORDER BY sc.staff_id,sc.dow",
                    [$brand],
                );
                foreach ($rows as $r) {
                    if (!$r["expected_end"]) {
                        throw new InvalidArgumentException(
                            "Every imported pattern needs an end time. Set missing ends under Rota first.",
                        );
                    }
                    $date = (new DateTimeImmutable($week))
                        ->modify("+" . ((int) $r["dow"] - 1) . " days")
                        ->format("Y-m-d");
                    $endDate =
                        substr($r["expected_end"], 0, 5) <=
                        substr($r["expected_start"], 0, 5)
                            ? (new DateTimeImmutable($date))
                                ->modify("+1 day")
                                ->format("Y-m-d")
                            : $date;
                    $v = $this->validateShift(
                        [
                            "staff_id" => $r["staff_id"],
                            "role_id" => $r["role_id"],
                            "segments" => [
                                [
                                    "type" => "regular",
                                    "start_local" =>
                                        $date .
                                        "T" .
                                        substr($r["expected_start"], 0, 5),
                                    "end_local" =>
                                        $endDate .
                                        "T" .
                                        substr($r["expected_end"], 0, 5),
                                ],
                            ],
                        ],
                        $brand,
                        $week,
                    );
                    $id = $this->insertShift($v, $brand, $week);
                    $this->audit($brand, "import_pattern", $id, null, $v);
                }
            } elseif ($action === "save_template") {
                $name = trim((string) ($p["name"] ?? ""));
                if ($name === "" || mb_strlen($name) > 80) {
                    throw new InvalidArgumentException(
                        "Enter a template name up to 80 characters.",
                    );
                }
                $v = $this->validateShift(
                    $p,
                    $brand,
                    $week,
                    (int) ($p["id"] ?? 0),
                );
                $d = $this->editable($v);
                $this->run(
                    "INSERT INTO rota_templates (brand_id,name,payload) VALUES (?,?,?)",
                    [$brand, $name, json_encode($d, JSON_THROW_ON_ERROR)],
                );
                $this->audit(
                    $brand,
                    "save_template",
                    (int) $this->pdo->lastInsertId(),
                    null,
                    ["name" => $name, "payload" => $d],
                );
            } elseif ($action === "request") {
                $sid = (int) ($p["staff_id"] ?? 0);
                $this->staff($sid, $brand, true);
                $a = rota_date((string) ($p["starts_on"] ?? ""));
                $b = rota_date((string) ($p["ends_on"] ?? ""));
                if (
                    $b < $a ||
                    (new DateTimeImmutable($a))->diff(new DateTimeImmutable($b))
                        ->days > 366
                ) {
                    throw new InvalidArgumentException(
                        "Choose a time-off range no longer than a year.",
                    );
                }
                $code = trim((string) ($p["paycode"] ?? ""));
                $reason = trim((string) ($p["reason"] ?? ""));
                if (
                    !$code ||
                    mb_strlen($code) > 60 ||
                    mb_strlen($reason) > 500
                ) {
                    throw new InvalidArgumentException(
                        "Enter a time-off code up to 60 characters and a note up to 500.",
                    );
                }
                $this->run(
                    "INSERT INTO rota_requests (brand_id,staff_id,starts_on,ends_on,paycode,reason,status,updated_at) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP())",
                    [$brand, $sid, $a, $b, $code, $reason, "submitted"],
                );
                $this->audit(
                    $brand,
                    "submit_request",
                    (int) $this->pdo->lastInsertId(),
                    null,
                    [
                        "staff_id" => $sid,
                        "starts_on" => $a,
                        "ends_on" => $b,
                        "paycode" => $code,
                    ],
                );
            } elseif ($action === "request_transition") {
                $r =
                    $this->rows(
                        "SELECT * FROM rota_requests WHERE id=? AND brand_id=? FOR UPDATE",
                        [(int) ($p["id"] ?? 0), $brand],
                    )[0] ?? null;
                if (!$r) {
                    throw new DomainException("Request not found.");
                }
                if (
                    (int) $r["version"] !== (int) ($p["request_version"] ?? -1)
                ) {
                    throw new UnexpectedValueException(
                        "The request was updated. Reload it.",
                    );
                }
                $this->staff((int) $r["staff_id"], $brand, true);
                $next = rota_request_transition(
                    $r["status"],
                    (string) ($p["transition"] ?? ""),
                );
                if ($next === "approved") {
                    $start = rota_instant(
                        $r["starts_on"] . "T00:00",
                        $this->tz,
                    );
                    $end = rota_instant(
                        (new DateTimeImmutable($r["ends_on"]))
                            ->modify("+1 day")
                            ->format("Y-m-d") . "T00:00",
                        $this->tz,
                    );
                    if (
                        $this->rows(
                            "SELECT id FROM rota_shifts WHERE staff_id=? AND starts_at<? AND ends_at>? LIMIT 1",
                            [$r["staff_id"], $end, $start],
                        ) ||
                        $this->postedConflict(
                            (int) $r["staff_id"],
                            $start,
                            $end,
                        )
                    ) {
                        throw new InvalidArgumentException(
                            "Remove overlapping shifts and repost affected weeks before approving time off.",
                        );
                    }
                }
                $this->run(
                    "UPDATE rota_requests SET status=?,version=version+1,updated_at=UTC_TIMESTAMP() WHERE id=?",
                    [$next, $r["id"]],
                );
                $this->audit($brand, "request_" . $next, (int) $r["id"], $r, [
                    "status" => $next,
                ]);
            } elseif ($action === "availability_series") {
                $intervals = $p["intervals"] ?? null;
                if (!is_array($intervals) || !$intervals || count($intervals) > 70) {
                    throw new InvalidArgumentException("Choose 1 to 70 availability intervals.");
                }
                $windows = [];
                foreach ($intervals as $entry) {
                    if (!is_array($entry)) {
                        throw new InvalidArgumentException("Check each availability segment.");
                    }
                    $from = (string) ($entry["start_local"] ?? "");
                    $to = (string) ($entry["end_local"] ?? "");
                    $day = substr($from, 0, 10);
                    $next = (new DateTimeImmutable(rota_date($day), new DateTimeZone("UTC")))
                        ->modify("+1 day")->format("Y-m-d");
                    if (rota_week($day) !== $week || substr($to, 0, 10) > $next ||
                        (substr($to, 0, 10) === $next && substr($to, 11) > substr($from, 11))) {
                        throw new InvalidArgumentException("Each segment must start in the selected week and fit within one local day.");
                    }
                    $a = rota_instant($from, $this->tz, (string) ($entry["start_offset"] ?? ""));
                    $b = rota_instant($to, $this->tz, (string) ($entry["end_offset"] ?? ""));
                    foreach ($windows as $window) {
                        if (rota_overlap($a, $b, $window[0], $window[1])) {
                            throw new InvalidArgumentException("Availability segments in this entry overlap.");
                        }
                    }
                    $windows[] = [$a, $b];
                    $this->recordAvailability($brand, (int) ($p["staff_id"] ?? 0), $entry);
                }
            } elseif ($action === "availability") {
                $this->recordAvailability($brand, (int) ($p["staff_id"] ?? 0), $p);
            } elseif (
                $action === "remove_availability" ||
                $action === "remove_demand"
            ) {
                $table =
                    $action === "remove_availability"
                        ? "rota_availability"
                        : "rota_demand";
                $r =
                    $this->rows(
                        "SELECT * FROM $table WHERE id=? AND brand_id=?",
                        [(int) ($p["id"] ?? 0), $brand],
                    )[0] ?? null;
                if (!$r) {
                    throw new DomainException("Record not found.");
                }
                if ($table === "rota_availability") {
                    $this->staff((int) $r["staff_id"], $brand, true);
                }
                $this->run("DELETE FROM $table WHERE id=?", [$r["id"]]);
                $this->audit($brand, $action, (int) $r["id"], $r, null);
            } elseif ($action === "demand") {
                $a = rota_instant(
                    (string) ($p["start_local"] ?? ""),
                    $this->tz,
                    (string) ($p["start_offset"] ?? ""),
                );
                $b = rota_instant(
                    (string) ($p["end_local"] ?? ""),
                    $this->tz,
                    (string) ($p["end_offset"] ?? ""),
                );
                $role = (int) ($p["role_id"] ?? 0);
                $this->skill(0, $role);
                $count = (int) ($p["required_people"] ?? 0);
                if (
                    $b <= $a ||
                    rota_minutes($a, $b) > 1440 ||
                    $count < 1 ||
                    $count > 1000
                ) {
                    throw new InvalidArgumentException(
                        "Demand needs 1–1,000 people for a range of up to 24 hours.",
                    );
                }
                if (
                    $this->rows(
                        "SELECT id FROM rota_demand WHERE brand_id=? AND COALESCE(role_id,0)=? AND starts_at<? AND ends_at>?",
                        [$brand, $role, $b, $a],
                    )
                ) {
                    throw new InvalidArgumentException(
                        "Demand ranges for the same job must not overlap.",
                    );
                }
                $this->run(
                    "INSERT INTO rota_demand (brand_id,role_id,starts_at,ends_at,required_people) VALUES (?,?,?,?,?)",
                    [$brand, $role ?: null, $a, $b, $count],
                );
                $this->audit(
                    $brand,
                    "save_demand",
                    (int) $this->pdo->lastInsertId(),
                    null,
                    [$a, $b, $role, $count],
                );
            } elseif ($action === "forecast") {
                $date = rota_date((string) ($p["day"] ?? ""));
                if (rota_week($date) !== $week) {
                    throw new InvalidArgumentException(
                        "Forecast day must be in this week.",
                    );
                }
                $values = [];
                foreach (
                    [
                        "forecast_sales",
                        "actual_sales",
                        "budget_hours",
                        "forecast_hours",
                        "budget_cost",
                    ]
                    as $key
                ) {
                    $n = $p[$key] ?? 0;
                    if (
                        !is_numeric($n) ||
                        !is_finite((float) $n) ||
                        $n < 0 ||
                        $n > 999999
                    ) {
                        throw new InvalidArgumentException(
                            "Forecast values must be between zero and 999,999.",
                        );
                    }
                    $values[] = round((float) $n, 2);
                }
                $open = (string) ($p["opens_at"] ?? "");
                $close = (string) ($p["closes_at"] ?? "");
                foreach ([$open, $close] as $time) {
                    if (
                        $time !== "" &&
                        !preg_match(
                            '/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/',
                            $time,
                        )
                    ) {
                        throw new InvalidArgumentException(
                            "Use valid opening and closing times.",
                        );
                    }
                }
                $old = $this->rows(
                    "SELECT * FROM rota_forecasts WHERE brand_id=? AND day=?",
                    [$brand, $date],
                );
                $this->run(
                    "INSERT INTO rota_forecasts (brand_id,day,forecast_sales,actual_sales,budget_hours,forecast_hours,budget_cost,opens_at,closes_at) VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE forecast_sales=VALUES(forecast_sales),actual_sales=VALUES(actual_sales),budget_hours=VALUES(budget_hours),forecast_hours=VALUES(forecast_hours),budget_cost=VALUES(budget_cost),opens_at=VALUES(opens_at),closes_at=VALUES(closes_at)",
                    array_merge([$brand, $date], $values, [
                        $open ?: null,
                        $close ?: null,
                    ]),
                );
                if (array_key_exists("hourly_sales", $p)) {
                    $this->saveHourlySales($brand, $date, $p["hourly_sales"], $values[0]);
                } elseif ($old && (float) $old[0]["forecast_sales"] !== (float) $values[0] &&
                    isset($this->catalogue($brand, $date, (new DateTimeImmutable($date))->modify("+1 day")->format("Y-m-d"))["hourly"][$date])) {
                    throw new InvalidArgumentException("Review the existing hourly breakdown before changing the forecast total.");
                }
                $this->audit($brand, "save_forecast", null, $old, [
                    "day" => $date,
                    "values" => $values,
                    "opens_at" => $open,
                    "closes_at" => $close,
                ]);
            } elseif ($action === "rules") {
                $max = (int) ($p["max_shift_minutes"] ?? 0);
                $rest = (int) ($p["min_rest_minutes"] ?? 0);
                $weekMax = (int) ($p["max_week_minutes"] ?? 0);
                if (
                    $max < 60 ||
                    $max > 1440 ||
                    $rest < 0 ||
                    $rest > 2880 ||
                    $weekMax < 60 ||
                    $weekMax > 10080
                ) {
                    throw new InvalidArgumentException(
                        "Rule limits are outside the supported range.",
                    );
                }
                $old = $this->rows(
                    "SELECT * FROM rota_rules WHERE brand_id=?",
                    [$brand],
                );
                $this->run(
                    "INSERT INTO rota_rules (brand_id,max_shift_minutes,min_rest_minutes,max_week_minutes) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE max_shift_minutes=VALUES(max_shift_minutes),min_rest_minutes=VALUES(min_rest_minutes),max_week_minutes=VALUES(max_week_minutes)",
                    [$brand, $max, $rest, $weekMax],
                );
                $this->audit($brand, "save_rules", null, $old, [
                    $max,
                    $rest,
                    $weekMax,
                ]);
            } else {
                throw new InvalidArgumentException("Unknown action.");
            }
            $this->bump($brand, $week);
            if ($ownsTransaction) {
                $this->pdo->commit();
            }
            return [
                "message" =>
                    "Saved. Schedule edits remain drafts until posted.",
            ];
        } catch (Throwable $e) {
            if ($ownsTransaction && $this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
    }
    /** Save all pending kitchen edits in one transaction, retaining published snapshots. */
    private function saveWorkspace(array $p): array
    {
        $batches = $p["batches"] ?? null;
        if (!is_array($batches) || !$batches || count($batches) > 50) {
            throw new InvalidArgumentException("Save between 1 and 50 kitchens at a time.");
        }
        $seen = [];
        $count = 0;
        foreach ($batches as &$batch) {
            if (!is_array($batch) || !is_array($batch["changes"] ?? null) || !$batch["changes"]) {
                throw new InvalidArgumentException("Every kitchen needs a list of changes.");
            }
            $batch["brand_id"] = (int) ($batch["brand_id"] ?? 0);
            $batch["week"] = rota_week((string) ($batch["week"] ?? ""));
            $batch["version"] = (int) ($batch["version"] ?? -1);
            $this->scope($batch["brand_id"]);
            $key = $batch["brand_id"] . ":" . $batch["week"];
            if (isset($seen[$key])) {
                throw new InvalidArgumentException("Each kitchen/week must appear once.");
            }
            $seen[$key] = true;
            foreach ($batch["changes"] as $change) {
                if (!is_array($change) || !in_array($change["action"] ?? "", ["save_shift", "bulk"], true)) {
                    throw new InvalidArgumentException("Workspace saves accept shift changes only.");
                }
                if (($change["action"] ?? "") === "bulk" && !in_array($change["mode"] ?? "", ["delete", "unassign"], true)) {
                    throw new InvalidArgumentException("Save assignments using the reviewed shift values.");
                }
                if ((int) ($change["repeat_days"] ?? 1) !== 1) {
                    throw new InvalidArgumentException("Repeated shifts must be expanded before saving.");
                }
                if ($change["action"] === "bulk" && !is_array($change["ids"] ?? null)) {
                    throw new InvalidArgumentException("Choose shifts for this bulk change.");
                }
                $count += $change["action"] === "bulk" ? count($change["ids"]) : 1;
            }
        }
        unset($batch);
        if ($count > 300) {
            throw new InvalidArgumentException("Save at most 300 shift operations at once.");
        }
        usort($batches, function ($a, $b) {
            return [$a["brand_id"], $a["week"]] <=> [$b["brand_id"], $b["week"]];
        });
        $this->pdo->beginTransaction();
        try {
            foreach ($batches as $batch) {
                $this->weekLock($batch["brand_id"], $batch["week"], $batch["version"]);
            }
            // Lock every touched row and keep the true before-image for the audit.
            // Older clients send an unassign marker before each edited shift.
            $originals = [];
            foreach ($batches as $batch) {
                $brand = $batch["brand_id"];
                $week = $batch["week"];
                $markers = [];
                $edited = [];
                foreach ($batch["changes"] as $change) {
                    if ($change["action"] === "bulk" && $change["mode"] === "unassign") {
                        $markers = array_merge($markers, array_map("intval", $change["ids"]));
                        continue;
                    }
                    $delete = $change["action"] === "bulk";
                    $ids = $delete ? $change["ids"] : [(int) ($change["id"] ?? 0)];
                    if (!$ids) {
                        throw new InvalidArgumentException("Select shifts to remove.");
                    }
                    foreach ($ids as $id) {
                        $id = (int) $id;
                        if (!$delete && $id === 0) {
                            continue;
                        }
                        if ($id < 1 || isset($originals[$id])) {
                            throw new InvalidArgumentException("Choose each existing shift only once.");
                        }
                        $row = $this->rows(
                            "SELECT * FROM rota_shifts WHERE id=? AND brand_id=? AND week_start=? FOR UPDATE",
                            [$id,$brand,$week]
                        )[0] ?? null;
                        if (!$row) {
                            throw new DomainException("Shift not found in this kitchen and week.");
                        }
                        $originals[$id] = $row;
                        if ($delete) {
                            $this->run("DELETE FROM rota_shifts WHERE id=?", [$id]);
                            $this->audit($brand, "delete_shift", $id, $row, null);
                        } else {
                            $edited[] = $id;
                            // A temporary release is never validated as an open pay-code shift.
                            $this->run("UPDATE rota_shifts SET staff_id=NULL WHERE id=?", [$id]);
                        }
                    }
                }
                if (array_diff($markers, $edited)) {
                    throw new InvalidArgumentException("An unassignment marker needs a reviewed replacement.");
                }
            }
            foreach ($batches as $batch) {
                $brand = $batch["brand_id"];
                $week = $batch["week"];
                foreach ($batch["changes"] as $change) {
                    if ($change["action"] !== "save_shift") {
                        continue;
                    }
                    $id = (int) ($change["id"] ?? 0);
                    $before = $id ? $originals[$id] : null;
                    $d = $this->validateShift($change, $brand, $week, $id);
                    if ($id) {
                        $this->run(
                            "UPDATE rota_shifts SET staff_id=?,role_id=?,starts_at=?,ends_at=?,label=?,comments=?,segments=?,updated_at=UTC_TIMESTAMP() WHERE id=?",
                            array_merge(array_values($d), [$id])
                        );
                    } else {
                        $id = $this->insertShift($d, $brand, $week);
                    }
                    $this->audit($brand, "save_shift", $id, $before, $d);
                }
                $this->bump($brand, $week);
            }
            $this->pdo->commit();
            return ["message" => "Saved all draft changes. Posted schedules are unchanged."];
        } catch (Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
    }
    private function recordAvailability(int $brand, int $sid, array $p): void
    {
        $this->staff($sid, $brand, true);
        $a = rota_instant(
            (string) ($p["start_local"] ?? ""),
            $this->tz,
            (string) ($p["start_offset"] ?? ""),
        );
        $b = rota_instant(
            (string) ($p["end_local"] ?? ""),
            $this->tz,
            (string) ($p["end_offset"] ?? ""),
        );
        $kind = (string) ($p["kind"] ?? "");
        if (
            $b <= $a ||
            !in_array(
                $kind,
                [
                    "available",
                    "unavailable",
                    "preferred_available",
                    "preferred_unavailable",
                ],
                true,
            )
        ) {
            throw new InvalidArgumentException(
                "Choose a valid availability range and type.",
            );
        }
        if (
            $kind === "unavailable" &&
            ($this->rows(
                "SELECT id FROM rota_shifts WHERE staff_id=? AND starts_at<? AND ends_at>? LIMIT 1",
                [$sid, $b, $a],
            ) ||
                $this->postedConflict($sid, $a, $b))
        ) {
            throw new InvalidArgumentException(
                "Resolve overlapping draft and posted shifts before recording unavailability.",
            );
        }
        $this->run(
            "INSERT INTO rota_availability (brand_id,staff_id,starts_at,ends_at,kind) VALUES (?,?,?,?,?)",
            [$brand, $sid, $a, $b, $kind],
        );
        $this->audit(
            $brand,
            "availability",
            (int) $this->pdo->lastInsertId(),
            null,
            [$sid, $a, $b, $kind],
        );
    }
    private function editable(array $r): array
    {
        $d = [
            "staff_id" => $r["staff_id"] ?? 0,
            "role_id" => $r["role_id"] ?? 0,
            "label" => $r["label"] ?? "",
            "comments" => $r["comments"] ?? "",
            "segments" => [],
        ];
        $segments = is_string($r["segments"])
            ? json_decode($r["segments"], true)
            : $r["segments"];
        foreach ($segments as $s) {
            $a = (new DateTimeImmutable(
                $s["start"],
                new DateTimeZone("UTC"),
            ))->setTimezone($this->tz);
            $b = (new DateTimeImmutable(
                $s["end"],
                new DateTimeZone("UTC"),
            ))->setTimezone($this->tz);
            $d["segments"][] = [
                "type" => $s["type"],
                "profile_id" => (int) ($s["profile_id"] ?? 0),
                "code_id" => (int) ($s["code_id"] ?? 0),
                "tag" => $s["tag"] ?? "",
                "start_local" => $a->format("Y-m-d\TH:i"),
                "end_local" => $b->format("Y-m-d\TH:i"),
                "start_offset" => $a->format("P"),
                "end_offset" => $b->format("P"),
                "brand_id" => $s["brand_id"],
                "role_id" => $s["role_id"],
            ];
        }
        return $d;
    }
}

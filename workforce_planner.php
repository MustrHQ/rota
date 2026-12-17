<?php
/** Build cover proposals without writing a shift, creating a week or taking a posting lock. */
trait RotaPlanner
{
    public function absenceCalendar(int $brand, string $month): array
    {
        $this->scope($brand);
        $centre = new DateTimeImmutable(rota_date($month . "-01"), $this->tz);
        $start = $centre->modify("-1 month")->format("Y-m-d");
        $end = $centre->modify("+2 months")->format("Y-m-d");
        return $this->rows(
            "SELECT q.id,q.staff_id,s.name AS staff_name,q.starts_on,q.ends_on,q.paycode,q.status
             FROM rota_requests q JOIN staff s ON s.id=q.staff_id
             WHERE q.brand_id=? AND q.starts_on<? AND q.ends_on>=?
             ORDER BY q.starts_on,s.name,q.id",
            [$brand,$end,$start]
        );
    }

    public function suggestions(int $brand, string $week, array $options): array
    {
        $this->scope($brand);
        $week = rota_week($week);
        $startDay = new DateTimeImmutable($week, $this->tz);
        $endDay = $startDay->modify("+7 days");
        $to = $endDay->format("Y-m-d");
        $start = rota_instant($week . "T00:00", $this->tz);
        $end = rota_instant($to . "T00:00", $this->tz);
        $version = (int) ($this->rows(
            "SELECT version FROM rota_weeks WHERE brand_id=? AND week_start=?", [$brand,$week]
        )[0]["version"] ?? 0);
        if ($version !== (int) ($options["version"] ?? -1)) {
            throw new UnexpectedValueException("Another manager changed this week. Refresh before generating proposals.");
        }
        $mode = $options["mode"] ?? "open";
        $priority = $options["priority"] ?? "balance";
        $minimum = filter_var($options["minimum"] ?? 60, FILTER_VALIDATE_INT);
        $maximum = filter_var($options["maximum"] ?? 360, FILTER_VALIDATE_INT);
        $limit = (string) ($options["budget"] ?? "");
        if (!in_array($mode, ["open","demand"], true) || !in_array($priority, ["balance","cost"], true)
            || $minimum < 15 || $maximum > 360 || $maximum < $minimum
            || ($limit !== "" && !preg_match('/^\d{1,8}(\.\d{1,2})?$/D', $limit))) {
            throw new InvalidArgumentException("Check the shift lengths, planning method and optional wage limit.");
        }
        $budget = $limit === "" ? null : (int) round((float) $limit * 100);
        $rules = $this->rows("SELECT * FROM rota_rules WHERE brand_id=?", [$brand])[0] ?? [
            "max_shift_minutes"=>960, "min_rest_minutes"=>660, "max_week_minutes"=>2880,
        ];
        $staff = [];
        foreach ($this->rows(
            "SELECT s.id,s.name,s.hourly_rate FROM staff s JOIN staff_brands b ON s.id=b.staff_id
             WHERE b.brand_id=? AND s.is_active=1 ORDER BY s.id", [$brand]
        ) as $person) {
            $staff[$person["id"]] = $person + [
                "jobs"=>[], "locations"=>[], "skills"=>[], "away"=>[], "availability"=>[],
                "busy"=>[], "minutes"=>0,
            ];
        }
        $scope = array_fill_keys(array_column($this->kitchens, "id"), true);
        $marks = "SELECT staff_id FROM staff_brands WHERE brand_id=?";
        foreach ($this->rows(
            "SELECT sr.staff_id,sr.role_id FROM staff_roles sr JOIN roles r ON r.id=sr.role_id
             WHERE r.is_active=1 AND sr.staff_id IN ($marks)", [$brand]
        ) as $r) {
            if (isset($staff[$r["staff_id"]])) {
                $staff[$r["staff_id"]]["jobs"][$r["role_id"]] = true;
            }
        }
        foreach ($this->rows("SELECT staff_id,brand_id FROM staff_brands WHERE staff_id IN ($marks)", [$brand]) as $r) {
            if (isset($staff[$r["staff_id"]], $scope[$r["brand_id"]])) {
                $staff[$r["staff_id"]]["locations"][$r["brand_id"]] = true;
            }
        }
        foreach ($this->catalogue($brand, $week, $to)["holders"] as $h) {
            if ($h["active"] && isset($staff[$h["staff_id"]])) {
                $staff[$h["staff_id"]]["skills"][$h["profile_id"]] = $h;
            }
        }
        foreach ($this->rows(
            "SELECT staff_id,starts_on,ends_on FROM rota_requests WHERE staff_id IN ($marks)
             AND status IN ('approved','cancel_submitted') AND starts_on<=? AND ends_on>=?",
            [$brand,$to,$week]
        ) as $r) {
            if (isset($staff[$r["staff_id"]])) {
                $staff[$r["staff_id"]]["away"][] = $r;
            }
        }
        $last = $endDay->modify("+1 day")->setTimezone(new DateTimeZone("UTC"))->format("Y-m-d H:i:s");
        foreach ($this->rows(
            "SELECT staff_id,brand_id,starts_at,ends_at,kind FROM rota_availability WHERE staff_id IN ($marks)
             AND starts_at<? AND ends_at>? AND (brand_id=? OR kind='unavailable') ORDER BY starts_at",
            [$brand,$last,$start,$brand]
        ) as $r) {
            if (isset($staff[$r["staff_id"]])) {
                $staff[$r["staff_id"]]["availability"][] = $r;
            }
        }

        // Cross-kitchen conflicts stay on the server. Only the proposed job is returned.
        $left = gmdate("Y-m-d H:i:s", strtotime($start . " UTC") - 172800);
        $right = gmdate("Y-m-d H:i:s", strtotime($end . " UTC") + 259200);
        $tasks = $capacity = [];
        $truncated = false;
        foreach ($this->rows(
            "SELECT id,brand_id,week_start,staff_id,role_id,starts_at,ends_at,segments
             FROM rota_shifts WHERE starts_at<? AND ends_at>? ORDER BY starts_at,id", [$right,$left]
        ) as $row) {
            $segments = json_decode($row["segments"], true, 32, JSON_THROW_ON_ERROR);
            $id = (int) $row["staff_id"];
            if (isset($staff[$id])) {
                $staff[$id]["busy"][] = [$row["starts_at"],$row["ends_at"],rota_work_span($segments)];
                if ($row["week_start"] === $week && (int) $row["brand_id"] === $brand) {
                    $staff[$id]["minutes"] += rota_work_minutes($segments);
                }
            }
            if (!$id && (int) $row["brand_id"] === $brand && $row["week_start"] === $week) {
                if (count($tasks) < 100) {
                    $tasks[] = ["id"=>(int) $row["id"], "role_id"=>(int) $row["role_id"], "segments"=>$segments];
                } else {
                    $truncated = true;
                }
            }
            if ($mode === "demand") {
                foreach ($segments as $seg) {
                    // Even unfilled openings reserve a position. Never duplicate a vacancy.
                    if ((int) $seg["brand_id"] === $brand && in_array($seg["type"], ["regular","transfer"], true)) {
                        $capacity[] = $seg;
                    }
                }
            }
        }
        foreach ($this->rows(
            "SELECT p.payload FROM rota_publications p JOIN rota_weeks w ON w.brand_id=p.brand_id
             AND w.week_start=p.week_start AND w.published_version=p.version
             WHERE p.week_start BETWEEN ? AND ? AND NOT (p.brand_id=? AND p.week_start=?)",
            [$startDay->modify("-14 days")->format("Y-m-d"),$to,$brand,$week]
        ) as $publication) {
            foreach (json_decode($publication["payload"], true, 32, JSON_THROW_ON_ERROR) as $s) {
                if (isset($staff[$s["staff_id"]])) {
                    $staff[$s["staff_id"]]["busy"][] = [$s["starts_at"],$s["ends_at"],rota_work_span($s["segments"])];
                }
            }
        }

        $skipped = 0;
        if ($mode === "demand" && !$truncated) {
            $targets = $this->rows(
                "SELECT * FROM rota_demand WHERE brand_id=? AND starts_at<? AND ends_at>?", [$brand,$end,$start]
            );
            $ranges = rota_uncovered_ranges($targets, $capacity, $start, $end, $truncated);
            $maximum = min($maximum, (int) $rules["max_shift_minutes"]);
            foreach ($ranges as [$a,$b,$role]) {
                $minutes = rota_minutes($a,$b);
                $parts = (int) ceil($minutes / $maximum);
                if ($minutes < $parts * $minimum) {
                    $skipped++;
                    continue;
                }
                $base = strtotime($a . " UTC");
                for ($i = 0; $i < $parts; $i++) {
                    if (count($tasks) >= 100) {
                        $truncated = true;
                        break 2;
                    }
                    $tasks[] = ["id"=>0, "role_id"=>$role, "segments"=>[[
                        "type"=>"regular", "brand_id"=>$brand, "role_id"=>$role,
                        "start"=>gmdate("Y-m-d H:i:s", $base + 60 * intdiv($i * $minutes, $parts)),
                        "end"=>gmdate("Y-m-d H:i:s", $base + 60 * intdiv(($i + 1) * $minutes, $parts)),
                    ]]];
                }
            }
        }
        return [
            "version"=>$version, "skipped"=>$skipped, "truncated"=>$truncated,
            "proposals"=>$this->matchCover($tasks, $staff, $rules, $priority, $budget, !empty($options["available"])),
        ];
    }

    private function matchCover(array $tasks, array $staff, array $rules, string $priority, ?int $budget, bool $requireAvailable): array
    {
        $utc = new DateTimeZone("UTC");
        $day = function ($stamp, $last = false) use ($utc) {
            $date = new DateTimeImmutable($stamp, $utc);
            return ($last ? $date->modify("-1 second") : $date)->setTimezone($this->tz)->format("Y-m-d");
        };
        // Plan existing vacancies first. Within each group, protect scarce qualifications.
        foreach ($tasks as $key=>$task) {
            $segments = $task["segments"];
            $from = $segments[0]["start"];
            $until = $segments[count($segments)-1]["end"];
            $span = rota_work_span($segments);
            $tasks[$key] += [
                "starts_at"=>$from, "ends_at"=>$until, "span"=>$span,
                "minutes"=>rota_work_minutes($segments), "candidates"=>[],
            ];
            if (!$span || rota_minutes($span[0],$span[1]) > $rules["max_shift_minutes"]) {
                $tasks[$key]["reason"] = "Check the shift duration limit.";
                continue;
            }
            foreach ($segments as &$s) {
                $s["first"] = $day($s["start"]);
                $s["last"] = $day($s["end"], true);
            }
            unset($s);
            foreach ($staff as $id=>$person) {
                if ($task["role_id"] && !isset($person["jobs"][$task["role_id"]])) {
                    continue;
                }
                foreach ($segments as $g) {
                    if (!isset($person["locations"][$g["brand_id"]]) ||
                        ($g["role_id"] && !isset($person["jobs"][$g["role_id"]]))) {
                        continue 2;
                    }
                    if (!empty($g["profile_id"])) {
                        $h = $person["skills"][$g["profile_id"]] ?? null;
                        if (!$h || $h["valid_from"] > $g["first"] || ($h["valid_until"] && $h["valid_until"] < $g["last"])) {
                            continue 2;
                        }
                    }
                }
                foreach ($person["away"] as $off) {
                    if ($off["starts_on"] <= $segments[count($segments)-1]["last"] && $off["ends_on"] >= $segments[0]["first"]) {
                        continue 2;
                    }
                }
                $covered = $from;
                $preference = 0;
                foreach ($person["availability"] as $v) {
                    if (!rota_overlap($from,$until,$v["starts_at"],$v["ends_at"])) {
                        continue;
                    }
                    if ($v["kind"] === "unavailable") {
                        continue 2;
                    }
                    if ($v["kind"] === "preferred_unavailable") {
                        $preference = -1;
                        continue;
                    }
                    if ($v["starts_at"] <= $covered) {
                        $covered = max($covered,$v["ends_at"]);
                    }
                    if ($v["kind"] === "preferred_available" && $preference >= 0) {
                        $preference = 1;
                    }
                }
                if (($requireAvailable && $covered < $until) || !$this->fitsCover($person, $tasks[$key], $rules)) {
                    continue;
                }
                $tasks[$key]["candidates"][$id] = $preference;
            }
        }
        usort($tasks, static function ($a,$b) {
            return [!$a["id"],count($a["candidates"]),$a["starts_at"],$a["role_id"],$a["id"]]
               <=> [!$b["id"],count($b["candidates"]),$b["starts_at"],$b["role_id"],$b["id"]];
        });
        $result = [];
        foreach ($tasks as $task) {
            $winner = $best = null;
            $reason = $task["reason"] ?? "No eligible employee within the selected limits.";
            foreach ($task["candidates"] as $id=>$preference) {
                $p = $staff[$id];
                if (!$this->fitsCover($p,$task,$rules)) {
                    continue;
                }
                $cents = (int) round((float) $p["hourly_rate"] * 100 * $task["minutes"] / 60);
                if ($budget !== null && $cents > $budget) {
                    $reason = "Above the remaining wage limit.";
                    continue;
                }
                $score = $priority === "cost" ? [-$preference,$cents,$p["minutes"],$id] : [-$preference,$p["minutes"],$cents,$id];
                if ($best === null || $score < $best) {
                    $best = $score;
                    $winner = ["staff_id"=>$id,"cost"=>$cents,"preference"=>$preference];
                }
            }
            if ($winner) {
                $id = $winner["staff_id"];
                $staff[$id]["busy"][] = [$task["starts_at"],$task["ends_at"],$task["span"]];
                $staff[$id]["minutes"] += $task["minutes"];
                if ($budget !== null) {
                    $budget -= $winner["cost"];
                }
            }
            // Never send other candidates or their reasons for exclusion to the browser.
            unset($task["segments"],$task["candidates"],$task["span"]);
            $result[] = $task + ($winner ?? ["staff_id"=>null,"reason"=>$reason]);
        }
        return $result;
    }

    private function fitsCover(array $person, array $task, array $rules): bool
    {
        if ($person["minutes"] + $task["minutes"] > $rules["max_week_minutes"]) {
            return false;
        }
        foreach ($person["busy"] as [$a,$b,$other]) {
            if (rota_overlap($a,$b,$task["starts_at"],$task["ends_at"])) {
                return false;
            }
            if ($other && max(rota_minutes($other[1],$task["span"][0]), rota_minutes($task["span"][1],$other[0])) < $rules["min_rest_minutes"]) {
                return false;
            }
        }
        return true;
    }
}

/** Sweep target and segment boundaries. One continuous range per missing position.
 * Targets for the same job cannot overlap. Job targets contribute to the site total.
 */
function rota_uncovered_ranges(array $targets, array $capacity, string $start, string $end, bool &$truncated): array
{
    $events = [$end=>[]];
    foreach ([$targets,$capacity] as $type=>$rows) {
        foreach ($rows as $row) {
            $a = max($start, $type ? $row["start"] : $row["starts_at"]);
            $b = min($end, $type ? $row["end"] : $row["ends_at"]);
            if ($a >= $b) {
                continue;
            }
            $job = (int) $row["role_id"];
            $n = $type ? 1 : (int) $row["required_people"];
            $events[$a][] = [$type,$job,$n];
            $events[$b][] = [$type,$job,-$n];
        }
    }
    ksort($events);
    $counts = [[],[]];
    $open = $ranges = [];
    foreach ($events as $time=>$changes) {
        foreach ($changes as [$type,$job,$delta]) {
            $counts[$type][$job] = ($counts[$type][$job] ?? 0) + $delta;
        }
        [$targets,$covered] = $counts;
        $missing = [];
        foreach ($targets as $job=>$count) {
            if ($job) {
                $missing[$job] = max(0, $count - ($covered[$job] ?? 0));
            }
        }
        $missing[0] = max(0, ($targets[0] ?? 0) - array_sum($covered) - array_sum($missing));
        foreach ($missing as $job=>$count) {
            if ($count > 100) {
                $truncated = true;
                $count = 100;
            }
            $open[$job] = $open[$job] ?? [];
            while (count($open[$job]) > $count) {
                $ranges[] = [array_pop($open[$job]), $time, $job];
                if (count($ranges) > 100) {
                    $truncated = true;
                    return array_slice($ranges,0,100);
                }
            }
            while (count($open[$job]) < $count) {
                $open[$job][] = $time;
            }
        }
    }
    return $ranges;
}

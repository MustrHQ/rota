<?php
/** Kitchen-scoped scheduling options. Uses RotaWorkspace's transaction and permissions. */
trait RotaCatalogue
{
    private function catalogue(int $brand, string $week, string $to): array
    {
        try {
            $codes = $this->rows(
                "SELECT id,short_name,name,paid FROM rota_pay_codes WHERE brand_id=? ORDER BY name", [$brand]
            );
            $profiles = $this->rows(
                "SELECT id,name FROM rota_profiles WHERE brand_id=? ORDER BY name", [$brand]
            );
            $holders = $this->rows(
                "SELECT h.profile_id,h.staff_id,h.valid_from,h.valid_until,h.revision,h.active
                 FROM rota_staff_profiles h JOIN rota_profiles p ON p.id=h.profile_id
                 JOIN staff_brands sb ON sb.brand_id=p.brand_id AND sb.staff_id=h.staff_id
                 WHERE p.brand_id=?", [$brand]
            );
            $hourly = $this->rows(
                "SELECT day,amounts FROM rota_hourly_sales WHERE brand_id=? AND day>=? AND day<?",
                [$brand,$week,$to]
            );
        } catch (PDOException $e) {
            if (($e->errorInfo[1] ?? 0) !== 1146) {
                throw $e;
            }
            // Preserve the original scheduling workspace while the additive upgrade is pending.
            return ["installed" => false, "codes" => [], "profiles" => [], "holders" => [], "hourly" => []];
        }
        $byDay = [];
        foreach ($hourly as $row) {
            $byDay[$row["day"]] = json_decode($row["amounts"], true, 32, JSON_THROW_ON_ERROR);
        }
        return [
            "installed" => true, "codes" => $codes, "profiles" => $profiles,
            "holders" => $holders, "hourly" => $byDay,
        ];
    }

    private function changeCatalogue(int $brand, string $action, array $p): void
    {
        $this->owner();
        if ($action === "add_pay_code") {
            $name = trim((string) ($p["name"] ?? ""));
            $short = trim((string) ($p["short_name"] ?? ""));
            $paid = $p["paid"] ?? null;
            if ($name === "" || mb_strlen($name) > 80 || $short === "" || mb_strlen($short) > 16 ||
                !in_array($paid, [0, 1, "0", "1"], true)) {
                throw new InvalidArgumentException("Enter a name, a short code and whether the time is paid.");
            }
            if ($this->rows("SELECT id FROM rota_pay_codes WHERE brand_id=? AND short_name=? FOR UPDATE", [$brand,$short])) {
                throw new InvalidArgumentException("This kitchen already has that short code.");
            }
            $this->run("INSERT INTO rota_pay_codes(brand_id,name,short_name,paid) VALUES (?,?,?,?)",
                [$brand,$name,$short,(int) $paid]);
            $this->audit($brand,$action,(int) $this->pdo->lastInsertId(),null,["name"=>$name,"short_name"=>$short,"paid"=>(int) $paid]);
            return;
        }
        if ($action === "add_profile") {
            $name = trim((string) ($p["name"] ?? ""));
            if ($name === "" || mb_strlen($name) > 100) {
                throw new InvalidArgumentException("Enter a profile name of up to 100 characters.");
            }
            if ($this->rows("SELECT id FROM rota_profiles WHERE brand_id=? AND name=? FOR UPDATE", [$brand,$name])) {
                throw new InvalidArgumentException("This profile already exists in this kitchen.");
            }
            $this->run("INSERT INTO rota_profiles(brand_id,name) VALUES (?,?)", [$brand,$name]);
            $this->audit($brand,$action,(int) $this->pdo->lastInsertId(),null,["name"=>$name]);
            return;
        }

        $sid = (int) ($p["staff_id"] ?? 0);
        $pid = (int) ($p["profile_id"] ?? 0);
        $this->staff($sid, $brand, true);
        if (!$this->rows("SELECT id FROM rota_profiles WHERE brand_id=? AND id=?", [$brand,$pid])) {
            throw new DomainException("Select a profile belonging to this kitchen.");
        }
        $old = $this->rows(
            "SELECT * FROM rota_staff_profiles WHERE profile_id=? AND staff_id=? FOR UPDATE", [$pid,$sid]
        )[0] ?? null;
        if ((int) ($p["revision"] ?? -1) !== (int) ($old["revision"] ?? 0)) {
            throw new UnexpectedValueException("The employee profile changed. Reload and review it.");
        }
        $from = rota_date((string) ($p["valid_from"] ?? ""));
        $until = ($p["valid_until"] ?? "") === "" ? null : rota_date((string) $p["valid_until"]);
        $active = $p["active"] ?? null;
        if (($until && $until < $from) || !in_array($active, [0,1,"0","1"], true) || (!$old && !$active)) {
            throw new InvalidArgumentException("Check the profile dates and active status.");
        }
        $this->run(
            "INSERT INTO rota_staff_profiles(profile_id,staff_id,valid_from,valid_until,active)
             VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE valid_from=VALUES(valid_from),
             valid_until=VALUES(valid_until),active=VALUES(active),revision=revision+1",
            [$pid,$sid,$from,$until,(int) $active]
        );
        $this->audit($brand,$action,$pid,$old,[
            "staff_id"=>$sid, "valid_from"=>$from, "valid_until"=>$until, "active"=>(int) $active,
        ]);
    }

    private function checkSegment(int $brand, int $staff, array &$s): void
    {
        if ($s["type"] === "paycode") {
            if (!$staff) {
                throw new InvalidArgumentException("Pay codes must be assigned to an employee.");
            }
            $code = $this->rows(
                "SELECT name,short_name,paid FROM rota_pay_codes WHERE id=? AND brand_id=?",
                [$s["code_id"],$brand]
            )[0] ?? null;
            if (!$code) {
                throw new DomainException("Choose a pay code belonging to the shift kitchen.");
            }
            // Never take the paid flag or display text from a browser.
            $s["paid"] = (bool) $code["paid"];
            $s["code_name"] = $code["name"];
            $s["short_name"] = $code["short_name"];
        }
        if (!$s["profile_id"]) {
            return;
        }
        $profile = $this->rows("SELECT name FROM rota_profiles WHERE id=? AND brand_id=?",
            [$s["profile_id"],$brand])[0] ?? null;
        if (!$profile) {
            throw new DomainException("Choose a profile belonging to the shift kitchen.");
        }
        $s["profile_name"] = $profile["name"];
        if (!$staff) {
            return; // Open positions retain requirements until assigned.
        }
        $utc = new DateTimeZone("UTC");
        $first = (new DateTimeImmutable($s["start"], $utc))->setTimezone($this->tz)->format("Y-m-d");
        $last = (new DateTimeImmutable($s["end"], $utc))->modify("-1 second")->setTimezone($this->tz)->format("Y-m-d");
        if (!$this->rows(
            "SELECT profile_id FROM rota_staff_profiles WHERE staff_id=? AND profile_id=? AND active=1
             AND valid_from<=? AND (valid_until IS NULL OR valid_until>=?) FOR UPDATE",
            [$staff,$s["profile_id"],$first,$last]
        )) {
            throw new InvalidArgumentException("The employee needs a valid ".$profile["name"]." profile for the entire segment.");
        }
    }

    /** Use only completed days before the loaded period. Blank actuals are stored as zero by older installations. */
    private function forecastHistory(int $brand, string $week): array
    {
        $today = (new DateTimeImmutable("now", $this->tz))->format("Y-m-d");
        $end = min($today, $week);
        $start = (new DateTimeImmutable($end))->modify("-56 days")->format("Y-m-d");
        return $this->rows(
            "SELECT day,actual_sales FROM rota_forecasts WHERE brand_id=? AND day>=? AND day<? AND actual_sales>0 ORDER BY day DESC",
            [$brand,$start,$end]
        );
    }

    private function saveHourlySales(int $brand, string $day, $input, float $total): void
    {
        if (!is_array($input)) {
            throw new InvalidArgumentException("Supply a complete day of hourly sales or clear the breakdown.");
        }
        $old = $this->rows("SELECT amounts FROM rota_hourly_sales WHERE brand_id=? AND day=? FOR UPDATE", [$brand,$day]);
        $before = $old ? json_decode($old[0]["amounts"], true) : [];
        if ($input === []) {
            if (!$old) {
                return;
            }
            $this->run("DELETE FROM rota_hourly_sales WHERE brand_id=? AND day=?", [$brand,$day]);
        } else {
            $next = (new DateTimeImmutable($day))->modify("+1 day")->format("Y-m-d");
            $n = (int) ceil(rota_minutes(rota_instant($day."T00:00",$this->tz),rota_instant($next."T00:00",$this->tz))/60);
            if (array_keys($input) !== range(0, $n-1)) {
                throw new InvalidArgumentException("The breakdown must cover all local hours including clock changes.");
            }
            $sum = 0;
            foreach ($input as $i => $amount) {
                if (!is_scalar($amount) || is_bool($amount) || !preg_match('/^[0-9]{1,6}(?:[.][0-9]{1,2})?$/D', (string) $amount)) {
                    throw new InvalidArgumentException("Use non-negative hourly amounts with up to two decimal places.");
                }
                $sum += (int) round($amount * 100);
                $input[$i] = (float) $amount;
            }
            if ($sum !== (int) round($total * 100)) {
                throw new InvalidArgumentException("Hourly sales must add up to the daily sales forecast.");
            }
            $this->run("INSERT INTO rota_hourly_sales(brand_id,day,amounts) VALUES (?,?,?) ON DUPLICATE KEY UPDATE amounts=VALUES(amounts)",
                [$brand,$day,json_encode($input, JSON_THROW_ON_ERROR)]);
        }
        $this->audit($brand,"hourly_sales",null,["day"=>$day,"amounts"=>$before],["day"=>$day,"amounts"=>$input]);
    }
}

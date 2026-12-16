<?php
/** Pure scheduling rules. No database connection, no side effects. PHP 7.4+. */
function rota_date(string $value): string
{
    $d = DateTimeImmutable::createFromFormat(
        "!Y-m-d",
        $value,
        new DateTimeZone("UTC"),
    );
    if (!$d || $d->format("Y-m-d") !== $value) {
        throw new InvalidArgumentException("Use a valid calendar date.");
    }
    return $value;
}
function rota_week(string $date): string
{
    $d = new DateTimeImmutable(rota_date($date), new DateTimeZone("UTC"));
    return $d
        ->modify("-" . ((int) $d->format("N") - 1) . " days")
        ->format("Y-m-d");
}
/** Find every UTC instant for a wall time. Reject spring gaps and ambiguous autumn times. */
function rota_instant(
    string $local,
    DateTimeZone $tz,
    string $offset = ""
): string {
    $local = str_replace("T", " ", $local);
    $wall = DateTimeImmutable::createFromFormat(
        "!Y-m-d H:i",
        $local,
        new DateTimeZone("UTC"),
    );
    if (!$wall || $wall->format("Y-m-d H:i") !== $local) {
        throw new InvalidArgumentException("Use a valid date and time.");
    }
    $epoch = $wall->getTimestamp();
    $offsets = [];
    foreach (
        $tz->getTransitions($epoch - 172800, $epoch + 172800) ?: []
        as $tr
    ) {
        $offsets[$tr["offset"]] = true;
    }
    if (!$offsets) {
        $offsets[$tz->getOffset($wall)] = true;
    }
    $matches = [];
    foreach (array_keys($offsets) as $seconds) {
        $candidate = (new DateTimeImmutable(
            "@" . ($epoch - $seconds),
        ))->setTimezone($tz);
        if (
            $candidate->format("Y-m-d H:i") === $local &&
            ($offset === "" || $candidate->format("P") === $offset)
        ) {
            $matches[] = $candidate;
        }
    }
    if (count($matches) !== 1) {
        throw new InvalidArgumentException(
            count($matches)
                ? "This clock-change time occurs twice. Choose the UTC offset (+00:00 or +01:00)."
                : "This local time does not exist, or the UTC offset is incorrect.",
        );
    }
    return $matches[0]
        ->setTimezone(new DateTimeZone("UTC"))
        ->format("Y-m-d H:i:s");
}
function rota_minutes(string $a, string $b): int
{
    return (int) ((strtotime($b . " UTC") - strtotime($a . " UTC")) / 60);
}
function rota_overlap(string $a, string $b, string $c, string $d): bool
{
    return $a < $d && $c < $b;
}
function rota_paid_minutes(array $segments): int
{
    $total = 0;
    foreach ($segments as $s) {
        if ($s["type"] !== "break" && ($s["type"] !== "paycode" || !empty($s["paid"]))) {
            $total += rota_minutes($s["start"], $s["end"]);
        }
    }
    return $total;
}
function rota_work_minutes(array $segments): int
{
    $minutes = 0;
    foreach ($segments as $s) {
        if (in_array($s["type"], ["regular", "transfer"], true)) {
            $minutes += rota_minutes($s["start"], $s["end"]);
        }
    }
    return $minutes;
}

// Segments are ordered and contiguous. Only actual work sets the rest boundaries.
function rota_work_span(array $segments): ?array
{
    $from = $until = null;
    foreach ($segments as $s) {
        if (in_array($s["type"], ["regular", "transfer"], true)) {
            $from = $from ?? $s["start"];
            $until = $s["end"];
        }
    }
    return $from === null ? null : [$from, $until];
}

function rota_segments(array $input, DateTimeZone $tz): array
{
    if (!$input || count($input) > 20) {
        throw new InvalidArgumentException(
            "A shift needs between 1 and 20 segments.",
        );
    }
    $out = [];
    $end = null;
    foreach ($input as $s) {
        if (
            !is_array($s) ||
            !in_array($s["type"] ?? "", ["regular", "break", "transfer", "paycode"], true)
        ) {
            throw new InvalidArgumentException(
                "Choose a valid segment type.",
            );
        }
        $a = rota_instant(
            (string) ($s["start_local"] ?? ""),
            $tz,
            (string) ($s["start_offset"] ?? ""),
        );
        $b = rota_instant(
            (string) ($s["end_local"] ?? ""),
            $tz,
            (string) ($s["end_offset"] ?? ""),
        );
        if ($b <= $a || ($end !== null && $a !== $end)) {
            throw new InvalidArgumentException(
                "Segments must be consecutive, with an end after the start. Include breaks as segments.",
            );
        }
        $tag = trim((string) ($s["tag"] ?? ""));
        if (mb_strlen($tag) > 60) {
            throw new InvalidArgumentException("Segment tags must be at most 60 characters.");
        }
        $code = $s["type"] === "paycode" ? (int) ($s["code_id"] ?? 0) : 0;
        if ($s["type"] === "paycode" && $code < 1) {
            throw new InvalidArgumentException("Select a configured pay code.");
        }
        $out[] = [
            "tag" => $tag,
            "code_id" => $code,
            "profile_id" => in_array($s["type"], ["regular", "transfer"], true)
                ? (int) ($s["profile_id"] ?? 0) : 0,
            "type" => $s["type"],
            "start" => $a,
            "end" => $b,
            "brand_id" => (int) ($s["brand_id"] ?? 0),
            "role_id" => (int) ($s["role_id"] ?? 0),
        ];
        $end = $b;
    }
    if (
        rota_minutes($out[0]["start"], $end) > 1440 ||
        (rota_work_minutes($out) === 0 && !in_array("paycode", array_column($out, "type"), true))
    ) {
        throw new InvalidArgumentException(
            "Include work or a pay code and stay within 24 elapsed hours.",
        );
    }
    return $out;
}
function rota_request_transition(string $from, string $action): string
{
    $map = [
        "pending" => ["submitted" => "pending"],
        "approve" => ["submitted" => "approved", "pending" => "approved"],
        "refuse" => ["submitted" => "refused", "pending" => "refused"],
        "request_cancel" => [
            "approved" => "cancel_submitted",
            "submitted" => "cancelled",
            "pending" => "cancelled",
        ],
        "approve_cancel" => ["cancel_submitted" => "cancelled"],
        "refuse_cancel" => ["cancel_submitted" => "approved"],
    ];
    if (!isset($map[$action][$from])) {
        throw new InvalidArgumentException(
            "This request has changed or that transition is not allowed.",
        );
    }
    return $map[$action][$from];
}
function rota_csv_cell($value): string
{
    $value = (string) $value;
    return preg_match('/^[\s]*[=+@\-\t\r]/u', $value) ? "'" . $value : $value;
}

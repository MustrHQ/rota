<?php
require_once __DIR__ . "/../helpers.php";
require_admin();
require_once __DIR__ . "/../workforce_service.php";
header("Content-Type: application/json; charset=utf-8");
header("Cache-Control: no-store");
try {
    $app = new RotaWorkspace(db(), (int) $_SESSION["admin_id"], app_tz());
    if ($_SERVER["REQUEST_METHOD"] === "GET") {
        if (($_GET["action"] ?? "") === "bootstrap") {
            $out = $app->bootstrap();
        } elseif (($_GET["action"] ?? "") === "suggest") {
            $out = $app->suggestions((int) ($_GET["brand_id"] ?? 0), (string) ($_GET["week"] ?? ""), $_GET);
        } elseif (($_GET["action"] ?? "") === "absence_calendar") {
            $out = $app->absenceCalendar((int) ($_GET["brand_id"] ?? 0), (string) ($_GET["month"] ?? ""));
        } else {
            $out = $app->data(
                (int) ($_GET["brand_id"] ?? 0),
                (string) ($_GET["week"] ?? ""),
            );
        }
    } elseif ($_SERVER["REQUEST_METHOD"] === "POST") {
        if ((int) ($_SERVER["CONTENT_LENGTH"] ?? 0) > 500000) {
            throw new InvalidArgumentException("Request is too large.");
        }
        $p = json_decode(
            file_get_contents("php://input"),
            true,
            32,
            JSON_THROW_ON_ERROR,
        );
        if (
            !is_array($p) ||
            !is_string($p["csrf"] ?? null) ||
            !hash_equals($_SESSION["csrf"] ?? "", $p["csrf"]) ||
            empty($_SESSION["csrf"])
        ) {
            http_response_code(403);
            echo json_encode(["error" => "Session expired. Reload the page."]);
            exit();
        }
        $out = $app->mutate($p);
    } else {
        http_response_code(405);
        header("Allow: GET, POST");
        echo json_encode(["error" => "Method not allowed."]);
        exit();
    }
    echo json_encode($out, JSON_THROW_ON_ERROR);
} catch (Throwable $e) {
    if ($e instanceof DomainException) {
        $status = 403;
    } elseif ($e instanceof UnexpectedValueException) {
        $status = 409;
    } elseif (
        $e instanceof InvalidArgumentException ||
        $e instanceof JsonException
    ) {
        $status = 422;
    } else {
        $status = 500;
    }
    http_response_code($status);
    if ($status === 500) {
        error_log("Rota workspace: " . $e->getMessage());
    }
    echo json_encode([
        "error" =>
            $status === 500
                ? "The scheduling database is not ready or a server error occurred. Ask an owner to run Database update."
                : $e->getMessage(),
    ]);
}

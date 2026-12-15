<?php
require_once __DIR__ . "/../helpers.php";
require_admin();
if (workforce_role(db(), (int) $_SESSION["admin_id"]) !== "owner") {
    http_response_code(403);
    exit("Owner access required.");
}
$ready = true;
try {
    db()->query("SELECT id FROM rota_areas LIMIT 1");
} catch (Throwable $e) {
    $ready = false;
}
if ($ready && $_SERVER["REQUEST_METHOD"] === "POST") {
    csrf_check();
    $pdo = db();
    try {
        $pdo->beginTransaction();
        $action = (string) ($_POST["action"] ?? "");
        $before = [];
        $after = [];
        if ($action === "area") {
            $name = trim((string) ($_POST["name"] ?? ""));
            if ($name === "" || mb_strlen($name) > 100) {
                throw new InvalidArgumentException(
                    "Enter an area name up to 100 characters.",
                );
            }
            $q = $pdo->prepare("INSERT INTO rota_areas (name) VALUES (?)");
            $q->execute([$name]);
            $after = ["name" => $name];
        } elseif ($action === "kitchen") {
            $brand = (int) ($_POST["brand_id"] ?? 0);
            $area = (int) ($_POST["area_id"] ?? 0);
            $q = $pdo->prepare("SELECT * FROM rota_kitchens WHERE brand_id=?");
            $q->execute([$brand]);
            $before = $q->fetchAll();
            $q = $pdo->prepare(
                "INSERT INTO rota_kitchens (brand_id,area_id) VALUES (?,?) ON DUPLICATE KEY UPDATE area_id=VALUES(area_id)",
            );
            $q->execute([$brand, $area]);
            $after = ["brand_id" => $brand, "area_id" => $area];
        } elseif ($action === "access") {
            // Serialise role changes so the last owner cannot be demoted concurrently.
            $pdo->query(
                "SELECT id FROM admins ORDER BY id FOR UPDATE",
            )->fetchAll();
            $id = (int) ($_POST["admin_id"] ?? 0);
            $role = (string) ($_POST["access_role"] ?? "");
            if ($id === (int) $_SESSION["admin_id"]) {
                throw new InvalidArgumentException(
                    "Ask another owner to change your access.",
                );
            }
            if (
                !in_array(
                    $role,
                    ["owner", "area_manager", "kitchen_manager"],
                    true,
                )
            ) {
                throw new InvalidArgumentException("Choose a valid role.");
            }
            $q = $pdo->prepare("SELECT id FROM admins WHERE id=?");
            $q->execute([$id]);
            if (!$q->fetch()) {
                throw new InvalidArgumentException("Account not found.");
            }
            $q = $pdo->prepare("SELECT * FROM rota_accounts WHERE admin_id=?");
            $q->execute([$id]);
            $before = $q->fetchAll();
            $q = $pdo->prepare(
                "INSERT INTO rota_accounts (admin_id,access_role) VALUES (?,?) ON DUPLICATE KEY UPDATE access_role=VALUES(access_role)",
            );
            $q->execute([$id, $role]);
            foreach (
                ["rota_account_areas", "rota_account_kitchens"]
                as $table
            ) {
                $q = $pdo->prepare("DELETE FROM $table WHERE admin_id=?");
                $q->execute([$id]);
            }
            $areas = array_unique(array_map("intval", $_POST["areas"] ?? []));
            $kitchens = array_unique(
                array_map("intval", $_POST["kitchens"] ?? []),
            );
            if ($role === "area_manager" && !$areas) {
                throw new InvalidArgumentException("Assign at least one area.");
            }
            if ($role === "kitchen_manager" && !$kitchens) {
                throw new InvalidArgumentException(
                    "Assign at least one kitchen.",
                );
            }
            if ($role === "area_manager") {
                foreach ($areas as $a) {
                    $q = $pdo->prepare(
                        "INSERT INTO rota_account_areas (admin_id,area_id) VALUES (?,?)",
                    );
                    $q->execute([$id, $a]);
                };
            }
            if ($role === "kitchen_manager") {
                foreach ($kitchens as $b) {
                    $q = $pdo->prepare(
                        "INSERT INTO rota_account_kitchens (admin_id,brand_id) VALUES (?,?)",
                    );
                    $q->execute([$id, $b]);
                };
            }
            $after = [
                "admin_id" => $id,
                "role" => $role,
                "areas" => $areas,
                "kitchens" => $kitchens,
            ];
        } else {
            throw new InvalidArgumentException("Unknown action.");
        }
        $q = $pdo->prepare(
            "INSERT INTO rota_audit (brand_id,actor_id,action,before_data,after_data,created_at) VALUES (NULL,?,?,?,?,UTC_TIMESTAMP())",
        );
        $q->execute([
            (int) $_SESSION["admin_id"],
            "access_" . $action,
            json_encode($before, JSON_THROW_ON_ERROR),
            json_encode($after, JSON_THROW_ON_ERROR),
        ]);
        $pdo->commit();
        flash_set("Area access saved. It takes effect on the next request.");
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        flash_set(
            $e instanceof InvalidArgumentException
                ? $e->getMessage()
                : "Could not save. Check that the area, kitchen and account exist and names are unique.",
            "err",
        );
    }
    header("Location: workforce-access.php");
    exit();
}
admin_header(
    "Area access",
    "workforce-access.php",
    "Owner-managed areas, kitchen assignments and scheduling permissions",
);
flash_render();
if (!$ready) {
    echo '<div class="panel"><p>Run the <a href="upgrade.php">database update</a> to enable scheduling.</p></div>';
    admin_footer();
    exit();
}
$areas = db()->query("SELECT * FROM rota_areas ORDER BY name")->fetchAll();
$kitchens = db()
    ->query(
        "SELECT b.id,b.name,k.area_id,a.name AS area FROM brands b LEFT JOIN rota_kitchens k ON k.brand_id=b.id LEFT JOIN rota_areas a ON a.id=k.area_id WHERE b.is_active=1 ORDER BY b.name",
    )
    ->fetchAll();
$accounts = db()
    ->query(
        "SELECT a.id,a.username,COALESCE(r.access_role,'owner') AS access_role FROM admins a LEFT JOIN rota_accounts r ON r.admin_id=a.id ORDER BY a.username",
    )
    ->fetchAll();
?>
<div class="panel"><h2>Create an area</h2><form method="post"><?= csrf_field() ?><input type="hidden" name="action" value="area"><label>Area name<input name="name" maxlength="100" required></label><button class="btn">Create area</button></form></div>
<div class="panel"><h2>Assign kitchens to areas</h2><p class="hint">Existing brands are the kitchen/location identifiers used by the clock-in system. Use Brands &amp; roles to name them before assigning areas.</p><div class="table-wrap"><table class="grid"><thead><tr><th>Kitchen</th><th>Area</th></tr></thead><tbody><?php foreach (
    $kitchens
    as $k
): ?><tr><td><?= e(
    $k["name"],
) ?></td><td><form method="post" class="actions"><?= csrf_field() ?><input type="hidden" name="action" value="kitchen"><input type="hidden" name="brand_id" value="<?= (int) $k[
    "id"
] ?>"><select name="area_id" required><option value="">Choose area</option><?php foreach (
    $areas
    as $a
): ?><option value="<?= (int) $a["id"] ?>" <?= (int) $k["area_id"] ===
(int) $a["id"]
    ? "selected"
    : "" ?>><?= e(
    $a["name"],
) ?></option><?php endforeach; ?></select><button class="btn small">Save</button></form></td></tr><?php endforeach; ?></tbody></table></div></div>
<div class="panel"><h2>Manager accounts</h2><p class="hint">Create accounts under Admins first. Existing accounts remain owners until you restrict them here. Area and kitchen managers can use only the new scheduling workspace; legacy payroll, staff PINs, imports and administration remain owner-only.</p>
<?php foreach ($accounts as $account):

    $id = (int) $account["id"];
    $q = db()->prepare(
        "SELECT area_id FROM rota_account_areas WHERE admin_id=?",
    );
    $q->execute([$id]);
    $assignedAreas = array_map("intval", $q->fetchAll(PDO::FETCH_COLUMN));
    $q = db()->prepare(
        "SELECT brand_id FROM rota_account_kitchens WHERE admin_id=?",
    );
    $q->execute([$id]);
    $assignedKitchens = array_map("intval", $q->fetchAll(PDO::FETCH_COLUMN));
    ?>
<details style="border-top:1px solid #dde3ef;padding:14px 0"><summary><?= e(
    $account["username"],
) ?> · <?= e(str_replace("_", " ", $account["access_role"])) ?></summary>
<?php if (
    $id === (int) $_SESSION["admin_id"]
): ?><p>Your own access cannot be changed here.</p><?php else: ?>
<form method="post" style="margin-top:15px"><?= csrf_field() ?><input type="hidden" name="action" value="access"><input type="hidden" name="admin_id" value="<?= $id ?>"><label>Role<select name="access_role"><?php foreach (
    [
        "owner" => "Owner",
        "area_manager" => "Area manager",
        "kitchen_manager" => "Kitchen manager",
    ]
    as $key => $label
): ?><option value="<?= $key ?>" <?= $account["access_role"] === $key
    ? "selected"
    : "" ?>><?= $label ?></option><?php endforeach; ?></select></label>
<fieldset><legend>Areas (for area managers)</legend><?php foreach (
    $areas
    as $a
): ?><label><input style="width:auto" type="checkbox" name="areas[]" value="<?= (int) $a[
    "id"
] ?>" <?= in_array((int) $a["id"], $assignedAreas, true)
    ? "checked"
    : "" ?>> <?= e($a["name"]) ?></label><?php endforeach; ?></fieldset>
<fieldset><legend>Kitchens (for kitchen managers)</legend><?php foreach (
    $kitchens
    as $k
): ?><label><input style="width:auto" type="checkbox" name="kitchens[]" value="<?= (int) $k[
    "id"
] ?>" <?= in_array((int) $k["id"], $assignedKitchens, true)
    ? "checked"
    : "" ?>> <?= e(
    $k["name"],
) ?></label><?php endforeach; ?></fieldset><button class="btn">Save manager access</button></form><?php endif; ?></details><?php
endforeach; ?></div>
<?php admin_footer(); ?>

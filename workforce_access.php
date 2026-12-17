<?php
/** Access is re-read on every request, not cached in the login session. */
function workforce_role(PDO $pdo, int $id): string
{
    $q = $pdo->prepare("SELECT id FROM admins WHERE id=?");
    $q->execute([$id]);
    if (!$q->fetchColumn()) {
        return "denied";
    }
    try {
        $q = $pdo->prepare(
            "SELECT access_role FROM rota_accounts WHERE admin_id=?",
        );
        $q->execute([$id]);
        $role = $q->fetchColumn();
        return $role === false
            ? "owner"
            : (in_array(
                $role,
                ["owner", "area_manager", "kitchen_manager"],
                true,
            )
                ? $role
                : "denied");
    } catch (PDOException $e) {
        // Older installations have not installed the additive workspace yet.
        // Other DB failures must never grant owner access.
        if (($e->errorInfo[1] ?? 0) === 1146) {
            return "owner";
        }
        throw $e;
    }
}

function workforce_kitchens(PDO $pdo, int $id, string $role): array
{
    if ($role === "owner") {
        return $pdo
            ->query(
                "SELECT b.id,b.name,k.area_id,a.name AS area FROM brands b LEFT JOIN rota_kitchens k ON k.brand_id=b.id LEFT JOIN rota_areas a ON a.id=k.area_id WHERE b.is_active=1 ORDER BY a.name,b.name",
            )
            ->fetchAll();
    }
    $sql =
        "SELECT DISTINCT b.id,b.name,k.area_id,a.name AS area FROM brands b LEFT JOIN rota_kitchens k ON k.brand_id=b.id LEFT JOIN rota_areas a ON a.id=k.area_id WHERE b.is_active=1 AND ";
    if ($role === "area_manager") {
        $sql .=
            "EXISTS (SELECT 1 FROM rota_account_areas x WHERE x.area_id=k.area_id AND x.admin_id=?)";
    } elseif ($role === "kitchen_manager") {
        $sql .=
            "EXISTS (SELECT 1 FROM rota_account_kitchens x WHERE x.brand_id=b.id AND x.admin_id=?)";
    } else {
        return [];
    }
    $q = $pdo->prepare($sql . " ORDER BY a.name,b.name");
    $q->execute([$id]);
    return $q->fetchAll();
}

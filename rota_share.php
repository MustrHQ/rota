<?php
/** Share only presentation metadata and the bundled MustrHQ wordmark with the local renderer. */
function rota_share_assets(array $extra = []): void
{
    $svg = file_get_contents(__DIR__ . '/assets/logo-primary.svg');
    preg_match_all('/<path [^>]* d="([MLZ0-9. ]+)"/', $svg, $paths);
    $config = ['logo'=>$paths[1], 'zone'=>APP_TZ, 'user'=>current_admin_name()] + $extra;
    ?>
    <link rel="stylesheet" href="../assets/rota-share.css<?= asset_v('rota-share.css') ?>">
    <script type="application/json" id="rota-share-config"><?= json_encode($config, JSON_HEX_TAG | JSON_HEX_AMP | JSON_INVALID_UTF8_SUBSTITUTE) ?></script>
    <script src="../assets/rota-share.js<?= asset_v('rota-share.js') ?>" defer></script>
    <?php
}

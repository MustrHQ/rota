<?php
require_once __DIR__ . "/../helpers.php";
require_admin();
header("Cache-Control: no-store");
admin_header(
    "Area scheduling",
    "workforce.php",
    "Plan kitchens together. Keep every shift accounted for.",
);
?>
<link rel="stylesheet" href="../assets/workforce.css<?= asset_v(
    "workforce.css",
) ?>">
<section id="workforce" data-csrf="<?= e(csrf_token()) ?>" data-currency="<?= e(
    CURRENCY,
) ?>">
  <div class="wf-context"><div><span class="wf-eyebrow">SCHEDULING WORKSPACE</span><h2 id="contextTitle">Loading your area…</h2><p id="scopeDescription"></p></div><a class="btn ghost small" href="workforce-access.php" id="accessLink" hidden>Manage area access</a></div>
  <div id="wfNotice" role="status" aria-live="polite"></div>
  <form id="wfFilters" class="wf-toolbar">
    <label>Area<select id="wfArea" aria-label="Area"></select></label>
    <label>Kitchen<select id="wfKitchen" aria-label="Kitchen"></select></label>
    <label>Week beginning<input type="date" id="wfWeek" required></label>
    <div class="wf-period"><button type="button" class="btn ghost small" id="previousWeek" aria-label="Previous week">←</button><button type="button" class="btn ghost small" id="thisWeek">This week</button><button type="button" class="btn ghost small" id="nextWeek" aria-label="Next week">→</button></div>
    <button class="btn small" type="submit">Load</button>
  </form>
  <div class="wf-stats" id="wfStats"></div>
  <nav class="wf-tabs" aria-label="Scheduling sections" id="wfTabs">
    <button type="button" data-tab="schedule" aria-current="page">Schedule</button><button type="button" data-tab="coverage">Coverage &amp; rules</button><button type="button" data-tab="requests">Time off</button><button type="button" data-tab="availability">Availability</button><button type="button" data-tab="forecast">Forecast &amp; actuals</button><button type="button" data-tab="audit">Audit trail</button>
  </nav>
  <div id="wfContent" aria-busy="true"></div>
  <dialog id="wfDialog" class="wf-dialog"><div class="wf-dialog-head"><h2 id="wfDialogTitle"></h2><button type="button" class="btn ghost small" id="closeDialog" aria-label="Close dialog">×</button></div><div id="wfDialogBody"></div></dialog>
  <p class="hint">Dated schedules are separate from the recurring attendance pattern. Posted view shows the last saved publication. Posting does not send email or SMS.</p>
</section>
<script src="../assets/workforce.js<?= asset_v(
    "workforce.js",
) ?>" defer></script>
<?php admin_footer(); ?>

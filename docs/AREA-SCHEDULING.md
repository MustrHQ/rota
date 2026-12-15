# Area scheduling — installation and operation

This update adds an independent MustrHQ scheduling workspace inspired by the workflows reviewed in UKG. It does not use UKG code, assets, APIs or employee exports, and does not claim full UKG product parity.

## Install or upgrade

Requirements remain PHP 7.4+ with PDO MySQL and mbstring, and MySQL/MariaDB. No production Node, Composer, framework or build step is required.

1. Export the existing database in cPanel/phpMyAdmin. Back up the full application directory, especially `config.php` and `uploads/`.
2. Test the update on a staging copy with its own database before installing on the live site.
3. Upload the update ZIP through **Updates**, or extract it over the application directory in cPanel. Keep your existing `config.php` and `uploads/`.
4. As an existing owner, open **Updates → Database update** (`admin/upgrade.php`) and run the additive migration. It adds `rota_*` tables without rewriting clock-ins or recurring patterns. Fresh installations get these tables from `schema.sql`.
5. Open **Area access**. Create areas and assign your existing brand/location records to them. In this application, the existing brands identify the kitchens used for scheduling and clock-ins.
6. Create manager accounts under **Admins** if needed, then restrict them in **Area access**. Existing admin accounts remain owners until explicitly restricted. Owners cannot demote themselves here.
7. Assign area managers one or more areas; assign kitchen managers individual kitchens. Sign in as a test manager and verify the assigned scope before inviting staff.
8. Open **Area scheduling**. Area managers land there automatically, in their first assigned area with all kitchens in that area visible.

File rollback alone does not remove the additive tables. To reverse a release after real scheduling changes, restore the paired pre-update code and database backups during an agreed maintenance window. Preserve later clock-ins separately before any database restore. Never restore only an old database over a live kitchen without accounting for new entries.

## Workflows

### Plan a week

Choose an area, kitchen scope and week. Group by employee, job or kitchen. Use the daily timeline to compare planned shifts with recorded worked intervals. Search names, jobs or labels. Each dated shift belongs to the kitchen and local week in which it starts; an overnight end can fall in the next week.

Use **Add shift** or a day-cell plus button. Choose an employee or leave the shift open, set a job, label and comments, and enter consecutive regular/break/transfer segments. Breaks are unpaid. Transfers require access to the destination kitchen and employee/job eligibility there. Repeat a shift across consecutive days within the same selected week. If any repeated shift is invalid, the whole save rolls back.

Record breaks explicitly. This release does not calculate break placement from an automatic policy. The break warning is an operational reminder and is not a legal compliance determination.

For an autumn clock-change time that occurs twice, choose the explicit UTC offset. Spring clock-gap times are rejected. The server stores UTC instants, and the configured app time zone controls display and local dates.

### Templates and recurring patterns

To save the form as a reusable template instead of creating a shift, enter a template name. Templates are kitchen-scoped. Loading one keeps the selected date and shifts its segment dates accordingly; review it before saving.

**Import weekly pattern** materialises existing recurring patterns into an empty dated draft week. All imported patterns need end times. This does not change recurring attendance patterns. Changes in the new workspace do not automatically change the old late/no-show calculations, which continue to use the recurring pattern until a future integration replaces that logic.

### Bulk actions

Select shifts and choose assignment, unassignment, copy later in the week, swap two assignments or delete from draft. Each batch applies to one kitchen/week and is transactional. Cross-kitchen edits use separate reviewed batches. A stale week version is rejected rather than overwriting another manager's work.

### Post a schedule

Draft changes do not alter the posted snapshot. **Review & post** shows the version, shift count, warning count and open shifts before explicit confirmation. The server revalidates assignments, availability, approved leave and conflicting posted schedules. A later post replaces the latest posted view, while earlier publications remain stored for audit.

Posting sends **no email, SMS or push notifications**. This release has no staff-facing authenticated schedule inbox. Use **Posted view → Print / PDF** to share the reviewed schedule through your normal process. CSV exports the selected draft or posted scope and protects spreadsheet formula-like text.

When moving an employee between kitchens, remove the old assignment and repost its original kitchen/week before posting an overlapping replacement elsewhere. A draft deletion alone does not remove an already posted assignment.

### Time off and availability

Managers record requests on behalf of staff. Submitted requests can become pending, approved, refused or cancelled. Approved requests require a cancellation decision. Pending cancellation still blocks new overlapping shifts. A repeated decision with a stale request version is rejected.

Resolve overlapping draft and posted shifts before approving leave or recording hard unavailability. Availability and preferred availability are information; hard unavailability is a blocking shift check. These records have explicit dates and do not create weekly recurring availability patterns.

### Coverage, warnings and forecasts

Set staffing demand for a time interval and optional job. Coverage uses the minimum number of assigned paid segments across that interval. Open shifts and breaks do not count. The count uses the schedules currently loaded in the workspace, so load the whole relevant area when assessing transfers between kitchens. Cross-area transfer reconciliation is not a complete organisation-wide demand engine.

Configure shift-duration, rest and per-kitchen weekly-hour warning thresholds. Overlaps, job eligibility, approved leave and unavailability are blocking checks. Warnings do not certify working-time compliance or account for individual opt-outs, ages or all contractual rules.

Enter forecast sales, actual sales, forecast/budget hours, wage budgets and opening times manually. Scheduled and worked hours/costs are calculated from the loaded dated shifts and kitchen-tagged timecards. Open timecards count to now. Basic wages use stored hourly rates and exclude payroll premiums, employer costs and unrecorded breaks. This is not an automatic forecasting or payroll engine.

### Access and audit

The server re-reads role and area/kitchen scope on each request. Area and kitchen managers cannot use legacy staff/PIN management, payroll reports, imports, updates or administration. Existing owners keep full legacy access. Scope changes and scheduling mutations are audited. Audit history is read-only in the workspace; there is no manager action to rewrite it.

## Delivered and remaining scope

| Capability | This release |
|---|---|
| Default area-manager context and kitchen drill-down | Implemented with server-side restrictions |
| Dated weekly/daily schedules, employee/job/kitchen grouping | Implemented |
| Segments, unpaid breaks, transfers, open shifts, comments and labels | Implemented |
| Repeat within week, templates, import recurring patterns | Implemented |
| Bulk assign/unassign/copy/swap/delete | Implemented within one kitchen/week |
| Drafts, reviewed posting and frozen published snapshots | Implemented |
| Requests and cancellation decisions | Manager-recorded workflow implemented |
| Availability | Dated manager-recorded intervals implemented |
| Coverage and rule checks | Configurable operational checks implemented, with the scope limits above |
| Forecasts and budgets | Manual figures, calculated hours and basic costs |
| Audit, CSV, print/PDF | Implemented |
| Automatic break placement, schedule optimisation and demand forecasting | Not implemented |
| Staff self-service, shift offers/bidding, notification delivery | Not implemented |
| All UKG pay codes, contract/skill profiles and rule semantics | Not established or replicated |
| UKG integrations, payroll export equivalence, full report catalogue | Not implemented |
| Drag-and-drop scheduling and undo history UI | Not implemented |
| Full UKG feature parity | Not claimed; account-visible discovery was incomplete |

## Verification

`tests/workforce.php` contains pure date/time checks and MySQL integration tests. It will run database mutations only against a disposable database whose name starts with `rota_test`. `tests/workforce-http.py` checks sign-in routing, owner-only legacy routes, scope denial and missing-CSRF rejection. `tests/workforce-ui.cjs` uses jsdom for interface event workflows. These are development checks, not runtime dependencies.

The GitHub workflow runs PHP 7.4 and 8.3 against MySQL 8. The new interface has responsive CSS, visible keyboard focus and reduced-motion support. A deployment-specific desktop/tablet visual and printer check is still required before live rollout; DOM checks do not establish visual correctness on every device.

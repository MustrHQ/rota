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

Choose an area, kitchen scope and week. Group by employee, job or kitchen. Use the daily timeline to compare planned shifts with recorded worked intervals. Search names, jobs, labels, pay codes, skills and tags. Each dated shift belongs to the kitchen and local week in which it starts. Overnight shifts can end in the next week.

Use **Add shift** or a day-cell plus button. Choose an employee or leave the shift open, set a job, label and comments, and enter consecutive regular/break/transfer segments. Breaks are unpaid. Transfers require access to the destination kitchen and employee/job eligibility there. Repeat a shift across consecutive days within the same selected week. If any repeated shift is invalid, the whole save rolls back.

Use **Insert a break** in a work segment to choose its start and length. The editor splits that segment into work, break and work, and shows the full span and paid time separately. You can insert additional segments before or after the current one.

**Apply to draft** stages shift edits in the current browser tab. Cancel closes an editor without adding its contents. Undo and Redo cover up to 30 local steps. Save writes pending shifts as a single transaction, without posting. A failed save keeps the edits available for review. Refresh or changing scope prompts before discarding them. Templates, availability, demand, imported patterns and time-off actions have their own saves and must wait until staged shifts have been saved or discarded.

Open a date heading to see one day. Show metrics divides it into 60-minute or 15-minute periods in the application time zone. The three rows show peak demand, minimum assigned headcount and the largest simultaneous shortfall. These extrema can occur at different times. Breaks and open shifts are excluded. Job-specific requirements count towards the all-job target in their kitchen. With overlapping targets for the same job, the highest target applies. A dash means no target was entered. The calculations cover the loaded schedules, including transfers present in them. They do not infer demand from sales or calculate earned hours.

The grid search limits visible rows and selection. Bottom panels cover all loaded kitchens. Rule warnings reflect the most recently saved draft. The schedule continues to use Monday-based week keys, including for existing postings.

**Assign breaks** places one unpaid break near the midpoint of a qualifying work segment. Choose a work threshold and duration in minutes. The editable examples are 360 and 30 minutes. The editor skips existing breaks and excludes coded time. It keeps work on both sides of the break and never moves work between locations. Check the proposed times before applying. Multi-edit can place breaks on qualifying shifts together. This is an optional planning aid. No policy is enforced in the background.

For an autumn clock-change time that occurs twice, choose the explicit UTC offset. Spring clock-gap times are rejected. The server stores UTC instants, and the configured app time zone controls display and local dates.

### Pay codes and qualifications

Run **Database update** after installing these files. The four new tables are additive. Existing schedules and older postings retain their current data. Tools → Pay codes & qualifications is scoped to one kitchen. Owners create named paid or unpaid codes, create skill and certification profiles, and assign them to employees with validity dates. An empty end date means no expiry. Managers can read the catalogue and use its entries. The server checks the current assigned profile through the last working minute of each segment, including overnight work, on save and at publication. Open shifts may carry profile requirements.

Quick actions → Add pay code creates an employee entry for a specified number of minutes and supports repetition in the loaded week. The same action appears on an employee’s empty day cell. On a shift, choose **Override with pay code**. Select the full shift, the first half of working minutes, or a start time and amount. Review the proposed segments and optional open cover before applying. Existing breaks are preserved. To avoid double credit, use Edit shift for a shift that already contains a code. A replacement open shift retains the original job, work tags, qualification requirements and transfers. Personal shift notes are excluded from the open position.

Paid codes count towards estimated paid hours and basic wages. Both paid and unpaid codes are excluded from staffed coverage and hours of work. These entries still reserve the employee's time. They do not change timecards, payroll, approved leave or leave banks. Scheduled and contract-day entitlement conversions are unavailable. The editor accepts up to 20 consecutive segments per shift.

Use **Select columns** to show profiles and weekly totals in hours and minutes. **Staffed** counts assigned work. **Coded credit** counts paid non-working time. **Paid** adds these two amounts. **Work incl. open** adds unassigned work to staffed time. For example, an eight-hour shift with four hours of paid absence and four hours of open cover shows four staffed hours, four hours of credit, eight paid hours and eight hours of work including open cover across the team. Profile dates show when eligibility changes during the displayed period.

### Templates and recurring patterns

To save the form as a reusable template instead of creating a shift, enter a template name. Templates are kitchen-scoped. Loading one keeps the selected date and shifts its segment dates accordingly; review it before saving.

**Import weekly pattern** materialises existing recurring patterns into an empty dated draft week. All imported patterns need end times. This does not change recurring attendance patterns. Changes in the new workspace do not automatically change the old late/no-show calculations, which continue to use the recurring pattern until a future integration replaces that logic.

### Bulk actions

**Tools → Multi-edit** searches draft shifts at one kitchen. Choose a range, type, job, start or end time, a time within the shift, or a search term. Select up to 100 matches. Adjust start or end times, move by whole days, replace the label or job, or append a comment. Review the before and after list and apply to the local draft. Cancel at any step to leave shifts untouched. Complex changes that would break segment boundaries must be edited individually.

Select shifts and choose assignment, unassignment, copy later in the week, swap two assignments or delete from draft. One selection can include up to 100 shifts at one kitchen. Use Quick actions to update selected labels, jobs or comments. Drag a shift to review a move, or hold Alt to copy it. Copy and paste also work from the grid context menu. Job and kitchen rows preserve assignments. A move to another kitchen requires a separately reviewed transfer. Save can commit pending changes across up to 50 kitchen weeks and 300 operations in one transaction. A stale version invalidates the entire save.

### Post a schedule

Draft changes do not alter the posted snapshot. **Review & post** shows the version, shift count, warning count and open shifts before explicit confirmation. The server revalidates assignments, availability, approved leave and conflicting posted schedules. A later post replaces the latest posted view, while earlier publications remain stored for audit.

**Manage schedule posting** lists up to 20 recent publications for the selected kitchen and week. Withdrawing a posting requires review and preserves the draft and historic versions. Reposting creates a new version.

Posting sends **no email, SMS or push notifications**. This release has no staff-facing authenticated schedule inbox. Use **Posted view → Print / PDF** to share the reviewed schedule through your normal process. CSV exports the selected draft or posted scope and protects spreadsheet formula-like text.

When moving an employee between kitchens, remove the old assignment and repost its original kitchen/week before posting an overlapping replacement elsewhere. A draft deletion alone does not remove an already posted assignment.

### Time off and availability

Managers record requests on behalf of staff. Submitted requests can become pending, approved, refused or cancelled. Approved requests require a cancellation decision. Pending cancellation still blocks new overlapping shifts. A repeated decision with a stale request version is rejected.

Resolve overlapping draft and posted shifts before approving leave or recording hard unavailability. Availability and preferred availability are information; hard unavailability is a blocking shift check. Right-click a staff member's day cell to start time off or availability for that person and date. Add up to ten availability segments and repeat them daily through a chosen date in the loaded week. Equal start and end times span a full local day. Segments cannot overlap within the new series. If any interval fails validation, the whole series rolls back. The saved intervals are dated records. They do not overwrite existing preferences or change the recurring attendance pattern.

### Coverage, warnings and forecasts

Set staffing demand for a time interval and optional job. Coverage uses the minimum number of people assigned to regular work or transfers across that interval. It excludes open shifts, breaks and all pay codes. The count uses the schedules currently loaded in the workspace, so load the whole relevant area when assessing transfers between kitchens. Cross-area transfer reconciliation is not a complete organisation-wide demand engine.

Configure shift-duration, rest and per-kitchen weekly-hour warning thresholds. The first and last working segments define the start and end for duration and rest checks. A pay code alone never triggers a rest warning. Overlaps, job eligibility, approved leave and unavailability are blocking checks. Warnings do not certify working-time compliance or account for individual opt-outs, ages or all contractual rules.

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
| Availability | Dated intervals and multi-segment repeats within the selected week |
| Coverage and rule checks | Configurable operational checks implemented, with the scope limits above |
| Forecasts and budgets | Daily figures, historical weekday sales suggestions, hourly sales, peak periods, calculated hours and basic costs |
| Audit, CSV, print/PDF | Implemented |
| Break placement | Optional per shift or multi-edit, with editable threshold and duration |
| Optimisation and automated demand forecasting | Not implemented |
| Staff self-service, shift offers/bidding, notification delivery | Not implemented |
| Pay codes and qualifications | Kitchen-specific codes and dated profile checks. UKG payroll and contract rules remain unverified. |
| UKG integrations, payroll export equivalence, full report catalogue | Not implemented |
| Drag and drop, copy and paste, undo and redo | Local staged shifts within the selected week |
| Full UKG feature parity | Not claimed; account-visible discovery was incomplete |

## Daily sales and peak periods

Enter daily figures in Forecast & actuals. The optional estimate averages positive actual sales from at least two matching weekdays over the eight weeks before the selected week or today, whichever comes first. A stored zero may mean no actual was entered, so zeros are excluded. Review the included dates before using the suggestion. It never fills the schedule or saves automatically.

Use Forecast sales by hour to enter amounts or distribute a daily total proportionally across opening minutes. Equal opening and closing times mean 24 hours. For overnight operations the early and late periods belong to the selected calendar day. The sum must match the daily total. Unchecking the option and saving removes that day’s breakdown. Spring and autumn days use their actual local hours. Show/Hide controls the forecast row and peak bars in daily Gantt view. Peak hours are the highest hourly sales slots when the series varies. Missing hourly series are excluded and the view identifies partial kitchen coverage.

## Verification

`tests/workforce.php` contains pure date/time checks and MySQL integration tests. It will run database mutations only against a disposable database whose name starts with `rota_test`. `tests/workforce-http.py` checks sign-in routing, owner-only legacy routes, scope denial and missing-CSRF rejection. `tests/workforce-ui.cjs` uses jsdom for interface event workflows. These are development checks, not runtime dependencies.

The GitHub workflow runs PHP 7.4 and 8.3 against MySQL 8. The PHP 8.3 job also runs `tests/workforce-browser.cjs` in Chrome against the disposable test server. It checks the weekly grid, pinned employee column, daily quarter-hour view, drawer dimensions, theme colour and shift cancellation at five desktop, tablet and phone sizes. The browser test blocks requests to outside hosts and writes other than the fixture login. Check final styling and printed output on the devices used at each site before rollout.

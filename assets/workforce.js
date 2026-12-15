/* MustrHQ dated scheduling. No external libraries, data or build step. */
(() => {
    "use strict";
    const root = document.getElementById("workforce");
    if (!root) return;
    const $ = (id) => document.getElementById(id);
    const esc = (v) =>
        String(v ?? "").replace(
            /[&<>"']/g,
            (c) =>
                ({
                    "&": "&amp;",
                    "<": "&lt;",
                    ">": "&gt;",
                    '"': "&quot;",
                    "'": "&#39;",
                })[c],
        );
    const state = {
        boot: null,
        datasets: [],
        tab: "schedule",
        group: "employee",
        mode: "week",
        snapshot: "draft",
        search: "",
        selected: new Set(),
        busy: false,
        loading: 0,
    };
    const currency = root.dataset.currency;
    const iso = (d) => d.toISOString().slice(0, 10);
    const addDays = (s, n) => {
        const d = new Date(s + "T12:00:00Z");
        d.setUTCDate(d.getUTCDate() + n);
        return iso(d);
    };
    const monday = (s) => {
        const d = new Date(s + "T12:00:00Z");
        return addDays(s, -((d.getUTCDay() + 6) % 7));
    };
    const instant = (s) => new Date(s.replace(" ", "T") + "Z");
    function parts(d) {
        return Object.fromEntries(
            new Intl.DateTimeFormat("en-GB", {
                timeZone: state.boot.timezone,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
            })
                .formatToParts(d)
                .filter((p) => p.type !== "literal")
                .map((p) => [p.type, p.value]),
        );
    }
    function local(s) {
        const p = parts(instant(s));
        return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
    }
    function localMidnight(day) {
        const target = Date.parse(day + "T00:00:00Z");
        let t = target;
        for (let i = 0; i < 4; i++) {
            const p = parts(new Date(t));
            const wall = Date.parse(
                `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`,
            );
            t += target - wall;
        }
        return t;
    }
    const time = (s) => local(s).slice(11);
    const hours = (n) => (n / 60).toFixed(1);
    const money = (n) =>
        currency +
        Number(n || 0).toLocaleString("en-GB", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    const labelDay = (d) =>
        new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", {
            weekday: "short",
            day: "numeric",
            month: "short",
            timeZone: "UTC",
        });
    const kitchen = (id) =>
        state.boot.kitchens.find((k) => Number(k.id) === Number(id));
    const dataset = (id) =>
        state.datasets.find((d) => Number(d.brand_id) === Number(id));
    function notice(text, error = false) {
        $("wfNotice").className = text
            ? "wf-alert " + (error ? "wf-error" : "wf-ok")
            : "";
        $("wfNotice").textContent = text;
    }
    async function api(params, post = false) {
        const r = await fetch(
            "workforce_api.php" +
                (post ? "" : "?" + new URLSearchParams(params)),
            {
                method: post ? "POST" : "GET",
                credentials: "same-origin",
                headers: post ? { "Content-Type": "application/json" } : {},
                body: post
                    ? JSON.stringify({ ...params, csrf: root.dataset.csrf })
                    : undefined,
            },
        );
        let d;
        try {
            d = await r.json();
        } catch (e) {
            throw new Error(
                "The server returned an unexpected response. Reload and sign in again if needed.",
            );
        }
        if (!r.ok) throw new Error(d.error || "Request failed.");
        return d;
    }
    function activeKitchens() {
        return state.boot.kitchens.filter(
            (k) =>
                !$("wfArea").value ||
                String(k.area_id || "unassigned") === $("wfArea").value,
        );
    }
    function kitchenOptions(value = "") {
        return (
            '<option value="">All kitchens in this area</option>' +
            activeKitchens()
                .map(
                    (k) =>
                        `<option value="${k.id}" ${String(k.id) === String(value) ? "selected" : ""}>${esc(k.name)}</option>`,
                )
                .join("")
        );
    }
    async function load() {
        if (state.busy) return;
        const ticket = ++state.loading;
        state.selected.clear();
        $("wfContent").setAttribute("aria-busy", "true");
        $("wfContent").innerHTML =
            '<div class="wf-empty">Loading schedules…</div>';
        const wk = $("wfWeek").value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) {
            notice("Choose a week.", true);
            return;
        }
        $("wfWeek").value = monday(wk);
        const kitchens = activeKitchens().filter(
            (k) =>
                !$("wfKitchen").value || String(k.id) === $("wfKitchen").value,
        );
        try {
            const data = await Promise.all(
                kitchens.map(async (k) => ({
                    ...(await api({ brand_id: k.id, week: $("wfWeek").value })),
                    brand_id: Number(k.id),
                })),
            );
            if (ticket !== state.loading) return;
            state.datasets = data;
            $("contextTitle").textContent =
                $("wfArea").selectedOptions[0]?.textContent || "Scheduling";
            $("scopeDescription").textContent =
                `Acting as ${state.boot.role.replaceAll("_", " ")} · ${kitchens.length} kitchen${kitchens.length === 1 ? "" : "s"} · Times in ${state.boot.timezone}`;
            render();
        } catch (e) {
            if (ticket === state.loading) {
                state.datasets = [];
                $("wfContent").innerHTML =
                    '<div class="wf-card">Unable to load this workspace. Existing records have not been changed.</div>';
                notice(e.message, true);
            }
        } finally {
            if (ticket === state.loading)
                $("wfContent").setAttribute("aria-busy", "false");
        }
    }
    async function mutate(id, p) {
        if (state.busy) return;
        const d = dataset(id);
        if (!d) throw new Error("Load this kitchen before editing.");
        state.busy = true;
        try {
            const out = await api(
                { ...p, brand_id: id, week: d.week, version: d.version },
                true,
            );
            $("wfDialog").close();
            notice(out.message);
            state.busy = false;
            await load();
        } catch (e) {
            notice(e.message, true);
            const box = $("dialogError");
            if (box) box.textContent = e.message;
            if (/Another manager|updated/.test(e.message)) {
                state.busy = false;
                await load();
            }
        } finally {
            state.busy = false;
            root.querySelectorAll("[data-saving]").forEach((b) => {
                b.disabled = false;
                b.removeAttribute("data-saving");
            });
        }
    }
    const allShifts = () =>
        state.datasets.flatMap((d) =>
            (state.snapshot === "posted" ? d.published : d.shifts).map((s) => ({
                ...s,
                brand_id: d.brand_id,
            })),
        );
    function statHTML() {
        const shifts = allShifts();
        const mins = shifts.reduce(
            (n, s) => n + Number(s.paid_minutes || 0),
            0,
        );
        const cost = shifts.reduce(
            (n, s) =>
                n +
                (Number(s.paid_minutes || 0) / 60) * Number(s.hourly_rate || 0),
            0,
        );
        $("wfStats").innerHTML =
            `<div class="wf-stat"><span>Scheduled hours</span><b>${hours(mins)}</b><small>${esc(state.snapshot === "posted" ? "Posted snapshot" : "Draft working schedule")}</small></div><div class="wf-stat"><span>Open shifts</span><b>${shifts.filter((s) => !s.staff_id).length}</b><small>Waiting for an assignment</small></div><div class="wf-stat"><span>Estimated basic wages</span><b>${money(cost)}</b><small>Excludes premiums and employer costs</small></div><div class="wf-stat"><span>Warnings</span><b>${state.datasets.reduce((n, d) => n + d.violations.length, 0)}</b><small>Draft rule checks</small></div>`;
    }
    function render() {
        statHTML();
        $("wfTabs")
            .querySelectorAll("button")
            .forEach((b) => {
                if (b.dataset.tab === state.tab)
                    b.setAttribute("aria-current", "page");
                else b.removeAttribute("aria-current");
            });
        if (!state.datasets.length) {
            $("wfContent").innerHTML =
                '<div class="wf-empty">No kitchens assigned. An owner can assign areas under Area access.</div>';
            return;
        }
        const views = {
            schedule: renderSchedule,
            coverage: renderCoverage,
            requests: renderRequests,
            availability: renderAvailability,
            forecast: renderForecast,
            audit: renderAudit,
        };
        $("wfContent").innerHTML = views[state.tab]();
    }
    function sectionSelect(id, options, value) {
        return `<select id="${id}">${options.map(([v, l]) => `<option value="${v}" ${v === value ? "selected" : ""}>${l}</option>`).join("")}</select>`;
    }
    function renderSchedule() {
        const shifts = allShifts().filter(
            (s) =>
                !state.search ||
                `${s.staff_name || "Open shift"} ${s.job || ""} ${s.label} ${kitchen(s.brand_id).name}`
                    .toLowerCase()
                    .includes(state.search.toLowerCase()),
        );
        let out = `<div class="wf-controls">${sectionSelect(
            "wfGroup",
            [
                ["employee", "By employee"],
                ["job", "By job"],
                ["kitchen", "By kitchen"],
            ],
            state.group,
        )}${sectionSelect(
            "wfMode",
            [
                ["week", "Week grid"],
                ["day", "Daily timeline"],
            ],
            state.mode,
        )}${sectionSelect(
            "wfSnapshot",
            [
                ["draft", "Draft view"],
                ["posted", "Posted view"],
            ],
            state.snapshot,
        )}<input id="wfSearch" aria-label="Search schedule" placeholder="Search employee, job or label" value="${esc(state.search)}"><button class="btn small" data-command="add">Add shift</button><button class="btn small ghost" data-command="bulk">Selected actions (${state.selected.size})</button><button class="btn small ghost" data-command="publish">Review &amp; post</button><button class="btn small ghost" data-command="pattern">Import weekly pattern</button><button class="btn small ghost" data-command="csv">CSV</button><button class="btn small ghost" data-command="print">Print / PDF</button></div>`;
        out += state.datasets
            .map(
                (d) =>
                    `<span class="wf-status">${esc(kitchen(d.brand_id).name)} · Draft v${d.version} · ${d.published_version === null ? "Not posted" : `Posted v${d.published_version}`}</span> `,
            )
            .join("");
        if (state.snapshot === "posted")
            out +=
                '<p class="hint">Posted schedules are frozen snapshots. Choose Draft view to edit. A later publication replaces the staff-facing snapshot.</p>';
        if (state.mode === "day") return out + renderDay(shifts);
        const days = Array.from({ length: 7 }, (_, i) =>
            addDays($("wfWeek").value, i),
        );
        const groups = new Map();
        if (state.group === "employee") {
            groups.set("open", { name: "Open shifts", shifts: [] });
            for (const d of state.datasets)
                for (const s of d.staff)
                    if (!groups.has("s" + s.id))
                        groups.set("s" + s.id, {
                            name: s.name,
                            shifts: [],
                            staff: s.id,
                        });
        }
        for (const s of shifts) {
            const key =
                state.group === "employee"
                    ? s.staff_id
                        ? "s" + s.staff_id
                        : "open"
                    : state.group === "job"
                      ? "r" + (s.role_id || 0)
                      : "b" + s.brand_id;
            if (!groups.has(key))
                groups.set(key, {
                    name:
                        state.group === "job"
                            ? s.job || "No job"
                            : kitchen(s.brand_id).name,
                    shifts: [],
                });
            groups.get(key).shifts.push(s);
        }
        const today = (() => {
            const p = parts(new Date());
            return `${p.year}-${p.month}-${p.day}`;
        })();
        out +=
            '<div class="wf-grid-wrap" style="margin-top:16px"><table class="wf-grid"><thead><tr><th>' +
            esc(
                state.group === "employee"
                    ? "Employee"
                    : state.group === "job"
                      ? "Job"
                      : "Kitchen",
            ) +
            "</th>" +
            days
                .map(
                    (day) =>
                        `<th class="${day === today ? "today" : ""}">${esc(labelDay(day))}</th>`,
                )
                .join("") +
            "<th>Paid hours</th></tr></thead><tbody>";
        for (const g of groups.values()) {
            if (state.search && !g.shifts.length) continue;
            out +=
                `<tr><td><b>${esc(g.name)}</b></td>` +
                days
                    .map(
                        (day) =>
                            `<td class="${day === today ? "today" : ""}">${g.shifts
                                .filter(
                                    (s) =>
                                        local(s.starts_at).slice(0, 10) === day,
                                )
                                .map(shiftHTML)
                                .join(
                                    "",
                                )}${state.snapshot === "draft" ? `<button class="wf-add" data-command="add" data-date="${day}" data-staff="${g.staff || ""}" aria-label="Add shift ${esc(g.name)} ${day}">+</button>` : ""}</td>`,
                    )
                    .join("") +
                `<td>${hours(g.shifts.reduce((n, s) => n + Number(s.paid_minutes || 0), 0))}</td></tr>`;
        }
        return out + "</tbody></table></div>";
    }
    function shiftHTML(s) {
        const key = s.brand_id + ":" + s.id;
        return `<div class="wf-shift ${s.staff_id ? "" : "open"}">${state.snapshot === "draft" ? `<input type="checkbox" data-select="${key}" ${state.selected.has(key) ? "checked" : ""} aria-label="Select shift ${esc(s.staff_name || "Open")} ${esc(local(s.starts_at))}">` : ""}<button data-command="edit" data-id="${s.id}" data-brand="${s.brand_id}">${esc(time(s.starts_at))}–${esc(time(s.ends_at))}${local(s.ends_at).slice(0, 10) !== local(s.starts_at).slice(0, 10) ? " +1" : ""}<small>${esc(s.label || s.job || "Shift")}</small><small>${esc(state.group === "employee" ? kitchen(s.brand_id).name : s.staff_name || "Open shift")}</small></button></div>`;
    }
    function renderDay(shifts) {
        const day = state.day || $("wfWeek").value;
        state.day = day;
        const a = localMidnight(day),
            b = localMidnight(addDays(day, 1));
        let out = `<div class="wf-card"><label>Day<input type="date" id="wfDay" value="${day}" min="${$("wfWeek").value}" max="${addDays($("wfWeek").value, 6)}"></label><p class="hint">Timeline covers the actual local day, including clock changes. Green line is recorded time worked.</p>`;
        const byPerson = new Map();
        for (const s of shifts)
            if (instant(s.starts_at) < b && instant(s.ends_at) > a) {
                const key = s.staff_id || "open";
                if (!byPerson.has(key))
                    byPerson.set(key, {
                        name: s.staff_name || "Open shifts",
                        shifts: [],
                    });
                byPerson.get(key).shifts.push(s);
            }
        for (const [id, g] of byPerson) {
            out += `<b>${esc(g.name)}</b><div class="wf-day-time">`;
            for (const s of g.shifts) {
                const left = Math.max(a, +instant(s.starts_at)),
                    right = Math.min(b, +instant(s.ends_at));
                out += `<button class="wf-day-bar" data-command="edit" data-id="${s.id}" data-brand="${s.brand_id}" style="left:${((left - a) / (b - a)) * 100}%;width:${((right - left) / (b - a)) * 100}%">${esc(time(s.starts_at))}–${esc(time(s.ends_at))}</button>`;
            }
            for (const d of state.datasets)
                for (const t of d.actuals) {
                    if (String(t.staff_id) !== String(id)) continue;
                    const left = Math.max(a, +instant(t.clock_in)),
                        right = Math.min(
                            b,
                            t.clock_out ? +instant(t.clock_out) : Date.now(),
                        );
                    if (right > left)
                        out += `<span class="wf-day-bar worked" style="left:${((left - a) / (b - a)) * 100}%;width:${((right - left) / (b - a)) * 100}%" title="Recorded time"></span>`;
                }
            out += "</div>";
        }
        return (
            out +
            (byPerson.size ? "" : "<p>No shifts on this day.</p>") +
            "</div>"
        );
    }
    function renderCoverage() {
        let out =
            '<div class="wf-controls"><button class="btn small" data-command="demand">Add staffing demand</button><button class="btn small ghost" data-command="rules">Configure warnings</button></div><p class="hint">Coverage counts assigned, paid segments at the minimum staffing point in each demand interval. Open shifts and breaks do not count. Transfers count at their destination when visible in the loaded schedules.</p>';
        for (const d of state.datasets) {
            out += `<div class="wf-card"><h3>${esc(kitchen(d.brand_id).name)}</h3><table class="wf-list"><thead><tr><th>Interval / job</th><th>Required</th><th>Minimum scheduled</th><th>Gap</th><th></th></tr></thead><tbody>`;
            for (const demand of d.demand) {
                const a = +instant(demand.starts_at),
                    b = +instant(demand.ends_at);
                const segs = allShifts()
                    .filter((s) => s.staff_id)
                    .flatMap((s) =>
                        s.segments
                            .filter(
                                (g) =>
                                    g.type !== "break" &&
                                    Number(g.brand_id) === d.brand_id &&
                                    (!demand.role_id ||
                                        Number(g.role_id) ===
                                            Number(demand.role_id)),
                            )
                            .map((g) => ({
                                a: +instant(g.start),
                                b: +instant(g.end),
                            })),
                    );
                const points = [
                    a,
                    ...segs
                        .flatMap((g) => [g.a, g.b])
                        .filter((t) => t > a && t < b),
                ];
                const min = Math.min(
                    ...points.map(
                        (t) => segs.filter((g) => g.a <= t && g.b > t).length,
                    ),
                );
                const gap = Math.max(0, Number(demand.required_people) - min);
                out += `<tr><td>${esc(local(demand.starts_at).replace("T", " "))}–${esc(time(demand.ends_at))}<small> ${esc(state.boot.roles.find((r) => String(r.id) === String(demand.role_id))?.name || "All jobs")}</small></td><td>${demand.required_people}</td><td>${min}</td><td class="${gap ? "wf-demand-gap" : ""}">${gap}</td><td><button class="btn small ghost" data-command="remove_demand" data-id="${demand.id}" data-brand="${d.brand_id}">Remove</button></td></tr>`;
            }
            out +=
                "</tbody></table>" +
                (!d.demand.length ? "<p>No demand targets recorded.</p>" : "") +
                '<h3 style="margin-top:22px">Warnings</h3>' +
                (d.violations.length
                    ? d.violations
                          .map(
                              (v) =>
                                  `<div class="wf-alert">${esc(v.message)} ${v.shift_id ? `Shift #${v.shift_id}` : ""}</div>`,
                          )
                          .join("")
                    : "<p>No configured duration, rest or weekly warnings in this kitchen.</p>") +
                "</div>";
        }
        return out;
    }
    function renderRequests() {
        return (
            '<button class="btn small" data-command="request">Record time-off request</button><p class="hint">Manager-recorded requests. Approved leave blocks new overlapping shifts. Cancellation remains pending until decided.</p>' +
            state.datasets
                .map(
                    (d) =>
                        `<div class="wf-card"><h3>${esc(kitchen(d.brand_id).name)}</h3><table class="wf-list"><thead><tr><th>Employee</th><th>Dates / code</th><th>Status</th><th>Actions</th></tr></thead><tbody>${d.requests
                            .map((r) => {
                                const options = {
                                    submitted: [
                                        ["pending", "Mark pending"],
                                        ["approve", "Approve"],
                                        ["refuse", "Refuse"],
                                        ["request_cancel", "Cancel"],
                                    ],
                                    pending: [
                                        ["approve", "Approve"],
                                        ["refuse", "Refuse"],
                                        ["request_cancel", "Cancel"],
                                    ],
                                    approved: [
                                        [
                                            "request_cancel",
                                            "Request cancellation",
                                        ],
                                    ],
                                    cancel_submitted: [
                                        [
                                            "approve_cancel",
                                            "Approve cancellation",
                                        ],
                                        [
                                            "refuse_cancel",
                                            "Refuse cancellation",
                                        ],
                                    ],
                                };
                                return `<tr><td>${esc(r.staff_name)}</td><td>${esc(r.starts_on)} – ${esc(r.ends_on)}<br>${esc(r.paycode)}<br>${esc(r.reason)}</td><td>${esc(r.status.replaceAll("_", " "))}</td><td>${(options[r.status] || []).map(([v, l]) => `<button class="btn small ghost" data-command="transition" data-transition="${v}" data-id="${r.id}" data-brand="${d.brand_id}">${l}</button>`).join("")}</td></tr>`;
                            })
                            .join(
                                "",
                            )}</tbody></table>${!d.requests.length ? "<p>No requests intersect this week.</p>" : ""}</div>`,
                )
                .join("")
        );
    }
    function renderAvailability() {
        return (
            '<button class="btn small" data-command="availability">Record availability</button>' +
            state.datasets
                .map(
                    (d) =>
                        `<div class="wf-card"><h3>${esc(kitchen(d.brand_id).name)}</h3><table class="wf-list"><thead><tr><th>Employee</th><th>From</th><th>To</th><th>Preference</th><th></th></tr></thead><tbody>${d.availability.map((a) => `<tr><td>${esc(a.staff_name)}</td><td>${esc(local(a.starts_at).replace("T", " "))}</td><td>${esc(local(a.ends_at).replace("T", " "))}</td><td>${esc(a.kind.replaceAll("_", " "))}</td><td><button class="btn small ghost" data-command="remove_availability" data-brand="${d.brand_id}" data-id="${a.id}">Remove</button></td></tr>`).join("")}</tbody></table></div>`,
                )
                .join("")
        );
    }
    function renderForecast() {
        let out =
            '<button class="btn small" data-command="forecast">Enter daily figures</button><p class="hint">Manual forecasts and budgets. Actual hours are clipped to each local day from recorded clock-ins. Open clock-ins count up to now. Basic wage estimates exclude breaks not recorded in timecards, premiums, tax and employer costs.</p>';
        for (const d of state.datasets) {
            out += `<div class="wf-card"><h3>${esc(kitchen(d.brand_id).name)}</h3><div class="wf-grid-wrap"><table class="wf-list"><thead><tr><th>Day / opening</th><th>Sales forecast / actual</th><th>Hours budget / forecast</th><th>Scheduled / worked hours</th><th>Budget / scheduled / worked cost</th></tr></thead><tbody>`;
            for (let i = 0; i < 7; i++) {
                const day = addDays(d.week, i),
                    f = d.forecasts.find((f) => f.day === day) || {},
                    a = localMidnight(day),
                    b = localMidnight(addDays(day, 1));
                let scheduled = 0,
                    worked = 0,
                    cost = 0,
                    workedCost = 0;
                for (const s of d.shifts)
                    for (const g of s.segments)
                        if (g.type !== "break") {
                            const minutes =
                                Math.max(
                                    0,
                                    Math.min(b, +instant(g.end)) -
                                        Math.max(a, +instant(g.start)),
                                ) / 60000;
                            scheduled += minutes;
                            cost += (minutes / 60) * Number(s.hourly_rate || 0);
                        }
                for (const t of d.actuals) {
                    const mins =
                        Math.max(
                            0,
                            Math.min(
                                b,
                                t.clock_out
                                    ? +instant(t.clock_out)
                                    : Date.now(),
                            ) - Math.max(a, +instant(t.clock_in)),
                        ) / 60000;
                    worked += mins;
                    workedCost += (mins / 60) * Number(t.hourly_rate || 0);
                }
                out += `<tr><td>${esc(labelDay(day))}<br><small>${f.opens_at ? esc(f.opens_at.slice(0, 5) + "–" + (f.closes_at || "").slice(0, 5)) : "Hours not entered"}</small></td><td>${money(f.forecast_sales)} / ${money(f.actual_sales)}</td><td>${Number(f.budget_hours || 0).toFixed(1)} / ${Number(f.forecast_hours || 0).toFixed(1)}</td><td>${hours(scheduled)} / ${hours(worked)}</td><td>${money(f.budget_cost)} / ${money(cost)} / ${money(workedCost)}</td></tr>`;
            }
            out += "</tbody></table></div></div>";
        }
        return out;
    }
    function renderAudit() {
        return state.datasets
            .map(
                (d) =>
                    `<div class="wf-card wf-audit"><h3>${esc(kitchen(d.brand_id).name)} · Latest 100 events</h3><table class="wf-list"><thead><tr><th>Time</th><th>Manager</th><th>Event</th><th>Changes</th></tr></thead><tbody>${d.audit.map((a) => `<tr><td>${esc(local(a.created_at).replace("T", " "))}</td><td>${esc(a.actor || "Former account")}</td><td>${esc(a.action.replaceAll("_", " "))}${a.entity_id ? " #" + a.entity_id : ""}</td><td><details><summary>Before / after</summary><pre>${esc(JSON.stringify({ before: JSON.parse(a.before_data), after: JSON.parse(a.after_data) }, null, 2))}</pre></details></td></tr>`).join("")}</tbody></table></div>`,
            )
            .join("");
    }
    function dialog(title, body, onSubmit) {
        $("wfDialogTitle").textContent = title;
        $("wfDialogBody").innerHTML =
            `<form id="wfForm"><div id="dialogError" class="wf-error" role="alert"></div>${body}<div class="wf-actions"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-command="close">Cancel</button></div></form>`;
        const f = $("wfForm");
        f.onsubmit = async (e) => {
            e.preventDefault();
            if (state.busy) return;
            const b = f.querySelector("[type=submit]");
            b.disabled = true;
            b.dataset.saving = "1";
            try {
                await onSubmit(new FormData(f), f);
            } catch (err) {
                $("dialogError").textContent = err.message;
            } finally {
                b.disabled = false;
                b.removeAttribute("data-saving");
            }
        };
        $("wfDialog").showModal();
    }
    function pickKitchen(title, callback) {
        if (state.datasets.length === 1)
            return callback(state.datasets[0].brand_id);
        dialog(
            title,
            `<label>Kitchen<select name="kitchen">${state.datasets.map((d) => `<option value="${d.brand_id}">${esc(kitchen(d.brand_id).name)}</option>`).join("")}</select></label>`,
            (form) => {
                $("wfDialog").close();
                callback(Number(form.get("kitchen")));
            },
        );
    }
    const staffSelect = (d, v = 0, empty = "Open / unassigned") =>
        `<select name="staff_id"><option value="0">${empty}</option>${d.staff.map((s) => `<option value="${s.id}" ${Number(s.id) === Number(v) ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>`;
    const roleSelect = (v = 0, name = "role_id") =>
        `<select name="${name}"><option value="0">No specific job</option>${state.boot.roles.map((r) => `<option value="${r.id}" ${Number(r.id) === Number(v) ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select>`;
    const offsetSelect = (name, value = "") =>
        `<select class="wf-offset" name="${name}" aria-label="UTC offset"><option value="">UTC offset: automatic</option><option value="+00:00" ${value === "+00:00" ? "selected" : ""}>UTC +00:00</option><option value="+01:00" ${value === "+01:00" ? "selected" : ""}>UTC +01:00</option></select>`;
    function offset(utc) {
        const wall = Date.parse(local(utc) + ":00Z"),
            n = (wall - instant(utc)) / 60000;
        return (
            (n >= 0 ? "+" : "-") +
            String(Math.floor(Math.abs(n) / 60)).padStart(2, "0") +
            ":" +
            String(Math.abs(n) % 60).padStart(2, "0")
        );
    }
    function segmentHTML(g = {}) {
        return `<div class="wf-segment"><div class="wf-segment-fields"><label>Type<select name="type">${["regular", "break", "transfer"].map((t) => `<option ${t === g.type ? "selected" : ""}>${t}</option>`).join("")}</select></label><label>Start<input name="start_local" type="datetime-local" value="${esc(g.start_local || "")}" required>${offsetSelect("start_offset", g.start_offset)}</label><label>End<input name="end_local" type="datetime-local" value="${esc(g.end_local || "")}" required>${offsetSelect("end_offset", g.end_offset)}</label><label>Transfer destination<select name="brand_id">${state.boot.kitchens.map((k) => `<option value="${k.id}" ${Number(k.id) === Number(g.brand_id) ? "selected" : ""}>${esc(k.name)}</option>`).join("")}</select></label><label>Transfer job${roleSelect(g.role_id)}</label><button type="button" class="btn ghost small" data-command="removeSegment">Remove segment</button></div></div>`;
    }
    function shiftEditor(brand, id = 0, day = "", staff = 0) {
        const d = dataset(brand),
            s = d.shifts.find((s) => Number(s.id) === Number(id));
        if (state.snapshot === "posted" && id) {
            const p = d.published.find((s) => Number(s.id) === Number(id));
            dialog(
                "Posted shift",
                `<p>${esc(p?.staff_name || "Open shift")} · ${esc(p?.label || "")}</p><p>Choose Draft view to edit this schedule.</p>`,
                () => {
                    $("wfDialog").close();
                },
            );
            return;
        }
        const segments = s
            ? s.segments.map((g) => ({
                  ...g,
                  start_local: local(g.start),
                  end_local: local(g.end),
                  start_offset: offset(g.start),
                  end_offset: offset(g.end),
              }))
            : [
                  {
                      type: "regular",
                      start_local: (day || d.week) + "T09:00",
                      end_local: (day || d.week) + "T17:00",
                      brand_id: brand,
                  },
              ];
        dialog(
            s ? "Edit shift" : "Add shift",
            `<div class="wf-form-grid"><label>Employee${staffSelect(d, s?.staff_id || staff)}</label><label>Job${roleSelect(s?.role_id)}</label><label>Label<input name="label" maxlength="80" value="${esc(s?.label || "")}"></label><label>Comments<textarea name="comments" maxlength="2000">${esc(s?.comments || "")}</textarea></label></div><div class="wf-controls"><select id="templateChoice"><option value="">Use saved template…</option>${d.templates.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select><button type="button" class="btn small ghost" data-command="templateLoad">Load template</button></div><p class="hint">Segments must follow consecutively. Break segments are unpaid. Transfers require access to the destination and an employee/job assignment there.</p><div id="segments">${segments.map(segmentHTML).join("")}</div><button type="button" class="btn small ghost" data-command="addSegment">Add segment</button><label style="margin-top:14px">Repeat for consecutive days in this week<input name="repeat_days" type="number" value="1" min="1" max="7" required></label><label style="margin-top:14px">Save as a template instead (optional name)<input name="template_name" maxlength="80"></label>`,
            async (f, form) => {
                const segs = [...form.querySelectorAll(".wf-segment")].map(
                    (el) =>
                        Object.fromEntries(
                            [...el.querySelectorAll("input,select")].map(
                                (i) => [i.name, i.value],
                            ),
                        ),
                );
                const p = {
                    action: "save_shift",
                    id,
                    staff_id: Number(f.get("staff_id")),
                    role_id: Number(f.get("role_id")),
                    label: f.get("label"),
                    comments: f.get("comments"),
                    repeat_days: Number(f.get("repeat_days")),
                    segments: segs,
                };
                if (f.get("template_name")) {
                    await mutate(brand, {
                        ...p,
                        action: "save_template",
                        name: f.get("template_name"),
                    });
                    return;
                }
                await mutate(brand, p);
            },
        );
        $("wfDialogBody").dataset.brand = brand;
    }
    function basicForm(kind, brand) {
        const d = dataset(brand);
        let body = "";
        if (kind === "request")
            body = `<label>Employee${staffSelect(d, 0, "Choose an employee")}</label><div class="wf-form-grid"><label>First day<input type="date" name="starts_on" value="${d.week}" required></label><label>Last day<input type="date" name="ends_on" value="${d.week}" required></label></div><label>Time-off code<input name="paycode" maxlength="60" placeholder="Annual leave" required></label><label>Note<textarea name="reason" maxlength="500"></textarea></label>`;
        if (kind === "availability" || kind === "demand")
            body =
                (kind === "availability"
                    ? `<label>Employee${staffSelect(d, 0, "Choose an employee")}</label><label>Preference<select name="kind"><option value="unavailable">Unavailable</option><option value="available">Available</option><option value="preferred_available">Preferred available</option><option value="preferred_unavailable">Preferred unavailable</option></select></label>`
                    : `<label>Job${roleSelect()}</label><label>Required people<input type="number" name="required_people" min="1" max="1000" required></label>`) +
                `<div class="wf-form-grid"><label>From<input type="datetime-local" name="start_local" value="${d.week}T09:00" required>${offsetSelect("start_offset")}</label><label>To<input type="datetime-local" name="end_local" value="${d.week}T17:00" required>${offsetSelect("end_offset")}</label></div>`;
        if (kind === "rules")
            body = `<p class="hint">These are operational warning thresholds, not a legal compliance certification. Overlaps, ineligible jobs, unavailability and approved leave are blocking checks.</p>${[
                ["max_shift_minutes", "Maximum shift minutes", 60, 1440],
                ["min_rest_minutes", "Minimum rest minutes", 0, 2880],
                [
                    "max_week_minutes",
                    "Weekly minutes in this kitchen",
                    60,
                    10080,
                ],
            ]
                .map(
                    ([key, label, min, max]) =>
                        `<label>${label}<input type="number" name="${key}" min="${min}" max="${max}" value="${d.rules[key]}" required></label>`,
                )
                .join("")}`;
        if (kind === "forecast")
            body = `<label>Day<input type="date" name="day" value="${d.week}" min="${d.week}" max="${addDays(d.week, 6)}" required></label><div class="wf-form-grid">${[
                ["forecast_sales", "Forecast sales"],
                ["actual_sales", "Actual sales"],
                ["budget_hours", "Budget hours"],
                ["forecast_hours", "Forecast hours"],
                ["budget_cost", "Budget basic wages"],
            ]
                .map(
                    ([k, l]) =>
                        `<label>${l}<input type="number" name="${k}" min="0" max="999999" step="0.01" value="0" required></label>`,
                )
                .join(
                    "",
                )}<label>Opens<input name="opens_at" type="time"></label><label>Closes<input name="closes_at" type="time"></label></div>`;
        dialog(
            {
                request: "Time-off request",
                availability: "Availability",
                demand: "Staffing demand",
                rules: "Scheduling rules",
                forecast: "Daily forecast & actuals",
            }[kind] +
                " · " +
                kitchen(brand).name,
            body,
            (f) => mutate(brand, { ...Object.fromEntries(f), action: kind }),
        );
        if (kind === "forecast") {
            const f = $("wfForm");
            const fill = () => {
                const r =
                    d.forecasts.find((x) => x.day === f.elements.day.value) ||
                    {};
                [
                    "forecast_sales",
                    "actual_sales",
                    "budget_hours",
                    "forecast_hours",
                    "budget_cost",
                    "opens_at",
                    "closes_at",
                ].forEach((k) => {
                    f.elements[k].value =
                        r[k] ||
                        (["opens_at", "closes_at"].includes(k) ? "" : 0);
                });
            };
            f.elements.day.onchange = fill;
            fill();
        }
    }
    function bulk() {
        const keys = [...state.selected];
        if (!keys.length) {
            notice("Select shifts first.", true);
            return;
        }
        const brands = [...new Set(keys.map((k) => Number(k.split(":")[0])))];
        if (brands.length !== 1) {
            notice("Bulk actions apply to one kitchen at a time.", true);
            return;
        }
        const brand = brands[0],
            d = dataset(brand),
            ids = keys.map((k) => Number(k.split(":")[1]));
        dialog(
            "Review selected shifts",
            `<p>${ids.length} selected shifts at ${esc(kitchen(brand).name)}. Changes are applied together or rolled back together.</p><label>Action<select name="mode"><option value="assign">Assign</option><option value="unassign">Unassign</option><option value="copy">Copy later in this week</option><option value="swap">Swap two assignments</option><option value="delete">Delete from draft</option></select></label><label>Employee for assignment${staffSelect(d)}</label><label>Days later for copy<input type="number" name="days" value="1" min="1" max="6"></label><label><input type="checkbox" required style="width:auto"> I have reviewed the selected shifts.</label>`,
            (f) =>
                mutate(brand, {
                    action: "bulk",
                    ids,
                    ...Object.fromEntries(f),
                }),
        );
    }
    function publish(brand) {
        const d = dataset(brand);
        dialog(
            "Post schedule · " + kitchen(brand).name,
            `<p>Post draft version <b>${d.version}</b> for ${esc(d.week)}. This replaces the posted view for this kitchen/week.</p><p><b>${d.shifts.length}</b> shifts · <b>${d.violations.length}</b> warnings · <b>${d.shifts.filter((s) => !s.staff_id).length}</b> open shifts.</p><p>Staff-facing email/SMS notifications are not connected. Share the posted print/PDF separately.</p><label><input name="confirmed" type="checkbox" value="1" required style="width:auto"> I have reviewed this schedule and its warnings.</label>`,
            (f) =>
                mutate(brand, {
                    action: "publish",
                    confirmed: f.get("confirmed"),
                }),
        );
    }
    function csv() {
        const rows = [
            [
                "Kitchen",
                "Employee",
                "Job",
                "Start (" + state.boot.timezone + ")",
                "End",
                "Label",
                "Paid hours",
                "View",
            ],
        ];
        for (const s of allShifts())
            rows.push([
                kitchen(s.brand_id).name,
                s.staff_name || "Open shift",
                s.job || "",
                local(s.starts_at),
                local(s.ends_at),
                s.label,
                hours(Number(s.paid_minutes)),
                state.snapshot,
            ]);
        const text = rows
            .map((r) =>
                r
                    .map((v) => {
                        v = String(v);
                        if (/^[\s]*[=+@\-\t\r]/.test(v)) v = "'" + v;
                        return '"' + v.replaceAll('"', '""') + '"';
                    })
                    .join(","),
            )
            .join("\r\n");
        const url = URL.createObjectURL(
            new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download =
            "MustrHQ-" + $("wfWeek").value + "-" + state.snapshot + ".csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    root.addEventListener("click", async (e) => {
        const b = e.target.closest("[data-command]");
        if (!b || state.busy) return;
        const cmd = b.dataset.command,
            brand = Number(b.dataset.brand),
            id = Number(b.dataset.id);
        try {
            if (cmd === "close") $("wfDialog").close();
            else if (cmd === "add")
                pickKitchen("Choose kitchen", (k) =>
                    shiftEditor(
                        k,
                        0,
                        b.dataset.date || "",
                        Number(b.dataset.staff),
                    ),
                );
            else if (cmd === "edit") shiftEditor(brand, id);
            else if (cmd === "bulk") bulk();
            else if (cmd === "publish") pickKitchen("Post schedule", publish);
            else if (cmd === "pattern")
                pickKitchen("Import weekly pattern", (k) =>
                    dialog(
                        "Import recurring pattern",
                        `<p>This creates dated draft shifts for ${esc(kitchen(k).name)}. The selected week must be empty. Existing recurring patterns and clock-ins are preserved.</p>`,
                        () => mutate(k, { action: "import_pattern" }),
                    ),
                );
            else if (
                [
                    "request",
                    "availability",
                    "demand",
                    "rules",
                    "forecast",
                ].includes(cmd)
            )
                pickKitchen("Choose kitchen", (k) => basicForm(cmd, k));
            else if (cmd === "transition") {
                const d = dataset(brand),
                    r = d.requests.find((r) => Number(r.id) === id);
                dialog(
                    "Review time-off decision",
                    `<p>${esc(b.textContent)} for ${esc(r.staff_name)}, ${esc(r.starts_on)} – ${esc(r.ends_on)}?</p>`,
                    () =>
                        mutate(brand, {
                            action: "request_transition",
                            id,
                            request_version: Number(r.version),
                            transition: b.dataset.transition,
                        }),
                );
            } else if (cmd === "remove_availability" || cmd === "remove_demand")
                dialog(
                    "Remove record",
                    "<p>Remove this record? The audit trail will retain its previous values.</p>",
                    () => mutate(brand, { action: cmd, id }),
                );
            else if (cmd === "addSegment") {
                const last = $("segments").lastElementChild;
                const start =
                    last?.querySelector("[name=end_local]").value ||
                    $("wfWeek").value + "T09:00";
                $("segments").insertAdjacentHTML(
                    "beforeend",
                    segmentHTML({
                        type: "regular",
                        start_local: start,
                        end_local: start,
                    }),
                );
            } else if (cmd === "removeSegment") {
                if ($("segments").children.length > 1)
                    b.closest(".wf-segment").remove();
            } else if (cmd === "templateLoad") {
                const d = dataset(Number($("wfDialogBody").dataset.brand)),
                    t = d.templates.find(
                        (t) => String(t.id) === $("templateChoice").value,
                    );
                if (t) {
                    const p = JSON.parse(t.payload),
                        f = $("wfForm"),
                        oldDay = p.segments[0].start_local.slice(0, 10),
                        target = f
                            .querySelector("[name=start_local]")
                            .value.slice(0, 10);
                    const delta = Math.round(
                        (Date.parse(target) - Date.parse(oldDay)) / 86400000,
                    );
                    const segments = p.segments.map((g) => ({
                        ...g,
                        start_local:
                            addDays(g.start_local.slice(0, 10), delta) +
                            g.start_local.slice(10),
                        end_local:
                            addDays(g.end_local.slice(0, 10), delta) +
                            g.end_local.slice(10),
                        start_offset: "",
                        end_offset: "",
                    }));
                    $("segments").innerHTML = segments
                        .map(segmentHTML)
                        .join("");
                    f.elements.label.value = p.label;
                    f.elements.comments.value = p.comments;
                    f.querySelector("[name=role_id]").value = p.role_id || 0;
                }
            } else if (cmd === "csv") csv();
            else if (cmd === "print") window.print();
        } catch (err) {
            notice(err.message, true);
        }
    });
    root.addEventListener("change", (e) => {
        if (e.target.matches("[data-select]")) {
            if (e.target.checked) state.selected.add(e.target.dataset.select);
            else state.selected.delete(e.target.dataset.select);
            const b = root.querySelector("[data-command=bulk]");
            if (b) b.textContent = `Selected actions (${state.selected.size})`;
        }
        if (e.target.id === "wfGroup") {
            state.group = e.target.value;
            render();
        }
        if (e.target.id === "wfMode") {
            state.mode = e.target.value;
            render();
        }
        if (e.target.id === "wfSnapshot") {
            state.snapshot = e.target.value;
            state.selected.clear();
            render();
        }
        if (e.target.id === "wfDay") {
            state.day = e.target.value;
            render();
        }
    });
    root.addEventListener("input", (e) => {
        if (e.target.id === "wfSearch") {
            const pos = e.target.selectionStart;
            state.search = e.target.value;
            render();
            $("wfSearch").focus();
            $("wfSearch").setSelectionRange(pos, pos);
        }
    });
    $("wfTabs").onclick = (e) => {
        const b = e.target.closest("[data-tab]");
        if (b) {
            state.tab = b.dataset.tab;
            render();
        }
    };
    $("closeDialog").onclick = () => $("wfDialog").close();
    $("wfFilters").onsubmit = (e) => {
        e.preventDefault();
        state.day = null;
        load();
    };
    $("wfArea").onchange = () => {
        $("wfKitchen").innerHTML = kitchenOptions();
        load();
    };
    $("wfKitchen").onchange = load;
    $("previousWeek").onclick = () => {
        $("wfWeek").value = addDays($("wfWeek").value, -7);
        state.day = null;
        load();
    };
    $("nextWeek").onclick = () => {
        $("wfWeek").value = addDays($("wfWeek").value, 7);
        state.day = null;
        load();
    };
    $("thisWeek").onclick = () => {
        const p = parts(new Date());
        $("wfWeek").value = monday(`${p.year}-${p.month}-${p.day}`);
        state.day = null;
        load();
    };
    async function init() {
        try {
            state.boot = await api({ action: "bootstrap" });
            $("accessLink").hidden = state.boot.role !== "owner";
            const areas = new Map();
            for (const k of state.boot.kitchens)
                areas.set(
                    String(k.area_id || "unassigned"),
                    k.area || "Unassigned kitchens",
                );
            $("wfArea").innerHTML = [...areas]
                .map(
                    ([id, name]) =>
                        `<option value="${esc(id)}">${esc(name)}</option>`,
                )
                .join("");
            if (state.boot.role === "owner")
                $("wfArea").insertAdjacentHTML(
                    "afterbegin",
                    '<option value="">All assigned areas</option>',
                );
            $("wfKitchen").innerHTML = kitchenOptions();
            const p = parts(new Date());
            $("wfWeek").value = monday(`${p.year}-${p.month}-${p.day}`);
            await load();
        } catch (e) {
            notice(e.message, true);
            $("wfContent").innerHTML =
                '<div class="wf-card">An owner should open Updates → Database update to enable dated scheduling.</div>';
        }
    }
    init();
})();

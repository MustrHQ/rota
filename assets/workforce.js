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
        originals: [], history: [], redo: [], serial: -1, clipboard: null, drag: null,
        interval: 60, metrics: false, layout: "gantt", zoom: "normal", sort: "asc", columns: [],
        dock: "", dockExpanded: false, openExpanded: false, savedAt: "", loadedScope: null,
        show: {sales:true,peaks:true,shortCodes:false,availability:true,unavailable:true,available:true,preferred_available:true,preferred_unavailable:true,shifts:true,open:true,leave:true,details:false,comments:true,warnings:true,label:false},
        leaveStatuses: ["submitted","pending","approved","cancel_submitted"],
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
    let formatter;
    const midnights=new Map();
    function parts(d) {
        return Object.fromEntries(
            (formatter ||= new Intl.DateTimeFormat("en-GB", {
                timeZone: state.boot.timezone,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
            }))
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
        if(midnights.has(day))return midnights.get(day);
        const target = Date.parse(day + "T00:00:00Z");
        let t = target;
        for (let i = 0; i < 4; i++) {
            const p = parts(new Date(t));
            const wall = Date.parse(
                `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`,
            );
            t += target - wall;
        }
        midnights.set(day,t);
        return t;
    }
    const time = (s) => local(s).slice(11);
    const hours = (n) => (n / 60).toFixed(2);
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
        if (dirtyCount()) {
            const target = {area:$("wfArea").value,kitchen:$("wfKitchen").value,week:$("wfWeek").value};
            const old = state.loadedScope;
            if(old){$("wfArea").value=old.area;$("wfKitchen").innerHTML=kitchenOptions(old.kitchen);$("wfWeek").value=old.week;}
            discardThen("Load another schedule",()=>{$("wfArea").value=target.area;$("wfKitchen").innerHTML=kitchenOptions(target.kitchen);$("wfWeek").value=target.week;load();});
            return;
        }
        const ticket = ++state.loading;
        state.clipboard=null;state.focusCell=null;state.drag=null;state.loadingData=true;
        state.selected.clear();
        $("wfContent").setAttribute("aria-busy", "true");
        $("wfContent").innerHTML =
            '<div class="wf-empty">Loading schedules…</div>';
        const wk = $("wfWeek").value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) {
            state.loadingData=false;notice("Choose a week.", true);
            $("wfContent").setAttribute("aria-busy", "false");
            return;
        }
        $("wfWeek").value = monday(wk);
        const scope={area:$("wfArea").value,kitchen:$("wfKitchen").value,week:$("wfWeek").value};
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
            $("wfWeek").value=scope.week;
            state.datasets = data;
            calendar=null;
            coverageView.day="";
            coverageView.brand="0";
            state.originals = clone(data); state.history=[]; state.redo=[];
            state.loadedScope=scope;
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
            if (ticket === state.loading) {
                state.loadingData=false;
                $("wfContent").setAttribute("aria-busy", "false");
            }
        }
    }
    async function mutate(id, p) {
        if (state.busy) return;
        if(p.action==="save_shift"||p.action==="bulk") {
            stageChange(()=>p.action==="save_shift"?stageShift(id,p):stageBulk(id,p)); return;
        }
        requireSaved();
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
            if (/Another manager|updated|profile changed/.test(e.message)) {
                $("wfDialog").close();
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
        const {staffed,credit,paid}=totals(shifts);
        const cost = shifts.reduce(
            (n, s) =>
                n +
                (s.staff_id ? (Number(s.paid_minutes || 0) / 60) * Number(s.hourly_rate || 0) : 0),
            0,
        );
        $("wfStats").innerHTML =
            `<div class="wf-stat"><span>Staffed hours · ${state.snapshot==="posted"?"posted":"draft"}</span><b>${spanText(staffed*60000)}</b><small>Paid ${spanText(paid*60000)} · Coded credit ${spanText(credit*60000)}</small></div><div class="wf-stat"><span>Open shifts</span><b>${shifts.filter((s) => !s.staff_id).length}</b><small>Waiting for an assignment</small></div><div class="wf-stat"><span>Estimated basic wages</span><b>${money(cost)}</b><small>Excludes premiums and employer costs</small></div><div class="wf-stat"><span>Warnings</span><b>${state.datasets.reduce((n, d) => n + d.violations.length, 0)}</b><small>Draft rule checks</small></div>`;
    }
    function render() {
        const scroller=$("wfContent").querySelector(".wf-grid-wrap");
        const scroll=scroller?{x:scroller.scrollLeft,y:scroller.scrollTop}:null;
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
        if(scroll) {
            const next=$("wfContent").querySelector(".wf-grid-wrap");
            if(next){next.scrollLeft=scroll.x;next.scrollTop=scroll.y;}
        }
        updateClock();
        updateSavedState();
        root.querySelectorAll("#wfFilters input,#wfFilters select,#wfFilters button").forEach(el=>el.disabled=state.busy);
        if(state.snapshot==="posted") {
            const blocked=["add","generate","paycode","overrideCode","cellCode","multi","bulk","editSelected","deleteSelected","copySelected","pattern","undo","redo"];
            $("wfContent").querySelectorAll("[data-command]").forEach(b=>{if(blocked.includes(b.dataset.command)) b.disabled=true;});
        }
        if(state.busy) $("wfContent").querySelectorAll("button,select,input,summary").forEach(el=>{if(el.tagName!=="SUMMARY")el.disabled=true;});
    }
    function sectionSelect(id, options, value) {
        return `<select id="${id}">${options.map(([v, l]) => `<option value="${v}" ${v === value ? "selected" : ""}>${l}</option>`).join("")}</select>`;
    }
    function icon(name) {
        const paths = {
            bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6z"/>',
            eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
            table: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 10h18M9 4v16"/>',
            gantt: '<path d="M3 6h10M8 12h12M4 18h10"/>',
            zoom: '<path d="m3 19 5-14 5 14M5 14h6M16 10h6M19 7v6"/>',
            tools: '<path d="m14 5 5-2-1 5-4 2-8 10-3-3 10-8z"/>',
            share: '<circle cx="5" cy="12" r="3"/><circle cx="19" cy="5" r="3"/><circle cx="19" cy="19" r="3"/><path d="m8 11 8-5M8 13l8 5"/>',
            refresh: '<path d="M20 8a8 8 0 1 0 0 8M20 3v6h-6"/>',
            save: '<path d="M4 3h13l4 4v14H3V3zM7 3v6h10V3M7 21v-8h10v8"/>',
            plus: '<path d="M12 4v16M4 12h16"/>',
            columns: '<path d="M5 3v18M12 3v18M19 3v18"/>',
            copy: '<rect x="8" y="8" width="12" height="13" rx="1"/><path d="M15 5V3H3v13h2"/>',
            undo: '<path d="M8 4 3 9l5 5M3 9h10a7 7 0 0 1 7 7"/>',
            redo: '<path d="m16 4 5 5-5 5M21 9H11a7 7 0 0 0-7 7"/>',
        };
        return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[name] || paths.plus}</svg>`;
    }
    function tool(command, title, symbol, extra = "") {
        return `<button type="button" class="wf-tool" data-command="${command}" ${extra}>${icon(symbol)}<span>${title}</span></button>`;
    }
    function menu(title, symbol, body) {
        return `<details class="wf-menu"><summary>${icon(symbol)}<span>${title}</span></summary><div class="wf-menu-panel">${body}</div></details>`;
    }
    const menuAction = (cmd, title) => `<button type="button" data-command="${cmd}">${title}</button>`;
    function scheduleGroups(shifts) {
        const groups = new Map();
        if (state.group === "employee") {
            if (state.show.open) groups.set("open", {name: "Open shifts", shifts: [], open: true});
            for (const d of state.datasets) for (const s of d.staff) {
                const key = "s" + s.id;
                if (!groups.has(key)) groups.set(key, {name:s.name, staff:Number(s.id), shifts:[], kitchens:[]});
                groups.get(key).kitchens.push(d.brand_id);
            }
        }
        for (const s of shifts) {
            if (!state.show.open && !s.staff_id) continue;
            const key = state.group === "employee" ? (s.staff_id ? "s"+s.staff_id : "open") : state.group === "job" ? s.brand_id+":r"+(s.role_id||0) : "b"+s.brand_id;
            if (!groups.has(key)) groups.set(key, {name:state.group === "job" ? s.job || "No job" : kitchen(s.brand_id).name, brand:s.brand_id, job:state.group==="job"?Number(s.role_id)||0:null, shifts:[]});
            groups.get(key).shifts.push(s);
        }
        const q = state.search.trim().toLowerCase();
        if(q||state.columns.includes("profiles"))for(const g of groups.values())g.profiles=profileSummary(g);
        return [...groups.values()].filter(g => !q || `${g.name} ${g.profiles||""} ${g.shifts.map(s=>`${s.staff_name||""} ${s.job} ${s.label} ${kitchen(s.brand_id).name} ${s.segments.map(seg=>[seg.code_name,seg.short_name,seg.profile_name,seg.tag].join(" ")).join(" ")}`).join(" ")}`.toLowerCase().includes(q))
            .sort((a,b)=> a.open ? -1 : b.open ? 1 : (state.group==="job" ? kitchen(a.brand).name.localeCompare(kitchen(b.brand).name,"en",{numeric:true}) || a.brand-b.brand : 0) || a.name.localeCompare(b.name, "en", {numeric:true}) * (state.sort === "desc" ? -1 : 1));
    }
    function toolbar() {
        const pending=dirtyCount();
        return `<div class="wf-planner-heading"><div class="wf-view-switch">${sectionSelect("wfGroup", [["employee","View by employee"],["job","View by job"],["kitchen","View by kitchen"]],state.group)}${sectionSelect("wfMode",[["week","Weekly schedule"],["day","Daily schedule"]],state.mode)}${sectionSelect("wfSnapshot",[["draft","Draft schedule"],["posted","Posted schedule"]],state.snapshot)}</div><span class="wf-version">${state.datasets.map(d=>`${esc(kitchen(d.brand_id).name)}: v${d.version}${d.published_version === null ? " · Unposted" : " · Posted v"+d.published_version}`).join(" &nbsp; | &nbsp; ")}</span></div>
        <div class="wf-commandbar"><div class="wf-toolgroup">
        ${menu("Quick actions", "bolt", menuAction("add","Add shift")+menuAction("paycode","Add pay code")+menuAction("bulk","Assign / unassign / swap")+menuAction("copySelected","Copy selected shift")+menuAction("editSelected","Edit label, job or comments")+menuAction("deleteSelected","Delete selected shifts")+menuAction("request","Record time off")+menuAction("availability","Record availability"))}
        ${tool("display","Show/Hide","eye")}${tool("toggleLayout",state.layout === "gantt" ? "Table view" : "Gantt view",state.layout === "gantt" ? "table" : "gantt")}
        ${menu("Zoom","zoom", [ ["compact","Compact"],["normal","Normal"],["large","Large"]].map(([v,l])=>`<button type="button" data-command="zoom" data-value="${v}" aria-pressed="${state.zoom===v}">${l}</button>`).join(""))}
        ${menu("Tools","tools",menuAction("publish","Review &amp; post")+menuAction("posting","Manage schedule posting")+menuAction("generate","Generate schedule")+menuAction("multi","Multi-edit")+menuAction("pattern","Import weekly pattern")+menuAction("templates","Shift templates")+menuAction("hours","Hours of operation")+menuAction("catalogue","Pay codes &amp; qualifications"))}
        ${tool("undo","Undo","undo",state.history.length ? "" : "disabled")}${tool("redo","Redo","redo",state.redo.length ? "" : "disabled")}
        </div><div class="wf-toolgroup wf-tools-end">${menu("Share","share",menuAction("csv","Export schedule CSV")+menuAction("print","Weekly rota · PDF / JPG / Print"))}${tool("refresh","Refresh","refresh")}${tool("saveDraft",`Save${pending ? " ("+pending+")" : ""}`,"save",!pending || state.snapshot === "posted" ? "disabled" : "")}</div></div>
        <div class="wf-grid-toolbar"><label class="wf-search">Search<input id="wfSearch" aria-label="Search schedule" placeholder="Name, job, code, skill or tag" value="${esc(state.search)}"></label><button type="button" class="wf-text-button" data-command="columns">${icon("columns")} Columns</button><button type="button" class="wf-text-button" data-command="bulk">Selected actions (${state.selected.size})</button><span class="wf-period-label">${esc(labelDay($("wfWeek").value))} – ${esc(labelDay(addDays($("wfWeek").value,6)))}</span>${tool("add","Add shift","plus")}</div>`;
    }
    function rowWarnings(g) {
        const ids = new Set(g.shifts.map(s=>Number(s.id)));
        return state.datasets.flatMap(d=>d.violations).filter(v=>ids.has(Number(v.shift_id)) || (g.staff && Number(v.staff_id)===g.staff));
    }
    function profileSummary(g) {
        if (!g.staff)return "";
        const labels=[];
        for(const d of state.datasets) {
            const cfg=optionsFor(d.brand_id);
            const start=state.mode==="day"&&state.day?state.day:d.week;
            const end=state.mode==="day"?start:addDays(start,6);
            for(const h of cfg.holders) {
                if(Number(h.staff_id)!==g.staff||!Number(h.active)||h.valid_from>end||h.valid_until&&h.valid_until<start)continue;
                const profile=cfg.profiles.find(p=>Number(p.id)===Number(h.profile_id));
                if(!profile)continue;
                const kitchenName=state.datasets.length>1?kitchen(d.brand_id).name+" · ":"";
                labels.push(kitchenName+profile.name+(h.valid_from>start?" from "+h.valid_from:"")+(h.valid_until&&h.valid_until<end?" through "+h.valid_until:""));
            }
        }
        return labels.join(", ");
    }
    function totals(shifts) {
        let staffed=0,credit=0,open=0,paid=0;
        for(const s of shifts)for(const g of s.segments) {
            const minutes=(instant(g.end)-instant(g.start))/60000;
            if(!s.staff_id) {
                if(working(g))open+=minutes;
                continue;
            }
            if(working(g))staffed+=minutes;
            if(g.type==="paycode"&&compensated(g))credit+=minutes;
            if(compensated(g))paid+=minutes;
        }
        return {staffed,credit,open,paid};
    }
    function groupColumns(g) {
        if(!state.columns.length)return "";
        const {staffed,paid,credit,open}=totals(g.shifts);
        const vals = {
            id:g.staff ? String(g.staff) : "—",
            job:[...new Set(g.shifts.map(s=>s.job).filter(Boolean))].join(", ") || "—",
            kitchen:[...new Set(g.shifts.map(s=>kitchen(s.brand_id).name))].join(", ") || (g.kitchens || []).map(id=>kitchen(id).name).join(", ") || "—",
            hours:spanText((staffed+open)*60000),
            staffed:spanText(staffed*60000),
            credit:spanText(credit*60000),
            paid:spanText(paid*60000),
            profiles:g.profiles||"—",
            warnings:rowWarnings(g).length || "—",
        };
        return state.columns.map(c=>`<td class="wf-data-column" title="${esc(vals[c])}">${esc(vals[c])}</td>`).join("");
    }
    function availabilityClass(staff,day) {
        if (!staff || !state.show.availability) return "";
        const a=localMidnight(day), b=localMidnight(addDays(day,1));
        const records=state.datasets.flatMap(d=>d.availability).filter(v=>Number(v.staff_id)===staff && +instant(v.starts_at)<b && +instant(v.ends_at)>a && state.show[v.kind]);
        return records.some(v=>v.kind==="unavailable") ? " wf-unavailable" : records.some(v=>v.kind==="preferred_unavailable") ? " wf-preferred-unavailable" : records.some(v=>v.kind==="available") ? " wf-available" : records.length ? " wf-preferred-available" : "";
    }
    function leaveHTML(staff,day) {
        if (!staff || !state.show.leave) return "";
        const seen=new Set();
        return state.datasets.flatMap(d=>d.requests).filter(r=>Number(r.staff_id)===staff && r.starts_on<=day && r.ends_on>=day && state.leaveStatuses.includes(r.status))
            .filter(r=>{const k=r.brand_id+":"+r.id;if(seen.has(k))return false;seen.add(k);return true;})
            .map(r=>`<button type="button" class="wf-leave ${["approved","cancel_submitted"].includes(r.status)?"approved":""}" data-command="showRequest" data-id="${r.id}" data-brand="${r.brand_id}" title="${esc(r.status.replaceAll("_"," "))}">${esc(r.paycode)}<small>${esc(r.status.replaceAll("_"," "))}</small></button>`).join("");
    }
    function dayShifts(shifts,day) {
        const a=localMidnight(day), b=localMidnight(addDays(day,1));
        return shifts.filter(s=>state.layout === "gantt" ? +instant(s.starts_at)<b && +instant(s.ends_at)>a : local(s.starts_at).slice(0,10)===day);
    }
    function shiftHTML(s,day="",lane=0) {
        const key=s.brand_id+":"+s.id, selected=state.selected.has(key), overnight=local(s.ends_at).slice(0,10)!==local(s.starts_at).slice(0,10);
        let style="", segments="";
        if (state.layout==="gantt" && day) {
            const a=localMidnight(day),b=localMidnight(addDays(day,1)),start=Math.max(a,+instant(s.starts_at)),end=Math.min(b,+instant(s.ends_at));
            style=` style="top:${3+lane*32}px;left:${(start-a)/(b-a)*100}%;width:${Math.max(1,(end-start)/(b-a)*100)}%"`;
            segments=`<span class="wf-segment-strip">${s.segments.map(g=>{const l=Math.max(start,+instant(g.start)),r=Math.min(end,+instant(g.end));return r>l?`<i class="${g.type}" style="left:${(l-start)/(end-start)*100}%;width:${(r-l)/(end-start)*100}%" title="${esc(g.type)}"></i>`:"";}).join("")}</span>`;
        }
        const codes=[...new Set(s.segments.filter(g=>g.type==="paycode").map(g=>state.show.shortCodes?g.short_name:g.code_name))].join(", ");
        const notes=s.segments.flatMap(g=>[g.code_name,g.profile_name,g.tag]).filter(Boolean).join(" · ");
        const title=`${s.staff_name||"Open shift"} · ${time(s.starts_at)}–${time(s.ends_at)}${overnight?" +1":""} · ${s.job||"No job"} · ${kitchen(s.brand_id).name}${notes?" · "+notes:""}${s.comments?" · "+s.comments:""}`;
        return `<div class="wf-shift ${codes?"has-code":""} ${!s.staff_id?"open":""} ${selected?"is-selected":""} ${s.segments.some(g=>g.type==="transfer")?"transfer":""}" data-shift-key="${key}" draggable="${state.snapshot==="draft"}"${style} title="${esc(title)}">${state.snapshot==="draft"?`<input type="checkbox" data-select="${key}" ${selected?"checked":""} aria-label="Select shift ${esc(title)}">`:""}<button type="button" data-command="edit" data-id="${s.id}" data-brand="${s.brand_id}">${codes?esc(codes)+" · ":""}${esc(state.show.label && s.label ? s.label : time(s.starts_at)+" – "+time(s.ends_at)+(overnight?" +1":""))}${state.show.details?`<small>${esc(state.group==="employee"?s.job||kitchen(s.brand_id).name:s.staff_name||"Open shift")}</small>`:""}${s.comments && state.show.comments?'<span class="wf-comment-mark" aria-label="Has comments">●</span>':""}</button>${segments}</div>`;
    }
    function hourRuler(day) {
        const start=localMidnight(day),end=localMidnight(addDays(day,1));
        const step=state.mode==="day" ? state.interval : 60;
        const ticks=[];
        for(let t=start;t<end;t+=step*60000) {
            const {hour,minute}=parts(new Date(t));
            if(state.mode==="week" && Number(hour)%4) continue;
            const label=minute==="00" ? hour : minute;
            ticks.push(`<span class="${minute==="00"?"":"minor"}" style="left:${100*(t-start)/(end-start)}%" title="${hour}:${minute}">${label}</span>`);
        }
        return `<div class="wf-hour-ruler">${ticks.join("")}</div>`;
    }
    function shiftLanes(list,day) {
        if (!state.show.shifts) return '<div class="wf-cell-shifts"></div>';
        if (state.layout==="table") return `<div class="wf-cell-shifts">${list.map(s=>shiftHTML(s,day)).join("")}</div>`;
        const lanes=[];
        const bars=[...list].sort((a,b)=>a.starts_at.localeCompare(b.starts_at)||a.ends_at.localeCompare(b.ends_at)).map(s=>{
            let lane=lanes.findIndex(end=>end<=s.starts_at);
            if(lane<0) lane=lanes.length;
            lanes[lane]=s.ends_at;
            return shiftHTML(s,day,lane);
        });
        const count=(localMidnight(addDays(day,1))-localMidnight(day))/60000/(state.mode==="day"?state.interval:240);
        return `<div class="wf-cell-shifts" style="--intervals:${count};height:${Math.max(1,lanes.length)*32+4}px">${bars.join("")}</div>`;
    }
    function visibleShifts(g) {
        if(!state.show.shifts) return [];
        return state.mode==="day" ? dayShifts(g.shifts,state.day) : g.shifts;
    }
    function coverageSlots(day,interval,brand=0,job=0) {
        const start=localMidnight(day),end=localMidnight(addDays(day,1));
        const slots=[];
        const segments=allShifts().filter(s=>s.staff_id).flatMap(s=>s.segments.filter(working).map(g=>({from:+instant(g.start),to:+instant(g.end),location:Number(g.brand_id),job:Number(g.role_id),staff:s.staff_id})));
        // Work out the lowest headcount at any point in each interval, including breaks.
        const locations=new Set(state.datasets.map(d=>d.brand_id).filter(id=>!brand||id===brand));
        const active=segments.filter(s=>locations.has(s.location)&&(!job||s.job===job));
        const demand=state.datasets.flatMap(d=>d.demand.map(r=>({from:+instant(r.starts_at),to:+instant(r.ends_at),count:Number(r.required_people),job:Number(r.role_id),location:d.brand_id}))).filter(r=>locations.has(r.location)&&(!job||r.job===job));
        for(let t=start;t<end;t+=interval*60000) {
            const stop=Math.min(end,t+interval*60000);
            const staff=active.filter(g=>g.from<stop&&g.to>t);
            const targets=demand.filter(g=>g.from<stop&&g.to>t);
            const points=[t,...[...staff,...targets].flatMap(g=>[g.from,g.to]).filter(p=>p>t&&p<stop)];
            let minimum=Infinity,required=null,gap=0;
            for(const p of points) {
                const on=staff.filter(g=>g.from<=p&&p<g.to);
                minimum=Math.min(minimum,new Set(on.map(g=>g.staff)).size);
                const needs=targets.filter(g=>g.from<=p&&p<g.to);
                let needed=0,short=0;
                for(const location of locations) {
                    const perJob=new Map();
                    for(const r of needs.filter(r=>r.location===location))perJob.set(r.job,Math.max(r.count,perJob.get(r.job)||0));
                    const all=perJob.get(0)||0;
                    perJob.delete(0);
                    const local=on.filter(g=>g.location===location);
                    let total=0,unfilled=0;
                    for(const [job,n] of perJob) {
                        total+=n;
                        unfilled+=Math.max(0,n-new Set(local.filter(g=>g.job===job).map(g=>g.staff)).size);
                    }
                    needed+=Math.max(all,total);
                    short+=Math.max(unfilled,all-new Set(local.map(g=>g.staff)).size);
                }
                if(needs.length) required=Math.max(required||0,needed);
                gap=Math.max(gap,short);
            }
            const {hour,minute}=parts(new Date(t));
            slots.push({minimum,required,gap,start:t,label:`${hour}:${minute}`});
        }
        return slots;
    }
    function dailyMetrics(day) {
        const slots=coverageSlots(day,state.interval);
        const row=(title,key)=>`<tr class="wf-metric-row"><th scope="row">${title}</th>${state.columns.map(()=>"<td></td>").join("")}<td><div class="wf-metric-track">${slots.map(s=>`<span title="${s.label} · ${title}" class="${key==="gap"&&s.gap?"short":""}">${s.required===null&&key!=="minimum"?"–":s[key]}</span>`).join("")}</div></td></tr>`;
        return row("Demand · peak","required")+row("Scheduled · minimum","minimum")+row("Unfilled · peak","gap");
    }
    function renderSchedule() {
        const shifts=allShifts(), groups=scheduleGroups(shifts), today=localDateToday();
        const days=state.mode==="day" ? [state.day && monday(state.day)===$("wfWeek").value ? state.day : $("wfWeek").value] : Array.from({length:7},(_,i)=>addDays($("wfWeek").value,i));
        if (state.mode==="day") state.day=days[0];
        const shown=groups.flatMap(visibleShifts);
        const visibleKeys=new Set(shown.map(s=>s.brand_id+":"+s.id));
        state.selected=new Set([...state.selected].filter(k=>visibleKeys.has(k)));
        let out=toolbar();
        if(state.snapshot==="posted") out+='<div class="wf-readonly">Posted snapshot · Switch to Draft schedule to make changes.</div>';
        if(state.mode==="day") out+=`<div class="wf-day-navigation"><button type="button" data-command="previousDay" aria-label="Previous day">‹</button><label>Day <input type="date" id="wfDay" value="${days[0]}" min="${$("wfWeek").value}" max="${addDays($("wfWeek").value,6)}"></label><button type="button" data-command="nextDay" aria-label="Next day">›</button><label>Intervals <select id="wfInterval"><option value="60">1 hour</option><option value="15" ${state.interval===15?"selected":""}>15 minutes</option></select></label><button type="button" data-command="dailyMetrics" aria-pressed="${state.metrics}">${state.metrics?"Close":"Show"} metrics</button><span>${state.metrics?"All loaded kitchens · headcount · – means no target":"Recorded time appears as a green line."}</span></div>`;
        const names={id:"ID",job:"Job",kitchen:"Location",hours:"Work incl. open",staffed:"Staffed",credit:"Coded credit",paid:"Paid",profiles:"Profiles",warnings:"Warnings"};
        out+=`<div class="wf-grid-wrap" data-interval="${state.interval}" data-zoom="${state.zoom}" data-layout="${state.layout}"><table class="wf-grid ${state.layout==="gantt"?"wf-gantt":""} ${state.mode==="day"?"wf-daily":""}"><thead><tr><th scope="col" class="wf-name-head"><label><input type="checkbox" id="wfSelectAll" aria-label="Select all visible shifts" ${shown.length && shown.every(s=>state.selected.has(s.brand_id+":"+s.id))?"checked":""} ${state.snapshot==="posted"?"disabled":""}></label><button type="button" class="wf-sort" data-command="sort">${state.group==="employee"?"Name":state.group==="job"?"Job":"Kitchen"} <small>[${groups.filter(g=>!g.open).length}]</small> ${state.sort==="asc"?"↑":"↓"}</button></th>${state.columns.map(c=>`<th scope="col" class="wf-data-column">${names[c]}</th>`).join("")}${days.map(day=>`<th scope="col" class="wf-date-head ${day===today?"today":""}"><button type="button" data-command="focusDay" data-date="${day}">${esc(labelDay(day))}</button>${state.layout==="gantt"?hourRuler(day):""}</th>`).join("")}</tr></thead><tbody>`;
        const sales=state.mode==="day"&&state.layout==="gantt"?salesBands(days[0]):{rows:"",bands:""};
        out+=sales.rows;
        if(state.mode==="day"&&state.metrics)out+=dailyMetrics(days[0]);
        let groupBrand=null;
        for(const g of groups) {
            const visible=visibleShifts(g);
            if(state.group==="job" && groupBrand!==g.brand) {
                groupBrand=g.brand;
                out+='<tr class="wf-location-row"><th scope="rowgroup" colspan="'+(1+state.columns.length+days.length)+'"><span>'+esc(kitchen(g.brand).name)+'</span></th></tr>';
            }
            const warnings=rowWarnings(g);
            out+=`<tr class="${g.open?"wf-open-row":""}"><th scope="row" class="wf-name-cell">${g.open?`<button type="button" class="wf-sort wf-open-title" data-command="toggleOpen" aria-expanded="${state.openExpanded}">${state.openExpanded?"▾":"▸"} Open shifts [${g.shifts.length}]</button>`:`<div class="wf-person"><input type="checkbox" data-row-select="${esc(visible.map(s=>s.brand_id+":"+s.id).join(","))}" aria-label="Select shifts for ${esc(g.name)}" ${visible.length && visible.every(s=>state.selected.has(s.brand_id+":"+s.id))?"checked":""} ${state.snapshot==="posted"||!visible.length?"disabled":""}><span title="${esc(g.name)}">${esc(g.name)}</span>${state.show.warnings&&warnings.length?`<button type="button" class="wf-warning-icon" data-command="dock" data-value="rules" title="${warnings.length} warnings" aria-label="Show ${warnings.length} warnings">▲</button>`:""}</div>`}</th>${groupColumns(g)}`;
            for(const day of days) {
                const list=dayShifts(g.shifts,day), collapsed=g.open&&!state.openExpanded;
                out+=`<td class="wf-cell ${day===today?"today":""}${availabilityClass(g.staff,day)}" tabindex="0" data-cell-date="${day}" data-cell-staff="${g.staff||0}" data-cell-brand="${g.brand||0}" data-cell-job="${g.job??""}" aria-label="${esc(g.name)} ${esc(labelDay(day))}">${collapsed?`<button type="button" class="wf-open-count" data-command="toggleOpen" aria-label="Expand ${list.length} open shifts for ${esc(labelDay(day))}">${list.length}</button>`:`${shiftLanes(list,day)}${leaveHTML(g.staff,day)}${state.snapshot==="draft"?`<button type="button" class="wf-add" data-command="cellAdd" data-date="${day}" data-staff="${g.staff||0}" data-brand="${g.brand||0}" data-job="${g.job||0}" aria-label="Add shift ${esc(g.name)} ${day}">+</button>`:""}`}${state.mode==="day"&&state.layout==="gantt"?sales.bands+(g.staff?workedLines(g.staff,day):"")+(day===today?'<i class="wf-clock-line" aria-hidden="true"></i>':""):""}</td>`;
            }
            out+='</tr>';
        }
        if(!groups.length) out+=`<tr><td colspan="${1+state.columns.length+days.length}" class="wf-empty">No employees or shifts match this search.</td></tr>`;
        return out+'</tbody></table></div>'+dockHTML();
    }
    function workedLines(staff,day) {
        const a=localMidnight(day),b=localMidnight(addDays(day,1));
        return state.datasets.flatMap(d=>d.actuals).filter(t=>Number(t.staff_id)===staff).map(t=>{const l=Math.max(a,+instant(t.clock_in)),r=Math.min(b,t.clock_out?+instant(t.clock_out):Date.now());return r>l?`<span class="wf-worked-line" style="left:${(l-a)/(b-a)*100}%;width:${(r-l)/(b-a)*100}%" title="Recorded time worked"></span>`:"";}).join("");
    }
    function localDateToday() {
        const p=parts(new Date()); return `${p.year}-${p.month}-${p.day}`;
    }
    function dockHTML() {
        const tabs=[["coverage","Coverage"],["indicators","Indicators"],["absence","Absence calendar"],["audit","Audit"],["rules","Rule violation"]];
        let body="";
        if(state.dock==="coverage")body=renderCoverage();
        if(state.dock==="rules")body=renderRules();
        if(state.dock==="audit") body=renderAudit();
        if(state.dock==="indicators") body=`<div class="wf-dock-stats">${$("wfStats").innerHTML}</div>`+renderForecast();
        if(state.dock==="absence") body=renderAbsence();
        return `<section class="wf-dock ${state.dock?"is-open":""} ${state.dockExpanded?"is-expanded":""}" aria-label="Schedule add-ons"><div class="wf-dock-tabs" role="tablist">${tabs.map(([k,l])=>`<button type="button" role="tab" aria-selected="${state.dock===k}" aria-controls="wfDockPanel" data-command="dock" data-value="${k}">${l}</button>`).join("")}${state.dock?`<button type="button" class="wf-dock-size" data-command="expandDock" aria-label="${state.dockExpanded?"Restore":"Expand"} add-on">↕</button><button type="button" data-command="closeDock" aria-label="Close add-on">×</button>`:""}</div>${state.dock?`<div id="wfDockPanel" class="wf-dock-content" role="tabpanel"><p class="wf-scope">All loaded kitchens · employee search does not filter this panel${state.dock==="rules"?" · last saved draft":""}</p>${body}</div>`:""}</section>`;
    }
    let calendar=null;
    const monthStep=(month,n)=>{
        const value=new Date(month+"-01T12:00:00Z");
        value.setUTCMonth(value.getUTCMonth()+n);
        return iso(value).slice(0,7);
    };
    const monthTitle=month=>new Date(month+"-01T12:00:00Z").toLocaleDateString("en-GB",{month:"long",year:"numeric",timeZone:"UTC"});
    function renderAbsence() {
        if(!calendar) {
            const day=state.mode==="day"?state.day:state.datasets[0].week;
            calendar={month:day.slice(0,7),day,status:"active",rows:null,error:"",loading:false};
        }
        const c=calendar;
        if(!c.rows&&!c.error&&!c.loading) {
            c.loading=true;
            Promise.all(state.datasets.map(async d=>{
                const rows=await api({action:"absence_calendar",brand_id:d.brand_id,month:c.month});
                if(!Array.isArray(rows))throw new Error("Unable to read the absence calendar.");
                return rows.map(r=>({...r,brand_id:d.brand_id}));
            })).then(rows=>{
                c.rows=rows.flat();
            }).catch(err=>{c.error=err.message;}).finally(()=>{
                c.loading=false;
                if(c===calendar&&$("wfAbsences"))updateCalendar(c.focus);
            });
        }
        const choices=[["active","Booked and pending"],["booked","Booked"],["pending","Awaiting approval"],["all","All statuses"]];
        const controls=`<div class="wf-panel-controls">
            <button type="button" data-command="calPrev" aria-label="Previous month">‹</button>
            <input id="wfCalendarMonth" aria-label="Calendar month" type="month" min="1001-01" max="9998-12" value="${c.month}">
            <button type="button" data-command="calNext" aria-label="Next month">›</button>
            <button type="button" data-command="calToday">Today</button>
            <button type="button" data-command="calRefresh">Refresh</button>
            <label>Status ${sectionSelect("wfCalendarStatus",choices,c.status)}</label>
            <button type="button" data-command="request">Record time off</button>
        </div>`;
        const wrap=html=>`<section id="wfAbsences" aria-label="Absence calendar">${controls}${html}</section>`;
        if(c.error)return wrap(`<p role="alert">${esc(c.error)}</p>`);
        if(!c.rows)return wrap('<p role="status">Loading three months…</p>');
        const booked=r=>["approved","cancel_submitted"].includes(r.status);
        const pending=r=>["submitted","pending"].includes(r.status);
        const rows=c.rows.filter(r=>c.status==="all"||(c.status!=="pending"&&booked(r))||(c.status!=="booked"&&pending(r)));
        const dates=new Map(),left=monthStep(c.month,-1)+"-01",end=monthStep(c.month,2)+"-01";
        for(const r of rows) {
            for(let day=r.starts_on>left?r.starts_on:left;day<=r.ends_on&&day<end;day=addDays(day,1)) {
                if(!dates.has(day))dates.set(day,[]);
                dates.get(day).push(r);
            }
        }
        const months=[-1,0,1].map(diff=>{
            const month=monthStep(c.month,diff),first=month+"-01";
            const spaces=(new Date(first+"T12:00:00Z").getUTCDay()+6)%7;
            let html="<span></span>".repeat(spaces);
            for(let day=first;day.slice(0,7)===month;day=addDays(day,1)) {
                const entries=dates.get(day)||[],count=new Set(entries.map(r=>Number(r.staff_id))).size;
                const flag=entries.some(booked)?"booked":entries.some(pending)?"pending":"";
                html+=`<button type="button" data-command="calDay" data-date="${day}" class="${flag}"
                    tabindex="${c.day===day?0:-1}" aria-pressed="${c.day===day}" aria-label="${day}, ${count} ${count===1?"employee":"employees"}">
                    ${Number(day.slice(8))}${count?`<b>${count}</b>`:""}</button>`;
            }
            return `<div class="wf-month"><h4>${esc(monthTitle(month))}</h4><div class="wf-dates">
                ${["Mo","Tu","We","Th","Fr","Sa","Su"].map(x=>`<small>${x}</small>`).join("")}${html}</div></div>`;
        }).join("");
        const records=(dates.get(c.day)||[]).map(r=>`<li><b>${esc(r.staff_name)}</b> · ${esc(r.paycode)}
            <small>${esc(kitchen(r.brand_id).name)} · ${esc(r.status.replaceAll("_"," "))} · ${r.starts_on} – ${r.ends_on}</small></li>`).join("");
        return wrap(`<div class="wf-calendar-body"><div class="wf-months">${months}</div>
            <div class="wf-day-absences" aria-live="polite"><h4>${esc(labelDay(c.day))}</h4>
            <ul class="wf-record-list">${records||"<li>No matching requests.</li>"}</ul></div></div>
            <p class="hint">Day counts show distinct employees. Blue indicates booked leave and amber indicates pending requests. Use arrow keys to move between dates.</p>`);
    }
    function updateCalendar(focus=false) {
        if(!$("wfAbsences"))return;
        $("wfAbsences").outerHTML=renderAbsence();
        if(focus)$("wfAbsences").querySelector('[data-command="calDay"][aria-pressed="true"]')?.focus();
    }
    function changeCalendar(day,centre=false,focus=false) {
        if(!calendar||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day<"1001-01-01"||day>"9998-12-31")return;
        const month=day.slice(0,7);
        if(centre||month<monthStep(calendar.month,-1)||month>monthStep(calendar.month,1)) {
            calendar={month,day,status:calendar.status,rows:null,error:"",loading:false,focus};
        } else calendar.day=day;
        updateCalendar(focus);
    }
    root.addEventListener("keydown",event=>{
        const date=event.target.closest('[data-command="calDay"]')?.dataset.date;
        if(!date)return;
        const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[event.key];
        if(!delta)return;
        event.preventDefault();
        changeCalendar(addDays(date,delta),false,true);
    });
    const coverageView={day:"",brand:"0",job:"0",step:"60",target:true,scheduled:true};
    function coverageChart() {
        const v=coverageView,week=state.datasets[0].week;
        if(!v.day||monday(v.day)!==week)v.day=week;
        if(v.brand!=="0"&&!dataset(v.brand))v.brand="0";
        const slots=coverageSlots(v.day,Number(v.step),Number(v.brand),Number(v.job));
        const highest=Math.max(1,...slots.map(s=>Math.max(v.target?s.required||0:0,v.scheduled?s.minimum:0)));
        const peak=Math.max(...slots.map(s=>s.gap));
        const targeted=slots.some(s=>s.required!==null);
        const select=(key,title,options)=>`<label>${title}<select data-chart="${key}">${options.map(([id,name])=>
            `<option value="${esc(id)}" ${String(id)===v[key]?"selected":""}>${esc(name)}</option>`).join("")}</select></label>`;
        const keys=[["target","Demand"],["scheduled","Scheduled"]];
        const bars=slots.map((slot,i)=>{
            const label=slot.label+(slots.length*Number(v.step)!==1440?" UTC"+offset(utcString(slot.start)):"");
            const detail=`${label} · Demand ${slot.required??"—"} · Scheduled ${slot.minimum} · Gap ${slot.required===null?"—":slot.gap}`;
            return `<div class="wf-bar-pair" role="img" aria-label="${esc(detail)}" title="${esc(detail)}">
                ${v.target&&slot.required!==null?`<i class="wf-target" style="height:${100*slot.required/highest}%"></i>`:""}
                ${v.scheduled?`<i class="wf-assigned" style="height:${100*slot.minimum/highest}%"></i>`:""}
                ${slot.gap?`<b>${slot.gap}</b>`:""}
                <span>${i*Number(v.step)%60?"":slot.label}</span></div>`;
        }).join("");
        const positions=slots.filter(s=>s.gap>0);
        return `<section id="wfCoverageChart" aria-label="Coverage chart">
            <div class="wf-panel-controls">
            ${select("day","Day",Array.from({length:7},(_,i)=>[addDays(week,i),labelDay(addDays(week,i))]))}
            ${select("brand","Location",[["0","All loaded"],...state.datasets.map(d=>[d.brand_id,kitchen(d.brand_id).name])])}
            ${select("job","Job",[["0","All jobs"],...state.boot.roles.map(r=>[r.id,r.name])])}
            ${select("step","Interval",[["60","1 hour"],["15","15 minutes"]])}
            ${keys.map(([k,title])=>`<label class="wf-chart-key"><input type="checkbox" data-chart="${k}" ${v[k]?"checked":""}
                ${v[k]&&(!v.target||!v.scheduled)?"disabled":""}><i class="${k==="target"?"wf-target":"wf-assigned"}"></i>${title}</label>`).join("")}
            </div>
            <div class="wf-chart-summary"><strong>${!targeted?"No demand targets for this selection":peak?`Largest gap · ${peak} ${peak===1?"person":"people"}`:"Demand covered"}</strong>
                <span>Peak demand and minimum staff per interval · ${state.snapshot==="posted"?"Posted shifts":"Working draft"}</span></div>
            <div class="wf-bars-scroll"><div class="wf-bars" style="--bar-width:${v.step==="60"?37:18}px"><span class="wf-axis">${highest}<span>0</span></span>${bars}</div></div>
            ${positions.length?`<details class="wf-gaps"><summary>View ${positions.length} intervals with a shortfall</summary>
                <table class="wf-list"><thead><tr><th>Time</th><th>Peak demand</th><th>Min. staff</th><th>Largest gap</th></tr></thead>
                <tbody>${positions.map(s=>`<tr><td>${s.label} UTC${offset(utcString(s.start))}</td><td>${s.required}</td><td>${s.minimum}</td><td>${s.gap}</td></tr>`).join("")}</tbody></table></details>`:""}
            </section>`;
    }
    function renderCoverage() {
        let out = coverageChart() +
            '<div class="wf-controls"><button class="btn small" data-command="demand">Add staffing demand</button><button class="btn small ghost" data-command="rules">Configure warnings</button></div><p class="hint">Coverage counts assigned work at the minimum staffing point in each demand interval. Open shifts, breaks and pay codes do not count. Transfers count at their destination when visible in the loaded schedules.</p>';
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
                                    working(g) &&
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
    function localHours(day) {
        const start=localMidnight(day),end=localMidnight(addDays(day,1)),slots=[];
        for(let t=start;t<end;t+=3600000) {
            const utc=utcString(t);
            slots.push({t,label:time(utc),offset:offset(utc)});
        }
        return slots;
    }
    function forecastInputs(d,form) {
        const cfg=optionsFor(d.brand_id),wrap=$("wfForecastDetail"),day=form.elements.day.value;
        if(!day||monday(day)!==d.week){wrap.innerHTML="";return;}
        const weekday=new Date(day+"T12:00Z").getUTCDay();
        const records=(d.sales_history||[]).filter(r=>new Date(r.day+"T12:00Z").getUTCDay()===weekday&&r.day<day&&Number(r.actual_sales)>0);
        const estimate=records.length<2?null:records.reduce((n,r)=>n+Number(r.actual_sales),0)/records.length;
        const hours=localHours(day),saved=cfg.hourly?.[day];
        wrap.innerHTML=`<section class="wf-estimate">
            <strong>Same weekday estimate</strong>
            ${estimate===null?"<p>Needs two completed matching weekdays with recorded sales above zero in the previous eight weeks.</p>":
              `<p>${money(estimate)} average across ${records.length} matching weekdays with positive actual sales.</p>
              <details><summary>Included dates</summary>${records.map(r=>`<p>${esc(r.day)} · ${money(Number(r.actual_sales))}</p>`).join("")}</details>
              <button type="button" id="wfUseEstimate" class="btn ghost small">Use estimate</button>`}
        </section>${cfg.installed?`<label><input id="wfUseHours" type="checkbox" ${saved?"checked":""}> Forecast sales by hour</label>
            <p id="wfClearHours" hidden>Saving will remove the existing hourly breakdown for this day.</p>
            <fieldset id="wfSalesHours"><p>Enter each hour or spread the total over opening hours. The daily forecast follows the sum.</p>
            <button type="button" class="btn small ghost" id="wfSpreadSales">Spread total over opening hours</button>
            <div class="wf-hour-fields">${hours.map((h,i)=>`<label>${h.label}${hours.length!==24?" UTC"+h.offset:""}
            <input type="number" name="hourly_amount" step="0.01" min="0" max="999999" value="${Number(saved?.[i]||0).toFixed(2)}" required></label>`).join("")}</div>
            <output id="wfHoursTotal"></output></fieldset>`:""}`;
        const total=form.elements.forecast_sales;
        total.readOnly=false;
        if(estimate!==null)$("wfUseEstimate").onclick=()=>{
            total.value=estimate.toFixed(2);
            $("dialogError").textContent="";
        };
        if(!cfg.installed)return;
        const inputs=[...wrap.querySelectorAll("[name=hourly_amount]")];
        const sum=()=>{
            const n=inputs.reduce((n,el)=>n+Math.round(Number(el.value)*100),0)/100;
            total.value=n.toFixed(2);
            $("wfHoursTotal").textContent=`Daily total · ${money(n)}`;
            $("dialogError").textContent="";
        };
        const toggle=()=>{
            const checked=$("wfUseHours").checked;
            $("wfSalesHours").disabled=$("wfSalesHours").hidden=!checked;
            $("wfClearHours").hidden=checked||!saved;
            if($("wfUseEstimate"))$("wfUseEstimate").disabled=checked;
            total.readOnly=checked;
            if(checked)$("wfHoursTotal").textContent="Edit a slot or distribute the total before saving.";
            if(checked&&saved)sum();
        };
        $("wfUseHours").onchange=toggle;
        $("wfSalesHours").oninput=sum;
        $("wfSpreadSales").onclick=()=>{
            const open=form.elements.opens_at.value,close=form.elements.closes_at.value;
            if(!open||!close) {
                $("dialogError").textContent="Enter opening and closing times first. Equal times mean 24 hours.";
                return;
            }
            const minutes=s=>Number(s.slice(0,2))*60+Number(s.slice(3,5));
            const a=minutes(open),b=minutes(close);
            const weights=hours.map(h=>{
                const start=minutes(h.label);
                const overlap=(x,y)=>Math.max(0,Math.min(y,start+60)-Math.max(x,start));
                return a===b?60:a<b?overlap(a,b):overlap(0,b)+overlap(a,1440);
            });
            const sumMinutes=weights.reduce((n,w)=>n+w,0);
            if(!sumMinutes){$("dialogError").textContent="No opening time on this local day.";return;}
            const pence=Math.round(Number(total.value)*100);
            let minutesSoFar=0,allocated=0;
            inputs.forEach((input,i)=>{
                minutesSoFar+=weights[i];
                const cumulative=Math.round(pence*minutesSoFar/sumMinutes);
                input.value=((cumulative-allocated)/100).toFixed(2);
                allocated=cumulative;
            });
            sum();
        };
        toggle();
    }
    function salesBands(day) {
        const hours=localHours(day);
        const source=state.datasets.map(d=>d.catalogue?.hourly?.[day]).filter(series=>series?.length===hours.length);
        const amounts=hours.map((h,i)=>source.reduce((n,series)=>n+Number(series[i]),0));
        const high=Math.max(...amounts),low=Math.min(...amounts);
        const peaks=amounts.map(s=>s===high&&high>low&&high>0);
        const groups=source.length===state.datasets.length?"":` · ${source.length}/${state.datasets.length} kitchens`;
        const total=state.datasets.reduce((n,d)=>n+Number(d.forecasts.find(f=>f.day===day)?.forecast_sales||0),0);
        const hasDaily=state.datasets.some(d=>d.forecasts.some(f=>f.day===day));
        const row=(label,values)=>`<tr class="wf-sales-row"><th scope="row">${label}</th>${state.columns.map(()=>"<td></td>").join("")}
            <td><div class="wf-sales-track">${values}</div></td></tr>`;
        const cells=peak=>hours.map((h,i)=>{
            const value=source.length?money(amounts[i]):"No breakdown";
            return `<span class="${peaks[i]&&state.show.peaks?"is-peak":""}" title="${h.label} UTC${h.offset} · ${esc(value)}">${peak?(peaks[i]?"Peak":""):source.length?amounts[i].toFixed(2):"–"}</span>`;
        }).join("");
        let rows="",bands="";
        if(state.show.peaks&&source.length) {
            rows+=row("Peak hours"+groups,cells(true));
            const a=localMidnight(day),b=localMidnight(addDays(day,1));
            bands=hours.map((h,i)=>peaks[i]?`<i aria-hidden="true" class="wf-peak-band" style="left:${100*(h.t-a)/(b-a)}%;width:${100*Math.min(3600000,b-h.t)/(b-a)}%"></i>`:"").join("");
        }
        if(state.show.sales)rows+=row(`Forecasted sales${hasDaily?" · "+money(total):""}${source.length?groups:""}`,
            source.length?cells(false):'<span class="wf-no-sales">No hourly breakdown entered</span>');
        return {rows,bands};
    }
    function updateClock() {
        const line=root.querySelector(".wf-clock-line");
        if(!line)return;
        const day=line.closest("[data-cell-date]").dataset.cellDate;
        const a=localMidnight(day),b=localMidnight(addDays(day,1)),t=+new Date();
        root.querySelectorAll(".wf-clock-line").forEach(el=>{
            el.hidden=t<a||t>=b;
            el.style.left=`${100*(t-a)/(b-a)}%`;
        });
    }

    function renderForecast() {
        let out =
            '<button class="btn small" data-command="forecast">Enter daily figures</button><p class="hint">Enter daily figures or use a same-weekday sales estimate. Actual hours are clipped to each local day from recorded clock-ins. Open clock-ins count up to now. Basic wage estimates exclude breaks not recorded in timecards, premiums, tax and employer costs.</p>';
        for (const d of state.datasets) {
            out += `<div class="wf-card"><h3>${esc(kitchen(d.brand_id).name)}</h3><div class="wf-grid-wrap"><table class="wf-list"><thead><tr><th>Day / opening</th><th>Sales forecast / actual</th><th>Hours budget / forecast</th><th>Staffed / paid / worked hours</th><th>Budget / scheduled / worked cost</th></tr></thead><tbody>`;
            for (let i = 0; i < 7; i++) {
                const day = addDays(d.week, i),
                    f = d.forecasts.find((f) => f.day === day) || {},
                    a = localMidnight(day),
                    b = localMidnight(addDays(day, 1));
                let staffed = 0, paid = 0,
                    worked = 0,
                    cost = 0,
                    workedCost = 0;
                for (const s of (state.snapshot === "posted" ? d.published : d.shifts))
                    for (const g of s.segments)
                        if (s.staff_id && compensated(g)) {
                            const minutes =
                                Math.max(
                                    0,
                                    Math.min(b, +instant(g.end)) -
                                        Math.max(a, +instant(g.start)),
                                ) / 60000;
                            paid += minutes;
                            if(working(g))staffed += minutes;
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
                out += `<tr><td>${esc(labelDay(day))}<br><small>${f.opens_at ? esc(f.opens_at.slice(0, 5) + "–" + (f.closes_at || "").slice(0, 5)) : "Hours not entered"}</small></td><td>${money(f.forecast_sales)} / ${money(f.actual_sales)}</td><td>${Number(f.budget_hours || 0).toFixed(1)} / ${Number(f.forecast_hours || 0).toFixed(1)}</td><td>${hours(staffed)} / ${hours(paid)} / ${hours(worked)}</td><td>${money(f.budget_cost)} / ${money(cost)} / ${money(workedCost)}</td></tr>`;
            }
            out += "</tbody></table></div></div>";
        }
        return out;
    }
    function recordPanel(type,rows,columns) {
        const audit=type==="audit";
        const options=[...new Set(rows.map(r=>r.category))].sort();
        const kitchens=state.datasets.map(d=>[d.brand_id,kitchen(d.brand_id).name]);
        const select=(name,title,opts)=>`<label>${title}<select data-log-filter="${name}"><option value="">All</option>
            ${opts.map(([k,l])=>`<option value="${esc(k)}">${esc(l)}</option>`).join("")}</select></label>`;
        return `<section class="wf-log-panel wf-card" data-log="${type}">
          <div class="wf-panel-controls">
            <label>Search<input type="search" data-log-filter="query" placeholder="${audit?"Employee, editor or change":"Employee, shift or rule"}"></label>
            ${select("brand","Location",kitchens)}
            ${select("category",audit?"Event":"Severity",options.map(o=>[o,o]))}
            <label>${audit?"Edited on":"Shift date"}<input type="date" data-log-filter="day"></label>
            <button type="button" data-command="clearLog">Reset</button>
            <button type="button" data-command="refresh">Refresh</button>
          </div>
          <div class="wf-log-meta"><strong role="status" data-match-count>${rows.length} of ${rows.length}</strong>
            <span>${audit?"Latest 100 events per kitchen · all weeks":"Last saved draft · weekly warnings have no shift date"}</span>
            <details><summary>Columns</summary>${columns.map((c,i)=>`<label><input type="checkbox" data-field-index="${i}" checked>${esc(c)}</label>`).join("")}</details>
          </div>
          <div class="wf-log-results"><table class="wf-list"><thead><tr>${columns.map(c=>`<th scope="col">${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>${rows.map(r=>`<tr data-brand="${Number(r.brand)}" data-day="${esc(r.day)}" data-category="${esc(r.category)}">
                ${r.cells.map(cell=>`<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table>
            <p data-no-match ${rows.length?"hidden":""}>${audit?"No matching audit events.":"No matching warnings."}</p></div>
        </section>`;
    }
    function filterLog(panel) {
        const read=name=>panel.querySelector(`[data-log-filter="${name}"]`).value;
        const query=read("query").trim().toLowerCase();
        const rows=panel.querySelectorAll("tbody tr");
        let found=0;
        for(const row of rows) {
            row.hidden=["day","brand","category"].some(k=>read(k)&&row.dataset[k]!==read(k))||
                !!query&&!row.textContent.toLowerCase().includes(query);
            if(!row.hidden)found++;
        }
        panel.querySelector("[data-match-count]").textContent=`${found} of ${rows.length}`;
        panel.querySelector("[data-no-match]").hidden=found>0;
        const toggles=[...panel.querySelectorAll("[data-field-index]")];
        const visible=toggles.filter(el=>el.checked).length;
        for(const toggle of toggles) {
            toggle.disabled=visible===1&&toggle.checked;
            const index=Number(toggle.dataset.fieldIndex)+1;
            panel.querySelectorAll(`tr>:nth-child(${index})`).forEach(cell=>cell.hidden=!toggle.checked);
        }
    }
    function renderRules() {
        const rows=[];
        for(const d of state.originals) {
            const shifts=new Map(d.shifts.map(s=>[Number(s.id),s]));
            for(const v of d.violations) {
                const s=shifts.get(Number(v.shift_id));
                const person=s?.staff_name||d.staff.find(p=>Number(p.id)===Number(v.staff_id))?.name||(s?"Open shift":"—");
                const date=s?local(s.starts_at).slice(0,10):"";
                const severity=v.severity||"warning";
                rows.push({brand:d.brand_id,day:date,category:severity,cells:[
                    `<span class="wf-severity">${esc(severity)}</span>`,esc(person),esc(kitchen(d.brand_id).name),
                    s?`<button type="button" class="wf-text-button" data-command="focusDay" data-date="${date}">${date} · ${time(s.starts_at)} · #${Number(s.id)}</button>`:"Whole week",
                    esc(v.message),
                ]});
            }
        }
        return recordPanel("rules",rows,["Severity","Employee","Location","Shift","Description"]);
    }
    function auditValue(value) {
        if(typeof value==="string") {
            try {value=JSON.parse(value);} catch {return value;}
        }
        if(value&&typeof value.segments==="string") {
            try {value={...value,segments:JSON.parse(value.segments)};} catch { /* Keep original historic record. */ }
        }
        return value;
    }
    function renderAudit() {
        const rows=[];
        for(const d of state.datasets) {
            const people=new Map(d.staff.map(p=>[Number(p.id),p.name]));
            for(const a of d.audit) {
                const before=auditValue(a.before_data),after=auditValue(a.after_data);
                const who=[...new Set([before,after].map(record=>record?.staff_id).filter(Boolean).map(id=>people.get(Number(id))||`ID ${Number(id)}`))];
                const when=local(a.created_at);
                const category=a.action.replaceAll("_"," ");
                const timeRange=r=>r?.starts_at&&r?.ends_at?`${local(r.starts_at).replace("T"," ")} – ${local(r.ends_at).replace("T"," ")}`:"";
                const times=[...new Set([timeRange(before),timeRange(after)].filter(Boolean))];
                rows.push({id:Number(a.id),brand:d.brand_id,day:when.slice(0,10),category,cells:[
                    esc(when.replace("T"," ")),esc(a.actor||"Former account"),esc(kitchen(d.brand_id).name),
                    esc(who.join(" → ")||"—"),esc(category)+(a.entity_id?" #"+Number(a.entity_id):""),
                    esc(times.join(" → ")||"—"),
                    `<details><summary>Before / after</summary><pre>${esc(JSON.stringify({before,after},null,2))}</pre></details>`,
                ]});
            }
        }
        rows.sort((a,b)=>b.id-a.id);
        return recordPanel("audit",rows,["Edited","Manager","Location","Employee","Event","Shift or interval","Changes"]);
    }
    root.addEventListener("input",e=>{
        if(e.target.matches("[data-log-filter],[data-field-index]"))filterLog(e.target.closest(".wf-log-panel"));
    });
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
                if(f===$("wfForm")&&$("wfDialog").open)$("dialogError").textContent = err.message;
            } finally {
                b.disabled = false;
                b.removeAttribute("data-saving");
            }
        };
        if(!$("wfDialog").open)$("wfDialog").showModal();
        $("wfDialog").scrollTop=0;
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
    const spanText = ms => {
        const n=Math.round(ms/60000);
        return `${String(Math.floor(n/60)).padStart(2,"0")}:${String(n%60).padStart(2,"0")}`;
    };
    function readSegments(form) {
        return [...form.querySelectorAll(".wf-segment")].map(el=>
            Object.fromEntries([...el.querySelectorAll("input[name],select[name]")].map(i=>[i.name,i.value])));
    }
    function updateTimeline() {
        const panel=$("wfSpan");
        if(!panel) return;
        const rows=[...$("segments").children];
        for(const row of rows) {
            const transfer=row.querySelector("[name=type]").value==="transfer";
            row.querySelectorAll(".wf-destination").forEach(label=>label.hidden=!transfer);
            row.querySelector("[data-command=removeSegment]").disabled=rows.length===1;
            const type=row.querySelector("[name=type]").value;
            row.querySelector(".wf-break-box").hidden=!working({type});
            row.querySelector(".wf-code-field").hidden=type!=="paycode";
            const profile=row.querySelector(".wf-profile-field");
            if(profile)profile.hidden=!working({type});
        }
        const save=$("wfForm").querySelector("[type=submit]");
        save.textContent=$("wfForm").elements.template_name.value.trim()?"Save template only":"Apply to draft";
        try {
            const segs=readSegments($("wfForm")).map(g=>({...g,a:+instant(wallInstant(g.start_local,g.start_offset)),b:+instant(wallInstant(g.end_local,g.end_offset))}));
            if(!segs.length||segs.some((s,i)=>s.b<=s.a||i>0&&s.a!==segs[i-1].b))throw new Error("Check segment times. Each segment must start where the previous one ends.");
            const cfg=optionsFor(Number($("wfDialogBody").dataset.brand));
            for(const g of segs) {
                if(g.type==="paycode") {
                    const c=cfg.codes.find(c=>Number(c.id)===Number(g.code_id));
                    if(!c)throw new Error("Choose a pay code for the segment.");
                    g.paid=Number(c.paid);
                }
            }
            const span=segs.at(-1).b-segs[0].a,paid=segs.reduce((total,s)=>total+(compensated(s)?s.b-s.a:0),0);
            const breaks=segs.reduce((total,s)=>total+(s.type==="break"?s.b-s.a:0),0);
            if(span>86400000||breaks===span)throw new Error("Include work or a pay code and stay within 24 hours.");
            panel.innerHTML=`<strong>${segs[0].start_local.slice(11)}–${segs.at(-1).end_local.slice(11)}${segs[0].start_local.slice(0,10)!==segs.at(-1).end_local.slice(0,10)?" +1":""} [${spanText(span)}]</strong><span>Paid ${spanText(paid)} · Break ${spanText(breaks)}</span><div class="wf-span-track" data-minutes="${span/60000}">${segs.map(s=>`<i class="${s.type}" style="width:${100*(s.b-s.a)/span}%" title="${s.type} ${spanText(s.b-s.a)}"></i>`).join("")}${timelineHandles(segs,span)}</div>
                ${segs.length>1?'<small class="wf-boundary-hint">Drag a boundary in five-minute steps. Arrow keys adjust one minute.</small>':""}`;
            rows.forEach((row,i)=>row.querySelector(".wf-segment-length").textContent=spanText(segs[i].b-segs[i].a));
        }catch(err){
            panel.textContent=err.message;
            rows.forEach(row=>row.querySelector(".wf-segment-length").textContent="");
        }
    }
    // An internal boundary writes both sides together, preserving each segment's other fields.
    function timelineHandles(segments,span) {
        const start=segments[0].a;
        return segments.slice(1).map((s,index)=>{
            const previous=segments[index];
            const minute=t=>(t-start)/60000;
            const label=`${previous.type} to ${s.type} · ${s.start_local.replace("T"," ")} UTC${offset(utcString(s.a))}`;
            return `<button type="button" class="wf-boundary" role="slider" data-boundary="${index}"
                style="left:${100*(s.a-start)/span}%" title="${esc(label)}" aria-label="Boundary ${index+1}, ${esc(previous.type)} to ${esc(s.type)}"
                aria-valuemin="${minute(previous.a)+1}" aria-valuemax="${minute(s.b)-1}" aria-valuenow="${minute(s.a)}"
                aria-valuetext="${esc(label)}" data-start="${start}"></button>`;
        }).join("");
    }
    function installTimeline(panel) {
        const handle=i=>panel.querySelector(`[data-boundary="${i}"]`);
        const move=(i,minute)=>{
            const button=handle(i);
            if(!button)return;
            const min=Number(button.getAttribute("aria-valuemin")),max=Number(button.getAttribute("aria-valuemax"));
            const value=Math.max(min,Math.min(max,minute));
            const stamp=utcString(Number(button.dataset.start)+value*60000);
            const rows=$("segments").children;
            for(const [row,key] of [[rows[i],"end"],[rows[i+1],"start"]]) {
                row.querySelector(`[name="${key}_local"]`).value=local(stamp);
                row.querySelector(`[name="${key}_offset"]`).value=offset(stamp);
                delete row.dataset.autoDay;
            }
            updateTimeline();
            const current=handle(i);
            if(current) {
                current.focus({preventScroll:true});
                panel.querySelector(".wf-boundary-hint").textContent=current.getAttribute("aria-valuetext");
            }
        };
        panel.addEventListener("keydown",event=>{
            const button=event.target.closest("[data-boundary]");
            if(!button)return;
            const delta={ArrowRight:1,ArrowLeft:-1,ArrowUp:1,ArrowDown:-1}[event.key];
            if(!delta&&event.key!=="Home"&&event.key!=="End")return;
            event.preventDefault();
            const minute=Number(button.getAttribute("aria-valuenow"));
            move(Number(button.dataset.boundary),delta?minute+delta*(event.shiftKey?15:1):event.key==="Home"?-Infinity:Infinity);
        });
        let drag;
        panel.addEventListener("pointerdown",event=>{
            const button=event.target.closest("[data-boundary]");
            if(!button||event.button!==0||drag)return;
            event.preventDefault();
            const bar=button.parentElement;
            drag={id:event.pointerId,i:Number(button.dataset.boundary),start:event.clientX,
                minutes:Number(button.getAttribute("aria-valuenow")),ratio:Number(bar.dataset.minutes)/bar.getBoundingClientRect().width};
            panel.setPointerCapture(event.pointerId);
        });
        panel.addEventListener("pointermove",event=>{
            if(!drag||drag.id!==event.pointerId)return;
            const step=event.shiftKey?1:5;
            const minute=drag.minutes+step*Math.round((event.clientX-drag.start)*drag.ratio/step);
            const button=handle(drag.i);
            if(button&&Number(button.getAttribute("aria-valuenow"))!==minute)move(drag.i,minute);
        });
        panel.addEventListener("pointercancel",event=>{
            if(drag?.id===event.pointerId)move(drag.i,drag.minutes);
            drag=null;
        });
        panel.addEventListener("lostpointercapture",()=>{drag=null;});
    }
    function splitForBreak(b) {
        const row=b.closest(".wf-segment"),source=readSegments(row.parentElement)[[...row.parentElement.children].indexOf(row)];
        const a=+instant(wallInstant(source.start_local,source.start_offset)),z=+instant(wallInstant(source.end_local,source.end_offset));
        const length=Number(row.querySelector(".wf-break-min").value);
        const when=row.querySelector(".wf-break-time").value;
        if(!when || !Number.isInteger(length)||length<1||length>1440)throw new Error("Choose the break start and length in minutes.");
        let day=source.start_local.slice(0,10);
        if(when<source.start_local.slice(11)&&day!==source.end_local.slice(0,10))day=addDays(day,1);
        const start=wallInstant(day+"T"+when),t=+instant(start),u=t+length*60000;
        if(!(a<t&&t<u&&u<z))throw new Error("The break must fit inside the selected work segment.");
        if($("segments").children.length>18)throw new Error("This would exceed the 20-segment limit.");
        const end=new Date(u).toISOString().slice(0,19).replace("T"," ");
        row.outerHTML=[
            {...source,end_local:local(start),end_offset:offset(start)},
            {...source,type:"break",start_local:local(start),start_offset:offset(start),end_local:local(end),end_offset:offset(end)},
            {...source,start_local:local(end),start_offset:offset(end)}
        ].map(g=>segmentHTML(g)).join("");
        updateTimeline();
    }
    function shiftEditorChange(e) {
        if(!$("wfSpan"))return;
        const row=e.target.closest(".wf-segment");
        if(row&&["start_local","end_local"].includes(e.target.name)) {
            row.querySelector(`[name=${e.target.name.replace("_local","_offset")}]`).value="";
            const start=row.querySelector("[name=start_local]").value,end=row.querySelector("[name=end_local]");
            if(start&&end.value&&[start.slice(0,10),addDays(start.slice(0,10),1)].includes(end.value.slice(0,10))) {
                const time=end.value.slice(11),day=start.slice(0,10);
                const next=time<start.slice(11) && !row.querySelector("[name=end_offset]").value;
                if(next||row.dataset.autoDay==="1") {
                    end.value=(next?addDays(day,1):day)+"T"+time;
                    row.dataset.autoDay=next?"1":"0";
                }
            }
        }
        updateTimeline();
    }
    function optionsFor(brand) {
        return dataset(brand)?.catalogue || {installed:false, codes:[], profiles:[], holders:[], hourly:{}};
    }
    const working = g => g.type==="regular" || g.type==="transfer";
    const compensated = g => working(g) || (g.type==="paycode" && Boolean(Number(g.paid)));
    const metadata = g => ({
        tag:String(g.tag||"").trim(),
        profile_id:working(g) ? Number(g.profile_id)||0 : 0,
        code_id:g.type==="paycode" ? Number(g.code_id)||0 : 0,
    });
    function enrichSegment(brand,staff,g) {
        const cfg=optionsFor(brand);
        if(g.type==="paycode") {
            if(!staff)throw new Error("Choose an employee for the pay code.");
            const code=cfg.codes.find(c=>Number(c.id)===g.code_id);
            if(!code)throw new Error("Select a configured pay code for this kitchen.");
            Object.assign(g,{paid:Boolean(Number(code.paid)),code_name:code.name,short_name:code.short_name});
        }
        if(g.profile_id) {
            const profile=cfg.profiles.find(c=>Number(c.id)===g.profile_id);
            if(!profile)throw new Error("Select a profile for this kitchen.");
            g.profile_name=profile.name;
            const a=local(g.start).slice(0,10),b=local(utcString(+instant(g.end)-60000)).slice(0,10);
            if(staff&&!cfg.holders.some(h=>Number(h.profile_id)===g.profile_id&&Number(h.staff_id)===Number(staff)&&Number(h.active)&&h.valid_from<=a&&(!h.valid_until||h.valid_until>=b)))
                throw new Error(`A valid ${profile.name} profile is required from ${a} through ${b}.`);
        }
        return g;
    }
    function codeOptions(cfg,id=0) {
        return '<option value="">Choose a pay code</option>'+cfg.codes.map(c=>
            `<option value="${Number(c.id)}" ${Number(c.id)===Number(id)?"selected":""}>${esc(c.short_name)} · ${esc(c.name)} (${Number(c.paid)?"paid":"unpaid"})</option>`).join("");
    }
    function profileOptions(cfg,id=0) {
        return '<option value="0">No profile required</option>'+cfg.profiles.map(p=>
            `<option value="${Number(p.id)}" ${Number(p.id)===Number(id)?"selected":""}>${esc(p.name)}</option>`).join("");
    }
    function catalogueDialog(brand) {
        const cfg=optionsFor(brand),d=dataset(brand);
        if(!cfg.installed)throw new Error("An owner needs to run Database update to enable the catalogue.");
        const owner=state.boot.role==="owner";
        const list=cfg.codes.map(c=>`<li><b>${esc(c.short_name)}</b> · ${esc(c.name)} · ${Number(c.paid)?"Paid":"Unpaid"}</li>`).join("");
        const held=cfg.holders.filter(h=>Number(h.active)).map(h=>{
            const employee=d.staff.find(s=>Number(s.id)===Number(h.staff_id));
            const profile=cfg.profiles.find(p=>Number(p.id)===Number(h.profile_id));
            return employee&&profile?`<li><b>${esc(employee.name)}</b> · ${esc(profile.name)}<small>${esc(h.valid_from)} – ${esc(h.valid_until||"No expiry")}</small></li>`:"";
        }).join("");
        const setup=owner?`<h3>Manage catalogue</h3><label>Action<select name="action">
            <option value="add_pay_code">Add pay code</option><option value="add_profile">Add skill or certification profile</option>
            ${cfg.profiles.length?'<option value="set_staff_profile">Assign, renew or deactivate a profile</option>':""}</select></label>
            <fieldset data-setup="add_pay_code"><label>Short code<input name="short_name" maxlength="16" required></label>
                <label>Pay code name<input name="name" maxlength="80" required></label><label>Time credit<select name="paid" required><option value="">Choose</option><option value="1">Paid</option><option value="0">Unpaid</option></select></label>
                <p>Pay codes record non-working time. Paid time contributes to estimated basic wages. No payroll instructions are sent.</p></fieldset>
            <fieldset data-setup="add_profile"><label>Profile name<input name="name" maxlength="100" required></label></fieldset>
            <fieldset data-setup="set_staff_profile"><label>Employee${staffSelect(d,0,"Choose employee")}</label><label>Profile<select name="profile_id">${profileOptions(cfg)}</select></label>
                <label>Valid from<input type="date" name="valid_from" required></label><label>Valid through, inclusive<input type="date" name="valid_until"></label>
                <label>Status<select name="active"><option value="1">Active</option><option value="0">Inactive</option></select></label><input type="hidden" name="revision" value="0">
                <p>Inactive and expired profiles block future saves and posting of affected assignments. Existing postings stay unchanged.</p></fieldset>`:"";
        dialog("Pay codes & qualifications · "+kitchen(brand).name,
            `${setup}<h3>Pay codes</h3><ul class="wf-record-list">${list||"<li>No codes configured.</li>"}</ul>
             <h3>Profiles</h3><p>${cfg.profiles.map(p=>esc(p.name)).join(" · ")||"No profiles configured."}</p>
             <h3>Active records</h3><ul class="wf-record-list">${held||"<li>No assignments.</li>"}</ul>`,
            f=>owner?mutate(brand,Object.fromEntries(f)):$("wfDialog").close());
        const form=$("wfForm");
        form.querySelector("[type=submit]").textContent=owner?"Save catalogue entry":"Done";
        if(!owner)return;
        const refresh=()=>{
            for(const fs of form.querySelectorAll("[data-setup]"))fs.disabled=fs.hidden=fs.dataset.setup!==form.elements.action.value;
            const el=form.elements;
            const h=cfg.holders.find(h=>Number(h.staff_id)===Number(el.staff_id.value)&&Number(h.profile_id)===Number(el.profile_id.value));
            el.valid_from.value=h?.valid_from||localDateToday();
            el.valid_until.value=h?.valid_until||"";
            el.active.value=String(h?.active??1);
            el.revision.value=String(h?.revision||0);
        };
        form.addEventListener("change",e=>{if(["action","staff_id","profile_id"].includes(e.target.name))refresh();});
        refresh();
    }
    const utcString = t => new Date(t).toISOString().slice(0,19).replace("T"," ");
    function sliceSegment(g,start,end) {
        const a=utcString(start),b=utcString(end);
        return {...g,start_local:local(a),end_local:local(b),start_offset:offset(a),end_offset:offset(b)};
    }
    function payCodeEditor(brand,cell={},id=0) {
        const d=dataset(brand),cfg=optionsFor(brand);
        if(!cfg.codes.length)throw new Error("Ask an owner to add a pay code under Tools → Pay codes & qualifications.");
        const original=d.shifts.find(s=>Number(s.id)===id);
        const day=original?local(original.starts_at).slice(0,10):cell.date||(state.mode==="day"&&state.day)||d.week;
        const target=Number(original?.staff_id||cell.staff||0);
        const fields=original?`<p>${esc(original.staff_name)} · ${esc(day)} · ${time(original.starts_at)}–${time(original.ends_at)}</p>
            <label>Override shift<select name="mode"><option value="full">Whole shift</option><option value="half">Half schedule day · first half of working time</option><option value="partial">Partial shift · specify amount</option></select></label>
            <label><input type="checkbox" name="cover" checked> Create open shift for the replaced work</label>`:
            `<label>Employee${staffSelect(d,target,"Choose employee")}</label>
            <label>Repeat for consecutive days<input name="repeat" type="number" min="1" max="7" value="1" required></label>`;
        dialog(original?"Override shift with pay code":"Add pay code",
            `<p>${esc(kitchen(brand).name)} · Non-working time</p><label>Pay code<select name="code" required>${codeOptions(cfg)}</select></label>${fields}
            <fieldset id="wfCodeRange"><label>Start<input name="start" type="datetime-local" value="${original?local(original.starts_at):day+"T09:00"}" required>${offsetSelect("start_offset",original?offset(original.starts_at):"")}</label>
            <label>Amount in minutes<input name="minutes" type="number" min="1" max="1440" value="60" required></label></fieldset>
            <label>Comment<textarea name="note" maxlength="1000"></textarea></label>
            <p>Breaks stay unpaid. Coded time does not provide staffing coverage. Review the proposed changes before applying.</p>`,f=>{
            const code=cfg.codes.find(c=>Number(c.id)===Number(f.get("code")));
            const staff=original?Number(original.staff_id):Number(f.get("staff_id"));
            if(!code||!staff)throw new Error("Choose a code and an employee.");
            const mode=f.get("mode"),cover=f.has("cover"),note=f.get("note").trim();
            const changes=[];
            const coded=(a,b)=>sliceSegment({type:"paycode",code_id:Number(code.id),brand_id:brand},a,b);
            if(!original) {
                const first=f.get("start"),n=Number(f.get("repeat"));
                if(!Number.isInteger(n)||n<1||n>7)throw new Error("Repeat within this week only.");
                for(let i=0;i<n;i++) {
                    const value=addDays(first.slice(0,10),i)+first.slice(10);
                    const a=+instant(wallInstant(value,i?"":f.get("start_offset")));
                    changes.push({staff_id:staff,role_id:0,id:0,label:"",comments:note,segments:[coded(a,a+Number(f.get("minutes"))*60000)]});
                }
            } else {
                const p=shiftPayload(original);
                p.id=original.id;
                p.comments=[p.comments,note].filter(Boolean).join("\n");
                if(original.segments.some(g=>g.type==="paycode"))throw new Error("This shift already includes a code. Use Edit shift to change it.");
                const a=mode==="partial"?+instant(wallInstant(f.get("start"),f.get("start_offset"))):+instant(original.starts_at);
                let b=mode==="partial"?a+Number(f.get("minutes"))*60000:+instant(original.ends_at);
                if(mode==="half") {
                    let remaining=Math.floor(Number(original.paid_minutes)/2)*60000;
                    for(const g of original.segments.filter(working)) {
                        const span=instant(g.end)-instant(g.start);
                        if(remaining<=span){b=+instant(g.start)+remaining;break;}
                        remaining-=span;
                    }
                }
                if(a<+instant(original.starts_at)||b>+instant(original.ends_at)||a>=b)throw new Error("The override must fit inside this shift.");
                const replaced=[],next=[];
                original.segments.forEach((s,i)=>{
                    const g=p.segments[i],start=+instant(s.start),end=+instant(s.end);
                    const l=Math.max(start,a),r=Math.min(end,b);
                    if(l>=r){next.push(g);return;}
                    if(start<l)next.push(sliceSegment(g,start,l));
                    next.push(working(g)?coded(l,r):sliceSegment(g,l,r));
                    replaced.push(sliceSegment(g,l,r));
                    if(r<end)next.push(sliceSegment(g,r,end));
                });
                while(replaced.length&&!working(replaced[0]))replaced.shift();
                while(replaced.length&&!working(replaced.at(-1)))replaced.pop();
                if(!replaced.length)throw new Error("The selected interval contains no work.");
                p.segments=next;
                changes.push(p);
                if(cover)changes.push({id:0,staff_id:0,role_id:p.role_id,label:original.label,comments:"",segments:replaced});
            }
            const proposed=changes.map(p=>previewShift(brand,p,p.id));
            for(const s of proposed.filter(s=>s.staff_id)) {
                if(allShifts().some(r=>Number(r.staff_id)===staff&&!(s.id&&Number(r.id)===Number(s.id)&&Number(r.brand_id)===brand)&&r.starts_at<s.ends_at&&r.ends_at>s.starts_at))
                    throw new Error("This entry overlaps a shift. Use the existing shift’s pay code action to replace work.");
            }
            dialog("Review pay code",`<h3>${esc(code.name)} · ${Number(code.paid)?"Paid":"Unpaid"}</h3>
                <div class="wf-results">${proposed.map(s=>`<div><b>${esc(s.staff_name||"Open shift")}</b> · ${esc(local(s.starts_at).slice(0,10))}
                ${s.segments.map(g=>`<small>${time(g.start)}–${time(g.end)} · ${esc(g.code_name||g.type)}</small>`).join("")}
                Paid ${spanText(s.paid_minutes*60000)}</div>`).join("")}</div><p>These edits remain local until you save the draft.</p>`,
                ()=>stageChange(()=>changes.forEach(p=>stageShift(brand,p))));
            $("wfForm").querySelector("[type=submit]").textContent="Apply to draft";
        });
        const form=$("wfForm");
        form.querySelector("[type=submit]").textContent="Review";
        form.elements.start.onchange=()=>form.elements.start_offset.value="";
        if(original) {
            const toggle=()=>{$("wfCodeRange").disabled=$("wfCodeRange").hidden=form.elements.mode.value!=="partial";};
            form.elements.mode.onchange=toggle;
            toggle();
        }
    }

    function breakOptions(batch=false) {
        return `<details class="wf-break-options"><summary>Assign breaks</summary>
            <p>Place one unpaid break near the midpoint of a work segment. Existing breaks and coded time are preserved. Adjust these example settings for your kitchen.</p>
            <div class="wf-form-grid"><label>Work over (minutes)<input name="break_after" type="number" min="0" max="1439" value="360"></label>
                <label>Break length (minutes)<input name="break_length" type="number" min="1" max="180" value="30"></label></div>
            ${batch?'<label><input type="checkbox" name="assign_breaks"> Include placement in review</label>':'<button type="button" class="btn small ghost" data-command="autoBreak">Place break in editor</button>'}</details>`;
    }
    function withBreak(segments,threshold,length,batch=false) {
        if(!Number.isInteger(threshold)||threshold<0||threshold>1439||!Number.isInteger(length)||length<1||length>180)
            throw new Error("Check the work threshold and break length.");
        if(segments.some(g=>g.type==="break")) {
            if(batch)return segments;
            throw new Error("A break already exists. Edit it directly to avoid adding a duplicate.");
        }
        const bounds=segments.map(g=>({a:+instant(wallInstant(g.start_local,g.start_offset)),b:+instant(wallInstant(g.end_local,g.end_offset))}));
        if(bounds.some(({a,b},i)=>b<=a||i&&bounds[i-1].b!==a))throw new Error("Complete consecutive segment times first.");
        const work=bounds.reduce((n,g,i)=>n+(working(segments[i])?g.b-g.a:0),0);
        if(work<=threshold*60000) {
            if(batch)return segments;
            throw new Error("Work does not exceed the selected threshold.");
        }
        if(segments.length>18)throw new Error("Inserting a break would exceed 20 segments.");
        const duration=length*60000,mid=(bounds[0].a+bounds.at(-1).b)/2;
        let candidate=null;
        bounds.forEach(({a,b},i)=>{
            if(!working(segments[i])||b-a<duration+120000)return;
            // Round relative to this segment. Preserve a minute of work at either end.
            const t=Math.min(b-duration-60000,Math.max(a+60000,a+Math.round((mid-duration/2-a)/900000)*900000));
            const distance=Math.abs((t+duration/2)-mid);
            if(!candidate||distance<candidate.distance)candidate={a,b,i,t,distance};
        });
        if(!candidate)throw new Error("No work segment has enough room. Select a shorter break or enter it manually.");
        const {a,b,i,t}=candidate;
        return [...segments.slice(0,i),
            sliceSegment(segments[i],a,t),
            sliceSegment({type:"break"},t,t+duration),
            sliceSegment(segments[i],t+duration,b),...segments.slice(i+1)];
    }
    function autoBreak() {
        const form=$("wfForm");
        const next=withBreak(readSegments(form),Number(form.elements.break_after.value),Number(form.elements.break_length.value));
        $("segments").innerHTML=next.map(g=>segmentHTML(g)).join("");
        $("dialogError").textContent="";
        updateTimeline();
    }
    function segmentHTML(g={},brand=Number($("wfDialogBody").dataset.brand)) {
        const cfg=optionsFor(brand),types=["regular","break","transfer"];
        if(cfg.codes.length||g.type==="paycode")types.push("paycode");
        return `<div class="wf-segment">
            <div class="wf-segment-title">Segment <b class="wf-segment-length"></b>
                <button type="button" data-command="insertBefore">+ Before</button>
                <button type="button" data-command="insertAfter">+ After</button></div>
            <div class="wf-segment-fields">
                <label>Type<select name="type">${types.map(t=>`<option value="${t}" ${t===g.type?"selected":""}>${t==="paycode"?"Pay code":t[0].toUpperCase()+t.slice(1)}</option>`).join("")}</select></label>
                <label class="wf-code-field">Pay code<select name="code_id">${codeOptions(cfg,g.code_id)}</select></label>
                <label>Start<input name="start_local" type="datetime-local" value="${esc(g.start_local||"")}" required>${offsetSelect("start_offset",g.start_offset)}</label>
                <label>End<input name="end_local" type="datetime-local" value="${esc(g.end_local||"")}" required>${offsetSelect("end_offset",g.end_offset)}</label>
                <label class="wf-destination">Transfer destination<select name="brand_id">${state.boot.kitchens.map(k=>`<option value="${k.id}" ${Number(k.id)===Number(g.brand_id||brand)?"selected":""}>${esc(k.name)}</option>`).join("")}</select></label>
                <label class="wf-destination">Transfer job${roleSelect(g.role_id)}</label>
                ${cfg.profiles.length?`<label class="wf-profile-field">Skill or certification<select name="profile_id">${profileOptions(cfg,g.profile_id)}</select></label>`:""}
                <label>Segment tag<input name="tag" value="${esc(g.tag||"")}" maxlength="60"></label>
                <button type="button" class="btn ghost small" data-command="removeSegment">Remove segment</button>
            </div>
            <details class="wf-break-box"><summary>Insert a break</summary><div><label>Start<input class="wf-break-time" type="time"></label><label>Minutes<input class="wf-break-min" type="number" value="30"></label><button type="button" class="btn ghost small" data-command="splitBreak">Insert</button></div></details>
        </div>`;
    }

    function shiftEditor(brand, id = 0, day = "", staff = 0, job = 0) {
        if(!day && state.mode==="day")day=state.day;
        const d = dataset(brand),
            s = d.shifts.find((s) => Number(s.id) === Number(id));
        if (state.snapshot === "posted" && id) {
            const p = d.published.find((s) => Number(s.id) === Number(id));
            dialog(
                "Posted shift",
                `<p>${esc(p?.staff_name || "Open shift")} · ${esc(p?.label || "")}</p><ul class="wf-record-list">${(p?.segments||[]).map(g=>`<li>${esc(local(g.start).replace("T"," "))} – ${esc(local(g.end).replace("T"," "))}<small>${esc([g.code_name||g.type,g.profile_name,g.tag].filter(Boolean).join(" · "))}</small></li>`).join("")}</ul><p>Choose Draft view to edit this schedule.</p>`,
                () => {
                    $("wfDialog").close();
                },
            );
            $("wfForm").querySelector("[type=submit]").textContent="Done";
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
            `<div id="wfSpan" aria-live="polite"></div><div class="wf-form-grid"><label>Employee${staffSelect(d, s?.staff_id || staff)}</label><label>Job${roleSelect(s?.role_id||job)}</label><label>Label<input name="label" maxlength="80" value="${esc(s?.label || "")}"></label><label>Comments<textarea name="comments" maxlength="2000">${esc(s?.comments || "")}</textarea></label></div><details class="wf-template-search"><summary>Use a saved template (${d.templates.length})</summary>
                ${d.templates.length?`<label>Search templates<input type="search" id="wfTemplateQuery" autocomplete="off"></label>
                <label>Shift template<select id="templateChoice" size="4">${d.templates.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></label>
                <button type="button" class="btn small ghost" data-command="templateLoad" disabled>Load template</button>
                <p class="hint">Loading replaces the times, job, label and comments in this form.</p>`:"<p>No templates saved in this kitchen.</p>"}
                </details><p class="hint">Segments must follow consecutively. Break segments are unpaid. Transfers require access to the destination and an employee/job assignment there.</p><div id="segments">${segments.map(g=>segmentHTML(g,brand)).join("")}</div><button type="button" class="btn small ghost" data-command="addSegment">Add segment</button>${breakOptions()}<label style="margin-top:14px">Repeat for consecutive days in this week<input name="repeat_days" type="number" value="1" min="1" max="7" required></label><label style="margin-top:14px">Save as a template instead (optional name)<input name="template_name" maxlength="80"></label>`,
            async (f, form) => {
                const segs=readSegments(form);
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
                if (f.get("template_name").trim()) {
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
        installTimeline($("wfSpan"));
        if($("wfTemplateQuery")) {
            const picker=$("templateChoice"),button=$("wfForm").querySelector("[data-command=templateLoad]");
            $("wfTemplateQuery").oninput=e=>{
                const query=e.target.value.trim().toLowerCase();
                const matches=d.templates.filter(t=>t.name.toLowerCase().includes(query));
                picker.innerHTML=matches.map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join("")||'<option disabled>No matching templates</option>';
                if(matches.length===1)picker.selectedIndex=0;
                button.disabled=!picker.value;
            };
            $("wfTemplateQuery").onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();if(!button.disabled)button.click();}};
            picker.onchange=()=>{button.disabled=!picker.value;};
        }
        $("wfForm").addEventListener("change",shiftEditorChange);
        $("wfForm").elements.template_name.addEventListener("input",updateTimeline);
        updateTimeline();
    }
    function suggestCover(brand, previous={}) {
        requireSaved();
        const data=dataset(brand);
        const scope=`<p class="wf-scope">${esc(kitchen(brand).name)} · ${esc(data.week)} – ${esc(addDays(data.week,6))} · Saved draft</p>`;
        dialog("Generate schedule",`${scope}
            <label>Cover to plan<select name="mode">
                <option value="open">Fill open shifts</option>
                <option value="demand">Fill open shifts and cover remaining demand</option>
            </select></label>
            <fieldset id="wfGapLimits"><legend>New shifts only</legend>
                <div class="wf-form-grid"><label>Minimum minutes<input name="minimum" type="number" required min="15" max="360" value="60"></label>
                <label>Maximum minutes<input name="maximum" type="number" required min="15" max="360" value="360"></label></div>
                <p>Uses entered staffing targets. Existing openings reserve places even when unfilled. New shifts stay within this week and last up to six hours. Review breaks before posting.</p>
            </fieldset>
            <label>After availability preferences<select name="priority"><option value="balance">Balance hours in this kitchen</option><option value="cost">Prefer lower basic wage cost</option></select></label>
            <label>Maximum additional basic wages (${esc(currency)})<input name="budget" type="number" min="0" max="99999999.99" step="0.01" placeholder="No limit"></label>
            <label><input type="checkbox" name="available" value="1"> Only use people marked available for the full shift</label>
            <p>Checks jobs, qualifications, time off, availability, conflicts, rest and configured working limits. Existing assignments stay in place. The next screen lets you choose each change.</p>`,
            async (form,el)=>{
                const settings=Object.fromEntries(form);
                const result=await api({action:"suggest",brand_id:brand,week:data.week,version:data.version,...settings});
                if(!$("wfDialog").open||el!==$("wfForm"))return;
                if(data!==dataset(brand)||Number(result.version)!==Number(data.version))throw new Error("This draft changed. Refresh and try again.");
                reviewCover(brand,data,result,settings,scope);
            });
        const el=$("wfForm");
        for(const [key,value] of Object.entries(previous)) {
            const input=el.elements.namedItem(key);
            if(input.type==="checkbox")input.checked=true;
            else input.value=value;
        }
        const limits=()=>{$("wfGapLimits").disabled=$("wfGapLimits").hidden=el.elements.mode.value!=="demand";};
        el.elements.mode.addEventListener("change",limits);
        limits();
        el.querySelector("[type=submit]").textContent="Review suggestions";
    }
    function reviewCover(brand,data,result,settings,scope) {
        const people=new Map(data.staff.map(p=>[Number(p.id),p.name]));
        const roles=new Map(state.boot.roles.map(r=>[Number(r.id),r.name]));
        const rows=result.proposals.map((s,index)=>{
            const person=people.get(Number(s.staff_id));
            const opening=s.id?data.shifts.find(x=>Number(x.id)===Number(s.id)):null;
            const label=opening?.label||roles.get(Number(s.role_id))||"Any job";
            const from=local(s.starts_at),until=local(s.ends_at);
            const when=labelDay(from.slice(0,10))+" · "+from.slice(11)+"–"+until.slice(11)+(from.slice(0,10)===until.slice(0,10)?"":" +1");
            const note=s.preference>0?" · Preferred availability":s.preference<0?" · Prefers time off":"";
            const summary=person?`${person} · ${spanText(s.minutes*60000)} · ${money(s.cost/100)}${note}`:s.reason;
            return `<li><label class="wf-cover-item">
                ${person?`<input type="checkbox" name="pick" checked value="${index}">`:"<span aria-hidden='true'>—</span>"}
                <span><b>${esc(when)}</b><small>${s.id?"Open shift":"New shift"} · ${esc(label)}</small>
                <span class="${person&&s.preference>=0?"":"wf-cover-caution"}">${esc(summary)}</span></span></label></li>`;
        });
        dialog("Review cover",scope+`
            <button type="button" id="wfRevisePlan" class="btn ghost small">Change settings</button>
            ${result.truncated?"<p>Preview limited to 100 positions. More shifts may need cover.</p>":""}
            ${result.skipped?`<p>${Number(result.skipped)} gaps cannot fit your shift lengths.</p>`:""}
            <div id="wfPlanTotals" role="status"></div>
            <ul class="wf-record-list">${rows.join("")||"<li>No open shifts or eligible gaps in this scope.</li>"}</ul>
            <p>Applying puts selected changes into the local draft as one undo step. Save and posting are separate.</p>`,f=>{
                requireSaved();
                if(data!==dataset(brand))throw new Error("The schedule changed. Generate new suggestions.");
                const entries=f.getAll("pick").map(i=>result.proposals[Number(i)]);
                if(!entries.length)throw new Error("Select a suggestion.");
                stageChange(()=>{
                    for(const s of entries) {
                        const opening=s.id?data.shifts.find(x=>Number(x.id)===Number(s.id)):null;
                        if(s.id&&(!opening||opening.staff_id))throw new Error("An opening has changed. Refresh the schedule.");
                        const payload=opening?shiftPayload(opening):{
                            role_id:s.role_id,
                            segments:[{type:"regular",brand_id:brand,role_id:s.role_id,
                                start_local:local(s.starts_at),end_local:local(s.ends_at),
                                start_offset:offset(s.starts_at),end_offset:offset(s.ends_at)}],
                        };
                        stageShift(brand,{...payload,staff_id:s.staff_id});
                    }
                });
            });
        $("wfRevisePlan").onclick=()=>suggestCover(brand,settings);
        const form=$("wfForm");
        const update=()=>{
            const choices=new FormData(form).getAll("pick").map(i=>result.proposals[Number(i)]);
            const cost=choices.reduce((sum,s)=>sum+s.cost,0);
            const minutes=choices.reduce((sum,s)=>sum+s.minutes,0);
            $("wfPlanTotals").textContent=`${choices.length} selected · ${spanText(minutes*60000)} hours · ${money(cost/100)}`;
            const submit=form.querySelector("[type=submit]");
            submit.disabled=!choices.length;
            submit.textContent="Apply to draft";
        };
        form.addEventListener("change",update);
        update();
    }
    function multiEdit(brand) {
        const d=dataset(brand),week=d.week,last=addDays(week,6);
        const scope=`<p>${esc(kitchen(brand).name)} · ${week} – ${last} · All draft shifts in this kitchen, independent of grid search.</p>`;
        const title="Multi-edit";
        const step=(subtitle,html,button,callback)=>{
            dialog(`${title} · ${subtitle}`,scope+html,callback);
            $("wfForm").querySelector("[type=submit]").textContent=button;
        };
        const describe=s=>`${esc(s.staff_name||"Open shift")} · ${esc(local(s.starts_at).replace("T"," "))}–${esc(time(s.ends_at))}${local(s.ends_at).slice(0,10)!==local(s.starts_at).slice(0,10)?" +1":""} · ${esc(s.job||"No job")} ${esc(s.label||"")}`;
        step("Find shifts",`<label>Shift type<select name="kind"><option value="">All shifts</option><option value="assigned">Assigned</option><option value="open">Open</option><option value="transfer">Includes transfer</option><option value="break">Includes break</option></select></label>
            <div class="wf-form-grid"><label>From date<input type="date" required name="from" value="${week}" min="${week}" max="${last}"></label><label>Through date<input type="date" required name="to" value="${last}" min="${week}" max="${last}"></label><label>Start time<input name="start" type="time"></label><label>End time<input name="end" type="time"></label></div>
            <label>Time within shift span<input name="within" type="time"></label>
            <label>Job<select name="job"><option value="">All jobs</option>${state.boot.roles.map(r=>`<option value="${r.id}">${esc(r.name)}</option>`).join("")}</select></label>
            <label>Employee, label or comment contains<input name="q" maxlength="120"></label>`, "Next", f=>{
            const p=Object.fromEntries(f);
            if(p.from>p.to)throw new Error("The date range is reversed.");
            const list=d.shifts.filter(s=>{
                const a=local(s.starts_at),z=local(s.ends_at),day=a.slice(0,10);
                if(day<p.from||day>p.to||p.job&&Number(p.job)!==Number(s.role_id))return false;
                if(p.start&&a.slice(11)!==p.start||p.end&&z.slice(11)!==p.end)return false;
                if(p.within&&![day,addDays(day,1)].some(date=>a<=date+"T"+p.within&&date+"T"+p.within<z))return false;
                if(p.kind==="assigned"&&!s.staff_id||p.kind==="open"&&s.staff_id)return false;
                if(["break","transfer"].includes(p.kind)&&!s.segments.some(g=>g.type===p.kind))return false;
                return `${s.staff_name||""} ${s.label||""} ${s.comments||""}`.toLowerCase().includes(p.q.trim().toLowerCase());
            }).sort((a,b)=>a.starts_at.localeCompare(b.starts_at));
            if(!list.length)throw new Error("No shifts match these filters. Adjust the filters and try again.");
            step("Select shifts",`<label><input type="checkbox" id="wfAllMatches" ${list.length>100?"disabled":""}> Select all ${list.length} matches</label><p id="wfMatchCount" aria-live="polite">0 selected · maximum 100</p><div class="wf-results">${list.map(s=>`<label><input type="checkbox" name="match" value="${s.id}">${describe(s)}</label>`).join("")}</div>`, "Next", selection=>{
                const ids=new Set(selection.getAll("match").map(Number)),selected=list.filter(s=>ids.has(Number(s.id)));
                if(!selected.length||selected.length>100)throw new Error("Select between 1 and 100 shifts.");
                chooseChanges(selected);
            });
            $("wfForm").addEventListener("change",e=>{
                const checks=[...$("wfForm").querySelectorAll("[name=match]")];
                if(e.target.id==="wfAllMatches")checks.forEach(c=>c.checked=e.target.checked);
                const n=checks.filter(c=>c.checked).length;
                $("wfMatchCount").textContent=`${n} selected · maximum 100`;
                $("wfAllMatches").checked=n===list.length;
                $("wfAllMatches").indeterminate=n>0&&n<list.length;
            });
        });
        function chooseChanges(selected) {
            step("Choose changes",`<p>${selected.length} selected. Times use ${esc(state.boot.timezone)}. Moving shifts keeps local times and all segments.</p>
                <label>Move by days<input name="days" type="number" min="-6" max="6" value="0" required></label>
                <div class="wf-form-grid"><label>New start time<input name="start" type="time"></label><label>New end time<input name="end" type="time"></label></div>
                <label><input type="checkbox" name="rename"> Replace shift label<input name="label" maxlength="80"></label>
                <label>Append comment<textarea name="note" maxlength="2000"></textarea></label>
                ${breakOptions(true)}<label>New job<select name="job"><option value="">Keep current jobs</option>${state.boot.roles.map(r=>`<option value="${r.id}">${esc(r.name)}</option>`).join("")}</select></label>`, "Review", f=>{
                const changes=selected.map(s=>{
                    const p=shiftPayload(s),delta=Number(f.get("days"));
                    p.id=s.id;
                    if(delta)for(const g of p.segments) {
                        for(const part of ["start","end"]) {
                            const key=part+"_local";
                            g[key]=addDays(g[key].slice(0,10),delta)+g[key].slice(10);
                            g[part+"_offset"]="";
                        }
                    }
                    const a=p.segments[0],z=p.segments.at(-1);
                    if(f.get("start")){a.start_local=a.start_local.slice(0,11)+f.get("start");a.start_offset="";}
                    if(f.get("end")){z.end_local=z.end_local.slice(0,11)+f.get("end");z.end_offset="";}
                    if(f.has("rename"))p.label=f.get("label");
                    if(f.get("job"))p.role_id=Number(f.get("job"));
                    if(f.get("note").trim())p.comments=[p.comments,f.get("note").trim()].filter(Boolean).join("\n");
                    if(f.has("assign_breaks"))p.segments=withBreak(p.segments,Number(f.get("break_after")),Number(f.get("break_length")),true);
                    const after=previewShift(brand,p,s.id);
                    return {before:s,after,p};
                }).filter(c=>signature(c.before)!==signature(c.after));
                if(!changes.length)throw new Error("Choose a change that affects a selected shift.");
                step("Review",`<p>Review ${changes.length} changed shifts. Apply stages the changes until Save.</p><div class="wf-results">${changes.map(c=>`<div><small>Before</small>${describe(c.before)}<small>After</small>${describe(c.after)}${c.after.segments.filter(g=>g.type==="break").map(g=>`<small>Break ${time(g.start)}–${time(g.end)}</small>`).join("")}${c.before.comments!==c.after.comments?`<small>Updated comment</small>${esc(c.after.comments)}`:""}</div>`).join("")}</div>`,"Apply to draft",()=>stageChange(()=>changes.forEach(c=>stageShift(brand,c.p))));
            });
        }
    }
    function forCell(title,cell,fn) {
        const options=state.datasets.filter(d=>(!cell.brand||cell.brand===d.brand_id)&&(!cell.staff||d.staff.some(s=>Number(s.id)===cell.staff)));
        if(!options.length)throw new Error("This employee has no active assignment in the loaded kitchens.");
        if(options.length===1)return fn(options[0].brand_id);
        dialog(title,`<label>Kitchen<select name="kitchen">${options.map(d=>`<option value="${d.brand_id}">${esc(kitchen(d.brand_id).name)}</option>`).join("")}</select></label>`,f=>{$("wfDialog").close();fn(Number(f.get("kitchen")));});
        $("wfForm").querySelector("[type=submit]").textContent="Next";
    }
    function availabilityEditor(brand,cell={}) {
        const d=dataset(brand),day=cell.date||(state.mode==="day"&&state.day)||d.week;
        const interval=(start="09:00",end="17:00")=>`<fieldset class="wf-availability-entry">
            <label>Preference<select name="kind"><option value="unavailable">Unavailable</option><option value="available">Available</option><option value="preferred_available">Preferred available</option><option value="preferred_unavailable">Preferred unavailable</option></select></label>
            <div class="wf-form-grid"><label>Start<input name="start" type="time" required value="${start}">${offsetSelect("start_offset")}</label><label>End<input name="end" type="time" required value="${end}">${offsetSelect("end_offset")}</label></div>
            <button type="button" data-command="removeInterval" class="btn ghost small">Remove segment</button></fieldset>`;
        dialog("Availability · "+kitchen(brand).name,`<label>Employee${staffSelect(d,cell.staff||0,"Choose an employee")}</label>
            <div class="wf-form-grid"><label>From date<input name="first" type="date" required value="${day}" min="${d.week}" max="${addDays(d.week,6)}"></label><label>Repeat daily through<input name="last" type="date" required value="${day}" min="${d.week}" max="${addDays(d.week,6)}"></label></div>
            <p>End times earlier than or equal to the start carry into the next day. Use equal times for a full day. Saving adds these intervals to existing records.</p>
            <div id="wfIntervals">${interval()}</div><button type="button" class="btn small ghost" id="wfNewInterval">Add availability segment</button>
            <p id="wfIntervalCount" aria-live="polite"></p>`,(f,form)=>{
            if(!Number(f.get("staff_id")))throw new Error("Choose an employee.");
            const entries=[...form.querySelectorAll(".wf-availability-entry")].map(row=>Object.fromEntries([...row.querySelectorAll("input,select")].map(el=>[el.name,el.value])));
            const first=f.get("first"),last=f.get("last");
            if(first>last||first<d.week||last>addDays(d.week,6))throw new Error("Choose an ordered date range inside the selected week.");
            const intervals=[];
            for(let date=first;date<=last;date=addDays(date,1))for(const g of entries) {
                const next=g.end<=g.start?addDays(date,1):date;
                intervals.push({kind:g.kind,start_local:date+"T"+g.start,end_local:next+"T"+g.end,start_offset:date===first?g.start_offset:"",end_offset:date===first?g.end_offset:""});
            }
            return mutate(brand,{action:"availability_series",staff_id:Number(f.get("staff_id")),intervals});
        });
        const refresh=()=>{
            const form=$("wfForm"),rows=[...form.querySelectorAll(".wf-availability-entry")];
            const count=1+(Date.parse(form.elements.last.value)-Date.parse(form.elements.first.value))/86400000;
            for(const row of rows)row.querySelector("button").disabled=rows.length===1;
            $("wfNewInterval").disabled=rows.length>=10;
            $("wfIntervalCount").textContent=count>0?`${count*rows.length} availability intervals · ${count} days`:"Check the date range.";
        };
        $("wfNewInterval").onclick=()=>{$("wfIntervals").insertAdjacentHTML("beforeend",interval("",""));refresh();};
        $("wfIntervals").onclick=e=>{
            if(e.target.dataset.command==="removeInterval"&&$("wfIntervals").children.length>1){e.target.closest("fieldset").remove();refresh();}
        };
        $("wfForm").addEventListener("change",refresh);
        $("wfForm").querySelector("[type=submit]").textContent="Save availability";
        refresh();
    }
    function basicForm(kind, brand, cell={}) {
        if(kind==="availability")return availabilityEditor(brand,cell);
        const d = dataset(brand);
        const date=cell.date||(state.mode==="day"&&state.day)||d.week;
        let body = "";
        if (kind === "request")
            body = `<label>Employee${staffSelect(d, cell.staff||0, "Choose an employee")}</label><div class="wf-form-grid"><label>First day<input type="date" name="starts_on" value="${date}" required></label><label>Last day<input type="date" name="ends_on" value="${date}" required></label></div><label>Time-off code<input name="paycode" maxlength="60" placeholder="Annual leave" required></label><label>Note<textarea name="reason" maxlength="500"></textarea></label>`;
        if (kind === "demand")
            body = `<label>Job${roleSelect()}</label><label>Required people<input type="number" name="required_people" min="1" max="1000" required></label><div class="wf-form-grid"><label>From<input type="datetime-local" name="start_local" value="${date}T09:00" required>${offsetSelect("start_offset")}</label><label>To<input type="datetime-local" name="end_local" value="${date}T17:00" required>${offsetSelect("end_offset")}</label></div>`;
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
            body = `<label>Day<input type="date" name="day" value="${date}" min="${d.week}" max="${addDays(d.week, 6)}" required></label><div class="wf-form-grid">${[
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
                )}<label>Opens<input name="opens_at" type="time"></label><label>Closes<input name="closes_at" type="time"></label></div><div id="wfForecastDetail"></div>`;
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
            (f) => {
                const payload={...Object.fromEntries(f),action:kind};
                if(kind==="forecast"&&$("wfUseHours")) {
                    delete payload.hourly_amount;
                    if($("wfUseHours").checked)payload.hourly_sales=f.getAll("hourly_amount");
                    else if(d.catalogue.hourly?.[payload.day])payload.hourly_sales=[];
                }
                return mutate(brand,payload);
            },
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
                forecastInputs(d,f);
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
        $("wfForm").querySelector("[type=submit]").textContent="Apply to draft";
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
        $("wfForm").querySelector("[type=submit]").textContent="Post schedule";
    }
    // Construct a weekly employee table from the selected snapshot, never from clipped timeline bars.
    function shareSite(datasets,start) {
        const d=datasets[0], location=kitchen(d.brand_id);
        const posted=state.snapshot==="posted";
        const people=new Map(), roles=new Map(state.boot.roles.map(r=>[Number(r.id),r.name]));
        const dates=Array.from({length:7},(_,i)=>addDays(start,i));
        function person(id,name) {
            const key=Number(id)||0;
            if(!people.has(key)) people.set(key,{
                id:key,name:key ? name||`Staff #${key}` : "Open shifts",job:"",
                cells:dates.map(()=>[]),jobs:new Map()
            });
            return people.get(key);
        }
        for(const s of d.staff) person(s.id,s.name).job=s.default_job||"";
        const entries=datasets.flatMap(part=>posted?part.published:part.shifts)
            .sort((a,b)=>a.starts_at.localeCompare(b.starts_at));
        const span=(a,b)=>{
            const from=local(a), to=local(b);
            const nights=(Date.parse(to.slice(0,10))-Date.parse(from.slice(0,10)))/86400000;
            return `${from.slice(11)} - ${to.slice(11)}${nights>0?" +"+nights:""}`;
        };
        for(const shift of entries) {
            const col=dates.indexOf(local(shift.starts_at).slice(0,10));
            if(col<0) continue;
            const p=person(shift.staff_id,shift.staff_name);
            const role=shift.job||roles.get(Number(shift.role_id))||"";
            if(role) p.jobs.set(role,(p.jobs.get(role)||0)+1);
            p.cells[col].push({shift,role});
        }
        // Include approved absences without publishing request notes, reasons or pending requests.
        const seen=new Set();
        for(const part of datasets) for(const request of part.requests) {
            if(!["approved","cancel_submitted"].includes(request.status)) continue;
            dates.forEach((date,col)=>{
                if(date<request.starts_on||date>request.ends_on) return;
                const key=request.staff_id+":"+date;
                if(seen.has(key)) return;
                seen.add(key);
                person(request.staff_id,request.staff_name).cells[col].push({leave:true});
            });
        }
        for(const p of people.values()) {
            p.job=p.id ? [...p.jobs].sort((a,b)=>b[1]-a[1])[0]?.[0]||p.job : "";
            p.cells=p.cells.map(cell=>cell.map(({shift,role,leave})=>{
                if(leave) return [{label:"Approved leave"}];
                const lines=[{time:span(shift.starts_at,shift.ends_at)}];
                if(role && role!==p.job) lines.push({label:role});
                if(shift.label && shift.label!==role) lines.push({label:shift.label});
                for(const segment of shift.segments) {
                    let title="";
                    if(segment.type==="transfer") title=[kitchen(segment.brand_id)?.name||"Transfer",roles.get(Number(segment.role_id))].filter(Boolean).join(" / ");
                    if(segment.type==="paycode") title=segment.code_name||segment.short_name||"Pay code";
                    if(segment.type==="break") title="Break";
                    if(!title) continue;
                    lines.push({label:title});
                    if(segment.start!==shift.starts_at||segment.end!==shift.ends_at) {
                        if(local(segment.start).slice(0,10)!==local(shift.starts_at).slice(0,10)) lines.push({label:"Next day"});
                        lines.push({time:span(segment.start,segment.end)});
                    }
                }
                return lines;
            }));
        }
        const site=[location.area,location.name,"All departments"].filter(Boolean);
        if(posted && datasets.some(part=>part.published_version==null)) {
            site.push(datasets.every(part=>part.published_version==null)?"No posted schedule":"Partial week - some dates unposted");
        }
        return {
            name:site.join(" / "),
            people:[...people.values()].sort((a,b)=>Number(!a.id)-Number(!b.id)||a.name.localeCompare(b.name,"en",{numeric:true}))
        };
    }

    function shareRota(printOnly=false) {
        if(!state.datasets.length) throw Error("Load a kitchen before sharing a rota.");
        const mondayStart=state.datasets[0].week;
        const status=state.snapshot==="posted"?"Posted schedule":dirtyCount()?"Draft - unsaved":"Draft schedule";
        function build(start) {
            const make=previous=>({
                start,status,note:"Full week · All staff in the loaded kitchens",
                sites:state.datasets.map((d,i)=>shareSite(previous?[d,previous[i]]:[d],start))
            });
            if(start===mondayStart) return make(null);
            // Sunday belongs to the preceding Monday-based dataset. Never relabel the current Sunday.
            if(start!==addDays(mondayStart,-1)) throw Error("Select the loaded Monday or the Sunday immediately before it.");
            return Promise.all(state.datasets.map(d=>api({brand_id:d.brand_id,week:addDays(mondayStart,-7)}))).then(make);
        }
        window.RotaShare.show({start:mondayStart,min:addDays(mondayStart,-1),max:mondayStart,build,printOnly});
    }
    window.addEventListener("beforeprint",()=>{
        if(state.tab==="schedule" && !state.loadingData && state.datasets.length && !document.getElementById("rota-share")) shareRota(true);
    });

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
                "Work hours",
                "Pay codes",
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
                (Number(s.paid_minutes)/60).toFixed(2),
                (s.segments.filter(working).reduce((n,g)=>n+(instant(g.end)-instant(g.start)),0)/3600000).toFixed(2),
                s.segments.filter(g=>g.type==="paycode").map(g=>g.short_name+" "+time(g.start)+"–"+time(g.end)).join(" | "),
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
        if(!b || state.busy || state.loadingData) return;
        const cmd = b.dataset.command,
            brand = Number(b.dataset.brand),
            id = Number(b.dataset.id);
        try {
            root.querySelector(".wf-context-menu")?.remove();
            if(state.snapshot==="posted"&&["add","generate","paycode","overrideCode","cellCode","multi","bulk","editSelected","deleteSelected","copySelected","pattern","pasteCell","cellAdd","undo","redo"].includes(cmd))throw new Error("Switch to the draft schedule first.");
            if (plannerCommand(cmd,b)) return;
            if (["publish","pattern","request","availability","demand","rules","forecast","transition","remove_availability","remove_demand"].includes(cmd)) requireSaved();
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
            else if (["insertBefore","insertAfter","addSegment"].includes(cmd)) {
                if($("segments").children.length>=20)throw new Error("Use up to 20 segments.");
                const before=cmd==="insertBefore",row=b.closest(".wf-segment")||$("segments").lastElementChild;
                const boundary=row.querySelector(before?"[name=start_local]":"[name=end_local]").value;
                row.insertAdjacentHTML(before?"beforebegin":"afterend",segmentHTML({type:"regular",start_local:boundary,end_local:boundary,brand_id:Number($("wfDialogBody").dataset.brand)}));
                updateTimeline();
            } else if(cmd==="splitBreak") {
                try {splitForBreak(b);$("dialogError").textContent="";}catch(err){$("dialogError").textContent=err.message;}
            } else if (cmd === "removeSegment") {
                if ($("segments").children.length > 1)
                    b.closest(".wf-segment").remove();
                updateTimeline();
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
                        .map(g=>segmentHTML(g))
                        .join("");
                    f.elements.label.value = p.label;
                    f.elements.comments.value = p.comments;
                    f.querySelector("[name=role_id]").value = p.role_id || 0;
                    updateTimeline();
                }
            } else if (cmd === "csv") csv();
            else if (cmd === "print") shareRota();
        } catch (err) {
            if($("wfDialog").open)$("dialogError").textContent=err.message;
            else notice(err.message, true);
        }
    });
    root.addEventListener("change", (e) => {
        if(state.busy||state.loadingData)return;
        if(e.target.id==="wfCalendarMonth") {
            if(e.target.value)changeCalendar(e.target.value+"-01",true);
            return;
        }
        if(e.target.id==="wfCalendarStatus") {
            calendar.status=e.target.value;
            updateCalendar();
            $("wfCalendarStatus").focus({preventScroll:true});
            return;
        }
        if(e.target.dataset.chart) {
            const key=e.target.dataset.chart;
            coverageView[key]=e.target.type==="checkbox"?e.target.checked:e.target.value;
            $("wfCoverageChart").outerHTML=coverageChart();
            $("wfCoverageChart").querySelector('[data-chart="'+key+'"]').focus({preventScroll:true});
            return;
        }
        if(e.target.id==="wfSelectAll"||e.target.matches("[data-row-select]")) {
            const keys=e.target.id==="wfSelectAll" ? scheduleGroups(allShifts()).flatMap(visibleShifts).map(s=>s.brand_id+":"+s.id) : e.target.dataset.rowSelect.split(",").filter(Boolean);
            for(const key of keys)if(e.target.checked)state.selected.add(key);else state.selected.delete(key);
            render(); return;
        }
        if (e.target.matches("[data-select]")) {
            if (e.target.checked) state.selected.add(e.target.dataset.select);
            else state.selected.delete(e.target.dataset.select);
            root.querySelectorAll(".wf-grid-toolbar [data-command=bulk]").forEach(b=>b.textContent=`Selected actions (${state.selected.size})`);
            e.target.closest(".wf-shift")?.classList.toggle("is-selected",e.target.checked);
        }
        if (e.target.id === "wfGroup") {
            state.focusCell=null;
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
        if(e.target.id==="wfInterval"){state.interval=Number(e.target.value);render();}
        if (e.target.id === "wfDay") {
            state.day = e.target.value;
            coverageView.day=state.day;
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
        if (b && !state.busy && !state.loadingData) {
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
    $("wfWeek").onchange = () => {
        if ($("wfWeek").value && monday($("wfWeek").value)!==state.loadedScope?.week)load();
        else if(state.loadedScope)$("wfWeek").value=state.loadedScope.week;
    };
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
    const clone = (v) => JSON.parse(JSON.stringify(v));
    function shiftPayload(s) {
        return {id:Number(s.id)>0?Number(s.id):0, staff_id:Number(s.staff_id)||0, role_id:Number(s.role_id)||0, label:s.label||"", comments:s.comments||"", repeat_days:1,
            segments:s.segments.map(g=>({...metadata(g),type:g.type,brand_id:Number(g.brand_id),role_id:Number(g.role_id)||0,start_local:local(g.start),end_local:local(g.end),start_offset:offset(g.start),end_offset:offset(g.end)}))};
    }
    const signature = s => JSON.stringify([Number(s.staff_id)||0, Number(s.role_id)||0, s.label||"",s.comments||"",s.segments.map(g=>[g.type,Number(g.brand_id),Number(g.role_id)||0,g.start,g.end,metadata(g)])]);
    function shiftChanges(d,old) {
        const previous=new Map(old.shifts.map(s=>[Number(s.id),s]));
        const changed=[];
        for(const s of d.shifts) {
            const prior=previous.get(Number(s.id));
            if(!prior||signature(s)!==signature(prior))changed.push(s);
            previous.delete(Number(s.id));
        }
        return {changed,deleted:[...previous.keys()]};
    }
    function dirtyCount() {
        let count=0;
        for(const d of state.datasets) {
            const old=state.originals.find(x=>x.brand_id===d.brand_id);
            if(!old)continue;
            const {changed,deleted}=shiftChanges(d,old);
            count+=changed.length+deleted.length;
        }
        return count;
    }
    function updateSavedState() {
        const count=dirtyCount(),el=$("wfSavedState");if(el) el.textContent=count?`${count} unsaved shift change${count===1?"":"s"}`:state.savedAt?`Saved · ${state.savedAt}`:"Loaded";
    }
    function snapshot() {return state.datasets.map(d=>({brand_id:d.brand_id,shifts:clone(d.shifts)}));}
    function restoreSnapshot(value) {for(const d of state.datasets) {const s=value.find(x=>x.brand_id===d.brand_id);if(s)d.shifts=clone(s.shifts);}state.selected.clear();}
    function stageChange(fn) {
        if(state.snapshot!=="draft") throw new Error("Switch to Draft schedule before editing.");
        const before=snapshot();
        try{fn();}catch(e){restoreSnapshot(before);throw e;}
        state.history.push(before);if(state.history.length>30)state.history.shift();state.redo=[];
        state.selected.clear();$("wfDialog").close();notice("Changes applied locally. Choose Save to save the draft.");render();
    }
    function wallInstant(value, explicit="") {
        if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))throw new Error("Enter a valid date and time for every segment.");
        if(explicit) {
            const t=Date.parse(value+explicit);
            if(!Number.isFinite(t)||local(new Date(t).toISOString().slice(0,19).replace("T"," "))!==value)throw new Error("The UTC offset does not match that local time.");
            return new Date(t).toISOString().slice(0,19).replace("T"," ");
        }
        const wall=Date.parse(value+":00Z"), offsets=new Set();
        for(let h=-36;h<=36;h+=12) {const t=wall+h*3600000,p=parts(new Date(t));offsets.add(Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`)-t);}
        const matches=[...offsets].map(o=>wall-o).filter(t=>local(new Date(t).toISOString().slice(0,19).replace("T"," "))===value);
        if(matches.length!==1)throw new Error(matches.length?"This clock-change time occurs twice. Choose the explicit UTC offset.":"This local time does not exist because the clocks change.");
        return new Date(matches[0]).toISOString().slice(0,19).replace("T"," ");
    }
    function previewShift(brand,p,id) {
        const d=dataset(brand),staff=d.staff.find(s=>Number(s.id)===Number(p.staff_id));
        if(Number(p.staff_id)&&!staff)throw new Error("The employee is not assigned to this kitchen.");
        const role=state.boot.roles.find(r=>Number(r.id)===Number(p.role_id));
        if(Number(p.role_id)&&!role)throw new Error("Choose an active job.");
        if(!p.segments?.length||p.segments.length>20)throw new Error("Use between 1 and 20 consecutive segments.");
        const segments=p.segments.map(g=>enrichSegment(brand,p.staff_id,{...metadata(g),type:g.type,brand_id:g.type==="transfer"?Number(g.brand_id):brand,role_id:g.type==="transfer"?Number(g.role_id)||0:Number(p.role_id)||0,start:wallInstant(g.start_local,g.start_offset),end:wallInstant(g.end_local,g.end_offset)}));
        for(let i=0;i<segments.length;i++) {
            const g=segments[i];if(!["regular","break","transfer","paycode"].includes(g.type)||g.end<=g.start||i&&segments[i-1].end!==g.start)throw new Error("Segments must be positive in length and follow consecutively.");
            if(!kitchen(g.brand_id))throw new Error("A segment is outside your assigned locations.");
        }
        const start=segments[0].start,end=segments.at(-1).end;
        if(monday(local(start).slice(0,10))!==d.week)throw new Error("The shift must start within the selected week.");
        if(!segments.some(s=>s.type!=="break"))throw new Error("Include work or a pay code in the shift.");
        if(+instant(end)-instant(start)>86400000)throw new Error("A shift cannot exceed 24 elapsed hours.");
        if((p.label||"").length>80||(p.comments||"").length>2000)throw new Error("Use a label up to 80 characters and comments up to 2000 characters.");
        return {id,brand_id:brand,staff_id:staff?Number(staff.id):null,staff_name:staff?.name||null,hourly_rate:staff?.hourly_rate||0,role_id:role?Number(role.id):null,job:role?.name||null,label:p.label||"",comments:p.comments||"",starts_at:start,ends_at:end,segments,paid_minutes:segments.filter(compensated).reduce((n,g)=>n+(instant(g.end)-instant(g.start))/60000,0)};
    }
    function stageShift(brand,p) {
        const d=dataset(brand),repeat=Number(p.repeat_days||1),existing=Number(p.id||0);
        if(!Number.isInteger(repeat)||repeat<1||repeat>7)throw new Error("Repeat for 1 to 7 days within this week.");
        if(existing&&!d.shifts.some(s=>Number(s.id)===existing))throw new Error("This shift is no longer in the draft.");
        for(let i=0;i<repeat;i++) {
            const entry=clone(p);
            if(i)entry.segments=entry.segments.map(g=>({...g,start_local:addDays(g.start_local.slice(0,10),i)+g.start_local.slice(10),end_local:addDays(g.end_local.slice(0,10),i)+g.end_local.slice(10),start_offset:"",end_offset:""}));
            const id=i===0&&existing?existing:state.serial--;
            const shift=previewShift(brand,entry,id),index=d.shifts.findIndex(s=>Number(s.id)===id);
            if(index<0)d.shifts.push(shift);else d.shifts[index]=shift;
        }
    }
    function stageBulk(brand,p) {
        const d=dataset(brand),ids=new Set((p.ids||[]).map(Number));
        const records=d.shifts.filter(s=>ids.has(Number(s.id)));
        if(records.length!==ids.size||!ids.size||ids.size>100)throw new Error("Select 1 to 100 shifts from one kitchen.");
        if(p.mode==="delete"){d.shifts=d.shifts.filter(s=>!ids.has(Number(s.id)));return;}
        if(p.mode==="swap"&&records.length!==2)throw new Error("Select exactly two shifts to swap.");
        const assignments=records.map(s=>s.staff_id);
        records.forEach((s,i)=>{
            const v=shiftPayload(s);v.id=s.id;
            if(p.mode==="assign"){if(!Number(p.staff_id))throw new Error("Choose an employee.");v.staff_id=Number(p.staff_id);}
            else if(p.mode==="unassign")v.staff_id=0;
            else if(p.mode==="swap")v.staff_id=assignments[1-i]||0;
            else if(p.mode==="copy") {const days=Number(p.days);if(!Number.isInteger(days)||days<1||days>6)throw new Error("Copy by 1 to 6 days within this week.");v.id=0;v.segments=v.segments.map(g=>({...g,start_local:addDays(g.start_local.slice(0,10),days)+g.start_local.slice(10),end_local:addDays(g.end_local.slice(0,10),days)+g.end_local.slice(10),start_offset:"",end_offset:""}));}
            else if(p.mode==="edit") {const fields=p.fields||[];if(!fields.length)throw new Error("Choose at least one field to edit.");for(const field of fields)if(["label","comments","role_id"].includes(field))v[field]=p[field]||"";}
            else throw new Error("Unknown selected action.");
            stageShift(brand,v);
        });
    }
    async function saveDraft() {
        if(!dirtyCount()||state.busy)return;
        const batches=[];
        const chunks=(ids,mode,changes)=>{for(let i=0;i<ids.length;i+=100)changes.push({action:"bulk",mode,ids:ids.slice(i,i+100)});};
        for(const d of state.datasets) {
            const old=state.originals.find(o=>o.brand_id===d.brand_id),changes=[];
            if(!old)continue;
            const {changed,deleted}=shiftChanges(d,old);
            chunks(deleted,"delete",changes);
            for(const s of changed)changes.push({action:"save_shift",...shiftPayload(s)});
            if(changes.length)batches.push({brand_id:d.brand_id,week:d.week,version:old.version,changes});
        }
        state.busy=true;render();
        try {const out=await api({action:"save_workspace",batches},true);state.originals=clone(state.datasets);state.history=[];state.redo=[];state.savedAt=new Date().toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"});state.busy=false;await load();notice(out.message);}
        catch(e){notice(e.message+" Your pending changes are still available. Refresh to discard them and reload if another manager changed the schedule.",true);}
        finally{state.busy=false;render();}
    }
    function requireSaved() {if(dirtyCount())throw new Error("Save or discard pending shift changes before continuing.");}
    function discardThen(title,fn) {
        if(!dirtyCount()){fn();return;}
        dialog(title,`<p>${dirtyCount()} shift changes have not been saved. Discard them and continue?</p>`,()=>{state.datasets=clone(state.originals);state.history=[];state.redo=[];$("wfDialog").close();fn();});
        $("wfForm").querySelector("[type=submit]").textContent="Discard changes";
    }
    function rememberView() {
        try{localStorage.setItem("mustrhq.schedule.view.v1",JSON.stringify({layout:state.layout,zoom:state.zoom,columns:state.columns,show:state.show,sort:state.sort,leaveStatuses:state.leaveStatuses}));}catch(e){/* Layout still works with storage disabled. */}
    }
    function restoreView() {
        try{const p=JSON.parse(localStorage.getItem("mustrhq.schedule.view.v1")||"null");if(!p)return;
            if(["gantt","table"].includes(p.layout))state.layout=p.layout;
            if(["compact","normal","large"].includes(p.zoom))state.zoom=p.zoom;
            if(["asc","desc"].includes(p.sort))state.sort=p.sort;
            if(Array.isArray(p.columns))state.columns=[...new Set(p.columns.filter(c=>["id","job","kitchen","hours","staffed","credit","paid","profiles","warnings"].includes(c)))];
            for(const k of Object.keys(state.show))if(typeof p.show?.[k]==="boolean")state.show[k]=p.show[k];
            if(Array.isArray(p.leaveStatuses))state.leaveStatuses=p.leaveStatuses.filter(s=>["submitted","pending","approved","refused","cancel_submitted","cancelled"].includes(s));
        }catch(e){/* Ignore stale preferences. */}
    }
    function displayDialog() {
        const labels={sales:"Daily forecast sales",peaks:"Daily peak hours",shortCodes:"Show short pay codes",availability:"Availability overlays",unavailable:"Unavailable",available:"Available",preferred_available:"Preferred available",preferred_unavailable:"Preferred unavailable",shifts:"Schedule shifts",open:"Open shifts",leave:"Time-off requests",details:"Job / location details",comments:"Comment indicators",warnings:"Rule-violation indicators",label:"Show shift labels instead of times"};
        dialog("Show/Hide",`<div class="wf-display-options">${Object.entries(labels).map(([k,l])=>`<label><input type="checkbox" name="${k}" ${state.show[k]?"checked":""}> ${l}</label>`).join("")}</div><h3>Time-off statuses</h3><div class="wf-display-options">${["submitted","pending","approved","refused","cancel_submitted","cancelled"].map(s=>`<label><input type="checkbox" name="statuses" value="${s}" ${state.leaveStatuses.includes(s)?"checked":""}> ${esc(s.replaceAll("_"," "))}</label>`).join("")}</div>`,(f)=>{for(const k of Object.keys(labels))state.show[k]=f.has(k);state.leaveStatuses=f.getAll("statuses");rememberView();$("wfDialog").close();render();});
        $("wfForm").querySelector("[type=submit]").textContent="Apply";
    }
    function columnsDialog() {
        const labels={id:"Employee ID",job:"Job",kitchen:"Location",hours:"Work including open shifts",staffed:"Staffed hours",credit:"Paid non-working hours",paid:"Paid hours",profiles:"Skills and certification profiles",warnings:"Rule violations"};
        const order=[...state.columns,...Object.keys(labels).filter(c=>!state.columns.includes(c))];
        dialog("Select columns",`<p>Move selected columns into the required order. Totals cover the loaded week in hours and minutes. Profiles show dates where eligibility changes.</p><div id="wfColumnList">${order.map(c=>`<div class="wf-column-option"><label><input type="checkbox" name="column" value="${c}" ${state.columns.includes(c)?"checked":""}> ${labels[c]}</label><button type="button" data-command="columnUp" aria-label="Move ${labels[c]} up">↑</button><button type="button" data-command="columnDown" aria-label="Move ${labels[c]} down">↓</button></div>`).join("")}</div>`,(f,form)=>{state.columns=[...form.querySelectorAll("[name=column]:checked")].map(i=>i.value);rememberView();$("wfDialog").close();render();});
        $("wfForm").querySelector("[type=submit]").textContent="Apply";
    }
    function postingDialog(brand) {
        const d=dataset(brand);
        dialog("Manage schedule posting · "+kitchen(brand).name,`<p>Draft v${d.version}. ${d.published_version===null?"No schedule is posted.":"Posted v"+d.published_version+"."}</p><label>Action<select name="posting_action"><option value="publish">Post reviewed draft</option>${d.published_version!==null?'<option value="unpublish">Withdraw posted schedule</option>':""}</select></label><p>Withdrawing hides the posted snapshot. Its history and the draft are retained. Posting does not send external notifications.</p><label><input type="checkbox" name="confirmed" value="1" required> I have reviewed this change.</label><h3>Posting history</h3>${(d.publications||[]).map(p=>`<p>Version ${p.version} · ${esc(local(p.posted_at).replace("T"," "))}</p>`).join("")||"<p>No previous publications.</p>"}`,(f)=>mutate(brand,{action:f.get("posting_action"),confirmed:f.get("confirmed")}));
        $("wfForm").querySelector("[type=submit]").textContent="Confirm posting change";
    }
    function templatesDialog(brand) {
        const d=dataset(brand);
        dialog("Shift templates · "+kitchen(brand).name,`<p>Save a template from the shift editor. Templates belong to this kitchen.</p>${d.templates.map(t=>`<div class="wf-template-row"><span>${esc(t.name)}</span><button type="button" class="btn small ghost" data-command="deleteTemplate" data-id="${t.id}" data-brand="${brand}">Remove</button></div>`).join("")||"<p>No templates saved.</p>"}`,()=>$("wfDialog").close());
        $("wfForm").querySelector("[type=submit]").textContent="Done";
    }
    function findShift(key) {const [brand,id]=key.split(":").map(Number);return dataset(brand)?.shifts.find(s=>Number(s.id)===id);}
    function copySelected(key="") {
        const keys=key?[key]:[...state.selected];if(keys.length!==1)throw new Error("Select one shift to copy.");
        const s=findShift(keys[0]);if(!s)throw new Error("The shift is no longer in this draft.");
        state.clipboard={brand:s.brand_id,shift:clone(s)};notice("Shift copied. Focus a day cell and paste, or choose Paste from its context menu.");
    }
    function placeShift(source,cell,copy=true) {
        if(!source)throw new Error("Copy a shift first.");
        const current=findShift(source.brand+":"+source.shift.id);
        if(!current||signature(current)!==signature(source.shift))throw new Error("The copied shift changed. Copy it again.");
        if(Number(cell.brand)&&Number(cell.brand)!==source.brand)throw new Error("Move or copy within the same kitchen. Use a transfer segment for work at another location.");
        const p=shiftPayload(source.shift),oldDay=local(source.shift.starts_at).slice(0,10),day=cell.date;
        const delta=Math.round((Date.parse(day)-Date.parse(oldDay))/86400000);
        p.id=copy?0:source.shift.id;if(state.group==="employee")p.staff_id=Number(cell.staff)||0;
        if(state.group==="job"&&cell.job!==p.role_id)throw new Error("Use Edit shift to change the job before moving it to another job row.");
        p.segments=p.segments.map(g=>({...g,start_local:addDays(g.start_local.slice(0,10),delta)+g.start_local.slice(10),end_local:addDays(g.end_local.slice(0,10),delta)+g.end_local.slice(10),start_offset:delta?"":g.start_offset,end_offset:delta?"":g.end_offset}));
        const person=dataset(source.brand).staff.find(s=>Number(s.id)===p.staff_id)?.name||"Open shift";
        dialog(copy?"Paste shift":"Move shift",`<p>${copy?"Copy":"Move"} ${esc(time(source.shift.starts_at))}–${esc(time(source.shift.ends_at))} to ${esc(labelDay(day))}, ${esc(person)}?</p><p>The change stays pending until Save.</p>`,()=>stageChange(()=>stageShift(source.brand,p)));
        $("wfForm").querySelector("[type=submit]").textContent="Apply";
    }
    function editSelected() {
        const keys=[...state.selected],brands=[...new Set(keys.map(k=>Number(k.split(":")[0])))];
        if(!keys.length||brands.length!==1)throw new Error("Select shifts from one kitchen to multi-edit.");
        dialog("Multi-edit selected shifts",`<p>${keys.length} shifts. Only checked fields change.</p><label><input type="checkbox" name="fields" value="label"> Change label<input name="label" maxlength="80"></label><label><input type="checkbox" name="fields" value="role_id"> Change job${roleSelect()}</label><label><input type="checkbox" name="fields" value="comments"> Replace comments<textarea name="comments" maxlength="2000"></textarea></label>`,f=>stageChange(()=>stageBulk(brands[0],{mode:"edit",ids:keys.map(k=>Number(k.split(":")[1])),fields:f.getAll("fields"),label:f.get("label"),role_id:Number(f.get("role_id")),comments:f.get("comments")})));
    }
    function plannerCommand(cmd,b) {
        const brand=Number(b.dataset.brand),id=Number(b.dataset.id);
        root.querySelectorAll(".wf-menu[open]").forEach(m=>m.open=false);
        if(cmd==="saveDraft")saveDraft().catch(err=>notice(err.message,true));
        else if(cmd==="clearLog"){
            const panel=b.closest(".wf-log-panel");
            panel.querySelectorAll("[data-log-filter]").forEach(input=>input.value="");
            panel.querySelectorAll("[data-field-index]").forEach(input=>input.checked=true);
            filterLog(panel);
        }
        else if(cmd==="calDay")changeCalendar(b.dataset.date,false,true);
        else if(cmd==="calToday")changeCalendar(localDateToday(),true,true);
        else if(cmd==="calRefresh")changeCalendar(calendar.day,true);
        else if(cmd==="calNext"||cmd==="calPrev")changeCalendar(monthStep(calendar.month,cmd==="calNext"?1:-1)+"-01",true);
        else if(cmd==="dailyMetrics"){state.metrics=!state.metrics;render();}
        else if(cmd==="refresh")discardThen("Refresh schedule",()=>load());
        else if(cmd==="display")displayDialog();
        else if(cmd==="columns")columnsDialog();
        else if(cmd==="columnUp"||cmd==="columnDown") {const row=b.closest(".wf-column-option"),parent=row.parentElement;if(cmd==="columnUp"&&row.previousElementSibling)parent.insertBefore(row,row.previousElementSibling);if(cmd==="columnDown"&&row.nextElementSibling)parent.insertBefore(row.nextElementSibling,row);}
        else if(cmd==="toggleLayout"){state.layout=state.layout==="gantt"?"table":"gantt";rememberView();render();}
        else if(cmd==="zoom"){state.zoom=b.dataset.value;rememberView();render();}
        else if(cmd==="sort"){state.sort=state.sort==="asc"?"desc":"asc";rememberView();render();}
        else if(cmd==="toggleOpen"){state.openExpanded=!state.openExpanded;render();}
        else if(cmd==="dock"){if(b.dataset.value==="coverage"&&state.mode==="day")coverageView.day=state.day;state.dock=state.dock===b.dataset.value?"":b.dataset.value;render();}
        else if(cmd==="expandDock"){state.dockExpanded=!state.dockExpanded;render();}
        else if(cmd==="closeDock"){state.dock="";render();}
        else if(cmd==="undo"){if(state.history.length){state.redo.push(snapshot());restoreSnapshot(state.history.pop());render();}}
        else if(cmd==="redo"){if(state.redo.length){state.history.push(snapshot());restoreSnapshot(state.redo.pop());render();}}
        else if(cmd==="focusDay"){state.day=coverageView.day=b.dataset.date;state.mode="day";render();}
        else if(cmd==="previousDay"||cmd==="nextDay"){const day=addDays(state.day,cmd==="previousDay"?-1:1);if(monday(day)===$("wfWeek").value){state.day=coverageView.day=day;render();}}
        else if(cmd==="cellAdd"){if(brand)shiftEditor(brand,0,b.dataset.date,Number(b.dataset.staff),Number(b.dataset.job));else forCell("Choose kitchen",{staff:Number(b.dataset.staff)},k=>shiftEditor(k,0,b.dataset.date,Number(b.dataset.staff)));}
        else if(cmd==="copySelected")copySelected(b.dataset.key||"");
        else if(cmd==="pasteCell")placeShift(state.clipboard,state.focusCell,true);
        else if(cmd==="autoBreak")autoBreak();
        else if(cmd==="catalogue"){requireSaved();pickKitchen("Kitchen catalogue",catalogueDialog);}
        else if(cmd==="paycode")pickKitchen("Choose kitchen",k=>payCodeEditor(k));
        else if(cmd==="overrideCode")payCodeEditor(brand,{},id);
        else if(cmd==="cellCode"){
            const cell={...state.focusCell};
            forCell("Choose kitchen",cell,k=>payCodeEditor(k,cell));
        }
        else if(cmd==="generate"){requireSaved();pickKitchen("Generate schedule",suggestCover);}
        else if(cmd==="multi")pickKitchen("Choose kitchen for multi-edit",multiEdit);
        else if(cmd==="cellRequest"||cmd==="cellAvailability") {
            requireSaved();
            const cell={...state.focusCell};
            forCell("Choose kitchen",cell,k=>basicForm(cmd==="cellRequest"?"request":"availability",k,cell));
        }
        else if(cmd==="editSelected")editSelected();
        else if(cmd==="deleteSelected"){bulk();const form=$("wfForm");if($("wfDialog").open&&form?.elements.mode)form.elements.mode.value="delete";}
        else if(cmd==="posting"){requireSaved();pickKitchen("Manage posting",postingDialog);}
        else if(cmd==="templates"){requireSaved();pickKitchen("Shift templates",templatesDialog);}
        else if(cmd==="deleteTemplate"){requireSaved();dialog("Remove template","<p>Remove this template? Its definition remains in the audit history.</p>",()=>mutate(brand,{action:"remove_template",id}));}
        else if(cmd==="hours"){dialog("Hours of operation",state.datasets.map(d=>`<h3>${esc(kitchen(d.brand_id).name)}</h3>${Array.from({length:7},(_,i)=>{const day=addDays(d.week,i),f=d.forecasts.find(f=>f.day===day);return `<p>${esc(labelDay(day))}: ${f?.opens_at?esc(f.opens_at.slice(0,5)+" – "+(f.closes_at||"").slice(0,5)):"Not entered"}</p>`;}).join("")}`).join(""),()=>$("wfDialog").close());$("wfForm").querySelector("[type=submit]").textContent="Done";}
        else if(cmd==="showRequest"){state.tab="requests";$("wfDialog").close();render();}
        else return false;
        return true;
    }
    function cellData(cell){return {date:cell.dataset.cellDate,staff:Number(cell.dataset.cellStaff),brand:Number(cell.dataset.cellBrand),job:Number(cell.dataset.cellJob)};}
    function installPlannerEvents() {
        root.addEventListener("focusin",e=>{const cell=e.target.closest("[data-cell-date]");if(cell)state.focusCell=cellData(cell);});
        root.addEventListener("dragstart",e=>{const el=e.target.closest("[data-shift-key]");if(!el||state.snapshot!=="draft"||state.busy)return;e.dataTransfer.setData("text/plain",el.dataset.shiftKey);e.dataTransfer.effectAllowed="copyMove";const s=findShift(el.dataset.shiftKey);state.drag=s?{brand:s.brand_id,shift:clone(s)}:null;});
        root.addEventListener("dragover",e=>{if(!state.drag||state.busy)return;const cell=e.target.closest("[data-cell-date]");if(cell){e.preventDefault();e.dataTransfer.dropEffect=e.altKey?"copy":"move";cell.classList.add("wf-drop-target");}});
        root.addEventListener("dragleave",e=>e.target.closest("[data-cell-date]")?.classList.remove("wf-drop-target"));
        root.addEventListener("drop",e=>{const cell=e.target.closest("[data-cell-date]");if(!cell||!state.drag||state.busy||state.snapshot!=="draft")return;e.preventDefault();root.querySelectorAll(".wf-drop-target").forEach(el=>el.classList.remove("wf-drop-target"));try{placeShift(state.drag,cellData(cell),e.altKey);}catch(err){notice(err.message,true);}state.drag=null;});
        root.addEventListener("dragend",()=>{state.drag=null;root.querySelectorAll(".wf-drop-target").forEach(el=>el.classList.remove("wf-drop-target"));});
        root.addEventListener("contextmenu",e=>{const cell=e.target.closest("[data-cell-date]"),shift=e.target.closest("[data-shift-key]");if(!cell||state.busy||state.snapshot!=="draft")return;e.preventDefault();root.querySelector(".wf-context-menu")?.remove();state.focusCell=cellData(cell);const box=document.createElement("div");box.className="wf-context-menu";box.setAttribute("role","menu");if(shift){state.selected=new Set([shift.dataset.shiftKey]);
            root.querySelectorAll("[data-select]").forEach(input=>{
                input.checked=input.dataset.select===shift.dataset.shiftKey;
                input.closest(".wf-shift").classList.toggle("is-selected",input.checked);
            });
            root.querySelectorAll(".wf-grid-toolbar [data-command=bulk]").forEach(button=>button.textContent="Selected actions (1)");
            const [brand,id]=shift.dataset.shiftKey.split(":");box.innerHTML=`<button type="button" data-command="edit" data-brand="${brand}" data-id="${id}">Edit shift</button>${findShift(shift.dataset.shiftKey)?.staff_id?`<button type="button" data-command="overrideCode" data-brand="${brand}" data-id="${id}">Override with pay code</button>`:""}<button type="button" data-command="copySelected" data-key="${shift.dataset.shiftKey}">Copy shift</button><button type="button" data-command="editSelected">Label / job / comments</button><button type="button" data-command="deleteSelected">Delete from draft</button>`;}else box.innerHTML=`<button type="button" data-command="cellAdd" data-date="${state.focusCell.date}" data-staff="${state.focusCell.staff}" data-brand="${state.focusCell.brand}" data-job="${state.focusCell.job}">Add shift</button>${state.focusCell.staff?'<button type="button" data-command="cellCode">Add pay code</button><button type="button" data-command="cellAvailability">Record availability</button><button type="button" data-command="cellRequest">Enter time off</button>':""}${state.clipboard?'<button type="button" data-command="pasteCell">Paste shift</button>':""}`;box.style.left=Math.max(8,Math.min(e.clientX,window.innerWidth-240))+"px";box.style.top=Math.max(8,Math.min(e.clientY,window.innerHeight-265))+"px";root.append(box);box.querySelector("button").focus();});
        document.addEventListener("click",e=>{if(!e.target.closest(".wf-context-menu"))root.querySelector(".wf-context-menu")?.remove();if(!e.target.closest(".wf-menu"))root.querySelectorAll(".wf-menu[open]").forEach(m=>m.open=false);});
        root.addEventListener("keydown",e=>{if(e.target.closest("input,textarea,select,dialog")||state.busy)return;try{if(e.key==="Escape"){root.querySelector(".wf-context-menu")?.remove();return;}if(state.snapshot!=="draft")return;const mod=e.ctrlKey||e.metaKey;if(mod&&e.key.toLowerCase()==="s"){e.preventDefault();saveDraft();}else if(mod&&e.key.toLowerCase()==="c"){e.preventDefault();copySelected();}else if(mod&&e.key.toLowerCase()==="v"&&state.focusCell){e.preventDefault();placeShift(state.clipboard,state.focusCell,true);}else if(mod&&e.key.toLowerCase()==="z"){e.preventDefault();plannerCommand(e.shiftKey?"redo":"undo",{dataset:{}});}else if(e.key==="Delete"&&state.selected.size){e.preventDefault();bulk();if($("wfDialog").open&&$("wfForm")?.elements.mode)$("wfForm").elements.mode.value="delete";}}catch(err){notice(err.message,true);}});
        window.addEventListener("beforeunload",e=>{if(dirtyCount()){e.preventDefault();e.returnValue="";}});
    }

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
    restoreView();
    installPlannerEvents();
    window.setInterval(updateClock,60000);
    init();
})();

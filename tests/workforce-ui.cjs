/* Dev-only DOM workflow checks. Install jsdom outside the deployed app. */
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
require("./rota-share.cjs");
let html = fs.readFileSync(__dirname + "/../admin/workforce.php", "utf8");
html = html.slice(
    html.indexOf('<section id="workforce"'),
    html.indexOf("<script src="),
);
html = html.replace(/<\?=[\s\S]*?\?>/g, "test");
const dom = new JSDOM(html, {
    url: "http://localhost/admin/workforce.php",
    runScripts: "outside-only",
    pretendToBeVisual: true,
});
const w = dom.window;
w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
};
w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
};
const errors = [];
w.addEventListener("error", (e) => errors.push(e.error));
const calls = [];
const kitchen = {
    id: 1,
    name: "Kitchen Alpha",
    area_id: 1,
    area: "Area North",
};
const base = {
    week: "2026-12-14",
    version: 1,
    published_version: null,
    posted_at: null,
    shifts: [
        {
            id: 1,
            brand_id: 1,
            staff_id: 1,
            staff_name: "Alex Example",
            role_id: 1,
            job: "Cook",
            label: "Morning",
            comments: "",
            starts_at: "2026-12-14 09:00:00",
            ends_at: "2026-12-14 17:00:00",
            paid_minutes: 480,
            hourly_rate: 14,
            segments: [
                {
                    type: "regular",
                    brand_id: 1,
                    role_id: 1,
                    start: "2026-12-14 09:00:00",
                    end: "2026-12-14 17:00:00",
                },
            ],
        },
    ],
    published: [],
    staff: [
        { id: 1, name: "Alex Example", hourly_rate: 14 },
        { id: 2, name: "Sam Sample", hourly_rate: 14 },
    ],
    requests: [],
    availability: [],
    demand: [
        {
            id: 1,
            brand_id: 1,
            role_id: 1,
            starts_at: "2026-12-14 09:00:00",
            ends_at: "2026-12-14 17:00:00",
            required_people: 2,
        },
    ],
    rules: {
        max_shift_minutes: 960,
        min_rest_minutes: 660,
        max_week_minutes: 2880,
    },
    violations: [{severity:"warning",shift_id:1,message:"Synthetic rest warning."},{severity:"warning",staff_id:2,message:"Synthetic week warning."}],
    catalogue: {
        installed:true,
        codes:[
            {id:10, name:"Paid training",short_name:"TRAIN",paid:1},
            {id:11, name:"Unpaid absence",short_name:"ABS",paid:0},
        ],
        profiles:[{id:20,name:"Kitchen lead"}],
        holders:[{staff_id:1,profile_id:20,valid_from:"2026-01-01",valid_until:"2026-12-14",active:1,revision:1}],
        hourly:{"2026-12-14":Array.from({length:24},(_,i)=>i===12?100:0)},
    },
    forecasts: [{day:"2026-12-14",forecast_sales:100,opens_at:"09:00",closes_at:"17:00"}],
    sales_history:[{day:"2026-12-07",actual_sales:80},{day:"2026-11-30",actual_sales:120},{day:"2026-12-08",actual_sales:300}],
    templates: [{id:17,name:"Late opening",payload:JSON.stringify({role_id:1,label:"Late",comments:"Example",segments:[{type:"regular",brand_id:1,role_id:1,start_local:"2026-12-07T12:30",end_local:"2026-12-07T19:30"}]})}],
    audit: [{id:5,actor:"Example manager",created_at:"2026-12-14 09:00:00",action:"save_shift",entity_id:1,before_data:"null",after_data:JSON.stringify({staff_id:1,starts_at:"2026-12-14 09:00:00",ends_at:"2026-12-14 17:00:00",segments:"[]",label:"<b>Opening</b>"})}],
    actuals: [],
};
// The fixture is independent of the current calendar week.
w.Date=class extends Date {
    constructor(...args){super(...(args.length?args:["2026-12-16T11:00:00Z"]));}
};
base.shifts.push({...structuredClone(base.shifts[0]),id:2,staff_id:null,staff_name:null});
let refuseSave=false, fixtureRole="area_manager";
w.fetch = async (url, opt) => {
    const p =
        opt.method === "POST"
            ? JSON.parse(opt.body)
            : Object.fromEntries(
                  new URL(url, "http://localhost/admin/").searchParams,
              );
    calls.push(p);
    if(p.action==="absence_calendar")return {ok:true,json:async()=>[
        {id:8,staff_id:1,staff_name:"Alex Example",starts_on:"2026-12-14",ends_on:"2026-12-15",paycode:"Holiday",status:"approved"},
        {id:9,staff_id:1,staff_name:"Alex Example",starts_on:"2026-12-14",ends_on:"2026-12-14",paycode:"Training",status:"pending"},
        {id:10,staff_id:2,staff_name:"Sam Sample",starts_on:"2026-12-14",ends_on:"2026-12-14",paycode:"Personal",status:"submitted"}
    ]};
    if(p.action==="suggest")return {ok:true,json:async()=>({version:1,proposals:[
        {id:2,staff_id:2,role_id:1,starts_at:"2026-12-14 09:00:00",ends_at:"2026-12-14 17:00:00",minutes:480,cost:11200,preference:1},
        {id:0,staff_id:1,role_id:1,starts_at:"2026-12-15 10:00:00",ends_at:"2026-12-15 12:00:00",minutes:120,cost:2800,preference:0}
    ]})};
    if(p.action==="save_workspace"&&refuseSave)
        return {ok:false,json:async()=>({error:"Another manager changed this week."})};
    const payload =
        p.action === "bootstrap"
            ? {
                  role: fixtureRole,
                  kitchens: [kitchen],
                  roles: [{ id: 1, name: "Cook" }],
                  timezone: "Europe/London",
              }
            : opt.method === "POST"
              ? { message: "Saved test draft" }
              : p.week===base.week ? base : {...base,week:p.week,shifts:[],forecasts:[],demand:[]};
    return { ok: true, json: async () => structuredClone(payload) };
};
w.print = () => {};
const config=w.document.createElement("script");
config.id="rota-share-config";
config.type="application/json";
config.textContent=JSON.stringify({zone:"Europe/London",user:"Test Owner",logo:[]});
w.document.body.append(config);
w.eval(fs.readFileSync(__dirname+"/../assets/rota-share.js","utf8"));
w.eval(fs.readFileSync(__dirname + "/../assets/workforce.js", "utf8"));
const wait = () => new Promise((r) => setTimeout(r, 20));
const $ = (id) => w.document.getElementById(id);
const click = (selector, scope = w.document) => {
    const el = scope.querySelector(selector);
    assert(el, selector + " exists");
    el.click();
};
(async () => {
    await wait();
    assert.equal($("wfArea").value, "1");
    assert.match($("scopeDescription").textContent, /area manager/);
    assert.equal($("accessLink").hidden, true);
    assert.match($("wfContent").textContent, /Alex Example/);
    for (const tab of [
        "coverage",
        "requests",
        "availability",
        "forecast",
        "audit",
        "schedule",
    ]) {
        click(`[data-tab="${tab}"]`);
        assert($("wfContent").innerHTML.length > 30);
    }
    $("wfGroup").value = "job";
    $("wfGroup").dispatchEvent(new w.Event("change", { bubbles: true }));
    assert.match($("wfContent").textContent, /Cook/);
    const choose = (id,value) => {
        $(id).value=value;
        $(id).dispatchEvent(new w.Event("change",{bubbles:true}));
    };
    const command = cmd=>click(`[data-command="${cmd}"]`);
    const submit = async () => {
        $("wfForm").dispatchEvent(new w.Event("submit",{bubbles:true,cancelable:true}));
        await wait();
    };
    const posts=()=>calls.filter(p=>p.csrf);
    const hasPending=()=>!w.document.querySelector('[data-command="saveDraft"]').disabled;
    assert.equal(w.document.querySelectorAll(".wf-location-row").length,1);
    assert.equal(w.document.querySelectorAll(".wf-hour-ruler span").length,42);
    command("print");
    const preview=()=>$("rota-share").querySelector(".rs-paper").textContent;
    assert.match(preview(),/09:00 - 17:00/);
    assert.match(preview(),/Draft schedule/);
    assert(!preview().includes("£") && !preview().includes("Synthetic rest warning"));
    const select=$("rota-share").querySelector("select");
    select.value="2026-12-13";
    select.dispatchEvent(new w.Event("change"));
    await wait();
    assert.match(preview(),/13\/12\/2026/);
    assert.match(preview(),/19\/12\/2026/);
    assert(!preview().includes("20/12/2026"));
    assert(calls.some(p=>p.week==="2026-12-07" && Number(p.brand_id)===1));
    click('#rota-share [data-action="back"]');
    choose("wfSnapshot","posted");
    command("print");
    assert.match(preview(),/No posted schedule/);
    assert(!preview().includes("09:00 - 17:00"),"Unposted draft must not leak into the posted rota");
    click('#rota-share [data-action="back"]');
    choose("wfSnapshot","draft");
    w.dispatchEvent(new w.Event("beforeprint"));
    assert.match(preview(),/09:00 - 17:00/);
    w.dispatchEvent(new w.Event("afterprint"));
    assert(!$("rota-share") && !posts().length);
    const stacked=w.document.querySelectorAll('.wf-cell[data-cell-date="2026-12-14"] .wf-shift');
    assert.equal(stacked.length,2);
    assert.notEqual(stacked[0].style.top,stacked[1].style.top);
    click('[data-select="1:1"]');
    command("copySelected");
    const target=w.document.querySelector('[data-cell-date="2026-12-15"]');
    target.focus();
    target.dispatchEvent(new w.KeyboardEvent("keydown",{key:"v",ctrlKey:true,bubbles:true}));
    assert.match($("wfForm").textContent,/Alex Example/);
    await submit();
    assert.equal(hasPending(),true);
    command("undo");
    assert.equal(hasPending(),false);
    choose("wfGroup","employee");
    choose("wfMode","day");
    command("dailyMetrics");
    assert.equal(w.document.querySelectorAll(".wf-metric-row").length,3);
    assert.equal(w.document.querySelectorAll(".wf-hour-ruler span").length,24);
    assert.equal(w.document.querySelectorAll(".wf-metric-track .short").length,8);
    choose("wfInterval","15");
    assert.equal(w.document.querySelectorAll(".wf-hour-ruler span").length,96);
    assert.equal(w.document.querySelectorAll(".wf-metric-track .short").length,32);
    choose("wfDay","2026-12-16");
    command("add");
    assert.equal($("wfForm").querySelector("[name=start_local]").value,"2026-12-16T09:00");
    command("close");
    choose("wfMode","week");
    for (const dock of ["coverage","indicators","audit","rules","absence"]) {
        click(`[data-command="dock"][data-value="${dock}"]`);
        assert.match($("wfDockPanel").textContent,/All loaded kitchens/);
    }
    await wait();
    assert.equal(w.document.querySelectorAll(".wf-month").length,3);
    const calDay=day=>w.document.querySelector('[data-command="calDay"][data-date="'+day+'"]');
    assert.equal(calDay("2026-12-14").querySelector("b").textContent,"2");
    choose("wfCalendarStatus","booked");
    assert.equal(calDay("2026-12-14").querySelector("b").textContent,"1");
    assert.match($("wfAbsences").textContent,/Holiday/);
    calDay("2026-12-14").dispatchEvent(new w.KeyboardEvent("keydown",{bubbles:true,key:"ArrowRight"}));
    assert.equal(w.document.activeElement.dataset.date,"2026-12-15");
    command("calNext");
    await wait();
    assert.equal($("wfCalendarMonth").value,"2027-01");
    command("calRefresh");
    await wait();
    assert.equal(calls.filter(p=>p.action==="absence_calendar").length,3);
    const dock=key=>click('[data-command="dock"][data-value="'+key+'"]');
    dock("coverage");
    assert.equal(w.document.querySelectorAll(".wf-bar-pair").length,24);
    const chart=(key,value)=>{
        const el=w.document.querySelector('[data-chart="'+key+'"]');
        el.value=value;
        el.dispatchEvent(new w.Event("change",{bubbles:true}));
    };
    chart("day","2026-12-14");
    assert.equal(w.document.querySelectorAll(".wf-bar-pair b").length,8);
    chart("job","1");
    chart("step","15");
    assert.equal(w.document.querySelectorAll(".wf-bar-pair").length,96);
    assert.equal(w.document.querySelectorAll(".wf-bar-pair b").length,32);
    click('[data-chart="scheduled"]');
    assert.equal(w.document.querySelectorAll(".wf-bar-pair .wf-assigned").length,0);
    assert(w.document.querySelector('[data-chart="target"]').disabled);
    click('[data-chart="scheduled"]');
    dock("audit");
    assert.match($("wfDockPanel").textContent,/Alex Example/);
    assert.equal(w.document.querySelector(".wf-log-panel pre b"),null);
    const searchLog=value=>{
        const el=w.document.querySelector('[data-log-filter="query"]');
        el.value=value;
        el.dispatchEvent(new w.Event("input",{bubbles:true}));
    };
    searchLog("missing");
    assert.equal(w.document.querySelector("[data-match-count]").textContent,"0 of 1");
    command("clearLog");
    assert.equal(w.document.querySelector("[data-match-count]").textContent,"1 of 1");
    click('[data-field-index="1"]');
    assert(w.document.querySelector(".wf-log-panel tbody td:nth-child(2)").hidden);
    dock("rules");
    searchLog("Sam");
    assert.equal(w.document.querySelector("[data-match-count]").textContent,"1 of 2");
    assert.equal($("wfSearch").value,"");
    command("closeDock");
    command("toggleLayout");
    assert.equal(w.document.querySelector(".wf-gantt"),null);
    command("toggleLayout");
    choose("wfSnapshot","posted");
    assert.equal(w.document.querySelector('[data-command="add"]').disabled,true);
    choose("wfSnapshot","draft");
    const emptyCell=()=>w.document.querySelector('[data-cell-staff="2"][data-cell-date="2026-12-19"]');
    const context=()=>emptyCell().dispatchEvent(new w.MouseEvent("contextmenu",{bubbles:true,cancelable:true}));
    const fields=()=>$("wfForm").elements;
    const submitForm=async()=>{
        await submit();
        if($("dialogError")?.textContent)throw new Error($("dialogError").textContent);
    };
    const editField=(el,value)=>{
        el.value=value;
        el.dispatchEvent(new w.Event("change",{bubbles:true}));
    };
    const openAssigned=()=>click('[data-shift-key="1:1"] [data-command="edit"]');
    command("generate");
    assert.equal($("wfGapLimits").hidden,true);
    editField(fields().mode,"demand");
    assert.equal($("wfGapLimits").hidden,false);
    fields().budget.value="145";
    await submitForm();
    assert.match($("wfPlanTotals").textContent,/2 selected · 10:00/);
    click("#wfRevisePlan");
    assert.equal(fields().budget.value,"145");
    await submitForm();
    command("close");
    assert.equal(hasPending(),false);
    command("generate");
    editField(fields().mode,"demand");
    await submitForm();
    click('[name="pick"][value="1"]');
    assert.match($("wfPlanTotals").textContent,/1 selected · 08:00/);
    await submitForm();
    assert.match($("wfSavedState").textContent,/1 unsaved/);
    command("undo");
    assert.equal(hasPending(),false);
    command("generate");
    editField(fields().mode,"demand");
    await submitForm();
    await submitForm();
    assert.match($("wfSavedState").textContent,/2 unsaved/);
    command("undo");
    assert.equal(hasPending(),false);
    assert.equal(posts().length,0);
    command("catalogue");
    assert.match($("wfForm").textContent,/Kitchen lead/);
    assert.equal($("wfForm").querySelector("[data-setup]"),null);
    command("close");
    openAssigned();
    editField(fields().profile_id,"20");
    fields().tag.value="Example <tag>";
    command("autoBreak");
    assert.equal($("segments").children.length,3);
    assert.equal($("segments").querySelectorAll('[name="profile_id"]')[2].value,"20");
    assert.equal($("segments").querySelector('[name="tag"]').value,"Example <tag>");
    assert.match($("wfSpan").textContent,/Paid 07:30/);
    command("autoBreak");
    assert.match($("dialogError").textContent,/already exists/);
    command("close");
    assert.equal(hasPending(),false);
    openAssigned();
    editField(fields().profile_id,"20");
    fields().staff_id.value="2";
    await submit();
    assert.match($("dialogError").textContent,/valid Kitchen lead/);
    assert.equal(hasPending(),false);
    command("close");
    openAssigned();
    fields().profile_id.value="20";
    fields().repeat_days.value="2";
    await submit();
    assert.match($("dialogError").textContent,/valid Kitchen lead/);
    assert.equal(hasPending(),false);
    command("close");
    const override=()=>{
        w.document.querySelector('[data-shift-key="1:1"]').dispatchEvent(new w.MouseEvent("contextmenu",{bubbles:true,cancelable:true}));
        command("overrideCode");
    };
    override();
    fields().code.value="10";
    await submitForm();
    assert.match($("wfForm").textContent,/Open shift/);
    command("close");
    assert.equal(hasPending(),false);
    override();
    fields().code.value="11";
    editField(fields().mode,"partial");
    editField(fields().start,"2026-12-14T11:00");
    fields().minutes.value="90";
    await submitForm();
    assert.match($("wfForm").textContent,/Paid 06:30/);
    assert.match($("wfForm").textContent,/11:00–12:30/);
    await submitForm();
    assert.match($("wfSavedState").textContent,/2 unsaved/);
    assert.match(w.document.querySelector('[data-shift-key="1:1"]').textContent,/Unpaid absence/);
    assert.equal(w.document.querySelectorAll(".wf-segment-strip .paycode").length,1);
    choose("wfMode","day");
    choose("wfDay","2026-12-14");
    assert.equal(w.document.querySelectorAll(".wf-sales-row").length,2);
    assert(w.document.querySelector(".wf-peak-band"));
    if(!$("wfContent").querySelector(".wf-metric-row"))command("dailyMetrics");
    choose("wfInterval","60");
    const scheduled=()=>w.document.querySelectorAll(".wf-metric-row")[1].querySelectorAll(".wf-metric-track span");
    assert.equal(scheduled()[10].textContent,"1");
    assert.equal(scheduled()[11].textContent,"0");
    assert.equal(scheduled()[13].textContent,"1");
    command("undo");
    assert.equal(scheduled()[11].textContent,"1");
    override();
    fields().code.value="10";
    editField(fields().mode,"half");
    fields().cover.checked=false;
    await submitForm();
    assert.match($("wfForm").textContent,/09:00–13:00/);
    await submitForm();
    assert.equal(scheduled()[9].textContent,"0");
    assert.equal(scheduled()[14].textContent,"1");
    command("columns");
    for(const key of ["staffed","credit","paid","profiles"])click('[name="column"][value="'+key+'"]');
    await submitForm();
    const row=w.document.querySelector('[data-shift-key="1:1"]').closest("tr");
    const cells=[...row.querySelectorAll("td.wf-data-column")].map(x=>x.textContent);
    assert.deepEqual(cells.slice(0,3),["04:00","04:00","08:00"]);
    assert.match(cells[3],/Kitchen lead/);
    assert.match($("wfStats").textContent,/04:00Paid 08:00/);
    command("undo");
    choose("wfMode","week");
    context();
    command("cellCode");
    assert.equal(fields().staff_id.value,"2");
    assert.equal(fields().start.value,"2026-12-19T09:00");
    fields().code.value="11";
    fields().repeat.value="2";
    await submitForm();
    assert.match($("wfForm").textContent,/Paid 00:00/);
    await submitForm();
    assert.equal(w.document.querySelectorAll(".has-code").length,2);
    command("undo");
    assert.equal(posts().length,0);
    assert.equal(hasPending(),false);
    context();
    command("cellRequest");
    assert.equal($("wfForm").elements.staff_id.value,"2");
    assert.equal($("wfForm").elements.starts_on.value,"2026-12-19");
    command("close");
    context();
    command("cellAvailability");
    assert.equal($("wfForm").elements.staff_id.value,"2");
    assert.equal($("wfForm").elements.first.value,"2026-12-19");
    click("#wfNewInterval");
    assert.equal($("wfIntervals").children.length,2);
    command("removeInterval");
    assert.equal($("wfIntervals").children.length,1);
    command("close");
    assert.equal(posts().length,0);
    command("multi");
    $("wfForm").elements.kind.value="assigned";
    $("wfForm").elements.within.value="11:30";
    await submit();
    assert.equal($("wfForm").querySelectorAll("[name=match]").length,1);
    click("#wfAllMatches");
    await submit();
    $("wfForm").elements.days.value="1";
    $("wfForm").elements.start.value="08:30";
    $("wfForm").elements.note.value="Example comment";
    await submit();
    assert.match($("wfDialogTitle").textContent,/Review/);
    assert.match($("wfForm").textContent,/2026-12-15 08:30/);
    assert.match($("wfForm").textContent,/Example comment/);
    assert.equal(hasPending(),false);
    await submit();
    assert.equal(hasPending(),true);
    assert.equal(posts().length,0);
    command("undo");
    assert.equal(hasPending(),false);
    click('[data-cell-staff="2"][data-cell-date="2026-12-19"] .wf-add');
    const f = $("wfForm");
    assert.equal(f.elements.staff_id.value,"2");
    assert.equal(f.querySelectorAll(".wf-segment").length,1);
    f.querySelector(".wf-break-time").value="12:00";
    command("splitBreak");
    assert.equal(f.querySelectorAll(".wf-segment").length,3);
    assert.match($("wfSpan").textContent,/08:00.*Paid 07:30.*Break 00:30/);
    const adjust=(i,key,shiftKey=false)=>$("wfSpan").querySelector('[data-boundary="'+i+'"]').dispatchEvent(new w.KeyboardEvent("keydown",{key,shiftKey,bubbles:true,cancelable:true}));
    assert.equal($("wfSpan").querySelectorAll('[role="slider"]').length,2);
    adjust(0,"ArrowRight",true);
    assert.match($("wfSpan").textContent,/Paid 07:45.*Break 00:15/);
    assert.equal(f.querySelectorAll("[name=end_local]")[0].value,"2026-12-19T12:15");
    assert.equal(f.querySelectorAll("[name=start_local]")[1].value,"2026-12-19T12:15");
    adjust(1,"ArrowRight");
    assert.match($("wfSpan").textContent,/Paid 07:44.*Break 00:16/);
    adjust(0,"End");
    assert.match($("wfSpan").textContent,/Break 00:01/);
    $("wfTemplateQuery").value="missing";
    $("wfTemplateQuery").dispatchEvent(new w.Event("input",{bubbles:true}));
    assert.equal(f.querySelector('[data-command="templateLoad"]').disabled,true);
    $("wfTemplateQuery").value="late";
    $("wfTemplateQuery").dispatchEvent(new w.Event("input",{bubbles:true}));
    command("templateLoad");
    assert.equal(f.querySelector("[name=start_local]").value,"2026-12-19T12:30");
    assert.equal(f.elements.staff_id.value,"2");
    assert.equal(f.elements.label.value,"Late");
    command("close");
    assert.equal(hasPending(),false);
    assert.equal(posts().length,0);
    command("add");
    $("wfForm").elements.staff_id.value="2";
    $("wfForm").querySelector(".wf-break-time").value="12:00";
    command("splitBreak");
    await submit();
    assert.equal($("wfDialog").open,false,$("dialogError").textContent);
    assert.equal(hasPending(),true);
    assert.equal(posts().length,0);
    command("undo");
    assert.equal(hasPending(),false);
    command("redo");
    assert.equal(hasPending(),true);
    command("publish");
    assert.equal($("wfDialog").open,false);
    assert.equal(posts().length,0);
    command("refresh");
    assert.match($("wfForm").textContent,/Discard/);
    command("close");
    assert.equal(hasPending(),true);
    refuseSave=true;
    command("saveDraft");
    await wait();
    assert.match($("wfNotice").textContent,/pending changes/);
    assert.equal(hasPending(),true);
    refuseSave=false;
    command("saveDraft");
    await wait();
    const save=posts().at(-1);
    assert.equal(save.action,"save_workspace");
    assert.equal(save.csrf,"test");
    assert.equal(save.batches.length,1);
    const batch=save.batches[0];
    assert.equal(batch.brand_id,1);
    assert.equal(batch.version,1);
    assert.equal(batch.changes.length,1);
    assert.equal(batch.changes[0].staff_id,2);
    assert.deepEqual(batch.changes[0].segments.map(s=>s.type),["regular","break","regular"]);
    assert.equal(batch.changes[0].segments[1].start_local,"2026-12-14T12:00");
    assert.equal(hasPending(),false);
    command("publish");
    assert.match($("wfForm").textContent,/No|not connected/);
    $("wfForm").querySelector("[name=confirmed]").checked=true;
    await submit();
    assert(calls.find(p=>p.action==="publish"&&p.confirmed==="1"));
    context();
    command("cellAvailability");
    $("wfForm").elements.last.value="2026-12-20";
    await submit();
    const availability=posts().at(-1);
    assert.equal(availability.action,"availability_series");
    assert.equal(availability.intervals.length,2);
    assert.equal(availability.intervals[1].end_local,"2026-12-20T17:00");
    click('[data-tab="forecast"]');
    command("forecast");
    assert.equal($("wfSalesHours").querySelectorAll("input").length,24);
    assert.match($("wfForecastDetail").textContent,/across 2 matching/);
    assert.equal($("wfUseEstimate").disabled,true);
    click("#wfUseHours");
    click("#wfUseEstimate");
    assert.equal(fields().forecast_sales.value,"100.00");
    click("#wfUseHours");
    fields().opens_at.value="09:30";
    fields().closes_at.value="11:00";
    click("#wfSpreadSales");
    assert.equal(fields().hourly_amount[9].value,"33.33");
    assert.equal(fields().hourly_amount[10].value,"66.67");
    await submitForm();
    assert.equal(posts().at(-1).hourly_sales.length,24);
    assert.equal(posts().at(-1).hourly_sales[10],"66.67");
    click('[data-tab="schedule"]');
    for (const [week,sunday,ticks] of [["2026-03-23","2026-03-29",23],["2026-10-19","2026-10-25",25]]) {
        $("wfWeek").value=week;
        $("wfFilters").dispatchEvent(new w.Event("submit",{bubbles:true,cancelable:true}));
        await wait();
        choose("wfMode","day");
        choose("wfInterval","60");
        choose("wfDay",sunday);
        assert.equal(w.document.querySelectorAll(".wf-hour-ruler span").length,ticks);
        dock("coverage");
        assert.equal(w.document.querySelectorAll(".wf-bar-pair").length,ticks*4);
        command("closeDock");
        click('[data-tab="forecast"]');
        command("forecast");
        assert.equal($("wfSalesHours").querySelectorAll("input").length,ticks);
        command("close");
        click('[data-tab="schedule"]');
    }
    fixtureRole="owner";
    const owner = new JSDOM(html,{url:"http://localhost/admin/workforce.php",runScripts:"outside-only",pretendToBeVisual:true}).window;
    try {
        owner.HTMLDialogElement.prototype.showModal=w.HTMLDialogElement.prototype.showModal;
        owner.HTMLDialogElement.prototype.close=w.HTMLDialogElement.prototype.close;
        owner.Date=w.Date;
        owner.fetch=w.fetch;
        owner.addEventListener("error",e=>errors.push(e.error));
        owner.eval(fs.readFileSync(__dirname+"/../assets/workforce.js","utf8"));
        await wait();
        const setup=action=>{
            click('[data-command="catalogue"]',owner.document);
            const form=owner.document.getElementById("wfForm");
            const select=(el,value)=>{
                el.value=value;
                el.dispatchEvent(new owner.Event("change",{bubbles:true}));
            };
            select(form.elements.action,action);
            return {form,select};
        };
        const {form,select}=setup("set_staff_profile");
        select(form.elements.staff_id,"1");
        select(form.elements.profile_id,"20");
        assert.equal(form.elements.revision.value,"1");
        assert.equal(form.elements.valid_until.value,"2026-12-14");
        form.elements.valid_until.value="2027-12-14";
        form.requestSubmit();
        await wait();
        assert.equal(posts().at(-1).action,"set_staff_profile");
        assert.equal(posts().at(-1).valid_until,"2027-12-14");
        assert.equal(posts().at(-1).name,undefined);
        const entry=setup("add_profile").form;
        entry.querySelector('[data-setup="add_profile"] input').value="First aid";
        entry.requestSubmit();
        await wait();
        assert.equal(posts().at(-1).action,"add_profile");
        assert.equal(posts().at(-1).name,"First aid");
        assert.equal(posts().at(-1).short_name,undefined);
        const code=setup("add_pay_code").form;
        code.elements.short_name.value="STUDY";
        code.querySelector('[data-setup="add_pay_code"] [name="name"]').value="Study leave";
        code.elements.paid.value="1";
        code.requestSubmit();
        await wait();
        assert.equal(posts().at(-1).action,"add_pay_code");
        assert.equal(posts().at(-1).name,"Study leave");
        assert.equal(posts().at(-1).paid,"1");
    } finally {
        owner.close();
    }
    assert.equal(errors.length, 0, String(errors));
    console.log(
        "PASS DOM workflows: coverage charts, absence calendar, audit filters, warning filters, cover generation, owner and manager catalogue, paid and staffed columns, automatic breaks, pay-code preview and cover, qualification expiry, sales forecasts, area, tabs, stacked bars, grouped paste, metrics, date-scoped cell actions, multi-edit review, availability repeats, clock changes, shift cancellation, breaks, undo/redo, failed draft retention and reviewed posting",
    );
})()
    .catch((e) => {
        console.error(e);
        process.exitCode = 1;
    })
    .finally(() => w.close());

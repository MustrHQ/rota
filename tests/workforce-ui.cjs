/* Dev-only DOM workflow checks. Install jsdom outside the deployed app. */
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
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
    violations: [],
    forecasts: [],
    templates: [],
    audit: [],
    actuals: [],
};
w.fetch = async (url, opt) => {
    const p =
        opt.method === "POST"
            ? JSON.parse(opt.body)
            : Object.fromEntries(
                  new URL(url, "http://localhost/admin/").searchParams,
              );
    calls.push(p);
    const payload =
        p.action === "bootstrap"
            ? {
                  role: "area_manager",
                  kitchens: [kitchen],
                  roles: [{ id: 1, name: "Cook" }],
                  timezone: "Europe/London",
              }
            : opt.method === "POST"
              ? { message: "Saved test draft" }
              : base;
    return { ok: true, json: async () => structuredClone(payload) };
};
w.print = () => {};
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
    $("wfMode").value = "day";
    $("wfMode").dispatchEvent(new w.Event("change", { bubbles: true }));
    assert($("wfDay"));
    $("wfMode").value = "week";
    $("wfMode").dispatchEvent(new w.Event("change", { bubbles: true }));
    click('[data-command="add"]');
    assert($("wfDialog").open);
    const f = $("wfForm");
    assert.equal(f.querySelectorAll(".wf-segment").length, 1);
    f.querySelector("[name=staff_id]").value = "2";
    f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
    await wait();
    const save = calls.find((p) => p.action === "save_shift");
    assert(save);
    assert.equal(save.staff_id, 2);
    assert.equal(save.brand_id, 1);
    assert.equal(save.version, 1);
    assert.equal(save.csrf, "test");
    assert.equal(save.segments.length, 1);
    assert.equal($("wfDialog").open, false);
    click('[data-command="publish"]');
    assert.match($("wfForm").textContent, /No|not connected/);
    $("wfForm").querySelector("[name=confirmed]").checked = true;
    $("wfForm").dispatchEvent(
        new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await wait();
    assert(calls.find((p) => p.action === "publish" && p.confirmed === "1"));
    assert.equal(errors.length, 0, String(errors));
    console.log(
        "PASS DOM workflows: default area, six tabs, grouping, daily timeline, shift form payload, publication review",
    );
})()
    .catch((e) => {
        console.error(e);
        process.exitCode = 1;
    })
    .finally(() => w.close());

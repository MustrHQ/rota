/* Only run against the disposable database served by workforce-http.py. */
const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");

async function checkLayout(page, width, height) {
    await page.setViewportSize({width, height});
    await page.selectOption("#wfMode", "week");
    const measure = () => page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        return {
            pageWidth: document.documentElement.scrollWidth,
            gridHeight: Math.round(rect(".wf-grid-wrap").height),
            gridRight: Math.round(rect(".wf-grid-wrap").right),
            dockBottom: Math.round(rect(".wf-dock").bottom),
            nameLeft: Math.round(rect(".wf-name-cell").left),
            header: getComputedStyle(document.querySelector(".topbar")).backgroundColor,
        };
    });
    const week = await measure();
    console.log("Weekly layout", width, height, week);
    assert(week.pageWidth <= width + 1 && week.gridRight <= width + 1, "Grid overflow must stay inside the planner");
    assert(week.gridHeight >= 120 && week.dockBottom <= height + 1, "Usable grid and visible add-ons");
    assert.equal(week.header, "rgb(1, 33, 108)");
    await page.locator("summary").filter({hasText:"Quick actions"}).click();
    await page.locator('.wf-menu[open] [data-command="add"]').click();
    const editor = page.locator("#wfDialog[open]");
    await editor.locator('[name="staff_id"]').selectOption("1");
    const date = await page.inputValue("#wfWeek");
    await editor.locator('[name="start_local"]').first().fill(date+"T09:00");
    await editor.locator('[name="end_local"]').first().fill(date+"T17:00");
    await editor.locator('[name="end_local"]').first().blur();
    assert.match(await editor.locator("#wfSpan").innerText(), /Paid 08:00/);
    const drawer = await editor.evaluate(el => {
        const r = el.getBoundingClientRect();
        const buttons = el.querySelector(".wf-actions").getBoundingClientRect();
        return {
            left: Math.round(r.left), right: Math.round(r.right),
            overflow: el.scrollWidth - el.clientWidth,
            buttonsBottom: Math.round(buttons.bottom),
        };
    });
    console.log("Shift editor", width, drawer);
    assert(drawer.left >= 0 && drawer.right === width && drawer.overflow <= 1, "Drawer should fit the screen");
    assert(drawer.buttonsBottom <= height + 1, "Actions should be visible");
    await editor.locator('[data-command="close"]').click();
    assert(await page.isDisabled('[data-command="saveDraft"]'), "Cancelling must leave no pending changes");
    await page.selectOption("#wfMode","day");
    await page.selectOption("#wfInterval","15");
    await page.locator('.wf-grid-wrap[data-interval="15"] .wf-daily').waitFor();
    const scroll = await page.locator(".wf-grid-wrap").evaluate(el => {
        el.scrollLeft = 600;
        return el.scrollLeft;
    });
    const day = await measure();
    console.log("Daily layout", width, height, day);
    assert.equal(scroll, 600);
    assert(Math.abs(day.nameLeft - week.nameLeft) <= 1, "Employee column should stay pinned");
    assert(day.gridHeight >= 100 && day.dockBottom <= height + 1, "Daily grid and add-ons should fit");
}

async function run() {
    assert(process.env.ROTA_TEST_DB?.startsWith("rota_test"), "Disposable database required");
    const browser = await chromium.launch({channel:"chrome", headless:true});
    const origin = "http://127.0.0.1:8093";
    try {
        const page = await browser.newPage({timezoneId:"Europe/London"});
        page.setDefaultTimeout(5000);
        const errors=[], writes=[];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const request = route.request(), url = new URL(request.url());
            if(url.origin !== origin) return route.abort();
            if(request.method() !== "GET" && url.pathname !== "/admin/login.php") {
                writes.push(url.pathname);
                return route.abort();
            }
            return route.continue();
        });
        await page.goto(origin+"/admin/login.php");
        await page.fill('[name="username"]',"kitchen");
        await page.fill('[name="password"]',"Test-password-37");
        await page.click('button[type="submit"]');
        await page.goto(origin+"/admin/workforce.php");
        await page.locator(".wf-name-cell").first().waitFor();
        const failures = [];
        for(const [width,height] of [[1440,900],[1024,768],[768,1024],[390,844],[360,740]]) {
            try {
                await checkLayout(page,width,height);
            } catch(error) {
                failures.push(width+"px: "+error.message.slice(0,500));
                await page.reload();
                await page.locator(".wf-name-cell").first().waitFor();
            }
        }
        assert.deepEqual(failures, []);
        await page.setViewportSize({width:1280,height:840});
        await page.selectOption("#wfMode","week");
        await page.fill("#wfWeek","2027-02-22");
        await page.click('#wfFilters [type="submit"]');
        await page.locator('[data-cell-date="2027-02-22"]').first().waitFor();
        await page.locator(".wf-menu summary").filter({hasText:"Tools"}).click();
        await page.click('[data-command="generate"]');
        await page.selectOption('#wfForm [name="mode"]',"demand");
        await page.click('#wfForm [type="submit"]');
        await page.locator("#wfPlanTotals").waitFor();
        assert.match(await page.innerText("#wfPlanTotals"),/2 selected · 08:00/);
        await page.click('#wfForm [type="submit"]');
        assert.match(await page.innerText("#wfSavedState"),/2 unsaved/);
        await page.click('[data-command="undo"]');
        assert(await page.isDisabled('[data-command="saveDraft"]'));
        console.log("PASS Chrome planning preview with a real opening and residual demand, local apply and undo");
        assert.deepEqual(writes, []);
        assert.deepEqual(errors, []);
        console.log("PASS Chrome: five viewport sizes, pinned employee names, daily intervals, shift drawer and cancellation without schedule writes");
    } finally {
        await browser.close();
    }
}
run().catch(error=>{console.error(error);process.exitCode=1;});

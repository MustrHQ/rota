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
    if(width===1440||width===390) {
        await editor.locator(".wf-template-search summary").click();
        await editor.locator("#wfTemplateQuery").fill("morning");
        await editor.locator('[data-command="templateLoad"]').click();
        assert.equal(await editor.locator('[name="staff_id"]').inputValue(),"1");
        await editor.locator(".wf-break-box summary").first().click();
        await editor.locator(".wf-break-time").first().fill("12:00");
        await editor.locator('[data-command="splitBreak"]').first().click();
        const boundary=editor.locator('[data-boundary="0"]');
        await boundary.scrollIntoViewIfNeeded();
        const position=await boundary.boundingBox();
        const track=await editor.locator(".wf-span-track").boundingBox();
        const x=position.x+position.width/2,y=position.y+position.height/2;
        await page.mouse.move(x,y);
        await page.mouse.down();
        await page.mouse.move(x-track.width*15/480,y,{steps:5});
        await page.mouse.up();
        assert.match(await editor.locator("#wfSpan").innerText(),/Break 00:45/);
        await boundary.press("Shift+ArrowRight");
        assert.match(await editor.locator("#wfSpan").innerText(),/Break 00:30/);
        console.log("PASS Chrome template and pointer / keyboard break adjustment",width);
    }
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
    await page.click('[data-command="dock"][data-value="coverage"]');
    await page.selectOption('[data-chart="step"]',"15");
    const dock=await measure();
    console.log("Coverage dock",width,dock);
    assert(dock.dockBottom<=height+1&&dock.pageWidth<=width+1&&dock.gridHeight>=90,"Coverage must keep the schedule usable");
    await page.click('[data-command="closeDock"]');
}

async function checkSharing(page,range) {
    const preview=page.locator("#rota-share");
    const paper=preview.locator(".rs-paper").first();
    await paper.waitFor();
    assert((await paper.textContent()).includes(range));
    assert.equal(await paper.locator("svg path").count(),2);
    const positions=await paper.locator("svg text").evaluateAll(items=>items.filter(el=>/^\d\d:\d\d - \d\d:\d\d/.test(el.textContent)).map(el=>{
        const b=el.getBBox(), col=Math.floor((b.x-202)/88);
        return [b.x,b.width,b.y,b.height,202+col*88];
    }));
    assert(positions.length>0);
    for(const [x,w,y,h,edge] of positions) {
        assert(x>=edge && x+w<edge+88 && y+h<561,"Every complete time must fit the printed day cell");
    }
    async function save(selector) {
        try {
            const [download]=await Promise.all([
                page.waitForEvent("download",{timeout:15000}),
                preview.locator(selector).first().click()
            ]);
            return require("node:fs").readFileSync(await download.path());
        } catch(error) {
            console.error("Download failed",selector,await preview.locator('[role="status"]').textContent());
            throw error;
        }
    }
    const pdf=await save('[data-action="pdf"]');
    assert(pdf.toString("ascii",0,8)==="%PDF-1.4" && pdf.includes(Buffer.from(range).toString("hex")));
    const image=await save(".rs-page button");
    assert.equal(image.readUInt16BE(0),0xffd8);
    assert(image.length>25000);
    const printed=await page.pdf({preferCSSPageSize:true,printBackground:true});
    assert.equal(printed.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length,1,"No empty printed pages");
    await preview.locator('[data-action="zoom"]').click();
    assert(await preview.locator(".rs-pages").evaluate(el=>el.scrollWidth>el.clientWidth));
    await preview.locator('[data-action="zoom"]').click();
    console.log("PASS Chrome rota sharing: bounded shift times, PDF, JPG, one printed sheet and zoom",range);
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
        await page.locator(".wf-menu summary").filter({hasText:"Share"}).click();
        await page.click('[data-command="print"]');
        await checkSharing(page,"09:00 - 13:00");
        assert.match(await page.textContent(".rs-paper"),/Draft - unsaved/);
        await page.selectOption("#rota-share select","2027-02-21");
        await page.getByText("21/02/2027",{exact:true}).first().waitFor();
        await page.click('#rota-share [data-action="back"]');
        assert.match(await page.innerText("#wfSavedState"),/2 unsaved/);
        const openPanel=name=>page.click('[data-command="dock"][data-value="'+name+'"]');
        await openPanel("coverage");
        await page.selectOption('[data-chart="day"]',"2027-02-22");
        await page.selectOption('[data-chart="job"]',"1");
        assert.match(await page.innerText(".wf-chart-summary"),/Demand covered/);
        await page.click('[data-command="undo"]');
        assert(await page.isDisabled('[data-command="saveDraft"]'));
        assert.match(await page.innerText(".wf-chart-summary"),/Largest gap · 2/);
        await openPanel("absence");
        const selected=page.locator('[data-command="calDay"][data-date="2027-02-15"]');
        await selected.click();
        assert.match(await page.innerText(".wf-day-absences"),/Sam Sample/);
        assert(!((await page.innerText(".wf-day-absences")).includes("Private note")));
        await page.keyboard.press("ArrowRight");
        assert.equal(await page.getAttribute('[data-command="calDay"][aria-pressed=true]',"data-date"),"2027-02-16");
        await openPanel("audit");
        await page.fill('[data-log-filter="query"]',"not-a-real-manager");
        assert.match(await page.innerText("[data-match-count]"),/^0 of /);
        await page.click('[data-command="clearLog"]');
        await openPanel("rules");
        await page.locator('[data-log="rules"]').waitFor();
        console.log("PASS Chrome panels: responsive coverage, proposal totals, three-month absences, keyboard, audit and rules");
        console.log("PASS Chrome planning preview with a real opening and residual demand, local apply and undo");
        await page.context().clearCookies();
        await page.goto(origin+"/admin/login.php");
        await page.fill('[name="username"]',"owner");
        await page.fill('[name="password"]',"Test-password-37");
        await page.click('button[type="submit"]');
        await page.goto(origin+"/admin/reports.php?from=2026-12-14&to=2026-12-14");
        assert.match(await page.innerText(".hours-team tfoot"),/£112\.00/);
        assert.equal(await page.locator(".hours nav a").count(),5);
        await page.locator('.hours-team tbody th a').first().click();
        assert.match(await page.innerText(".hours-sub"),/8h 00m/);
        assert.match(await page.getAttribute('[href*="export=pdf"]',"href"),/from=2026-12-14&to=2026-12-14&staff=1/);
        await page.setViewportSize({width:360,height:740});
        await page.click('[href*="period=lastmonth"]');
        assert.equal(await page.inputValue('.hours-choice select'),"1");
        assert.match(await page.inputValue('.hours [name="from"]'),/-01$/);
        await page.click("#manager-link");
        const pad=page.locator("#signature-pad");
        await pad.scrollIntoViewIfNeeded();
        const box=await pad.boundingBox();
        await page.mouse.move(box.x+10,box.y+10);
        await page.mouse.down();
        await page.mouse.move(box.x+100,box.y+35,{steps:6});
        await page.mouse.up();
        assert(JSON.parse(await page.inputValue('[name="strokes"]'))[0].length>=2);
        assert.equal(await page.isChecked('[name="include_signature"]'),false);
        await page.click("#clear-signature");
        assert.equal(await page.inputValue('[name="strokes"]'),"[]");
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=361),"Reports must fit mobile width");
        await page.click('#hours-report a.hours-tools');
        await page.locator(".hours-team").waitFor();
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=361),"Team report must fit mobile width");
        await page.emulateMedia({media:"print"});
        assert(await page.isHidden("#report-manager") && await page.isVisible(".hours-sign"));
        console.log("PASS Chrome reports: employee links, periods, signature controls, phone layouts and print");
        await page.emulateMedia({media:"screen"});
        await page.goto(origin+"/admin/schedules.php?view=print");
        await checkSharing(page,"09:00 - 17:00");
        await page.fill("#rota-share input","2026-12-13");
        await page.locator("#rota-share input").blur();
        assert.match(await page.textContent(".rs-paper"),/13\/12\/2026/);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=361),"Rota preview fits phone");
        assert.deepEqual(writes, []);
        assert.deepEqual(errors, []);
        console.log("PASS Chrome: five viewport sizes, pinned employee names, daily intervals, shift drawer and cancellation without schedule writes");
    } finally {
        await browser.close();
    }
}
run().catch(error=>{console.error(error);process.exitCode=1;});

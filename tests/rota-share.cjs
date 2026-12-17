/* Fictional data only. Run directly with Node or as part of workforce-ui.cjs. */
const assert=require("node:assert/strict");
const fs=require("node:fs");
const share=require("../assets/rota-share.js");
const logo=[...fs.readFileSync(__dirname+"/../assets/logo-primary.svg","utf8").matchAll(/<path [^>]* d="([MLZ0-9. ]+)"/g)].map(m=>m[1]);
assert.equal(logo.length,2);
const time="23:45 - 07:15 +1";
const person={
    name:"Alex Example with a very long name",job:"Kitchen supervisor",
    cells:[[[{time:"10:30 - 10:45"}],[{time:"12:00 - 18:00"},{label:"Transfer to another kitchen"}]],
        [],[],[],[],[],[[{time},{label:"<example> & team"}]]]
};
const report={
    start:"2026-12-27",status:"Draft - unsaved",zone:"Europe/London",user:"Test Owner",
    sites:[{name:"Kitchen Alpha",people:Array.from({length:40},()=>structuredClone(person))}]
};
const pages=share.layout(report);
assert(pages.length>1);
const texts=(items)=>items.filter(c=>c.kind==="text").map(c=>c.value);
for (const [n,page] of pages.entries()) {
    const words=texts(page);
    for (const heading of ["Employee","Primary","Sun","Sat","27/12/2026","02/01/2027","Kitchen Alpha","Page "+(n+1)+" of "+pages.length]) {
        assert(words.includes(heading),"Must repeat "+heading);
    }
    assert(words.includes("10:30 - 10:45") && words.includes("12:00 - 18:00") && words.includes(time));
    const svg=share.svgPage(page,logo);
    assert(!svg.includes("<example>") && svg.includes("&lt;example&gt;"));
    for(const item of page.filter(c=>c.font==="time")) {
        assert(item.y<560 && item.x+item.value.length*item.size*.6<item.x+84);
    }
}
const doc=share.pdf(pages,logo);
assert(doc.startsWith("%PDF-1.4") && doc.endsWith("%%EOF\n"));
assert.equal(doc.match(/\/Type \/Page /g).length,pages.length);
assert.equal(doc.split(Buffer.from(time).toString("hex")).length-1,40);
const xref=Number(doc.match(/startxref\n(\d+)/)[1]);
assert.equal(doc.slice(xref,xref+4),"xref");
for(const [i,line] of doc.slice(xref).split("\n").slice(3).entries()) {
    if(line==="trailer") break;
    assert(doc.slice(Number(line.slice(0,10))).startsWith((i+1)+" 0 obj\n"),"xref offset");
}
report.sites[0].people=[{...person,cells:[Array.from({length:90},()=>[{time}]),[],[],[],[],[],[]]}];
const long=share.layout(report);
assert(long.length>1);
assert.equal(texts(long.flat()).filter(s=>s===time).length,90);
assert(texts(long[1]).includes("(continued)"));
report.user="示例";
assert.equal(share.pdf(share.layout(report),logo),null);
assert(share.svgPage(share.layout(report)[0],logo).includes("示例"));
console.log("PASS rota sharing: repeated headers, full time ranges, long names, split shifts, year change, overnight, PDF structure and Unicode print");

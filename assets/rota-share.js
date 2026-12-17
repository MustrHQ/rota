/* Shared, dependency-free weekly rota export. No schedule writes or server-side documents. */
(() => {
    "use strict";
    // The preview, printer, PDF and JPG use the same A4 landscape coordinates (points).
    const width=842, height=595, left=24, right=818, bottom=560;
    const navy="#01216c", ink="#172339", muted="#45556b", rule="#9daab9", white="#ffffff";
    const columns=[105,73,...Array(7).fill(88)];
    const edge=[left];
    for (const column of columns) edge.push(edge[edge.length-1]+column);
    const day=(iso,n=0)=>new Date(Date.parse(iso+"T12:00:00Z")+n*86400000);
    const addDays=(iso,n)=>day(iso,n).toISOString().slice(0,10);
    const dateLabel=(iso,format)=>day(iso).toLocaleDateString("en-GB",{timeZone:"UTC",...format});
    const clean=s=>String(s??"").replace(/[\u0000-\u001f\u007f\s]+/g," ").trim();

    // Conservative Helvetica-compatible widths. Time ranges have their own fixed-width font.
    const widths=[278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,
        556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,
        722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,
        333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
    function measure(str,size) {
        return Array.from(str).reduce((w,c)=>w+(widths[c.charCodeAt(0)-32]||1000),0)*size/1000;
    }
    function wrap(value,max,size) {
        let line="";
        const lines=[];
        for (const word of clean(value).split(" ")) {
            const next=line ? line+" "+word : word;
            if (measure(next,size)<=max) { line=next; continue; }
            if (line) lines.push(line);
            line="";
            for(const c of word) {
                if (line && measure(line+c,size)>max) { lines.push(line); line=""; }
                line+=c;
            }
        }
        if(line) lines.push(line);
        return lines;
    }

    // Each shift starts a separate horizontal band. Names and jobs span all of its bands.
    function employeeRows(person) {
        const identity=[person.name,person.job].map((s,i)=>wrap(s,columns[i]-10,8.5));
        const bands=[];
        const count=Math.max(1,...person.cells.map(entries=>entries.length));
        for (let i=0;i<count;i++) {
            const cells=person.cells.map(entries=>{
                const entry=entries[i];
                if (!entry) return [];
                const lines=[];
                for (const item of entry) {
                    if (item.time) lines.push({value:item.time,font:"time"});
                    else for (const value of wrap(item.label,78,8.2)) lines.push({value,font:"normal"});
                }
                return lines;
            });
            // Split only exceptionally long entries, always between complete lines.
            let length=Math.max(1,...cells.map(c=>c.length));
            if (!i) length=Math.max(length,...identity.map(lines=>lines.length));
            for(let line=0;line<length;line+=28) {
                bands.push({cells:cells.map(c=>c.slice(line,line+28)),h:7+11*Math.min(length-line,28)});
            }
        }
        return {identity,bands};
    }

    function layout(report) {
        const pages=[];
        const dates=Array.from({length:7},(_,i)=>addDays(report.start,i));
        const short=d=>dateLabel(d,{day:"numeric",month:"short"});
        const title=`Rota for ${short(dates[0])} - ${short(dates[6])}`;
        const stamp=report.stamp||new Date().toLocaleString("en-GB",{timeZone:report.zone,day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
        let page,y;
        function rect(x,top,w,h,fill) {page.push({kind:"rect",x,y:top,w,h,fill});}
        function text(x,base,value,size=8.5,font="normal",fill=ink,align="left") {
            if(value) page.push({kind:"text",x,y:base,value:clean(value),size,font,fill,align});
        }
        function begin(site) {
            page=[]; pages.push(page);
            rect(0,0,width,height,white);
            page.push({kind:"logo"});
            text(width/2,32,title,14,"bold",navy,"center");
            text(right,31,report.status,10,"bold",navy,"right");
            text(left,55,"Time period",8.5,"normal",muted);
            text(left+80,55,dateLabel(dates[0],{})+" - "+dateLabel(dates[6],{}),8.5,"bold");
            text(left,68,"Time zone",8.5,"normal",muted);
            text(left+80,68,report.zone,8.5,"bold");
            text(430,55,"Executed on",8.5,"normal",muted);
            text(503,55,stamp,8.5,"bold");
            text(430,68,"Printed for",8.5,"normal",muted);
            const user=wrap(report.user,305,8.5);
            user.forEach((line,n)=>text(503,68+n*11,line,8.5,"bold"));
            const names=wrap(site.name,775,9);
            y=81+11*Math.max(0,user.length-1);
            rect(left,y,right-left,9+11*names.length,"#e7ecf3");
            names.forEach((s,i)=>text(left+5,y+13+11*i,s,9,"bold",navy));
            y+=9+11*names.length;
            rect(left,y,right-left,34,navy);
            for(let i=0;i<columns.length;i++) {
                const cx=edge[i]+columns[i]/2;
                if(i) rect(edge[i]-.35,y,.7,34,white);
                text(cx,y+(i===0?20:14),i===0?"Employee":i===1?"Primary":dateLabel(dates[i-2],{weekday:"short"}),9,"bold",white,"center");
                if (i) text(cx,y+26,i===1?"Job":dateLabel(dates[i-2],{}),8.5,"bold",white,"center");
            }
            y+=34;
            rect(left,y,right-left,.5,rule);
        }
        function draw(identity,bands,continued) {
            const h=bands.reduce((acc,b)=>acc+b.h,0);
            rect(edge[2],y,right-edge[2],h,"#f2f4f7");
            identity.forEach((names,i)=>names.forEach((s,n)=>text(edge[i]+4,y+12+n*11,s,8.5,i===0?"bold":"normal")));
            if(continued) text(left+4,y+12+identity[0].length*11,"(continued)",8,"normal",muted);
            for (const x of edge) rect(x-.25,y,.5,h,rule);
            for (const [b,band] of bands.entries()) {
                if(b) rect(edge[2],y,right-edge[2],.5,rule);
                band.cells.forEach((cell,i)=>cell.forEach((line,n)=>{
                    text(edge[i+2]+4,y+12+n*11,line.value,8.2,line.font,line.font==="time"?ink:muted);
                }));
                y+=band.h;
            }
            rect(left,y,right-left,.55,rule);
        }
        for(const site of report.sites) {
            begin(site);
            const capacity=bottom-y;
            if (!site.people.length) text(left+6,y+18,"No staff or shifts in this period.");
            for (const person of site.people) {
                const {identity,bands}=employeeRows(person);
                const total=bands.reduce((n,b)=>n+b.h,0);
                if (y+total>bottom && total<=capacity) begin(site);
                let continued=false;
                while(bands.length) {
                    const minHeight=7+11*Math.max(identity[0].length+Number(continued),identity[1].length);
                    if (y+Math.max(bands[0].h,minHeight)>bottom) begin(site);
                    const group=[];
                    let used=0;
                    while (bands.length && y+used+bands[0].h<=bottom) {
                        used+=bands[0].h;
                        group.push(bands.shift());
                    }
                    if(!group.length) throw Error("This entry cannot fit on the page.");
                    group[group.length-1].h+=Math.max(0,minHeight-used);
                    draw(identity,group,continued);
                    if (bands.length) {begin(site); continued=true;}
                }
            }
        }
        pages.forEach((commands,i)=>{
            page=commands;
            rect(left,568,right-left,.6,rule);
            text(left,581,"Times use the 24-hour clock. +1 means the shift finishes the next day.",8,"normal",muted);
            text(right,581,`Page ${i+1} of ${pages.length}`,8.5,"bold",navy,"right");
        });
        return pages;
    }

    // Reuse the two polygon paths of the bundled MustrHQ wordmark, without loading remote images.
    const logoScale=.053;
    const familyFor=font=>font==="time"?"'Courier New',Courier,monospace":"Arial,Helvetica,sans-serif";
    const textFont=(font,size)=>(font==="normal"?"400 ":"700 ")+size+"px "+familyFor(font);
    function svgPage(page,logo) {
        const escape=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
        const content=page.map(item=>{
            const {x,y,fill,size,font,value,align}=item;
            if (item.kind==="rect") return `<rect x="${x}" y="${y}" width="${item.w}" height="${item.h}" fill="${fill}"/>`;
            if (item.kind==="logo") return `<g transform="translate(${left} 16) scale(${logoScale}) translate(-218 -199)">`+
                logo.map((d,i)=>`<path d="${d}" fill-rule="evenodd" fill="${i?ink:navy}"/>`).join("")+"</g>";
            const anchor={left:"start",center:"middle",right:"end"}[align];
            const family=familyFor(font);
            return `<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" font-weight="${font==="normal"?400:700}" fill="${fill}" text-anchor="${anchor}">${escape(value)}</text>`;
        }).join("");
        return `<svg xmlns="http://www.w3.org/2000/svg" width="2526" height="1785" viewBox="0 0 ${width} ${height}">${content}</svg>`;
    }

    // PDF content streams contain only ASCII commands and hex-encoded strings.
    // Other writing systems use the browser print engine and its installed fonts.
    function encoded(value) {
        const extra="€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ";
        let result="";
        for(const c of value) {
            const n=c.codePointAt(0);
            const byte=n<128||n>=160&&n<=255 ? n : extra.indexOf(c)+128;
            if(byte===127) return null;
            result+=byte.toString(16).padStart(2,"0");
        }
        return result;
    }
    function pdf(pages,logo) {
        const objects=["","<< /Type /Catalog /Pages 2 0 R >>",""];
        for(const name of ["Helvetica","Helvetica-Bold","Courier-Bold"]) {
            objects.push(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
        }
        const num=v=>Number(v.toFixed(3));
        const colour=hex=>hex.slice(1).match(/../g).map(c=>num(parseInt(c,16)/255)).join(" ")+" rg";
        const stream=data=>`<< /Length ${data.length} >>\nstream\n${data}endstream`;
        const mark=logo.map((d,i)=>{
            let path=colour(i?ink:navy)+"\n";
            for(const [command,op,x,y] of d.matchAll(/([ML])([\d.]+) ([\d.]+)|Z/g)) {
                path+=command==="Z"?"h\n":`${num((x-218)*logoScale)} ${num((606-y)*logoScale)} ${op.toLowerCase()}\n`;
            }
            return path+"f*\n";
        }).join("");
        objects.push(`<< /Type /XObject /Subtype /Form /BBox [0 0 81 22] /Resources << >> /Length ${mark.length} >>\nstream\n${mark}endstream`);
        const kids=[];
        for(const page of pages) {
            let data="";
            for(const item of page) {
                if (item.kind==="logo") {
                    data+=`q 1 0 0 1 ${left} ${num(height-16-407*logoScale)} cm /Logo Do Q\n`;
                    continue;
                }
                const {x,y,w,h,fill,value,font,size,align}=item;
                if(item.kind==="rect") {
                    data+=`${colour(fill)} ${num(x)} ${num(height-y-h)} ${num(w)} ${num(h)} re f\n`;
                    continue;
                }
                const bytes=encoded(value);
                if(bytes===null) return null;
                const offset=align==="left"?0:measure(value,size)*(align==="right"?1:.5);
                const face={normal:1,bold:2,time:3}[font];
                data+=`BT ${colour(fill)} /F${face} ${size} Tf ${num(x-offset)} ${num(height-y)} Td <${bytes}> Tj ET\n`;
            }
            const id=objects.length;
            kids.push(`${id} 0 R`);
            objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> /XObject << /Logo 6 0 R >> >> /Contents ${id+1} 0 R >>`,stream(data));
        }
        objects[2]=`<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(" ")}] >>`;
        let bytes="%PDF-1.4\n", index="0000000000 65535 f \n";
        for (let n=1;n<objects.length;n++) {
            index+=String(bytes.length).padStart(10,"0")+" 00000 n \n";
            bytes+=`${n} 0 obj\n${objects[n]}\nendobj\n`;
        }
        return bytes+`xref\n0 ${objects.length}\n${index}trailer\n<< /Root 1 0 R /Size ${objects.length} >>\nstartxref\n${bytes.length}\n%%EOF\n`;
    }

    function download(blob,name) {
        const link=document.createElement("a");
        link.href=typeof blob==="string"?blob:URL.createObjectURL(blob);
        link.download=name;
        document.body.append(link);
        link.click();
        link.remove();
        if(typeof blob!=="string") setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    }

    // Draw in the original click handler so mobile browsers keep the download gesture.
    function jpg(page,logo) {
        const canvas=document.createElement("canvas");
        canvas.width=width*3;
        canvas.height=height*3;
        const painter=canvas.getContext("2d");
        painter.scale(3,3);
        for(const item of page) {
            const {x,y,fill,size,font,value,align}=item;
            if(item.kind==="logo") {
                painter.save();
                painter.translate(left,16);
                painter.scale(logoScale,logoScale);
                painter.translate(-218,-199);
                logo.forEach((path,i)=>{
                    painter.fillStyle=i?ink:navy;
                    painter.fill(new Path2D(path),"evenodd");
                });
                painter.restore();
                continue;
            }
            painter.fillStyle=fill;
            if(item.kind==="rect") painter.fillRect(x,y,item.w,item.h);
            else {
                painter.font=textFont(font,size);
                painter.textAlign=align;
                painter.fillText(value,x,y,font==="time"?80:width);
            }
        }
        const result=canvas.toDataURL("image/jpeg",.97);
        if(!result.startsWith("data:image/jpeg")) throw Error("Could not create the JPG. Please use the PDF instead.");
        return result;
    }

    function show(options) {
        if(document.getElementById("rota-share")) return;
        const config=JSON.parse(document.getElementById("rota-share-config").textContent);
        const origin=document.activeElement;
        const root=document.createElement("section");
        root.id="rota-share";
        root.setAttribute("aria-label","Weekly rota preview");
        root.innerHTML=`<div class="rs-tools">
            <button type="button" data-action="back">← Back</button>
            <label>Week starting<input type="date" required></label>
            <button type="button" data-action="pdf">Download PDF</button>
            <button type="button" data-action="print">Print</button>
            <button type="button" data-action="zoom" aria-pressed="false">Zoom in</button>
            <span role="status"></span>
        </div><div class="rs-pages"></div>`;
        const action=name=>root.querySelector(`[data-action="${name}"]`);
        let date=root.querySelector("input");
        if(options.min && options.max) {
            const select=document.createElement("select");
            for(const start of [options.max,options.min]) {
                const option=document.createElement("option");
                option.value=start;
                option.textContent=dateLabel(start,{weekday:"short",day:"numeric",month:"short"})+" - "+
                    dateLabel(addDays(start,6),{weekday:"short",day:"numeric",month:"short"});
                select.append(option);
            }
            date.replaceWith(select);
            date=select;
        }
        const status=root.querySelector('[role="status"]');
        const pages=root.querySelector(".rs-pages");
        date.value=options.start;
        const buttons=[action("pdf"),action("print"),action("zoom")];
        let current,sequence=0;
        function back() {
            sequence++;
            document.removeEventListener("keydown",escape);
            root.remove();
            document.body.classList.remove("rs-open");
            if(options.back) location.href=options.back;
            else origin?.focus({preventScroll:true});
        }
        function escape(event) {if(event.key==="Escape") back();}
        function render(data) {
            const report={...data,zone:config.zone,user:config.user};
            const drawings=layout(report);
            const filename=`MustrHQ-Rota-${report.start}-${report.status.toLowerCase().replace(/[^a-z0-9]+/g,"-")}`;
            current={drawings,filename};
            pages.replaceChildren();
            for(const [index,page] of drawings.entries()) {
                const frame=document.createElement("div");
                frame.className="rs-page";
                const save=document.createElement("button");
                save.type="button";
                save.textContent=drawings.length===1?"Download JPG":`Download JPG · Page ${index+1}`;
                const svg=svgPage(page,config.logo);
                save.onclick=()=>{
                    save.disabled=true;
                    try { download(jpg(page,config.logo),filename+`-${index+1}.jpg`); }
                    catch(error) { status.textContent=error.message; }
                    finally { save.disabled=false; }
                };
                const sheet=document.createElement("div");
                sheet.className="rs-paper";
                sheet.innerHTML=svg;
                frame.append(sheet,save);
                pages.append(frame);
            }
            status.textContent=[report.status,drawings.length+(drawings.length===1?" page":" pages"),report.note].filter(Boolean).join(" · ");
            buttons.forEach(button=>button.disabled=false);
        }
        function fail(error) {
            status.textContent=error.message||"Unable to prepare this rota.";
        }
        function refresh() {
            const id=++sequence;
            current=null;
            pages.replaceChildren();
            buttons.forEach(button=>button.disabled=true);
            if(!date.checkValidity()) {
                status.textContent="Choose a valid week starting date.";
                return;
            }
            status.textContent="Preparing rota…";
            try {
                const result=options.build(date.value);
                if(result?.then) result.then(data=>{if(id===sequence) render(data);}).catch(error=>{if(id===sequence) fail(error);});
                else render(result);
            } catch(error) { fail(error); }
        }
        date.onchange=refresh;
        action("pdf").onclick=()=>{
            if(!current) return;
            const bytes=pdf(current.drawings,config.logo);
            if(bytes===null) {
                status.textContent="Choose Save as PDF in the print window to preserve all characters.";
                window.print();
            } else download(new Blob([bytes],{type:"application/pdf"}),current.filename+".pdf");
        };
        action("print").onclick=()=>window.print();
        action("zoom").onclick=()=>{
            const zoomed=root.classList.toggle("rs-zoom");
            action("zoom").setAttribute("aria-pressed",String(zoomed));
            action("zoom").textContent=zoomed?"Fit page":"Zoom in";
        };
        action("back").onclick=back;
        document.addEventListener("keydown",escape);
        document.body.append(root);
        document.body.classList.add("rs-open");
        refresh();
        if(options.printOnly) window.addEventListener("afterprint",back,{once:true});
        else action("back").focus({preventScroll:true});
    }

    function recurring(config) {
        show({start:config.start,back:"schedules.php",build(start) {
            const people=config.staff.map(person=>{
                const cells=Array.from({length:7},(_,i)=>{
                    const value=person.week[day(start,i).getUTCDay()||7];
                    if(!value) return [];
                    const [from,to]=value.split("–");
                    if(!to) return [[{time:from},{label:"Start only"}]];
                    return [[{time:`${from} - ${to}${to<=from?" +1":""}`}]];
                });
                return {name:person.name,job:person.job,cells};
            });
            return {start,status:"Weekly pattern",sites:[{name:"All staff / All departments",people}]};
        }});
    }

    const api={show,layout,pdf,svgPage};
    if(typeof module!=="undefined" && module.exports) module.exports=api;
    else {
        window.RotaShare=api;
        const config=JSON.parse(document.getElementById("rota-share-config").textContent);
        if(config.staff) recurring(config);
    }
})();

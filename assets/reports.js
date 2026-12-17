(() => {
    const settings = document.querySelector("#report-manager");
    document.querySelector("#manager-link").addEventListener("click", () => { settings.open = true; });
    document.querySelector("#print-hours").addEventListener("click", () => window.print());
    if (document.querySelector('.hours[data-autoprint="1"]')) {
        window.addEventListener("load", () => window.print(), {once:true});
    }
    const pad = document.querySelector("#signature-pad");
    if (!pad) return;
    const pen = pad.getContext("2d");
    const form = document.querySelector("#manager-form");
    const data = form.elements.strokes;
    const lines = JSON.parse(data.value);
    let drawing = null;
    pen.strokeStyle = "#01216c";
    pen.lineWidth = 4;
    pen.lineCap = pen.lineJoin = "round";

    function redraw() {
        pen.clearRect(0, 0, pad.width, pad.height);
        for (const line of lines) {
            pen.beginPath();
            for (const [x,y] of line) pen.lineTo(x,y);
            pen.stroke();
        }
    }
    function addPoint(event) {
        const box = pad.getBoundingClientRect();
        const x = Math.round((event.clientX - box.left) * pad.width / box.width);
        const y = Math.round((event.clientY - box.top) * pad.height / box.height);
        const line = lines[lines.length-1];
        const previous = line[line.length-1];
        const point = [Math.max(0,Math.min(pad.width,x)),Math.max(0,Math.min(pad.height,y))];
        if (previous && previous[0] === point[0] && previous[1] === point[1]) return;
        line.push(point);
        redraw();
    }
    function finish() {
        if (drawing === null) return;
        drawing = null;
        if (lines[lines.length-1].length < 2) lines.pop();
        data.value = JSON.stringify(lines);
    }
    pad.addEventListener("pointerdown", event => {
        if (drawing !== null || event.button !== 0) return;
        pad.setPointerCapture(event.pointerId);
        drawing = event.pointerId;
        lines.push([]);
        addPoint(event);
    });
    pad.addEventListener("pointermove", event => {
        if (drawing === event.pointerId) addPoint(event);
    });
    pad.addEventListener("lostpointercapture", event => {
        if (drawing === event.pointerId) finish();
    });
    form.addEventListener("submit", finish);
    document.querySelector("#clear-signature").addEventListener("click", () => {
        lines.length = 0;
        drawing = null;
        data.value = "[]";
        form.elements.include_signature.checked = false;
        redraw();
    });
    redraw();
})();

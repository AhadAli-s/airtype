import { Collector } from "./collector.js";
import { keyAt, cells, labelFor, charFor } from "./layout.js";
import { HandLandmarker, FilesetResolver } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";

const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const TIPS = [4, 8, 12, 16, 20];
const UNIT = [[0, 0], [1, 0], [1, 1], [0, 1]];
const STOP_SPEED = 0.17;   // screen heights per second
const ARM_WINDOW = 250;    // ms
const COOLDOWN = 300;      // ms

let downSpeed = 0.5;       // screen heights per second, set by slider

const video = document.getElementById("video");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");
const outputEl = document.getElementById("output");
const startBtn = document.getElementById("startBtn");
const calBtn = document.getElementById("calBtn");

let landmarker = null;
let corners = [];
let H = null;
let Hinv = null;
let typed = "";
let lastVideoTime = -1;
let lastHands = [];
let lastHandedness = [];

const hist = new Map();
const armed = new Map();
const lastTap = new Map();

const collector = new Collector({
    getCorners: () => (H ? corners.map(([x, y]) => [x / canvas.width, y / canvas.height]) : null),
    getMeta: () => ({
        note: document.getElementById("note").value,
        ua: navigator.userAgent,
        width: video.videoWidth,
        height: video.videoHeight,
    }),
});

// ---------- homography math ----------
function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
        [A[i], A[p]] = [A[p], A[i]];
        [b[i], b[p]] = [b[p], b[i]];
        for (let r = i + 1; r < n; r++) {
            const f = A[r][i] / A[i][i];
            for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
            b[r] -= f * b[i];
        }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let s = b[i];
        for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c];
        x[i] = s / A[i][i];
    }
    return x;
}

function homography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
        const [x, y] = src[i];
        const [u, v] = dst[i];
        A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
        A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    return [...solve(A, b), 1];
}

function apply(h, x, y) {
    const w = h[6] * x + h[7] * y + h[8];
    return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

// ---------- keyboard grid ----------
// ---------- keyboard grid ----------
function drawGrid() {
    if (!Hinv) return;
    ctx.lineWidth = 2;
    ctx.font = `${Math.round(canvas.height / 34)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    cells().forEach(({ key, u0, u1, v0, v1 }) => {
        const q = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => apply(Hinv, u, v));
        ctx.beginPath();
        ctx.moveTo(q[0][0], q[0][1]);
        for (let i = 1; i < 4; i++) ctx.lineTo(q[i][0], q[i][1]);
        ctx.closePath();
        const active =
            (key.name === "CAPS" && capsOn) ||
            ((key.name === "LSHIFT" || key.name === "RSHIFT") && shiftOn);
        if (active) {
            ctx.fillStyle = "rgba(255, 214, 0, 0.35)";
            ctx.fill();
        }
        ctx.strokeStyle = "#00e676";
        ctx.stroke();
        const cx = q.reduce((s, p) => s + p[0], 0) / 4;
        const cy = q.reduce((s, p) => s + p[1], 0) / 4;
        ctx.fillStyle = "#00e676";
        ctx.fillText(labelFor(key, shiftOn, capsOn), cx, cy);
    });
}
// ---------- tap detection ----------
let shiftOn = false;
let capsOn = false;

function updateModifierStatus() {
    const mods = [capsOn ? "CAPS ON" : "", shiftOn ? "SHIFT" : ""].filter(Boolean).join(" + ");
    statusEl.textContent = mods ? mods : "Ready. Tap on the table with your fingers.";
}

function pressKey(key) {
    const n = key.name;
    if (n === "LSHIFT" || n === "RSHIFT") {
        shiftOn = !shiftOn;
    } else if (n === "CAPS") {
        capsOn = !capsOn;
    } else if (n === "BKSP") {
        typed = typed.slice(0, -1);
    } else if (n === "ENTER") {
        typed += "\n";
        shiftOn = false;
    } else if (n === "TAB") {
        typed += "\t";
        shiftOn = false;
    } else if (n === "SPACE") {
        typed += " ";
        shiftOn = false;
    } else {
        typed += charFor(key, shiftOn, capsOn);
        shiftOn = false;
    }
    outputEl.textContent = typed;
    updateModifierStatus();
}

function processHands(hands, now) {
    if (!H) return;
    const w = canvas.width, h = canvas.height;
    hands.forEach((lm, hi) => {
        TIPS.forEach((f) => {
            const key = `${hi}-${f}`;
            const px = (1 - lm[f].x) * w;
            const py = lm[f].y * h;
            let dq = hist.get(key);
            if (!dq) { dq = []; hist.set(key, dq); }
            dq.push([now, lm[f].y]);
            if (dq.length > 3) dq.shift();
            if (dq.length < 2) return;

            const [t0, y0] = dq[0];
            const [t1, y1] = dq[dq.length - 1];
            const vy = (y1 - y0) / Math.max((t1 - t0) / 1000, 0.001);

            if (vy > downSpeed) {
                armed.set(key, now);
            } else if (armed.has(key) && Math.abs(vy) < STOP_SPEED) {
                if (now - armed.get(key) <= ARM_WINDOW && now - (lastTap.get(key) || 0) > COOLDOWN) {
                    const [u, v] = apply(H, px, py);
                    const k = keyAt(u, v);
                    if (k) {
                        pressKey(k);
                        lastTap.set(key, now);
                    }
                }
                armed.delete(key);
            } else if (armed.has(key) && now - armed.get(key) > ARM_WINDOW) {
                armed.delete(key);
            }
        });
    });
}

// ---------- main loop ----------
function loop() {
    if (video.readyState >= 2) {
        const w = canvas.width, h = canvas.height;

        ctx.save();
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(video, 0, 0, w, h);
        ctx.restore();

        if (video.currentTime !== lastVideoTime) {
            lastVideoTime = video.currentTime;
            const now = performance.now();
            const res = landmarker.detectForVideo(video, now);
            lastHands = res.landmarks;
            lastHandedness = res.handedness;
            processHands(lastHands, now);
            collector.onFrame(lastHands, lastHandedness);
        }

        ctx.fillStyle = "#2979ff";
        lastHands.forEach((lm) => {
            TIPS.forEach((f) => {
                ctx.beginPath();
                ctx.arc((1 - lm[f].x) * w, lm[f].y * h, 7, 0, Math.PI * 2);
                ctx.fill();
            });
        });

        if (!H) {
            ctx.fillStyle = "#ff1744";
            corners.forEach(([x, y]) => {
                ctx.beginPath();
                ctx.arc(x, y, 8, 0, Math.PI * 2);
                ctx.fill();
            });
        }
        drawGrid();
    }
    requestAnimationFrame(loop);
}

// ---------- setup ----------
async function start() {
    startBtn.disabled = true;
    statusEl.textContent = "Loading hand tracker...";
    try {
        const fileset = await FilesetResolver.forVisionTasks(WASM);
        landmarker = await HandLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL, delegate: "GPU" },
            runningMode: "VIDEO",
            numHands: 2,
        });
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
        });
        video.srcObject = stream;
        await video.play();
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        calBtn.disabled = false;
        document.getElementById("collectBtn").disabled = false;
        statusEl.textContent = "Tap 4 corners on the video: top-left, top-right, bottom-right, bottom-left.";
        loop();
    } catch (err) {
        statusEl.textContent = "Error: " + err.message;
        startBtn.disabled = false;
    }
}

function recalibrate() {
    corners = [];
    H = null;
    Hinv = null;
    statusEl.textContent = "Tap 4 corners on the video: top-left, top-right, bottom-right, bottom-left.";
}

canvas.addEventListener("pointerdown", (e) => {
    if (H || !landmarker) return;
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);
    corners.push([x, y]);
    if (corners.length === 4) {
        H = homography(corners, UNIT);
        Hinv = homography(UNIT, corners);
        statusEl.textContent = "Ready. Tap on the table with your fingers.";
    }
});

startBtn.addEventListener("click", start);
calBtn.addEventListener("click", recalibrate);
document.getElementById("backBtn").addEventListener("click", () => {
    typed = typed.slice(0, -1);
    outputEl.textContent = typed;
});
document.getElementById("clearBtn").addEventListener("click", () => {
    typed = "";
    outputEl.textContent = typed;
});
document.getElementById("sens").addEventListener("input", (e) => {
    // slider right = more sensitive = lower speed needed to count as a tap
    downSpeed = 1.2 - Number(e.target.value) / 100;
});
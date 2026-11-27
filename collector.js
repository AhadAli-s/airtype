import { KEY_NAMES, promptLabel } from "./layout.js";

const KEYS = KEY_NAMES;
const NONE_PER_ROUND = 6;
const READY_MS = 1000;
const WINDOW_MS = 1500;
const GAP_MS = 400;

export class Collector {
    constructor({ getCorners, getMeta }) {
        this.getCorners = getCorners;
        this.getMeta = getMeta;
        this.session = String(Date.now());
        this.samples = [];
        this.total = 0;
        this.queue = [];
        this.running = false;
        this.token = 0;
        this.state = "idle";
        this.frames = [];
        this.t0 = 0;
        this.target = null;
        this.corners = null;

        this.btn = document.getElementById("collectBtn");
        this.dlBtn = document.getElementById("downloadBtn");
        this.promptEl = document.getElementById("prompt");
        this.countEl = document.getElementById("count");

        this.btn.addEventListener("click", () => (this.running ? this.stop() : this.start()));
        this.dlBtn.addEventListener("click", () => this.download());
        window.addEventListener("beforeunload", (e) => {
            if (this.samples.length) {
                e.preventDefault();
                e.returnValue = "";
            }
        });
        this.updateCount();
    }

    refill() {
        const q = [...KEYS];
        for (let i = 0; i < NONE_PER_ROUND; i++) q.push("none");
        for (let i = q.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [q[i], q[j]] = [q[j], q[i]];
        }
        this.queue = q;
    }

    start() {
        if (!this.getCorners()) {
            this.promptEl.textContent = "Calibrate the 4 corners first.";
            return;
        }
        this.running = true;
        this.token++;
        this.btn.textContent = "Stop collecting";
        this.next(this.token);
    }

    stop() {
        this.running = false;
        this.token++;
        this.state = "idle";
        this.btn.textContent = "Collect data";
        this.promptEl.textContent = "";
    }

    label(t) {
        if (t === "none") return "NO TAP (hover and wiggle your fingers)";
        return promptLabel(t);
    }

    next(token) {
        if (!this.running || token !== this.token) return;
        if (!this.queue.length) this.refill();
        this.target = this.queue.pop();
        const shown = this.label(this.target);
        this.state = "ready";
        this.promptEl.textContent = "Get ready: " + shown;

        setTimeout(() => {
            if (!this.running || token !== this.token) return;
            this.corners = this.getCorners();
            this.frames = [];
            this.t0 = performance.now();
            this.state = "recording";
            this.promptEl.textContent = "NOW: " + shown;
            setTimeout(() => this.finish(token), WINDOW_MS);
        }, READY_MS);
    }

    onFrame(hands, handedness) {
        if (this.state !== "recording") return;
        this.frames.push({
            t: Math.round(performance.now() - this.t0),
            hands: hands.map((lm, i) => ({
                side: handedness[i] && handedness[i][0] ? handedness[i][0].categoryName : "?",
                lm: lm.map((p) => [+p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4)]),
            })),
        });
    }

    finish(token) {
        if (!this.running || token !== this.token) return;
        this.state = "idle";
        const visible = this.frames.filter((f) => f.hands.length > 0).length;
        if (this.frames.length >= 10 && visible / this.frames.length > 0.8 && this.corners) {
            this.samples.push({
                session: this.session,
                label: this.target,
                mirrored: true,
                corners: this.corners,
                meta: this.getMeta(),
                frames: this.frames,
            });
            this.total++;
        } else {
            this.queue.push(this.target);
            this.promptEl.textContent = "Hands not visible, repeating.";
        }
        this.updateCount();
        setTimeout(() => this.next(token), GAP_MS);
    }

    updateCount() {
        this.countEl.textContent = `Samples collected: ${this.total} (unsaved: ${this.samples.length})`;
    }

    download() {
        if (!this.samples.length) return;
        const text = this.samples.map((s) => JSON.stringify(s)).join("\n");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
        a.download = `airtype-${this.session}-${this.total}.jsonl`;
        a.click();
        this.samples = [];
        this.updateCount();
    }
}
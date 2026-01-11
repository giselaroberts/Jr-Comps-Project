// ==== UI elements ====
const startButton = document.getElementById("start");
const uploadButton = document.getElementById("upload");
const fileInput = document.getElementById("file");
const bgVideo = document.getElementById("bgvideo");

const canvas = document.getElementById("visualizer");
const ctx = canvas.getContext("2d");

// Initial canvas size + responsive resize
function sizeCanvas() {
    const w = Math.max(480, Math.floor(window.innerWidth * 0.8));
    canvas.width = w;
    canvas.height = 400;
}
sizeCanvas();
window.addEventListener("resize", sizeCanvas);

// ==== Audio plumbing ====
const audioContext = new (window.AudioContext || window.webkitAudioContext)();
let analyser, dataArray;

// Keep references so we can switch sources cleanly
let currentMediaStream = null;      // for mic
let currentMediaSourceNode = null;  // for <video>
let micSourceNode = null;

// Maintain current blob URL (local file) so we can revoke it
let lastObjectURL = null;

// Extra: keep last spectrum for onset detection
let prevSpec = null;
let lastBeatMs = 0;
const BEAT_COOLDOWN_MS = 180; // ~ up to ~180 BPM

// Visual mode: "bars" or "blooms" (press 'B'/'G' to toggle)
let mode = "bars";

// Seeded RNG for blooms (deterministic feel if desired)
let rngSeed = 1234;
function seededRng(seed) {
    let x = seed >>> 0;
    return () => {
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
        return ((x >>> 0) / 4294967296);
    };
}
let rng = seededRng(rngSeed);

// Ensure we have an analyser ready
function ensureAnalyser() {
    if (analyser) return;
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.8;
    dataArray = new Uint8Array(analyser.frequencyBinCount);
}

// Disconnect + clean up current audio source (mic or media element)
function disconnectCurrentSource() {
    // Stop mic tracks if any
    if (currentMediaStream) {
        currentMediaStream.getTracks().forEach(t => t.stop());
        currentMediaStream = null;
    }
    // Disconnect any existing source nodes
    if (micSourceNode) {
        try { micSourceNode.disconnect(); } catch {}
        micSourceNode = null;
    }
    if (currentMediaSourceNode) {
        try { currentMediaSourceNode.disconnect(); } catch {}
        currentMediaSourceNode = null;
    }
}

// ==== MIC INPUT ====
async function setupMic() {
    ensureAnalyser();
    try {
        disconnectCurrentSource();
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        currentMediaStream = stream;

        micSourceNode = audioContext.createMediaStreamSource(stream);
        micSourceNode.connect(analyser);

        startRenderLoop();
        console.log("Microphone access granted!");
    } catch (error) {
        console.error("Microphone access denied:", error);
        alert("Microphone access was denied or unavailable.");
    }
}

// ==== VIDEO INPUT (MediaElementSource) ====
async function connectMediaElement(videoEl) {
    ensureAnalyser();
    disconnectCurrentSource(); // stop mic if it was on

    // Important: create a MediaElementSource from the *same* element used for playback
    currentMediaSourceNode = audioContext.createMediaElementSource(videoEl);
    currentMediaSourceNode.connect(analyser);
    // Optional: route to speakers; comment this out if you don't want to hear it.
    analyser.connect(audioContext.destination);

    startRenderLoop();
}

// ==== Bands + onset detection helpers ====
function getBands() {
    if (!analyser) return { low: 0, mid: 0, high: 0 };
    analyser.getByteFrequencyData(dataArray);
    const N = dataArray.length;
    let low=0, mid=0, high=0;
    const L = Math.min(32, N);
    const M = Math.min(160, N);
    for (let i=0; i<L; i++) low += dataArray[i];
    for (let i=L; i<M; i++) mid += dataArray[i];
    for (let i=M; i<N; i++) high += dataArray[i];
    return {
        low:  low / Math.max(1, L),
        mid:  mid / Math.max(1, M - L),
        high: high / Math.max(1, N - M),
    };
}

function detectBeat(nowMs) {
    if (!analyser) return false;
    analyser.getByteFrequencyData(dataArray);
    if (!prevSpec) prevSpec = new Uint8Array(dataArray);
    let flux = 0;
    for (let i=0; i<dataArray.length; i++) {
        const d = dataArray[i] - prevSpec[i];
        if (d > 0) flux += d;
    }
    prevSpec.set(dataArray);

    const THRESH = 9;
    if (flux > THRESH && (nowMs - lastBeatMs) > BEAT_COOLDOWN_MS) {
        lastBeatMs = nowMs;
        return true;
    }
    return false;
}

// ==== Blooms visual ====
const blooms = [];
function spawnBloom(bands) {
    const x = Math.random() * canvas.width;
    const y = Math.random() * canvas.height;
    const hue = (200 + bands.mid * 0.6 + Math.random() * 40) % 360;
    blooms.push({
        x, y, r: 6, alpha: 1.0, hue,
        grow: 2 + bands.low * 0.02,
    });
    if (blooms.length > 500) blooms.shift();
}

function drawBlooms(bands) {
    ctx.fillStyle = "rgba(15,16,32,0.2)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (const b of blooms) {
        b.r += b.grow * 0.5;
        b.alpha -= 0.008;
        if (b.alpha < 0) b.alpha = 0;

        const sat = 70, light = 55;
        const rgb = hslToRgb(b.hue/360, sat/100, light/100);
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${b.alpha})`;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI*2);
        ctx.fill();
    }
    for (let i=blooms.length-1;i>=0;i--) if (blooms[i].alpha<=0) blooms.splice(i,1);
}

function hslToRgb(h, s, l){
    if (s === 0) { const v = Math.round(l*255); return [v,v,v]; }
    const q = l < 0.5 ? l*(1+s) : l+s-l*s;
    const p = 2*l - q;
    const to = (t)=>{
        if (t<0) t+=1; if (t>1) t-=1;
        if (t<1/6) return p+(q-p)*6*t;
        if (t<1/2) return q;
        if (t<2/3) return p+(q-p)*(2/3 - t)*6;
        return p;
    };
    const r = to(h+1/3), g = to(h), b = to(h-1/3);
    return [Math.round(r*255), Math.round(g*255), Math.round(b*255)];
}

// ==== Bars visual ====
function drawBars() {
    analyser.getByteFrequencyData(dataArray);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const barWidth = (canvas.width / dataArray.length) * 2;
    let x = 0;
    for (let i = 0; i < dataArray.length; i++) {
        const h = dataArray[i];
        const r = 50 + h;
        const g = 40 + Math.min(255, i * 2);
        const b = 160 + (i % 80);
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.fillRect(x, canvas.height - h, barWidth, h);
        x += barWidth + 1;
    }
}

// ==== Main render loop ====
let rafOn = false;
function startRenderLoop() {
    if (rafOn) return;
    rafOn = true;
    (function draw(){
        requestAnimationFrame(draw);
        if (!analyser) return;
        const now = performance.now();
        const bands = getBands();
        if (mode === "bars") {
            drawBars();
        } else {
            if (detectBeat(now)) {
                const n = 1 + Math.floor((bands.low + bands.mid)/160);
                for (let i=0;i<n;i++) spawnBloom(bands);
            }
            drawBlooms(bands);
        }
    })();
}

// ==== Buttons ====
// Start (mic)
startButton.addEventListener("click", () => {
    if (audioContext.state === "suspended") audioContext.resume();
    setupMic();
});

// Upload
uploadButton.addEventListener("click", async (evt) => {
    if (audioContext.state === "suspended") await audioContext.resume();

    // Open Finder (local file picker)
    fileInput.click();
});

// Local file flow
fileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // If user selected "URL" instead (you can keep both flows if you want):
    // (Commented out by default)
    // const isURL = typeof file === "string";

    // Clean up any previous object URL
    if (lastObjectURL) {
        try { URL.revokeObjectURL(lastObjectURL); } catch {}
        lastObjectURL = null;
    }

    const blobUrl = URL.createObjectURL(file);
    lastObjectURL = blobUrl;

    try {
        bgVideo.src = blobUrl;
        bgVideo.muted = false;     // user gesture allows unmute+play
        await bgVideo.play();
        await connectMediaElement(bgVideo);
    } catch (e2) {
        console.error("Failed to play local file:", e2);
        alert("Couldn’t play that video file.");
    }

    // Optional: reset the file input so picking the same file again still triggers change
    fileInput.value = "";
});

// Optional: also support direct URL paste via prompt (Cmd/Ctrl+U)
window.addEventListener("keydown", async (e) => {
    const key = e.key.toLowerCase();
    if (key === "b") mode = "bars";
    if (key === "g") mode = "blooms";

    // Quick URL paste helper (Cmd/Ctrl+U)
    if ((e.ctrlKey || e.metaKey) && key === "u") {
        e.preventDefault();
        if (audioContext.state === "suspended") await audioContext.resume();
        const url = prompt("Paste a DIRECT video URL (mp4/webm). Note: YouTube links can’t be analyzed directly in-browser due to cross-origin restrictions.");
        if (!url) return;

        if (/youtube\.com|youtu\.be/i.test(url)) {
            alert(
                "YouTube audio can’t be routed to Web Audio in a pure front-end page (cross-origin iframe).\n\n" +
                "Options:\n• Use a local video file (Upload button),\n" +
                "• Or paste a direct MP4/WebM URL with CORS,\n" +
                "• Or add a tiny backend that proxies the audio as a same-origin stream."
            );
            return;
        }

        try {
            if (lastObjectURL) { try { URL.revokeObjectURL(lastObjectURL); } catch {} }
            lastObjectURL = null;

            bgVideo.src = url;
            bgVideo.muted = false;
            await bgVideo.play();
            await connectMediaElement(bgVideo);
        } catch (e3) {
            console.error("Failed to load/play URL:", e3);
            alert("Couldn’t load that URL. Make sure it’s a direct MP4/WebM link with CORS enabled.");
        }
    }
});

/*// Select the button
const startButton = document.getElementById("start");

//canvas
const canvas = document.getElementById("visualizer");
const ctx = canvas.getContext("2d");

// Set canvas size
canvas.width = window.innerWidth * 0.8;
canvas.height = 400;

// Create an AudioContext
const audioContext = new (window.AudioContext || window.webkitAudioContext)();
let analyser, dataArray;

// Function to set up audio input
async function setupAudio() {
    try {
        // Ask for microphone permission
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

        // Create an audio source from the microphone
        const source = audioContext.createMediaStreamSource(stream);

        // Create an analyser node
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 256; // Controls frequency resolution
        const bufferLength = analyser.frequencyBinCount; // Half of fftSize
        dataArray = new Uint8Array(bufferLength); // Holds frequency data

        // Connect audio source to analyser
        source.connect(analyser);

        //start drawing visualizer
        drawVisualizer();

        console.log("Microphone access granted!");
    } catch (error) {
        console.error("Microphone access denied:", error);
    }
}

//capture frequency data and draw on canvas
// Get frequency data and draw on canvas
function drawVisualizer() {
    requestAnimationFrame(drawVisualizer); // Repeat forever

    analyser.getByteFrequencyData(dataArray); // Update dataArray with frequencies

    ctx.clearRect(0, 0, canvas.width, canvas.height); // Clear previous frame

    const barWidth = (canvas.width / dataArray.length) * 2;
    let barHeight;
    let x = 0;

    for (let i = 0; i < dataArray.length; i++) {
        barHeight = dataArray[i];

        // Make colorful bars (you can customize this!)
        ctx.fillStyle = `rgb(${barHeight + 100}, 50, 200)`;
        ctx.fillRect(x, canvas.height - barHeight, barWidth, barHeight);

        x += barWidth + 1;
    }
}

// Run setup when user clicks the start button
startButton.addEventListener("click", () => {
    if (audioContext.state === "suspended") {
        audioContext.resume(); // Resume context if needed
    }
    setupAudio();
});*/
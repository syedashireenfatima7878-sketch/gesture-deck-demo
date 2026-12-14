import { GestureEngine, HAND_CONNECTIONS } from "./gesture.js";

const PDFJS_VERSION = "4.8.69";
const MEDIAPIPE_VERSION = "0.10.18";

const PDFJS_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`;
const PDFJS_WORKER_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;
const MEDIAPIPE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`;
const MEDIAPIPE_WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const HAND_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_DPR = 3;
const MAX_CANVAS_DIM = 4096;

// DOM references
const appEl = document.getElementById("app");
const deckNameEl = document.getElementById("deck-name");
const slideBadgeEl = document.getElementById("slide-badge");
const fsCounterEl = document.getElementById("fs-counter");
const pdfInputEl = document.getElementById("pdf-input");
const btnUpload = document.getElementById("btn-upload");
const btnSample = document.getElementById("btn-sample");
const btnResetZoom = document.getElementById("btn-reset-zoom");
const resetZoomLabelEl = document.getElementById("reset-zoom-label");
const btnLock = document.getElementById("btn-lock");
const lockLabelEl = document.getElementById("lock-label");
const iconLockEl = document.getElementById("icon-lock");
const btnGuide = document.getElementById("btn-guide");
const btnCloseGuide = document.getElementById("btn-close-guide");
const gestureGuideEl = document.getElementById("gesture-guide");
const btnFullscreen = document.getElementById("btn-fullscreen");
const fullscreenLabelEl = document.getElementById("fullscreen-label");
const btnFsExit = document.getElementById("btn-fs-exit");

const stageAreaEl = document.getElementById("stage-area");
const uploadNoticeEl = document.getElementById("upload-notice");
const uploadNoticeTextEl = document.getElementById("upload-notice-text");
const btnCloseNotice = document.getElementById("btn-close-notice");
const dropOverlayEl = document.getElementById("drop-overlay");
const slideFrameEl = document.getElementById("slide-frame");
const slideZoomLayerEl = document.getElementById("slide-zoom-layer");
const slideCanvas = document.getElementById("slide-canvas");
const slideCtx = slideCanvas.getContext("2d", { alpha: false });
const highlightCanvas = document.getElementById("highlight-canvas");
const highlightCtx = highlightCanvas.getContext("2d");
const confettiCanvas = document.getElementById("confetti-canvas");
const confettiCtx = confettiCanvas.getContext("2d");
const laserDotEl = document.getElementById("laser-dot");
const swipeCueEl = document.getElementById("swipe-cue");
const stageStatusEl = document.getElementById("stage-status");

const btnPrev = document.getElementById("btn-prev");
const btnNext = document.getElementById("btn-next");
const slideDotsEl = document.getElementById("slide-dots");

const cameraDockEl = document.getElementById("camera-dock");
const statusDotEl = document.getElementById("status-dot");
const gestureLabelEl = document.getElementById("gesture-label");
const btnCamToggle = document.getElementById("btn-cam-toggle");
const webcamEl = document.getElementById("webcam");
const overlayCanvas = document.getElementById("overlay-canvas");
const overlayCtx = overlayCanvas.getContext("2d");
const cameraAlertEl = document.getElementById("camera-alert");
const cameraAlertTitleEl = document.getElementById("camera-alert-title");
const cameraAlertBodyEl = document.getElementById("camera-alert-body");
const btnCamRetry = document.getElementById("btn-cam-retry");
const progressBarEl = document.getElementById("camera-progress-bar");

// App state
const gestureEngine = new GestureEngine();
let pdfjsLib = null;
let pdfDoc = null;
let currentPage = 1;
let totalPages = 0;
let activeLoadingTask = null;
let activeRenderTask = null;
let activePreRenderTask = null;
let preRenderRafId = null;
let loadRequestId = 0;
let renderQueueId = 0;
let slideCache = new Map();
let dragDepth = 0;
let cueTimer = null;
let resizeTimer = null;

let handLandmarker = null;
let mediaStream = null;
let rafId = null;
let lastVideoTime = -1;
let isTrackingInitializing = false;

let currentZoom = 1;
const HIGHLIGHT_FADE_MS = 4000;
const HIGHLIGHT_FADE_WINDOW_MS = 800;
const HIGHLIGHT_STROKE_CHUNK_MS = 2000;
let highlightStrokes = [];
let activeHighlightStroke = null;
let highlightRafId = null;

const PARTY_COOLDOWN_MS = 3000;
let lastPartyPopperAt = -Infinity;
let confettiRafId = null;

// --- Utility ---
function formatSlideCounter(page, total) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(page)} / ${pad(total)}`;
}

function showStageMessage(msg) {
  stageStatusEl.textContent = msg;
  stageStatusEl.hidden = false;
}

function hideStageMessage() {
  stageStatusEl.hidden = true;
}

function showUploadNotice(msg) {
  uploadNoticeTextEl.textContent = msg;
  uploadNoticeEl.hidden = false;
}

function hideUploadNotice() {
  uploadNoticeEl.hidden = true;
  uploadNoticeTextEl.textContent = "";
}

function formatFileSizeMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function flashSwipeCue(text) {
  swipeCueEl.textContent = text;
  swipeCueEl.hidden = false;
  clearTimeout(cueTimer);
  cueTimer = setTimeout(() => {
    swipeCueEl.hidden = true;
  }, 750);
}

function updateLockUI(locked) {
  btnLock.setAttribute("aria-pressed", String(locked));
  btnLock.classList.toggle("is-locked", locked);
  lockLabelEl.textContent = locked ? "Locked" : "Unlocked";
  iconLockEl.innerHTML = locked
    ? '<rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1"/><path d="M5.25 7.25V5.25a2.75 2.75 0 0 1 5.5 0v2"/>'
    : '<rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1"/><path d="M5.25 7.25V5.25a2.75 2.75 0 0 1 5.15-1.35"/>';
  if (locked) {
    laserDotEl.hidden = true;
    activeHighlightStroke = null;
  }
}

function applyZoom(zoom) {
  currentZoom = zoom;
  slideZoomLayerEl.style.setProperty("--slide-zoom", zoom.toFixed(4));
  const isZoomed = zoom > 1.02;
  btnResetZoom.disabled = !isZoomed;
  btnResetZoom.classList.toggle("is-zoomed", isZoomed);
  resetZoomLabelEl.textContent = isZoomed ? `Reset (${zoom.toFixed(1)}x)` : "Reset Zoom";
}

function resetZoom(showCue = false) {
  gestureEngine.resetZoom(true);
  applyZoom(1);
  if (showCue) {
    flashSwipeCue("ZOOM 1.0x");
  }
}

function clearHighlighterStrokes() {
  highlightStrokes = [];
  activeHighlightStroke = null;
  if (highlightRafId) {
    cancelAnimationFrame(highlightRafId);
    highlightRafId = null;
  }
  highlightCtx.clearRect(0, 0, highlightCanvas.width, highlightCanvas.height);
}

function updateNavUI() {
  const counter = formatSlideCounter(currentPage, totalPages || 0);
  slideBadgeEl.textContent = counter;
  fsCounterEl.textContent = counter;
  btnPrev.disabled = !pdfDoc || currentPage <= 1;
  btnNext.disabled = !pdfDoc || currentPage >= totalPages;

  const dots = slideDotsEl.querySelectorAll(".slide-dot");
  dots.forEach((dot, idx) => {
    dot.setAttribute("aria-selected", String(idx + 1 === currentPage));
  });

  const activeDot = dots[currentPage - 1];
  if (activeDot) {
    const left = activeDot.offsetLeft;
    const right = left + activeDot.offsetWidth;
    if (left < slideDotsEl.scrollLeft) {
      slideDotsEl.scrollLeft = Math.max(0, left - 8);
    } else if (right > slideDotsEl.scrollLeft + slideDotsEl.clientWidth) {
      slideDotsEl.scrollLeft = right - slideDotsEl.clientWidth + 8;
    }
  }
}

function rebuildSlideDots() {
  slideDotsEl.innerHTML = "";
  slideDotsEl.classList.toggle("is-dense", totalPages > 16);
  for (let i = 1; i <= totalPages; i++) {
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "slide-dot";
    dot.setAttribute("role", "tab");
    dot.setAttribute("aria-label", `Go to slide ${i}`);
    dot.setAttribute("aria-selected", String(i === currentPage));
    dot.addEventListener("click", () => {
      const dir = i > currentPage ? "next" : i < currentPage ? "prev" : null;
      goToPage(i, dir);
    });
    slideDotsEl.appendChild(dot);
  }
}

// --- PDF.js Engine ---
async function ensurePdfJs() {
  if (pdfjsLib) return pdfjsLib;
  pdfjsLib = await import(PDFJS_URL);
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  return pdfjsLib;
}

function clearSlideCache() {
  for (const entry of slideCache.values()) {
    if (entry?.canvas) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
  }
  slideCache.clear();
}

function pruneSlideCache() {
  const keepCurrent = currentPage;
  const keepNext = currentPage + 1;
  for (const [pageNum, entry] of slideCache.entries()) {
    if (pageNum !== keepCurrent && pageNum !== keepNext) {
      if (entry?.canvas) {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      }
      slideCache.delete(pageNum);
    }
  }
}

function cancelActiveRenderTasks() {
  if (preRenderRafId) {
    cancelAnimationFrame(preRenderRafId);
    preRenderRafId = null;
  }
  if (activeRenderTask) {
    try {
      activeRenderTask.cancel();
    } catch {
      // Ignore cancel errors
    }
    activeRenderTask = null;
  }
  if (activePreRenderTask) {
    try {
      activePreRenderTask.cancel();
    } catch {
      // Ignore cancel errors
    }
    activePreRenderTask = null;
  }
}

function describePdfError(err, displayName) {
  const name = err?.name || "";
  const msg = String(err?.message || "");
  if (name === "PasswordException" || /password/i.test(msg)) {
    return `"${displayName}" is password protected. Please remove the password and try again.`;
  }
  if (
    name === "InvalidPDFException" ||
    name === "FormatError" ||
    name === "MissingPDFException" ||
    /invalid pdf|corrupt|xref|header/i.test(msg)
  ) {
    return `Could not open "${displayName}". The file appears to be corrupted or is not a valid PDF.`;
  }
  if (!pdfjsLib) {
    return "Could not load the PDF viewer engine. Check your network connection and try again.";
  }
  return `Could not open "${displayName}". Please try another PDF file.`;
}

function getStageContentBox() {
  const cs = getComputedStyle(stageAreaEl);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const availW = Math.max(Math.floor(stageAreaEl.clientWidth - padX), 200);
  const availH = Math.max(Math.floor(stageAreaEl.clientHeight - padY), 140);
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  return {
    availW,
    availH,
    dpr,
    stageKey: `${availW}x${availH}@${dpr.toFixed(2)}`,
  };
}

function computeSlideMetrics(baseViewport) {
  const rawW = Number(baseViewport?.width);
  const rawH = Number(baseViewport?.height);
  const safeW = Number.isFinite(rawW) && rawW > 0 ? rawW : 1600;
  const safeH = Number.isFinite(rawH) && rawH > 0 ? rawH : 900;
  const aspect = safeW / safeH;

  const { availW, availH, dpr, stageKey } = getStageContentBox();
  let cssW = availW;
  let cssH = cssW / aspect;
  if (cssH > availH) {
    cssH = availH;
    cssW = cssH * aspect;
  }
  cssW = Math.max(1, Math.floor(cssW));
  cssH = Math.max(1, Math.floor(cssH));

  let pixelW = Math.max(1, Math.round(cssW * dpr));
  let pixelH = Math.max(1, Math.round(cssH * dpr));
  const maxSide = Math.max(pixelW, pixelH);
  if (maxSide > MAX_CANVAS_DIM) {
    const clampScale = MAX_CANVAS_DIM / maxSide;
    pixelW = Math.max(1, Math.round(pixelW * clampScale));
    pixelH = Math.max(1, Math.round(pixelH * clampScale));
  }

  const scale = pixelW / safeW;
  return { aspect, cssW, cssH, pixelW, pixelH, scale, stageKey };
}

function applySlideFrameSize(metrics) {
  slideFrameEl.style.setProperty("--slide-aspect", metrics.aspect.toFixed(6));
  slideFrameEl.style.width = `${metrics.cssW}px`;
  slideFrameEl.style.height = `${metrics.cssH}px`;
}

async function renderPageToOffscreen(pageNum, doc, isPreRender) {
  const page = await doc.getPage(pageNum);
  const baseViewport = page.getViewport({ scale: 1 });
  const metrics = computeSlideMetrics(baseViewport);
  const viewport = page.getViewport({ scale: metrics.scale });

  const offCanvas = document.createElement("canvas");
  offCanvas.width = Math.max(1, Math.round(viewport.width));
  offCanvas.height = Math.max(1, Math.round(viewport.height));
  const offCtx = offCanvas.getContext("2d", { alpha: false });
  offCtx.fillStyle = "#FFFFFF";
  offCtx.fillRect(0, 0, offCanvas.width, offCanvas.height);

  const task = page.render({
    canvasContext: offCtx,
    viewport,
  });

  if (isPreRender) {
    activePreRenderTask = task;
  } else {
    activeRenderTask = task;
  }

  try {
    await task.promise;
  } catch (err) {
    offCanvas.width = 0;
    offCanvas.height = 0;
    throw err;
  } finally {
    if (isPreRender && activePreRenderTask === task) {
      activePreRenderTask = null;
    } else if (!isPreRender && activeRenderTask === task) {
      activeRenderTask = null;
    }
  }

  return {
    pageNum,
    ...metrics,
    canvas: offCanvas,
  };
}

function paintEntryToSlideCanvas(entry, direction) {
  applySlideFrameSize(entry);
  if (slideCanvas.width !== entry.canvas.width || slideCanvas.height !== entry.canvas.height) {
    slideCanvas.width = entry.canvas.width;
    slideCanvas.height = entry.canvas.height;
  }
  slideCtx.drawImage(entry.canvas, 0, 0);

  if (direction) {
    slideCanvas.classList.remove("transition-next", "transition-prev");
    void slideCanvas.offsetWidth;
    slideCanvas.classList.add(direction === "next" ? "transition-next" : "transition-prev");
  }
}

function schedulePreRenderNext(myRenderId) {
  if (!pdfDoc || currentPage >= totalPages) return;
  const nextPageNum = currentPage + 1;
  const { stageKey } = getStageContentBox();
  const cached = slideCache.get(nextPageNum);
  if (cached && cached.stageKey === stageKey) {
    return;
  }

  preRenderRafId = requestAnimationFrame(async () => {
    preRenderRafId = null;
    if (!pdfDoc || myRenderId !== renderQueueId) return;
    const docRef = pdfDoc;
    try {
      const entry = await renderPageToOffscreen(nextPageNum, docRef, true);
      if (myRenderId !== renderQueueId || pdfDoc !== docRef) {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
        return;
      }
      slideCache.set(nextPageNum, entry);
      pruneSlideCache();
    } catch (err) {
      if (err?.name !== "RenderingCancelledException") {
        console.warn(`Pre-render skipped for slide ${nextPageNum}:`, err);
      }
    }
  });
}

async function loadPdfDocument(source, displayName, isSample = false) {
  const myLoadId = ++loadRequestId;
  if (activeLoadingTask) {
    try {
      await activeLoadingTask.destroy();
    } catch {
      // Ignore destroy errors on superseded load
    }
    activeLoadingTask = null;
  }

  hideUploadNotice();
  showStageMessage("Loading slides...");

  let newDoc = null;
  try {
    const lib = await ensurePdfJs();
    if (myLoadId !== loadRequestId) return;

    const loadingTask = lib.getDocument(source);
    activeLoadingTask = loadingTask;
    newDoc = await loadingTask.promise;
    if (activeLoadingTask === loadingTask) {
      activeLoadingTask = null;
    }

    if (myLoadId !== loadRequestId) {
      await newDoc.destroy().catch(() => {});
      return;
    }

    if (!newDoc.numPages || newDoc.numPages < 1) {
      throw new Error("Invalid PDF: document has no pages.");
    }

    // Verify first page can be opened before replacing the active deck
    await newDoc.getPage(1);
    if (myLoadId !== loadRequestId) {
      await newDoc.destroy().catch(() => {});
      return;
    }

    cancelActiveRenderTasks();
    renderQueueId++;
    clearSlideCache();

    if (pdfDoc) {
      await pdfDoc.destroy().catch(() => {});
      pdfDoc = null;
    }

    pdfDoc = newDoc;
    newDoc = null;
    totalPages = pdfDoc.numPages;
    currentPage = 1;
    deckNameEl.textContent = displayName;
    deckNameEl.title = displayName;
    btnSample.hidden = isSample;
    laserDotEl.hidden = true;
    clearHighlighterStrokes();
    resetZoom(false);

    rebuildSlideDots();
    updateNavUI();
    await renderCurrentSlide(null);
    if (myLoadId === loadRequestId) {
      hideStageMessage();
    }
  } catch (err) {
    if (newDoc) {
      await newDoc.destroy().catch(() => {});
    }
    if (myLoadId !== loadRequestId) return;

    console.error("Failed to load PDF:", err);
    const message = describePdfError(err, displayName);
    if (pdfDoc) {
      hideStageMessage();
      showUploadNotice(message);
    } else {
      showStageMessage(message);
    }
  }
}

async function loadSampleDeck() {
  await loadPdfDocument("./sample.pdf", "sample.pdf", true);
}

async function loadUploadedFile(file) {
  if (!file) return;
  const displayName = file.name || "presentation.pdf";
  const lowerName = displayName.toLowerCase();
  const isPdf =
    lowerName.endsWith(".pdf") ||
    file.type === "application/pdf" ||
    file.type === "application/x-pdf";

  if (!isPdf) {
    showUploadNotice("Please export your presentation as PDF first.");
    return;
  }

  if (file.size === 0) {
    showUploadNotice(`Could not open "${displayName}". The file is empty or corrupted.`);
    return;
  }

  if (file.size > MAX_PDF_BYTES) {
    showUploadNotice(
      `"${displayName}" is too large (${formatFileSizeMB(file.size)}). Maximum allowed size is 50 MB.`
    );
    return;
  }

  try {
    const buffer = await file.arrayBuffer();
    await loadPdfDocument({ data: new Uint8Array(buffer) }, displayName, false);
  } catch (err) {
    console.error("Failed to read uploaded file:", err);
    showUploadNotice(`Could not read "${displayName}". Please try another PDF file.`);
  }
}

async function renderCurrentSlide(direction) {
  if (!pdfDoc) return;
  const myRenderId = ++renderQueueId;
  const docRef = pdfDoc;
  const targetPage = currentPage;

  try {
    cancelActiveRenderTasks();

    const { stageKey } = getStageContentBox();
    const cached = slideCache.get(targetPage);
    if (cached && cached.stageKey === stageKey) {
      paintEntryToSlideCanvas(cached, direction);
      pruneSlideCache();
      schedulePreRenderNext(myRenderId);
      return;
    }

    const entry = await renderPageToOffscreen(targetPage, docRef, false);
    if (myRenderId !== renderQueueId || pdfDoc !== docRef || currentPage !== targetPage) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
      return;
    }

    slideCache.set(targetPage, entry);
    paintEntryToSlideCanvas(entry, direction);
    pruneSlideCache();
    schedulePreRenderNext(myRenderId);
  } catch (err) {
    if (err?.name !== "RenderingCancelledException") {
      console.error("Slide render error:", err);
      if (myRenderId === renderQueueId && pdfDoc === docRef) {
        showUploadNotice(`Could not render slide ${targetPage}.`);
      }
    }
  }
}

function goToPage(targetPage, direction = null) {
  if (!pdfDoc) return;
  const clamped = Math.max(1, Math.min(totalPages, targetPage));
  if (clamped === currentPage) return;
  currentPage = clamped;
  clearHighlighterStrokes();
  updateNavUI();
  renderCurrentSlide(direction);
  if (currentPage === totalPages && totalPages > 1) {
    triggerPartyPopper(performance.now());
  }
}

function nextSlide(fromGesture = false) {
  if (!pdfDoc || currentPage >= totalPages) {
    if (fromGesture && pdfDoc) flashSwipeCue("LAST SLIDE");
    return;
  }
  goToPage(currentPage + 1, "next");
  if (fromGesture) flashSwipeCue("NEXT ->");
}

function prevSlide(fromGesture = false) {
  if (!pdfDoc || currentPage <= 1) {
    if (fromGesture && pdfDoc) flashSwipeCue("FIRST SLIDE");
    return;
  }
  goToPage(currentPage - 1, "prev");
  if (fromGesture) flashSwipeCue("<- PREV");
}

// --- Fullscreen Mode ---
function syncFullscreenState() {
  const active = Boolean(document.fullscreenElement) || appEl.classList.contains("is-fullscreen-fallback");
  appEl.classList.toggle("is-fullscreen", active);
  fullscreenLabelEl.textContent = active ? "Exit" : "Present";
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderCurrentSlide(null), 80);
}

async function toggleFullscreen() {
  const isNativeFs = Boolean(document.fullscreenElement);
  const isFallbackFs = appEl.classList.contains("is-fullscreen-fallback");

  if (isNativeFs) {
    await document.exitFullscreen().catch(() => {});
    return;
  }
  if (isFallbackFs) {
    appEl.classList.remove("is-fullscreen-fallback");
    syncFullscreenState();
    return;
  }

  if (document.fullscreenEnabled && document.documentElement.requestFullscreen) {
    try {
      await Promise.race([
        document.documentElement.requestFullscreen().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 250)),
      ]);
      if (document.fullscreenElement) {
        return;
      }
    } catch {
      // Fall back to CSS fullscreen if browser blocks native fullscreen
    }
  }
  appEl.classList.add("is-fullscreen-fallback");
  syncFullscreenState();
}

// --- Camera & MediaPipe HandLandmarker ---
function setCameraAlert(title, body, showRetry = true) {
  cameraAlertTitleEl.textContent = title;
  cameraAlertBodyEl.textContent = body;
  btnCamRetry.hidden = !showRetry;
  cameraAlertEl.hidden = false;
  statusDotEl.dataset.state = "error";
  gestureLabelEl.textContent = "CAMERA OFF";
  progressBarEl.style.width = "0%";
}

function clearCameraAlert() {
  cameraAlertEl.hidden = true;
}

function describeCameraError(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return {
      title: "Camera permission denied",
      body: "Allow camera access in your browser site settings, then click Retry. Arrow keys still work.",
    };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return {
      title: "No camera found",
      body: "Connect a webcam and click Retry. Arrow keys still control your slides.",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return {
      title: "Camera in use",
      body: "Close any other app using your webcam, then click Retry.",
    };
  }
  return {
    title: "Camera unavailable",
    body: "Could not access the webcam. Arrow keys remain active for presenting.",
  };
}

async function createHandLandmarkerInstance() {
  const visionPkg = await import(MEDIAPIPE_URL);
  const { FilesetResolver, HandLandmarker } = visionPkg;
  const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

  try {
    return await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: HAND_MODEL_URL,
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.55,
    });
  } catch {
    // Fallback to CPU delegate if WebGL delegate fails on classroom hardware
    return await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: HAND_MODEL_URL,
        delegate: "CPU",
      },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.55,
    });
  }
}

function drawMirroredLandmarks(hands, result) {
  const w = webcamEl.videoWidth || 640;
  const h = webcamEl.videoHeight || 400;
  if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
    overlayCanvas.width = w;
    overlayCanvas.height = h;
  }
  overlayCtx.clearRect(0, 0, w, h);

  if (!hands || hands.length === 0) return;

  for (const landmarks of hands) {
    // Draw hand skeleton connections (mirrored X to match video CSS scaleX(-1))
    overlayCtx.lineWidth = 2;
    overlayCtx.strokeStyle = result.isLocked
      ? "rgba(232, 93, 4, 0.85)"
      : "rgba(250, 248, 244, 0.82)";

    overlayCtx.beginPath();
    for (const [a, b] of HAND_CONNECTIONS) {
      const pA = landmarks[a];
      const pB = landmarks[b];
      overlayCtx.moveTo((1 - pA.x) * w, pA.y * h);
      overlayCtx.lineTo((1 - pB.x) * w, pB.y * h);
    }
    overlayCtx.stroke();

    // Draw 21 landmark points
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      const x = (1 - lm.x) * w;
      const y = lm.y * h;
      const isIndexTip =
        i === 8 &&
        (result.posture === "POINT" || result.posture === "HIGHLIGHT") &&
        !result.isLocked;
      const isFingerTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;

      overlayCtx.beginPath();
      overlayCtx.arc(x, y, isIndexTip ? 5.5 : isFingerTip ? 3.5 : 2.5, 0, Math.PI * 2);
      overlayCtx.fillStyle = isIndexTip || result.isLocked ? "#E85D04" : "#FAF8F4";
      overlayCtx.fill();
    }
  }
}

function addHighlightPoint(pt, nowMs) {
  const sx = 0.5 + (pt.x - 0.5) / currentZoom;
  const sy = 0.5 + (pt.y - 0.5) / currentZoom;

  if (
    activeHighlightStroke &&
    nowMs - activeHighlightStroke.startedAt >= HIGHLIGHT_STROKE_CHUNK_MS &&
    activeHighlightStroke.points.length > 0
  ) {
    const lastPt = activeHighlightStroke.points[activeHighlightStroke.points.length - 1];
    activeHighlightStroke = {
      startedAt: nowMs,
      updatedAt: nowMs,
      points: [{ x: lastPt.x, y: lastPt.y }],
    };
    highlightStrokes.push(activeHighlightStroke);
  }

  if (!activeHighlightStroke) {
    activeHighlightStroke = {
      startedAt: nowMs,
      updatedAt: nowMs,
      points: [{ x: sx, y: sy }],
    };
    highlightStrokes.push(activeHighlightStroke);
  } else {
    const pts = activeHighlightStroke.points;
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(sx - prev.x, sy - prev.y) >= 0.002) {
      pts.push({ x: sx, y: sy });
    }
    activeHighlightStroke.updatedAt = nowMs;
  }

  ensureHighlighterLoop();
}

function renderHighlighterFrame(now) {
  const rect = slideFrameEl.getBoundingClientRect();
  const cssW = Math.max(rect.width, 320);
  const cssH = Math.max(rect.height, 180);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);

  if (highlightCanvas.width !== targetW || highlightCanvas.height !== targetH) {
    highlightCanvas.width = targetW;
    highlightCanvas.height = targetH;
  }

  highlightCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  highlightCtx.clearRect(0, 0, cssW, cssH);

  highlightStrokes = highlightStrokes.filter(
    (s) => now - s.updatedAt < HIGHLIGHT_FADE_MS
  );

  if (highlightStrokes.length === 0) {
    highlightRafId = null;
    return;
  }

  const strokeWidth = Math.max(14, cssW * 0.022);
  highlightCtx.lineCap = "round";
  highlightCtx.lineJoin = "round";
  highlightCtx.lineWidth = strokeWidth;

  for (const stroke of highlightStrokes) {
    const age = now - stroke.updatedAt;
    const fadeStart = HIGHLIGHT_FADE_MS - HIGHLIGHT_FADE_WINDOW_MS;
    const fade = age > fadeStart
      ? Math.max(0, (HIGHLIGHT_FADE_MS - age) / HIGHLIGHT_FADE_WINDOW_MS)
      : 1;
    const alpha = 0.38 * fade;
    const pts = stroke.points;
    if (pts.length === 0) continue;

    if (pts.length === 1) {
      highlightCtx.fillStyle = `rgba(232, 93, 4, ${alpha.toFixed(3)})`;
      highlightCtx.beginPath();
      highlightCtx.arc(pts[0].x * cssW, pts[0].y * cssH, strokeWidth / 2, 0, Math.PI * 2);
      highlightCtx.fill();
      continue;
    }

    highlightCtx.strokeStyle = `rgba(232, 93, 4, ${alpha.toFixed(3)})`;
    highlightCtx.beginPath();
    highlightCtx.moveTo(pts[0].x * cssW, pts[0].y * cssH);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = ((pts[i].x + pts[i + 1].x) / 2) * cssW;
      const my = ((pts[i].y + pts[i + 1].y) / 2) * cssH;
      highlightCtx.quadraticCurveTo(pts[i].x * cssW, pts[i].y * cssH, mx, my);
    }
    const last = pts[pts.length - 1];
    highlightCtx.lineTo(last.x * cssW, last.y * cssH);
    highlightCtx.stroke();
  }

  highlightRafId = requestAnimationFrame(renderHighlighterFrame);
}

function ensureHighlighterLoop() {
  if (!highlightRafId) {
    highlightRafId = requestAnimationFrame(renderHighlighterFrame);
  }
}

function triggerPartyPopper(nowMs = performance.now()) {
  if (nowMs - lastPartyPopperAt < PARTY_COOLDOWN_MS) {
    return false;
  }
  lastPartyPopperAt = nowMs;
  gestureEngine.notifyPartyPopper(nowMs);

  cancelAnimationFrame(confettiRafId);
  const rect = stageAreaEl.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(rect.width, 300);
  const height = Math.max(rect.height, 240);
  confettiCanvas.width = Math.round(width * dpr);
  confettiCanvas.height = Math.round(height * dpr);
  confettiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const palette = ["#E85D04", "#141413", "#FAF8F4"];
  const particles = Array.from({ length: 78 }, (_, idx) => {
    const color = palette[idx % palette.length];
    return {
      x: width * (0.2 + Math.random() * 0.6),
      y: height * (0.1 + Math.random() * 0.16),
      vx: (Math.random() - 0.5) * 420,
      vy: -190 - Math.random() * 240,
      w: 6 + Math.random() * 6,
      h: 4 + Math.random() * 6,
      rot: Math.random() * Math.PI * 2,
      vRot: (Math.random() - 0.5) * 10,
      color,
      hasStroke: color === "#FAF8F4",
    };
  });

  const durationMs = 1900;
  const start = performance.now();
  let last = start;

  function step(now) {
    const elapsed = now - start;
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;

    confettiCtx.clearRect(0, 0, width, height);
    if (elapsed >= durationMs) {
      confettiRafId = null;
      return;
    }

    const alpha = elapsed > durationMs - 400
      ? Math.max(0, (durationMs - elapsed) / 400)
      : 1;

    confettiCtx.save();
    confettiCtx.globalAlpha = alpha;

    for (const p of particles) {
      p.vy += 680 * dt;
      p.vx *= 0.992;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vRot * dt;

      confettiCtx.save();
      confettiCtx.translate(p.x, p.y);
      confettiCtx.rotate(p.rot);
      confettiCtx.fillStyle = p.color;
      confettiCtx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      if (p.hasStroke) {
        confettiCtx.strokeStyle = "#B8B1A3";
        confettiCtx.lineWidth = 0.75;
        confettiCtx.strokeRect(-p.w / 2, -p.h / 2, p.w, p.h);
      }
      confettiCtx.restore();
    }

    confettiCtx.restore();
    confettiRafId = requestAnimationFrame(step);
  }

  confettiRafId = requestAnimationFrame(step);
  return true;
}

function applyGestureResult(result, nowMs) {
  gestureLabelEl.textContent = result.label;

  if (result.lockToggled) {
    updateLockUI(result.isLocked);
    flashSwipeCue(result.isLocked ? "GESTURES LOCKED" : "GESTURES UNLOCKED");
  }

  if (typeof result.zoom === "number" && Math.abs(result.zoom - currentZoom) > 0.001) {
    applyZoom(result.zoom);
  }

  if (result.partyPopper) {
    triggerPartyPopper(nowMs);
  }

  if (result.swipe === "next") {
    nextSlide(true);
  } else if (result.swipe === "prev") {
    prevSlide(true);
  }

  // Laser dot on slide
  if (result.laser && !result.isLocked) {
    laserDotEl.hidden = false;
    laserDotEl.style.left = `${(result.laser.x * 100).toFixed(2)}%`;
    laserDotEl.style.top = `${(result.laser.y * 100).toFixed(2)}%`;
  } else {
    laserDotEl.hidden = true;
  }

  // Highlighter stroke on slide (V sign)
  if (result.highlight && !result.isLocked) {
    addHighlightPoint(result.highlight, nowMs);
  } else {
    activeHighlightStroke = null;
  }

  // Camera dock border & status dot
  const isActive =
    result.fistProgress > 0 ||
    result.thumbsUpProgress > 0 ||
    result.partyPopper ||
    result.isZooming ||
    result.swipe !== null ||
    result.posture === "POINT" ||
    result.posture === "HIGHLIGHT" ||
    result.isLocked;
  cameraDockEl.classList.toggle("is-accent", isActive);
  statusDotEl.dataset.state = result.isLocked
    ? "locked"
    : isActive
      ? "active"
      : "ready";

  // Bottom progress bar: fist hold or thumbs-up hold takes priority, else swipe cooldown
  const barPct = result.fistProgress > 0
    ? result.fistProgress * 100
    : result.thumbsUpProgress > 0
      ? result.thumbsUpProgress * 100
      : result.cooldownProgress * 100;
  progressBarEl.style.width = `${barPct.toFixed(1)}%`;
}

function trackingLoop() {
  if (!mediaStream || !handLandmarker) return;

  const now = performance.now();
  if (webcamEl.readyState >= 2 && webcamEl.currentTime !== lastVideoTime) {
    lastVideoTime = webcamEl.currentTime;
    try {
      const detection = handLandmarker.detectForVideo(webcamEl, now);
      const hands = detection?.landmarks || [];
      const result = gestureEngine.update(hands, now);
      drawMirroredLandmarks(hands, result);
      applyGestureResult(result, now);
    } catch (err) {
      console.error("Inference error:", err);
    }
  }

  rafId = requestAnimationFrame(trackingLoop);
}

async function startCameraAndTracking() {
  if (isTrackingInitializing) return;
  isTrackingInitializing = true;
  clearCameraAlert();
  statusDotEl.dataset.state = "init";
  gestureLabelEl.textContent = "LOADING MODEL";

  if (!navigator.mediaDevices?.getUserMedia) {
    setCameraAlert(
      "Camera unavailable",
      "Open via localhost or HTTPS to allow webcam access. Arrow keys remain active.",
      false
    );
    isTrackingInitializing = false;
    return;
  }

  let cameraAcquired = false;
  try {
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }

    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "user",
        width: { ideal: 640 },
        height: { ideal: 400 },
      },
      audio: false,
    });

    webcamEl.srcObject = mediaStream;
    await webcamEl.play();
    cameraAcquired = true;

    if (!handLandmarker) {
      gestureLabelEl.textContent = "LOADING TRACKER";
      handLandmarker = await createHandLandmarkerInstance();
    }

    statusDotEl.dataset.state = "ready";
    gestureLabelEl.textContent = "READY";
    lastVideoTime = -1;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(trackingLoop);
  } catch (err) {
    console.error("Camera / HandLandmarker init failed:", err);
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    if (cameraAcquired) {
      setCameraAlert(
        "Tracker failed to load",
        "Check your internet connection for MediaPipe assets, then retry. Arrow keys work.",
        true
      );
    } else {
      const info = describeCameraError(err);
      setCameraAlert(info.title, info.body, true);
    }
  } finally {
    isTrackingInitializing = false;
  }
}

// --- Event Wiring ---
btnUpload.addEventListener("click", () => pdfInputEl.click());
pdfInputEl.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) loadUploadedFile(file);
  pdfInputEl.value = "";
});

btnSample.addEventListener("click", () => loadSampleDeck());
btnCloseNotice.addEventListener("click", hideUploadNotice);

btnResetZoom.addEventListener("click", () => resetZoom(true));

btnPrev.addEventListener("click", () => prevSlide(false));
btnNext.addEventListener("click", () => nextSlide(false));

btnLock.addEventListener("click", () => {
  const nextLocked = !gestureEngine.isLocked;
  gestureEngine.setLocked(nextLocked);
  updateLockUI(nextLocked);
  flashSwipeCue(nextLocked ? "GESTURES LOCKED" : "GESTURES UNLOCKED");
});

btnGuide.addEventListener("click", () => {
  const open = gestureGuideEl.hidden;
  gestureGuideEl.hidden = !open;
  btnGuide.setAttribute("aria-expanded", String(open));
  btnGuide.classList.toggle("is-active", open);
});

btnCloseGuide.addEventListener("click", () => {
  gestureGuideEl.hidden = true;
  btnGuide.setAttribute("aria-expanded", "false");
  btnGuide.classList.remove("is-active");
});

btnFullscreen.addEventListener("click", toggleFullscreen);
btnFsExit.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", syncFullscreenState);

btnCamRetry.addEventListener("click", startCameraAndTracking);

btnCamToggle.addEventListener("click", () => {
  const collapsed = cameraDockEl.classList.toggle("is-collapsed");
  btnCamToggle.setAttribute("aria-expanded", String(!collapsed));
  btnCamToggle.title = collapsed ? "Expand camera preview" : "Collapse camera preview";
  btnCamToggle.innerHTML = collapsed
    ? '<svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 3.5v9M3.5 8h9"/></svg>'
    : '<svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3.5 8h9"/></svg>';
});

// Keyboard backup controls
document.addEventListener("keydown", (e) => {
  const tag = e.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown") {
    e.preventDefault();
    nextSlide(false);
  } else if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp") {
    e.preventDefault();
    prevSlide(false);
  } else if (e.key === " " && tag !== "BUTTON") {
    e.preventDefault();
    nextSlide(false);
  } else if (e.key === "f" || e.key === "F") {
    e.preventDefault();
    toggleFullscreen();
  } else if (e.key === "l" || e.key === "L") {
    e.preventDefault();
    btnLock.click();
  } else if (e.key === "0") {
    e.preventDefault();
    resetZoom(true);
  } else if (e.key === "Escape") {
    if (!gestureGuideEl.hidden) {
      btnCloseGuide.click();
    } else if (appEl.classList.contains("is-fullscreen-fallback")) {
      appEl.classList.remove("is-fullscreen-fallback");
      syncFullscreenState();
    }
  }
});

// Drag & drop PDF anywhere on the page
function hasDraggedFiles(e) {
  return Array.from(e.dataTransfer?.types || []).includes("Files");
}

function hideDropOverlay() {
  dragDepth = 0;
  dropOverlayEl.hidden = true;
}

window.addEventListener("dragenter", (e) => {
  if (!hasDraggedFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  dropOverlayEl.hidden = false;
});

window.addEventListener("dragover", (e) => {
  if (!hasDraggedFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) {
    e.dataTransfer.dropEffect = "copy";
  }
  dropOverlayEl.hidden = false;
});

window.addEventListener("dragleave", (e) => {
  if (dragDepth > 0) dragDepth--;
  if (dragDepth === 0 || e.relatedTarget === null) {
    hideDropOverlay();
  }
});

window.addEventListener("drop", (e) => {
  e.preventDefault();
  hideDropOverlay();
  const file = e.dataTransfer?.files?.[0];
  if (file) loadUploadedFile(file);
});

window.addEventListener("dragend", hideDropOverlay);

const stageResizeObserver = new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderCurrentSlide(null), 80);
});
stageResizeObserver.observe(stageAreaEl);

window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderCurrentSlide(null), 120);
});

// Boot
loadSampleDeck();
startCameraAndTracking();

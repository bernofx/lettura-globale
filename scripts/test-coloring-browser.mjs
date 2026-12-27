// Run against the local production build and a fresh Chromium profile with CDP.
import assert from "node:assert/strict";
import { applyStateChange } from "../app/domain/state-changes.ts";
import { validateExerciseCopyWrite } from "../app/domain/exercise-copy-writes.ts";
import { buildCloudSaveChange } from "../app/domain/cloud-save-change.ts";
import { PENDING_CLOUD_SAVE_STORAGE_KEY, serializePendingCloudSave } from "../app/domain/pending-cloud-save.ts";
import { setTimeout as delay } from "node:timers/promises";
import { readFileSync, writeFileSync } from "node:fs";

const origin = process.env.COLORING_TEST_ORIGIN ?? "http://127.0.0.1:5180";
const debuggerUrl = process.env.COLORING_TEST_DEBUGGER ?? "http://127.0.0.1:9222";
const tabs = await (await fetch(`${debuggerUrl}/json/list`)).json();
const socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

const therapist = { id: "adult-coloring-demo", firstName: "Demo", lastName: "Giochi", email: "games@example.test", role: "Terapista", childIds: [] };
const sharedPreviewFixture = { schemaVersion: 1, kind: "exercise", title: "Anteprima demo",
  library: [{ id: "cane", word: "cane", category: "Animali", article: "IL", emoji: "🐕" }, { id: "mela", word: "mela", category: "Cibi", article: "LA", emoji: "🍎" }],
  exercises: [{ id: "preview-demo", kind: "recognition", title: "Anteprima demo", recognitionMode: "fixed", promptId: "cane", optionIds: ["cane", "mela"], presentation: "images", rounds: 1 }] };
const handPreviewFixture = {
  schemaVersion: 1, kind: "exercise", title: "Numeri con le dita", library: [],
  exercises: [{ id: "hands", title: "Numeri con le dita", kind: "finger-counting", rounds: 1,
    distractorCount: 1, optionIds: [], autoPronounce: true, updatedAt: "" }],
};
const handToken = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const state = { schemaVersion: 1, therapists: [therapist], children: [], library: [], exercises: [], sequences: [], attempts: [], helps: [], sessionHistory: [] };
let stateRevision = 1;
let copyEditorReady = false;
let legacyBootstrap = false;
let concurrentExerciseUpdate = false;
const pending = new Map();
let id = 0;
let availableVersion = null;
let hasCustomSoundtrack = false;
const soundtrack = { name: "coloring-game.mp3", etag: "test-mp3" };
const gameSoundtrackPath = "/api/game-soundtrack";
const puzzlePath = "/api/puzzle-images";
const drawingsPath = "/api/coloring-drawings";
const drawingScope = "b".repeat(32);
const cloudDrawings = new Map();
const puzzleUploads = new Map();
let postponePuzzleUpload = true;

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    pending.set(++id, { method, resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

socket.addEventListener("message", event => {
  const message = JSON.parse(event.data);
  if (message.id) {
    const command = pending.get(message.id);
    pending.delete(message.id);
    // A page reload can cancel an intercepted request before CDP replies.
    const cancelled = command?.method.startsWith("Fetch.") && message.error?.message.includes("Invalid InterceptionId");
    if (message.error && !cancelled) command?.reject(new Error(command.method + ": " + message.error.message));
    else command?.resolve(message.result);
  }
  if (message.method === "Fetch.requestPaused") {
    const { requestId, request } = message.params;
    if (request.url === `${origin}/api/app-version` && availableVersion === null) {
      void send("Fetch.continueRequest", { requestId });
      return;
    }
    const url = new URL(request.url);
    if (url.pathname === "/api/controller/realtime") {
      if (request.method === "POST" && JSON.parse(request.postData).action === "create") {
        void send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: Buffer.from(JSON.stringify({ token: "synthetic-pairing-token" })).toString("base64") });
      } else {
        void send("Fetch.continueRequest", { requestId });
      }
      return;
    }
    if (url.pathname.startsWith("/api/shared-launch/")) {
      void send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(JSON.stringify(url.pathname.endsWith(handToken) ? handPreviewFixture : sharedPreviewFixture)).toString("base64") });
      return;
    }
    if (url.pathname === drawingsPath) {
      const drawingId = url.searchParams.get("drawing");
      const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]));
      assert.equal(headers["x-coloring-profile"], therapist.id);
      const drawing = cloudDrawings.get(drawingId);
      let data = url.searchParams.has("gallery")
        ? { scope: drawingScope, drawings: [...cloudDrawings].map(([id, saved]) => ({ id, etag: saved.operation })) }
        : { scope: drawingScope, drawing: drawing ?? null, etag: drawing?.operation };
      if (request.method === "PUT") {
        assert.equal(headers["x-coloring-scope"], drawingScope);
        const saved = JSON.parse(request.postData);
        cloudDrawings.set(drawingId, saved);
        data = { written: true, etag: saved.operation };
      }
      void send("Fetch.fulfillRequest", {
        requestId, responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(JSON.stringify(data)).toString("base64"),
      });
      return;
    }
    if (url.pathname === puzzlePath) {
      const puzzleId = url.searchParams.get("image");
      let status = 200;
      let data;
      if (request.method === "PUT") {
        const title = decodeURIComponent(Object.entries(request.headers).find(([name]) => name.toLowerCase() === "x-puzzle-title")?.[1] ?? "");
        if (postponePuzzleUpload && title === "giochi") {
          status = 503;
          data = { error: "storage_unavailable" };
        } else {
          const image = { id: puzzleId, title, image: puzzlePath + "?image=" + puzzleId };
          puzzleUploads.set(puzzleId, image);
          data = { image };
        }
      } else if (request.method === "DELETE") {
        puzzleUploads.delete(puzzleId);
        data = { deleted: true };
      } else if (!puzzleId) {
        data = { scope: "a".repeat(32), images: [...puzzleUploads.values()] };
      } else if (!puzzleUploads.has(puzzleId)) {
        status = 404;
        data = { error: "image_not_found" };
      }
      void send("Fetch.fulfillRequest", {
        requestId, responseCode: status,
        responseHeaders: [{ name: "Content-Type", value: data ? "application/json" : "image/webp" }],
        body: (data ? Buffer.from(JSON.stringify(data)) : readFileSync("public/images/categories/casa.webp")).toString("base64"),
      });
      return;
    }
    if (url.pathname === gameSoundtrackPath) {
      if (request.method === "PUT") {
        const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]));
        assert.equal(headers["x-soundtrack-rights"], "confirmed", "the rights confirmation is sent with the upload");
        assert.equal(decodeURIComponent(headers["x-soundtrack-source"]), "Registrazione di prova", "the source is sent with the upload");
        assert.equal(decodeURIComponent(headers["x-soundtrack-license"]), "CC0", "the licence is sent with the upload");
        hasCustomSoundtrack = true;
      }
      if (request.method === "DELETE") hasCustomSoundtrack = false;
      const info = url.searchParams.has("info") || request.method !== "GET";
      const audio = !info && hasCustomSoundtrack;
      const body = info
        ? Buffer.from(JSON.stringify({ soundtrack: hasCustomSoundtrack ? soundtrack : null }))
        : audio ? readFileSync("public/audio/coloring-game.mp3") : Buffer.from("{}");
      void send("Fetch.fulfillRequest", {
        requestId, responseCode: info || audio ? 200 : 404,
        responseHeaders: [{ name: "Content-Type", value: audio ? "audio/mpeg" : "application/json" }],
        body: body.toString("base64"),
      });
      return;
    }
    if (url.pathname === "/api/state/changes" && request.method === "PATCH") {
      if (copyEditorReady) {
        const change = JSON.parse(request.postData);
        const next = applyStateChange(state, change);
        const header = Object.entries(request.headers).find(([name]) => name.toLowerCase() === "x-lg-exercise-copy-version");
        const reason = header?.[1] === "1" ? validateExerciseCopyWrite(state, next, change, therapist.id) : legacyBootstrap ? null : "missing_copy_protocol";
        if (!reason) { Object.assign(state, next); stateRevision++; }
        void send("Fetch.fulfillRequest", { requestId, responseCode: reason ? 403 : 200,
          responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: Buffer.from(JSON.stringify(reason ? { error: "state_change_forbidden", reason } : {revision:stateRevision})).toString("base64") });
        return;
      }
      const { values, collections } = JSON.parse(request.postData);
      const sequenceEdit = collections.sequences?.upserts.find(item => item.id === "sequence-order-demo");
      if (sequenceEdit) state.sequences = [sequenceEdit];
      const demoEdit = collections.exercises?.upserts.find(item => item.id === "exercise-browser-demo");
      if (demoEdit && concurrentExerciseUpdate) {
        concurrentExerciseUpdate = false;
        state.exercises = [{ ...demoEdit, title: "Versione del collega", rounds: 3 }];
        stateRevision++;
        void send("Fetch.fulfillRequest", {
          requestId, responseCode: 409, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: Buffer.from(JSON.stringify({ error: "revision_conflict" })).toString("base64"),
        });
        return;
      }
      if (demoEdit) state.exercises = [demoEdit];
      if (typeof values.tracingOrderRequired === "boolean") state.tracingOrderRequired = values.tracingOrderRequired;
      stateRevision++;
    }
    const body = request.url === `${origin}/api/app-version` ? { version: availableVersion } : { state, revision: stateRevision, copyEditorReady, seedLegacyModels: legacyBootstrap || !copyEditorReady };
    void send("Fetch.fulfillRequest", {
      requestId, responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(JSON.stringify(body)).toString("base64"),
    });
  }
});

async function evaluate(expression) {
  const response = await send("Runtime.evaluate", { expression, returnByValue: true });
  assert.ok(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
  return response.result.value;
}

async function wait(expression) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await delay(100);
  }
  throw new Error(`Timed out: ${expression}`);
}

async function button(label) {
  await evaluate(`[...(document.querySelector('dialog[open]') ?? document).querySelectorAll('button')]
    .find(button => (button.getAttribute('aria-label') ?? button.textContent.trim()) === ${JSON.stringify(label)}).click()`);
}

async function chooseFixture(selector, fixture) {
  const { root } = await send("DOM.getDocument");
  const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
  assert.ok(nodeId, selector);
  await send("DOM.setFileInputFiles", { nodeId, files: [new URL(fixture, import.meta.url).pathname] });
}

async function assertGameIgnoresBack(selector) {
  await wait("history.state?.lgGameGuard");
  const state = await evaluate("history.state.lgGameGuard");
  for (let attempt = 0; attempt < 2; attempt++) {
    const { currentIndex, entries } = await send("Page.getNavigationHistory");
    const pops = await evaluate("window.testGamePops");
    await send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id });
    await wait(`window.testGamePops > ${pops}`);
    assert.equal(await evaluate("history.state?.lgGameGuard"), state, "Back restored the active game's history guard");
    assert.equal((await send("Page.getNavigationHistory")).currentIndex, currentIndex, "Back does not accumulate entries");
    assert.ok(await evaluate(`document.querySelector(${JSON.stringify(selector)})?.isConnected`), "Back leaves the game open");
  }
  // Twice: Chromium's close watcher lets a repeated Esc without user activation
  // close a modal dialog natively even when the first cancel was prevented.
  for (let press = 0; press < 2; press++) {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await delay(50);
  }
  assert.ok(await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); return Boolean(element?.isConnected && (element.tagName !== "DIALOG" || element.open)); })()`), "Escape leaves the game open and visible");
}

async function checkHandLayout(count) {
  for (const [width, height] of [[320, 568], [390, 844], [1280, 800]]) {
    await viewport(width, height);
    for (const style of ["classic", "studio", "playful"]) {
      await evaluate(`document.documentElement.dataset.style = ${JSON.stringify(style)}`);
      await send("Runtime.evaluate", { expression: "document.fonts.ready", awaitPromise: true });
      await delay(250);
      const layout = await evaluate(`(() => {
        const box = el => el.getBoundingClientRect().toJSON();
        const prompt = document.querySelector('.finger-prompt');
        return { cards: [...document.querySelectorAll('.finger-grid button')].map(box),
          board: box(document.querySelector('.finger-board')), digit: box(prompt.querySelector('strong')),
          instruction: box(prompt.querySelector('small')) };
      })()`);
      const {cards, board, digit, instruction} = layout;
      const center = box => box.left + box.width / 2;
      const context = `${count} mani a ${width} × ${height} in ${style}`;
      assert.equal(cards.length, count, context);
      assert.ok(Math.abs(center(digit) - center(instruction)) < 2 && Math.abs(center(digit) - center(board)) < 2, context);
      assert.ok(cards.every(b => Math.abs(b.width - b.height) < 2 && b.width >= 44 && b.left >= 0
        && b.right <= width + 1 && b.top >= 0 && b.bottom <= height + 1), context);
      const byRow = Map.groupBy(cards, card => Math.round(card.top));
      assert.deepEqual([...byRow.values()].map(row => row.length), width === 1280 ? [count]
        : count === 5 ? [2, 2, 1] : [2, 1], context);
      for (const row of byRow.values()) {
        assert.ok(Math.abs((row[0].left + row.at(-1).right) / 2 - center(board)) < 2, context);
      }
      if (width === 1280 && count === 5) {
        assert.ok(cards[0].top >= board.top && cards[0].top - board.top <= 25, context);
      } else {
        assert.ok(Math.abs((cards[0].top + cards.at(-1).bottom) / 2 - (board.top + board.height / 2)) < 2, context);
      }
    }
  }
}

async function viewport(width, height, mobile = true) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await wait(`innerWidth === ${width} && innerHeight === ${height}`);
}

const gameFitsVisibleViewport = `[...document.querySelectorAll('.coloring-header-actions button, .coloring-reset, .coloring-board, .coloring-controls, .coloring-tools button')].every(element => {
  const bounds = element.getBoundingClientRect();
  const { offsetLeft, offsetTop, width, height } = visualViewport;
  return bounds.width > 0 && bounds.height > 0 &&
    bounds.left >= offsetLeft - 1 && bounds.top >= offsetTop - 1 &&
    bounds.right <= offsetLeft + width + 1 && bounds.bottom <= offsetTop + height + 1;
})`;

const canvasFillsBoard = `(() => {
  const canvas = document.querySelector('.coloring-board canvas');
  const board = canvas.parentElement;
  return canvas.clientWidth === board.clientWidth && canvas.clientHeight === board.clientHeight &&
    canvas.clientHeight >= document.querySelector('.coloring-dialog').clientHeight - 20 &&
    canvas.width === canvas.clientWidth && canvas.height === canvas.clientHeight;
})()`;

const documentFitsWidth = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1";

function drawingPixel(x, y) {
  return `const scale = Math.min(canvas.width / 720, canvas.height / 480);
    const pixelX = (canvas.width - 720 * scale) / 2 + ${x} * scale;
    const pixelY = (canvas.height - 480 * scale) / 2 + ${y} * scale;`;
}

async function checkTouchScale(x, y, expectedScale) {
  for (const spans of [[20, 32, 44, 56, 68], [68, 56, 44, 32, 20]]) {
    for (const [index, span] of spans.entries()) {
      await send("Input.dispatchTouchEvent", {
        type: index === 0 ? "touchStart" : "touchMove",
        touchPoints: [{ x: x - span, y, id: 1 }, { x: x + span, y, id: 2 }],
      });
    }
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await delay(100);
    assert.ok(Math.abs(await evaluate("visualViewport.scale") - expectedScale) < 0.01,
      "spreading or pinching two fingers on the touchscreen keeps the page scale");
  }
}

async function touch(type, x, y) {
  let touchPoints = [];
  if (type === "touchStart" || type === "touchMove") {
    const point = await evaluate(`(() => {
      const canvas = document.querySelector('.coloring-board canvas');
      const rect = canvas.getBoundingClientRect();
      ${drawingPixel(x, y)}
      if (canvas.closest('dialog').dataset.rotated === 'true') {
        return { x: rect.right - rect.width * pixelY / canvas.height,
          y: rect.top + rect.height * pixelX / canvas.width };
      }
      return { x: rect.left + rect.width * pixelX / canvas.width,
        y: rect.top + rect.height * pixelY / canvas.height };
    })()`);
    touchPoints = [{ ...point, id: 1 }];
  }
  await send("Input.dispatchTouchEvent", { type, touchPoints });
}

const rgb = (x, y) => evaluate(`(() => {
  const canvas = document.querySelector('.coloring-board canvas');
  ${drawingPixel(x, y)}
  return Array.from(canvas.getContext('2d').getImageData(Math.round(pixelX), Math.round(pixelY), 1, 1).data);
})()`);
async function assertPixel(x, y, expected, message) {
  const actual = await rgb(x, y);
  assert.ok(actual.every((channel, index) => Math.abs(channel - expected[index]) <= 2),
    `${message} (actual ${actual}, expected ${expected})`);
}

function thumbnailHasColor(title, x, y, color, radius = 0) {
  return `(() => {
    const card = [...document.querySelectorAll('.coloring-gallery .coloring-card')].find(item => item.querySelector('span')?.textContent === ${JSON.stringify(title)});
    const canvas = card?.querySelector('canvas');
    const pixels = canvas?.getContext('2d')?.getImageData(${Math.round(x / 3) - radius}, ${Math.round(y / 3) - radius}, ${2 * radius + 1}, ${2 * radius + 1}).data;
    if (!pixels) return false;
    const color = ${JSON.stringify(color)};
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (color.every((value, index) => Math.abs(value - pixels[offset + index]) <= 2)) return true;
    }
    return false;
  })()`;
}

const white = [255, 255, 255, 255];
const red = [232, 66, 82, 255];
const green = [43, 155, 88, 255];
const yellow = [248, 210, 69, 255];

try {
  await send("Page.enable");
  await send("Network.enable");
  await send("Network.setBypassServiceWorker", { bypass: true });
  await send("Fetch.enable", { patterns: [{ urlPattern: `${origin}/api/state*` }, { urlPattern: `${origin}/api/controller/realtime` }, { urlPattern: `${origin}/api/shared-launch/*` }, { urlPattern: `${origin}/api/app-version` }, { urlPattern: `${origin}${gameSoundtrackPath}*` }, { urlPattern: `${origin}${puzzlePath}*` }, { urlPattern: `${origin}${drawingsPath}*` }] });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.testMusic = { starts: 0, stops: 0 };
    window.testGamePops = 0;
    window.testFeedback = 0;
    window.addEventListener("popstate", () => window.testGamePops++);
    const nativeStart = AudioBufferSourceNode.prototype.start;
    const nativeStop = AudioBufferSourceNode.prototype.stop;
    const nativeConnect = AudioBufferSourceNode.prototype.connect;
    const nativePlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (this.src.endsWith("/correct.mp3") || this.src.endsWith("/wrong.mp3")) window.testFeedback++;
      return nativePlay.apply(this, args);
    };
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop) {
        window.testMusic.starts++;
        window.testMusic.duration = this.buffer?.duration;
      } else { window.testFeedback++; }
      return nativeStart.apply(this, args);
    };
    AudioBufferSourceNode.prototype.connect = function (target, ...args) {
      if (this.loop && target instanceof GainNode) window.testMusic.gain = target.gain;
      return nativeConnect.call(this, target, ...args);
    };
    AudioBufferSourceNode.prototype.stop = function (...args) {
      if (this.loop) window.testMusic.stops++;
      return nativeStop.apply(this, args);
    };
    localStorage.setItem("lg-therapists", ${JSON.stringify(JSON.stringify([therapist]))});
    localStorage.setItem("lg-children", "[]");
    localStorage.setItem("lg-therapist-session", JSON.stringify({
      therapistId: ${JSON.stringify(therapist.id)}, expiresAt: Date.now() + 86400000
    }));
  ` });
  await send("Page.navigate", { url: origin });
  await viewport(320, 800);
  await wait("document.querySelector('.child-choice-page')");
  assert.equal(await evaluate(documentFitsWidth), true, "profile selection fits a narrow phone");
  await button("Apri Giochi");
  await wait("document.querySelectorAll('.game-picker button').length === 4");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.game-picker button')].map(button => button.textContent.trim())"), ["Colorare", "Palloncini", "Puzzle a incastro", "Ripassa lettere e numeri"]);
  assert.equal(await evaluate("document.querySelectorAll('.game-picker button .coloring-card-art').length"), 4);
  assert.equal(await evaluate("document.querySelector('.games-page h1').textContent"), "Giochi");
  await button("Colorare");
  await wait("document.querySelectorAll('.coloring-card').length >= 24");
  assert.equal(await evaluate("document.querySelector('.games-page h1').textContent"), "Colorare");
  assert.ok(await evaluate(`(() => {
    const button = document.querySelector('.game-picker-back');
    const icon = button.querySelector('svg').getBoundingClientRect();
    const label = button.querySelector('span').getBoundingClientRect();
    return icon.right <= label.left && Math.abs(icon.top + icon.height / 2 - label.top - label.height / 2) < 1 &&
      button.getBoundingClientRect().width < document.querySelector('.games-page').clientWidth;
  })()`), "the back arrow and text are horizontally aligned on a narrow phone");
  await wait(`[...document.querySelectorAll('.coloring-card canvas')].every(canvas =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value > 0))`);
  await button("Casa");
  await wait("document.querySelector('.coloring-dialog[open]')");
  assert.equal(await evaluate("document.querySelector('.coloring-controls button[aria-label=Esci]').title"), "Esci");
  assert.equal(await evaluate("document.querySelector('.coloring-dialog').getAttribute('aria-label')"), "Colorare");
  await wait("document.querySelector('.coloring-dialog').dataset.rotated === 'true'");
  await wait(gameFitsVisibleViewport);
  await wait(canvasFillsBoard);
  assert.equal(await evaluate("Boolean(document.querySelector('.coloring-picker'))"), false);
  await button("Scegli colore");
  await wait("document.querySelectorAll('.coloring-colors button').length === 20");
  const paperBeforeDismiss = await rgb(-65, 145);
  await touch("touchStart", -65, 145);
  await touch("touchEnd");
  await wait("!document.querySelector('.coloring-picker')");
  await assertPixel(-65, 145, paperBeforeDismiss, "closing the palette by touching the paper leaves it clean");
  assert.ok(await evaluate(`document.querySelector('[aria-label="Annulla ultima modifica"]').disabled`));
  await button("Scegli colore");
  await button("Rosso");
  await wait("!document.querySelector('.coloring-picker')");
  await touch("touchStart", 130, 110);
  await touch("touchMove", 160, 110);
  await touch("touchEnd");
  await assertPixel(145, 110, red, "the brush follows the touch while the game is turned");
  await touch("touchStart", -65, 130);
  await touch("touchMove", -65, 165);
  await touch("touchEnd");
  await assertPixel(-65, 145, red, "the expanded left margin is paintable");
  await wait("window.testMusic.starts === 1 && window.testMusic.gain?.value > 0");
  await assertGameIgnoresBack(".coloring-dialog[open]");
  await assertPixel(-65, 145, red, "Back preserves the current painting");
  assert.equal(await evaluate("window.testMusic.stops"), 0, "Back does not interrupt the game's music");
  await viewport(800, 390);
  await wait("document.querySelector('.coloring-dialog').dataset.rotated === 'false'");
  await wait(canvasFillsBoard);
  await assertPixel(-65, 145, red, "resizing preserves marks in the expanded margins");
  await viewport(568, 320);
  await send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await wait(gameFitsVisibleViewport);
  await wait(canvasFillsBoard);
  await send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await wait("visualViewport.scale >= 1.99");
  await wait(gameFitsVisibleViewport);
  await wait(canvasFillsBoard);
  for (const [trigger, selector] of [["Scegli colore", ".coloring-colors"], ["Scegli strumento", ".coloring-tools"]]) {
    await button(trigger);
    await wait(`document.querySelector('${selector}')`);
    assert.ok(await evaluate(`[...document.querySelectorAll('${selector} button')].every(button =>
      button.hasAttribute('aria-label') && button.offsetWidth >= 44 && button.offsetHeight >= 44)`));
    await button(trigger);
    await wait("!document.querySelector('.coloring-picker')");
  }
  await touch("touchStart", 315, 183);
  await touch("touchMove", 315, 275);
  await touch("touchMove", 300, 210);
  await touch("touchEnd");
  await wait("window.testMusic.starts === 1 && window.testMusic.gain?.value > 0");
  assert.ok(Math.abs(await evaluate("window.testMusic.duration") - 64) < 0.1, "the bundled Calypso excerpt plays");
  await button("Musica di sottofondo");
  await wait("window.testMusic.gain?.value === 0");
  await button("Musica di sottofondo");
  await wait("window.testMusic.gain?.value > 0");
  await assertPixel(315, 215, red, "brush works within the roof");
  await assertPixel(300, 210, red, "the stroke resumes inside its original area");
  await assertPixel(315, 272, white, "dragging past the roof leaves the wall untouched");
  const canvasPoint = await evaluate(`(() => {
    const bounds = document.querySelector('.coloring-board canvas').getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height * 0.2 };
  })()`);
  await checkTouchScale(canvasPoint.x, canvasPoint.y, 2);
  await send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await wait("visualViewport.scale === 1 && document.querySelector('.coloring-dialog').style.transform.endsWith('scale(1)')");
  await wait(gameFitsVisibleViewport);

  await touch("touchStart", 115, 140);
  await touch("touchMove", 355, 135);
  await touch("touchEnd");
  await assertPixel(140, 140, red, "the paper outside the drawing can be painted");
  await assertPixel(355, 135, white, "a stroke on the background stays behind the figure");

  await button("Scegli strumento");
  await button("Pastello");
  await button("Scegli colore");
  await button("Blu");
  await touch("touchStart", 295, 350);
  await touch("touchMove", 360, 350);
  await touch("touchEnd");
  assert.notDeepEqual(await rgb(300, 350), white, "new contact paints the wall with the crayon");
  await assertPixel(355, 350, white, "crayon leaves the overlapping door untouched");

  await button("Scegli strumento");
  await button("Secchio");
  await button("Scegli colore");
  await button("Verde");
  await touch("touchStart", 355, 350);
  await touch("touchEnd");
  await assertPixel(340, 330, green, "bucket fills all of the door");
  await assertPixel(235, 355, white, "bucket leaves the wall outside the door untouched");
  await assertPixel(315, 215, red, "bucket preserves existing strokes in other zones");
  await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await wait("!navigator.onLine");
  await button("Scegli colore");
  await button("Giallo");
  await touch("touchStart", 125, 140);
  await touch("touchEnd");
  await assertPixel(600, 420, yellow, "bucket fills the full background");
  await assertPixel(340, 330, green, "background fill preserves previously colored areas");
  await assertPixel(355, 135, white, "background fill leaves the unpainted figure white");
  await viewport(390, 800);
  await wait("document.querySelector('.coloring-dialog').dataset.rotated === 'true'");
  await wait(canvasFillsBoard);
  await assertPixel(-60, 160, yellow, "bucket covers the extended margins when they reappear");
  assert.ok(await evaluate("window.testMusic.gain?.value > 0"));
  await viewport(568, 320);
  await wait("document.querySelector('.coloring-dialog').dataset.rotated === 'false'");
  await assertPixel(340, 330, green, "rotation preserves the current drawing");

  const screenshot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync("/tmp/lg-coloring-landscape.png", Buffer.from(screenshot.data, "base64"));
  await button("Esci");
  await wait("!document.querySelector('.coloring-dialog')");
  await wait("!history.state?.lgGameGuard");
  await wait("window.testMusic.stops === 1");
  await wait(thumbnailHasColor("Casa", 340, 330, green));
  await wait(thumbnailHasColor("Casa", 600, 420, yellow));
  await wait(thumbnailHasColor("Casa", 315, 215, red, 4));
  await button("Lumaca");
  await wait("document.querySelector('.coloring-dialog[open]')");
  await button("Esci");
  await wait("!document.querySelector('.coloring-dialog') && !history.state?.lgGameGuard");
  // Wait for the modal focus restoration before applying zoom to the gallery.
  await evaluate("window.testGalleryReady = false; requestAnimationFrame(() => requestAnimationFrame(() => { window.testGalleryReady = true; }))");
  await wait("window.testGalleryReady");
  await send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await wait("visualViewport.scale >= 1.99");
  await button("Casa");
  await wait("document.querySelector('.coloring-dialog[open]')");
  await wait(gameFitsVisibleViewport);
  await assertPixel(340, 330, green, "opening a drawing restores the latest paint while offline");
  await assertPixel(600, 420, yellow, "the offline background fill was also restored");
  const exit = await evaluate(`(() => {
    const bounds = document.querySelector('.coloring-controls button[aria-label=Esci]').getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2, id: 1 };
  })()`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [exit] });
  await touch("touchEnd");
  await wait("!document.querySelector('.coloring-dialog[open]')");
  await send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await viewport(390, 844);
  await button("Tazza");
  await wait("document.querySelector('.coloring-dialog[open]')");
  await wait(gameFitsVisibleViewport);
  await wait(canvasFillsBoard);
  const portrait = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync("/tmp/lg-coloring-portrait.png", Buffer.from(portrait.data, "base64"));
  const size = await evaluate(`(() => {
    const canvas = document.querySelector('.coloring-board canvas');
    return [canvas.clientWidth, canvas.clientHeight];
  })()`);
  console.log("PASS Tazza at 390 × 844:", size.join(" × "), "px of paintable surface");
  await button("Esci");
  await button("Torna ai giochi");
  await wait("document.querySelector('.game-picker')");
  await evaluate("history.back()");
  await wait("document.querySelector('.child-choice-page')");
  await evaluate("history.forward()");
  await wait("document.querySelector('.games-page')");
  await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await wait("navigator.onLine");
  const deadline = Date.now() + 6000;
  while (!cloudDrawings.get("casa")?.areas.some(area => area.index === -1 && area.fill === "#f8d245") && Date.now() < deadline) await delay(100);
  assert.ok(cloudDrawings.get("casa")?.areas.some(area => area.index === -1 && area.fill === "#f8d245"), "the offline edit syncs when the network returns");
  await wait(`Object.keys(localStorage).some(key => key.startsWith("lg-coloring:") && key.endsWith(":casa") && JSON.parse(localStorage.getItem(key)).pending === false)`);
  await evaluate(`Object.keys(localStorage).filter(key => key.startsWith("lg-coloring:")).forEach(key => localStorage.removeItem(key))`);
  await send("Page.reload");
  await wait("document.querySelector('.games-page') || document.querySelector('.child-choice-page')");
  if (!await evaluate("Boolean(document.querySelector('.games-page'))")) await button("Apri Giochi");
  await viewport(568, 320);
  await button("Colorare");
  await wait(thumbnailHasColor("Casa", 340, 330, green));
  await wait(thumbnailHasColor("Casa", 600, 420, yellow));
  await button("Casa");
  await wait("document.querySelector('.coloring-dialog[open]')");
  await wait(canvasFillsBoard);
  await assertPixel(340, 330, green, "a fresh page restores the drawing from the cloud");
  assert.ok(await evaluate("document.querySelector('.coloring-reset').offsetWidth >= 44"));
  await button("Azzera disegno");
  await assertPixel(340, 330, white, "reset removes the fill");
  await assertPixel(315, 215, white, "reset removes the freehand stroke");
  await assertPixel(600, 420, [0, 0, 0, 0], "reset removes the background fill");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.coloring-board')).backgroundColor"), "rgb(255, 255, 255)", "the blank paper remains white");
  await button("Esci");
  await wait("!document.querySelector('.coloring-dialog[open]')");
  await wait(thumbnailHasColor("Casa", 340, 330, white));
  await wait(thumbnailHasColor("Casa", 600, 420, [0, 0, 0, 0]));
  const resetDeadline = Date.now() + 6000;
  while (cloudDrawings.get("casa")?.areas.length && Date.now() < resetDeadline) await delay(100);
  assert.deepEqual(cloudDrawings.get("casa")?.areas, [], "the cloud stores the reset as a new blank drawing");
  await button("Casa");
  await wait("document.querySelector('.coloring-dialog[open]')");
  await wait(canvasFillsBoard);
  await assertPixel(340, 330, white, "a reset drawing stays blank after reopening");
  await button("Esci");
  await wait("!document.querySelector('.coloring-dialog[open]') && !history.state?.lgGameGuard");
  // Exercise the ordinary app shell with a long synthetic profile name.
  const child = { id: "child-width-demo", firstName: "AlessandroMassimiliano", lastName: "Dimostrazione", birthYear: "2015", notes: "", avatarColor: "#7568d9" };
  therapist.childIds = [child.id];
  state.children = [child];
  state.activeChildId = child.id;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    localStorage.setItem("lg-therapists", ${JSON.stringify(JSON.stringify([therapist]))});
    localStorage.setItem("lg-children", ${JSON.stringify(JSON.stringify([child]))});
    localStorage.setItem("lg-active-child", ${JSON.stringify(JSON.stringify(child.id))});
  ` });
  await send("Page.reload");
  await wait("document.querySelector('.topbar .child-pill strong')?.textContent === 'AlessandroMassimiliano'");
  for (const width of [320, 360, 390, 430, 568, 768, 1280]) {
    await viewport(width, width === 568 ? 320 : 800, width < 1280);
    for (const [view, tab] of [["Oggi"], ["Libreria"], ["Esercizi"], ["Sessione"], ["Giochi"], ["Storie in CAA"], ["Progressi"], ["Impostazioni", "Profili"], ["Impostazioni", "Aspetto"]]) {
      if (width <= 1040) await button("Apri menu");
      await button(view);
      await wait(`document.querySelector('.nav-item.active')?.textContent === ${JSON.stringify(view)}`);
      if (tab) {
        await button(tab);
        await wait(`document.querySelector('.settings-tabs [aria-current=page]')?.textContent === ${JSON.stringify(tab)}`);
      }
      if ([768, 1280].includes(width) && ["Oggi", "Libreria", "Impostazioni"].includes(view)) {
        await checkTouchScale(240, 250, 1);
      }
      if (!await evaluate(documentFitsWidth)) {
        const overflow = await evaluate(`[...document.querySelectorAll("main *")].filter(element => element.getBoundingClientRect().right > ${width} + 1)
          .slice(0, 12).map(element => [element.tagName, String(element.className), Math.round(element.getBoundingClientRect().right)])`);
        assert.fail(`${view} must fit a ${width}px mobile viewport: ${JSON.stringify(overflow)}`);
      }
    }
  }
  await viewport(320, 800);
  await button("Apri menu");
  await button("Libreria");
  await wait("document.querySelectorAll('.library-sections > .library-area.panel > .section-heading').length === 6");
  const testPhoto = "../public/images/categories/casa.webp";
  for (const action of ["Aggiungi parola o foto", "Aggiungi frase"]) {
    await button(action);
    await wait("document.querySelector('#upload-library-title ~ .file-picker .drop-zone')");
    await chooseFixture("#upload-library-title ~ .file-picker input[type=file]", testPhoto);
    await wait("document.querySelector('#upload-library-title ~ .file-picker .drop-zone small')?.textContent === 'Cambia immagine'");
    await evaluate("document.querySelector('#upload-library-title').closest('.modal').querySelector('input[type=checkbox]').click()");
    await chooseFixture("#upload-library-title ~ .file-picker input[type=file]", testPhoto);
    await wait("!document.querySelector('#upload-library-title').closest('.modal').querySelector('input[type=checkbox]').checked");
    await button("Annulla");
    await wait("!history.state?.lgModal");
  }
  await evaluate("document.querySelector('.library-card .card-actions button').click()");
  await wait("document.querySelector('#edit-library-title ~ .file-picker .drop-zone')?.textContent.includes('Sostituisci immagine')");
  await button("Annulla");
  await wait("!history.state?.lgModal");
  await evaluate("document.querySelector('.category-library-card button').click()");
  await wait("document.querySelector('#category-image-title ~ .file-picker .drop-zone')");
  await chooseFixture("#category-image-title ~ .file-picker input[type=file]", testPhoto);
  await wait("document.querySelector('#category-image-title ~ .file-picker .drop-zone small')?.textContent === 'Cambia immagine'");
  assert.equal(await evaluate("[...document.querySelectorAll('.modal button')].find(b => b.textContent.includes('Salva associazione')).disabled"), true);
  await button("Annulla");

  await wait("document.querySelector('.game-soundtrack-panel .section-heading button:not(:disabled)')");
  await button("Aggiungi MP3");
  await wait("document.querySelector('.game-soundtrack-dialog .drop-zone') && history.state?.lgModal");
  await evaluate("history.back()");
  await wait("!document.querySelector('.game-soundtrack-dialog') && document.querySelector('.nav-item.active')?.textContent === 'Libreria'");
  await button("Aggiungi MP3");
  await wait("document.querySelector('.game-soundtrack-dialog input[type=file]')");
  await chooseFixture(".game-soundtrack-dialog input[type=file]", "../public/audio/coloring-game.mp3");
  await wait("document.querySelector('.game-soundtrack-dialog .drop-zone small')?.textContent === 'Cambia file'");
  for (const [index, value] of ["Registrazione di prova", "CC0"].entries()) {
    await evaluate(`document.querySelectorAll('.game-soundtrack-dialog input[type=text], .game-soundtrack-dialog input:not([type])')[${index}].focus()`);
    await send("Input.insertText", { text: value });
  }
  assert.equal(await evaluate("document.querySelector('.game-soundtrack-dialog button[type=submit]').disabled"), true, "rights are still required");
  await evaluate("document.querySelector('.game-soundtrack-dialog input[type=checkbox]').click()");
  await button("Carica MP3");
  await wait("!document.querySelector('.game-soundtrack-dialog') && !history.state?.lgModal");
  await wait("document.querySelector('.game-soundtrack-panel [role=status]')?.textContent.includes('salvata nel cloud')");
  assert.equal(await evaluate("document.querySelector('.game-soundtrack-current strong').textContent"), soundtrack.name);
  assert.equal(await evaluate(documentFitsWidth), true, "the MP3 controls fit a narrow phone");
  await button("Apri menu");
  await button("Giochi");
  await button("Colorare");
  await button("Casa");
  await wait("document.querySelector('.coloring-dialog[open]')");
  await touch("touchStart", 130, 110);
  await touch("touchEnd");
  await wait("window.testMusic.duration > 20 && window.testMusic.duration < 35");
  await button("Esci");
  await wait("!history.state?.lgGameGuard");
  const musicBeforeBalloons = await evaluate("window.testMusic.starts");
  const stopsBeforeBalloons = await evaluate("window.testMusic.stops");
  await button("Torna ai giochi");
  await button("Palloncini");
  await wait("document.querySelector('.games-page h1')?.textContent === 'Palloncini'");
  assert.equal(await evaluate(documentFitsWidth), true, "the balloon detail fits a narrow phone");
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await button("Inizia");
  await wait("document.querySelector('.balloon-game-dialog[open]')?.getAttribute('aria-label') === 'Palloncini'");
  await wait(`window.testMusic.starts === ${musicBeforeBalloons} + 1`);
  assert.ok(await evaluate("window.testMusic.duration > 20 && window.testMusic.duration < 35"), "balloons use the uploaded game soundtrack");
  const balloon = await evaluate(`(() => {
    const bounds = document.querySelector('.balloon-game-dialog [data-current-wave=true] button').getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, id: 1 };
  })()`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [balloon] });
  await touch("touchEnd");
  await wait("document.querySelector('.balloon-game-dialog .celebration-status')?.textContent === '1 palloncini scoppiati'");
  // Dragging a finger across balloons pops each one it crosses and draws a trail.
  const dragPath = await evaluate(`(() => {
    const centres = [...document.querySelectorAll('.balloon-game-dialog [data-current-wave=true] button:not(:disabled)')]
      .map(button => button.getBoundingClientRect()).map(rect => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }));
    return centres.length >= 2 ? [centres[0], centres[1]] : null;
  })()`);
  assert.ok(dragPath, "at least two balloons are available to drag across");
  const [dragFrom, dragTo] = dragPath;
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...dragFrom, id: 2 }] });
  for (let step = 1; step <= 12; step++) {
    const point = { x: dragFrom.x + (dragTo.x - dragFrom.x) * step / 12, y: dragFrom.y + (dragTo.y - dragFrom.y) * step / 12, id: 2 };
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point] });
  }
  // The helper does not await promises: read the next drawn frame into a page variable.
  await evaluate(`delete window.testTrailInk; requestAnimationFrame(() => {
    const canvas = document.querySelector('.balloon-game-dialog .celebration-trail');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0; for (let index = 3; index < data.length; index += 4) if (data[index]) ink++;
    window.testTrailInk = ink;
  })`);
  await wait("window.testTrailInk !== undefined");
  assert.ok(await evaluate("window.testTrailInk") > 0, "the drag leaves a visible trail");
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait("Number(document.querySelector('.balloon-game-dialog .celebration-status')?.textContent.split(' ')[0]) >= 3");
  await wait("document.querySelector('.balloon-game-dialog button[aria-label=\"Scoppia il palloncino 9\"]')");
  await assertGameIgnoresBack(".balloon-game-dialog[open]");
  await button("Chiudi il gioco dei palloncini");
  await wait("!document.querySelector('.balloon-game-dialog') && !history.state?.lgGameGuard");
  await wait(`window.testMusic.stops === ${stopsBeforeBalloons} + 1`);
  assert.equal(await evaluate("document.querySelector('.games-page h1').textContent"), "Palloncini");
  await send("Emulation.setEmulatedMedia", { features: [] });
  await button("Inizia");
  await wait("document.querySelector('.balloon-game-dialog[open] .celebration-trail')");
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 40, y: 230, id: 1 }] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 275, y: 230, id: 1 }] });
  await touch("touchEnd");
  await delay(530);
  const trailStillVisible = `(() => {
    const canvas = document.querySelector('.balloon-game-dialog .celebration-trail');
    return canvas.getContext('2d').getImageData(185, 230, 1, 1).data[3] > 5;
  })()`;
  assert.ok(await evaluate(trailStillVisible), "the trail is still visible after half a second");
  await delay(550);
  assert.equal(await evaluate(trailStillVisible), false, "the trail fades away after the drag");
  await button("Chiudi il gioco dei palloncini");
  await wait("!document.querySelector('.balloon-game-dialog') && !history.state?.lgGameGuard");
  await button("Torna ai giochi");
  await button("Puzzle a incastro");
  await wait("document.querySelector('.puzzle-gallery-card[aria-label=Casa] .puzzle-preview')");
  assert.equal(await evaluate(documentFitsWidth), true, "puzzle gallery fits a narrow phone");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.puzzle-gallery-card[aria-label=Casa] button')].map(button=>button.textContent)"),
    ["4 × 4", "4 × 5", "5 × 5"]);
  assert.ok(await evaluate("[...document.querySelectorAll('.puzzle-formats button')].every(button=>button.offsetWidth>=44 && button.offsetHeight>=44)"));
  assert.ok(await evaluate("document.querySelector('.puzzle-gallery-tools .drop-zone').checkVisibility()"), "the device picker is visible before opening a game");
  assert.ok(await evaluate("document.querySelector('.puzzle-gallery-tools .section-heading p').textContent.includes('fino all’uscita')"), "the device picker explains how long images are available");
  await evaluate(`(() => {
    const input = document.querySelector('.puzzle-gallery-tools input[type=file]');
    const photo = document.createElement('canvas');
    photo.width = 1280;
    photo.height = 720;
    const ctx = photo.getContext('2d');
    ctx.fillStyle = '#ddd';
    ctx.fillRect(0, 0, 1280, 720);
    ctx.fillStyle = '#f00';
    ctx.fillRect(0, 0, 100, 720);
    ctx.fillStyle = '#00f';
    ctx.fillRect(1180, 0, 100, 720);
    photo.toBlob(blob => {
      const inputData = new DataTransfer();
      inputData.items.add(new File([blob], 'panoramica-sintetica.png', {type:'image/png'}));
      input.files = inputData.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    });
  })()`);
  await wait("document.querySelector('.puzzle-gallery-card[aria-label=panoramica-sintetica] .puzzle-preview')");
  assert.equal(await evaluate("document.querySelectorAll('.puzzle-gallery-card').length"), 4);
  assert.equal(await evaluate("document.querySelectorAll('.puzzle-gallery-card[aria-label=panoramica-sintetica] button').length"), 3);
  await viewport(568, 320);
  await button("panoramica-sintetica · 4 × 5 · 20 pezzi");
  await wait("document.querySelectorAll('.puzzle-tray button').length === 20");
  await wait("document.querySelector('.puzzle-piece').offsetWidth >= 44");
  assert.equal(await evaluate("document.querySelector('.puzzle-board canvas').width / document.querySelector('.puzzle-board canvas').height"), 1.25);
  const center = (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x:r.left+r.width/2,y:r.top+r.height/2,id:1 }; })()`);
  const tile = await center(".puzzle-tray button:last-child");
  const below = await center(".puzzle-tray button:nth-child(8)");
  const tileAt = ({x,y}) => evaluate("document.elementFromPoint(" + x + "," + y + ")?.closest('button')?.dataset.piece");
  const topId = await tileAt(tile);
  const belowId = await tileAt(below);
  assert.ok(topId && belowId && topId !== belowId);
  for (const [from,to] of [[tile,below],[below,tile]]) {
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });
    await touch("touchEnd");
    assert.equal(await tileAt(below), from === tile ? topId : belowId);
  }
  await assertGameIgnoresBack(".puzzle-dialog[open]");
  assert.ok(await evaluate("document.querySelector('.puzzle-toolbar [aria-pressed=true]').textContent === 'Nascondi immagine'"), "the overlay starts enabled");
  await button("Nascondi immagine");
  await button("Mostra immagine");
  assert.ok(await evaluate(`(() => {
    const canvas = document.querySelector('.puzzle-board canvas');
    const ctx = canvas.getContext('2d');
    const left = ctx.getImageData(12, 215, 1, 1).data;
    const right = ctx.getImageData(canvas.width-13, 215, 1, 1).data;
    return left[0] > 220 && left[2] < 40 && right[2] > 220 && right[0] < 40;
  })()`), "the guide keeps both sides of a wide photo");
  const feedbackBeforePuzzle = await evaluate("window.testFeedback");
  for (let index = 0; index < 20; index++) {
    const piece = `document.querySelector('.puzzle-piece[data-piece="${index}"]')`;
    await evaluate(`${piece}.click()`);
    await wait(`${piece}.getAttribute('aria-pressed') === 'true'`);
    await evaluate("document.querySelectorAll('.puzzle-slots button')[" + index + "].click()");
    await wait(`!${piece}`);
  }
  await wait("[...document.querySelector('.puzzle-toolbar [role=status]')?.childNodes ?? []].filter(node => !node.classList?.contains('visually-hidden')).map(node => node.textContent).join('') === 'Puzzle completato!' && document.querySelector('.puzzle-completion')");
  await wait(`window.testFeedback === ${feedbackBeforePuzzle} + 1`);
  await wait("document.querySelector('.puzzle-toolbar [role=status]')?.textContent === 'Casa, 0/20 pezzi' && !document.querySelector('.puzzle-toolbar [role=status]').hasAttribute('aria-label')");
  assert.equal(await evaluate("document.querySelectorAll('.puzzle-tray button').length"), 20);
  assert.ok(await evaluate("Boolean(document.querySelector('.puzzle-toolbar [aria-pressed=true]'))"), "the next puzzle also starts with the guide");
  assert.ok(await evaluate("document.querySelector('.puzzle-dialog[open]') && history.state?.lgGameGuard"));
  await button("Esci dal puzzle");
  await wait("!history.state?.lgGameGuard");
  for (const [size, pieces] of [["4 × 4",16],["5 × 5",25]]) {
    await viewport(320, 800);
    await button("Casa · " + size + " · " + pieces + " pezzi");
    await wait("document.querySelectorAll('.puzzle-tray button').length === "+pieces);
    await wait("document.querySelector('.puzzle-dialog').dataset.rotated === 'true'");
    if (pieces === 25) {
      const from = await center(".puzzle-tray button:last-child");
      const id = Number(await tileAt(from));
      const to = await center(".puzzle-slots button:nth-child(" + (id + 1) + ")");
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
      await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });
      await touch("touchEnd");
      await wait("[...document.querySelector('.puzzle-toolbar [role=status]')?.childNodes ?? []].filter(node => !node.classList?.contains('visually-hidden')).map(node => node.textContent).join('') === '1/25 pezzi'");
      await viewport(568, 320);
      await wait("document.querySelector('.puzzle-dialog').dataset.rotated === 'false'");
      await wait("[...document.querySelectorAll('.puzzle-piece')].every(piece => piece.offsetWidth >= 44)");
    }
    await button("Esci dal puzzle");
    await wait("!history.state?.lgGameGuard");
  }
  await button("Apri menu");
  await button("Libreria");
  await wait("document.querySelector('.game-soundtrack-current strong')?.textContent === 'coloring-game.mp3'");
  await button("Ripristina musica predefinita");
  await wait("document.querySelector('.game-soundtrack-current strong')?.textContent.includes('Calypso')");

  await button("Apri menu");
  await button("Sessione");
  await wait("document.querySelector('.wizard-paths button')");
  await evaluate("document.querySelector('.wizard-paths button').click()");
  await wait("document.querySelector('.session-wizard').textContent.includes('Numero quantità')");
  await evaluate("[...document.querySelectorAll('.session-wizard button')].find(button => button.textContent.startsWith('Numero quantità')).click()");
  await evaluate(`(() => {
    const input = [...document.querySelectorAll('.session-wizard label')].find(label => label.textContent.startsWith('Numero di turni')).querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.ok(await evaluate("document.querySelector('.session-wizard').textContent.includes('Modalità della sessione')"), "quick start chooses the mode on the same page");
  await button("Continua");
  await wait("document.querySelector('.ready-screen')");
  assert.equal(await evaluate("Boolean(document.querySelector('.review-step'))"), false, "quick start skips the summary step");
  await wait("document.querySelector('.ready-pairing img')?.naturalWidth > 0");
  const readyViewport = await evaluate("[innerWidth, innerHeight]");
  const readyStyle = await evaluate("document.documentElement.dataset.style");
  for (const [style, width, height] of [["classic", 1280, 800], ["studio", 820, 600], ["playful", 390, 600]]) {
    await viewport(width, height);
    await evaluate(`document.documentElement.dataset.style = ${JSON.stringify(style)}`);
    assert.equal(await evaluate("Boolean(document.querySelector('.topbar, #main-navigation'))"), false);
    for (const selector of [".ready-pairing img", ".ready-actions .ghost-button", ".ready-actions .primary-button"]) {
      assert.ok(await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.scrollIntoView({ block: "center", behavior: "instant" });
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })()`), "ready controls and pairing are reachable in " + style);
    }
  }
  await evaluate(`document.documentElement.dataset.style = ${JSON.stringify(readyStyle)}`);
  await viewport(...readyViewport);
  await button("Indietro");
  await wait("document.querySelector('.session-wizard') && document.querySelector('#main-navigation') && document.querySelector('.topbar')");
  await button("Continua");
  await wait("document.querySelector('.ready-screen')");
  await button("Inizia");
  await wait("document.querySelector('.quantity-session')");
  await button("Numero errato");
  await wait("document.querySelector('.sequence-celebration')");
  await assertGameIgnoresBack(".sequence-celebration");
  await button("Chiudi il gioco dei palloncini");
  await wait("!document.querySelector('.sequence-celebration') && !history.state?.lgGameGuard");
  assert.ok(await evaluate("Boolean(document.querySelector('.session-complete-screen'))"), "the X returns to the session summary");

  await button("Apri menu");
  await button("Libreria");
  await wait("document.querySelector('.puzzle-library .section-heading button.primary-button')?.textContent === 'Aggiungi immagini'");
  await button("Aggiungi immagini");
  await wait("document.querySelector('.puzzle-upload-dialog .drop-zone') && history.state?.lgModal");
  assert.equal(await evaluate(documentFitsWidth), true, "the puzzle upload dialog fits a narrow phone");
  await evaluate("history.back()");
  await wait("!document.querySelector('.puzzle-upload-dialog') && document.querySelector('.nav-item.active')?.textContent === 'Libreria'");
  await button("Aggiungi immagini");
  await wait("document.querySelector('.puzzle-upload-dialog input[type=file]')?.multiple");
  const libraryDocument = await send("DOM.getDocument");
  const files = await send("DOM.querySelector", { nodeId: libraryDocument.root.nodeId, selector: ".puzzle-upload-dialog input[type=file]" });
  await send("DOM.setFileInputFiles", {
    nodeId: files.nodeId,
    files: ["casa", "giochi"].map(name => new URL("../public/images/categories/" + name + ".webp", import.meta.url).pathname),
  });
  await wait("document.querySelector('.puzzle-upload-dialog .drop-zone strong')?.textContent === '2 immagini selezionate'");
  await evaluate("document.querySelector('.puzzle-upload-dialog input[type=checkbox]').click()");
  await wait("document.querySelector('.puzzle-upload-dialog button[type=submit]:not(:disabled)')");
  await button("Carica immagini");
  await wait("!document.querySelector('.puzzle-upload-dialog') && !history.state?.lgModal");
  await wait("[...document.querySelectorAll('.puzzle-library [role=status]')].some(node => node.textContent.includes('in attesa di sincronizzazione'))");
  assert.equal(puzzleUploads.size, 1, "an unavailable upload is queued while the other image is saved");
  postponePuzzleUpload = false;
  await evaluate("window.dispatchEvent(new Event('online'))");
  await wait("document.querySelectorAll('.puzzle-library .category-library-card').length === 2");
  await button("Apri menu");
  await button("Giochi");
  await button("Puzzle a incastro");
  await wait("document.querySelectorAll('.puzzle-gallery-card').length === 5");
  await button("giochi · 4 × 5 · 20 pezzi");
  await wait("document.querySelectorAll('.puzzle-tray button').length === 20");
  await button("Esci dal puzzle");
  await wait("!history.state?.lgGameGuard");
  await button("Apri menu");
  await button("Libreria");
  await wait("document.querySelector('.puzzle-library [aria-label=\"Rimuovi giochi\"]')");
  await button("Rimuovi giochi");
  await button("Rimuovi immagine");
  await wait("document.querySelectorAll('.puzzle-library .category-library-card').length === 1");
  assert.equal(puzzleUploads.size, 1);

  await viewport(568, 320);
  await button("Apri menu");
  await button("Giochi");
  await button("Colorare");
  await wait("document.querySelector('.coloring-gallery .coloring-card span')?.textContent === 'Coccinella sorridente'");
  await button("Coccinella sorridente");
  await wait("document.querySelector('.coloring-dialog[open]')?.dataset.rotated === 'false'");
  await wait(canvasFillsBoard);
  const ladybugInk = [23, 20, 27, 255];
  await assertPixel(368, 197, ladybugInk, "the supplied drawing starts with dark spots");
  await button("Scegli strumento");
  await button("Secchio");
  await button("Scegli colore");
  await button("Rosso");
  await touch("touchStart", 425, 205);
  await touch("touchEnd");
  await assertPixel(425, 205, red, "the shell can be filled");
  await assertPixel(235, 305, white, "filling the shell leaves the face separate");
  await assertPixel(368, 197, ladybugInk, "filling the shell leaves the black spots in place");
  await button("Scegli colore");
  await button("Verde");
  await touch("touchStart", 368, 197);
  await touch("touchEnd");
  await assertPixel(368, 197, green, "a spot can also be recolored separately");

  await button("Scegli strumento");
  await button("Pennello");
  await touch("touchStart", 425, 205);
  await touch("touchEnd");
  await assertPixel(425, 205, green, "the brush marks the red shell");
  await button("Scegli strumento");
  await button("Secchio");
  await button("Scegli colore");
  await button("Rosso");
  for (let tap = 0; tap < 2; tap++) {
    await touch("touchStart", 425, 205);
    await touch("touchEnd");
  }
  await assertPixel(425, 205, red, "refilling the shell covers its brush marks");
  await button("Annulla ultima modifica");
  await assertPixel(425, 205, green, "undo recovers the brush mark after a repeated fill");
  await button("Azzera disegno");
  await button("Azzera disegno");
  await assertPixel(425, 205, white, "reset restores the blank shell");
  await assertPixel(368, 197, ladybugInk, "reset restores the original dark markings");
  await button("Annulla ultima modifica");
  await assertPixel(425, 205, green, "undo recovers the brush mark after a double reset");
  await assertPixel(368, 197, green, "undo recovers the spot after reset");
  await button("Azzera disegno");
  const ladybug = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync("/tmp/lg-coloring-smiling-ladybug.png", Buffer.from(ladybug.data, "base64"));
  await button("Esci");
  await wait("!document.querySelector('.coloring-dialog') && !history.state?.lgGameGuard");

  await viewport(1501, 1048);
  await button("Torna ai giochi");
  await button("Ripassa lettere e numeri");
  await wait("[...document.querySelectorAll('.tracing-picker .coloring-card')].map(card => card.textContent.trim()).join() === 'Lettere,Numeri'");
  const orderCheckbox = "document.querySelector('.tracing-options input')";
  assert.equal(await evaluate(`${orderCheckbox}.checked`), false, "free order is the default");
  const tracingMusicStarts = await evaluate("window.testMusic.starts");
  const tracingMusicStops = await evaluate("window.testMusic.stops");
  await button("Lettere");
  await wait("document.querySelector('.tracing-dialog[open][data-phase=demo] .tracing-finger[transform]')");
  assert.equal(await evaluate("document.querySelector('#tracing-title').textContent"), "Ripassa l’A", "Letters start from the first letter");
  const demoStart = await evaluate("document.querySelector('.tracing-finger').getAttribute('transform')");
  await wait(`document.querySelector('.tracing-finger[visibility=visible]')?.getAttribute('transform') !== ${JSON.stringify(demoStart)}`);
  await wait("document.querySelector('.tracing-dialog[data-phase=practice]')");
  assert.equal(await evaluate("document.querySelectorAll('.tracing-sheet .tracing-arrow').length"), 3);
  assert.equal(await evaluate("document.querySelectorAll('.tracing-start circle').length"), 2, "the free A hides the crossbar start");

  async function traceTouch(type, x, y) {
    const touchPoints = type === "touchEnd" ? [] : [await evaluate(`(() => {
      const { x, y } = new DOMPoint(${x}, ${y}).matrixTransform(document.querySelector('.tracing-sheet').getScreenCTM());
      return { x, y, id: 1 };
    })()`)];
    await send("Input.dispatchTouchEvent", { type, touchPoints });
  }
  const traced = "document.querySelector('.tracing-sheet > .tracing-ink').getAttribute('d')";
  function guidePoints() {
    return evaluate(`[...document.querySelectorAll('.tracing-sheet .tracing-guide')].map(path => {
      const length = path.getTotalLength(), steps = Math.max(2, Math.ceil(length / 8));
      return Array.from({ length: steps + 1 }, (_, index) => { const { x, y } = path.getPointAtLength(length * index / steps); return [x, y]; });
    })`);
  }
  async function tracePoints(points) {
    await traceTouch("touchStart", ...points[0]);
    for (const point of points.slice(1)) await traceTouch("touchMove", ...point);
    await traceTouch("touchEnd");
  }
  await traceTouch("touchStart", 4, 60);
  await traceTouch("touchMove", 4, 160);
  await traceTouch("touchEnd");
  assert.equal(await evaluate(traced), "", "drawing far from the guide leaves no ink");
  await traceTouch("touchStart", 13, 319);
  await traceTouch("touchMove", 148, 34);
  await traceTouch("touchEnd");
  await wait(`Boolean(${traced})`);
  const firstStroke = await evaluate(traced);
  assert.match(firstStroke, /^M35 319L/);
  const tracingScreenshot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync("/tmp/lg-tracing-tablet.png", Buffer.from(tracingScreenshot.data, "base64"));

  await viewport(390, 844);
  await wait("document.querySelector('.tracing-dialog').dataset.rotated === 'true'");
  assert.equal(await evaluate(traced), firstStroke, "rotation preserves the traced stroke");
  await wait(`window.testMusic.starts === ${tracingMusicStarts} + 1 && window.testMusic.gain?.value > 0`);
  assert.ok(Math.abs(await evaluate("window.testMusic.duration") - 64) < 0.1, "tracing uses the default game soundtrack after the custom track is removed");
  await assertGameIgnoresBack(".tracing-dialog[open]");
  await traceTouch("touchStart", 83, 218);
  await traceTouch("touchMove", 257, 218);
  await traceTouch("touchEnd");
  await traceTouch("touchStart", 305, 319);
  await traceTouch("touchMove", 170, 34);
  await traceTouch("touchEnd");
  await wait("document.querySelector('.tracing-dialog[data-phase=completed] .tracing-completed')");
  assert.equal(await evaluate(traced), "M35 319 L170 34 M170 34 L305 319 M83 218 H257", "a completed glyph has no visual gaps");
  assert.equal(await evaluate("document.querySelector('#tracing-title').textContent"), "Ripassa l’A", "the check is shown before advancing");
  await wait("document.querySelector('.tracing-dialog[data-phase=practice] #tracing-title')?.textContent === 'Ripassa la B'");
  assert.equal(await evaluate(traced), "", "the next letter starts without the previous ink");
  assert.equal(await evaluate("window.testMusic.starts"), tracingMusicStarts + 1, "the soundtrack does not restart at each letter");
  assert.equal(await evaluate("window.testMusic.stops"), tracingMusicStops);
  await traceTouch("touchStart", 76, 35);
  await traceTouch("touchMove", 76, 105);
  await traceTouch("touchEnd");
  assert.ok(await evaluate(traced), "the second letter can be traced");
  await button("Ricomincia");
  await wait("document.querySelector('.tracing-dialog[data-phase=demo]')");
  assert.equal(await evaluate(traced), "", "reset clears the trace and replays the demonstration");
  await button("Esci dal ripasso");
  await wait("!document.querySelector('.tracing-dialog') && !history.state?.lgGameGuard");
  await wait(`window.testMusic.stops === ${tracingMusicStops} + 1`);
  await wait("[...document.querySelectorAll('.tracing-picker .coloring-card')].length === 2", "Exit returns to the Letters / Numbers choice");
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await evaluate(`${orderCheckbox}.click()`);
  const preferenceDeadline = Date.now() + 6000;
  while (state.tracingOrderRequired !== true && Date.now() < preferenceDeadline) await delay(100);
  assert.equal(state.tracingOrderRequired, true, "the tracing preference is sent to the cloud");
  await button("Lettere");
  await wait("document.querySelector('.tracing-dialog[data-phase=practice]')");
  assert.equal(await evaluate("document.querySelectorAll('.tracing-start circle').length"), 3, "with the required order every stroke shows its start");
  const rejectedStroke = "document.querySelector('.tracing-ink-error').getAttribute('d')";
  const beforeLambda = await evaluate("window.testFeedback");
  await traceTouch("touchStart", 35, 319);
  await traceTouch("touchMove", 170, 34);
  await traceTouch("touchMove", 305, 319);
  assert.equal(await evaluate(rejectedStroke), "", "going on into the next stroke is not an error");
  await traceTouch("touchEnd");
  assert.equal(await evaluate(traced), "M35 319 L170 34 M170 34 L305 319", "A drawn as «Λ» traces both legs without lifting");
  assert.equal(await evaluate("window.testFeedback"), beforeLambda);
  const beforeWrong = await evaluate("window.testFeedback");
  await traceTouch("touchStart", 257, 218);
  await traceTouch("touchMove", 83, 218);
  await wait(`Boolean(${rejectedStroke})`);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.tracing-ink-error')).stroke"), "rgb(199, 37, 56)");
  await traceTouch("touchEnd");
  await wait(`!${rejectedStroke} && window.testFeedback === ${beforeWrong} + 1`);
  assert.equal(await evaluate(traced), "M35 319 L170 34 M170 34 L305 319", "an error preserves the accepted strokes");
  const beforeCancel = await evaluate("window.testFeedback");
  await traceTouch("touchStart", 83, 218);
  await traceTouch("touchMove", 257, 218);
  await send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  await wait("document.querySelector('.tracing-dialog[data-phase=completed] .tracing-completed')", "a cancelled gesture keeps its progress and completes the glyph");
  assert.equal(await evaluate("window.testFeedback"), beforeCancel + 1, "only the success tone plays");
  await wait("document.querySelector('.tracing-dialog[data-phase=practice] #tracing-title')?.textContent === 'Ripassa la B'");
  const [stem, topCurve, bottomCurve] = await guidePoints();
  await tracePoints(stem);
  const beforeJoin = await evaluate("window.testFeedback");
  await traceTouch("touchStart", ...topCurve[0]);
  for (const next of topCurve.slice(1)) await traceTouch("touchMove", ...next);
  // Both bowls in one gesture: back along the middle bar, then the lower bowl.
  await traceTouch("touchMove", 140, 168);
  assert.equal(await evaluate(rejectedStroke), "");
  for (const next of bottomCurve) await traceTouch("touchMove", ...next);
  assert.equal(await evaluate(rejectedStroke), "");
  assert.equal(await evaluate("window.testFeedback"), beforeJoin);
  await traceTouch("touchEnd");
  await wait("document.querySelector('.tracing-dialog[data-phase=completed] .tracing-completed')");
  await button("Esci dal ripasso");
  await wait("!document.querySelector('.tracing-dialog') && !history.state?.lgGameGuard");
  // Trace every guide of the current glyph along its real geometry, in drawing order.
  async function traceGuides() {
    for (const points of await guidePoints()) await tracePoints(points);
  }
  await button("Numeri");
  await wait("document.querySelector('.tracing-dialog[data-phase=practice]')");
  assert.equal(await evaluate("document.querySelector('#tracing-title').textContent"), "Ripassa l’1", "Numbers start from 1");
  const tracedNumber = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync("/tmp/lg-tracing-phone.png", Buffer.from(tracedNumber.data, "base64"));
  for (const [index, digit] of [..."1234567890"].entries()) {
    await wait(`document.querySelector('.tracing-dialog[data-phase=practice] #tracing-title')?.textContent.endsWith(${JSON.stringify(digit)})`);
    await traceGuides();
    await wait("document.querySelector('.tracing-dialog[data-phase=completed] .tracing-completed')");
    if (index === 0) await wait(`document.querySelector('.tracing-dialog[data-phase=practice] #tracing-title')?.textContent === 'Ripassa il 2'`);
  }
  // After the last number (0) the game returns to the Letters / Numbers choice.
  await wait("!document.querySelector('.tracing-dialog') && !history.state?.lgGameGuard");
  await wait("[...document.querySelectorAll('.tracing-picker .coloring-card')].map(card => card.textContent.trim()).join() === 'Lettere,Numeri'");
  await send("Emulation.setEmulatedMedia", { features: [] });
  console.log("PASS Ripassa lettere e numeri: ordine libero, ordine obbligatorio con errore rosso e audio, tratti continui, preferenza cloud, avanzamento e musica.");

  const editable = { id: "exercise-browser-demo", title: "Conteggio demo", kind: "number-quantity", optionIds: [], updatedAt: "2026-01-01T00:00:00Z" };
  state.exercises = [editable];
  stateRevision++;
  availableVersion = "r999999-abcdef0";
  await viewport(320, 800);
  await send("Page.reload");
  await wait("document.querySelector('.topbar .app-version.has-update button')?.textContent === 'Aggiorna'");
  assert.equal(await evaluate(documentFitsWidth), true, "the update action fits alongside the profile on a narrow phone");
  console.log("PASS Giochi: icon catalog, full landscape layout in portrait viewport, zoom, touch, palette, MP3 upload and playback.");
  console.log("PASS Palloncini: dedicated detail page, playable touch targets, new waves, uploaded soundtrack and close button.");
  console.log("PASS Puzzle gallery: previews and direct launch of 16, 20 and 25 pieces, device image, stacking, completion, rotation and protected exit.");
  console.log("PASS Puzzle library: multiple files, automatic retry, gallery visibility, playback and confirmed removal.");
  console.log("PASS game navigation: Back and Escape leave Colorare and the balloons open, and the X restores navigation.");
  // The three interface styles are chosen in Aspetto and applied to the whole app.
  await viewport(1280, 800);
  await button("Impostazioni");
  await button("Aspetto");
  for (const [name, style] of [["Studio", "studio"], ["Giocoso", "playful"], ["Classico", "classic"]]) {
    await evaluate(`[...document.querySelectorAll('.interface-style-grid button')].find(button => button.querySelector('strong').textContent === ${JSON.stringify(name)}).click()`);
    await wait(`document.documentElement.dataset.style === ${JSON.stringify(style)} && document.querySelector('.interface-style-grid [aria-pressed=true] strong').textContent === ${JSON.stringify(name)}`);
    assert.equal(await evaluate(documentFitsWidth), true, `${name} fits the tablet width`);
    if (style === "studio") {
      assert.deepEqual(await evaluate("[...document.querySelectorAll('.sidebar .nav-item')].map(item => item.dataset.area)"),
        ["home", "session", "exercises", "stats", "library", "caa", "games", "profiles"]);
    }
  }
  // Rotating with the drawer open must release the underlying page.
  await button("Barra di icone");
  await button("In basso");
  await viewport(600, 800);
  await button("Apri menu");
  await wait("document.querySelector('main').inert");
  await viewport(900, 600);
  await wait("!document.querySelector('main').inert && !document.querySelector('.sidebar.open')");
  // With the bar at the top, scrolling moves a compact copy into the header. Just above the
  // tablet range a long child name must stay clickable instead of falling under the bar.
  await button("In alto");
  await viewport(1041, 700);
  await evaluate("document.querySelector('.child-pill strong').textContent = 'Mariagrazia Alessandrina Lu'");
  await evaluate("scrollTo(0, document.documentElement.scrollHeight)");
  await wait("document.documentElement.dataset.dockCompact === 'true'");
  await wait("getComputedStyle(document.querySelector('.sidebar')).position === 'fixed'");
  const compactHeader = await evaluate(`(() => {
    const pill = document.querySelector('.child-pill').getBoundingClientRect();
    const dock = document.querySelector('.sidebar').getBoundingClientRect();
    const right = document.querySelector('.topbar-right').getBoundingClientRect();
    const arrow = document.querySelector('.child-pill > svg').getBoundingClientRect();
    const target = document.elementFromPoint(arrow.left + arrow.width / 2, arrow.top + arrow.height / 2);
    return { pillRight: pill.right, dockLeft: dock.left, dockRight: dock.right, rightLeft: right.left, arrowInPill: Boolean(target?.closest('.child-pill')) };
  })()`);
  assert.ok(compactHeader.pillRight <= compactHeader.dockLeft, "the child selector ends before the compact bar");
  assert.ok(compactHeader.dockRight <= compactHeader.rightLeft, "the compact bar ends before the header controls");
  assert.ok(compactHeader.arrowInPill, "the profile arrow is not covered by the compact bar");
  await evaluate("scrollTo(0, 0)");
  await wait("document.documentElement.dataset.dockCompact === 'false'");
  // Hover effects follow the pointer in use, not the primary one: a tablet with a mouse gets them,
  // and the next touch turns them off so no icon stays magnified.
  await evaluate("window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse' }))");
  await wait("document.documentElement.dataset.pointer === 'mouse'");
  await evaluate("window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }))");
  await wait("document.documentElement.dataset.pointer === 'touch'");
  await button("Laterale");
  await viewport(320, 800);
  const pickers = await evaluate(`[...document.querySelectorAll('.interface-style-grid button')].map(button => {
    const { top, left, right, height } = button.getBoundingClientRect();
    return { top, left, right, height };
  })`);
  assert.equal(pickers.length, 3);
  assert.equal(new Set(pickers.map(picker => picker.top)).size, 1, "all styles are visible in the same row");
  assert.ok(pickers.every(picker => picker.left >= 0 && picker.right <= 320 && picker.height >= 44));
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.sidebar')).visibility"), "hidden", "the closed menu leaves the focus order");
  for (const [name, style] of [["Studio", "studio"], ["Giocoso", "playful"], ["Classico", "classic"]]) {
    await evaluate(`[...document.querySelectorAll('.interface-style-grid button')].find(button => button.querySelector('strong').textContent === ${JSON.stringify(name)}).click()`);
    await wait(`document.documentElement.dataset.style === ${JSON.stringify(style)}`);
    const visibleShortcuts = `[...document.querySelectorAll('.sidebar:not(.open) .nav-item')].filter(button => (
      getComputedStyle(button).visibility === 'visible' && button.getClientRects().length > 0
    )).length`;
    await wait(`${visibleShortcuts} === ${style === "classic" ? 0 : 5}`);
    await evaluate("document.querySelector('.menu-button').click()");
    await wait("document.activeElement?.matches('.sidebar.open .nav-item')");
    assert.equal(await evaluate("document.querySelector('main.main-content').inert"), true, "the page cannot receive focus through the open menu");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await wait("document.activeElement?.matches('.menu-button') && !document.querySelector('.sidebar.open')");
  }
  console.log("PASS App shell: nine views fit seven phone, tablet and desktop widths; Classico, Studio and Giocoso styles apply.");
  await viewport(1024, 768);
  await send("Page.reload");
  await wait("document.querySelector('.cloud-indicator.cloud-status-ready')");
  await evaluate("document.querySelector('.nav-item[data-area=exercises]').click()");
  await wait("document.querySelector('[aria-label=\"Modifica Conteggio demo\"]')");
  await button("Modifica Conteggio demo");
  const titleField = "document.querySelector('#exercise-title')";
  await evaluate(`${titleField}.focus(); ${titleField}.select()`);
  await send("Input.insertText", { text: "Bozza demo" });
  await wait(`${titleField}.value === 'Bozza demo'`);
  // Let the debounced preference write from opening the app settle before the simulated remote edit.
  await delay(1000);
  await wait("document.querySelector('.cloud-indicator.cloud-status-ready')");
  state.exercises = [{ ...editable, title: "Conteggio aggiornato", rounds: 4 }];
  stateRevision++;
  // A resume refresh can be throttled for 15 seconds after the last foreground check.
  await wait("document.querySelector('.nav-item.active[data-area=exercises]')");
  for (let i = 0; i < 20; i++) {
    await evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))");
    if (await evaluate("!!document.querySelector('[aria-label=\"Modifica Conteggio aggiornato\"]')")) break;
    await delay(1000);
  }
  await wait("document.querySelector('[aria-label=\"Modifica Conteggio aggiornato\"]')");
  await button("Salva esercizio");
  await wait("document.querySelector('#exercise-edit-conflict')");
  const comparison = await evaluate("document.querySelector('.exercise-edit-conflict').textContent");
  assert.ok(comparison.includes("Conteggio aggiornato") && comparison.includes("Bozza demo"));
  await viewport(320, 800);
  for (const style of ["studio", "playful", "classic"]) {
    const fits = await evaluate(`(() => {
      document.documentElement.dataset.style = ${JSON.stringify(style)};
      const panel = document.querySelector('.exercise-edit-conflict');
      return panel.scrollWidth <= panel.clientWidth + 1 && [...panel.querySelectorAll('button')].every(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.height >= 44 && bounds.left >= 0 && bounds.right <= innerWidth + 1;
      });
    })()`);
    assert.ok(fits, "il confronto e i suoi pulsanti sono accessibili su mobile in " + style);
  }
  await button("Prosegui con la mia bozza");
  await wait(`!document.querySelector('#exercise-edit-conflict') && ${titleField}.value === 'Bozza demo'`);
  await button("Salva esercizio");
  await wait("!document.querySelector('#exercise-builder-title') && document.querySelector('[aria-label=\"Modifica Bozza demo\"]')");
  console.log("PASS Esercizi: un aggiornamento cloud durante la modifica conserva la bozza e richiede un salvataggio esplicito.");
  await wait("document.querySelector('.cloud-indicator.cloud-status-ready')");
  for (let i = 0; i < 50 && state.exercises[0].title !== "Bozza demo"; i++) await delay(100);
  assert.equal(state.exercises[0].title, "Bozza demo");
  await button("Modifica Bozza demo");
  await evaluate(`${titleField}.focus(); ${titleField}.select()`);
  await send("Input.insertText", { text: "Bozza da recuperare" });
  concurrentExerciseUpdate = true;
  await button("Salva esercizio");
  await wait("document.querySelector('.recovered-exercise-drafts button')");
  await wait("document.querySelector('[aria-label=\"Modifica Versione del collega\"]')");
  assert.equal(state.exercises[0].title, "Versione del collega");
  await send("Page.reload");
  await wait("document.querySelector('.cloud-indicator.cloud-status-ready')");
  await evaluate("document.querySelector('.nav-item[data-area=exercises]').click()");
  await wait("document.querySelector('.recovered-exercise-drafts button')");
  for (const style of ["studio", "playful", "classic"]) {
    assert.ok(await evaluate(`(() => {
      document.documentElement.dataset.style = ${JSON.stringify(style)};
      const panel = document.querySelector('.recovered-exercise-drafts');
      return panel.scrollWidth <= panel.clientWidth + 1 && [...panel.querySelectorAll('button')].every(b => b.getBoundingClientRect().height >= 44);
    })()`));
  }
  await button("Rivedi la bozza di Bozza da recuperare");
  await wait("document.querySelector('#exercise-edit-conflict')");
  const recovered = await evaluate("document.querySelector('.exercise-edit-conflict').textContent");
  assert.ok(recovered.includes("Versione del collega") && recovered.includes("Bozza da recuperare"));
  await button("Prosegui con la mia bozza");
  await button("Salva esercizio");
  await wait("document.querySelector('[aria-label=\"Modifica Bozza da recuperare\"]')");
  for (let i = 0; i < 50 && state.exercises[0].title !== "Bozza da recuperare"; i++) await delay(100);
  assert.equal(state.exercises[0].title, "Bozza da recuperare");
  await button("Elimina la bozza locale di Bozza da recuperare");
  await button("Elimina bozza locale");
  await wait("!document.querySelector('.recovered-exercise-drafts')");
  console.log("PASS Esercizi: conflitto HTTP 409, bozza del profilo recuperata dopo ricarica e salvataggio esplicito.");
  // Restore a real queued change after another adult has reordered the same steps.
  const demoSteps = ["Primo", "Secondo", "Terzo"].map((title, index) => ({
    ...editable, id: "sequence-step-demo-" + index, title,
  }));
  const [a, b, c] = demoSteps.map(item => item.id);
  const sequence = { id: "sequence-order-demo", title: "Ordine demo", therapistId: therapist.id, exerciseIds: [a, b, c] };
  const before = { ...state, exercises: [...state.exercises, ...demoSteps], sequences: [sequence] };
  const pendingChange = buildCloudSaveChange(before, { ...before, sequences: [{ ...sequence, exerciseIds: [b, a, c] }] },
    "pending-sequence-demo", stateRevision, therapist.id);
  state.exercises = before.exercises;
  state.sequences = [{ ...sequence, exerciseIds: [a, c, b] }];
  stateRevision++;
  await evaluate(`localStorage.setItem(${JSON.stringify(PENDING_CLOUD_SAVE_STORAGE_KEY)}, ${JSON.stringify(serializePendingCloudSave(pendingChange))})`);
  await send("Page.reload");
  await wait("document.querySelector('.cloud-indicator.cloud-status-ready')");
  await evaluate("document.querySelector('.nav-item[data-area=exercises]').click()");
  await wait("document.querySelector('.sequence-draft-comparison summary')");
  await evaluate("document.querySelector('.sequence-draft-comparison summary').click()");
  const orders = await evaluate("[...document.querySelectorAll('.sequence-draft-comparison ol')].map(list => [...list.children].map(li => li.textContent))");
  assert.deepEqual(orders, [["Secondo", "Primo", "Terzo"], ["Primo", "Terzo", "Secondo"]]);
  for (const style of ["studio", "playful", "classic"]) {
    assert.ok(await evaluate(`(() => {
      document.documentElement.dataset.style = ${JSON.stringify(style)};
      const details = document.querySelector('.sequence-draft-comparison');
      return details.scrollWidth <= details.clientWidth + 1 && details.querySelector('summary').getBoundingClientRect().height >= 44;
    })()`));
  }
  await button("Seleziona questa sequenza");
  assert.deepEqual(state.sequences[0].exerciseIds, [a, c, b]);
  await button("Usa l’ordine della bozza");
  for (let i = 0; i < 50 && state.sequences[0].exerciseIds[0] !== b; i++) await delay(100);
  assert.deepEqual(state.sequences[0].exerciseIds, [b, a, c]);
  await button("Elimina la bozza locale di Ordine demo");
  await button("Elimina bozza locale");
  await wait("!document.querySelector('.sequence-draft-comparison')");
  console.log("PASS Sequenze: recupero dopo ricarica, confronto dei due ordini e selezione della sequenza corrente.");
  // Duplicate legacy slots share a model ID. Keep a hidden middle slot in place.
  const privateCopy = { ...demoSteps[0], title: "Copia del primo passo", id: "copy-demo", sequenceId: sequence.id, templateExerciseId: a, ownerAdultId: therapist.id };
  state.exercises = [...state.exercises.map(item => item.id === b ? { ...item, ownerAdultId: therapist.id } : item), privateCopy];
  const hidden = "unavailable-demo";
  state.sequences = [{ ...sequence, exerciseIds: [a, hidden, b, a, privateCopy.id] }];
  stateRevision++;
  await send("Page.reload");
  await wait("document.querySelector('.cloud-indicator.cloud-status-ready')");
  await evaluate("document.querySelector('.nav-item[data-area=exercises]').click()");
  await wait("document.querySelectorAll('.sequence-remove').length === 4");
  assert.ok(!(await evaluate("document.querySelector('.exercise-list').textContent")).includes(privateCopy.title));
  await evaluate(`(() => {
    const author = [...document.querySelectorAll('.catalog-kind-filter')].find(label => label.textContent.includes('Autore')).querySelector('select');
    author.value = 'mine';
    author.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await wait("document.querySelectorAll('.exercise-row').length === 1");
  assert.equal(await evaluate("document.querySelector('.exercise-row h3').textContent"), "Secondo");
  assert.equal(await evaluate("document.querySelectorAll('.sequence-remove').length"), 4);
  for (const style of ["classic", "studio", "playful"]) {
    await evaluate(`document.documentElement.dataset.style = ${JSON.stringify(style)}`);
    await wait(`(() => {
      const bar = document.querySelector('.catalog-toolbar');
      return bar.scrollWidth <= bar.clientWidth + 1 && [...bar.querySelectorAll('select')].every(el => el.getBoundingClientRect().height >= 44);
    })()`);
  }
  await evaluate("document.querySelectorAll('.sequence-drag-handle')[2].dispatchEvent(new KeyboardEvent('keydown', { key:'End', bubbles:true }))");
  await wait("document.querySelectorAll('.sequence-order-list article strong')[2]?.textContent === 'Copia del primo passo'");
  await evaluate("document.querySelectorAll('.sequence-remove')[3].click()");
  for (let i = 0; i < 60 && state.sequences[0].exerciseIds.length !== 4; i++) await delay(100);
  assert.deepEqual(state.sequences[0].exerciseIds, [a, hidden, b, privateCopy.id]);
  console.log("PASS Catalogo e sequenze: autore, copie escluse dal catalogo, riordino e rimozione di un singolo passo ripetuto.");
  assert.equal(await evaluate("document.querySelector('.sequence-step-edit')"), null);
  copyEditorReady = true;
  state.sequences = [{ ...sequence, exerciseIds: [a, hidden, a] }, { ...sequence, id: "other-sequence", title: "Altra prova", exerciseIds: [a] }];
  stateRevision++;
  await send("Page.reload");
  await wait("document.querySelector('.cloud-indicator.cloud-status-ready')");
  await evaluate("document.querySelector('.nav-item[data-area=exercises]').click()");
  await wait("document.querySelectorAll('.sequence-step-edit').length === 2");
  for (const style of ["classic", "studio", "playful"]) {
    await evaluate(`document.documentElement.dataset.style = ${JSON.stringify(style)}`);
    await wait(`(() => {
      const row = document.querySelector('.sequence-step-view').closest('article');
      const target = row.querySelector('.sequence-step-view').getBoundingClientRect();
      // On phones the pencil lives in the configuration dialog opened by the eye.
      return row.scrollWidth <= row.clientWidth + 1 && target.width >= 44 && target.height >= 44 && !row.querySelector('.sequence-step-edit').checkVisibility();
    })()`);
  }
  await button("Configurazione del passo 2: Primo");
  await wait("document.querySelector('.sequence-step-config li')");
  assert.ok(await evaluate("[...document.querySelectorAll('.modal button')].some(b => b.textContent.trim() === 'Modifica il passo')"));
  await button("Chiudi");
  await wait("!document.querySelector('.sequence-step-config')");
  await button("Modifica il passo 2: Primo");
  await wait("document.querySelector('#exercise-builder-title').closest('.modal').textContent.includes('Altra prova')");
  await button("Salva esercizio");
  await wait("!document.querySelector('#exercise-builder-title')");
  await delay(750);
  assert.deepEqual(state.sequences[0].exerciseIds, [a, hidden, a]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.sequence-order-list strong')].map(el => el.textContent)"), ["Primo","Primo"]);
  await button("Modifica il passo 2: Primo");
  await evaluate(`${titleField}.focus(); ${titleField}.select()`);
  await send("Input.insertText", { text: "Solo secondo passo" });
  await button("Salva esercizio");
  for (let i=0; i<70 && state.sequences[0].exerciseIds[2] === a; i++) await delay(100);
  const copyId = state.sequences[0].exerciseIds[2];
  assert.notEqual(copyId,a);
  assert.deepEqual(state.sequences[0].exerciseIds,[a,hidden,copyId]);
  assert.deepEqual(state.sequences[1].exerciseIds,[a]);
  assert.equal(state.exercises.find(item => item.id === a).title, "Primo");
  const savedStep = state.exercises.find(item => item.id === copyId);
  assert.deepEqual([savedStep.title,savedStep.ownerAdultId,savedStep.templateExerciseId,savedStep.sequenceId],["Solo secondo passo",therapist.id,a,sequence.id]);
  assert.equal(savedStep.quantityMax, undefined);
  await button("Modifica il passo 2: Solo secondo passo");
  await evaluate(`${titleField}.focus(); ${titleField}.select()`);
  await send("Input.insertText", { text: "Seconda modifica" });
  await button("Salva esercizio");
  for (let i=0; i<70 && state.exercises.find(item => item.id===copyId)?.title!=="Seconda modifica"; i++) await delay(100);
  assert.equal(state.exercises.find(item => item.id===copyId)?.title,"Seconda modifica");
  await button("Duplica Primo");
  for (let i=0; i<70 && state.sequences[0].exerciseIds.length!==4; i++) await delay(100);
  const model = state.exercises.find(item => !item.sequenceId && item.title === "Primo (copia)");
  assert.equal(model?.ownerAdultId,therapist.id);
  assert.equal(state.exercises.find(item => item.id===state.sequences[0].exerciseIds[3]).templateExerciseId, model.id);
  await button("Modifica Primo");
  await evaluate(`${titleField}.focus(); ${titleField}.select()`);
  await send("Input.insertText", { text: "Modello aggiornato" });
  await button("Salva esercizio");
  for (let i=0; i<70 && state.exercises.find(item => item.id===a)?.title!=="Modello aggiornato"; i++) await delay(100);
  assert.equal(state.exercises.find(item => item.id === a).title, "Modello aggiornato");
  assert.equal(state.exercises.find(item => item.id === copyId).title, "Seconda modifica");
  await evaluate("document.querySelector('[aria-label=\"Modifica Modello aggiornato\"]').closest('article').querySelector('.sequence-toggle').click()");
  for (let i=0; i<70 && state.sequences[0].exerciseIds.length!==5; i++) await delay(100);
  const repeated = state.exercises.find(item => item.id === state.sequences[0].exerciseIds[4]);
  assert.deepEqual([repeated.title, repeated.templateExerciseId], ["Modello aggiornato", a]);
  assert.notEqual(repeated.id, copyId);
  console.log("PASS Matita: avviso, distacco pigro del solo passo ripetuto, copia stabile, autore e duplicazione dal catalogo.");
  await viewport(320, 800);
  const editors = await evaluate("[...document.querySelectorAll('.new-exercise-actions button')].map(el => el.textContent)");
  assert.equal(editors.length, 8);
  for (const name of editors) {
    await button(name);
    if (name === "Numeri con le dita") {
      assert.deepEqual(await evaluate("[document.querySelector('.exercise-builder .compact-choices [aria-pressed=true]').textContent, document.querySelector('.exercise-builder input[type=checkbox]').checked]"), ["2", true]);
      await button("Annulla");
      continue;
    }
    if (name === "Grande e Piccolo") {
      for (const style of ["classic", "studio", "playful"]) {
        await evaluate(`document.documentElement.dataset.style = ${JSON.stringify(style)}`);
        await button("Categorie specifiche");
        assert.ok(await evaluate("document.querySelector('.exercise-builder .primary-button').disabled"));
        await button("Immagini puntuali");
        assert.ok(await evaluate("!!document.querySelector('.fulltext-picker input')"));
        await button("Tutte le immagini");
        assert.ok(await evaluate("!document.querySelector('.exercise-builder .primary-button').disabled && document.querySelector('.exercise-builder').scrollWidth <= document.querySelector('.exercise-builder').clientWidth + 1"));
      }
      await button("Annulla");
      continue;
    }
    if (name === "Trova la parola") {
      const press = text => evaluate(`[...document.querySelectorAll('.exercise-builder button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
      const atStep = n => wait(`document.querySelector('.recognition-wizard[data-step="${n}"]')`);
      const fits = async () => assert.ok(await evaluate(`(() => {
        const panel = document.querySelector('.exercise-builder');
        return panel.scrollWidth <= panel.clientWidth + 1 && [...panel.querySelectorAll('button')].filter(b => b.checkVisibility()).every(b => {
          const box = b.getBoundingClientRect();
          return box.height >= 44 && box.width >= 44 && box.left >= 0 && box.right <= innerWidth + 1;
        });
      })()`));
      for (const style of ["classic", "studio", "playful"]) {
        await evaluate(`document.documentElement.dataset.style = ${JSON.stringify(style)}`);
        await atStep(1);
        await fits();
        await press("A caso");
        await atStep(2);
        await fits();
        if (style === "classic") {
          await evaluate("document.querySelector('.recognition-wizard summary').click()");
          await fits();
          // With random targets the word group is chosen at step 1 ("Un gruppo di parole"), not among the filters.
          assert.equal(await evaluate("document.querySelector('.recognition-wizard input[type=search]')"), null);
        }
        await press("Stessa categoria del bersaglio");
        await atStep(3);
        await fits();
        assert.ok(await evaluate("document.querySelector('.builder-summary').textContent.includes('della stessa categoria')"));
        await press("Indietro");
        await press("Indietro");
      }
      await press("Categorie selezionate");
      assert.ok(await evaluate("document.querySelector('.exercise-builder .primary-button').disabled"));
      await press("Animali");
      await press("Avanti");
      await atStep(2);
      await press("Indietro");
      assert.ok(await evaluate("document.querySelector('.filter-chips [aria-pressed=true]').textContent === 'Animali'"));
      await press("Le scelgo io");
      assert.ok(await evaluate("document.querySelector('.exercise-builder .primary-button').disabled"));
      await evaluate("document.querySelector('.recognition-wizard input[type=search]').focus()");
      await send("Input.insertText", {text: "gatto"});
      await wait("document.querySelector('.recognition-wizard [role=option]')");
      await evaluate("document.querySelector('.recognition-wizard [role=option]').click()");
      await press("Avanti");
      await press("1");
      await press("Li scelgo io");
      await atStep(2);
      assert.ok(await evaluate("document.querySelector('.exercise-builder .primary-button').disabled"));
      await evaluate("document.querySelector('.recognition-wizard input[type=search]').focus()");
      await send("Input.insertText", {text: "cane"});
      await wait("document.querySelector('.recognition-wizard [role=option]')");
      await evaluate("document.querySelector('.recognition-wizard [role=option]').click()");
      await press("Avanti");
      await atStep(3);
      assert.ok(await evaluate("document.querySelector('.builder-summary').textContent.includes('1 turno')"));
      await press("Indietro");
      await press("Indietro");
      await press("Annulla");
      continue;
    }
    await wait("document.querySelector('.exercise-builder .builder-advanced')");
    assert.ok(await evaluate("!document.querySelector('.builder-advanced').open && !!document.querySelector('#exercise-title').value"));
    for (const style of ["classic", "studio", "playful"]) {
      await evaluate(`document.documentElement.dataset.style = ${JSON.stringify(style)}`);
      assert.ok(await evaluate(`(() => {
        const panel = document.querySelector('.exercise-builder');
        const details = panel.querySelector('details');
        details.open = true;
        const targets = [...panel.querySelectorAll('button, select, summary, .check-line, .category-options label')].filter(el => el.getClientRects().length);
        return panel.scrollWidth <= panel.clientWidth + 1 && targets.every(el => el.getBoundingClientRect().height >= 44);
      })()`), name + " su mobile in " + style);
    }
    await button("Annulla");
  }
  console.log("PASS Moduli: otto editor a 320 px, tre modalità, riepilogo e opzioni avanzate.");
  // A migrated synthetic account that still has a legacy catalog must be able to bootstrap its missing models.
  state.exercises = [editable];
  state.sequences = [{ ...sequence, exerciseIds: [editable.id] }];
  legacyBootstrap = true;
  stateRevision++;
  await send("Page.reload");
  for (let i = 0; i < 80 && !state.exercises.some(item => item.id === "ex-mela"); i++) await delay(100);
  assert.ok(state.exercises.some(item => item.id === "ex-mela"), "Il primo PATCH legacy include i modelli iniziali mancanti");
  assert.deepEqual(state.sequences[0].exerciseIds, [editable.id]);
  await send("Page.reload");
  await wait("document.querySelector('.cloud-indicator.cloud-status-ready')");
  await evaluate("document.querySelector('.nav-item[data-area=exercises]').click()");
  await wait("document.querySelector('.sequence-step-edit')");
  console.log("PASS Account storico: il PATCH iniziale salva i modelli mancanti e al successivo accesso la matita è attiva.");
  for (const [id, mode] of [["ex-mela", "Le scelgo io"], ["ex-recognition-random", "A caso"]]) {
    const original = structuredClone(state.exercises.find(item => item.id === id));
    await button("Modifica " + original.title);
    await wait(`document.querySelector('.recognition-modes [aria-pressed=true]')?.textContent === ${JSON.stringify(mode)}`);
    if (mode === "A caso") {
      await button("Avanti");
      await wait("document.querySelector('.recognition-wizard')?.dataset.step === '2'");
      await button("Avanti");
    } else {
      await button("Opzioni");
    }
    await wait("document.querySelector('#exercise-title')");
    assert.equal(await evaluate("document.querySelector('#exercise-title').value"), original.title);
    await button("Salva esercizio");
    await wait("!document.querySelector('.exercise-builder')");
    await delay(750);
    assert.deepEqual(state.exercises.find(item => item.id === id), original);
  }
  console.log("PASS Modelli storici: modalità e titolo vengono riletti e il salvataggio a vuoto conserva i valori originali.");
  await button("Trova la parola");
  await button("Categorie selezionate");
  await button("Animali");
  await button("Avanti");
  await button("Stessa categoria del bersaglio");
  await wait("document.querySelector('#exercise-title')");
  await evaluate("document.querySelector('#exercise-title').focus(); document.querySelector('#exercise-title').select()");
  await send("Input.insertText", { text: "Categorie wizard demo" });
  await button("Salva esercizio");
  for (let i=0; i<80 && !state.exercises.some(item => item.title === "Categorie wizard demo"); i++) await delay(100);
  const guidedModel = state.exercises.find(item => !item.sequenceId && item.title === "Categorie wizard demo");
  assert.ok(guidedModel);
  assert.deepEqual([guidedModel.recognitionMode, guidedModel.promptId, guidedModel.recognitionCategories, guidedModel.distractorSource],
    ["random", "", ["Animali"], "same-category"]);
  await button("Modifica Categorie wizard demo");
  await wait("document.querySelector('.recognition-modes [aria-pressed=true]')?.textContent === 'Categorie selezionate'");
  assert.equal(await evaluate("document.querySelector('.filter-chips [aria-pressed=true]').textContent"), "Animali");
  console.log("PASS Procedura guidata: salvataggio e riapertura delle categorie con lo stesso gruppo di distrattori.");
  // A closed group: targets and distractors rotate among the chosen words only.
  await button("Trova la parola");
  await button("Un gruppo di parole");
  assert.ok(await evaluate("[...document.querySelectorAll('.exercise-builder button')].find(b => b.textContent.trim() === 'Avanti').disabled"));
  for (const query of ["gatto", "cane", "mela"]) {
    await evaluate("document.querySelector('.recognition-wizard input[type=search]').focus()");
    await evaluate("document.querySelector('.recognition-wizard input[type=search]').select()");
    await send("Input.insertText", { text: query });
    await wait("document.querySelector('.recognition-wizard [role=option]:not([aria-selected=true])')");
    await evaluate("document.querySelector('.recognition-wizard [role=option]:not([aria-selected=true])').click()");
  }
  await button("Avanti");
  await wait("document.querySelector('.recognition-wizard')?.dataset.step === '2'");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.compact-choices')][0] && [...[...document.querySelectorAll('.compact-choices')][0].querySelectorAll('button')].map(b => b.textContent)"), ["1", "2"]);
  await button("A caso tra le parole del gruppo");
  await wait("document.querySelector('#exercise-title')");
  await evaluate("document.querySelector('#exercise-title').focus(); document.querySelector('#exercise-title').select()");
  await send("Input.insertText", { text: "Gruppo wizard demo" });
  await button("Salva esercizio");
  for (let i=0; i<80 && !state.exercises.some(item => item.title === "Gruppo wizard demo"); i++) await delay(100);
  const groupModel = state.exercises.find(item => !item.sequenceId && item.title === "Gruppo wizard demo");
  assert.ok(groupModel);
  assert.deepEqual([groupModel.recognitionMode, groupModel.promptId, groupModel.recognitionTargetIds, groupModel.recognitionItemIds.length, groupModel.distractorCount],
    ["random", "", undefined, 3, 2]);
  await button("Modifica Gruppo wizard demo");
  await wait("document.querySelector('.recognition-modes [aria-pressed=true]')?.textContent === 'Un gruppo di parole'");
  await button("Annulla");
  console.log("PASS Procedura guidata: un gruppo di parole limita bersagli e distrattori e viene riaperto con la stessa scelta.");
  await button("Grande e Piccolo");
  await button("Salva esercizio");
  await wait("[...document.querySelectorAll('.exercise-row h3')].some(el => el.textContent === 'Grande e Piccolo')");
  await evaluate("[...document.querySelectorAll('.exercise-row')].find(row => row.querySelector('h3').textContent === 'Grande e Piccolo').querySelector('.exercise-actions button').click()");
  await wait("document.querySelector('[data-answer-id=\"size:small\"]')");
  assert.ok(await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.sentence-answer-card')];
    const small = document.querySelector('[data-answer-id="size:small"] .answer-art').getBoundingClientRect();
    const large = document.querySelector('[data-answer-id="size:large"] .answer-art').getBoundingClientRect();
    return cards.length === 2 && Math.abs(cards[0].offsetWidth - cards[1].offsetWidth) <= 1 && small.width < large.width * .6;
  })()`));
  const targetSize = await evaluate("document.querySelector('.sentence-prompt strong').textContent.endsWith('grande') ? 'size:large' : 'size:small'");
  await evaluate(`document.querySelector('[data-answer-id="${targetSize === "size:small" ? "size:large" : "size:small"}"]').click()`);
  await wait("document.querySelector('.wrong-mark')");
  await evaluate(`document.querySelector('[data-answer-id="${targetSize}"]').click()`);
  await wait("document.querySelector('.correct-mark')");
  await button("Chiudi");
  console.log("PASS Grande e Piccolo: due aree uguali, dimensioni diverse, correzione del primo tentativo.");
  await button("Numeri con le dita");
  await button("4");
  await wait("document.querySelector('.builder-summary').textContent.includes('5 mani')");
  await button("Salva esercizio");
  await wait("[...document.querySelectorAll('.exercise-row h3')].some(el => el.textContent === 'Numeri con le dita')");
  await evaluate("[...document.querySelectorAll('.exercise-row')].find(row => row.querySelector('h3').textContent === 'Numeri con le dita').querySelector('.exercise-actions button').click()");
  await wait("document.querySelectorAll('.finger-grid img').length === 5 && [...document.querySelectorAll('.finger-grid img')].every(i=>i.naturalWidth === 480)");
  // A protected Back in a trial shows the same toast as an adult help.
  await viewport(1280, 800);
  await evaluate("document.documentElement.dataset.nav = 'dock'; document.documentElement.dataset.dock = 'bottom'");
  await evaluate("history.back()");
  await wait("document.querySelector('.toast-in-session')");
  assert.ok(await evaluate("document.querySelector('.toast-in-session').getBoundingClientRect().height < 90"));
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.sidebar')).display"), "none");
  await evaluate("document.documentElement.dataset.nav = 'sidebar'; document.documentElement.dataset.dock = 'top'");
  await checkHandLayout(5);
  // The last layout uses Giocoso. Compare the same hand on its pastel card and on white.
  const cardSelector = ".finger-grid .answer-card:first-child";
  const palm = await evaluate(`(() => {
    const box = document.querySelector('${cardSelector} img').getBoundingClientRect();
    return { x: Math.floor(box.left + box.width / 2) - 16, y: Math.floor(box.top + box.height / 2) - 16,
      width: 32, height: 32, scale: 1 };
  })()`);
  const samplePalm = async () => (await send("Page.captureScreenshot", { format: "png", clip: palm })).data;
  const pastelSample = await samplePalm();
  await evaluate(`document.querySelector('${cardSelector}').style.backgroundColor = "white"`);
  await wait(`getComputedStyle(document.querySelector('${cardSelector}')).backgroundColor === 'rgb(255, 255, 255)'`);
  assert.ok(await samplePalm() === pastelSample, "Il colore della carta non deve alterare il palmo");
  await evaluate(`document.querySelector('${cardSelector}').style.removeProperty("background-color")`);
  const gestures = await evaluate("[...document.querySelectorAll('.finger-grid button')].map(el => el.getAttribute('aria-label'))");
  assert.equal(new Set(gestures).size, 5);
  assert.ok(gestures.every(label => /pollice|mignolo|mano aperta/i.test(label)));
  const fingerId = "fingers:" + await evaluate("document.querySelector('.finger-prompt strong').textContent");
  await evaluate(`[...document.querySelectorAll('.finger-grid button')].find(el => el.dataset.answerId !== "${fingerId}").click()`);
  await wait("document.querySelector('.wrong-mark')");
  await evaluate(`document.querySelector('[data-answer-id="${fingerId}"]').click()`);
  await wait("document.querySelector('.correct-mark')");
  await button("Chiudi");
  console.log("PASS Numeri con le dita: cinque carte in tre temi, feedback di errore e risposta corretta.");
  // Finishing or closing a shared preview must not reopen it from the remembered link.
  // Here an adult is signed in, so the app returns to the profile choice; visitors see
  // the "Anteprima completata" screen with "Ricomincia" instead.
  const previewUrl = `${origin}/?preview=dddddddd-dddd-4ddd-8ddd-dddddddddddd`;
  const previewStaysClosed = async message => {
    await wait("!location.search.includes('preview=') && !document.querySelector('.public-preview-shell')");
    await delay(2500);
    assert.ok(await evaluate("!document.querySelector('.public-preview-shell') && !location.search.includes('preview=')"), message);
  };
  await send("Page.navigate", { url: previewUrl });
  await wait("document.querySelector('.public-preview-shell .answer-card[aria-label*=\"cane\" i]')");
  await evaluate("document.querySelector('.answer-card[aria-label*=\"cane\" i]').click()");
  await previewStaysClosed("the finished preview does not restart");
  await send("Page.navigate", { url: previewUrl });
  await wait("document.querySelector('.public-preview-shell .answer-card')");
  await evaluate("[...document.querySelectorAll('.public-preview-shell button')].find(b => b.textContent.trim() === 'Chiudi').click()");
  await previewStaysClosed("closing the preview does not restart it");
  // A shared hand exercise has an empty vocabulary. Observe the speech request at the APK bridge.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.handSpeech = [];
    window.LetturaGlobaleAndroid = { stop() {}, speak(text) { window.handSpeech.push(text); } };
  ` });
  const beforeAttempts = state.attempts.length;
  for (const speak of [true, false]) {
    handPreviewFixture.exercises[0].autoPronounce = speak;
    handPreviewFixture.exercises[0].distractorCount = speak ? 1 : 2;
    await send("Page.navigate", { url: `${origin}/?preview=${handToken}` });
    await wait(`document.querySelectorAll('.public-preview-shell .finger-grid button').length === ${speak ? 2 : 3}`);
    if (!speak) await checkHandLayout(3);
    const digit = await evaluate("document.querySelector('.finger-prompt strong').textContent");
    const spoken = ["uno", "due", "tre", "quattro", "cinque"][Number(digit) - 1];
    if (speak) await wait(`window.handSpeech.includes(${JSON.stringify(spoken)})`);
    else {
      await delay(300);
      assert.deepEqual(await evaluate("window.handSpeech"), []);
    }
    await evaluate(`document.querySelector('[data-answer-id="fingers:${digit}"]').click()`);
    await previewStaysClosed("la prova pubblica termina");
  }
  assert.equal(state.attempts.length, beforeAttempts);
  const cached = await send("Runtime.evaluate", { expression: `Promise.all([1,2,3,4,5].map(async n =>
    (await caches.match('/images/fingers/v1/mano-' + n + '.webp'))?.headers.get('Content-Type')))`, awaitPromise: true, returnByValue: true });
  assert.deepEqual(cached.result.value, Array(5).fill("image/webp"));
  console.log("PASS Mani condivise: voce iniziale attiva o silenziosa, cinque immagini in cache e nessun tentativo registrato.");
  console.log("PASS Anteprima condivisa: a fine esercizio o con Chiudi l'anteprima non riparte da sola.");
} finally {
  socket.close();
}

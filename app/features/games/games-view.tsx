"use client";

import { ArrowLeft, Check, Music2, Paintbrush, PaintBucket, Pencil, Play, Trash2, Undo2, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { COLORING_HEIGHT, COLORING_WIDTH, coloringPages, type ColoringPage } from "../../domain/coloring-pages";
import type { TracingSet } from "../../domain/tracing-glyphs";
import type { ColoringArea, ColoringTexture } from "../../domain/coloring-drawings";
import { textureSwatches } from "./coloring-textures";
import type { ColoringPreviews, ColoringStorage } from "./coloring-storage";
import type { PuzzleImage } from "../../domain/puzzle-library";
import type { RewardMusicPlayer } from "../../domain/reward-soundtrack";
import type { LibraryItem } from "../../shared/types";
import { PageHeader } from "../../shared/ui/headings";
import { BalloonGame, BalloonThumbnail } from "./balloon-game";
import { ColoringCanvas, coloringFrame, type ColoringPoint, type ColoringTool } from "./coloring-canvas";
import { startGameMusic } from "./game-music";
import { landscapePoint, mountLandscapeDialog } from "./landscape-dialog";
import { PuzzleGame, PuzzleThumbnail, type PuzzleSelection } from "./puzzle-game";
import { PuzzleGallery } from "./puzzle-gallery";
import { TracingGame, TracingPicker, TracingThumbnail } from "./tracing-game";
import "./games-view.css";
import { useKeepDialogOpen } from "./use-keep-dialog-open";

const tools = [
  { id: "brush", label: "Pennello", icon: Paintbrush },
  { id: "crayon", label: "Pastello", icon: Pencil },
  { id: "fill", label: "Secchio", icon: PaintBucket },
] as const;

const colors = [
  ["Rosso", "#e84252"], ["Arancione", "#f58a26"], ["Giallo", "#f8d245"],
  ["Verde chiaro", "#8ec850"], ["Verde", "#2b9b58"], ["Turchese", "#28b9b7"],
  ["Azzurro", "#59a8f5"], ["Blu", "#3558c7"], ["Viola", "#8656cb"],
  ["Rosa", "#f871ad"], ["Lilla", "#c5a7fa"], ["Beige", "#e8bc92"],
  ["Marrone", "#875237"], ["Grigio", "#9697a3"], ["Nero", "#272633"],
  ["Bianco", "#ffffff"],
] as const;

/** A palette value is a hex colour or `texture:<name>`; textures carry a fixed base colour. */
function paintFor(value: string): { color: string; texture?: ColoringTexture } {
  const texture = textureSwatches.find((item) => `texture:${item.id}` === value);
  return texture ? { color: texture.base, texture: texture.id } : { color: value };
}

const games = [
  { id: "coloring", title: "Colorare", thumbnail: <DrawingThumbnail page={coloringPages[0]} /> },
  { id: "balloons", title: "Palloncini", thumbnail: <BalloonThumbnail /> },
  { id: "puzzle", title: "Puzzle a incastro", thumbnail: <PuzzleThumbnail /> },
  { id: "tracing", title: "Ripassa lettere e numeri", thumbnail: <TracingThumbnail /> },
] as const;
type Game = (typeof games)[number];
type ActiveGame = { id: "coloring"; page: ColoringPage; painting: ColoringCanvas } |
  { id: "balloons" } | { id: "puzzle"; selection: PuzzleSelection } | { id: "tracing"; set: TracingSet; requireOrder: boolean };

export function GamesView({ library, puzzleImages, soundVolume, coloringStorage, tracingOrderRequired, onTracingOrderChange, notify, onPlayingChange }: {
  library: LibraryItem[];
  puzzleImages: PuzzleImage[];
  soundVolume: number;
  coloringStorage: ColoringStorage | null;
  tracingOrderRequired: boolean;
  onTracingOrderChange: (required: boolean) => void;
  notify: (message: string) => void;
  onPlayingChange: (playing: boolean) => void;
}) {
  const [selectedGame, setSelectedGame] = useState<Game | null>(null);
  const [game, setGame] = useState<ActiveGame | null>(null);
  // Stable: the tracing game closes itself through it at the end of a set.
  const closeGame = useCallback(() => setGame(null), []);
  const [musicEnabled, setMusicEnabled] = useState(true);
  const [openingDrawing, setOpeningDrawing] = useState(false);
  const [previews, setPreviews] = useState<{ storage: ColoringStorage; drawings: ColoringPreviews }>();
  const viewingColoringGallery = selectedGame?.id === "coloring" && game === null;
  useEffect(() => {
    if (!viewingColoringGallery || !coloringStorage) return;
    let refresh: AbortController | undefined;
    function updateGallery() {
      if (!coloringStorage) return;
      refresh?.abort();
      refresh = new AbortController();
      void coloringStorage.loadGallery(refresh.signal, drawings => setPreviews({ storage: coloringStorage, drawings }));
    }
    updateGallery();
    window.addEventListener("online", updateGallery);
    return () => {
      refresh?.abort();
      window.removeEventListener("online", updateGallery);
    };
  }, [coloringStorage, viewingColoringGallery]);
  const previewDrawings = previews?.storage === coloringStorage ? previews?.drawings : undefined;
  const drawingRequest = useRef(0);
  useEffect(() => () => { drawingRequest.current++; }, []);
  const saveDrawing = useCallback((id: string, areas: ColoringArea[]) => {
    const result = coloringStorage?.save(id, areas);
    if (!result?.kept) notify("Copia sul dispositivo non disponibile per questo disegno.");
    else if (result.tooLarge) notify("Disegno salvato sul dispositivo. È troppo grande per il cloud.");
  }, [coloringStorage, notify]);
  const playing = game !== null;
  useLayoutEffect(() => {
    if (!playing) return;
    onPlayingChange(true);
    return () => onPlayingChange(false);
  }, [onPlayingChange, playing]);

  async function openDrawing(page: ColoringPage) {
    const request = ++drawingRequest.current;
    setOpeningDrawing(true);
    try {
      const areas = await coloringStorage?.load(page) ?? [];
      if (drawingRequest.current === request) setGame({ id: "coloring", page, painting: new ColoringCanvas(page, areas) });
    } catch {
      if (drawingRequest.current === request) notify("Impossibile aprire il disegno. Riprova.");
    } finally {
      if (drawingRequest.current === request) setOpeningDrawing(false);
    }
  }

  function closeColoringGallery() {
    drawingRequest.current++;
    setOpeningDrawing(false);
    setSelectedGame(null);
  }

  return (
    <div className="page games-page">
      <PageHeader eyebrow="TEMPO LIBERO" title={selectedGame?.title ?? "Giochi"} description={selectedGame ? undefined : "Giochi liberi da fare insieme, separati da esercizi e progressi."} />
      {selectedGame && (
        <button className="ghost-button game-picker-back" type="button" onClick={closeColoringGallery}>
          <ArrowLeft size={18} aria-hidden="true" /><span>Torna ai giochi</span>
        </button>
      )}
      {selectedGame === null && (
        <div className="game-picker">
          {games.map(entry => (
            <button className="coloring-card" key={entry.id} type="button" onClick={() => setSelectedGame(entry)}>
              {entry.thumbnail}
              <span>{entry.title}</span>
            </button>
          ))}
        </div>
      )}
      {selectedGame?.id === "coloring" && (
        <section className="coloring-gallery" aria-label="Scegli un disegno" aria-busy={openingDrawing}>
          {openingDrawing && <p className="coloring-loading" role="status">Caricamento disegno…</p>}
          {coloringPages.map(page => (
            <button className="coloring-card" key={page.id} type="button" disabled={openingDrawing} onClick={() => void openDrawing(page)}>
              <DrawingThumbnail page={page} areas={previewDrawings?.[page.id]} />
              <span>{page.title}</span>
            </button>
          ))}
        </section>
      )}
      {selectedGame?.id === "balloons" && (
        <section className="panel balloon-game-setup">
          <BalloonThumbnail />
          <p>Tocca i palloncini mentre salgono per farli scoppiare.</p>
          <button className="primary-button" type="button" onClick={() => setGame({ id: "balloons" })}>
            <Play size={18} aria-hidden="true" /> Inizia
          </button>
        </section>
      )}
      {game?.id === "balloons" && <BalloonGame soundVolume={soundVolume} onClose={() => setGame(null)} />}
      {selectedGame?.id === "puzzle" && <PuzzleGallery library={library} puzzleImages={puzzleImages} onStart={selection => setGame({ id: "puzzle", selection })} />}
      {game?.id === "puzzle" && <PuzzleGame selection={game.selection} soundVolume={soundVolume} onClose={() => setGame(null)} />}
      {selectedGame?.id === "tracing" && <TracingPicker requireOrder={tracingOrderRequired} onOrderChange={onTracingOrderChange} onStart={set => setGame({ id: "tracing", set, requireOrder: tracingOrderRequired })} />}
      {game?.id === "tracing" && <TracingGame key={game.set} set={game.set} requireOrder={game.requireOrder} soundVolume={soundVolume} onClose={closeGame} />}
      {game?.id === "coloring" && (
        <ColoringGame
          page={game.page}
          painting={game.painting}
          soundVolume={soundVolume}
          musicEnabled={musicEnabled}
          onToggleMusic={() => setMusicEnabled(current => !current)}
          onSave={saveDrawing}
          onClose={() => {
            coloringStorage?.flush();
            setGame(null);
          }}
        />
      )}
    </div>
  );
}

function DrawingThumbnail({ page, areas }: { page: ColoringPage; areas?: ColoringArea[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const thumbnail = new ColoringCanvas(page, areas);
    thumbnail.render(context);
    thumbnail.releaseCaches();
  }, [page, areas]);

  return (
    <div className="coloring-card-art" style={{ backgroundColor: page.background }}>
      <canvas ref={canvas} width={COLORING_WIDTH / 3} height={COLORING_HEIGHT / 3} aria-hidden="true" />
    </div>
  );
}

type Stroke = {
  pointerId: number;
  area: number;
  point: ColoringPoint;
  tool: "brush" | "crayon";
  color: string;
  texture?: ColoringTexture;
};

function pointOnDrawing(event: PointerEvent<HTMLCanvasElement>, rotated: boolean, frame: ReturnType<typeof coloringFrame>): ColoringPoint {
  const { x, y } = landscapePoint(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY, rotated);
  return { x: frame.left + x * (frame.right - frame.left), y: frame.top + y * (frame.bottom - frame.top) };
}

function ColoringGame({ page, painting, soundVolume, musicEnabled, onToggleMusic, onSave, onClose }: {
  page: ColoringPage;
  painting: ColoringCanvas;
  soundVolume: number;
  musicEnabled: boolean;
  onToggleMusic: () => void;
  onSave: (id: string, areas: ColoringArea[]) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useKeepDialogOpen(dialog);
  const stroke = useRef<Stroke | null>(null);
  const paletteDrag = useRef<{ pointerId: number; startX: number; scrollTop: number } | null>(null);
  const [previousDrawing, setPreviousDrawing] = useState<ColoringArea[] | null>(null);
  const [panel, setPanel] = useState<"colors" | "tools" | null>(null);
  const colorButton = useRef<HTMLButtonElement>(null);
  const toolButton = useRef<HTMLButtonElement>(null);
  const music = useRef<RewardMusicPlayer | null>(null);
  const rotated = useRef(false);
  const [tool, setTool] = useState<ColoringTool>("brush");
  const [color, setColor] = useState<string>(colors[0][1]);

  useEffect(() => {
    const player = startGameMusic(0);
    music.current = player;
    return () => {
      player.stop();
      music.current = null;
    };
  }, []);

  useEffect(() => {
    music.current?.setVolume(musicEnabled ? soundVolume * 0.55 : 0);
  }, [musicEnabled, soundVolume]);

  const finishStroke = useCallback(() => {
    const current = stroke.current;
    if (!current) return;
    stroke.current = null;
    const surface = canvas.current;
    if (surface?.hasPointerCapture(current.pointerId)) surface.releasePointerCapture(current.pointerId);
    onSave(page.id, painting.snapshot());
  }, [onSave, page.id, painting]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;

    const unmount = mountLandscapeDialog(element, finishStroke, value => { rotated.current = value; });
    window.addEventListener("pagehide", finishStroke);
    return () => {
      window.removeEventListener("pagehide", finishStroke);
      finishStroke();
      unmount();
    };
  }, [finishStroke]);

  useEffect(() => {
    const surface = canvas.current;
    const context = surface?.getContext("2d");
    if (!surface || !context) return;

    function fitCanvas() {
      if (!surface || !context || !surface.clientWidth || !surface.clientHeight) return;
      const density = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(surface.clientWidth * density);
      const height = Math.round(surface.clientHeight * density);
      if (surface.width !== width) surface.width = width;
      if (surface.height !== height) surface.height = height;
      painting.render(context);
    }

    const observer = new ResizeObserver(fitCanvas);
    observer.observe(surface);
    fitCanvas();
    return () => {
      observer.disconnect();
      // Keep the vectors for the next visit but free the device-resolution caches.
      painting.releaseCaches();
    };
  }, [painting]);

  // Lava and glitter move slowly while the game is visible; "reduce motion" keeps them still.
  useEffect(() => {
    const surface = canvas.current;
    const context = surface?.getContext("2d");
    if (!surface || !context) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (still?.matches || document.visibilityState !== "visible" || now - last < 33 || !painting.hasAnimation()) return;
      last = now;
      painting.time = now / 1000;
      painting.render(context);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); painting.time = 0; };
  }, [painting]);

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 || stroke.current) return;
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    const frame = coloringFrame(context.canvas.width, context.canvas.height);
    const point = pointOnDrawing(event, rotated.current, frame);
    const area = painting.areaAt(context, point);

    const paint = paintFor(color);
    if (tool === "fill" && painting.hasUniformFill(area, paint.color, paint.texture)) return;
    setPreviousDrawing(painting.snapshot());
    if (tool === "fill") {
      painting.fill(area, paint.color, paint.texture);
      onSave(page.id, painting.snapshot());
    } else {
      event.currentTarget.setPointerCapture(event.pointerId);
      stroke.current = { pointerId: event.pointerId, area, point, tool, color: paint.color, texture: paint.texture };
      painting.stroke(area, point, point, paint.color, tool, frame, paint.texture);
    }
    painting.render(context);
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const current = stroke.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    const frame = coloringFrame(context.canvas.width, context.canvas.height);
    const point = pointOnDrawing(event, rotated.current, frame);
    painting.stroke(current.area, current.point, point, current.color, current.tool, frame, current.texture);
    current.point = point;
    painting.render(context);
  }

  function stop(event: PointerEvent<HTMLCanvasElement>) {
    if (stroke.current?.pointerId === event.pointerId) finishStroke();
  }

  function resetDrawing() {
    const current = stroke.current;
    stroke.current = null;
    const surface = canvas.current;
    if (current && surface?.hasPointerCapture(current.pointerId)) surface.releasePointerCapture(current.pointerId);
    const beforeReset = painting.snapshot();
    if (beforeReset.length === 0) return;
    setPreviousDrawing(beforeReset);
    painting.clear();
    const context = surface?.getContext("2d");
    if (context) painting.render(context);
    onSave(page.id, []);
  }

  function startPaletteDrag(event: PointerEvent<HTMLDivElement>) {
    if (!rotated.current || event.pointerType !== "touch" || !event.isPrimary) return;
    paletteDrag.current = { pointerId: event.pointerId, startX: event.clientX, scrollTop: event.currentTarget.scrollTop };
  }

  function movePaletteDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = paletteDrag.current;
    if (!drag || drag.pointerId !== event.pointerId || !rotated.current) return;
    const palette = event.currentTarget;
    const movement = (event.clientX - drag.startX) * palette.offsetHeight / palette.getBoundingClientRect().width;
    if (!palette.hasPointerCapture(drag.pointerId)) {
      if (Math.abs(movement) < 8) return;
      palette.setPointerCapture(drag.pointerId);
    }
    // The palette's local vertical axis maps to the viewport's horizontal axis.
    palette.scrollTop = drag.scrollTop + movement;
  }

  function endPaletteDrag(event: PointerEvent<HTMLDivElement>) {
    if (paletteDrag.current?.pointerId === event.pointerId) paletteDrag.current = null;
  }

  function undoDrawing() {
    if (!previousDrawing || stroke.current) return;
    painting.restore(previousDrawing);
    const context = canvas.current?.getContext("2d");
    if (context) painting.render(context);
    onSave(page.id, previousDrawing);
    setPreviousDrawing(null);
  }

  function closePanel() {
    (panel === "colors" ? colorButton : toolButton).current?.focus({ preventScroll: true });
    setPanel(null);
  }

  const selectedTool = tools.find(item => item.id === tool) ?? tools[0];
  const ActiveTool = selectedTool.icon;
  const activePaint = paintFor(color);
  const activeSwatch = colors.find(([, value]) => value === color)?.[0]
    ?? textureSwatches.find(item => item.id === activePaint.texture)?.label;
  return (
    <dialog ref={dialog} className="coloring-dialog" aria-label="Colorare" onClick={() => music.current?.retry()} onCancel={event => { event.preventDefault(); if (panel) closePanel(); }}>
      <div className="coloring-workspace">
        <div className="coloring-board">
          <canvas
            ref={canvas}
            width={COLORING_WIDTH}
            height={COLORING_HEIGHT}
            aria-label={`Disegno da colorare: ${page.title}`}
            onPointerDown={start}
            onPointerMove={move}
            onPointerUp={stop}
            onPointerCancel={stop}
            onLostPointerCapture={stop}
            onContextMenu={event => event.preventDefault()}
          />
        </div>
        {panel && <div className="coloring-dismiss" aria-hidden="true" onPointerDown={event => event.preventDefault()} onClick={closePanel} />}
        <aside className="coloring-controls" aria-label="Materiale per colorare">
          <div className="coloring-header-actions">
            <button
              type="button"
              className="coloring-music-button"
              onClick={onToggleMusic}
              aria-pressed={musicEnabled && soundVolume > 0}
              aria-label="Musica di sottofondo"
              title={soundVolume > 0 ? "Musica di sottofondo" : "Audio generale disattivato"}
              disabled={soundVolume <= 0}
            >
              {musicEnabled && soundVolume > 0 ? <Music2 size={21} aria-hidden="true" /> : <VolumeX size={21} aria-hidden="true" />}
            </button>
            <button type="button" aria-label="Esci" title="Esci" onClick={() => { finishStroke(); onClose(); }}><X size={20} aria-hidden="true" /></button>
          </div>
          <div className="coloring-edit-actions">
            <button type="button" aria-label="Annulla ultima modifica" title="Annulla ultima modifica" disabled={!previousDrawing} onClick={undoDrawing}><Undo2 aria-hidden="true" /></button>
            <button type="button" className="coloring-reset" aria-label="Azzera disegno" title="Azzera disegno" onClick={resetDrawing}><Trash2 aria-hidden="true" /></button>
          </div>
          <div className="coloring-material-actions">
            <button type="button" ref={toolButton} aria-label="Scegli strumento" title={selectedTool.label} aria-describedby="coloring-current-tool" aria-expanded={panel === "tools"} onClick={() => setPanel(panel === "tools" ? null : "tools")}><ActiveTool aria-hidden="true" /><span className="visually-hidden" id="coloring-current-tool">{selectedTool.label}</span></button>
            <button type="button" ref={colorButton} aria-label="Scegli colore" title={activeSwatch} aria-describedby="coloring-current-color" aria-expanded={panel === "colors"} onClick={() => setPanel(panel === "colors" ? null : "colors")}>
              <span className="visually-hidden" id="coloring-current-color">{activeSwatch}</span>
              <span className={`coloring-swatch ${activePaint.texture ? "coloring-texture texture-" + activePaint.texture : ""}`} style={{ backgroundColor: activePaint.color }} />
            </button>
          </div>
          {panel === "tools" && <div role="group" aria-label="Strumenti" className="coloring-tools coloring-picker">
            {tools.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" data-tool={id} aria-label={label} title={label} aria-pressed={tool === id} onClick={() => { setTool(id); closePanel(); }}>
                <Icon size={30} strokeWidth={2.2} aria-hidden="true" />
              </button>
            ))}
          </div>}
          {panel === "colors" && <div role="group" aria-label="Colori" className="coloring-colors coloring-picker"
            onPointerDown={startPaletteDrag} onPointerMove={movePaletteDrag}
            onPointerUp={endPaletteDrag} onPointerCancel={endPaletteDrag}>
            {colors.map(([label, value]) => (
              <button key={value} type="button" aria-label={label} title={label} aria-pressed={color === value} onClick={() => { setColor(value); closePanel(); }}>
                <span className="coloring-swatch" style={{ backgroundColor: value }} aria-hidden="true">
                  {color === value && <Check size={20} strokeWidth={3} aria-hidden="true" />}
                </span>
              </button>
            ))}
            {textureSwatches.map(({ id, label }) => (
              <button key={id} type="button" aria-label={label} title={label} aria-pressed={color === `texture:${id}`} onClick={() => { setColor(`texture:${id}`); closePanel(); }}>
                <span className={`coloring-swatch coloring-texture texture-${id}`} aria-hidden="true">
                  {color === `texture:${id}` && <Check size={20} strokeWidth={3} aria-hidden="true" />}
                </span>
              </button>
            ))}
          </div>}
        </aside>
      </div>
    </dialog>
  );
}

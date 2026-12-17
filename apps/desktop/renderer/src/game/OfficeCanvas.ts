import "pixi.js/unsafe-eval";
import { Application, Container, type FederatedPointerEvent } from "pixi.js";
import { budgetLevel, EMPTY_RACK, type CharacterView, type EngineState, type OfficeEnvironment } from "@agent-office/core";
import { TILE_SIZE, type Agent, type AgentWorkload, type Bounds, type Office, type Point } from "@agent-office/shared";
import type { SpriteAtlas } from "./assets/atlas";
import { bugAt } from "./creatures";
import type { Link } from "./links";
import { OfficeScene } from "./scenes/OfficeScene";
import { SignalsLayer } from "./SignalsLayer";

export type OfficeCanvasOptions = {
  atlas: SpriteAtlas;
  /** Called when the user clicks a character, or the floor (null). `additive` is a Shift/Ctrl click. */
  onSelectAgent(agentId: string | null, additive: boolean): void;
  interact(target: {kind: "agent"; agentId: string} | {kind: "board" | "budget" | "pipeline" | "rack"} | {kind: "bug"; bugId: string} | {kind: "mail"} | {kind: "briefing"}): void;
  drop(agentId: string, action: "pause" | "resume", loungeId?: string): void;
  /** Called when the user drags a selection box (Shift + drag) around characters. */
  onSelectBox(agentIds: string[]): void;
  /** Called on a right click, with the character under the pointer if there is one. */
  onContext(target: { agentId: string | null; tile: Point; clientX: number; clientY: number }): void;
  /** Advances the simulation by `deltaMs` and returns where every character is now. */
  frame(deltaMs: number): readonly CharacterView[];
  /** Runtime interactions to draw this frame. */
  links(): readonly Link[];
  /** Receives the pointer gestures of build mode, in tile coordinates. */
  build: BuildHandler;
};

export type BuildHandler = {
  /** A press on a tile. Returns true when build mode takes the gesture, false to let the camera pan. */
  down(tile: Point): boolean;
  move(tile: Point): void;
  up(tile: Point, cancelled: boolean): void;
  /** The pointer moved over a tile without a button pressed. */
  hover(tile: Point): void;
};


export type OfficeCanvasStats = { rooms: number; furniture: number; characters: number; zoom: number; fps: number };

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 6;
const DRAG_THRESHOLD = 4;
const MAX_FRAME_MS = 100;

/**
 * The PixiJS game view: owns the renderer, the camera (pan and zoom) and the current scene.
 * It is driven only through its setters and the `frame` callback; nothing outside touches
 * Pixi objects.
 */
export class OfficeCanvas {
  private readonly app = new Application();
  private readonly world = new Container();
  private scene: OfficeScene | null = null;
  private agents: readonly Agent[] = [];
  private selected: ReadonlySet<string> = new Set();
  private box: { pointerId: number; startX: number; startY: number } | null = null;
  private rightInset = 0;
  private environment: OfficeEnvironment | null = null;
  private workloads: ReadonlyMap<string, AgentWorkload> = new Map();
  private showWorkload = true;
  private showLinks = true;
  private showHierarchy = false;
  private sceneSize = "";
  private drag: { pointerId: number; x: number; y: number; moved: boolean } | null = null;
  private suppressTap = false;
  private grabbed: string | null = null;
  private coffeeTitle = "";
  private buildMode = false;
  /** Pointer id of the gesture build mode is handling. */
  private buildDrag: number | null = null;
  private readonly disposers: Array<() => void> = [];

  private constructor(private readonly options: OfficeCanvasOptions) {}

  static async create(host: HTMLElement, options: OfficeCanvasOptions): Promise<OfficeCanvas> {
    const canvas = new OfficeCanvas(options);
    await canvas.app.init({
      resizeTo: host,
      background: "#23202e",
      antialias: false,
      roundPixels: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });
    host.appendChild(canvas.app.canvas);
    canvas.attach();
    return canvas;
  }

  /** Shows a layout. The static scene is rebuilt; characters carry over. */
  setOffice(office: Office | null): void {
    if (office === (this.scene?.office ?? null)) return;
    this.scene?.destroy({ children: true });
    this.scene = null;
    if (!office || office.rooms.length === 0) {
      this.sceneSize = "";
      return;
    }

    this.scene = new OfficeScene(office, this.options.atlas);
    this.world.addChild(this.scene);
    this.scene.syncAgents(this.agents, this.selected);
    this.scene.applyWorkloads(this.workloads, this.showWorkload);
    this.applyEnvironment();

    // Keep the user's camera unless the office itself changed size.
    const size = `${office.width}x${office.height}`;
    if (size !== this.sceneSize) {
      this.sceneSize = size;
      this.fit();
    }
  }

  setAgents(agents: readonly Agent[]): void {
    if (agents === this.agents) return;
    this.agents = agents;
    this.scene?.syncAgents(agents, this.selected);
    this.scene?.applyWorkloads(this.workloads, this.showWorkload);
    this.applyEnvironment();
  }

  /** Shows the time of day, weather and activity the office is in. */
  setEnvironment(environment: OfficeEnvironment | null): void {
    if (environment === this.environment) return;
    this.environment = environment;
    this.applyEnvironment();
  }

  private applyEnvironment(): void {
    if (!this.scene || !this.environment) return;
    const working = new Set(this.agents.filter((agent) => agent.status === "working").map((agent) => agent.id));
    this.scene.environment.apply(this.environment, working);
  }

  setWorkloads(workloads: ReadonlyMap<string, AgentWorkload>, show: boolean): void {
    if (workloads === this.workloads && show === this.showWorkload) return;
    this.workloads = workloads;
    this.showWorkload = show;
    this.scene?.applyWorkloads(workloads, show);
  }

  setSelected(agentIds: readonly string[]): void {
    if (agentIds.length === this.selected.size && agentIds.every((id) => this.selected.has(id))) return;
    this.selected = new Set(agentIds);
    for (const [id, sprite] of this.scene?.characters ?? []) sprite.setSelected(this.selected.has(id));
  }

  setSignals(
    state: Pick<EngineState, "signals" | "usage" | "settings" | "worktrees" | "locks" | "pipeline" | "interior"> & Partial<Pick<EngineState, "bugs" | "rack">>,
    budget?: number, unreadMail = 0,
  ): void {
    if (!this.scene) return;
    const effects = this.scene.signalLayer;
    effects.signals = state.signals;
    effects.locks = state.locks;
    effects.pipeline = state.pipeline;
    effects.interior = state.interior;
    effects.bugs = state.bugs ?? [];
    effects.rack = state.rack ?? EMPTY_RACK;
    effects.unreadMail = unreadMail;
    effects.conflicts = new Set(state.worktrees.filter((t) => t.conflict).map((t) => t.branch.slice(0, 80)));
    effects.budget = budgetLevel(state.usage.cost, budget ?? state.settings.dailyBudgetUsd);
    this.coffeeTitle = `Today: ${state.usage.tokens ?? "?"} tokens · $${state.usage.cost?.toFixed(3) ?? "?"} · ${effects.budget}`;
  }

  /** Whether today's report is waiting at the time clock by the entrance. */
  setBriefingReady(ready: boolean): void {
    if (this.scene) this.scene.signalLayer.briefingReady = ready;
  }

  /** In build mode pointer gestures edit the layout; the camera still pans from empty floor. */
  setBuildMode(buildMode: boolean): void {
    if (buildMode === this.buildMode) return;
    this.buildMode = buildMode;
    this.buildDrag = null;
    this.scene?.drawGhost(null, true);
  }

  /** Shows a tile rectangle as a placement preview; null hides it. */
  showGhost(bounds: Bounds | null, valid: boolean): void {
    this.scene?.drawGhost(bounds, valid);
  }

  /** Where a room is on screen, in CSS pixels relative to the viewport. */
  roomRect(roomId: string): { x: number; y: number; width: number; height: number } | null {
    const room = this.scene?.office.rooms.find((candidate) => candidate.id === roomId);
    if (!room) return null;
    const view = this.app.canvas.getBoundingClientRect();
    const scale = this.world.scale.x * TILE_SIZE;
    return {
      x: view.left + this.world.x + room.bounds.x * scale,
      y: view.top + this.world.y + room.bounds.y * scale,
      width: room.bounds.width * scale,
      height: room.bounds.height * scale,
    };
  }

  /** The visible character under a point of the window, for something dropped on the office from outside the canvas. */
  agentAtClient(clientX: number, clientY: number): string | null {
    const point = this.worldPoint({ clientX, clientY });
    let found: string | null = null;
    let front = Number.NEGATIVE_INFINITY;
    for (const [agentId, sprite] of this.scene?.characters ?? []) {
      // A little wider than the sprite: a drop is less precise than a click. The character in front wins.
      if (!sprite.visible || Math.abs(point.x - sprite.x) > 10 || point.y > sprite.y + 2 || point.y < sprite.y - 26 || sprite.y <= front) continue;
      front = sprite.y;
      found = agentId;
    }
    return found;
  }

  setOverlay(options: { links: boolean; hierarchy: boolean }): void {
    this.showLinks = options.links;
    this.showHierarchy = options.hierarchy;
  }

  /** Width in CSS pixels covered by UI on the right; the camera centers on what remains. */
  setRightInset(pixels: number): void {
    if (pixels === this.rightInset) return;
    this.rightInset = pixels;
    this.fit();
  }

  fit(): void {
    if (!this.scene) return;
    const viewWidth = Math.max(200, this.app.screen.width - this.rightInset);
    const viewHeight = this.app.screen.height;
    const exact = Math.min(viewWidth / this.scene.pixelWidth, viewHeight / this.scene.pixelHeight) * 0.94;
    // Quarter steps keep the pixel art crisp.
    const zoom = Math.min(4, Math.max(MIN_ZOOM, Math.floor(exact * 4) / 4));
    this.world.scale.set(zoom);
    this.world.position.set(
      Math.round((viewWidth - this.scene.pixelWidth * zoom) / 2),
      Math.round((viewHeight - this.scene.pixelHeight * zoom) / 2),
    );
  }

  zoomBy(factor: number): void {
    const viewWidth = Math.max(200, this.app.screen.width - this.rightInset);
    this.zoomAt(factor, viewWidth / 2, this.app.screen.height / 2);
  }

  getStats(): OfficeCanvasStats {
    return {
      rooms: this.scene?.office.rooms.length ?? 0,
      furniture: this.scene?.office.furniture.length ?? 0,
      characters: this.scene?.characters.size ?? 0,
      zoom: this.world.scale.x,
      fps: Math.round(this.app.ticker.FPS),
    };
  }

  destroy(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.app.destroy({ removeView: true }, { children: true });
    this.options.atlas.destroy();
  }

  private zoomAt(factor: number, screenX: number, screenY: number): void {
    const current = this.world.scale.x;
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current * factor));
    if (next === current) return;
    const worldX = (screenX - this.world.x) / current;
    const worldY = (screenY - this.world.y) / current;
    this.world.scale.set(next);
    this.world.position.set(Math.round(screenX - worldX * next), Math.round(screenY - worldY * next));
  }

  private tileAt(event: PointerEvent): Point {
    const view = this.app.canvas.getBoundingClientRect();
    const scale = this.world.scale.x * TILE_SIZE;
    return {
      x: Math.floor((event.clientX - view.left - this.world.x) / scale),
      y: Math.floor((event.clientY - view.top - this.world.y) / scale),
    };
  }

  private worldPoint(event: { clientX: number; clientY: number }): Point {
    const view = this.app.canvas.getBoundingClientRect();
    return {
      x: (event.clientX - view.left - this.world.x) / this.world.scale.x,
      y: (event.clientY - view.top - this.world.y) / this.world.scale.x,
    };
  }

  private agentAt(event: FederatedPointerEvent): string | null {
    let target: Container | null = event.target as Container | null;
    while (target && !("agentId" in target)) target = target.parent;
    return target ? String((target as Container & { agentId: string }).agentId) : null;
  }

  private attach(): void {
    const { app, world } = this;
    app.stage.addChild(world);
    app.stage.eventMode = "static";
    app.stage.hitArea = app.screen;

    const itemAt = (p: Point) => this.scene?.office.furniture.find((f) =>
      p.x >= f.x && p.x < f.x + f.width && p.y >= f.y && p.y < f.y + f.height);
    app.stage.on("pointerdown", (event: FederatedPointerEvent) => {
      this.grabbed = event.button === 0 && !event.shiftKey && !this.buildMode ? this.agentAt(event) : null;
    });
    app.stage.on("pointertap", (event: FederatedPointerEvent) => {
      if (this.suppressTap || this.buildMode || event.button !== 0) return;
      const p = this.worldPoint(event);
      if (this.scene) {
        for (const [agentId, sprite] of this.scene.characters) {
          if (sprite.visible && this.scene.signalLayer.signals[agentId]?.approval &&
            Math.abs(p.x - sprite.x) <= 8 && Math.abs(p.y - sprite.y + 37) <= 8) {
            return this.options.interact({kind: "agent", agentId});
          }
        }
        if (!this.agentAt(event)) {
          const bug = bugAt(p.x, p.y, this.scene.signalLayer.drawnBugs);
          if (bug) return this.options.interact({kind: "bug", bugId: bug.bugId});
          const tile = this.tileAt(event);
          const item = itemAt(tile);
          if (item?.type === "whiteboard") return this.options.interact({kind: "board"});
          if (item?.type === "coffee") return this.options.interact({kind: "budget"});
          if (item?.type === "conveyor") return this.options.interact({kind: "pipeline"});
          const board = SignalsLayer.boardRect(this.scene.office);
          if (item?.type === "server-rack" || (p.x >= board.x && p.x < board.x + board.width && p.y >= board.y && p.y < board.y + board.height)) {
            return this.options.interact({kind: "rack"});
          }
          // The mailbox and the time clock stand by the entrance, in the bottom-left corner of the floor.
          if (tile.x === 1 && tile.y === this.scene.office.height - 1) return this.options.interact({kind: "mail"});
          if (tile.x === 2 && tile.y === this.scene.office.height - 1) return this.options.interact({kind: "briefing"});
          const desk = this.scene.office.desks.find((d) => d.agentId &&
            ((tile.y === d.y && tile.x >= d.x && tile.x < d.x + d.width) ||
            (tile.y === d.y + 1 && tile.x === d.x && this.scene?.signalLayer.signals[d.agentId]?.error)));
          if (desk?.agentId) return this.options.interact({kind: "agent", agentId: desk.agentId});
        }
      }
      this.options.onSelectAgent(this.agentAt(event), event.shiftKey || event.ctrlKey || event.metaKey);
    });
    app.stage.on("rightclick", (event: FederatedPointerEvent) => {
      if (this.buildMode) return;
      this.options.onContext({
        agentId: this.agentAt(event),
        tile: this.tileAt(event),
        clientX: event.clientX,
        clientY: event.clientY,
      });
    });

    const tick = () => {
      // The simulation keeps running without a scene, so characters are in place when one appears.
      const views = this.options.frame(Math.min(app.ticker.deltaMS, MAX_FRAME_MS));
      const now = performance.now();
      this.scene?.applyViews(views, now);
      if (this.grabbed && this.drag?.moved) {
        const point = this.worldPoint({ clientX: this.drag.x, clientY: this.drag.y });
        this.scene?.characters.get(this.grabbed)?.position.set(point.x, point.y + 9);
      }
      this.scene?.environment.update(now, app.ticker.deltaMS);
      this.scene?.drawOverlay(this.showLinks ? this.options.links() : [], this.showHierarchy ? this.agents : null, views, now);
    };
    app.ticker.add(tick);
    this.disposers.push(() => app.ticker.remove(tick));

    const view = app.canvas;
    const listen = <K extends keyof HTMLElementEventMap>(
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
      listenerOptions?: AddEventListenerOptions,
    ) => {
      view.addEventListener(type, handler, listenerOptions);
      this.disposers.push(() => view.removeEventListener(type, handler, listenerOptions));
    };

    listen("contextmenu", (event) => event.preventDefault());
    listen("pointerdown", (event) => {
      this.suppressTap = false;
      if (event.button !== 0) return;
      if (event.shiftKey && !this.buildMode) {
        const start = this.worldPoint(event);
        this.box = { pointerId: event.pointerId, startX: start.x, startY: start.y };
        view.setPointerCapture(event.pointerId);
        return;
      }
      const tile = this.tileAt(event);
      if (this.buildMode && this.options.build.down(tile)) {
        this.buildDrag = event.pointerId;
        this.suppressTap = true;
        view.setPointerCapture(event.pointerId);
        return;
      }
      this.drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    });
    const boxAt = (event: PointerEvent) => {
      const box = this.box;
      if (!box) return null;
      const point = this.worldPoint(event);
      return {
        x: Math.min(box.startX, point.x),
        y: Math.min(box.startY, point.y),
        width: Math.abs(point.x - box.startX),
        height: Math.abs(point.y - box.startY),
      };
    };
    listen("pointermove", (event) => {
      if (!this.drag) view.title = itemAt(this.tileAt(event))?.type === "coffee" ? this.coffeeTitle : "";
      if (this.box?.pointerId === event.pointerId) {
        const box = boxAt(event);
        if (box && box.width + box.height > DRAG_THRESHOLD) {
          this.suppressTap = true;
          this.scene?.drawSelectionBox(box);
        }
        return;
      }
      if (this.buildDrag === event.pointerId) {
        this.options.build.move(this.tileAt(event));
        return;
      }
      if (this.buildMode && !this.drag) this.options.build.hover(this.tileAt(event));
      const drag = this.drag;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      if (!drag.moved) {
        drag.moved = true;
        this.suppressTap = true;
        view.setPointerCapture(event.pointerId);
        view.style.cursor = "grabbing";
      }
      if (!this.grabbed) world.position.set(world.x + dx, world.y + dy);
      drag.x = event.clientX;
      drag.y = event.clientY;
    });
    const endDrag = (event: PointerEvent) => {
      if (this.box?.pointerId === event.pointerId) {
        const box = boxAt(event);
        this.box = null;
        this.scene?.drawSelectionBox(null);
        if (box && this.suppressTap && event.type === "pointerup") this.options.onSelectBox(this.scene?.charactersIn(box) ?? []);
        return;
      }
      if (this.buildDrag === event.pointerId) {
        this.buildDrag = null;
        this.options.build.up(this.tileAt(event), event.type !== "pointerup");
        return;
      }
      if (this.drag?.pointerId !== event.pointerId) return;
      if (this.drag.moved) view.style.cursor = "";
      if (this.drag.moved && this.grabbed && event.type === "pointerup") {
        const tile = this.tileAt(event);
        const item = itemAt(tile);
        const home = this.scene?.office.desks.find((d) => d.agentId === this.grabbed);
        if (item?.type === "sofa" || item?.type === "coffee") this.options.drop(this.grabbed, "pause", item.id);
        else if (home && ((tile.y === home.y && tile.x >= home.x && tile.x < home.x + home.width) ||
          (tile.x === home.seat.x && tile.y === home.seat.y))) this.options.drop(this.grabbed, "resume");
      }
      this.grabbed = null;
      this.drag = null;
    };
    listen("pointerup", endDrag);
    listen("pointercancel", endDrag);
    listen(
      "wheel",
      (event) => {
        event.preventDefault();
        const bounds = view.getBoundingClientRect();
        this.zoomAt(event.deltaY < 0 ? 1.15 : 1 / 1.15, event.clientX - bounds.left, event.clientY - bounds.top);
      },
      { passive: false },
    );
  }
}

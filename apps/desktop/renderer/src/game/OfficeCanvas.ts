import "pixi.js/unsafe-eval";
import { Application, Container, type FederatedPointerEvent } from "pixi.js";
import type { CharacterView } from "@agent-office/core";
import { TILE_SIZE, type Agent, type Office, type Point, type Room } from "@agent-office/shared";
import type { SpriteAtlas } from "./assets/atlas";
import type { Link } from "./links";
import { OfficeScene } from "./scenes/OfficeScene";

export type OfficeCanvasOptions = {
  atlas: SpriteAtlas;
  /** Called when the user clicks a character, or the floor (null). `additive` is a Shift/Ctrl click. */
  onSelectAgent(agentId: string | null, additive: boolean): void;
  /** Called when the user drags a selection box (Shift + drag) around characters. */
  onSelectBox(agentIds: string[]): void;
  /** Called on a right click, with the character under the pointer if there is one. */
  onContext(target: { agentId: string | null; tile: Point; clientX: number; clientY: number }): void;
  /** Advances the simulation by `deltaMs` and returns where every character is now. */
  frame(deltaMs: number): readonly CharacterView[];
  /** Runtime interactions to draw this frame. */
  links(): readonly Link[];
  /** Whether a room may be dropped with its top-left wall tile at (x, y). */
  canMoveRoom(roomId: string, x: number, y: number): boolean;
  onMoveRoom(roomId: string, x: number, y: number): void;
};

type RoomDrag = {
  pointerId: number;
  roomId: string;
  /** Tile inside the room that was grabbed. */
  grab: Point;
  origin: Point;
  x: number;
  y: number;
  width: number;
  height: number;
  valid: boolean;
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
  private showLinks = true;
  private showHierarchy = false;
  private sceneSize = "";
  private drag: { pointerId: number; x: number; y: number; moved: boolean } | null = null;
  private suppressTap = false;
  private editMode = false;
  private roomDrag: RoomDrag | null = null;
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
  }

  setSelected(agentIds: readonly string[]): void {
    if (agentIds.length === this.selected.size && agentIds.every((id) => this.selected.has(id))) return;
    this.selected = new Set(agentIds);
    for (const [id, sprite] of this.scene?.characters ?? []) sprite.setSelected(this.selected.has(id));
  }

  /** In edit mode dragging a room moves it instead of panning the camera. */
  setEditMode(editMode: boolean): void {
    this.editMode = editMode;
    if (!editMode && this.roomDrag) {
      this.roomDrag = null;
      this.scene?.drawGhost(null, true);
    }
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

  private roomAt(tile: Point): Room | undefined {
    return this.scene?.office.rooms.find(
      ({ bounds }) => tile.x >= bounds.x && tile.x < bounds.x + bounds.width && tile.y >= bounds.y && tile.y < bounds.y + bounds.height,
    );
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

    app.stage.on("pointertap", (event: FederatedPointerEvent) => {
      if (this.suppressTap || this.editMode || event.button !== 0) return;
      this.options.onSelectAgent(this.agentAt(event), event.shiftKey || event.ctrlKey || event.metaKey);
    });
    app.stage.on("rightclick", (event: FederatedPointerEvent) => {
      if (this.editMode) return;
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
      if (event.shiftKey && !this.editMode) {
        const start = this.worldPoint(event);
        this.box = { pointerId: event.pointerId, startX: start.x, startY: start.y };
        view.setPointerCapture(event.pointerId);
        return;
      }
      const tile = this.tileAt(event);
      const room = this.editMode ? this.roomAt(tile) : undefined;
      if (room) {
        const { x, y, width, height } = room.bounds;
        this.roomDrag = {
          pointerId: event.pointerId,
          roomId: room.id,
          grab: { x: tile.x - x, y: tile.y - y },
          origin: { x, y },
          x,
          y,
          width,
          height,
          valid: true,
        };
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
      if (this.box?.pointerId === event.pointerId) {
        const box = boxAt(event);
        if (box && box.width + box.height > DRAG_THRESHOLD) {
          this.suppressTap = true;
          this.scene?.drawSelectionBox(box);
        }
        return;
      }
      const roomDrag = this.roomDrag;
      if (roomDrag?.pointerId === event.pointerId) {
        const tile = this.tileAt(event);
        const x = tile.x - roomDrag.grab.x;
        const y = tile.y - roomDrag.grab.y;
        if (x === roomDrag.x && y === roomDrag.y) return;
        roomDrag.x = x;
        roomDrag.y = y;
        const unmoved = x === roomDrag.origin.x && y === roomDrag.origin.y;
        roomDrag.valid = unmoved || this.options.canMoveRoom(roomDrag.roomId, x, y);
        this.scene?.drawGhost(unmoved ? null : roomDrag, roomDrag.valid);
        return;
      }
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
      world.position.set(world.x + dx, world.y + dy);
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
      const roomDrag = this.roomDrag;
      if (roomDrag?.pointerId === event.pointerId) {
        this.roomDrag = null;
        this.scene?.drawGhost(null, true);
        const moved = roomDrag.x !== roomDrag.origin.x || roomDrag.y !== roomDrag.origin.y;
        if (event.type === "pointerup" && moved && roomDrag.valid) this.options.onMoveRoom(roomDrag.roomId, roomDrag.x, roomDrag.y);
        return;
      }
      if (this.drag?.pointerId !== event.pointerId) return;
      if (this.drag.moved) view.style.cursor = "";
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

import "pixi.js/unsafe-eval";
import { Application, Container, type FederatedPointerEvent } from "pixi.js";
import type { SpriteAtlas } from "./assets/atlas";
import { OfficeScene, type OfficeSceneData } from "./scenes/OfficeScene";

export type OfficeCanvasOptions = {
  atlas: SpriteAtlas;
  /** Called when the user clicks a character, or the floor (null). */
  onSelectAgent(agentId: string | null): void;
};

export type OfficeCanvasStats = { rooms: number; furniture: number; characters: number; zoom: number };

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 6;
const DRAG_THRESHOLD = 4;

/**
 * The PixiJS game view: owns the renderer, the camera (pan and zoom) and the current scene.
 * It is driven only through `setScene` / `setSelected`; nothing outside touches Pixi objects.
 */
export class OfficeCanvas {
  private readonly app = new Application();
  private readonly world = new Container();
  private scene: OfficeScene | null = null;
  private stats: OfficeCanvasStats = { rooms: 0, furniture: 0, characters: 0, zoom: 1 };
  private selectedId: string | null = null;
  private rightInset = 0;
  private sceneSize = "";
  private drag: { pointerId: number; x: number; y: number; moved: boolean } | null = null;
  private suppressTap = false;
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

  setScene(data: OfficeSceneData | null): void {
    this.scene?.destroy({ children: true });
    this.scene = null;
    this.stats = { ...this.stats, rooms: 0, furniture: 0, characters: 0 };
    if (!data) {
      this.sceneSize = "";
      return;
    }

    this.scene = new OfficeScene(data, this.options.atlas);
    this.world.addChild(this.scene);
    this.stats = {
      ...this.stats,
      rooms: data.office.rooms.length,
      furniture: data.office.furniture.length,
      characters: this.scene.characters.size,
    };
    this.scene.characters.get(this.selectedId ?? "")?.setSelected(true);

    // Keep the user's camera unless the office itself changed size.
    const size = `${data.office.width}x${data.office.height}`;
    if (size !== this.sceneSize) {
      this.sceneSize = size;
      this.fit();
    }
  }

  setSelected(agentId: string | null): void {
    if (agentId === this.selectedId) return;
    this.scene?.characters.get(this.selectedId ?? "")?.setSelected(false);
    this.selectedId = agentId;
    this.scene?.characters.get(agentId ?? "")?.setSelected(true);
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
    this.stats.zoom = zoom;
  }

  zoomBy(factor: number): void {
    const viewWidth = Math.max(200, this.app.screen.width - this.rightInset);
    this.zoomAt(factor, viewWidth / 2, this.app.screen.height / 2);
  }

  getStats(): OfficeCanvasStats {
    return { ...this.stats };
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
    this.stats.zoom = next;
  }

  private attach(): void {
    const { app, world } = this;
    app.stage.addChild(world);
    app.stage.eventMode = "static";
    app.stage.hitArea = app.screen;

    app.stage.on("pointertap", (event: FederatedPointerEvent) => {
      if (this.suppressTap) return;
      let target: Container | null = event.target as Container | null;
      while (target && !("agentId" in target)) target = target.parent;
      this.options.onSelectAgent(target ? String((target as Container & { agentId: string }).agentId) : null);
    });

    const tick = () => this.scene?.update(performance.now());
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

    listen("pointerdown", (event) => {
      this.suppressTap = false;
      this.drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    });
    listen("pointermove", (event) => {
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

import { Container, Graphics, Sprite, Text, TilingSprite } from "pixi.js";
import type { CharacterView } from "@agent-office/core";
import { TILE_SIZE, type Agent, type AgentWorkload, type Bounds, type Office, type Room } from "@agent-office/shared";
import type { SpriteAtlas } from "../assets/atlas";
import { CharacterSprite } from "../entities/CharacterSprite";
import { SignalsLayer } from "../SignalsLayer";
import { EnvironmentRenderer } from "../environment/EnvironmentRenderer";
import { LINK_TTL_MS, type Link } from "../links";

const T = TILE_SIZE;

/** Runtime links are bright and animated; the organizational hierarchy is a thin grey line. */
export const LINK_COLORS: Record<Link["type"], number> = {
  delegates: 0xffe066,
  communicates: 0x5fd0e6,
  collaborates: 0x7ee08a,
};
const HIERARCHY_COLOR = 0xb9b2c7;
const DASH = 5;
const GAP = 4;

/**
 * The display tree of one office layout. Layers, bottom to top: floors and walls, room signs,
 * depth-sorted entities (furniture and characters), relationship overlay, drag preview. Floors, walls and furniture are
 * built once per layout; characters are added, removed and animated as the team changes.
 */
export class OfficeScene extends Container {
  readonly characters = new Map<string, CharacterSprite>();
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  /** Drawn above the entities; cleared and redrawn by the canvas each frame. */
  readonly overlay = new Graphics();
  readonly signalLayer = new SignalsLayer();
  /** The surroundings: ground, windows, darkness and weather. */
  readonly environment: EnvironmentRenderer;
  private readonly entities = new Container();
  private readonly ghost = new Graphics();

  constructor(
    readonly office: Office,
    private readonly atlas: SpriteAtlas,
  ) {
    super();
    this.pixelWidth = office.width * T;
    this.pixelHeight = office.height * T;

    const background = new Container();
    const signs = new Container();
    this.entities.sortableChildren = true;
    this.environment = new EnvironmentRenderer(office);
    const { lighting, weather } = this.environment;
    // Signs sit under the characters so name tags and action bubbles are never hidden by them.
    // Darkness covers the furniture and characters; weather is drawn outside the building only.
    this.addChild(lighting.ground, background, lighting.windows, signs, this.entities, lighting.darkness, this.overlay, weather.view, this.ghost);
    this.signalLayer.eventMode = "none";
    this.addChild(this.signalLayer);
    this.signalLayer.labels.eventMode = "none";
    this.addChild(this.signalLayer.labels);
    // Under an interactive stage, anything drawn above the characters would swallow clicks meant
    // for them (the darkness covers the whole office at night), so these layers ignore the pointer.
    for (const layer of [lighting.darkness, this.overlay, weather.view, this.ghost, signs, lighting.windows]) layer.eventMode = "none";

    background.addChild(
      new TilingSprite({ texture: atlas.floor("corridor"), width: this.pixelWidth, height: this.pixelHeight }),
    );
    for (const room of office.rooms) {
      const { x, y, width, height } = room.bounds;
      const floor = new TilingSprite({
        texture: atlas.floor(room.category),
        width: (width - 2) * T,
        height: (height - 2) * T,
      });
      floor.position.set((x + 1) * T, (y + 1) * T);
      background.addChild(floor);
    }
    for (const room of office.rooms) {
      this.addWalls(background, room);
      signs.addChild(this.createSign(room));
    }

    for (const item of office.furniture) {
      const sprite = new Sprite(atlas.furniture(item.type, item.width, item.height));
      sprite.anchor.set(0, 1);
      sprite.position.set(item.x * T, (item.y + item.height) * T);
      // A rug lies on the floor under everything; a chair sits just behind whoever occupies its tile.
      sprite.zIndex = item.type === "rug" ? -1 : sprite.y - (item.type === "chair" ? 1 : 0);
      this.entities.addChild(sprite);
    }

    // The office entrance, where characters arrive and leave: the bottom-left corner.
    const entrance = new Sprite(atlas.doormat());
    entrance.position.set(0, (office.height - 1) * T);
    background.addChild(entrance);
  }

  /** Adds, updates and removes character sprites so there is one per agent. */
  syncAgents(agents: readonly Agent[], selected: ReadonlySet<string>): void {
    const ids = new Set(agents.map((agent) => agent.id));
    for (const [id, sprite] of this.characters) {
      if (ids.has(id)) continue;
      this.characters.delete(id);
      sprite.destroy({ children: true });
    }
    for (const agent of agents) {
      const existing = this.characters.get(agent.id);
      if (existing) {
        existing.setAgent(agent);
        continue;
      }
      const sprite = new CharacterSprite(agent, this.atlas);
      sprite.visible = false;
      sprite.setSelected(selected.has(agent.id));
      this.characters.set(agent.id, sprite);
      this.entities.addChild(sprite);
    }
  }

  /** Updates every character's workload bar and hover text. */
  applyWorkloads(workloads: ReadonlyMap<string, AgentWorkload>, showGauges: boolean): void {
    for (const [id, sprite] of this.characters) sprite.setWorkload(workloads.get(id), showGauges);
  }

  applyViews(views: readonly CharacterView[], timeMs: number): void {
    for (const view of views) {
      const sprite = this.characters.get(view.agentId);
      if (!sprite) continue;
      // An agent that is offline has left the office.
      sprite.visible = !view.away;
      sprite.applyView(view, timeMs);
    }
  }

  /**
   * Redraws the relationship overlay. Runtime links run between the characters where they are
   * now and fade out; the hierarchy connects desks and does not move.
   */
  drawOverlay(links: readonly Link[], hierarchy: readonly Agent[] | null, views: readonly CharacterView[], nowMs: number): void {
    this.signalLayer.drawSignals(this.office, views, nowMs);
    const g = this.overlay;
    g.clear();

    // Where the user sent a character: a pulsing marker on the destination tile.
    let markers = false;
    for (const view of views) {
      if (!view.commanded || view.targetX === undefined || view.targetY === undefined) continue;
      const inset = 3 + (Math.floor(nowMs / 220) % 2);
      g.rect(view.targetX * T + inset, view.targetY * T + inset, T - inset * 2, T - inset * 2);
      markers = true;
    }
    if (markers) g.stroke({ width: 1.5, color: 0xffe066, alpha: 0.95 });

    if (hierarchy) {
      const seats = new Map(this.office.desks.flatMap((desk) => (desk.agentId ? [[desk.agentId, desk.seat] as const] : [])));
      let drawn = false;
      for (const agent of hierarchy) {
        const from = agent.parentAgentId === undefined ? undefined : seats.get(agent.parentAgentId);
        const to = seats.get(agent.id);
        if (!from || !to) continue;
        g.moveTo(from.x * T + T / 2, from.y * T + T / 2).lineTo(to.x * T + T / 2, to.y * T + T / 2);
        g.rect(to.x * T + T / 2 - 1.5, to.y * T + T / 2 - 1.5, 3, 3);
        drawn = true;
      }
      if (drawn) g.stroke({ width: 1, color: HIERARCHY_COLOR, alpha: 0.75 });
    }

    for (const link of links) {
      const from = this.characters.get(link.from);
      const to = this.characters.get(link.to);
      if (!from || !to || !from.visible || !to.visible) continue;
      const ax = from.x;
      const ay = from.y - 12;
      const bx = to.x;
      const by = to.y - 12;
      const length = Math.hypot(bx - ax, by - ay);
      if (length < 4) continue;
      const ux = (bx - ax) / length;
      const uy = (by - ay) / length;
      // The dashes travel from the sender to the receiver.
      for (let start = ((nowMs / 30) % (DASH + GAP)) - DASH; start < length; start += DASH + GAP) {
        const a = Math.max(0, start);
        const b = Math.min(length, start + DASH);
        if (b <= a) continue;
        g.moveTo(ax + ux * a, ay + uy * a).lineTo(ax + ux * b, ay + uy * b);
      }
      g.rect(bx - 2, by - 2, 4, 4);
      const age = (nowMs - link.startedAt) / LINK_TTL_MS;
      g.stroke({ width: 2, color: LINK_COLORS[link.type], alpha: Math.max(0, Math.min(1, (1 - age) * 2)) });
    }
  }

  /** Shows a tile rectangle preview (a drag target), or hides it when `bounds` is null. */
  drawGhost(bounds: Bounds | null, valid: boolean): void {
    this.ghost.clear();
    if (!bounds) return;
    const color = valid ? 0x7ee08a : 0xe5534b;
    this.ghost
      .rect(bounds.x * T, bounds.y * T, bounds.width * T, bounds.height * T)
      .fill({ color, alpha: 0.22 })
      .stroke({ width: 2, color, alpha: 0.95 });
  }

  /** Shows the rubber band of a box selection, in world pixels; null hides it. */
  drawSelectionBox(box: { x: number; y: number; width: number; height: number } | null): void {
    this.ghost.clear();
    if (!box) return;
    this.ghost.rect(box.x, box.y, box.width, box.height).fill({ color: 0xffe066, alpha: 0.12 }).stroke({ width: 1, color: 0xffe066, alpha: 0.9 });
  }

  /** Ids of the characters standing inside a world-pixel rectangle. */
  charactersIn(box: { x: number; y: number; width: number; height: number }): string[] {
    const ids: string[] = [];
    for (const [id, sprite] of this.characters) {
      const cy = sprite.y - 12;
      if (sprite.visible && sprite.x >= box.x && sprite.x <= box.x + box.width && cy >= box.y && cy <= box.y + box.height) ids.push(id);
    }
    return ids;
  }

  private addWalls(layer: Container, room: Room): void {
    const { atlas } = this;
    const { x, y, width, height } = room.bounds;
    const place = (texture: ReturnType<SpriteAtlas["wall"]>, tileX: number, tileY: number) => {
      const sprite = new Sprite(texture);
      sprite.position.set(tileX * T, tileY * T);
      layer.addChild(sprite);
    };
    for (let dx = 0; dx < width; dx++) {
      place(atlas.wall("top"), x + dx, y);
      const isDoor = room.door.x === x + dx && room.door.y === y + height - 1;
      place(isDoor ? atlas.doormat() : atlas.wall("bottom"), x + dx, y + height - 1);
    }
    for (let dy = 1; dy < height - 1; dy++) {
      for (const tileX of [x, x + width - 1]) {
        const isDoor = room.door.x === tileX && room.door.y === y + dy;
        place(isDoor ? atlas.doormat() : atlas.wall("side"), tileX, y + dy);
      }
    }
  }

  private createSign(room: Room): Container {
    const sign = new Container();
    const label = new Text({
      text: room.name,
      style: { fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: 7, fontWeight: "700", fill: 0xfff8e7 },
      resolution: 6,
    });
    label.anchor.set(0.5);
    if (label.width > room.bounds.width * T - 12) label.scale.set((room.bounds.width * T - 12) / label.width);
    const width = label.width + 8;
    const plate = new Graphics()
      .rect(-width / 2, -6, width, 12)
      .fill(room.locked ? 0xb8862b : 0x2c2630)
      .rect(-width / 2 + 1, -5, width - 2, 10)
      .fill(0x3d3650);
    sign.addChild(plate, label);
    sign.position.set(Math.round((room.bounds.x + room.bounds.width / 2) * T), room.bounds.y * T + T / 2 + 1);
    return sign;
  }
}

import { Container, Graphics, Rectangle, Sprite, Text } from "pixi.js";
import type { CharacterView } from "@agent-office/core";
import { TILE_SIZE, type Agent } from "@agent-office/shared";
import type { SpriteAtlas } from "../assets/atlas";

const SPRITE_HEIGHT = 24;
const HIGHLIGHT = 0xffe066;

/** One agent in the office: body sprite, status dot, action bubble, selection marker and name tag. */
export class CharacterSprite extends Container {
  readonly agentId: string;
  private agent: Agent;
  private readonly body: Sprite;
  private readonly statusIcon: Sprite;
  private readonly actionIcon = new Sprite();
  private readonly marker = new Graphics();
  private readonly nameTag = new Container();
  private readonly phase: number;
  private bodyKey = "";
  private statusKey = "";
  private actionKey = "";
  private selected = false;
  private hovered = false;
  private tagText = "";
  private detail = "";

  constructor(
    agent: Agent,
    private readonly atlas: SpriteAtlas,
  ) {
    super();
    this.agent = agent;
    this.agentId = agent.id;
    this.phase = [...agent.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 7;

    const half = TILE_SIZE / 2;
    for (const [x, y, w, h] of [
      [-half - 1, -SPRITE_HEIGHT - 1, 4, 1],
      [-half - 1, -SPRITE_HEIGHT - 1, 1, 4],
      [half - 3, -SPRITE_HEIGHT - 1, 4, 1],
      [half, -SPRITE_HEIGHT - 1, 1, 4],
      [-half - 1, 0, 4, 1],
      [-half - 1, -3, 1, 4],
      [half - 3, 0, 4, 1],
      [half, -3, 1, 4],
    ] as const) {
      this.marker.rect(x, y, w, h);
    }
    this.marker.fill(HIGHLIGHT);
    this.marker.visible = false;

    this.body = new Sprite(atlas.character(agent.appearance.characterId, "down", agent.appearance.color));
    this.body.anchor.set(0.5, 1);

    this.statusIcon = new Sprite(atlas.status(agent.status));
    this.statusIcon.anchor.set(0.5);
    this.statusIcon.position.set(8, -SPRITE_HEIGHT + 3);

    this.actionIcon.anchor.set(0.5, 1);
    this.actionIcon.position.set(0, -SPRITE_HEIGHT);
    this.actionIcon.visible = false;

    this.nameTag.visible = false;

    this.addChild(this.marker, this.body, this.statusIcon, this.actionIcon, this.nameTag);

    this.eventMode = "static";
    this.cursor = "pointer";
    this.hitArea = new Rectangle(-half, -SPRITE_HEIGHT, TILE_SIZE, SPRITE_HEIGHT);
    this.on("pointerover", () => this.setHovered(true));
    this.on("pointerout", () => this.setHovered(false));
  }

  setAgent(agent: Agent): void {
    this.agent = agent;
  }

  /** A second line for the hover tag, for example the agent's workload. */
  setDetail(detail: string): void {
    this.detail = detail;
  }

  setSelected(selected: boolean): void {
    this.selected = selected;
    this.refresh();
  }

  /** Draws the character as the simulation describes it this frame. */
  applyView(view: CharacterView, timeMs: number): void {
    // Feet rest on the bottom edge of the tile the character occupies.
    this.position.set(view.x * TILE_SIZE + TILE_SIZE / 2, (view.y + 1) * TILE_SIZE);
    this.zIndex = this.y;

    const beat = (periodMs: number) => Math.floor(timeMs / periodMs + this.phase) % 2;
    const frame = view.moving ? ((1 + beat(150)) as 1 | 2) : 0;
    const { characterId, color } = this.agent.appearance;
    const bodyKey = `${characterId}|${view.direction}|${frame}|${color ?? ""}`;
    if (bodyKey !== this.bodyKey) {
      this.bodyKey = bodyKey;
      this.body.texture = this.atlas.character(characterId, view.direction, color, frame);
    }

    let dx = 0;
    let dy = 0;
    switch (view.action) {
      case "celebrating":
        dy = -Math.round(Math.abs(Math.sin(timeMs / 130)) * 5);
        break;
      case "debugging":
        dx = beat(90) === 0 ? -1 : 1;
        break;
      case "typing":
      case "running_command":
        dy = -beat(170);
        break;
      case "walking":
        dy = frame === 1 ? -1 : 0;
        break;
      default:
        dy = -beat(650);
    }
    this.body.position.set(dx, dy);
    this.body.alpha = view.status === "offline" ? 0.45 : 1;

    if (view.status !== this.statusKey) {
      this.statusKey = view.status;
      this.statusIcon.texture = this.atlas.status(view.status);
    }
    if (this.nameTag.visible) this.renderNameTag();
    if (view.action !== this.actionKey) {
      this.actionKey = view.action;
      const icon = this.atlas.actionIcon(view.action);
      this.actionIcon.visible = icon !== null;
      if (icon) this.actionIcon.texture = icon;
    }
    this.actionIcon.y = -SPRITE_HEIGHT + dy - (beat(400) === 0 ? 1 : 0);
  }

  private renderNameTag(): void {
    const text = `${this.agent.name} - ${this.statusKey || this.agent.status}${this.detail ? `\n${this.detail}` : ""}`;
    if (text === this.tagText) return;
    this.tagText = text;
    for (const child of this.nameTag.removeChildren()) child.destroy();
    const label = new Text({
      text,
      style: { fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: 6, fontWeight: "700", fill: 0xfff8e7, align: "center" },
      resolution: 6,
    });
    label.anchor.set(0.5, 1);
    const plate = new Graphics()
      .rect(-label.width / 2 - 3, -label.height - 1, label.width + 6, label.height + 2)
      .fill({ color: 0x2c2630, alpha: 0.92 });
    this.nameTag.addChild(plate, label);
    this.nameTag.position.set(0, -SPRITE_HEIGHT - 16);
  }

  private setHovered(hovered: boolean): void {
    this.hovered = hovered;
    this.refresh();
  }

  private refresh(): void {
    this.marker.visible = this.selected;
    this.nameTag.visible = this.selected || this.hovered;
    if (this.nameTag.visible) this.renderNameTag();
  }
}

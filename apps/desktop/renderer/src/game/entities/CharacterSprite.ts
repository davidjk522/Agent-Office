import { Container, Graphics, Rectangle, Sprite, Text } from "pixi.js";
import { TILE_SIZE, type Agent, type CharacterState } from "@agent-office/shared";
import type { SpriteAtlas } from "../assets/atlas";

const SPRITE_HEIGHT = 24;
const HIGHLIGHT = 0xffe066;

/** One agent in the office: body sprite, status bubble, selection marker and name tag. */
export class CharacterSprite extends Container {
  readonly agentId: string;
  private readonly body: Sprite;
  private readonly marker = new Graphics();
  private readonly nameTag = new Container();
  private readonly phase: number;
  private selected = false;
  private hovered = false;

  constructor(agent: Agent, state: CharacterState, atlas: SpriteAtlas) {
    super();
    this.agentId = agent.id;
    this.phase = [...agent.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 7;

    // Feet rest on the bottom edge of the tile the character occupies.
    this.position.set(state.x * TILE_SIZE + TILE_SIZE / 2, (state.y + 1) * TILE_SIZE);
    this.zIndex = this.y;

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

    this.body = new Sprite(atlas.character(agent.appearance.characterId, state.direction, agent.appearance.color));
    this.body.anchor.set(0.5, 1);

    const status = new Sprite(atlas.status(agent.status));
    status.anchor.set(0.5, 1);
    status.position.set(0, -SPRITE_HEIGHT - 1);

    const label = new Text({
      text: agent.name,
      style: { fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: 6, fontWeight: "700", fill: 0xfff8e7 },
      resolution: 6,
    });
    label.anchor.set(0.5);
    const plate = new Graphics()
      .rect(-label.width / 2 - 3, -label.height / 2 - 1, label.width + 6, label.height + 2)
      .fill({ color: 0x2c2630, alpha: 0.92 });
    this.nameTag.addChild(plate, label);
    this.nameTag.position.set(0, -SPRITE_HEIGHT - 14);
    this.nameTag.visible = false;

    this.addChild(this.marker, this.body, status, this.nameTag);

    this.eventMode = "static";
    this.cursor = "pointer";
    this.hitArea = new Rectangle(-half, -SPRITE_HEIGHT, TILE_SIZE, SPRITE_HEIGHT);
    this.on("pointerover", () => this.setHovered(true));
    this.on("pointerout", () => this.setHovered(false));
  }

  setSelected(selected: boolean): void {
    this.selected = selected;
    this.refresh();
  }

  /** Subtle idle motion; each character breathes on its own beat. */
  update(timeMs: number): void {
    this.body.y = Math.floor(timeMs / 650 + this.phase) % 2 === 0 ? 0 : -1;
  }

  private setHovered(hovered: boolean): void {
    this.hovered = hovered;
    this.refresh();
  }

  private refresh(): void {
    this.marker.visible = this.selected;
    this.nameTag.visible = this.selected || this.hovered;
  }
}

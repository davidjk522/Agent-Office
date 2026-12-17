import { Container, Graphics, Rectangle, Sprite, Text } from "pixi.js";
import type { CharacterView } from "@agent-office/core";
import { TILE_SIZE, type Agent, type AgentWorkload, type WorkloadLevel } from "@agent-office/shared";
import { customLookKey, type SpriteAtlas } from "../assets/atlas";

const SPRITE_HEIGHT = 24;
const HIGHLIGHT = 0xffe066;
const GAUGE_WIDTH = 14;
const LEVEL_COLORS: Record<WorkloadLevel, number> = {
  idle: 0x9aa5b1,
  low: 0x4fc36b,
  moderate: 0xf2c14e,
  high: 0xf08a3c,
  overloaded: 0xe5534b,
};

const lookKeyOf = ({ appearance: { characterId, color, custom } }: Agent): string =>
  `${characterId}|${color ?? ""}|${customLookKey(custom)}`;

/** One agent in the office: body sprite, status dot, action bubble, selection marker and name tag. */
export class CharacterSprite extends Container {
  readonly agentId: string;
  private agent: Agent;
  private readonly body: Sprite;
  private readonly statusIcon: Sprite;
  private readonly actionIcon = new Sprite();
  private readonly marker = new Graphics();
  private readonly nameTag = new Container();
  private readonly gauge = new Graphics();
  private readonly gaugeText = new Text({
    text: "",
    style: { fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: 5, fontWeight: "700", fill: 0xfff8e7 },
    resolution: 6,
  });
  private gaugeKey = "";
  private readonly phase: number;
  /** Changes whenever the agent's look does, so the body is redrawn only then. */
  private lookKey: string;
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
    this.lookKey = lookKeyOf(agent);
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

    const { characterId, color, custom } = agent.appearance;
    this.body = new Sprite(atlas.character(characterId, "down", color, 0, custom));
    this.body.anchor.set(0.5, 1);

    this.statusIcon = new Sprite(atlas.status(agent.status));
    this.statusIcon.anchor.set(0.5);
    this.statusIcon.position.set(8, -SPRITE_HEIGHT + 3);

    this.actionIcon.anchor.set(0.5, 1);
    this.actionIcon.position.set(0, -SPRITE_HEIGHT);
    this.actionIcon.visible = false;

    this.nameTag.visible = false;

    this.gauge.visible = false;
    this.gaugeText.visible = false;
    this.gaugeText.anchor.set(0, 0.5);
    this.gaugeText.position.set(GAUGE_WIDTH / 2 + 3, -SPRITE_HEIGHT - 2.5);
    this.addChild(this.marker, this.body, this.statusIcon, this.gauge, this.gaugeText, this.actionIcon, this.nameTag);

    this.eventMode = "static";
    this.cursor = "pointer";
    this.hitArea = new Rectangle(-half, -SPRITE_HEIGHT, TILE_SIZE, SPRITE_HEIGHT);
    this.on("pointerover", () => this.setHovered(true));
    this.on("pointerout", () => this.setHovered(false));
  }

  setAgent(agent: Agent): void {
    this.agent = agent;
    this.lookKey = lookKeyOf(agent);
  }

  /**
   * Shows the agent's workload as a small bar above its head. An unknown workload shows no bar:
   * there is no value to draw. The hover tag always says what is known.
   */
  setWorkload(workload: AgentWorkload | undefined, showGauge: boolean): void {
    const known = workload !== undefined && workload.confidence !== "unknown";
    this.detail = known
      ? `Load ${workload.estimatedWorkload}%: ${workload.activeTaskCount} running, ${workload.pendingTaskCount} waiting, ${workload.activeToolCount} tools`
      : "Load unknown: nothing observed yet";

    const key = known && showGauge ? `${workload.estimatedWorkload}|${workload.workloadLevel}` : "";
    if (key === this.gaugeKey) return;
    this.gaugeKey = key;
    this.gauge.clear();
    this.gauge.visible = this.gaugeText.visible = key !== "";
    if (!known || key === "") return;

    const left = -GAUGE_WIDTH / 2 - 1;
    const top = -SPRITE_HEIGHT - 5;
    this.gauge.rect(left, top, GAUGE_WIDTH + 2, 5).fill(0x2c2630).rect(left + 1, top + 1, GAUGE_WIDTH, 3).fill(0x554d6b);
    const filled = Math.round((GAUGE_WIDTH * workload.estimatedWorkload) / 100);
    if (filled > 0) this.gauge.rect(left + 1, top + 1, filled, 3).fill(LEVEL_COLORS[workload.workloadLevel]);
    this.gaugeText.text = `${workload.estimatedWorkload}%`;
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
    const bodyKey = `${this.atlas.conceptKey}|${this.lookKey}|${view.direction}|${frame}`;
    if (bodyKey !== this.bodyKey) {
      this.bodyKey = bodyKey;
      const { characterId, color, custom } = this.agent.appearance;
      this.body.texture = this.atlas.character(characterId, view.direction, color, frame, custom);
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
    // The action bubble sits above the workload bar when there is one.
    this.actionIcon.y = -SPRITE_HEIGHT + dy - (beat(400) === 0 ? 1 : 0) - (this.gauge.visible ? 6 : 0);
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

import type {
  Agent,
  AgentAction,
  AgentEvent,
  AgentStatus,
  CharacterState,
  Direction,
  Office,
  Point,
} from "@agent-office/shared";
import { nextStatus } from "../agents/agentState";
import { buildWalkGrid, isWalkable, type WalkGrid } from "../office/walkGrid";
import { canTransition, routeTo, type FsmState } from "./fsm";
import { findPath } from "./pathfinding";
import { PRIORITY, resolveBehavior, type Behavior, type BehaviorTarget } from "./resolveBehavior";

/** What the renderer needs to draw one character this frame. */
export type CharacterView = CharacterState & {
  state: FsmState;
  status: AgentStatus;
  /** Tile the character is heading to while walking. */
  moving: boolean;
  carryingTo?: string;
  /** True while the character is carrying out a move the user ordered. */
  commanded: boolean;
  /** True while the agent is offline and its character has left the office. */
  away: boolean;
};

export type SimulationOptions = {
  /** Tiles per second. */
  walkSpeed?: number;
  maxQueue?: number;
  onTransition?(agentId: string, from: FsmState, to: FsmState): void;
};

type Activity = {
  carryingTo?: string;
  action: AgentAction;
  state: FsmState;
  priority: number;
  minMs: number;
  maxMs: number;
  /** Where it happens; null means the character's own desk. */
  place: Point | null;
  /** How many events were folded into this activity. */
  count: number;
  /** Shared by everyone called to the same meeting, so it starts once all have arrived. */
  gathering?: Gathering;
  /** Ordered by the user rather than caused by an agent event. */
  user?: boolean;
  /** Walking out: the character leaves the office when it arrives. */
  leave?: boolean;
  /** Reading up at a bookshelf. More reading that follows is done there as well. */
  shelf?: boolean;
  /** Which way to look once there; down, toward the viewer, unless set. */
  face?: Direction;
};

type Gathering = { expected: number; present: number; waitedMs: number };

type Character = {
  agentId: string;
  home: Point;
  x: number;
  y: number;
  goal: Point;
  path: Point[] | null;
  state: FsmState;
  action: AgentAction;
  direction: Direction;
  status: AgentStatus;
  current: Activity | null;
  arrived: boolean;
  elapsed: number;
  blockedMs: number;
  queue: Activity[];
  away: boolean;
};

const BLOCKED_PATIENCE_MS = 800;
const HARD_QUEUE_LIMIT = 32;
const GATHERING_PATIENCE_MS = 20_000;
/** How long a character stays where the user sent it before walking back to its desk. */
const USER_HOLD_MS = 45_000;
const GO_HOME: Activity = { action: "sitting", state: "idle", priority: PRIORITY.low, minMs: 0, maxMs: 0, place: null, count: 1 };

const samePoint = (a: Point | null, b: Point | null) => a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y);

/**
 * Turns events into character behavior: an animation queue with priorities per character, a
 * state machine, and A* movement on the office's walk grid. Pure logic with no rendering; the
 * caller advances it with `update` and reads `views`.
 */
export class Simulation {
  private office: Office | null = null;
  private grid: WalkGrid = { width: 0, height: 0, cells: new Uint8Array(0) };
  private readonly characters = new Map<string, Character>();
  private meetingSeats: Point[] = [];
  /** Walkable tiles next to a bookshelf, by tile index, with the direction that faces the shelf. */
  private shelfSpots = new Map<number, Direction>();
  private readonly walkSpeed: number;
  private readonly maxQueue: number;
  private readonly onTransition: SimulationOptions["onTransition"];

  constructor(options: SimulationOptions = {}) {
    this.walkSpeed = options.walkSpeed ?? 5;
    this.maxQueue = options.maxQueue ?? 8;
    this.onTransition = options.onTransition;
  }

  /**
   * Brings the simulation in line with the team. Characters keep what they are doing when only
   * statuses change; a new office layout re-homes them. Pass `statuses: false` to keep the
   * statuses the simulation derived itself (replay).
   */
  sync(office: Office | null, agents: readonly Agent[], options: { statuses?: boolean } = {}): void {
    const layoutChanged = office !== this.office;
    if (layoutChanged) {
      this.office = office;
      this.grid = office ? buildWalkGrid(office) : { width: 0, height: 0, cells: new Uint8Array(0) };
      const meetingRooms = new Set((office?.rooms ?? []).filter((room) => room.category === "meeting").map((room) => room.id));
      this.meetingSeats = (office?.furniture ?? [])
        .filter((item) => item.type === "chair" && meetingRooms.has(item.roomId))
        .map((item) => ({ x: item.x, y: item.y }));
      this.shelfSpots = new Map();
      const chairs = new Set((office?.furniture ?? []).filter((item) => item.type === "chair").map((item) => item.y * this.grid.width + item.x));
      for (const shelf of (office?.furniture ?? []).filter((item) => item.type === "bookshelf")) {
        const around: Array<[number, number, Direction]> = [];
        for (let dx = 0; dx < shelf.width; dx++) around.push([shelf.x + dx, shelf.y + shelf.height, "up"], [shelf.x + dx, shelf.y - 1, "down"]);
        for (let dy = 0; dy < shelf.height; dy++) around.push([shelf.x - 1, shelf.y + dy, "right"], [shelf.x + shelf.width, shelf.y + dy, "left"]);
        for (const [x, y, face] of around) {
          const tile = y * this.grid.width + x;
          // Nobody reads standing on a chair.
          if (isWalkable(this.grid, x, y) && !chairs.has(tile) && !this.shelfSpots.has(tile)) this.shelfSpots.set(tile, face);
        }
      }
    }

    const seats = new Map((office?.desks ?? []).flatMap((desk) => (desk.agentId ? [[desk.agentId, desk.seat] as const] : [])));
    for (const id of [...this.characters.keys()]) {
      if (!seats.has(id) || !agents.some((agent) => agent.id === id)) this.characters.delete(id);
    }
    for (const agent of agents) {
      const seat = seats.get(agent.id);
      if (!seat) continue;
      const existing = this.characters.get(agent.id);
      if (!existing) {
        this.characters.set(agent.id, {
          agentId: agent.id,
          home: seat,
          x: seat.x,
          y: seat.y,
          goal: seat,
          path: [],
          state: "idle",
          action: "sitting",
          direction: "down",
          status: agent.status,
          current: null,
          arrived: true,
          elapsed: 0,
          blockedMs: 0,
          queue: [],
          // An agent that is already offline when the office opens is simply not in.
          away: agent.status === "offline",
        });
        continue;
      }
      if (options.statuses !== false && existing.status !== agent.status) {
        const was = existing.status;
        existing.status = agent.status;
        this.updatePresence(existing, was);
      }
      if (!layoutChanged) continue;

      const wasHome = existing.x === existing.home.x && existing.y === existing.home.y;
      existing.home = seat;
      // Activities at a fixed place may point into a wall after the layout changed.
      existing.queue = existing.queue.filter((activity) => activity.place === null);
      if (existing.current && existing.current.place !== null) existing.current = null;
      if (wasHome || !isWalkable(this.grid, Math.round(existing.x), Math.round(existing.y))) {
        existing.x = seat.x;
        existing.y = seat.y;
      }
      existing.goal = seat;
      existing.path = null;
      existing.arrived = existing.x === seat.x && existing.y === seat.y;
    }
  }

  /** Puts every character back at its desk with nothing to do. */
  reset(status?: AgentStatus): void {
    for (const character of this.characters.values()) {
      character.x = character.home.x;
      character.y = character.home.y;
      character.goal = character.home;
      character.path = [];
      character.current = null;
      character.queue = [];
      character.arrived = true;
      character.elapsed = 0;
      character.blockedMs = 0;
      character.state = "idle";
      character.action = "sitting";
      character.direction = "down";
      if (status) character.status = status;
      character.away = character.status === "offline";
    }
  }

  handleEvent(event: AgentEvent): void {
    const subject = event.agentId === undefined ? undefined : this.characters.get(event.agentId);
    if (subject) {
      const was = subject.status;
      subject.status = nextStatus(was, event);
      this.updatePresence(subject, was);
      if (event.type === "agent.resumed" || event.type === "agent.paused") {
        this.returnHome([subject.agentId]);
        if (event.type === "agent.paused") {
          const lounges = this.office?.furniture.filter((item) => item.type === "sofa" || item.type === "coffee");
          const lounge = lounges?.find((item) => item.id === event.payload.loungeId) ?? lounges?.[0];
          if (lounge) {
            const place = [{ x: lounge.x, y: lounge.y + lounge.height }, { x: lounge.x - 1, y: lounge.y },
              { x: lounge.x + lounge.width, y: lounge.y }, { x: lounge.x, y: lounge.y - 1 }]
              .find((p) => isWalkable(this.grid, p.x, p.y));
            if (place) {
              this.commandMove([subject.agentId], place);
              const rest = subject.queue[0];
              if (rest?.user) rest.maxMs = rest.minMs = Infinity;
            }
          }
        }
      }
    }

    const behaviors = resolveBehavior(event).filter((behavior) => this.characters.has(behavior.agentId));
    // A meeting, or anything else done together, starts once everyone taking part has arrived.
    const joint = (behavior: Behavior) => behavior.target?.kind === "meeting" || behavior.together === true;
    const invited = behaviors.filter(joint).length;
    const gathering: Gathering | undefined = invited > 1 ? { expected: invited, present: 0, waitedMs: 0 } : undefined;

    for (const behavior of behaviors) {
      const character = this.characters.get(behavior.agentId);
      if (!character) continue;
      const delivery = (event.type === "handoff" || event.type === "agent.message.sent") && behavior.target?.kind === "agent";
      if (delivery && character.status === "offline") {
        if (character.away) continue;
        if (character.current?.leave) {
          character.queue.unshift(character.current);
          character.current = null;
        }
      }
      // Whoever is reading up at a bookshelf stays there for the reading that follows, and for
      // the cheer when it has read enough. Anything else takes it back to its desk.
      const latest = character.queue.at(-1) ?? character.current;
      const shelfPlace = latest?.shelf ? latest.place : null;
      const stays = shelfPlace !== null && !behavior.target &&
        (event.type === "onboarding.completed" || (behavior.action === "reading" && behavior.priority < PRIORITY.high));
      const place = behavior.target ? this.resolveTarget(behavior, behavior.target) : stays ? shelfPlace : null;
      const shelf = place !== null && (behavior.target?.kind === "bookshelf" || (stays && behavior.action === "reading"));
      const face = place !== null && (shelf || stays) ? this.shelfSpots.get(place.y * this.grid.width + place.x) : undefined;
      this.enqueue(character, {
        ...(delivery && behavior.target?.kind === "agent" ? { carryingTo: behavior.target.agentId } : {}),
        ...(gathering && joint(behavior) ? { gathering } : {}),
        action: behavior.action,
        state: behavior.state,
        priority: behavior.priority,
        minMs: behavior.minMs,
        maxMs: behavior.maxMs,
        place,
        count: 1,
        ...(shelf ? { shelf: true } : {}),
        ...(face ? { face } : {}),
      });
    }
  }

  /**
   * Sends characters to stand at or next to a tile, on the user's order. This is presentation
   * only: it changes where a character is drawn, never the agent's status or task. A character
   * goes back to its desk when its agent does something, or after a while.
   * Returns the tile each character was given; empty when the tile cannot be walked to.
   */
  commandMove(agentIds: readonly string[], target: Point): Map<string, Point> {
    const assigned = new Map<string, Point>();
    const movers = agentIds.flatMap((id) => this.characters.get(id) ?? []).filter((character) => !character.away);
    if (movers.length === 0 || !isWalkable(this.grid, target.x, target.y)) return assigned;

    const moverIds = new Set(movers.map((character) => character.agentId));
    const blocked = new Set<number>();
    for (const character of this.characters.values()) {
      if (!moverIds.has(character.agentId)) blocked.add(character.home.y * this.grid.width + character.home.x);
    }

    // Breadth-first from the target, so a group ends up clustered around it on distinct tiles.
    const queue: Point[] = [target];
    const seen = new Set<number>([target.y * this.grid.width + target.x]);
    const spots: Point[] = [];
    for (let head = 0; head < queue.length && spots.length < movers.length; head++) {
      const tile = queue[head] as Point;
      if (!blocked.has(tile.y * this.grid.width + tile.x)) spots.push(tile);
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
        const next = { x: tile.x + dx, y: tile.y + dy };
        const key = next.y * this.grid.width + next.x;
        if (seen.has(key) || !isWalkable(this.grid, next.x, next.y)) continue;
        seen.add(key);
        queue.push(next);
      }
    }

    movers.forEach((character, index) => {
      const place = spots[index];
      if (!place || findPath(this.grid, { x: Math.round(character.x), y: Math.round(character.y) }, place) === null) return;
      // A new order replaces an earlier one.
      character.queue = [];
      if (character.current?.user) character.current = null;
      character.queue.unshift({
        action: "sitting",
        state: "idle",
        priority: PRIORITY.normal,
        minMs: 0,
        maxMs: USER_HOLD_MS,
        place,
        count: 1,
        user: true,
      });
      // Whatever the character was showing gives way to the order.
      character.current = null;
      assigned.set(character.agentId, place);
    });
    return assigned;
  }

  /** Cancels user orders, so the characters walk back to their desks. */
  returnHome(agentIds: readonly string[]): void {
    for (const id of agentIds) {
      const character = this.characters.get(id);
      if (!character) continue;
      character.queue = character.queue.filter((activity) => !activity.user);
      if (character.current?.user) character.current = null;
    }
  }

  update(deltaMs: number): void {
    if (this.characters.size === 0) return;
    const occupied = new Map<number, string>();
    for (const character of this.characters.values()) {
      if (!character.away) occupied.set(Math.round(character.y) * this.grid.width + Math.round(character.x), character.agentId);
    }

    for (const character of this.characters.values()) {
      if (character.away) continue;
      if (!character.current) {
        const next = character.queue.shift();
        if (next) this.begin(character, next);
        else if (character.x !== character.home.x || character.y !== character.home.y) this.begin(character, { ...GO_HOME });
      }

      const activity = character.current;
      if (activity && !character.arrived) {
        if (this.walk(character, deltaMs, occupied)) {
          character.arrived = true;
          character.elapsed = 0;
          character.direction = activity.face ?? "down";
          if (activity.gathering) activity.gathering.present++;
          this.enter(character, activity.state, activity.action);
        }
      } else if (activity) {
        const gathering = activity.gathering;
        if (gathering && gathering.present < gathering.expected && gathering.waitedMs < GATHERING_PATIENCE_MS) {
          // The meeting has not started: wait for the others, but not forever.
          gathering.waitedMs += deltaMs / gathering.present;
          continue;
        }
        character.elapsed += deltaMs;
        const waiting = character.queue.length > 0;
        if (character.elapsed >= activity.maxMs || (waiting && character.elapsed >= activity.minMs)) {
          character.current = null;
          if (activity.leave) {
            character.away = true;
            continue;
          }
        }
      }

      if (!character.current && character.queue.length === 0 && character.x === character.home.x && character.y === character.home.y) {
        this.rest(character);
      }
    }
  }

  views(): CharacterView[] {
    return [...this.characters.values()].map((character) => {
      const moving = character.current !== null && !character.arrived;
      return {
        agentId: character.agentId,
        x: character.x,
        y: character.y,
        ...(moving ? { targetX: character.goal.x, targetY: character.goal.y } : {}),
        ...(moving && character.current?.carryingTo ? { carryingTo: character.current.carryingTo } : {}),
        action: character.action,
        direction: character.direction,
        animationQueue: character.queue.map((activity) => activity.action),
        state: character.state,
        status: character.status,
        away: character.away,
        moving,
        commanded: character.current?.user === true,
      };
    });
  }

  view(agentId: string): CharacterView | undefined {
    return this.views().find((view) => view.agentId === agentId);
  }

  /** Where characters come into and go out of the office: the bottom-left corner of the floor. */
  get entrance(): Point {
    return { x: 0, y: Math.max(0, this.grid.height - 1) };
  }

  /**
   * An agent going offline walks its character out of the office; one coming back walks it in.
   * This follows the agent's observed status only, never the time of day.
   */
  private updatePresence(character: Character, was: AgentStatus): void {
    const offline = character.status === "offline";
    if (offline && was !== "offline" && !character.away) {
      character.queue = [];
      character.current = null;
      character.queue.push({ action: "sitting", state: "idle", priority: PRIORITY.high, minMs: 0, maxMs: 0, place: this.entrance, count: 1, leave: true });
    } else if (!offline && was === "offline") {
      // Back before it reached the door, or back from outside.
      character.queue = character.queue.filter((activity) => !activity.leave);
      if (character.current?.leave) character.current = null;
      if (character.away) {
        character.away = false;
        character.x = this.entrance.x;
        character.y = this.entrance.y;
        character.path = null;
      }
    }
  }

  private enqueue(character: Character, activity: Activity): void {
    const last = character.queue.at(-1) ?? character.current;
    // Repeats of the same routine action extend what is already shown instead of queueing up.
    // Something others gather for is never folded away: they would wait for it in vain.
    if (last && activity.priority < PRIORITY.high && !activity.gathering && !last.gathering &&
      last.action === activity.action && samePoint(last.place, activity.place)) {
      last.count++;
      const shownFor = last === character.current && character.arrived ? character.elapsed : 0;
      last.maxMs = Math.max(last.maxMs, shownFor + activity.maxMs);
      return;
    }

    // A failure or completion must not wait behind routine animations.
    if (activity.priority >= PRIORITY.high) {
      const routine = (queued: Activity) => queued.priority < PRIORITY.high && queued.place === null;
      for (const queued of character.queue) if (routine(queued)) this.skip(queued);
      character.queue = character.queue.filter((queued) => !routine(queued));
    }
    if (activity.carryingTo && character.queue[0]?.leave) character.queue.unshift(activity);
    else character.queue.push(activity);

    while (character.queue.length > this.maxQueue) {
      const droppable = character.queue.findIndex((queued) => queued.priority < PRIORITY.high);
      if (droppable === -1) {
        if (character.queue.length > HARD_QUEUE_LIMIT) this.skip(character.queue.shift());
        break;
      }
      this.skip(character.queue.splice(droppable, 1)[0]);
    }
  }

  /** Called for an activity that is dropped before it began: nobody keeps waiting for it to join in. */
  private skip(activity: Activity | undefined): void {
    if (activity?.gathering) activity.gathering.expected--;
  }

  private begin(character: Character, activity: Activity): void {
    character.current = activity;
    character.goal = activity.place ?? character.home;
    character.elapsed = 0;
    character.blockedMs = 0;
    character.arrived = character.x === character.goal.x && character.y === character.goal.y;
    if (character.arrived) {
      if (activity.gathering) activity.gathering.present++;
      if (activity.face) character.direction = activity.face;
      this.enter(character, activity.state, activity.action);
    } else {
      character.path = null;
      this.enter(character, "walking", "walking");
    }
  }

  /** Moves toward the goal. Returns true on arrival. */
  private walk(character: Character, deltaMs: number, occupied: Map<number, string>): boolean {
    const { goal } = character;
    if (character.path === null) {
      const from = { x: Math.round(character.x), y: Math.round(character.y) };
      const path = findPath(this.grid, from, goal);
      if (path === null) {
        // Never leave a character stranded: without a route it simply appears at its goal.
        character.x = goal.x;
        character.y = goal.y;
        return true;
      }
      character.path = path;
      if (character.x !== from.x || character.y !== from.y) character.path.unshift(from);
    }

    let budget = (this.walkSpeed * deltaMs) / 1000;
    while (budget > 0) {
      const next = character.path[0];
      if (!next) {
        character.x = goal.x;
        character.y = goal.y;
        return true;
      }
      const dx = next.x - character.x;
      const dy = next.y - character.y;
      const distance = Math.abs(dx) + Math.abs(dy);

      if (distance >= 1) {
        // About to enter a new tile: wait briefly if someone else is standing on it.
        const key = next.y * this.grid.width + next.x;
        const holder = occupied.get(key);
        if (holder !== undefined && holder !== character.agentId && character.blockedMs < BLOCKED_PATIENCE_MS) {
          character.blockedMs += deltaMs;
          return false;
        }
        occupied.set(key, character.agentId);
      }

      if (dx !== 0) character.direction = dx > 0 ? "right" : "left";
      else if (dy !== 0) character.direction = dy > 0 ? "down" : "up";

      const step = Math.min(budget, distance);
      character.x += Math.sign(dx) * Math.min(step, Math.abs(dx));
      character.y += Math.sign(dy) * Math.min(Math.max(0, step - Math.abs(dx)), Math.abs(dy));
      budget -= step;
      if (step === distance) {
        character.x = next.x;
        character.y = next.y;
        character.path.shift();
        character.blockedMs = 0;
      }
    }
    return character.path.length === 0 && character.x === goal.x && character.y === goal.y;
  }

  /** What a character does at its desk when no activity is running, based on its status. */
  private rest(character: Character): void {
    switch (character.status) {
      case "waiting":
        return this.enter(character, "waiting", "waiting");
      case "error":
        return this.enter(character, "debugging", "debugging");
      case "working":
        return this.enter(character, "working", "sitting");
      default:
        return this.enter(character, "idle", "sitting");
    }
  }

  private enter(character: Character, state: FsmState, action: AgentAction): void {
    character.action = action;
    if (character.state === state) return;
    for (const step of canTransition(character.state, state) ? [state] : routeTo(character.state, state)) {
      this.onTransition?.(character.agentId, character.state, step);
      character.state = step;
    }
  }

  private resolveTarget(behavior: Behavior, target: BehaviorTarget): Point | null {
    if (target.kind === "meeting") {
      return this.meetingSeats.length > 0 ? (this.meetingSeats[target.slot % this.meetingSeats.length] ?? null) : null;
    }
    if (target.kind === "bookshelf") {
      const reader = this.characters.get(behavior.agentId);
      return reader ? this.shelfFor(reader) : null;
    }
    const host = this.characters.get(target.agentId);
    if (!host || host.agentId === behavior.agentId) return null;

    const homes = new Set([...this.characters.values()].map((character) => `${character.home.x},${character.home.y}`));
    const taken = new Set<string>();
    for (const character of this.characters.values()) {
      for (const activity of [character.current, ...character.queue]) {
        if (activity?.place) taken.add(`${activity.place.x},${activity.place.y}`);
      }
    }
    const { x, y } = host.home;
    const spots = [
      { x, y: y - 1 },
      { x: x - 1, y },
      { x: x + 1, y },
      { x: x - 1, y: y - 1 },
      { x: x + 1, y: y - 1 },
    ].filter((spot) => isWalkable(this.grid, spot.x, spot.y) && !homes.has(`${spot.x},${spot.y}`));
    return spots.find((spot) => !taken.has(`${spot.x},${spot.y}`)) ?? spots[0] ?? null;
  }

  /**
   * The tile next to a bookshelf that is the shortest walk from the character's desk, preferring
   * one nobody else is using or heading to. Null when the office has no bookshelf within reach.
   */
  private shelfFor(character: Character): Point | null {
    // Someone already reading at a shelf keeps its spot.
    const own = [character.current, ...character.queue].find((activity) => activity?.shelf && activity.place !== null);
    if (own?.place) return own.place;
    if (this.shelfSpots.size === 0) return null;

    const { width } = this.grid;
    const homes = new Set<number>();
    const taken = new Set<number>();
    for (const other of this.characters.values()) {
      if (other === character) continue;
      homes.add(other.home.y * width + other.home.x);
      for (const activity of [other.current, ...other.queue]) {
        if (activity?.place) taken.add(activity.place.y * width + activity.place.x);
      }
    }

    // Breadth-first from the desk: the first spot found is the nearest on foot.
    const queue: Point[] = [character.home];
    const seen = new Set<number>([character.home.y * width + character.home.x]);
    let shared: Point | null = null;
    for (let head = 0; head < queue.length; head++) {
      const tile = queue[head] as Point;
      const key = tile.y * width + tile.x;
      if (this.shelfSpots.has(key) && !homes.has(key)) {
        if (!taken.has(key)) return tile;
        shared ??= tile;
      }
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
        const next = { x: tile.x + dx, y: tile.y + dy };
        const nextKey = next.y * width + next.x;
        if (seen.has(nextKey) || !isWalkable(this.grid, next.x, next.y)) continue;
        seen.add(nextKey);
        queue.push(next);
      }
    }
    return shared;
  }
}

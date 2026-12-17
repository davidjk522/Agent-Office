import path from "node:path";
import { z } from "zod";
import { MAX_FLOORS, type Capsule, type EngineStorage } from "@agent-office/core";
import { IdSchema } from "@agent-office/shared";
import { BriefingService, type BriefingUpdate } from "./briefing";
import { Mailbox, type MailboxSnapshot } from "./mailbox";
import type { OfficeHost } from "./officeHost";
import { ProjectBridge } from "./projectBridge";

export const FloorRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("view"), floor: z.number().int().min(1).max(MAX_FLOORS) }),
  z.object({ action: z.literal("add") }),
  z.object({ action: z.literal("remove"), floor: z.number().int().min(2).max(MAX_FLOORS) }),
  z.object({ action: z.literal("moveAgent"), agentId: IdSchema, floor: z.number().int().min(1).max(MAX_FLOORS) }),
]);
export type FloorRequest = z.infer<typeof FloorRequest>;

type Wing = { number: number; bridge: ProjectBridge; mailbox: Mailbox; briefing: BriefingService };

/**
 * One floor per project. Every floor has its own project bridge, mailbox and daily briefing, each working
 * against the engine as that floor sees it and keeping its saved state under the floor's name,
 * so none of them needs to know that other floors exist.
 */
export class Building {
  private readonly wings = new Map<number, Wing>();

  constructor(
    private readonly host: OfficeHost,
    private readonly storage: EngineStorage,
    private readonly data: string,
    private readonly notice: (message: string) => void,
    private readonly mail: (snapshot: MailboxSnapshot) => void,
    private readonly brief: (update: BriefingUpdate) => void,
  ) {}

  start(): void {
    let saved: unknown = null;
    try {
      saved = this.storage.loadCache("building");
    } catch {
      // Without the list the building simply starts with its first floor.
    }
    const numbers = z.array(z.number().int().min(1).max(MAX_FLOORS)).catch([]).parse(saved ?? []);
    for (const number of new Set([1, ...numbers])) this.open(number);
    for (const wing of this.wings.values()) this.begin(wing);
    // A bridge takes up its saved project as soon as it starts, so the floors can be named now.
    this.sync();
  }

  dispose(): void {
    for (const wing of this.wings.values()) {
      wing.briefing.dispose();
      wing.mailbox.dispose();
      wing.bridge.dispose();
    }
    this.wings.clear();
  }

  /** The floor on show. */
  current(): Wing {
    return this.wings.get(this.host.engine.viewedFloor) ?? (this.wings.get(1) as Wing);
  }

  /** The project folder of the floor an agent works on, or of the floor on show. */
  rootFor(agentId?: string): string {
    const floor = agentId === undefined ? undefined : this.host.engine.getState().agentFloors[agentId];
    return (this.wings.get(floor ?? this.host.engine.viewedFloor) ?? this.current()).bridge.root;
  }

  /** Which floor a project folder is already on, if any. */
  floorOf(root: string): number | undefined {
    const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    return [...this.wings.values()].find((wing) => wing.bridge.root && same(wing.bridge.root, root))?.number;
  }

  /** Opens the next free floor and shows it. */
  add(): number {
    const number = Array.from({ length: MAX_FLOORS }, (_, index) => index + 1).find((candidate) => !this.wings.has(candidate));
    if (number === undefined) throw new Error(`A building has at most ${MAX_FLOORS} floors.`);
    this.begin(this.open(number));
    this.sync();
    this.view(number);
    return number;
  }

  /** Closes a floor. Its project is disconnected and its agents move to the first floor. */
  async remove(number: number): Promise<void> {
    const wing = this.wings.get(number);
    if (!wing || number === 1) throw new Error("That floor cannot be removed.");
    // Disconnecting also forgets the project, so a later floor with this number starts empty.
    await wing.bridge.connect("");
    wing.briefing.dispose();
    wing.mailbox.dispose();
    wing.bridge.dispose();
    this.wings.delete(number);
    this.sync();
    this.announce();
  }

  view(number: number): void {
    const result = this.host.engine.viewFloor(number);
    if (!result.ok) throw new Error(result.errors.join(" "));
    this.announce();
  }

  /** The window shows one mailbox and one briefing: those of the floor it is looking at. */
  private announce(): void {
    const wing = this.current();
    this.mail(wing.mailbox.snapshot());
    this.brief(wing.briefing.snapshot());
  }

  /** Tells the engine which floors there are and what project each one is. Call after a project was connected or disconnected. */
  sync(): void {
    const floors = [...this.wings.values()].map(({ number, bridge }) => ({
      number,
      name: bridge.root ? path.basename(bridge.root) : number === 1 ? "Lobby" : `Floor ${number}`,
      rootPath: bridge.root,
    }));
    const result = this.host.engine.setFloors(floors);
    if (!result.ok) this.notice(result.errors.join(" "));
    try {
      this.storage.saveCache("building", floors.map((floor) => floor.number));
    } catch {
      // The floors still work for this run.
    }
  }

  /** The current floor's bridge under one stable reference, for code written for a single project. */
  projectOnShow(): ProjectBridge {
    return new Proxy({} as ProjectBridge, { get: (_target, key) => this.live(this.current().bridge, key) });
  }

  mailboxOnShow(): Mailbox {
    return new Proxy({} as Mailbox, { get: (_target, key) => this.live(this.current().mailbox, key) });
  }

  briefingOnShow(): BriefingService {
    return new Proxy({} as BriefingService, { get: (_target, key) => this.live(this.current().briefing, key) });
  }

  private live(target: object, key: string | symbol): unknown {
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }

  private open(number: number): Wing {
    const engine = this.host.engine.view(number);
    const storage = this.storageFor(number);
    const bridge = new ProjectBridge(engine, storage, this.data, this.notice);
    const mailbox = new Mailbox({ engine, control: this.host.control }, storage, bridge, (snapshot) => {
      if (this.current().number === number) this.mail(snapshot);
    });
    const briefing = new BriefingService({
      engine,
      storage,
      project: () => ({ root: bridge.root, floor: number }),
      notify: (update) => {
        if (this.current().number === number) this.brief(update);
      },
    });
    const wing = { number, bridge, mailbox, briefing };
    this.wings.set(number, wing);
    return wing;
  }

  private begin(wing: Wing): void {
    wing.bridge.start();
    wing.mailbox.start();
    wing.briefing.start();
  }

  /** The first floor keeps the names the app always used; the others get their own. */
  private storageFor(number: number): EngineStorage {
    const prefix = number === 1 ? "" : `floor${number}:`;
    return new Proxy(this.storage, {
      get: (target, key) => {
        if (key === "loadCache") return (name: string) => target.loadCache(prefix + name);
        if (key === "saveCache") return (name: string, value: unknown) => target.saveCache(prefix + name, value);
        if (key === "saveCapsule") return (capsule: Capsule) => target.saveCapsule({ ...capsule, floor: number });
        return this.live(target, key);
      },
    });
  }
}

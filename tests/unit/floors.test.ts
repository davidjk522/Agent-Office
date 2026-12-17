import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryStorage, OfficeEngine, type EngineState } from "@agent-office/core";
import { OfficeStore } from "@agent-office/storage";
import type { AgentEvent } from "@agent-office/shared";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const dispose of cleanup.splice(0).reverse()) dispose(); });

const event = (type: AgentEvent["type"], agentId: string, payload: AgentEvent["payload"] = {}): AgentEvent => ({
  id: crypto.randomUUID(), source: "custom", sourceSessionId: `s-${agentId}`, type, agentId, payload, timestamp: Date.now(), confidence: "observed",
});

const FLOORS = [
  { number: 1, name: "shop", rootPath: "C:\\work\\shop" },
  { number: 2, name: "lab", rootPath: "C:\\work\\lab" },
];

function building(storage = new MemoryStorage()) {
  const engine = new OfficeEngine(storage);
  engine.load();
  expect(engine.setFloors(FLOORS)).toEqual({ ok: true });
  const seen: AgentEvent[] = [];
  engine.onEvent((item) => seen.push(item));
  return { engine, storage, seen };
}

const seated = (state: EngineState) => state.office?.desks.flatMap((desk) => desk.agentId ?? []).sort() ?? [];

describe("floors", () => {
  it("puts an agent on the floor of the project it works in, with a desk only there", () => {
    const { engine, seen } = building();
    engine.ingest(event("session.started", "ann", { workspace: "C:\\work\\shop\\api" }));
    // Another spelling of the folder is the same project.
    engine.ingest(event("session.started", "bo", { workspace: "c:/work/LAB/models" }));
    engine.ingest(event("session.started", "cy", { workspace: "D:\\elsewhere" }));

    expect(engine.getState().agentFloors).toEqual({ ann: 1, bo: 2, cy: 1 });
    expect(seated(engine.getState(1))).toEqual(["ann", "cy"]);
    expect(seated(engine.getState(2))).toEqual(["bo"]);
    expect(engine.getState().floors).toMatchObject([
      { floorNumber: 1, projectName: "shop", agentCount: 2, hasUrgentAlert: false },
      { floorNumber: 2, projectName: "lab", agentCount: 1, hasUrgentAlert: false },
    ]);
    // Events carry the floor they happened on; the first floor is the unmarked default.
    expect(seen.find((item) => item.agentId === "bo")?.floorNumber).toBe(2);
    expect(seen.find((item) => item.agentId === "ann")?.floorNumber).toBeUndefined();

    // An agent that starts working in the other project moves there.
    engine.ingest(event("session.started", "ann", { workspace: "C:\\work\\lab" }));
    expect(seated(engine.getState(1))).toEqual(["cy"]);
    expect(seated(engine.getState(2))).toEqual(["ann", "bo"]);
  });

  it("shows one floor at a time while the others keep running and raise their alarm", () => {
    const { engine } = building();
    engine.ingest(event("session.started", "ann", { workspace: "C:\\work\\shop" }));
    engine.ingest(event("session.started", "bo", { workspace: "C:\\work\\lab" }));
    expect(engine.getState().floor).toBe(1);

    engine.ingest(event("approval.required", "bo", { toolName: "Bash", command: "git push --force" }));
    const alerts = () => engine.getState().floors.map((floor) => floor.hasUrgentAlert);
    expect(alerts()).toEqual([false, true]);
    engine.ingest(event("approval.resolved", "bo", { decision: "approve" }));
    expect(alerts()).toEqual([false, false]);

    // A merge conflict in a floor's own repository is that floor's alarm.
    engine.setWorktrees([{ path: "C:\\work\\lab", branch: "main", conflict: true }], 2);
    expect(alerts()).toEqual([false, true]);

    expect(engine.viewFloor(7).ok).toBe(false);
    expect(engine.viewFloor(2)).toEqual({ ok: true });
    expect(engine.getState()).toMatchObject({ floor: 2, worktrees: [{ branch: "main" }] });
    expect(seated(engine.getState())).toEqual(["bo"]);
    // A new character is created where the user is looking.
    expect(engine.execute({ type: "saveAgent", input: { id: "dee", name: "Dee", role: "Designer" } }).ok).toBe(true);
    expect(engine.getState().agentFloors.dee).toBe(2);
  });

  it("gives each floor's project its own view of the engine", () => {
    const { engine, seen } = building();
    const lab = engine.view(2);
    const heard: AgentEvent[] = [];
    lab.onEvent((item) => heard.push(item));

    lab.setInterior({ detectedStacks: ["python"], todoCount: 3, fixmeCount: 1, cleanlinessLevel: "SPARKLING" });
    expect(engine.getState().interior).toBeNull();
    expect(lab.getState().interior?.detectedStacks).toEqual(["python"]);

    // What the lab's own project reports lands in the lab, and a newcomer seen that way starts there.
    lab.ingest(event("git.commit", "eve", { message: "train" }));
    engine.ingest(event("task.started", "ann", { title: "shop work" }));
    expect(engine.getState().agentFloors).toMatchObject({ eve: 2, ann: 1 });
    expect(heard.map((item) => item.agentId)).toEqual(["eve"]);
    expect(seen.length).toBeGreaterThan(heard.length);
  });

  it("moves agents by hand and brings a closed floor's agents down", () => {
    const { engine } = building();
    engine.ingest(event("session.started", "ann", { workspace: "C:\\work\\shop" }));
    engine.ingest(event("session.started", "bo", { workspace: "C:\\work\\lab" }));

    expect(engine.moveAgent("ann", 5).ok).toBe(false);
    expect(engine.moveAgent("ann", 2)).toEqual({ ok: true });
    expect(seated(engine.getState(2))).toEqual(["ann", "bo"]);
    expect(seated(engine.getState(1))).toEqual([]);

    engine.viewFloor(2);
    expect(engine.setFloors(FLOORS.slice(0, 1))).toEqual({ ok: true });
    const state = engine.getState();
    expect(state.floor).toBe(1);
    expect(state.floors).toHaveLength(1);
    expect(state.agentFloors).toEqual({ ann: 1, bo: 1 });
    expect(seated(state)).toEqual(["ann", "bo"]);
  });

  it("restores every floor, its layout and its people after a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-office-floors-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "office.sqlite");

    const first = new OfficeStore(path);
    const before = building(first as never);
    before.engine.ingest(event("session.started", "ann", { workspace: "C:\\work\\shop" }));
    before.engine.ingest(event("session.started", "bo", { workspace: "C:\\work\\lab" }));
    before.engine.viewFloor(2);
    const room = before.engine.getState().office!.rooms[0]!;
    expect(before.engine.execute({ type: "setRoomLocked", roomId: room.id, locked: true }).ok).toBe(true);
    const saved = before.engine.getState();
    first.appendEvents(before.seen);
    before.engine.flush();
    first.close();

    const second = new OfficeStore(path);
    cleanup.push(() => second.close());
    const engine = new OfficeEngine(second as never);
    engine.load();
    engine.setFloors(FLOORS);
    const state = engine.getState();
    expect(state.floor).toBe(2);
    expect(state.agentFloors).toEqual({ ann: 1, bo: 2 });
    expect(state.office).toEqual(saved.office);
    expect(state.office?.rooms[0]?.locked).toBe(true);
    expect(seated(engine.getState(1))).toEqual(["ann"]);

    // The event log remembers which floor each event belongs to.
    const stored = second.queryEvents({ order: "asc", limit: 50 });
    expect(stored.filter((item) => item.agentId === "bo").every((item) => item.floorNumber === 2)).toBe(true);
    expect(stored.filter((item) => item.agentId === "ann").every((item) => item.floorNumber === undefined)).toBe(true);

    // A floor that is closed takes its layout with it.
    engine.setFloors(FLOORS.slice(0, 1));
    engine.setFloors(FLOORS);
    expect(engine.getState(2).office?.rooms.some((item) => item.locked)).not.toBe(true);
  });
});

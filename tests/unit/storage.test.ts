import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateOffice } from "@agent-office/core";
import { OfficeStore } from "@agent-office/storage";
import type { OfficeSnapshot } from "@agent-office/shared";
import { sampleTeam, teamOf } from "./helpers";

function snapshotOf(agents = sampleTeam()): OfficeSnapshot {
  const { office, characters } = generateOffice(agents);
  return { agents, office, characters };
}

describe("OfficeStore", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const task of cleanup.splice(0).reverse()) task();
  });

  const tempDatabase = () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-office-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return join(dir, "office.sqlite");
  };
  const open = (path: string) => {
    const store = new OfficeStore(path);
    cleanup.push(() => store.close());
    return store;
  };

  it("returns null before anything is saved", () => {
    expect(open(":memory:").loadSnapshot()).toBeNull();
  });

  it("restores the exact office after the application restarts", () => {
    const path = tempDatabase();
    const snapshot = snapshotOf();
    snapshot.office.rooms[1] = { ...snapshot.office.rooms[1]!, locked: true };
    snapshot.agents[2] = { ...snapshot.agents[2]!, appearance: { characterId: "char-03", color: "#aa5500" } };

    const first = new OfficeStore(path);
    first.saveSnapshot(snapshot);
    first.close();

    const started = performance.now();
    const restored = open(path).loadSnapshot();
    expect(performance.now() - started).toBeLessThan(3000);
    expect(restored).toEqual(snapshot);
  });

  it("replaces the previous state on every save", () => {
    const store = open(":memory:");
    store.saveSnapshot(snapshotOf(teamOf(20)));
    const smaller = snapshotOf(teamOf(3));
    store.saveSnapshot(smaller);
    expect(store.loadSnapshot()).toEqual(smaller);
  });

  it("refuses an invalid snapshot and keeps the stored one", () => {
    const store = open(":memory:");
    const snapshot = snapshotOf();
    store.saveSnapshot(snapshot);
    const broken = { ...snapshot, office: { ...snapshot.office, width: -1 } };
    expect(() => store.saveSnapshot(broken)).toThrow();
    expect(store.loadSnapshot()).toEqual(snapshot);
  });
});

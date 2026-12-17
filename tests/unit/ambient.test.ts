import { describe, expect, it } from "vitest";
import { generateOffice } from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";
import { widgetBounds } from "../../apps/desktop/electron/ipc/ambient";
import { ambienceFor, cueFor, projectWidget, readSettings, typingMix } from "../../apps/desktop/renderer/src/ambient/model";
import { NOW, teamOf } from "./helpers";

const approval: AgentEvent = {
  id: "review", agentId: "agent-2", source: "custom", sourceSessionId: "session",
  type: "approval.required", confidence: "observed", timestamp: NOW, payload: { message: "private" },
};

describe("ambient widget", () => {
  const team = teamOf(3);
  const { desks } = generateOffice(team).office;

  it("keeps all strip statuses but sends no approval details, paths or task content", () => {
    const options = readSettings({ mode: "strip" });
    const widget = projectWidget(options, team, desks, { "agent-2": { approval }, "agent-1": { paused: true } });
    expect(widget.agents.map((agent) => [agent.id, agent.approval, agent.paused])).toEqual([
      ["agent-1", false, true], ["agent-2", true, false], ["agent-3", false, false],
    ]);
    expect(JSON.stringify(widget)).not.toContain("private");
    expect(projectWidget(options, team, desks, {}).agents.some((agent) => agent.approval)).toBe(false);
  });

  it("projects only the pinned desk and handles removal, an empty team and disabled mode", () => {
    const options = readSettings({ mode: "focus", focusId: "agent-2" });
    expect(projectWidget(options, team, desks, {}).agents).toMatchObject([{ id: "agent-2", desk: { width: 2, height: 1 } }]);
    expect(projectWidget(options, team.slice(2), desks, {}).agents).toMatchObject([{ id: "agent-3" }]);
    expect(projectWidget(options, [], [], {}).agents).toEqual([]);
    expect(projectWidget(readSettings(null), team, desks, {}).agents).toEqual([]);
  });

  it("places the strip above the taskbar and focus against a secondary monitor's right edge", () => {
    const area = { x: -1600, y: 100, width: 1600, height: 860 };
    expect(widgetBounds("strip", area)).toEqual({ x: -1100, y: 840, width: 600, height: 120 });
    expect(widgetBounds("focus", area)).toEqual({ x: -180, y: 780, width: 180, height: 180 });
  });
});

describe("adaptive audio", () => {
  it("matches Claude Stop, approvals and failures but not ordinary waits or resolutions", () => {
    const cue = (type: AgentEvent["type"], payload = {}) => cueFor({ ...approval, type, payload });
    expect(cue("turn.completed")).toBe("done");
    expect(cue("task.completed")).toBe("done");
    expect(cue("approval.required")).toBe("approval");
    expect(cue("notification.received", { notificationType: "permission_prompt" })).toBe("approval");
    expect(cue("task.failed")).toBe("error");
    expect(cue("tool.failed")).toBe("error");
    expect(cue("tool.completed", { exitCode: 1 })).toBe("error");
    expect(cue("agent.waiting")).toBeNull();
    expect(cue("approval.resolved")).toBeNull();
  });

  it("keeps dry nights subtle, prioritizes rain and caps keyboard mixing at three tracks", () => {
    const night = ambienceFor("clear", true);
    const rain = ambienceFor("rain", true);
    expect(night.crickets).toBe(true);
    expect(rain.crickets).toBe(false);
    expect(rain.gain).toBeGreaterThan(night.gain);
    expect(typingMix(0).tracks).toBe(0);
    expect(typingMix(3).pitch).toBeGreaterThan(typingMix(1).pitch);
    expect(typingMix(3).interval).toBeLessThan(typingMix(1).interval);
    expect(typingMix(200)).toEqual(typingMix(3));
  });
});

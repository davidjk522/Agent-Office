import { useEffect, useRef, useState } from "react";
import { budgetLevel, BUG_LABELS, ONBOARDING_DOCS, type AgentSignal } from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { BugDialog } from "./BugDialog";
import { RackDialog } from "./RackDialog";

const close = () => useOfficeStore.setState({ interaction: null });
const openBudget = () => useOfficeStore.setState({ interaction: { kind: "budget" } });
const openBoard = () => useOfficeStore.setState({ interaction: { kind: "board" } });
const openCheck = () => useOfficeStore.setState({ interaction: { kind: "pipeline" } });
const reason = (error: unknown) => String(error).replace(/^Error: Error invoking remote method '[^']+': (?:Error: )?/, "");
const TIDINESS = { SPARKLING: "spotless", NORMAL: "not counted", DUSTY: "dusty", COBWEBS: "cobwebs" } as const;

export function ProjectSettings() {
  const [root, setRoot] = useState("");
  const [error, setError] = useState("");
  const trees = useOfficeStore((s) => s.worktrees);
  const unlocked = useOfficeStore((s) => s.unlocked);
  const interior = useOfficeStore((s) => s.interior);
  const floor = useOfficeStore((s) => s.floor);
  const act = async (action: "status" | "connect" | "disconnect" | "refresh") => {
    try {
      const result = await window.agentOffice!.project({ action });
      setRoot(result.root);
      setError("");
    } catch (e) {
      setError(String(e));
      if (action === "connect") {
        const current = await window.agentOffice!.project({ action: "status" });
        setRoot(current.root);
      }
    }
  };
  // Each floor has its own project.
  useEffect(() => { void act("status"); }, [floor]);
  return (
    <section className="stack">
      <h2>Project & time capsule</h2>
      <p className="hint">Connect a trusted local project to map Git worktrees and enable the shared whiteboard.
        Snapshots include CLAUDE.md and commit diffs when event details are enabled.</p>
      {root && <strong className="mission">{root}</strong>}
      {trees.map((tree) => <span key={tree.path} className="chip">{tree.branch} · {tree.head?.slice(0, 8) ?? "No commits"} {tree.conflict && "· Conflict"}</span>)}
      <div className="row">
        <button onClick={() => void act(root ? "disconnect" : "connect")}>{root ? "Disconnect project" : "Connect project…"}</button>
        {root && <button onClick={() => void act("refresh")}>Refresh Git</button>}
        <button onClick={openBoard}>Whiteboard</button>
        <button onClick={openBudget}>Daily budget</button>
      </div>
      {error && <p role="alert" className="errors">{error}</p>}
      {interior && <p data-testid="interior">
        {interior.detectedStacks.length > 0 ? `Built with ${interior.detectedStacks.join(", ")}` : "No known build files found"}
        {" · "}{interior.todoCount} TODO, {interior.fixmeCount} FIXME · {TIDINESS[interior.cleanlinessLevel]}
      </p>}
      <p className="hint">Build trophies ({unlocked.length}/3): first PR merge, 20 consecutive tool successes, 100 observed commits.</p>
    </section>
  );
}

export function SignalHud() {
  const approvals = useOfficeStore((s) => Object.values(s.signals).filter((signal) => signal.approval).length);
  const usage = useOfficeStore((s) => s.usage);
  const budget = useOfficeStore((s) => s.boost?.day === s.usage.day ? s.boost.amount : s.settings.dailyBudgetUsd);
  const level = budgetLevel(usage.cost, budget);
  const busy = useOfficeStore((s) => Boolean(s.editor || s.interaction));
  const run = useOfficeStore((s) => s.pipeline);
  useEffect(() => {
    if (busy || level !== "saving") return;
    const key = `${usage.day}:${budget}`;
    if (sessionStorage.getItem("agent-office.budget-warning") === key) return;
    sessionStorage.setItem("agent-office.budget-warning", key);
    openBudget();
  }, [busy, level, usage.day, budget]);
  const first = () => {
    const agentId = Object.keys(useOfficeStore.getState().signals).find((id) => useOfficeStore.getState().signals[id]?.approval);
    if (agentId) useOfficeStore.setState({ interaction: { kind: "agent", agentId } });
  };
  return <>
    {approvals > 0 && <button className="badge" onClick={first}>! Review ({approvals})</button>}
    {run && <button onClick={openCheck} title={run.command} data-testid="check-chip">
      {run.isRunning ? "Check running…" : run.lastExitCode === 0 ? "Check passed" : "Check failed"}
      {run.totalItems > 0 && ` · ${run.passedItems}/${run.totalItems}`}
    </button>}
    {usage.cost !== undefined && <button onClick={openBudget} title={`${usage.tokens ?? "?"} tokens today`}>
      ${usage.cost.toFixed(3)} {level === "saving" ? "· Power saving" : level === "warning" ? "· Low coffee" : ""}
    </button>}
  </>;
}

function Whiteboard() {
  const [previous, setPrevious] = useState<string>();
  const [body, setBody] = useState("");
  const [root, setRoot] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    void window.agentOffice!.project({ action: "read" }).then(({ board, root }) => {
      setRoot(root);
      setBody(board ?? "");
      setPrevious(board);
    }).catch((e) => setError(String(e)));
  }, []);
  const save = async () => {
    if (previous === undefined) return;
    try {
      await window.agentOffice!.project({ action: "save", previous, body });
      useOfficeStore.setState({ interaction: null, characterMessage: "Shared CLAUDE.md updated" });
    } catch (e) { setError(String(e)); }
  };
  return <>
    <h2>Shared whiteboard</h2>
    <p className="mission">{root} · CLAUDE.md</p>
    <textarea aria-label="Shared Markdown" rows={12} maxLength={64000} disabled={previous === undefined} value={body} onChange={(e) => setBody(e.target.value)} />
    <button className="primary" disabled={previous === undefined || previous === body} onClick={() => void save()}>Save shared context</button>
    {error && <p role="alert" className="errors">{error}</p>}
  </>;
}

function Budget() {
  const usage = useOfficeStore((s) => s.usage);
  const budget = useOfficeStore((s) => s.boost?.day === usage.day ? s.boost.amount : s.settings.dailyBudgetUsd);
  const [value, setValue] = useState(String(budget ?? ""));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const agents = useOfficeStore((s) => s.agents);
  const capabilities = useOfficeStore((s) => s.control.capabilities);
  const signals = useOfficeStore((s) => s.signals);
  const pausable = agents.filter((agent) => agent.status !== "offline" && capabilities[agent.id]?.canPause && !signals[agent.id]?.paused);
  const pause = async (agentId: string) => {
    const result = await useOfficeStore.getState().sendControl({ action: "pause", agentId });
    setMessage(result.message ?? `Pause ${result.status} · check Agent for delivery status`);
  };
  const amount = Number(value);
  const save = async (temporary: boolean) => {
    if (temporary) useOfficeStore.setState({ boost: { day: usage.day, amount } });
    else {
      const result = await useOfficeStore.getState().run({ type: "updateSettings", settings: { dailyBudgetUsd: amount } });
      if (!result.ok) return setError(result.errors.join(" "));
      useOfficeStore.setState({ boost: undefined });
    }
    close();
  };
  return <>
    <h2>Coffee · Daily budget</h2>
    <p>{usage.tokens ?? "Unknown"} tokens · {usage.cost === undefined ? "Unknown cost" : `$${usage.cost.toFixed(4)}`} · {budgetLevel(usage.cost, budget)}</p>
    <label>Daily budget (USD)<input type="number" min={0.01} max={1000000} step="0.01" value={value} onChange={(e) => setValue(e.target.value)} /></label>
    <p className="hint">Based on reported session totals. Power saving dims the office, not the agents.</p>
    <div className="row">
      <button disabled={!(amount > 0 && amount <= 1e6)} onClick={() => void save(false)}>Save budget</button>
      <button disabled={!(amount > (budget ?? 0) && amount <= 1e6)} onClick={() => void save(true)}>Raise for today</button>
    </div>
    {budgetLevel(usage.cost, budget) === "saving" && <>
      <h2>Power saving · over 90%</h2>
      {pausable.length ? pausable.map((agent) =>
        <button key={agent.id} onClick={() => void pause(agent.id)}>Pause {agent.name}</button>) :
        <p className="hint">No active agents currently support pause.</p>}
      {message && <p role="status">{message}</p>}
    </>}
    {error && <p role="alert" className="errors">{error}</p>}
  </>;
}

function Detail({ event }: { event: AgentEvent }) {
  return <pre>{["summary", "message", "command", "filePath", "diff", "diffStat", "reasons", "failedTests", "passCount", "failCount", "error", "stack", "exitCode"]
    .flatMap((key) => event.payload[key] === undefined ? [] : [`${key}: ${event.payload[key]}`]).join("\n") || "No details supplied."}</pre>;
}

/** The build, test or lint run seen last, and running it again without an agent. */
function Check() {
  const run = useOfficeStore((s) => s.pipeline);
  const by = useOfficeStore((s) => s.agents.find((a) => a.id === run?.agentId)?.name);
  const [plan, setPlan] = useState<{ command: string; cwd: string; running: boolean }>();
  const [why, setWhy] = useState("");
  const load = () => window.agentOffice!.project({ action: "check" })
    .then((result) => { setPlan(result.check); setWhy(""); })
    .catch((error) => { setPlan(undefined); setWhy(reason(error)); });
  useEffect(() => { void load(); }, [run?.command, run?.isRunning]);
  const act = (request: { action: "runCheck"; command: string } | { action: "stopCheck" }) =>
    void window.agentOffice!.project(request).then(load).catch((error) => setWhy(reason(error)));
  return <>
    <h2>Build conveyor</h2>
    {!run ? <p className="hint">No build, test or lint run has been seen yet. When an agent runs one, it appears here.</p> : <>
      <pre>{run.command || "The command was not kept: event details are off."}</pre>
      <p data-testid="check-status">
        {run.isRunning ? "Running…" : run.lastExitCode === 0 ? "Passed" : `Failed (exit code ${run.lastExitCode ?? "unknown"})`}
        {" · "}{run.passedItems} passed · {run.failedItems} failed
        {run.local ? " · run from the office" : by ? ` · run by ${by}` : ""}
      </p>
      {run.totalItems === 0 && !run.isRunning && <p className="hint">The output of this run was not available, so there are no counts.</p>}
      {plan && <>
        <p className="hint">Run again starts exactly this command on this computer, in {plan.cwd}. No agent is involved and no tokens are used.</p>
        <div className="row">
          <button className="primary" disabled={plan.running || run.isRunning || !run.command} onClick={() => act({ action: "runCheck", command: plan.command })}>Run again here</button>
          <button disabled={!plan.running} onClick={() => act({ action: "stopCheck" })}>Stop</button>
        </div>
      </>}
    </>}
    {why && <p className="hint" role="status">{why}</p>}
  </>;
}

function Desk({ id, signal }: { id: string; signal: AgentSignal }) {
  const editing = useOfficeStore((s) => s.locks.find((lock) => lock.ownerAgentId === id));
  const queued = useOfficeStore((s) => s.locks.find((lock) => lock.waitingAgentIds.includes(id)));
  const allBugs = useOfficeStore((s) => s.bugs);
  const bugs = allBugs.filter((bug) => bug.targetAgentId === id);
  const names = useOfficeStore((s) => s.agents);
  const nameOf = (agentId: string | undefined) => names.find((a) => a.id === agentId)?.name ?? agentId ?? "someone";
  const caps = useOfficeStore((s) => s.control.capabilities[id]);
  const name = useOfficeStore((s) => s.agents.find((a) => a.id === id)?.name);
  const [instruction, setInstruction] = useState("");
  const [message, setMessage] = useState("");
  const request = signal.approval;
  // A session the app runs keeps the full request in memory, also when event details are not stored.
  const pending = useOfficeStore((s) => s.runner?.sessions[id]?.approval);
  const requestId = request?.payload.requestId;
  const canAnswer = request?.type === "approval.required" && typeof requestId === "string" && caps?.canResolveApproval;
  const send = async (action: string, decision?: string) => {
    const result = await useOfficeStore.getState().sendControl({ action, agentId: id, requestId, decision,
      overrideInstruction: decision === "RETRY" ? instruction : undefined });
    setMessage(result.message ?? `${result.status} · check Agent for delivery status`);
  };
  const focus = (action: "focus" | "terminal") => void window.agentOffice!.project({ action }).catch((e) => setMessage(String(e)));
  useEffect(() => {
    if (!canAnswer || message) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.target instanceof HTMLTextAreaElement) return;
      if (!(event.target instanceof Element) || !event.target.closest("dialog.interaction")) return;
      const key = event.key.toLowerCase();
      if (key === "y" || key === "n") void send("resolveApproval", key === "y" ? "APPROVE" : "REJECT");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [canAnswer, requestId, message]);
  return <>
    <h2>{name} · {signal.branch ?? "Desk"} {signal.paused && "· Paused"}</h2>
    <span className="hint">{signal.managed ? `Managed session · PID ${signal.pid}` :
      caps && (caps.canCompact || caps.canResolveApproval || caps.canAssignTask || caps.canPause || caps.canResume || caps.canJoinMeeting) ?
      "Interactive bridge" : "Observe only"}</span>
    <p>Context {signal.contextUsageRatio === undefined ? "?" : `${Math.round(signal.contextUsageRatio * 100)}%`} · {signal.tokensUsedSession ?? "?"} tokens · ${signal.estimatedCostUsd ?? "?"}</p>
    {editing && <p data-testid="desk-lock">Editing {editing.filePath}{editing.waitingAgentIds.length > 0 && ` · ${editing.waitingAgentIds.map(nameOf).join(", ")} waiting`}</p>}
    {queued && <p data-testid="desk-queue">Waiting for {nameOf(queued.ownerAgentId)} to finish with {queued.filePath}</p>}
    {signal.onboarding && <p data-testid="desk-onboarding">
      {signal.onboarding.completed ? "Onboarded" : signal.onboarding.warned ? "Started changing files before reading up on the project" : "New here, reading up on the project"}
      {" · "}{Math.min(signal.onboarding.readDocsCount, ONBOARDING_DOCS)} of {ONBOARDING_DOCS} key documents read
      {signal.onboarding.docs.length > 0 && ` (${signal.onboarding.docs.map((doc) => doc.split("/").pop()).join(", ")})`}
    </p>}
    {bugs.length > 0 && <div className="row" data-testid="desk-bugs">
      {bugs.map((bug) => <button key={bug.bugId} onClick={() => useOfficeStore.setState({ interaction: { kind: "bug", bugId: bug.bugId } })}>
        {BUG_LABELS[bug.type]}{bug.occurrenceCount > 1 && ` ×${bug.occurrenceCount}`}
      </button>)}
    </div>}
    {request && <>
      <h2>{canAnswer ? "Approval required" : "Review in your terminal"}</h2>
      {pending && pending.requestId === requestId ? <pre>{pending.detail}</pre> : <Detail event={request} />}
      {canAnswer ? <>
        <div className="row">
          <button className="primary" onClick={() => void send("resolveApproval", "APPROVE")}>Approve (Y)</button>
          <button onClick={() => void send("resolveApproval", "REJECT")}>Reject (N)</button>
        </div>
        <textarea aria-label="Override instructions" rows={2} maxLength={2000} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
        <button disabled={!instruction.trim()} onClick={() => void send("resolveApproval", "RETRY")}>Retry with instructions</button>
      </> : <>
        <p className="hint">Observation only. This warning does not block the tool.</p>
        <button onClick={() => focus("terminal")}>Focus VS Code terminal (extension required)</button>
        <button onClick={() => focus("focus")}>Open connected project in VS Code</button>
      </>}
    </>}
    {(signal.contextUsageRatio ?? 0) >= 0.8 &&
      <button disabled={!caps?.canCompact} title={caps?.reason} onClick={() => void send("compact")}>Send /compact</button>}
    {message && <p role="status">{message}</p>}
    {signal.review && <>
      <h2>Review {signal.review.payload.verdict === "PASS" ? "passed" : "rejected"} · by {nameOf(signal.review.agentId)} · {signal.review.confidence}</h2>
      <Detail event={signal.review} />
    </>}
    {signal.handoff && <><h2>Handoff from {signal.handoff.agentId} · {signal.handoff.confidence}</h2><Detail event={signal.handoff} /></>}
    {signal.error && <><h2>Last error · {signal.consecutiveErrors} consecutive failures</h2><Detail event={signal.error} /></>}
  </>;
}

export function Interactions() {
  const interaction = useOfficeStore((s) => s.interaction);
  const signal = useOfficeStore((s) => interaction?.kind === "agent" ? s.signals[interaction.agentId] : undefined);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (interaction && !ref.current?.open) ref.current?.showModal();
  }, [interaction]);
  if (!interaction) return null;
  return <dialog className="studio interaction" ref={ref} onCancel={close} onKeyDown={(e) => e.stopPropagation()}>
    <div className="stack">
      {interaction.kind === "board" ? <Whiteboard /> : interaction.kind === "budget" ? <Budget /> : interaction.kind === "pipeline" ? <Check /> :
        interaction.kind === "bug" ? <BugDialog bugId={interaction.bugId} /> : interaction.kind === "rack" ? <RackDialog /> :
        interaction.kind === "agent" && <Desk key={`${interaction.agentId}:${signal?.approval?.id}`} id={interaction.agentId} signal={signal ?? {}} />}
      <button onClick={close}>Close</button>
    </div>
  </dialog>;
}

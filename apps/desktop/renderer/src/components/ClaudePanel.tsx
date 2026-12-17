import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { RunnerEntry, RunnerMode, RunnerRequest, RunnerSession } from "../../../electron/claudeRunner";
import { useOfficeStore } from "../store/officeStore";

const STATE_TEXT: Record<RunnerSession["state"], string> = {
  idle: "Ready",
  working: "Working",
  approval: "Waiting for your approval",
  paused: "Paused",
  ended: "Not running",
};
const SPEAKER: Record<RunnerEntry["kind"], string> = { you: "You", claude: "Claude", tool: "", note: "", error: "" };

/** Runs Claude Code for the selected character from inside the app, and shows the conversation. */
export function ClaudePanel({ agentId }: { agentId: string }) {
  const runner = useOfficeStore((state) => state.runner);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<RunnerMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLOListElement>(null);
  const { runnerAct, sendControl } = useOfficeStore.getState();
  const session = runner?.sessions[agentId];
  const entries = runner?.transcripts[agentId];

  useEffect(() => {
    setText("");
    setError(null);
    setPicked(null);
    // The connected project, which is the default folder, may have changed since this was last shown.
    void runnerAct({ action: "status" });
  }, [agentId]);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [entries?.length]);

  if (!runner) return null;
  const saved = runner.saved[agentId];
  const folder = saved?.cwd ?? runner.defaultCwd;
  const mode = picked ?? saved?.mode ?? "ask";
  const live = session !== undefined && session.state !== "ended";

  const run = async (request: RunnerRequest) => {
    setBusy(true);
    setError(await runnerAct(request));
    setBusy(false);
  };
  const say = async () => {
    const description = text.trim();
    if (!description) return;
    // A message is a task like any other: it waits its turn, and is done when Claude Code says so.
    const result = await sendControl({ action: "assignTask", agentId, description, priority: "normal" });
    if (result.status === "requested") setText("");
    setError(result.status === "requested" ? null : (result.message ?? "The message could not be sent."));
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter while composing Korean, Japanese or Chinese text confirms the character, not the message.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void say();
  };

  return (
    <section className="stack" data-testid="claude-panel">
      <h2>Claude Code</h2>
      {runner.cli.error && !live && <p className="hint">{runner.cli.error}</p>}

      {entries && entries.length > 0 && (
        <ol className="transcript" ref={log} aria-label="Conversation" data-testid="claude-transcript">
          {entries.map((entry) => (
            <li key={entry.seq} className={`said said-${entry.kind}`}>
              {SPEAKER[entry.kind] && <strong>{SPEAKER[entry.kind]}</strong>}
              <span>{entry.text}</span>
            </li>
          ))}
        </ol>
      )}

      {live ? (
        <>
          <p className="row">
            <span className="chip" data-testid="claude-state">{STATE_TEXT[session.state]}</span>
            {session.model && <span className="chip">{session.model}</span>}
            {session.costUsd !== undefined && (
              <span className="chip" title="What these turns would cost at API prices, as Claude Code reports it. A subscription is not billed per turn.">
                ≈ ${session.costUsd.toFixed(3)}
              </span>
            )}
            {session.queued > 0 && <span className="chip">{session.queued} waiting</span>}
          </p>
          {session.approval && (
            <div className="approval-card">
              <span>{session.approval.summary}</span>
              <button type="button" className="primary" onClick={() => useOfficeStore.setState({ interaction: { kind: "agent", agentId } })}>
                Review request
              </button>
            </div>
          )}
          <textarea
            aria-label="Message to Claude Code"
            rows={3}
            maxLength={10_000}
            placeholder="Tell this agent what to do. Enter sends, Shift+Enter starts a new line."
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKey}
          />
          <div className="row">
            <button type="button" className="primary" disabled={!text.trim()} onClick={() => void say()}>
              Send
            </button>
            <button type="button" disabled={busy || session.state !== "working"} onClick={() => void run({ action: "interrupt", agentId })}>
              Stop turn
            </button>
            <button type="button" disabled={busy} onClick={() => void run({ action: "stop", agentId })}>
              End session
            </button>
          </div>
          <p className="hint mission">Working in {session.cwd}</p>
        </>
      ) : (
        !runner.cli.error && (
          <>
            <p className="mission" data-testid="claude-folder">{folder || "No folder chosen yet."}</p>
            <div className="row">
              <button type="button" disabled={busy} onClick={() => void run({ action: "folder", agentId })}>
                Choose folder…
              </button>
              <select aria-label="Permissions" value={mode} onChange={(event) => setPicked(event.target.value as RunnerMode)}>
                <option value="ask">Ask before edits and commands</option>
                <option value="acceptEdits">Edit files without asking</option>
              </select>
            </div>
            <div className="row">
              <button type="button" className="primary" disabled={busy || !folder} onClick={() => void run({ action: "start", agentId, mode, resume: false })}>
                Start Claude Code
              </button>
              {saved?.sessionId && (
                <button type="button" disabled={busy || !folder} onClick={() => void run({ action: "start", agentId, mode, resume: true })}>
                  Continue last conversation
                </button>
              )}
            </div>
            <p className="hint">
              Runs Claude Code on this computer in that folder, signed in as you, with no terminal. It can read and change
              files there, so only choose a folder you trust.
            </p>
          </>
        )
      )}
      {error && (
        <p className="errors" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

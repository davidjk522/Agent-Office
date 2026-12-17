import { BUG_LABELS, type BugMonster } from "@agent-office/core";
import { useOfficeStore } from "../store/officeStore";

/** A time of today as a time, an earlier one with its date. */
const when = (time: number) => {
  const date = new Date(time);
  return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString() : date.toLocaleString();
};

/** What is known about one bug: what kind it is, whose, the failing command and its latest failures. Content for a dialog. */
export function BugDialog({ bugId }: { bugId: string }) {
  const bug = useOfficeStore((s) => s.bugs.find((item) => item.bugId === bugId));
  const agents = useOfficeStore((s) => s.agents);
  return <BugDetails bug={bug} nameOf={(agentId) => agents.find((agent) => agent.id === agentId)?.name ?? agentId} />;
}

/** The dialog's content for a bug, or the news that it is gone. */
export function BugDetails({ bug, nameOf }: { bug: BugMonster | undefined; nameOf(agentId: string): string }) {
  if (!bug) {
    return <>
      <h2>Bug fixed</h2>
      <p className="hint" data-testid="bug-gone">This bug is gone. It was fixed: the command or tool that kept failing has succeeded.</p>
    </>;
  }
  const latest = bug.attempts.at(-1);
  const attempts = [...bug.attempts].reverse();
  return <>
    <h2 data-testid="bug-title">{BUG_LABELS[bug.type]} · {nameOf(bug.targetAgentId)}</h2>
    {bug.command ? <pre data-testid="bug-command">{bug.command}</pre> :
      <p className="hint" data-testid="bug-command">{bug.toolName ? `${bug.toolName} failed. No command was reported.` : "No command or tool was reported for this failure."}</p>}
    <p data-testid="bug-count">
      Happened {bug.occurrenceCount === 1 ? "once" : `${bug.occurrenceCount} times`} · since {when(bug.spawnedAt)}
      {bug.occurrenceCount > 1 && latest && ` · last ${when(latest.at)}`}
    </p>
    {bug.helperAgentId && <p data-testid="bug-helper">{nameOf(bug.helperAgentId)} came over to help debug it.</p>}
    <p className="hint">
      {bug.command ? `It goes away when ${nameOf(bug.targetAgentId)} runs this command successfully.` :
        bug.toolName ? `It goes away when ${nameOf(bug.targetAgentId)} next uses ${bug.toolName} successfully.` :
        "Nothing was reported that could show it is fixed, so it stays."}
    </p>
    <h2>Attempts{bug.occurrenceCount > attempts.length && ` · latest ${attempts.length} of ${bug.occurrenceCount}`}</h2>
    {attempts.map((attempt, index) => <div key={`${attempt.at}:${index}`} className="stack" data-testid="bug-attempt">
      <span className="hint">{when(attempt.at)}</span>
      <pre>{attempt.error || "No error text was reported."}</pre>
    </div>)}
  </>;
}

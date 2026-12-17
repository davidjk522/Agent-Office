import { useEffect, useRef, useState } from "react";
import type { BriefingTrigger } from "../../../electron/briefing";
import { useOfficeStore } from "../store/officeStore";
import { formatTime } from "./FeedPanel";

const close = () => useOfficeStore.setState({ briefingOpen: false });
const TRIGGER_TEXT: Record<BriefingTrigger, string> = {
  manual: "because you asked",
  scheduled: "at the daily time",
  "sessions-ended": "after the day's last agent session ended",
};
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

/** The briefing button in the header, and the report it opens. `briefingOpen` in the store opens the report from anywhere. */
export function BriefingHud() {
  const known = useOfficeStore((state) => state.briefing !== null);
  const ready = useOfficeStore((state) => state.briefing?.ready === true);
  const open = useOfficeStore((state) => state.briefingOpen);
  return (
    <>
      {known && (
        <button
          type="button"
          className={ready ? "badge" : undefined}
          data-testid="briefing-button"
          aria-haspopup="dialog"
          title={ready ? "A daily briefing was written and has not been opened yet." : "The day's commits, most edited files, agents and open problems."}
          onClick={() => useOfficeStore.setState({ briefingOpen: true })}
        >
          Briefing{ready ? " (new)" : ""}
        </button>
      )}
      {open && <BriefingDialog />}
    </>
  );
}

/** The day's report as Markdown, with copying it, saving it into the project and writing it again. */
function BriefingDialog() {
  const briefing = useOfficeStore((state) => state.briefing);
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState<"" | "load" | "generate" | "save">("load");
  const [error, setError] = useState("");
  const [note, setNote] = useState<{ ok: boolean; message: string } | null>(null);
  const { briefingAct } = useOfficeStore.getState();

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    // Opening it is what makes a waiting briefing no longer new.
    void briefingAct({ action: "status", opened: true }).then((reply) => {
      setBusy("");
      setError(typeof reply === "string" ? reply : "");
    });
  }, []);

  const generate = async () => {
    setBusy("generate");
    setNote(null);
    const reply = await briefingAct({ action: "generate" });
    setBusy("");
    setError(typeof reply === "string" ? reply : "");
  };
  const save = async () => {
    if (!briefing) return;
    setBusy("save");
    setNote(null);
    const reply = await briefingAct({ action: "save", date: briefing.date });
    setBusy("");
    setError(typeof reply === "string" ? reply : "");
    if (typeof reply !== "string") setNote(reply.saved ?? { ok: false, message: "The briefing could not be saved." });
  };
  const copy = async () => {
    if (!briefing?.markdown) return;
    try {
      await navigator.clipboard.writeText(briefing.markdown);
      setNote({ ok: true, message: "Copied the Markdown to the clipboard." });
    } catch {
      setNote({ ok: false, message: "The clipboard could not be reached. Select the text above and copy it." });
    }
  };

  const markdown = briefing?.markdown ?? null;
  const earlier = briefing !== null && markdown !== null && briefing.date !== today();
  const working = busy !== "" || briefing?.generating === true;

  return (
    <dialog className="studio interaction" ref={ref} data-testid="briefing-dialog" onCancel={close} onClose={close} onKeyDown={(event) => event.stopPropagation()}>
      <div className="stack">
        <h2>Daily briefing{briefing ? ` · ${briefing.date}` : ""}</h2>
        {briefing && (
          <p className="hint" role="status" data-testid="briefing-status">
            {markdown === null
              ? "No briefing has been written today yet."
              : `${earlier ? "No briefing has been written today yet; this is the last one. " : ""}${
                  briefing.generatedAt !== undefined ? `Written at ${formatTime(briefing.generatedAt)}${briefing.trigger ? ` ${TRIGGER_TEXT[briefing.trigger]}` : ""}.` : "Written earlier."
                }`}{" "}
            {briefing.briefingTime ? `It is written on its own every day at ${briefing.briefingTime}, and` : "It is written on its own"} 15 minutes after the day&apos;s
            last agent session ended. The daily time is set in Setup.
          </p>
        )}
        {markdown !== null && (
          <pre className="briefing-text" data-testid="briefing-markdown" tabIndex={0}>
            {markdown}
          </pre>
        )}
        {briefing && markdown !== null && (
          <p className="hint">
            {briefing.project
              ? `Saving puts this day's report into DAILY_LOG.md in ${briefing.project}, replacing that day's earlier report if there is one and leaving the rest of the file as it is.`
              : "No project is connected, so there is no folder to save DAILY_LOG.md into. Connect one in Setup."}
          </p>
        )}
        <div className="row">
          <button type="button" disabled={markdown === null} onClick={() => void copy()}>
            Copy Markdown
          </button>
          <button type="button" disabled={markdown === null || working} onClick={() => void save()}>
            {busy === "save" ? "Saving…" : "Save to DAILY_LOG.md"}
          </button>
          <button type="button" className="primary" disabled={working || briefing === null} onClick={() => void generate()}>
            {busy === "generate" || briefing?.generating ? "Writing…" : "Generate now"}
          </button>
          <button type="button" onClick={close}>
            Close
          </button>
        </div>
        {note && (
          <p className={note.ok ? "hint" : "errors"} role={note.ok ? "status" : "alert"} data-testid="briefing-note">
            {note.message}
          </p>
        )}
        {error && (
          <p className="errors" role="alert">
            {error}
          </p>
        )}
      </div>
    </dialog>
  );
}

/** The time of day at which the briefing is written on its own. Lives in Setup. */
export function BriefingSettings() {
  const time = useOfficeStore((state) => state.settings.briefingTime);
  const [draft, setDraft] = useState(time ?? "");
  const [error, setError] = useState("");
  useEffect(() => setDraft(time ?? ""), [time]);
  const save = async (value: string) => {
    const result = await useOfficeStore.getState().run({ type: "updateSettings", settings: { briefingTime: value === "" ? undefined : value } });
    setError(result.ok ? "" : result.errors.join(" "));
  };

  return (
    <section className="stack" data-testid="briefing-settings">
      <h2>Daily briefing</h2>
      <p className="hint">
        A report of the day: commits and merged pull requests, the most edited files, what each agent was observed
        doing, and the bugs and TODO notes still open. It is written when you ask for it (Briefing, at the top), 15
        minutes after the day&apos;s last agent session ended, and at the time set here while Agent Office is running.
      </p>
      <div className="row">
        <label className="inline-field">
          Write it every day at
          <input
            type="time"
            aria-label="Daily briefing time"
            value={draft}
            onChange={(event) => {
              // A half-typed time is empty; only a whole one is a new setting.
              setDraft(event.target.value);
              if (event.target.value) void save(event.target.value);
            }}
          />
        </label>
        {time ? (
          <button type="button" onClick={() => void save("")}>
            Turn off
          </button>
        ) : (
          <span className="hint">Off</span>
        )}
      </div>
      {error && (
        <p className="errors" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

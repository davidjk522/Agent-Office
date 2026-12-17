import { useEffect, useRef, useState, type FormEvent } from "react";
import { classifyRole, pickCharacterId } from "@agent-office/core";
import { CHARACTER_IDS, ROOM_NAMES, type CustomLook, type Direction } from "@agent-office/shared";
import type { ActiveConcept } from "../../../electron/ipc/ambient";
import { builtInLook, characterPreviewUrl } from "../game/assets/placeholderAtlas";
import { activeConcept, useOfficeStore, type CharacterEditor } from "../store/officeStore";
import { PhotoLook } from "./PhotoLook";

const ROLES = ["Developer", "Researcher", "Reviewer", "Tester", "Manager"];
const COLORS = ["#e65656", "#f3ab46", "#f5d757", "#64bd85", "#39bfc4", "#588ee7", "#ac82ed", "#f28aaa"];
const VIEWS: Direction[] = ["down", "left", "up", "right"];
const describeConcept = (concept: ActiveConcept) => concept === "claude" ? "Claude mode" : typeof concept === "string" ? "Classic" : concept.name;
const splitList = (text: string, separator: RegExp) => text.split(separator).map((item) => item.trim()).filter(Boolean);
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
const close = () => useOfficeStore.setState({ editor: null });

function Portrait({ sprite, color, custom, concept }: { sprite: string; color: string; custom?: CustomLook; concept: ActiveConcept }) {
  const [turn, setTurn] = useState(0);
  const [walking, setWalking] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  useEffect(() => {
    if (!walking) return;
    const timer = setInterval(() => setStep((current) => current === 1 ? 2 : 1), 160);
    return () => clearInterval(timer);
  }, [walking]);

  return (
    <div className="portrait">
      <button type="button" aria-label="Turn left" onClick={() => setTurn((turn + 3) % 4)}>‹</button>
      <button type="button" className="pedestal" aria-label="Walk preview" aria-pressed={walking} onClick={() => setWalking(!walking)}>
        <img width={96} height={144} alt="Character preview" src={characterPreviewUrl(sprite, color, VIEWS[turn], walking ? step : 0, custom, concept)} />
        <span>{walking ? "Stand still" : "Try walking"}</span>
      </button>
      <button type="button" aria-label="Turn right" onClick={() => setTurn((turn + 1) % 4)}>›</button>
    </div>
  );
}

export function AgentForm({ editor }: { editor: CharacterEditor }) {
  const agent = editor.mode === "create" ? undefined : editor.agent;
  const removing = editor.mode === "remove";
  const agents = useOfficeStore((state) => state.agents);
  const concept = useOfficeStore((state) => activeConcept(state.concepts));
  const classic = concept === "classic";
  // A concept made from pictures may have fewer characters than there are character ids; they repeat.
  const choices = CHARACTER_IDS.slice(0, typeof concept === "string" ? CHARACTER_IDS.length : concept.characters.length);
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState(() => agent?.id ?? `agent-${crypto.randomUUID().slice(0, 8)}`);
  const [name, setName] = useState(agent?.name ?? "");
  const [role, setRole] = useState(agent?.role ?? "Developer");
  const [parentAgentId, setParentAgentId] = useState(agent?.parentAgentId ?? "");
  const [responsibilities, setResponsibilities] = useState(agent?.responsibilities.join("\n") ?? "");
  const [tools, setTools] = useState(agent?.tools.join(", ") ?? "");
  const [characterId, setCharacterId] = useState(agent?.appearance.characterId ?? "");
  const [color, setColor] = useState(agent?.appearance.color ?? "");
  const [custom, setCustom] = useState<CustomLook | undefined>(agent?.appearance.custom);
  const [description, setDescription] = useState(agent?.jobDescription ?? "");
  const [linked, setLinked] = useState(false);
  const [file, setFile] = useState("");
  const [body, setBody] = useState("");
  const [origin, setOrigin] = useState("");
  const [keepFile, setKeepFile] = useState(false);
  const api = window.agentOffice;
  const [busy, setBusy] = useState(agent && api ? "Loading…" : "");
  const [errors, setErrors] = useState<string[]>([]);
  const sprite = characterId || pickCharacterId(id.trim());
  const shown = choices[Math.max(0, CHARACTER_IDS.findIndex((look) => look === sprite)) % choices.length];
  const room = ROOM_NAMES[classifyRole({ role, name, responsibilities: splitList(responsibilities, /\n/) }).category];

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let active = true;
    if (agent && api) {
      void api.instructionLink(agent.id).then((link) => {
        if (!active) return;
        if (link) {
          setFile(link.file);
          setLinked(true);
          setBody(link.body);
          setOrigin("Saved instructions");
        }
        setBusy("");
      }).catch((error) => {
        if (active) {
          setBusy("Cannot load the project link. Cancel and reopen.");
          setErrors([describe(error)]);
        }
      });
    }
    return () => { active = false; element.close(); };
  }, [agent, api]);

  const choose = async () => {
    if (!api) return;
    setErrors([]);
    try {
      const target = await api.pickProject();
      if (target) setFile(target);
    } catch (error) {
      setErrors([describe(error)]);
    }
  };

  const generate = async () => {
    if (!api) return;
    setErrors([]);
    setBusy("Writing with local AI…");
    try {
      const draft = await api.draft({ role, description });
      setBody(draft.body);
      setOrigin(`AI draft · ${draft.model}`);
    } catch (error) {
      setErrors([`Could not draft instructions. Start Ollama with a local chat model or choose Use my words. ${describe(error)}`]);
    } finally {
      setBusy("");
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!api || busy) return;
    const publish = file && !keepFile && !removing;
    if (publish && !body.trim()) {
      if (!description.trim()) return setErrors(["Describe the mission first or disconnect the project."]);
      return generate();
    }
    setBusy("Saving…");
    try {
      const result = await api.characterChange(editor.mode === "remove" ? {
        type: "removeAgent", agentId: editor.agent.id, keepFile,
      } : {
        type: "saveAgent",
        originalId: agent?.id,
        input: {
          id, name, role, jobDescription: description, source: agent?.source ?? "custom",
          parentAgentId: parentAgentId || null,
          responsibilities: splitList(responsibilities, /\n/),
          tools: splitList(tools, /[,\n]/),
          appearance: { ...(characterId ? { characterId } : {}), ...(color ? { color } : {}), ...(custom ? { custom } : {}) },
        },
        instructions: publish ? { file, body } : undefined,
      });
      if (!result.ok) setErrors(result.errors);
      else {
        const action = removing ? "left the team" : agent ? "updated" : "joined the team";
        const sync = file && !keepFile ? ` · CLAUDE.md ${removing ? "section removed" : "saved"}` : "";
        useOfficeStore.setState({ editor: null, characterMessage: `${name.trim()} ${action}${sync}` });
      }
    } catch (error) {
      setErrors([describe(error)]);
    } finally {
      setBusy("");
    }
  };

  const changeBrief = (update: () => void) => {
    update();
    setBody("");
    setOrigin("");
    setErrors([]);
  };

  return (
    <dialog ref={dialog} className={`studio${removing ? " retire" : ""}`} aria-labelledby="studio-title"
      onCancel={(event) => { event.preventDefault(); if (busy !== "Saving…") close(); }}
      onKeyDown={(event) => event.stopPropagation()}>
      <form className="agent-form" data-testid="agent-form" onSubmit={(event) => void submit(event)}>
        <header className="row spread">
          <h2 id="studio-title">{removing ? "Remove character" : agent ? "Edit character" : "Create character"}</h2>
          {!removing && <span className="badge">{room}</span>}
        </header>
        <fieldset className="studio-content" disabled={!!busy || !api}>
          {removing ? (
            <div className="stack">
              <img width={64} height={96} alt="" src={characterPreviewUrl(sprite, color, "down", 0, custom, concept)} />
                <p>Remove <strong>{name}</strong> from the office? This does not stop an external agent.</p>
                {file && <p>{keepFile ? "Keeping the section in" : "Also removing its section from"} <strong>{file}</strong>.</p>}
            </div>
          ) : (
            <>
              <div className="stack outfit">
                <Portrait sprite={sprite} color={color} custom={custom} concept={concept} />
                <div className="nameplate">{name || "New recruit"} <small>{role}</small></div>
                <fieldset className="character-picker">
                  <legend>Character</legend>
                  <div className="sprite-grid" role="radiogroup" aria-label="Character">
                    {choices.map((look) => {
                      const selected = classic ? !custom && sprite === look : shown === look;
                      return (
                        <button key={look} type="button" role="radio" aria-checked={selected} aria-label={look}
                          className={selected ? "sprite selected" : "sprite"}
                          // A custom look is only drawn in the classic concept, so choosing here leaves it alone elsewhere.
                          onClick={() => { setCharacterId(look); if (classic) setCustom(undefined); }}>
                          <img src={characterPreviewUrl(look, color, "down", 0, undefined, concept)} alt="" width={32} height={48} />
                        </button>
                      );
                    })}
                  </div>
                  <div className="row spread">
                    <button type="button" disabled={choices.length < 2} onClick={() => {
                      const others = choices.filter((look) => look !== shown);
                      setCharacterId(others[Math.floor(Math.random() * others.length)]!);
                      if (typeof concept === "string") setColor(COLORS[Math.floor(Math.random() * COLORS.length)]!);
                      if (classic) setCustom(undefined);
                    }}>Shuffle look</button>
                    <button type="button" onClick={() => {
                      setColor("");
                      setCharacterId(agent?.appearance.characterId ?? "");
                      setCustom(agent?.appearance.custom);
                    }}>Reset look</button>
                  </div>
                </fieldset>
                {!classic && (
                  <p className="hint">
                    Drawn in the concept "{describeConcept(concept)}". Looks from a photo show in Classic only{custom ? "; this agent's is kept" : ""}.
                    {typeof concept !== "string" && " Colors come from the picture."}
                  </p>
                )}
                {typeof concept === "string" && (<>
                <div className="row spread">
                  <label className="inline-field">{classic ? "Shirt color" : "Outfit color"}
                    <input type="color" aria-label={classic ? "Shirt color" : "Outfit color"} value={color || custom?.shirt || "#808080"} onChange={(event) => setColor(event.target.value)} />
                  </label>
                  <button type="button" onClick={() => setColor("")}>Default</button>
                </div>
                <div className="palette">
                  {COLORS.map((value) => <button key={value} type="button" aria-label={value} aria-pressed={value === color}
                    style={{ background: value }} onClick={() => setColor(value)} />)}
                </div>
                </>)}
                {classic && <PhotoLook
                  current={{ ...(custom ?? builtInLook(sprite)), ...(color ? { shirt: color } : {}) }}
                  custom={custom}
                  // A look read from a photo shows the shirt it found, so the earlier shirt color is dropped.
                  onChange={(look, fromPhoto) => { setCustom(look); if (fromPhoto) setColor(""); }}
                />}
              </div>
              <div className="stack profile">
                {agent?.discovered && <p className="hint">Saving keeps this character on your team after its session ends.</p>}
                <div className="pair">
                  <label>Name<input required maxLength={80} value={name} placeholder="Coding Agent" onChange={(event) => setName(event.target.value)} /></label>
                  <label>Id<input required maxLength={64} value={id} disabled={!!agent} onChange={(event) => setId(event.target.value)} /></label>
                </div>
                <label>Role<input required maxLength={80} value={role} onChange={(event) => changeBrief(() => setRole(event.target.value))} /></label>
                <div className="row classes">
                  {ROLES.map((item) => <button key={item} type="button" aria-pressed={role === item}
                    onClick={() => { if (role !== item) changeBrief(() => setRole(item)); }}>{item}</button>)}
                </div>
                <label>Mission · What should this agent do?
                  <textarea rows={4} maxLength={4000} value={description}
                    placeholder="Review each change, reproduce bugs and report findings with file and line numbers."
                    onChange={(event) => changeBrief(() => setDescription(event.target.value))} />
                </label>
                <section className="instruction-card stack">
                  <h2>Project instructions</h2>
                  {!file ? (
                    <>
                      <p className="hint">Optional: link a project to turn the mission into a CLAUDE.md section. Otherwise it stays in the office.</p>
                      <button type="button" onClick={() => void choose()}>Link CLAUDE.md…</button>
                    </>
                  ) : (
                    <>
                      <strong>{file}</strong>
                      {!keepFile && (
                        <>
                          <p className="hint">Generate with local Ollama or use your text. Review before saving. Only this character’s section changes.</p>
                          <div className="row">
                            <button type="button" disabled={!description.trim() || !role.trim()} onClick={() => void generate()}>Generate with AI</button>
                            <button type="button" disabled={!description.trim()} onClick={() => {
                              setBody(description.trim()); setOrigin("Your words · no AI"); setErrors([]);
                            }}>Use my words</button>
                          </div>
                          {origin && <label>{origin}
                            <textarea aria-label="Instruction draft" rows={5} maxLength={6000} value={body} onChange={(event) => setBody(event.target.value)} />
                          </label>}
                        </>
                      )}
                      {!linked && <button type="button" onClick={() => { setFile(""); setErrors([]); }}>Disconnect project</button>}
                    </>
                  )}
                </section>
                <label>Reports to
                  <select value={parentAgentId} onChange={(event) => setParentAgentId(event.target.value)}>
                    <option value="">Nobody</option>
                    {agents.filter((candidate) => candidate.id !== agent?.id).map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
                    ))}
                  </select>
                </label>
                <details>
                  <summary>Responsibilities &amp; tools</summary>
                  <label>Responsibilities (one per line)
                    <textarea rows={3} value={responsibilities} onChange={(event) => setResponsibilities(event.target.value)} />
                  </label>
                  <label>Tools (comma separated)
                    <input value={tools} placeholder="Read, Edit, Bash" onChange={(event) => setTools(event.target.value)} />
                  </label>
                </details>
              </div>
            </>
          )}
          {linked && <label className="inline-field unlink">
            <input type="checkbox" checked={keepFile} onChange={(event) => { setKeepFile(event.target.checked); setErrors([]); }} />
            {removing ? "Keep the section in CLAUDE.md" : "Unlink on save and keep the file unchanged"}
          </label>}
        </fieldset>
        {!api && <p role="alert">The desktop app is required.</p>}
        {errors.length > 0 && <ul className="errors" role="alert">{errors.map((message) => <li key={message}>{message}</li>)}</ul>}
        <footer className="row">
          <span role="status">{busy || (!removing && file && !keepFile && body.trim() ? "Will update CLAUDE.md" : "")}</span>
          <button type="button" disabled={busy === "Saving…"} onClick={close}>Cancel</button>
          <button type="submit" className={removing ? "danger" : "primary"} disabled={!!busy || !api}>
            {removing ? "Confirm removal" : file && !keepFile && !body.trim() ? "Draft with AI & review" : agent ? "Save agent" : "Add agent"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

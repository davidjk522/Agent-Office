import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent } from "react";
import { CONCEPT_SPRITE_HEIGHT, CONCEPT_SPRITE_WIDTH, DIRECTIONS, MAX_CONCEPT_CHARACTERS, type Direction } from "@agent-office/shared";
import type { ConceptSprite } from "../../../electron/characterConcepts";
import { paintPicture } from "../game/assets/conceptArt";
import type { PhotoPixels, Rect } from "../game/assets/photoLook";
import { BACKGROUND_STRENGTH, castFromBox, castFromPicture, type CastMember } from "../game/assets/pictureCast";
import { useOfficeStore } from "../store/officeStore";

/** Enough for eight characters side by side to keep several pixels for each pixel of their sprite. */
const MAX_SIDE = 800;
const MAX_FILE_BYTES = 40 * 1024 * 1024;
const MAX_SHOWN_HEIGHT = 300;
const VIEW_NAMES: Record<Direction, string> = { up: "back", down: "front", left: "left", right: "right" };

/** `box` is where the character is in the open picture, `marked` whether the user drew it. */
type Draft = { key: number; sprite: ConceptSprite; box: Rect | null; marked: boolean };

function SpriteView({ sprite, direction, frame, scale }: { sprite: ConceptSprite; direction: Direction; frame: 0 | 1 | 2; scale: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, CONCEPT_SPRITE_WIDTH, CONCEPT_SPRITE_HEIGHT);
    paintPicture((color, x, y, w = 1, h = 1) => {
      context.fillStyle = color;
      context.fillRect(x, y, w, h);
    }, sprite, direction, frame);
  }, [sprite, direction, frame]);
  return (
    <canvas ref={canvas} className="sprite-view" width={CONCEPT_SPRITE_WIDTH} height={CONCEPT_SPRITE_HEIGHT} role="img" aria-label={VIEW_NAMES[direction]}
      style={{ width: CONCEPT_SPRITE_WIDTH * scale, height: CONCEPT_SPRITE_HEIGHT * scale }} />
  );
}

/**
 * Makes a concept from the user's own pictures. A picture is decoded into a canvas in this window
 * and measured there; it is not sent or kept anywhere. Only the small sprites are saved.
 */
export function ConceptStudio({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const nextKey = useRef(1);
  const request = useRef(0);
  const [name, setName] = useState("");
  const [picture, setPicture] = useState<PhotoPixels | null>(null);
  const [strength, setStrength] = useState(BACKGROUND_STRENGTH.initial);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [marking, setMarking] = useState<Rect | null>(null);
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const timer = setInterval(() => setStep((current) => (current === 1 ? 2 : 1)), 220);
    return () => { request.current++; clearInterval(timer); element.close(); };
  }, []);

  const draft = ({ sprite, box }: CastMember, marked: boolean): Draft => ({ key: nextKey.current++, sprite, box, marked });
  const limited = (all: Draft[]) => {
    if (all.length > MAX_CONCEPT_CHARACTERS) setMessage(`A concept holds ${MAX_CONCEPT_CHARACTERS} characters; the rest were left out.`);
    return all.slice(0, MAX_CONCEPT_CHARACTERS);
  };

  const load = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const ticket = ++request.current;
    setError("");
    setMessage("");
    if (file.size > MAX_FILE_BYTES) return setError(`"${file.name}" is too large to use.`);
    setBusy(true);
    let bitmap: ImageBitmap | undefined;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const element = canvas.current;
      if (ticket !== request.current || !element) return;
      const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
      const width = Math.round(bitmap.width * scale);
      const height = Math.round(bitmap.height * scale);
      if (Math.min(width, height) < 16) return setError(`"${file.name}" is too small to make characters from.`);
      const context = element.getContext("2d", { willReadFrequently: true });
      if (!context) return setError("This window cannot draw the picture.");
      element.width = width;
      element.height = height;
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, width, height);
      const pixels = context.getImageData(0, 0, width, height);
      const found = castFromPicture(pixels);
      setPicture(pixels);
      setStrength(BACKGROUND_STRENGTH.initial);
      // Characters made from earlier pictures stay; their boxes belonged to those pictures.
      setDrafts(limited([...drafts.map((item) => ({ ...item, box: null })), ...found.map((member) => draft(member, false))]));
      if (found.length === 0) setMessage("No separate characters were found. Drag a box around each character in the picture.");
    } catch {
      if (ticket === request.current) setError(`"${file.name}" could not be opened as an image.`);
    } finally {
      bitmap?.close();
      if (ticket === request.current) setBusy(false);
    }
  };

  /** Reads the open picture again; what came from earlier pictures is left alone. */
  const changeStrength = (value: number) => {
    setStrength(value);
    if (!picture) return;
    setMessage("");
    const marked = drafts.flatMap((item) => {
      if (!item.box || !item.marked) return [];
      const again = castFromBox(picture, item.box, value);
      // The box stays the one the user drew, so reading again never shrinks it.
      return again ? [{ ...item, sprite: again.sprite }] : [item];
    });
    const found = castFromPicture(picture, value).map((member) => draft(member, false));
    if (found.length + marked.length === 0) setMessage("No separate characters were found. Drag a box around each character in the picture.");
    setDrafts(limited([...drafts.filter((item) => !item.box), ...marked, ...found]));
  };

  const pointIn = (event: PointerEvent<HTMLElement>) => {
    const shown = canvas.current!.getBoundingClientRect();
    const along = (value: number, size: number) => Math.min(size, Math.max(0, value * size));
    return {
      x: along((event.clientX - shown.left) / shown.width, picture!.width),
      y: along((event.clientY - shown.top) / shown.height, picture!.height),
    };
  };
  const boxTo = (event: PointerEvent<HTMLElement>): Rect => {
    const from = drag.current!;
    const to = pointIn(event);
    return { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
  };
  const endMarking = (event: PointerEvent<HTMLElement>) => {
    if (!drag.current || !picture) return;
    const box = boxTo(event);
    drag.current = null;
    setMarking(null);
    if (box.width < 12 || box.height < 12) return;
    setMessage("");
    const member = castFromBox(picture, box, strength);
    if (!member) return setMessage("Nothing was found in that box.");
    if (drafts.length >= MAX_CONCEPT_CHARACTERS) return setMessage(`A concept holds ${MAX_CONCEPT_CHARACTERS} characters. Remove one first.`);
    setDrafts([...drafts, draft({ ...member, box }, true)]);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || drafts.length === 0) return;
    setBusy(true);
    const problem = await useOfficeStore.getState().conceptAct({ action: "add", name, characters: drafts.map(({ sprite }) => sprite) });
    setBusy(false);
    if (problem) setError(problem);
    else onClose();
  };

  const place = ({ x, y, width, height }: Rect) => ({
    left: `${(x / picture!.width) * 100}%`, top: `${(y / picture!.height) * 100}%`,
    width: `${(width / picture!.width) * 100}%`, height: `${(height / picture!.height) * 100}%`,
  });
  const views = useMemo(() => DIRECTIONS.filter((direction) => direction !== "down"), []);

  return (
    <dialog ref={dialog} className="studio concept-studio" aria-labelledby="concept-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }} onKeyDown={(event) => event.stopPropagation()}>
      <form className="agent-form" data-testid="concept-form" onSubmit={(event) => void submit(event)}>
        <header className="row spread"><h2 id="concept-title">New character concept</h2></header>
        <div className="studio-content">
          <div className="stack">
            <p className="hint">
              Choose a picture with one or more characters, best on a plain or transparent background. Each one is
              redrawn as an office character. The picture is read in this window only and is never uploaded or saved.
            </p>
            <div className="row">
              <button type="button" disabled={busy} onClick={() => fileInput.current?.click()}>
                {picture ? "Add another picture…" : "Choose picture…"}
              </button>
              <input ref={fileInput} type="file" accept="image/*" hidden data-testid="concept-picture-input" onChange={(event) => void load(event)} />
            </div>
            <div className="photo-stage marking" hidden={!picture} style={picture ? {
              width: `min(100%, ${Math.round((MAX_SHOWN_HEIGHT * picture.width) / picture.height)}px)`,
              aspectRatio: `${picture.width} / ${picture.height}`,
            } : undefined}
              onPointerDown={(event) => {
                if (event.button !== 0 || !picture) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = pointIn(event);
              }}
              onPointerMove={(event) => { if (drag.current) setMarking(boxTo(event)); }}
              onPointerUp={endMarking}
              onPointerCancel={() => { drag.current = null; setMarking(null); }}>
              <canvas ref={canvas} role="img" aria-label="The chosen picture with a box around each character" />
              {picture && drafts.map((item, index) => item.box && (
                <div key={item.key} className="photo-guide" style={place(item.box)}><span>{index + 1}</span></div>
              ))}
              {picture && marking && <div className="photo-guide drawing" style={place(marking)} />}
            </div>
            {picture && (
              <>
                <p className="hint">Is a character missing or stuck to another? Drag a box around it.</p>
                <label className="photo-slider">Background
                  <input type="range" aria-label="Background removal strength" min={BACKGROUND_STRENGTH.min} max={BACKGROUND_STRENGTH.max} step={1}
                    value={strength} onChange={(event) => changeStrength(Number(event.target.value))} />
                </label>
                <p className="hint">Move right if background is left around the characters, left if parts of them are missing.</p>
              </>
            )}
            {message && <p className="hint" role="status">{message}</p>}
          </div>
          <div className="stack">
            <label>Name<input required maxLength={40} value={name} placeholder="Chiikawa mode" onChange={(event) => setName(event.target.value)} /></label>
            <h2>Characters · {drafts.length} of {MAX_CONCEPT_CHARACTERS}</h2>
            {drafts.length === 0 && <p className="hint">The characters appear here, with the side and back views made from them.</p>}
            <ul className="concept-drafts">
              {drafts.map((item, index) => (
                <li key={item.key}>
                  <SpriteView sprite={item.sprite} direction="down" frame={step} scale={2} />
                  <div className="row">
                    {views.map((direction) => <SpriteView key={direction} sprite={item.sprite} direction={direction} frame={0} scale={1} />)}
                  </div>
                  <button type="button" aria-label={`Remove character ${index + 1}`} onClick={() => {
                    setMessage("");
                    setDrafts(drafts.filter((other) => other !== item));
                  }}>Remove {index + 1}</button>
                </li>
              ))}
            </ul>
          </div>
        </div>
        {error && <p className="errors" role="alert">{error}</p>}
        <footer className="row">
          <span role="status">{busy ? "Working…" : ""}</span>
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || drafts.length === 0 || !name.trim()}>Save and use</button>
        </footer>
      </form>
    </dialog>
  );
}

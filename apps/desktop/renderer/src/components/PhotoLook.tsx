import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from "react";
import { HAIR_STYLES, type CustomLook, type HairStyle } from "@agent-office/shared";
import {
  analyzePhoto,
  clampFrame,
  defaultFrame,
  lookFromReading,
  minFrameSize,
  photoRegions,
  type FaceFrame,
  type PhotoPart,
  type PhotoReading,
  type Rect,
} from "../game/assets/photoLook";
import { characterPreviewUrl } from "../game/assets/placeholderAtlas";

/** A photo is shrunk to this many pixels on its longer side: plenty for measuring colors. */
const MAX_SIDE = 384;
const MAX_FILE_BYTES = 40 * 1024 * 1024;
/** The photo is never shown taller than this, so the frame controls stay in view. */
const MAX_SHOWN_HEIGHT = 260;

const HAIR_LABELS: Record<HairStyle, string> = { bald: "Bald", cropped: "Cropped", short: "Short", bob: "Bob", long: "Long" };
const COLOR_FIELDS = [["skin", "Skin"], ["hair", "Hair"], ["pants", "Trousers"]] as const;
const PARTS: ReadonlyArray<[part: PhotoPart, label: string, read: string]> = [
  ["skin", "Skin", "read inside the square."],
  ["hair", "Hair color", "read above the square."],
  ["hairStyle", "Hair length", "estimated beside the face. Check it."],
  ["shirt", "Shirt", "read below the square."],
];

type Drag = { mode: "move" | "resize"; x: number; y: number; frame: FaceFrame; scale: number };

/**
 * Makes a character look from a photo of a person. The photo is decoded into a canvas here in the
 * window and measured there; it is not sent, written or kept anywhere. Only the look leaves this
 * component, through `onChange`.
 */
export function PhotoLook({ current, custom, onChange }: {
  /** The look on show now. Whatever a photo cannot provide stays as it is here. */
  current: CustomLook;
  /** The custom look in use, or undefined while a built-in character is. */
  custom: CustomLook | undefined;
  /** Receives a look read from a photo (`fromPhoto`) or one adjusted by hand. */
  onChange(look: CustomLook, fromPhoto: boolean): void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const drag = useRef<Drag | null>(null);
  const request = useRef(0);
  const [photo, setPhoto] = useState<{ width: number; height: number } | null>(null);
  const [frame, setFrame] = useState<FaceFrame>({ x: 0, y: 0, size: 1 });
  const [reading, setReading] = useState<PhotoReading | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = canvas.current;
    return () => {
      // Closing the studio drops the photo's pixels at once.
      request.current++;
      if (element) element.width = element.height = 0;
    };
  }, []);

  const load = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const ticket = ++request.current;
    setError("");
    if (file.size > MAX_FILE_BYTES) return setError(`"${file.name}" is too large to use as a photo.`);

    setLoading(true);
    let bitmap: ImageBitmap | undefined;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const element = canvas.current;
      if (ticket !== request.current || !element) return;
      const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
      const width = Math.round(bitmap.width * scale);
      const height = Math.round(bitmap.height * scale);
      if (Math.min(width, height) < 16) return setError(`"${file.name}" is too small or too narrow to read a face from.`);
      const context = element.getContext("2d", { willReadFrequently: true });
      if (!context) return setError("This window cannot draw the photo.");
      element.width = width;
      element.height = height;
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, width, height);
      setPhoto({ width, height });
      setFrame(defaultFrame(width, height));
      setReading(null);
    } catch {
      if (ticket === request.current) setError(`"${file.name}" could not be opened as an image.`);
    } finally {
      bitmap?.close();
      if (ticket === request.current) setLoading(false);
    }
  };

  const discard = () => {
    request.current++;
    if (canvas.current) canvas.current.width = canvas.current.height = 0;
    setPhoto(null);
    setReading(null);
    setLoading(false);
    setError("");
  };

  const generate = () => {
    const context = canvas.current?.getContext("2d", { willReadFrequently: true });
    if (!context || !photo) return;
    const result = analyzePhoto(context.getImageData(0, 0, photo.width, photo.height), frame);
    setReading(result);
    if (result.skin) onChange(lookFromReading(result, current), true);
  };

  const place = (next: FaceFrame) => {
    if (photo) setFrame(clampFrame(next, photo.width, photo.height));
  };
  const beginDrag = (mode: Drag["mode"]) => (event: PointerEvent<HTMLElement>) => {
    const shown = canvas.current?.getBoundingClientRect();
    if (event.button !== 0 || !photo || !shown?.width) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { mode, x: event.clientX, y: event.clientY, frame, scale: photo.width / shown.width };
  };
  const continueDrag = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current;
    if (!start) return;
    const dx = (event.clientX - start.x) * start.scale;
    const dy = (event.clientY - start.y) * start.scale;
    place(start.mode === "move"
      ? { ...start.frame, x: start.frame.x + dx, y: start.frame.y + dy }
      : { ...start.frame, size: start.frame.size + Math.max(dx, dy) });
  };
  const endDrag = () => { drag.current = null; };

  const percent = ({ x, y, width, height }: Rect) => photo ? {
    left: `${(x / photo.width) * 100}%`,
    top: `${(y / photo.height) * 100}%`,
    width: `${(width / photo.width) * 100}%`,
    height: `${(height / photo.height) * 100}%`,
  } : undefined;
  const regions = photoRegions(frame);
  const slider = (label: string, value: number, min: number, max: number, next: (value: number) => FaceFrame) => (
    <label className="photo-slider">{label}
      <input type="range" min={min} max={Math.max(min, max)} step={1} value={value} disabled={max <= min}
        onChange={(event) => place(next(Number(event.target.value)))} />
    </label>
  );

  return (
    <fieldset className="character-picker photo-look"
      // Enter in a slider would otherwise submit the whole form.
      onKeyDown={(event) => { if (event.key === "Enter" && (event.target as HTMLElement).matches("input[type=range]")) event.preventDefault(); }}>
      <legend>Look from a photo</legend>
      <p className="hint">
        Choose a photo of a person and mark the face; its skin, hair and shirt colors become a character in the
        office style. The photo is read in this window only. It is never uploaded or saved, only the look is.
      </p>
      <div className="row">
        <button type="button" disabled={loading} onClick={() => fileInput.current?.click()}>
          {loading ? "Opening…" : photo ? "Change photo…" : "Choose photo…"}
        </button>
        {photo && <button type="button" onClick={discard}>Remove photo</button>}
        <input ref={fileInput} type="file" accept="image/*" hidden data-testid="look-photo-input" onChange={(event) => void load(event)} />
      </div>
      {error && <p className="errors" role="alert">{error}</p>}

      <div className="photo-stage" hidden={!photo} style={photo ? {
        width: `min(100%, ${Math.round((MAX_SHOWN_HEIGHT * photo.width) / photo.height)}px)`,
        aspectRatio: `${photo.width} / ${photo.height}`,
      } : undefined}>
        <canvas ref={canvas} role="img" aria-label="The chosen photo with a square marking the face" />
        {photo && (
          <>
            <div className="face-frame" style={percent({ x: frame.x, y: frame.y, width: frame.size, height: frame.size })}
              onPointerDown={beginDrag("move")} onPointerMove={continueDrag} onPointerUp={endDrag}
              onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
              <span className="face-frame-handle" onPointerDown={beginDrag("resize")} />
            </div>
            <div className="photo-guide" style={percent(regions.skin)}><span>skin</span></div>
            <div className="photo-guide" style={percent(regions.hair)}><span>hair</span></div>
            {regions.sides.map((side, index) => <div key={index} className="photo-guide" style={percent(side)} />)}
            <div className="photo-guide" style={percent(regions.shirt)}><span>shirt</span></div>
          </>
        )}
      </div>

      {photo && (
        <>
          <p className="hint">Fit the square to the face, from hairline to chin: drag it, drag its corner, or use the sliders.</p>
          {slider("Left / right", frame.x, 0, photo.width - frame.size, (x) => ({ ...frame, x }))}
          {slider("Up / down", frame.y, 0, photo.height - frame.size, (y) => ({ ...frame, y }))}
          {slider("Size", frame.size, minFrameSize(photo.width, photo.height), Math.min(photo.width, photo.height), (size) => ({
            x: frame.x + (frame.size - size) / 2,
            y: frame.y + (frame.size - size) / 2,
            size,
          }))}
          <button type="button" className="primary" onClick={generate}>Create look from photo</button>
        </>
      )}

      {/* A reading belongs to the custom look it produced; it goes when a built-in character is chosen. */}
      {reading && (custom || !reading.skin) && (
        <ul className="photo-reading" role="status">
          {PARTS.map(([part, label, read]) => {
            const problem = reading.problems[part];
            return (
              <li key={part} className={problem ? "missed" : undefined}>
                {label}: {problem ? `not read, so it stays as it was. ${problem}` : read}
              </li>
            );
          })}
          {!reading.skin && <li className="missed">Nothing was changed. Put the square on the face and try again.</li>}
        </ul>
      )}

      {custom && (
        <>
          <div className="photo-adjust">
            <img src={characterPreviewUrl("char-01", undefined, "down", 0, current)} alt="Custom look" width={48} height={72} />
            <div className="look-colors">
              {COLOR_FIELDS.map(([key, label]) => (
                <label key={key} className="inline-field">{label}
                  <input type="color" value={custom[key]} onChange={(event) => onChange({ ...custom, [key]: event.target.value }, false)} />
                </label>
              ))}
            </div>
            <div className="row classes" role="group" aria-label="Hair style">
              {HAIR_STYLES.map((style) => (
                <button key={style} type="button" aria-pressed={custom.hairStyle === style}
                  onClick={() => onChange({ ...custom, hairStyle: style }, false)}>{HAIR_LABELS[style]}</button>
              ))}
            </div>
          </div>
          <p className="hint">
            Custom look in use. Shirt color above changes its shirt, and Default there brings back the shirt of this
            look. Trousers are not read from photos. Choosing a character above discards the custom look.
          </p>
        </>
      )}
    </fieldset>
  );
}

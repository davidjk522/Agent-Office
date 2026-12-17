import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WidgetAgent, WidgetState } from "../../../electron/ipc/ambient";
import { characterPreviewUrl, createPlaceholderAtlas } from "../game/assets/placeholderAtlas";
import "./widget.css";

function Desk({ width, height }: NonNullable<WidgetAgent["desk"]>) {
  const image = useMemo(() => {
    const atlas = createPlaceholderAtlas();
    const canvas = atlas.furniture("desk", width, height).source.resource as HTMLCanvasElement;
    const url = canvas.toDataURL();
    atlas.destroy();
    return url;
  }, [width, height]);
  return <img className="ambient-desk" src={image} alt="" />;
}

export function AmbientWidget() {
  const api = window.agentOffice?.ambient;
  const [state, setState] = useState<WidgetState>({ mode: "off", agents: [] });
  const cursor = useRef({ x: -1, y: -1 });
  const interactive = useRef(false);
  const hitTest = () => {
    const { x, y } = cursor.current;
    const hit = !!document.elementFromPoint(x, y)?.closest("button");
    if (hit === interactive.current) return;
    interactive.current = hit;
    api?.hitTest(hit);
  };
  // An approval can disappear under a stationary pointer.
  useLayoutEffect(hitTest, [state]);
  useEffect(() => {
    const unsubscribe = api?.onWidget(setState);
    const move = (event: MouseEvent) => {
      cursor.current = { x: event.clientX, y: event.clientY };
      hitTest();
    };
    const leave = () => {
      cursor.current = { x: -1, y: -1 };
      hitTest();
    };
    document.addEventListener("mousemove", move);
    document.documentElement.addEventListener("mouseleave", leave);
    return () => {
      unsubscribe?.();
      document.removeEventListener("mousemove", move);
      document.documentElement.removeEventListener("mouseleave", leave);
    };
  }, [api]);

  const focus = state.mode === "focus";
  const count = state.agents.length;
  const rows = count <= 12 ? 1 : count <= 40 ? 2 : count <= 100 ? 3 : 4;
  const columns = Math.max(1, Math.ceil(count / rows));
  const size = focus ? 56 : Math.min(36, Math.floor(560 / columns), Math.floor((117 / rows - 13) / 1.5));
  return (
    <div
      className={`ambient-widget ${state.mode}`}
      style={{ gridTemplateColumns: `repeat(${columns}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}
    >
      {state.agents.map(({ id, appearance, name, status, approval, paused, desk }) => {
        const label = `${name} · ${paused ? "paused" : status}${approval ? " · approval required" : ""}`;
        const open = () => api?.openAgent(id);
        return (
          <div className="ambient-cell" key={id}>
            {approval && (
              <button className="ambient-approval" type="button" aria-label={`Review approval for ${name}`}
                title={label} onClick={open} style={rows > 1 ? { fontSize: 10, lineHeight: 1, padding: 0 } : undefined}>
                {focus || count <= 8 ? "Review!" : "!"}
              </button>
            )}
            <button className="ambient-avatar" type="button" title={label} aria-label={label} onClick={open}
              data-status={paused ? "waiting" : status} style={{ width: size, height: size * 1.5 }}>
              <img src={characterPreviewUrl(appearance.characterId, appearance.color, "down", 0, appearance.custom, state.concept)} alt="" draggable={false} />
              {paused && <strong>Ⅱ</strong>}
            </button>
            {desk && <Desk {...desk} />}
            {rows === 1 && <span>{focus ? `${name} · ${paused ? "paused" : status}` : name}</span>}
          </div>
        );
      })}
    </div>
  );
}

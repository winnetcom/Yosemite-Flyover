import { useEffect, useRef, useState } from "react";
import { createTouch, type FlyoverApi, type HudSnapshot } from "@/game/types";

const INITIAL: HudSnapshot = {
  alt: 0,
  agl: 0,
  speed: 0,
  cruise: 42,
  zoom: 1,
  heading: 90,
  headingText: "E",
  waypoint: "Tunnel View",
  tod: "golden",
  todLabel: "Golden hour",
  muted: false,
  boosting: false,
  engaged: false,
};

const DIRS: [string, number][] = [
  ["N", 0],
  ["NE", 45],
  ["E", 90],
  ["SE", 135],
  ["S", 180],
  ["SW", 225],
  ["W", 270],
  ["NW", 315],
];

export function FlyoverApp() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const apiRef = useRef<FlyoverApi | null>(null);
  const touch = useRef(createTouch()).current;
  const knob = useRef<HTMLElement>(null);
  const stickId = useRef<number | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL);
  const [engaged, setEngaged] = useState(false);
  const [locked, setLocked] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const [places, setPlaces] = useState<{ id: string; name: string; saved?: boolean }[]>([]);
  const [placesOpen, setPlacesOpen] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [placeName, setPlaceName] = useState("");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let dead = false;
    let api: FlyoverApi | null = null;
    void import("@/game/flyover").then(async ({ createFlyover }) => {
      if (dead || !canvasRef.current) return;
      const created = await createFlyover(canvasRef.current, touch, {
        onHud: (h) => {
          if (!dead) setHud(h);
        },
        onEngage: () => {
          if (!dead) setEngaged(true);
        },
        onFail: (m) => {
          if (!dead) setFail(m);
        },
        onPlaces: (list) => {
          if (!dead) setPlaces(list);
        },
      });
      if (dead) {
        created.dispose();
        return;
      }
      api = created;
      apiRef.current = created;
    });
    return () => {
      dead = true;
      api?.dispose();
      apiRef.current = null;
    };
  }, [touch]);

  useEffect(() => {
    const sync = () => setLocked(document.pointerLockElement === canvasRef.current);
    document.addEventListener("pointerlockchange", sync);
    return () => document.removeEventListener("pointerlockchange", sync);
  }, []);

  function stop() {
    apiRef.current?.halt();
    placeKnob(0, 0);
    touch.up = 0;
    touch.boost = false;
  }

  function look() {
    const canvas = canvasRef.current;
    apiRef.current?.engage();
    if (!canvas) return;
    const lock = canvas.requestPointerLock();
    void lock?.catch(() => {});
  }

  function placeKnob(dx: number, dy: number) {
    touch.ax = dx;
    touch.ay = -dy;
    if (knob.current) knob.current.style.transform = `translate(${dx * 34}px, ${dy * 34}px)`;
  }

  function stickMove(e: React.PointerEvent<HTMLDivElement>) {
    if (stickId.current !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    let dx = (e.clientX - (rect.left + rect.width / 2)) / (rect.width * 0.36);
    let dy = (e.clientY - (rect.top + rect.height / 2)) / (rect.height * 0.36);
    const len = Math.hypot(dx, dy);
    if (len > 1) {
      dx /= len;
      dy /= len;
    }
    if (len < 0.28) {
      placeKnob(0, 0);
      return;
    }
    placeKnob(dx, dy);
  }

  function stickRelease(e: React.PointerEvent<HTMLDivElement>) {
    if (stickId.current !== e.pointerId) return;
    stickId.current = null;
    if (Math.hypot(touch.ax, touch.ay) < 0.28) placeKnob(0, 0);
  }

  const hdg = Math.round(hud.heading).toString().padStart(3, "0");

  return (
    <div className={engaged ? (showInfo ? "fly-root is-on show-info" : "fly-root is-on") : "fly-root"}>
      <canvas ref={canvasRef} className="fly-canvas" />
      <div className="vignette" />
      <div className="crosshair" />
      <header className="hud-top">
        <div className="wordmark">
          <strong>Yosemite Flyover</strong>
          <button type="button" className="place-name" onClick={() => setShowInfo((v) => !v)}>
            {hud.waypoint}
          </button>
        </div>
        <div className="compass" aria-hidden="true">
          <div className="compass-caret" />
          {DIRS.map(([label, deg]) => {
            let delta = deg - hud.heading;
            delta = ((delta + 540) % 360) - 180;
            if (Math.abs(delta) > 72) return null;
            return (
              <span key={label} className="compass-mark" style={{ transform: `translateX(${delta * 2.15}px)` }}>
                {label}
              </span>
            );
          })}
        </div>
        <div className="hud-right">
          <div className="alt-readout" aria-live="polite">
            <span>Altitude</span>
            <strong>{hud.alt.toLocaleString()} m</strong>
            <em>{hud.agl} m above ground</em>
          </div>
          <button type="button" className="stop" onClick={stop}>
            Stop
          </button>
          <div className="hud-actions">
          <button type="button" onClick={() => setPlacesOpen((v) => !v)} data-on={placesOpen ? "true" : "false"}>
            Places
          </button>
          <button type="button" onClick={() => apiRef.current?.cycleLight()} data-on="true">
            {hud.todLabel}
          </button>
          <button type="button" onClick={() => apiRef.current?.toggleMute()} data-on={hud.muted ? "true" : "false"}>
            {hud.muted ? "Sound off" : "Sound"}
          </button>
          </div>
        </div>
      </header>
      {placesOpen ? (
        <div className="places">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = placeName.trim();
              if (!name) return;
              apiRef.current?.savePlace(name);
              setPlaceName("");
            }}
          >
            <input
              value={placeName}
              placeholder="Name this view"
              maxLength={40}
              aria-label="Place name"
              onChange={(e) => setPlaceName(e.target.value)}
            />
            <button type="submit">Save</button>
          </form>
          <div className="places-list">
            {places.map((p) => (
              <div className="place-row" key={p.id}>
                <button
                  type="button"
                  data-on={p.name === hud.waypoint ? "true" : "false"}
                  onClick={() => {
                    apiRef.current?.goTo(p.id);
                    setPlacesOpen(false);
                  }}
                >
                  {p.name}
                </button>
                {p.saved ? (
                  <button
                    type="button"
                    className="drop"
                    aria-label={`Remove ${p.name}`}
                    onClick={() => apiRef.current?.removePlace(p.id)}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {showInfo ? (
        <dl className="telem">
        <dt>ALT</dt>
        <dd>{hud.alt} m</dd>
        <dt>AGL</dt>
        <dd>{hud.agl} m</dd>
        <dt>SPD</dt>
        <dd>
          {hud.speed.toFixed(1)}
          {hud.boosting ? <em> boost</em> : null}
        </dd>
        <dt>HDG</dt>
        <dd>
          {hud.headingText} {hdg}°
        </dd>
        <dt>CRZ</dt>
        <dd>{Math.round(hud.cruise)} m/s</dd>
        <dt>ZOOM</dt>
        <dd>{hud.zoom.toFixed(1)}×</dd>
      </dl>
      ) : null}
      {!engaged ? (
        <section className="gate">
          <h1>Yosemite Flyover</h1>
          <p>Arcade drone — personal prototype</p>
          <button type="button" onClick={look}>
            Click to fly
          </button>
          <dl className="keys">
            <dt>Mouse</dt>
            <dd>look</dd>
            <dt>W A S D</dt>
            <dd>fly and strafe</dd>
            <dt>Space Q / C E</dt>
            <dd>up / down</dd>
            <dt>Shift · scroll</dt>
            <dd>boost · speed</dd>
            <dt>Pinch</dt>
            <dd>zoom the camera</dd>
            <dt>N · L · M</dt>
            <dd>places key · light · mute</dd>
          </dl>
        </section>
      ) : null}
      {engaged && !locked && !fail ? (
        <button type="button" className="resume" onClick={look}>
          Click to look
        </button>
      ) : null}
      {fail ? <p className="fail">{fail}</p> : null}
      <p className="legend">Esc releases the mouse · stay above the granite</p>
      <div className="touch-controls">
        <div
          className="stick"
          onPointerDown={(e) => {
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            stickId.current = e.pointerId;
            apiRef.current?.engage();
            stickMove(e);
          }}
          onPointerMove={stickMove}
          onPointerUp={stickRelease}
          onPointerCancel={stickRelease}
        >
          <i ref={knob} />
        </div>
        <div className="pad">
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              touch.up = 1;
            }}
            onPointerUp={() => {
              touch.up = 0;
            }}
            onPointerCancel={() => {
              touch.up = 0;
            }}
          >
            ↑ Up
          </button>
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              touch.up = -1;
            }}
            onPointerUp={() => {
              touch.up = 0;
            }}
            onPointerCancel={() => {
              touch.up = 0;
            }}
          >
            ↓ Down
          </button>
          <button
            type="button"
            className="boost"
            onPointerDown={(e) => {
              e.stopPropagation();
              touch.boost = true;
            }}
            onPointerUp={() => {
              touch.boost = false;
            }}
            onPointerCancel={() => {
              touch.boost = false;
            }}
          >
            Boost
          </button>
          <button type="button" onClick={() => apiRef.current?.nudgeCruise(-1)}>
            {"<"} Slower
          </button>
          <button type="button" onClick={() => apiRef.current?.nudgeCruise(1)}>
            Faster {">"}
          </button>
        </div>
      </div>
    </div>
  );
}

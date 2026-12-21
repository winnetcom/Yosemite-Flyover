export type TimeOfDay = "golden" | "midday" | "dusk";

export type TouchState = {
  /** Strafe. -1 left, +1 right. */
  ax: number;
  /** Forward. -1 back, +1 forward. */
  ay: number;
  /** Climb. -1 down, +1 up. */
  up: number;
  boost: boolean;
  /** Look deltas in pixels, consumed by the sim each frame. */
  lookX: number;
  lookY: number;
};

export type HudSnapshot = {
  alt: number;
  agl: number;
  speed: number;
  cruise: number;
  /** 1 is the normal lens. Higher is zoomed in. */
  zoom: number;
  heading: number;
  headingText: string;
  waypoint: string;
  tod: TimeOfDay;
  todLabel: string;
  muted: boolean;
  boosting: boolean;
  engaged: boolean;
};

export type FlyoverApi = {
  dispose: () => void;
  engage: () => void;
  next: () => void;
  cycleLight: () => void;
  toggleMute: () => void;
  nudgeCruise: (dir: number) => void;
  halt: () => void;
  goTo: (id: string) => void;
  savePlace: (name: string) => void;
  removePlace: (id: string) => void;
};

export function createTouch(): TouchState {
  return { ax: 0, ay: 0, up: 0, boost: false, lookX: 0, lookY: 0 };
}

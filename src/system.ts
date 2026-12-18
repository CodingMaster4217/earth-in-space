import type { BodyId } from './planets';

/**
 * Approximate heliocentric positions from mean orbital elements (circular
 * orbits in the ecliptic plane). Good to a few degrees — plenty for placing
 * the other planets in roughly the right direction from wherever you stand.
 *
 * Mean longitude at J2000 and degrees per day, from JPL approximate elements.
 */
const ORBITS: Partial<Record<BodyId, { au: number; lon0: number; rate: number }>> = {
  mercury: { au: 0.387, lon0: 252.251, rate: 4.09233445 },
  venus: { au: 0.723, lon0: 181.98, rate: 1.60213034 },
  earth: { au: 1.0, lon0: 100.464, rate: 0.9856091 },
  mars: { au: 1.524, lon0: 355.453, rate: 0.52402068 },
  jupiter: { au: 5.203, lon0: 34.396, rate: 0.08308529 },
  saturn: { au: 9.537, lon0: 49.954, rate: 0.03337191 },
  uranus: { au: 19.19, lon0: 313.238, rate: 0.011698 },
  neptune: { au: 30.07, lon0: 304.88, rate: 0.005965 },
};

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

const J2000 = Date.UTC(2000, 0, 1, 12, 0);

/** Heliocentric position in AU, ecliptic plane mapped to scene x/z. */
export function heliocentricPosition(id: BodyId, date: Date): Vec3Like {
  if (id === 'sun') return { x: 0, y: 0, z: 0 };
  // The Moon rides with Earth at solar-system scale.
  const orbit = ORBITS[id === 'moon' ? 'earth' : id];
  if (!orbit) return { x: 0, y: 0, z: 0 };
  const days = (date.getTime() - J2000) / 86_400_000;
  const lon = ((orbit.lon0 + orbit.rate * days) * Math.PI) / 180;
  return {
    x: orbit.au * Math.cos(lon),
    y: 0,
    z: -orbit.au * Math.sin(lon),
  };
}

/**
 * Compress real distances (0.3–60 AU) into scene units so neighbours are
 * visible without Neptune leaving the frame. Direction is preserved;
 * distance is logarithmic.
 */
export function displayDistance(au: number): number {
  return 4.2 + 3.4 * Math.log10(1 + au * 1.6);
}

/**
 * Where `other` appears relative to the body at the centre of the view.
 * Earth and Moon get a hand-placed separation so each is prominent from
 * the other; everything else uses the real current direction.
 */
export function relativeDisplayPosition(
  current: BodyId,
  other: BodyId,
  date: Date,
): Vec3Like {
  if (
    (current === 'moon' && other === 'earth') ||
    (current === 'earth' && other === 'moon')
  ) {
    // The Earth-view Moon companion handles earth->moon; this is moon->earth,
    // hand-placed so Earth hangs prominently in the Moon's sky.
    return { x: 1.5, y: 0.85, z: -4.0 };
  }
  const from = heliocentricPosition(current, date);
  const to = heliocentricPosition(other, date);
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const au = Math.hypot(dx, dz);
  if (au < 1e-6) return { x: 5, y: 0, z: 0 };
  const scaled = displayDistance(au);
  // A slight vertical spread by body keeps labels from stacking in a line.
  const lift = ((other.charCodeAt(0) * 7 + other.length * 13) % 5 - 2) * 0.22;
  return { x: (dx / au) * scaled, y: lift, z: (dz / au) * scaled };
}

/**
 * Mini-body radius in the surrounding system view: deliberately tiny, the
 * way planets actually look from afar — Jupiter is a small disc from Earth,
 * the rocky planets are bright dots. Relative sizes still rank correctly
 * (Jupiter biggest, then Saturn, ice giants, Earth/Venus, Mars, Mercury),
 * and Earth looms larger from the Moon, as it really does.
 */
export function miniRadius(id: BodyId, current?: BodyId): number {
  if (id === 'earth' && current === 'moon') return 0.2;
  switch (id) {
    case 'sun':
      return 0.18;
    case 'jupiter':
      return 0.13;
    case 'saturn':
      return 0.11;
    case 'uranus':
    case 'neptune':
      return 0.075;
    case 'earth':
      return 0.06;
    case 'venus':
      return 0.058;
    case 'mars':
      return 0.045;
    case 'moon':
      return 0.035;
    default:
      return 0.04;
  }
}

/**
 * Unit direction toward a distant body. Distant bodies are sky imagery,
 * not objects in the local scene: only their direction matters, so zooming
 * around the centred body can never approach or pass them. The Moon rides
 * beside Earth when both are distant.
 */
export function distantDirection(
  current: BodyId,
  other: BodyId,
  date: Date,
): Vec3Like {
  const from = heliocentricPosition(current, date);
  const to = heliocentricPosition(other, date);
  let dx = to.x - from.x;
  let dz = to.z - from.z;
  if (other === 'moon' && current !== 'earth') {
    // Nudge the Moon off Earth's exact direction so both labels show.
    dx += 0.012;
    dz += 0.02;
  }
  const length = Math.hypot(dx, dz) || 1;
  const lift = ((other.charCodeAt(0) * 7 + other.length * 13) % 5 - 2) * 0.035;
  const y = lift;
  const norm = Math.hypot(dx / length, y, dz / length);
  return { x: dx / length / norm, y: y / norm, z: dz / length / norm };
}

/** Apparent size of a distant body image, in scene units on the sky sphere. */
export function distantScale(id: BodyId): number {
  switch (id) {
    case 'sun':
      return 2.4;
    case 'jupiter':
      return 0.95;
    case 'saturn':
      return 1.15;
    case 'uranus':
    case 'neptune':
      return 0.55;
    case 'venus':
      return 0.5;
    case 'earth':
      return 0.45;
    case 'mars':
      return 0.38;
    case 'moon':
      return 0.3;
    default:
      return 0.34;
  }
}

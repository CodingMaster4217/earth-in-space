export interface LatLon {
  lat: number;
  lon: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const DEG = Math.PI / 180;

export function normalizeLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Convert geographic coordinates to the vector Three.js SphereGeometry uses
 * for the same point on an equirectangular texture (lon -180 at u = 0).
 *   x = cos(lat) * cos(lon)
 *   y = sin(lat)
 *   z = -cos(lat) * sin(lon)
 */
export function latLonToVec3(lat: number, lon: number, radius = 1): Vec3 {
  const phi = lat * DEG;
  const lambda = lon * DEG;
  return {
    x: radius * Math.cos(phi) * Math.cos(lambda),
    y: radius * Math.sin(phi),
    z: -radius * Math.cos(phi) * Math.sin(lambda),
  };
}

/**
 * Subsolar point (where the Sun is directly overhead) for a given instant,
 * using the standard low-precision solar position algorithm (NOAA / Meeus).
 * Accurate to well under a degree, which is plenty for the terminator.
 */
export function subsolarPoint(date: Date): LatLon {
  const julianDay = date.getTime() / 86_400_000 + 2_440_587.5;
  const t = (julianDay - 2_451_545.0) / 36_525;

  const meanLong = 280.46646 + t * (36_000.76983 + 0.0003032 * t);
  const meanAnomaly = 357.52911 + t * (35_999.05029 - 0.0001537 * t);
  const m = meanAnomaly * DEG;

  const equationOfCenter =
    (1.914602 - t * (0.004817 + 0.000014 * t)) * Math.sin(m) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * m) +
    0.000289 * Math.sin(3 * m);

  const trueLong = meanLong + equationOfCenter;
  const omega = 125.04 - 1934.136 * t;
  const apparentLong = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG);

  const meanObliquity =
    23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = meanObliquity + 0.00256 * Math.cos(omega * DEG);

  const lambda = apparentLong * DEG;
  const epsilon = obliquity * DEG;

  const declination = Math.asin(Math.sin(epsilon) * Math.sin(lambda)) / DEG;
  const rightAscension =
    Math.atan2(Math.cos(epsilon) * Math.sin(lambda), Math.cos(lambda)) / DEG;

  const gmst =
    280.46061837 +
    360.98564736629 * (julianDay - 2_451_545.0) +
    0.000387933 * t * t;

  return {
    lat: declination,
    lon: normalizeLon(rightAscension - gmst),
  };
}

/** Inverse of latLonToVec3: geographic coordinates of a 3D point. */
export function vec3ToLatLon(v: Vec3): LatLon {
  const radius = Math.hypot(v.x, v.y, v.z);
  return {
    lat: Math.asin(v.y / radius) / DEG,
    lon: normalizeLon(Math.atan2(-v.z, v.x) / DEG),
  };
}

/** Unit vector pointing from Earth's centre toward the Sun. */
export function sunDirection(date: Date): Vec3 {
  const { lat, lon } = subsolarPoint(date);
  return latLonToVec3(lat, lon, 1);
}

export function formatLatLon({ lat, lon }: LatLon): string {
  const latText = `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}`;
  const lonText = `${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;
  return `${latText}, ${lonText}`;
}

export interface MoonPhase {
  /** Days since the last new moon. */
  ageDays: number;
  /** Fraction of the disc lit, 0 (new) to 1 (full). */
  illumination: number;
  name: string;
  /** Elongation from the Sun in radians: 0 at new moon, PI at full moon. */
  elongation: number;
}

const SYNODIC_MONTH = 29.53058867;
/** A known new moon: 6 January 2000, 18:14 UTC. */
const NEW_MOON_EPOCH = Date.UTC(2000, 0, 6, 18, 14);

const PHASE_NAMES = [
  'New moon',
  'Waxing crescent',
  'First quarter',
  'Waxing gibbous',
  'Full moon',
  'Waning gibbous',
  'Last quarter',
  'Waning crescent',
];

/** Approximate lunar phase from the synodic month — good to about a day. */
export function moonPhase(date: Date): MoonPhase {
  const days = (date.getTime() - NEW_MOON_EPOCH) / 86_400_000;
  const ageDays = ((days % SYNODIC_MONTH) + SYNODIC_MONTH) % SYNODIC_MONTH;
  const elongation = (ageDays / SYNODIC_MONTH) * Math.PI * 2;
  const illumination = (1 - Math.cos(elongation)) / 2;
  const index = Math.round((ageDays / SYNODIC_MONTH) * 8) % 8;
  return { ageDays, illumination, name: PHASE_NAMES[index], elongation };
}

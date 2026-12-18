import { normalizeLon } from './astro';

/** One ring of [lon, lat] points (not explicitly closed). */
export type Ring = [number, number][];
/** A polygon: outer ring first, then any holes. */
export type Polygon = Ring[];

export interface Country {
  name: string;
  shortName: string;
  iso: string;
  capital: string | null;
  continent: string;
  population: number | null;
  polygons: Polygon[];
}

export interface PreparedCountry extends Country {
  /** [minLon, minLat, maxLon, maxLat] over all polygons. */
  bbox: [number, number, number, number];
  polygonBboxes: [number, number, number, number][];
}

function ringBbox(ring: Ring): [number, number, number, number] {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

export function prepareCountries(countries: Country[]): PreparedCountry[] {
  return countries.map((country) => {
    const polygonBboxes = country.polygons.map((polygon) => ringBbox(polygon[0]));
    const bbox: [number, number, number, number] = [
      Math.min(...polygonBboxes.map((b) => b[0])),
      Math.min(...polygonBboxes.map((b) => b[1])),
      Math.max(...polygonBboxes.map((b) => b[2])),
      Math.max(...polygonBboxes.map((b) => b[3])),
    ];
    return { ...country, bbox, polygonBboxes };
  });
}

/**
 * Unwrap a ring's longitudes so consecutive points never jump across the
 * antimeridian, starting near the reference longitude. This keeps Russia,
 * Fiji, Alaska and friends continuous in lon/lat space.
 */
export function unwrapRing(ring: Ring, referenceLon: number): Ring {
  const out: Ring = [];
  let previous = referenceLon + normalizeLon(ring[0][0] - referenceLon);
  out.push([previous, ring[0][1]]);
  for (let i = 1; i < ring.length; i++) {
    const lon = previous + normalizeLon(ring[i][0] - ring[i - 1][0]);
    out.push([lon, ring[i][1]]);
    previous = lon;
  }
  return out;
}

/**
 * Polar-cap rings (Antarctica) wrap the full 360 degrees and include the
 * pole, so planar ray casting breaks. Instead, find where the ring crosses
 * the test meridian: the point is inside if it lies poleward of the coast.
 */
function pointInPolarRing(lat: number, lon: number, ring: Ring, south: boolean): boolean {
  const coastLats: number[] = [];
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2raw, y2] = ring[(i + 1) % ring.length];
    if (Math.abs(y1) > 89.9 && Math.abs(y2) > 89.9) continue; // pole edge
    const x2 = x1 + normalizeLon(x2raw - x1);
    if (x1 === x2) continue;
    // Meridian crossing, allowing the segment to sit in any 360 frame.
    for (const shift of [-360, 0, 360]) {
      const testLon = lon + shift;
      if ((x1 <= testLon && testLon < x2) || (x2 <= testLon && testLon < x1)) {
        const t = (testLon - x1) / (x2 - x1);
        coastLats.push(y1 + t * (y2 - y1));
      }
    }
  }
  if (!coastLats.length) return false;
  const coast = south ? Math.max(...coastLats) : Math.min(...coastLats);
  return south ? lat < coast : lat > coast;
}

/** Ray-casting point-in-ring test in lon/lat space. */
export function pointInRing(lat: number, lon: number, ring: Ring): boolean {
  const lats = ring.map((p) => p[1]);
  if (Math.min(...lats) <= -89.9) return pointInPolarRing(lat, lon, ring, true);
  if (Math.max(...lats) >= 89.9) return pointInPolarRing(lat, lon, ring, false);
  const unwrapped = unwrapRing(ring, lon);
  // Close the ring in unwrapped space. A polar ring (Antarctica) winds a
  // full 360 degrees, so its closing point is the first point shifted by
  // ±360, and the test longitude must be shifted into the ring's frame.
  const last = unwrapped[unwrapped.length - 1];
  const closingLon = last[0] + normalizeLon(ring[0][0] - ring[ring.length - 1][0]);
  const points: Ring = [...unwrapped, [closingLon, ring[0][1]]];

  const lons = points.map((p) => p[0]);
  const minLon = Math.min(...lons);
  const width = Math.max(...lons) - minLon;
  let testLon = lon;
  if (width > 350) {
    while (testLon < minLon) testLon += 360;
    while (testLon >= minLon + 360) testLon -= 360;
  }

  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    const crosses =
      yi > lat !== yj > lat &&
      testLon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(lat: number, lon: number, polygon: Polygon): boolean {
  if (!pointInRing(lat, lon, polygon[0])) return false;
  for (let i = 1; i < polygon.length; i++) {
    if (pointInRing(lat, lon, polygon[i])) return false;
  }
  return true;
}

/**
 * Which country contains this lat/lon, or null for ocean.
 * Small enclaves are checked before the big countries around them by
 * preferring the candidate with the smallest bounding box.
 */
export function countryAt(
  lat: number,
  lon: number,
  countries: PreparedCountry[],
): PreparedCountry | null {
  let best: PreparedCountry | null = null;
  let bestArea = Infinity;
  for (const country of countries) {
    const [minLon, minLat, maxLon, maxLat] = country.bbox;
    if (lat < minLat || lat > maxLat) continue;
    // Longitude bbox check that tolerates antimeridian-spanning countries:
    // a country whose bbox is nearly the full circle can't be filtered on lon.
    if (maxLon - minLon < 350 && (lon < minLon - 1 || lon > maxLon + 1)) {
      // The point might still match a polygon on the other side of ±180.
      const shifted = lon > 0 ? lon - 360 : lon + 360;
      if (shifted < minLon - 1 || shifted > maxLon + 1) continue;
    }
    for (let i = 0; i < country.polygons.length; i++) {
      const [pMinLon, pMinLat, pMaxLon, pMaxLat] = country.polygonBboxes[i];
      if (lat < pMinLat || lat > pMaxLat) continue;
      if (pMaxLon - pMinLon < 350 && (lon < pMinLon - 1 || lon > pMaxLon + 1)) {
        const shifted = lon > 0 ? lon - 360 : lon + 360;
        if (shifted < pMinLon - 1 || shifted > pMaxLon + 1) continue;
      }
      if (pointInPolygon(lat, lon, country.polygons[i])) {
        const area = (maxLon - minLon) * (maxLat - minLat);
        if (area < bestArea) {
          bestArea = area;
          best = country;
        }
        break;
      }
    }
  }
  return best;
}

export function formatPopulation(population: number | null): string | null {
  if (population === null) return null;
  if (population >= 1_000_000_000) return `${(population / 1_000_000_000).toFixed(2)} billion`;
  if (population >= 1_000_000) return `${(population / 1_000_000).toFixed(1)} million`;
  if (population >= 1_000) return `${(population / 1_000).toFixed(1)} thousand`;
  return `${population}`;
}

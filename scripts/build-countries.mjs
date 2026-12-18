// Builds public/data/countries.json from public-domain / open sources:
// - Borders + population: Natural Earth 1:50m Admin 0 Countries (public domain)
//   https://github.com/nvkelso/natural-earth-vector
// - Capitals: mledoze/countries (ODbL) https://github.com/mledoze/countries
// Geometry is rounded to 2 decimals and simplified (Douglas-Peucker,
// 0.025 degree tolerance) so the file stays small enough to fetch at runtime.
//
// Run with: node scripts/build-countries.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const NE_URL =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson';
const CAPITAL_URL =
  'https://raw.githubusercontent.com/mledoze/countries/master/countries.json';
const OUT = fileURLToPath(new URL('../public/data/countries.json', import.meta.url));
const TOLERANCE = 0.025;

function douglasPeucker(points, tolerance) {
  if (points.length <= 2) return points;
  const keep = new Array(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const norm = Math.hypot(dx, dy);
    let best = -1;
    let bestDist = tolerance;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const dist =
        norm === 0
          ? Math.hypot(px - ax, py - ay)
          : Math.abs(dy * px - dx * py + bx * ay - by * ax) / norm;
      if (dist > bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    if (best !== -1) {
      keep[best] = true;
      stack.push([a, best], [best, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Simplify a closed ring by splitting it at the point farthest from the start. */
function simplifyRing(ring, tolerance) {
  if (ring.length <= 4) return ring;
  const [ax, ay] = ring[0];
  let far = 0;
  let farDist = -1;
  ring.forEach(([x, y], i) => {
    const d = (x - ax) ** 2 + (y - ay) ** 2;
    if (d > farDist) {
      farDist = d;
      far = i;
    }
  });
  if (far === 0) return ring;
  const first = douglasPeucker(ring.slice(0, far + 1), tolerance);
  const second = douglasPeucker([...ring.slice(far), ring[0]], tolerance);
  return [...first.slice(0, -1), ...second.slice(0, -1)];
}

const [ne, capitals] = await Promise.all([
  fetch(NE_URL).then((r) => {
    if (!r.ok) throw new Error(`Natural Earth fetch failed: ${r.status}`);
    return r.json();
  }),
  fetch(CAPITAL_URL).then((r) => {
    if (!r.ok) throw new Error(`Capitals fetch failed: ${r.status}`);
    return r.json();
  }),
]);

const capitalByIso = new Map(
  capitals.map((c) => [c.cca3, c.capital?.[0] ?? null]),
);

const countries = ne.features.map((feature) => {
  const p = feature.properties;
  const geometry = feature.geometry;
  const rawPolygons =
    geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;

  const polygons = [];
  for (const polygon of rawPolygons) {
    const rings = [];
    for (const ring of polygon) {
      const rounded = [];
      for (const [x, y] of ring) {
        const point = [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
        const last = rounded[rounded.length - 1];
        if (!last || last[0] !== point[0] || last[1] !== point[1]) rounded.push(point);
      }
      if (
        rounded.length > 1 &&
        rounded[0][0] === rounded[rounded.length - 1][0] &&
        rounded[0][1] === rounded[rounded.length - 1][1]
      ) {
        rounded.pop();
      }
      if (rounded.length >= 3) rings.push(simplifyRing(rounded, TOLERANCE));
    }
    if (rings.length) polygons.push(rings);
  }

  const iso =
    p.ISO_A3_EH && p.ISO_A3_EH !== '-99' ? p.ISO_A3_EH : p.ADM0_A3;

  return {
    name: p.NAME_LONG || p.NAME,
    shortName: p.NAME,
    iso,
    capital: capitalByIso.get(iso) ?? null,
    continent: p.CONTINENT,
    population: p.POP_EST > 0 ? Math.round(p.POP_EST) : null,
    polygons,
  };
});

countries.sort((a, b) => a.name.localeCompare(b.name));
mkdirSync(dirname(OUT), { recursive: true });
const json = JSON.stringify(countries);
writeFileSync(OUT, json);
const points = countries.reduce(
  (sum, c) =>
    sum + c.polygons.reduce((s, poly) => s + poly.reduce((r, ring) => r + ring.length, 0), 0),
  0,
);
console.log(`${countries.length} countries, ${points} border points, ${json.length} bytes -> ${OUT}`);

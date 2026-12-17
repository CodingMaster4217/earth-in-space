# Earth in Space

A rotatable 3D Earth in space — realistic textures, starfield, atmosphere
glow, a drifting cloud layer, and a **real-time day/night terminator**: the
sunlit half of the globe matches the actual Earth at the current time, with
city lights on the night side.

Idea 14 from the "Video game ideas" doc.

## Run it

This is a TypeScript + Vite site, so it needs the dev server (not Live Server):

```bash
npm install
npm run dev
```

Then open the URL Vite prints.

## Controls

- **Drag** to rotate (with inertia — flick it)
- **Scroll / pinch** to zoom
- **Arrow keys** rotate, `+` / `-` zoom, double-click resets the view
- The globe slowly auto-rotates after a few idle seconds
- Toggles for the cloud layer and atmosphere glow

## How the terminator works

`src/astro.ts` computes the subsolar point (where the Sun is directly
overhead) from the current time using the standard low-precision solar
position algorithm, and the Earth shader blends the day texture into the
night-lights texture across that line, with a warm twilight band. The
status panel shows the current UTC time and where the Sun is overhead.

## Implemented (MVP)

- Earth sphere with day + night-lights textures blended by sunlight
- Real-time terminator from the actual clock
- Separate rotating cloud layer, lit by the same Sun
- Atmosphere rim + outer glow shell, starfield, sun glow sprite
- Drag rotate with inertia, scroll/pinch zoom, touch, keyboard, idle
  auto-rotation, reset view, cloud/atmosphere toggles

## Still to implement

- Country borders with hover/tap highlight + info card (name, capital,
  population) — Natural Earth / GeoJSON
- Border and graticule/wireframe layer toggles
- Stretch: ISS orbit, flight arcs, the Moon

## Texture credits

NASA imagery is generally not subject to copyright in the United States;
credit is given here as requested. No NASA endorsement is implied.

- **Day** — NASA Earth Observatory, *Blue Marble: Next Generation* (July
  2004 base map), Reto Stöckli. Resized to 4096×2048.
  https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/
- **Night** — NASA Earth Observatory, *Black Marble 2016* (Suomi NPP VIIRS
  night lights), Joshua Stevens / Miguel Román.
  https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/
- **Clouds** — NASA Goddard Space Flight Center, *Blue Marble: Clouds*,
  Reto Stöckli, enhancements by Robert Simmon (via the Three.js example
  texture set, alpha channel extracted to a grayscale coverage map).
  https://visibleearth.nasa.gov/images/57747/blue-marble-clouds

Built with [Three.js](https://threejs.org/) (MIT) + TypeScript + Vite.

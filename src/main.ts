import * as THREE from 'three';
import './style.css';
import {
  clamp,
  formatLatLon,
  latLonToVec3,
  normalizeLon,
  moonPhase,
  subsolarPoint,
  sunDirection,
  vec3ToLatLon,
} from './astro';
import {
  countryAt,
  formatPopulation,
  prepareCountries,
  unwrapRing,
  type Country,
  type PreparedCountry,
} from './countries';
import { BODIES, bodyById, type BodyId } from './planets';
import {
  distantDirection,
  distantScale,
  heliocentricPosition,
} from './system';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const loading = document.querySelector<HTMLDivElement>('#loading');
const clockEl = document.querySelector<HTMLDivElement>('#utc-clock');
const subsolarEl = document.querySelector<HTMLDivElement>('#subsolar');
const cloudsToggle = document.querySelector<HTMLInputElement>('#toggle-clouds');
const atmosphereToggle =
  document.querySelector<HTMLInputElement>('#toggle-atmosphere');
const bordersToggle = document.querySelector<HTMLInputElement>('#toggle-borders');
const graticuleToggle =
  document.querySelector<HTMLInputElement>('#toggle-graticule');
const infoPanel = document.querySelector<HTMLDivElement>('#country-info');
const infoName = document.querySelector<HTMLHeadingElement>('#country-name');
const infoCapitalRow = document.querySelector<HTMLDivElement>('#country-capital-row');
const infoCapital = document.querySelector<HTMLElement>('#country-capital');
const infoPopulationRow =
  document.querySelector<HTMLDivElement>('#country-population-row');
const infoPopulation = document.querySelector<HTMLElement>('#country-population');
const infoContinent = document.querySelector<HTMLElement>('#country-continent');
const resetButton = document.querySelector<HTMLButtonElement>('#reset-view');
const taglineEl = document.querySelector<HTMLParagraphElement>('#body-tagline');
const hintEl = document.querySelector<HTMLDivElement>('#hint');
const planetBar = document.querySelector<HTMLElement>('#planet-bar');
const planetPanel = document.querySelector<HTMLDivElement>('#planet-info');
const systemToggle = document.querySelector<HTMLInputElement>('#toggle-system');
const bodyLabels = document.querySelector<HTMLDivElement>('#body-labels');
const simDateEl = document.querySelector<HTMLSpanElement>('#sim-date');
const timeButtons = document.querySelector<HTMLDivElement>('#time-buttons');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 300);

// --- View state (the camera orbits a fixed Earth, so geography, the
// terminator and later country borders all stay in one coordinate frame).
const HOME = { lat: 22, lon: -78, radius: 3.15 };

/** Pull back on narrow/portrait screens so the whole globe fits the width. */
function homeRadius(): number {
  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const fit = 1.12 / (Math.tan((42 / 2) * (Math.PI / 180)) * Math.min(aspect, 1));
  return clamp(Math.max(HOME.radius, fit), HOME.radius, 7);
}

const view = { lat: HOME.lat, lon: HOME.lon, radius: homeRadius() };
let targetRadius = view.radius;
let velocityLat = 0; // degrees per second
let velocityLon = 0;
let lastInteraction = performance.now();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// --- Simulation clock: real time by default, speedable so the planets can
// be watched revolving around the Sun at their different rates.
let simMs = Date.now();
let speedDaysPerSecond = 1 / 86_400; // real time
function simNow(): Date {
  return new Date(simMs);
}
timeButtons?.querySelectorAll('button').forEach((button) => {
  button.addEventListener('click', () => {
    timeButtons
      .querySelectorAll('button')
      .forEach((b) => b.classList.toggle('active', b === button));
    const value = button.dataset.days;
    if (value === 'real') {
      simMs = Date.now();
      speedDaysPerSecond = 1 / 86_400;
    } else {
      speedDaysPerSecond = Number(value ?? 0);
    }
    layoutSystem();
    updateStatus(simNow());
  });
});

// --- Textures -------------------------------------------------------------
const manager = new THREE.LoadingManager();
manager.onLoad = () => loading?.classList.add('done');
manager.onError = (url) => {
  const text = loading?.querySelector('p');
  if (text) text.textContent = `Could not load ${url}. Check your connection and refresh.`;
};

const textureLoader = new THREE.TextureLoader(manager);
function loadTexture(path: string, srgb: boolean): THREE.Texture {
  const texture = textureLoader.load(`${import.meta.env.BASE_URL}${path}`);
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return texture;
}

const dayTexture = loadTexture('textures/earth-day.jpg', true);
const nightTexture = loadTexture('textures/earth-night.jpg', true);
const cloudTexture = loadTexture('textures/earth-clouds.jpg', false);

// --- Earth ----------------------------------------------------------------
const sunUniform = { value: new THREE.Vector3(1, 0, 0) };

function makeBodyMaterial(
  dayMap: THREE.Texture,
  nightMap: THREE.Texture | null,
  rimColor: string,
  rimStrength: number,
  sun: { value: THREE.Vector3 } = sunUniform,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
  uniforms: {
    dayMap: { value: dayMap },
    nightMap: { value: nightMap ?? dayMap },
    hasNight: { value: nightMap ? 1 : 0 },
    rimColor: { value: new THREE.Color(rimColor) },
    rimStrength: { value: rimStrength },
    sunDirection: sun,
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    varying vec3 vNormal;
    varying vec3 vWorldPosition;

    void main() {
      vUv = uv;
      vNormal = normalize(mat3(modelMatrix) * normal);
      vec4 world = modelMatrix * vec4(position, 1.0);
      vWorldPosition = world.xyz;
      gl_Position = projectionMatrix * viewMatrix * world;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D dayMap;
    uniform sampler2D nightMap;
    uniform float hasNight;
    uniform vec3 rimColor;
    uniform float rimStrength;
    uniform vec3 sunDirection;

    varying vec2 vUv;
    varying vec3 vNormal;
    varying vec3 vWorldPosition;

    void main() {
      vec3 normal = normalize(vNormal);
      vec3 viewDir = normalize(cameraPosition - vWorldPosition);
      float sunDot = dot(normal, normalize(sunDirection));

      // Soft terminator: full day, a twilight band, then night.
      float dayFactor = smoothstep(-0.10, 0.22, sunDot);

      vec3 dayColor = texture2D(dayMap, vUv).rgb;
      vec3 nightColor = texture2D(nightMap, vUv).rgb;

      float diffuse = clamp(sunDot, 0.0, 1.0);
      vec3 litDay = dayColor * (0.32 + 0.88 * diffuse);

      // Ocean sun-glint: oceans are the strongly blue parts of the day map.
      float ocean = smoothstep(0.02, 0.16, dayColor.b - dayColor.r);
      vec3 reflected = reflect(-normalize(sunDirection), normal);
      float specular = pow(max(dot(reflected, viewDir), 0.0), 42.0) * ocean;
      litDay += specular * vec3(0.55, 0.65, 0.8) * dayFactor * hasNight;

      // Night side: Earth's city lights, or a barely visible surface elsewhere.
      vec3 litNight = mix(
        dayColor * 0.035,
        nightColor * 1.55 + dayColor * vec3(0.015, 0.025, 0.05),
        hasNight
      );

      vec3 color = mix(litNight, litDay, dayFactor);

      // Warm twilight tint right at the terminator.
      float twilight = (1.0 - abs(dayFactor * 2.0 - 1.0));
      color += vec3(0.30, 0.12, 0.03) * pow(twilight, 3.0) * 0.35 * mix(0.2, 1.0, hasNight);

      // Atmosphere rim on the globe itself, stronger on the day side.
      float fresnel = pow(1.0 - max(dot(normal, viewDir), 0.0), 3.0);
      color += rimColor * fresnel * (0.10 + 0.55 * dayFactor) * rimStrength;

      gl_FragColor = vec4(color, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
  });
}

const earthMaterial = makeBodyMaterial(dayTexture, nightTexture, '#407fff', 1);
const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), earthMaterial);

/** Everything that belongs to the Earth view only. */
const earthGroup = new THREE.Group();
earthGroup.add(earth);
scene.add(earthGroup);

// --- Clouds ---------------------------------------------------------------
const cloudMaterial = new THREE.ShaderMaterial({
  uniforms: {
    cloudMap: { value: cloudTexture },
    sunDirection: sunUniform,
  },
  transparent: true,
  depthWrite: false,
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    varying vec3 vNormal;

    void main() {
      vUv = uv;
      vNormal = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D cloudMap;
    uniform vec3 sunDirection;

    varying vec2 vUv;
    varying vec3 vNormal;

    void main() {
      float coverage = texture2D(cloudMap, vUv).r;
      float sunDot = dot(normalize(vNormal), normalize(sunDirection));
      float light = smoothstep(-0.18, 0.35, sunDot);

      // Clouds catch the last light at the terminator and nearly vanish at night.
      vec3 color = mix(vec3(0.04, 0.06, 0.12), vec3(1.0), light);
      color += vec3(0.35, 0.16, 0.05) * pow(1.0 - abs(light * 2.0 - 1.0), 3.0) * 0.4;

      float alpha = smoothstep(0.03, 0.75, coverage) * (0.10 + 0.78 * light);
      // Fade the polar caps, where the cloud texture smears into a white ring.
      alpha *= 1.0 - smoothstep(0.44, 0.5, abs(vUv.y - 0.5));
      gl_FragColor = vec4(color, alpha);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
});

const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.012, 96, 64), cloudMaterial);
earthGroup.add(clouds);

// --- Atmosphere glow shell -------------------------------------------------
const atmosphereMaterial = new THREE.ShaderMaterial({
  uniforms: { sunDirection: sunUniform, glowColor: { value: new THREE.Color('#387aff') } },
  transparent: true,
  depthWrite: false,
  side: THREE.BackSide,
  blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */ `
    varying vec3 vNormal;
    varying vec3 vWorldPosition;

    void main() {
      vNormal = normalize(mat3(modelMatrix) * normal);
      vec4 world = modelMatrix * vec4(position, 1.0);
      vWorldPosition = world.xyz;
      gl_Position = projectionMatrix * viewMatrix * world;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 sunDirection;
    uniform vec3 glowColor;

    varying vec3 vNormal;
    varying vec3 vWorldPosition;

    void main() {
      vec3 viewDir = normalize(cameraPosition - vWorldPosition);
      // BackSide shell: glow peaks just outside Earth's limb and fades to
      // zero at the shell's outer edge, so no hard silhouette circle shows.
      float facing = dot(normalize(vNormal), viewDir);
      float rim = pow(clamp(0.72 + facing, 0.0, 1.0), 2.5)
        * (1.0 - smoothstep(-0.30, 0.0, facing)) * 1.5;
      float sunAmount = clamp(dot(normalize(vWorldPosition), normalize(sunDirection)) * 0.5 + 0.65, 0.12, 1.0);
      vec3 color = glowColor * rim * sunAmount;
      gl_FragColor = vec4(color, rim);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
});

const atmosphere = new THREE.Mesh(
  new THREE.SphereGeometry(1.08, 96, 64),
  atmosphereMaterial,
);
scene.add(atmosphere);

// --- Country borders, highlight and graticule -------------------------------
// Border data (Natural Earth, public domain) is fetched at runtime so the
// globe itself appears immediately; borders fade in when the data arrives.
let countries: PreparedCountry[] = [];
let hoveredCountry: PreparedCountry | null = null;
let pinnedCountry: PreparedCountry | null = null;
let shownCountry: PreparedCountry | null = null;

const borderMaterial = new THREE.LineBasicMaterial({
  color: 0xbfe0ff,
  transparent: true,
  opacity: 0.5,
  depthWrite: false,
});
const borders = new THREE.LineSegments(new THREE.BufferGeometry(), borderMaterial);
borders.renderOrder = 2;
earthGroup.add(borders);

const highlightMaterial = new THREE.MeshBasicMaterial({
  color: 0xffc857,
  transparent: true,
  opacity: 0.38,
  depthWrite: false,
  side: THREE.DoubleSide,
});
const highlight = new THREE.Mesh(new THREE.BufferGeometry(), highlightMaterial);
highlight.renderOrder = 3;
highlight.visible = false;
earthGroup.add(highlight);

const highlightOutline = new THREE.LineSegments(
  new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({
    color: 0xffd97a,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  }),
);
highlightOutline.renderOrder = 4;
highlightOutline.visible = false;
earthGroup.add(highlightOutline);

/** Push [lon, lat] segment endpoints, subdividing long segments so the
 *  line hugs the sphere instead of cutting through it. */
function pushSegment(
  positions: number[],
  a: [number, number],
  b: [number, number],
  radius: number,
): void {
  const dLon = normalizeLon(b[0] - a[0]);
  const dLat = b[1] - a[1];
  const steps = Math.max(1, Math.ceil(Math.hypot(dLon, dLat) / 3));
  let previous = a;
  for (let i = 1; i <= steps; i++) {
    const point: [number, number] = [
      a[0] + (dLon * i) / steps,
      a[1] + (dLat * i) / steps,
    ];
    for (const [lon, lat] of [previous, point]) {
      const v = latLonToVec3(lat, lon, radius);
      positions.push(v.x, v.y, v.z);
    }
    previous = point;
  }
}

function buildBorderGeometry(list: PreparedCountry[]): THREE.BufferGeometry {
  const positions: number[] = [];
  for (const country of list) {
    for (const polygon of country.polygons) {
      for (const ring of polygon) {
        for (let i = 0; i < ring.length; i++) {
          pushSegment(positions, ring[i], ring[(i + 1) % ring.length], 1.0025);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}

/** Triangulated fill for one country, subdivided so it follows the sphere. */
function buildHighlightGeometry(country: PreparedCountry): THREE.BufferGeometry {
  const positions: number[] = [];
  const pushVertex = (lon: number, lat: number) => {
    const v = latLonToVec3(lat, lon, 1.0035);
    positions.push(v.x, v.y, v.z);
  };
  const subdivide = (
    a: [number, number],
    b: [number, number],
    c: [number, number],
    depth: number,
  ): void => {
    const maxEdge = Math.max(
      Math.hypot(b[0] - a[0], b[1] - a[1]),
      Math.hypot(c[0] - b[0], c[1] - b[1]),
      Math.hypot(a[0] - c[0], a[1] - c[1]),
    );
    if (maxEdge <= 4 || depth >= 6) {
      pushVertex(a[0], a[1]);
      pushVertex(b[0], b[1]);
      pushVertex(c[0], c[1]);
      return;
    }
    const ab: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const bc: [number, number] = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
    const ca: [number, number] = [(c[0] + a[0]) / 2, (c[1] + a[1]) / 2];
    subdivide(a, ab, ca, depth + 1);
    subdivide(ab, b, bc, depth + 1);
    subdivide(ca, bc, c, depth + 1);
    subdivide(ab, bc, ca, depth + 1);
  };

  for (const polygon of country.polygons) {
    const [outer, ...holes] = polygon;
    const contour = unwrapRing(outer, outer[0][0]);
    // A polar ring (Antarctica) winds the full 360 degrees; earcut in
    // lon/lat space handles it as a band down to the pole.
    const contourPoints = contour.map(([lon, lat]) => new THREE.Vector2(lon, lat));
    const holePoints = holes.map((hole) =>
      unwrapRing(hole, outer[0][0]).map(([lon, lat]) => new THREE.Vector2(lon, lat)),
    );
    const faces = THREE.ShapeUtils.triangulateShape(contourPoints, holePoints);
    const allPoints = [...contour, ...holes.flatMap((hole) => unwrapRing(hole, outer[0][0]))];
    for (const face of faces) {
      subdivide(allPoints[face[0]], allPoints[face[1]], allPoints[face[2]], 0);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}

function buildOutlineGeometry(country: PreparedCountry): THREE.BufferGeometry {
  const positions: number[] = [];
  for (const polygon of country.polygons) {
    for (const ring of polygon) {
      for (let i = 0; i < ring.length; i++) {
        pushSegment(positions, ring[i], ring[(i + 1) % ring.length], 1.0045);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}

function showCountry(country: PreparedCountry | null): void {
  if (country === shownCountry) return;
  shownCountry = country;
  const bordersOn = bordersToggle?.checked ?? true;
  if (!country || !bordersOn) {
    highlight.visible = false;
    highlightOutline.visible = false;
    if (infoPanel) infoPanel.hidden = true;
    return;
  }
  highlight.geometry.dispose();
  highlight.geometry = buildHighlightGeometry(country);
  highlight.visible = true;
  highlightOutline.geometry.dispose();
  highlightOutline.geometry = buildOutlineGeometry(country);
  highlightOutline.visible = true;

  if (infoPanel && infoName && infoContinent) {
    infoName.textContent = country.name;
    infoContinent.textContent = country.continent;
    if (infoCapitalRow && infoCapital) {
      infoCapitalRow.style.display = country.capital ? '' : 'none';
      infoCapital.textContent = country.capital ?? '';
    }
    const population = formatPopulation(country.population);
    if (infoPopulationRow && infoPopulation) {
      infoPopulationRow.style.display = population ? '' : 'none';
      infoPopulation.textContent = population ?? '';
    }
    infoPanel.hidden = false;
  }
}

fetch(`${import.meta.env.BASE_URL}data/countries.json`)
  .then((response) => {
    if (!response.ok) throw new Error(`countries.json: ${response.status}`);
    return response.json() as Promise<Country[]>;
  })
  .then((data) => {
    countries = prepareCountries(data);
    borders.geometry.dispose();
    borders.geometry = buildBorderGeometry(countries);
  })
  .catch(() => {
    // Borders are an enhancement; the globe still works without them.
    if (bordersToggle) {
      bordersToggle.checked = false;
      bordersToggle.disabled = true;
    }
  });

// Graticule: lat/lon lines every 15 degrees.
const graticule = (() => {
  const positions: number[] = [];
  for (let lat = -75; lat <= 75; lat += 15) {
    for (let lon = -180; lon < 180; lon += 3) {
      pushSegment(positions, [lon, lat], [lon + 3, lat], 1.0015);
    }
  }
  for (let lon = -180; lon < 180; lon += 15) {
    for (let lat = -90; lat < 90; lat += 3) {
      pushSegment(positions, [lon, lat], [lon, lat + 3], 1.0015);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const lines = new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({
      color: 0x6fa8dc,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    }),
  );
  lines.renderOrder = 1;
  lines.visible = false;
  scene.add(lines);
  return lines;
})();

// Hover / tap picking against the Earth sphere.
const raycaster = new THREE.Raycaster();
let pointerClient: { x: number; y: number } | null = null;
let pointerInside = false;

function pickCountry(clientX: number, clientY: number): PreparedCountry | null {
  if (currentBody !== 'earth' || !countries.length || !(bordersToggle?.checked ?? true)) return null;
  const ndc = new THREE.Vector2(
    (clientX / window.innerWidth) * 2 - 1,
    -(clientY / window.innerHeight) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.ray.intersectSphere(
    new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1),
    new THREE.Vector3(),
  );
  if (!hit) return null;
  const { lat, lon } = vec3ToLatLon(hit);
  return countryAt(lat, lon, countries);
}

function refreshHover(): void {
  if (!pointerInside || !pointerClient || pointers.size > 0) return;
  if (currentBody !== 'earth') {
    canvas.style.cursor = '';
    return;
  }
  hoveredCountry = pickCountry(pointerClient.x, pointerClient.y);
  showCountry(hoveredCountry ?? pinnedCountry);
  canvas.style.cursor =
    hoveredCountry || moonAt(pointerClient.x, pointerClient.y) ? 'pointer' : '';
}

// --- Starfield --------------------------------------------------------------
function makeStarTexture(): THREE.Texture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.75)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(c);
}

function makeStars(count: number, radius: number, size: number): THREE.Points {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const palette = [
    new THREE.Color(0xffffff),
    new THREE.Color(0xcfe1ff),
    new THREE.Color(0xffe9c4),
    new THREE.Color(0x9db8ff),
  ];
  for (let i = 0; i < count; i++) {
    // Uniform points on a sphere.
    const u = Math.random() * 2 - 1;
    const theta = Math.random() * Math.PI * 2;
    const r = Math.sqrt(1 - u * u);
    positions[i * 3] = radius * r * Math.cos(theta);
    positions[i * 3 + 1] = radius * u;
    positions[i * 3 + 2] = radius * r * Math.sin(theta);
    const color = palette[Math.floor(Math.random() * palette.length)];
    const brightness = 0.35 + Math.random() * 0.65;
    colors[i * 3] = color.r * brightness;
    colors[i * 3 + 1] = color.g * brightness;
    colors[i * 3 + 2] = color.b * brightness;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({
    size,
    map: makeStarTexture(),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    sizeAttenuation: true,
  });
  return new THREE.Points(geometry, material);
}

scene.add(makeStars(2600, 90, 0.55));
scene.add(makeStars(500, 85, 1.0));

// --- Other planets and the Moon ----------------------------------------------
// Earth is the focus and the default. Other bodies load their texture lazily
// on first visit; sizes are not to scale so each surface fills the view.
let currentBody: BodyId = 'earth';
const bodyGroups = new Map<BodyId, THREE.Group>();
const bodyMeshes = new Map<BodyId, THREE.Mesh>();
const planetTextureLoader = new THREE.TextureLoader();

function loadPlanetTexture(file: string): THREE.Texture {
  const texture = planetTextureLoader.load(
    `${import.meta.env.BASE_URL}textures/planets/${file}`,
  );
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return texture;
}

function makeSaturnRings(): THREE.Mesh {
  const inner = 1.24;
  const outer = 2.27;
  const geometry = new THREE.RingGeometry(inner, outer, 128, 1);
  // Remap UVs radially so the ring-alpha strip texture wraps the annulus.
  const position = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  for (let i = 0; i < position.count; i++) {
    const radius = Math.hypot(position.getX(i), position.getY(i));
    uv.setXY(i, (radius - inner) / (outer - inner), 0.5);
  }
  const rings = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      map: loadPlanetTexture('saturn-ring.png'),
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  rings.rotation.x = -Math.PI / 2;
  rings.renderOrder = 1;
  return rings;
}

function ensureBody(id: BodyId): THREE.Group {
  const existing = bodyGroups.get(id);
  if (existing) return existing;
  const info = bodyById(id);
  const group = new THREE.Group();
  group.rotation.z = THREE.MathUtils.degToRad(info.tilt);
  const airless = id === 'mercury' || id === 'moon';
  const mesh =
    id === 'sun'
      ? new THREE.Mesh(
          new THREE.SphereGeometry(1, 80, 56),
          new THREE.MeshBasicMaterial({ map: loadPlanetTexture(info.texture!) }),
        )
      : new THREE.Mesh(
          new THREE.SphereGeometry(1, 80, 56),
          makeBodyMaterial(
            loadPlanetTexture(info.texture!),
            null,
            info.color,
            airless ? 0.06 : 0.55,
          ),
        );
  group.add(mesh);
  if (id === 'saturn') group.add(makeSaturnRings());
  group.visible = false;
  scene.add(group);
  bodyGroups.set(id, group);
  bodyMeshes.set(id, mesh);
  return group;
}

// The Moon in Earth's sky: a labelled image at its real phase direction,
// sized to match how Earth appears from the Moon.
function moonDirection(now: Date): THREE.Vector3 {
  const phase = moonPhase(now);
  const sun = sunDirection(now);
  const direction = new THREE.Vector3(sun.x, sun.y, sun.z).applyAxisAngle(
    new THREE.Vector3(0, 1, 0),
    phase.elongation,
  );
  direction.y = 0;
  return direction.normalize();
}

function moonAt(clientX: number, clientY: number): boolean {
  if (currentBody !== 'earth') return false;
  const sprite = distantBodies.get('moon');
  if (!sprite || !sprite.visible) return false;
  const world = sprite.position.clone().add(camera.position);
  const projected = world.project(camera);
  if (projected.z > 1) return false;
  const x = ((projected.x + 1) / 2) * window.innerWidth;
  const y = ((1 - projected.y) / 2) * window.innerHeight;
  return Math.hypot(clientX - x, clientY - y) < 34;
}

const NO_ATMOSPHERE: BodyId[] = [
  'sun', 'mercury', 'moon', 'jupiter', 'saturn', 'uranus', 'neptune',
];

/**
 * Sun direction for a body view. Earth uses the real Sun; other planets get
 * a fixed, mostly-lit presentation angle, and the Moon's angle is chosen so
 * the lit fraction matches tonight's real phase.
 */
const bodySun = new THREE.Vector3(1, 0, 0);
function setBodySun(id: BodyId): void {
  // Level ring: the Sun and every planet share one plane, so the light
  // comes in level (declination 0) for every body, matching Earth/Moon.
  const declination = 0;
  if (id === 'moon') {
    const phase = moonPhase(simNow());
    const cameraDir = latLonToVec3(HOME.lat, HOME.lon, 1);
    const phaseAngle = Math.PI - phase.elongation;
    const waxing = phase.elongation <= Math.PI;
    bodySun
      .set(cameraDir.x, cameraDir.y, cameraDir.z)
      .applyAxisAngle(
        new THREE.Vector3(0, 1, 0),
        // Waxing: Sun to the west (lit right side); waning: lit left.
        waxing ? phaseAngle : -phaseAngle,
      );
    bodySun.y = Math.sin(declination);
    bodySun.normalize();
  } else {
    const fixed = latLonToVec3((declination * 180) / Math.PI, HOME.lon + 62, 1);
    bodySun.set(fixed.x, fixed.y, fixed.z);
  }
}

function switchBody(id: BodyId): void {
  currentBody = id;
  const info = bodyById(id);
  earthGroup.visible = id === 'earth';
  for (const [bodyId, group] of bodyGroups) group.visible = bodyId === id;
  if (id !== 'earth') ensureBody(id).visible = true;

  atmosphere.visible =
    (atmosphereToggle?.checked ?? true) && !NO_ATMOSPHERE.includes(id);
  (atmosphereMaterial.uniforms.glowColor.value as THREE.Color).set(info.color);
  if (cloudsToggle) cloudsToggle.disabled = id !== 'earth';
  if (bordersToggle) bordersToggle.disabled = id !== 'earth';
  if (taglineEl) taglineEl.textContent = info.tagline;
  if (hintEl) {
    hintEl.textContent =
      id === 'earth'
        ? 'Drag to rotate · Scroll to zoom out and see the other planets · Hover or tap a country'
        : 'Drag to rotate · Scroll to zoom out · Click a label to travel';
  }
  if (id !== 'earth') showCountry(null);
  else showCountry(pinnedCountry);

  if (planetPanel) {
    planetPanel.hidden = id === 'earth';
    if (id !== 'earth') {
      const set = (selector: string, text: string) => {
        const el = planetPanel.querySelector(selector);
        if (el) el.textContent = text;
      };
      set('#planet-name', info.name);
      set('#planet-diameter', info.diameter);
      set('#planet-day', info.dayLength);
      set('#planet-year', info.yearLength);
      set('#planet-moons', info.moons);
      set('#planet-temp', info.temperature);
    }
  }

  planetBar?.querySelectorAll('button').forEach((button) => {
    button.classList.toggle('active', button.dataset.body === id);
  });
  if (id !== 'earth') {
    view.lat = 14;
    view.lon = HOME.lon;
    setBodySun(id);
  }
  layoutSystem();
  targetRadius = homeRadius() * info.viewScale;
  velocityLat = 0;
  velocityLon = 0;
  markInteraction();
  updateStatus(simNow());
}

if (planetBar) {
  for (const body of BODIES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.body = body.id;
    if (body.id === 'earth') button.className = 'earth-btn active';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = body.color;
    button.append(dot, document.createTextNode(body.name));
    button.addEventListener('click', () => switchBody(body.id));
    planetBar.append(button);
  }
}


// --- The surrounding solar system: distant sky imagery ----------------------
// Except for the Earth–Moon pair, which stays local and physical, every
// other body is an image on a far sky sphere centred on the camera: correct
// direction, tiny apparent size, labelled — and impossible to approach or
// pass by zooming, however far out you go. The asteroid belt is the same:
// a faint band of distant points, never a place the camera flies through.
const SKY_RADIUS = 60;
const systemGroup = new THREE.Group();
scene.add(systemGroup);
const distantBodies = new Map<BodyId, THREE.Sprite>();
const miniLabels = new Map<BodyId, HTMLButtonElement>();

/** Circular planet image cropped from its equirectangular texture. */
let moonSpriteCanvas: HTMLCanvasElement | null = null;
let moonSpriteTexture: THREE.CanvasTexture | null = null;
let moonSpriteImage: HTMLImageElement | null = null;

/** Redraw the Moon image with tonight's phase shadow. */
let lastMoonIllumination = -1;
function redrawMoonPhase(now: Date): void {
  const illumination = moonPhase(now).illumination;
  if (Math.abs(illumination - lastMoonIllumination) < 0.01) return;
  lastMoonIllumination = illumination;
  const canvas = moonSpriteCanvas;
  const image = moonSpriteImage;
  if (!canvas || !image || !image.complete || image.naturalWidth === 0) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const phase = moonPhase(now);
  const cx = 128;
  const cy = 128;
  const radius = 104;
  ctx.clearRect(0, 0, 256, 256);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  const crop = image.height;
  ctx.drawImage(
    image,
    (image.width - crop) / 2,
    0,
    crop,
    crop,
    cx - radius,
    cy - radius,
    radius * 2,
    radius * 2,
  );
  const waxing = phase.elongation <= Math.PI;
  const offset = (1 - 2 * phase.illumination) * radius * 1.02 * (waxing ? -1 : 1);
  ctx.fillStyle = 'rgba(2, 4, 12, 0.88)';
  ctx.beginPath();
  ctx.arc(cx + offset, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  if (moonSpriteTexture) moonSpriteTexture.needsUpdate = true;
}

function makeDistantSprite(id: BodyId): THREE.Sprite {
  const info = bodyById(id);
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  sprite.scale.setScalar(distantScale(id));

  const image = new Image();
  if (id === 'moon') {
    moonSpriteCanvas = canvas;
    moonSpriteTexture = texture;
    moonSpriteImage = image;
  }
  image.onload = () => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const cx = 128;
    const cy = 128;
    const radius = id === 'saturn' ? 62 : 104;
    if (id === 'saturn') {
      ctx.strokeStyle = 'rgba(216, 196, 160, 0.85)';
      ctx.lineWidth = 13;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 116, 34, -0.32, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (id === 'sun') {
      const glow = ctx.createRadialGradient(cx, cy, radius * 0.4, cx, cy, 128);
      glow.addColorStop(0, 'rgba(255, 220, 150, 0.85)');
      glow.addColorStop(1, 'rgba(255, 180, 80, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, 256, 256);
    }
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();
    const crop = image.height;
    ctx.drawImage(
      image,
      (image.width - crop) / 2,
      0,
      crop,
      crop,
      cx - radius,
      cy - radius,
      radius * 2,
      radius * 2,
    );
    // Limb shading so the disc reads as a sphere, not a sticker.
    const shade = ctx.createRadialGradient(
      cx,
      cy,
      radius * 0.55,
      cx,
      cy,
      radius * 1.05,
    );
    shade.addColorStop(0, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,10,0.55)');
    ctx.fillStyle = shade;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.restore();
    if (id === 'saturn') {
      // Front arc of the rings, over the disc.
      ctx.strokeStyle = 'rgba(226, 208, 172, 0.95)';
      ctx.lineWidth = 11;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 116, 34, -0.32, Math.PI * 0.08, Math.PI * 0.92);
      ctx.stroke();
    }
    texture.needsUpdate = true;
  };
  image.src =
    id === 'earth'
      ? `${import.meta.env.BASE_URL}textures/earth-day.jpg`
      : `${import.meta.env.BASE_URL}textures/planets/${info.texture}`;
  return sprite;
}

function ensureLabel(id: BodyId): void {
  if (!bodyLabels || miniLabels.has(id)) return;
  const label = document.createElement('button');
  label.type = 'button';
  label.className = 'body-label';
  label.textContent = bodyById(id).name;
  label.addEventListener('click', () => switchBody(id));
  bodyLabels.append(label);
  miniLabels.set(id, label);
}

function ensureDistantBody(id: BodyId): THREE.Sprite {
  const existing = distantBodies.get(id);
  if (existing) return existing;
  const sprite = makeDistantSprite(id);
  systemGroup.add(sprite);
  distantBodies.set(id, sprite);
  ensureLabel(id);
  return sprite;
}

// Earth seen from the Moon is the one local exception besides the Moon
// companion in Earth view: a real nearby globe in the Moon's sky.
// Earth from the Moon as a phase image: its lit fraction is the complement
// of the Moon's (waxing gibbous Moon = waning crescent Earth).
let earthSpriteCanvas: HTMLCanvasElement | null = null;
let earthSpriteTexture: THREE.CanvasTexture | null = null;
let earthSpriteImage: HTMLImageElement | null = null;
const localEarth = (() => {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  earthSpriteCanvas = canvas;
  earthSpriteTexture = texture;
  const image = new Image();
  earthSpriteImage = image;
  image.onload = () => redrawEarthPhase(simNow());
  image.src = `${import.meta.env.BASE_URL}textures/earth-day.jpg`;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  sprite.scale.setScalar(0.85);
  sprite.position.set(1.5, 0, -4.0);
  return sprite;
})();

let lastEarthIllumination = -1;
function redrawEarthPhase(now: Date): void {
  const earthIllumination = 1 - moonPhase(now).illumination;
  if (Math.abs(earthIllumination - lastEarthIllumination) < 0.01) return;
  lastEarthIllumination = earthIllumination;
  const canvas = earthSpriteCanvas;
  const image = earthSpriteImage;
  if (!canvas || !image || !image.complete || image.naturalWidth === 0) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const moon = moonPhase(now);
  const illumination = 1 - moon.illumination;
  const earthWaxing = moon.elongation > Math.PI;
  const cx = 128;
  const cy = 128;
  const radius = 104;
  ctx.clearRect(0, 0, 256, 256);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  const crop = image.height;
  ctx.drawImage(image, (image.width - crop) / 2, 0, crop, crop,
    cx - radius, cy - radius, radius * 2, radius * 2);
  const offset = (1 - 2 * illumination) * radius * 1.02 * (earthWaxing ? -1 : 1);
  ctx.fillStyle = 'rgba(2, 4, 12, 0.88)';
  ctx.beginPath();
  ctx.arc(cx + offset, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  if (earthSpriteTexture) earthSpriteTexture.needsUpdate = true;
}
localEarth.visible = false;
scene.add(localEarth);

// Asteroid belt as distant points on the sky sphere.
const ASTEROIDS = Array.from({ length: 2600 }, () => {
  const au = 2.06 + Math.random() * 1.21;
  const lon = Math.random() * Math.PI * 2;
  return {
    x: au * Math.cos(lon),
    y: (Math.random() - 0.5) * 0.02 * au,
    z: -au * Math.sin(lon),
  };
});
const beltGeometry = new THREE.BufferGeometry();
beltGeometry.setAttribute(
  'position',
  new THREE.Float32BufferAttribute(new Float32Array(ASTEROIDS.length * 3), 3),
);
const asteroidBelt = new THREE.Points(
  beltGeometry,
  new THREE.PointsMaterial({
    color: 0xcbb59a,
    size: 1.6,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  }),
);
systemGroup.add(asteroidBelt);

// Faint ecliptic ring: the track the planets travel along as time speeds up.
const ecliptic = (() => {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 128; i++) {
    const angle = (i / 128) * Math.PI * 2;
    points.push(
      new THREE.Vector3(
        Math.cos(angle) * SKY_RADIUS,
        0,
        -Math.sin(angle) * SKY_RADIUS,
      ),
    );
  }
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({
      color: 0x5ea8ff,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    }),
  );
  systemGroup.add(line);
  return line;
})();
void ecliptic;

// White orbit path for the body you're standing on, with an arrowhead
// showing its direction of travel around the Sun.
const orbitPath = (() => {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 160; i++) {
    const angle = (i / 160) * Math.PI * 2;
    points.push(
      new THREE.Vector3(
        Math.cos(angle) * SKY_RADIUS,
        0,
        -Math.sin(angle) * SKY_RADIUS,
      ),
    );
  }
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    }),
  );
  systemGroup.add(line);
  return line;
})();

const orbitArrow = (() => {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(56, 32);
    ctx.lineTo(14, 12);
    ctx.lineTo(24, 32);
    ctx.lineTo(14, 52);
    ctx.closePath();
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  sprite.scale.setScalar(2.2);
  systemGroup.add(sprite);
  return sprite;
})();

let orbitTangent = new THREE.Vector3(0, 0, -1);

function updateOrbitPath(now: Date, showSystem: boolean): void {
  const show = showSystem && currentBody !== 'sun';
  orbitPath.visible = show;
  orbitArrow.visible = show;
  if (!show) return;
  const centre = heliocentricPosition(
    currentBody === 'moon' ? 'earth' : currentBody,
    now,
  );
  const angle = Math.atan2(-centre.z, centre.x);
  orbitArrow.position.set(
    Math.cos(angle) * SKY_RADIUS,
    0,
    -Math.sin(angle) * SKY_RADIUS,
  );
  // Direction of travel: tangent to the orbit, prograde.
  orbitTangent.set(-Math.sin(angle), 0, -Math.cos(angle));
}

function layoutSystem(): void {
  const now = simNow();
  const showSystem = systemToggle?.checked ?? true;
  systemGroup.visible = showSystem;
  updateOrbitPath(now, showSystem);
  localEarth.visible = showSystem && currentBody === 'moon';
  if (currentBody === 'moon') {
    ensureLabel('earth');
    redrawEarthPhase(now);
  }
  for (const body of BODIES) {
    // Local pair: Moon companion covers Earth view, localEarth covers Moon
    // view. Everything else is distant imagery, from every viewpoint.
    const local =
      body.id === currentBody ||
      (currentBody === 'moon' && body.id === 'earth');
    const label = miniLabels.get(body.id);
    if (local) {
      const existing = distantBodies.get(body.id);
      if (existing) existing.visible = false;
      if (label && !(currentBody === 'moon' && body.id === 'earth')) {
        label.hidden = true;
      }
      continue;
    }
    const sprite = ensureDistantBody(body.id);
    if (currentBody === 'earth' && body.id === 'moon') {
      const dir = moonDirection(now);
      sprite.position.copy(dir.multiplyScalar(SKY_RADIUS));
      // Same apparent size as Earth seen from the Moon.
      sprite.scale.setScalar(1.15);
      redrawMoonPhase(now);
    } else if (body.id === 'sun') {
      // The Sun image must sit where the light actually comes from:
      // the real Sun direction at Earth/Moon, the presentation sun elsewhere.
      // The Sun image must sit exactly where each body's light comes from:
      // the real Sun at Earth, the phase-matched sun at the Moon (so the
      // Moon's lit side points straight at it), presentation sun elsewhere.
      const raw =
        currentBody === 'earth'
          ? sunDirection(now)
          : { x: bodySun.x, y: bodySun.y, z: bodySun.z };
      const horizontal = Math.hypot(raw.x, raw.z) || 1;
      sprite.position.set(
        (raw.x / horizontal) * SKY_RADIUS,
        0,
        (raw.z / horizontal) * SKY_RADIUS,
      );
      sprite.scale.setScalar(distantScale(body.id));
    } else {
      const dir = distantDirection(currentBody, body.id, now);
      sprite.position.set(dir.x * SKY_RADIUS, dir.y * SKY_RADIUS, dir.z * SKY_RADIUS);
      sprite.scale.setScalar(distantScale(body.id));
    }
    sprite.visible = showSystem;
  }
  // Belt directions from the centred body, on the sky sphere.
  const centre = heliocentricPosition(currentBody, now);
  const positions = beltGeometry.attributes.position;
  ASTEROIDS.forEach((asteroid, i) => {
    const dx = asteroid.x - centre.x;
    const dy = asteroid.y;
    const dz = asteroid.z - centre.z;
    const length = Math.hypot(dx, dy, dz) || 1;
    positions.setXYZ(
      i,
      (dx / length) * SKY_RADIUS,
      (dy / length) * SKY_RADIUS,
      (dz / length) * SKY_RADIUS,
    );
  });
  positions.needsUpdate = true;
}

function updateBodyLabels(): void {
  const showSystem = systemToggle?.checked ?? true;
  for (const [id, label] of miniLabels) {
    const isLocalEarth = currentBody === 'moon' && id === 'earth';
    const target = isLocalEarth ? localEarth : distantBodies.get(id);
    if (!showSystem || !target || id === currentBody) {
      label.hidden = true;
      continue;
    }
    const world = isLocalEarth
      ? localEarth.position.clone()
      : target.position.clone().add(camera.position);
    const toBody = world.clone().sub(camera.position);
    const direction = toBody.clone().normalize();
    const closest = camera.position
      .clone()
      .add(direction.multiplyScalar(-camera.position.dot(direction)));
    const occluded =
      closest.length() < 1.06 && camera.position.length() < toBody.length();
    const projected = world.clone().project(camera);
    if (projected.z > 1) {
      projected.x = -projected.x;
      projected.y = -projected.y;
    }
    const onScreen = Math.abs(projected.x) < 0.97 && Math.abs(projected.y) < 0.94;
    label.hidden = false;
    label.classList.toggle('edge', !onScreen || occluded);
    const x = clamp(projected.x, -0.93, 0.93);
    const y = clamp(projected.y, -0.88, 0.9);
    label.style.left = `${((x + 1) / 2) * window.innerWidth}px`;
    label.style.top = `${((1 - y) / 2) * window.innerHeight}px`;
  }
  if (currentBody === 'moon' && localEarth.visible) {
    const sunSprite = distantBodies.get('sun');
    if (sunSprite) {
      const earthScreen = localEarth.position.clone().project(camera);
      const sunScreen = sunSprite.position
        .clone()
        .add(camera.position)
        .project(camera);
      if (sunScreen.z > 1) {
        sunScreen.x = -sunScreen.x;
        sunScreen.y = -sunScreen.y;
      }
      if (earthScreen.z < 1) {
        const moon = moonPhase(simNow());
        const earthWaxing = moon.elongation > Math.PI;
        const shadowAngle = Math.atan2(
          earthScreen.y - sunScreen.y,
          earthScreen.x - sunScreen.x,
        );
        (localEarth.material as THREE.SpriteMaterial).rotation =
          shadowAngle - (earthWaxing ? Math.PI : 0);
      }
    }
  }
  if (orbitArrow.visible) {
    const arrowScreen = orbitArrow.position
      .clone()
      .add(camera.position)
      .project(camera);
    const aheadScreen = orbitArrow.position
      .clone()
      .add(orbitTangent.clone().multiplyScalar(6))
      .add(camera.position)
      .project(camera);
    if (arrowScreen.z < 1 && aheadScreen.z < 1) {
      (orbitArrow.material as THREE.SpriteMaterial).rotation = Math.atan2(
        aheadScreen.y - arrowScreen.y,
        aheadScreen.x - arrowScreen.x,
      );
    }
  }
  // Rotate the Moon image so its dark side faces away from the Sun.
  const moonSprite = distantBodies.get('moon');
  const sunSprite = distantBodies.get('sun');
  if (currentBody === 'earth' && moonSprite?.visible && sunSprite) {
    const moonScreen = moonSprite.position
      .clone()
      .add(camera.position)
      .project(camera);
    const sunScreen = sunSprite.position
      .clone()
      .add(camera.position)
      .project(camera);
    if (sunScreen.z > 1) {
      sunScreen.x = -sunScreen.x;
      sunScreen.y = -sunScreen.y;
    }
    if (moonScreen.z < 1) {
      const phase = moonPhase(simNow());
      const waxing = phase.elongation <= Math.PI;
      // Canvas shadow sits on -x when waxing, +x when waning.
      const shadowAngle = Math.atan2(
        moonScreen.y - sunScreen.y,
        moonScreen.x - sunScreen.x,
      );
      (moonSprite.material as THREE.SpriteMaterial).rotation =
        shadowAngle - (waxing ? Math.PI : 0);
    }
  }
}

systemToggle?.addEventListener('change', layoutSystem);

// --- Controls: drag with inertia, wheel / pinch zoom, idle auto-rotation ---
const pointers = new Map<number, { x: number; y: number }>();
let pinchDistance = 0;
let lastMoveTime = 0;
let tapStart: { x: number; y: number; time: number } | null = null;

function markInteraction(): void {
  lastInteraction = performance.now();
}

canvas.addEventListener('pointerdown', (event) => {
  tapStart = { x: event.clientX, y: event.clientY, time: performance.now() };
  pointerClient = { x: event.clientX, y: event.clientY };
  pointerInside = true;
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  velocityLat = 0;
  velocityLon = 0;
  lastMoveTime = performance.now();
  markInteraction();
  canvas.classList.add('dragging');
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
  }
});

canvas.addEventListener('pointermove', (event) => {
  pointerClient = { x: event.clientX, y: event.clientY };
  pointerInside = true;
  const previous = pointers.get(event.pointerId);
  if (!previous) return; // plain hover; picking happens in the render loop
  const dx = event.clientX - previous.x;
  const dy = event.clientY - previous.y;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  markInteraction();

  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDistance > 0 && distance > 0) {
      targetRadius = clamp(targetRadius * (pinchDistance / distance), 1.55, 11);
    }
    pinchDistance = distance;
    return;
  }

  // Grab-the-globe feel: pulling right moves the surface right, so the
  // camera's longitude moves west; pulling down moves the camera north.
  const scale = 0.22 * (view.radius / HOME.radius);
  const dLon = -dx * scale;
  const dLat = dy * scale;
  view.lon = normalizeLon(view.lon + dLon);
  view.lat = clamp(view.lat + dLat, -78, 78);

  const now = performance.now();
  const dt = Math.max((now - lastMoveTime) / 1000, 1 / 240);
  lastMoveTime = now;
  // Smooth the release velocity so a flick keeps spinning naturally.
  velocityLon = velocityLon * 0.65 + (dLon / dt) * 0.35;
  velocityLat = velocityLat * 0.65 + (dLat / dt) * 0.35;
});

function endPointer(event: PointerEvent): void {
  // A short, nearly stationary press is a tap/click: pin that country
  // (or clear the pin when tapping ocean / space).
  if (
    event.type === 'pointerup' &&
    tapStart &&
    pointers.size === 1 &&
    Math.hypot(event.clientX - tapStart.x, event.clientY - tapStart.y) < 7 &&
    performance.now() - tapStart.time < 500
  ) {
    if (moonAt(event.clientX, event.clientY)) {
      switchBody('moon');
      tapStart = null;
      pointers.delete(event.pointerId);
      canvas.classList.remove('dragging');
      return;
    }
    pinnedCountry = pickCountry(event.clientX, event.clientY);
    hoveredCountry = pinnedCountry;
    showCountry(pinnedCountry);
  }
  tapStart = null;
  pointers.delete(event.pointerId);
  pinchDistance = 0;
  markInteraction();
  if (pointers.size === 0) canvas.classList.remove('dragging');
  // Cap the flick so the globe never spins wildly.
  velocityLon = clamp(velocityLon, -140, 140);
  velocityLat = clamp(velocityLat, -90, 90);
}

canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => {
  pointerInside = false;
  hoveredCountry = null;
  canvas.style.cursor = '';
  showCountry(pinnedCountry);
});

canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    markInteraction();
    targetRadius = clamp(targetRadius * Math.exp(event.deltaY * 0.0011), 1.55, 11);
  },
  { passive: false },
);

canvas.addEventListener('dblclick', () => resetView());

window.addEventListener('keydown', (event) => {
  const step = 6;
  if (event.key === 'ArrowLeft') view.lon = normalizeLon(view.lon + step);
  else if (event.key === 'ArrowRight') view.lon = normalizeLon(view.lon - step);
  else if (event.key === 'ArrowUp') view.lat = clamp(view.lat + step, -78, 78);
  else if (event.key === 'ArrowDown') view.lat = clamp(view.lat - step, -78, 78);
  else if (event.key === '+' || event.key === '=') targetRadius = clamp(targetRadius * 0.85, 1.55, 11);
  else if (event.key === '-') targetRadius = clamp(targetRadius * 1.18, 1.55, 11);
  else return;
  velocityLat = 0;
  velocityLon = 0;
  markInteraction();
});

function resetView(): void {
  view.lat = HOME.lat;
  view.lon = HOME.lon;
  targetRadius = homeRadius() * bodyById(currentBody).viewScale;
  velocityLat = 0;
  velocityLon = 0;
  markInteraction();
}

resetButton?.addEventListener('click', resetView);
cloudsToggle?.addEventListener('change', () => {
  clouds.visible = cloudsToggle.checked;
});
atmosphereToggle?.addEventListener('change', () => {
  atmosphere.visible =
    atmosphereToggle.checked && !NO_ATMOSPHERE.includes(currentBody);
});
bordersToggle?.addEventListener('change', () => {
  borders.visible = bordersToggle.checked;
  if (!bordersToggle.checked) {
    showCountry(null);
    shownCountry = null;
  } else {
    showCountry(hoveredCountry ?? pinnedCountry);
  }
});
graticuleToggle?.addEventListener('change', () => {
  graticule.visible = graticuleToggle.checked;
});

// --- Resize ------------------------------------------------------------------
function resize(): void {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// --- Status readout ------------------------------------------------------------
function updateStatus(now: Date): void {
  if (clockEl) {
    clockEl.textContent = `${now.toISOString().slice(11, 19)} UTC`;
  }
  if (simDateEl) {
    simDateEl.textContent = now.toLocaleDateString('en-CA', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  }
  if (subsolarEl) {
    if (currentBody === 'earth') {
      subsolarEl.textContent = `Sun overhead: ${formatLatLon(subsolarPoint(now))}`;
    } else if (currentBody === 'moon') {
      const phase = moonPhase(now);
      subsolarEl.textContent = `${phase.name} · ${Math.round(phase.illumination * 100)}% lit`;
    } else {
      const info = bodyById(currentBody);
      subsolarEl.textContent = `${info.name} · year: ${info.yearLength}`;
    }
  }
}

// --- Main loop -------------------------------------------------------------------
let previousTime = performance.now();
let statusTimer = 0;
let hoverTimer = 0;

function animate(): void {
  requestAnimationFrame(animate);
  const nowMs = performance.now();
  const dt = Math.min((nowMs - previousTime) / 1000, 0.05);
  previousTime = nowMs;
  simMs += dt * speedDaysPerSecond * 86_400_000;

  // Inertia after a flick.
  if (pointers.size === 0 && (Math.abs(velocityLon) > 0.02 || Math.abs(velocityLat) > 0.02)) {
    view.lon = normalizeLon(view.lon + velocityLon * dt);
    view.lat = clamp(view.lat + velocityLat * dt, -78, 78);
    const decay = Math.exp(-dt * 1.6);
    velocityLon *= decay;
    velocityLat *= decay;
  } else if (
    pointers.size === 0 &&
    !reducedMotion &&
    nowMs - lastInteraction > 4000
  ) {
    // Gentle idle rotation, Earth turning eastward under the camera.
    view.lon = normalizeLon(view.lon - dt * 1.1);
  }

  // Smooth zoom.
  view.radius += (targetRadius - view.radius) * Math.min(1, dt * 7);

  const cameraPos = latLonToVec3(view.lat, view.lon, view.radius);
  camera.position.set(cameraPos.x, cameraPos.y, cameraPos.z);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, 0);

  // Real-time Sun: the terminator tracks the actual current time.
  const now = simNow();
  if (currentBody === 'earth') {
    // Level ring: Earth's light comes in level with the Sun image on the
    // ring, so the lit side points straight at it.
    const sun = sunDirection(now);
    const horizontal = Math.hypot(sun.x, sun.z) || 1;
    sunUniform.value.set(sun.x / horizontal, 0, sun.z / horizontal);
  } else {
    sunUniform.value.copy(bodySun);
  }

  // Clouds drift slowly eastward relative to the surface.
  if (!reducedMotion) clouds.rotation.y += dt * 0.0045;

  // Other bodies rotate on their tilted axes; the Moon orbits in Earth view.
  if (currentBody !== 'earth' && !reducedMotion) {
    const mesh = bodyMeshes.get(currentBody);
    if (mesh) mesh.rotation.y += dt * bodyById(currentBody).rotationSpeed;
  }
  systemGroup.position.copy(camera.position);
  updateBodyLabels();

  // Re-pick under a stationary cursor as the globe auto-rotates.
  hoverTimer += dt;
  if (hoverTimer > 0.08) {
    hoverTimer = 0;
    refreshHover();
  }

  statusTimer += dt;
  if (statusTimer > 0.5) {
    statusTimer = 0;
    updateStatus(now);
  }
  // At speed, planet directions and the Moon's phase move visibly.
  if (speedDaysPerSecond > 1 / 86_400) {
    // Every frame, so planets glide instead of teleporting between updates.
    if (currentBody === 'moon') setBodySun('moon');
    layoutSystem();
  }

  renderer.render(scene, camera);
}

layoutSystem();
updateStatus(simNow());
animate();

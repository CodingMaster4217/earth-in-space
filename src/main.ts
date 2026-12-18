import * as THREE from 'three';
import './style.css';
import {
  clamp,
  formatLatLon,
  latLonToVec3,
  normalizeLon,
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

const earthMaterial = new THREE.ShaderMaterial({
  uniforms: {
    dayMap: { value: dayTexture },
    nightMap: { value: nightTexture },
    sunDirection: sunUniform,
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
      litDay += specular * vec3(0.55, 0.65, 0.8) * dayFactor;

      // Night side: city lights over a barely visible surface.
      vec3 litNight = nightColor * 1.55 + dayColor * vec3(0.015, 0.025, 0.05);

      vec3 color = mix(litNight, litDay, dayFactor);

      // Warm twilight tint right at the terminator.
      float twilight = (1.0 - abs(dayFactor * 2.0 - 1.0));
      color += vec3(0.30, 0.12, 0.03) * pow(twilight, 3.0) * 0.35;

      // Atmosphere rim on the globe itself, stronger on the day side.
      float fresnel = pow(1.0 - max(dot(normal, viewDir), 0.0), 3.0);
      color += vec3(0.25, 0.5, 1.0) * fresnel * (0.10 + 0.55 * dayFactor);

      gl_FragColor = vec4(color, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
});

const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), earthMaterial);
scene.add(earth);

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
scene.add(clouds);

// --- Atmosphere glow shell -------------------------------------------------
const atmosphereMaterial = new THREE.ShaderMaterial({
  uniforms: { sunDirection: sunUniform },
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
      vec3 color = vec3(0.22, 0.48, 1.0) * rim * sunAmount;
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
scene.add(borders);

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
scene.add(highlight);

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
scene.add(highlightOutline);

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
  if (!countries.length || !(bordersToggle?.checked ?? true)) return null;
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
  hoveredCountry = pickCountry(pointerClient.x, pointerClient.y);
  showCountry(hoveredCountry ?? pinnedCountry);
  canvas.style.cursor = hoveredCountry ? 'pointer' : '';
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

// --- Sun glow sprite ---------------------------------------------------------
function makeSunSprite(): THREE.Sprite {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,252,240,1)');
    gradient.addColorStop(0.12, 'rgba(255,240,200,0.9)');
    gradient.addColorStop(0.35, 'rgba(255,205,120,0.28)');
    gradient.addColorStop(1, 'rgba(255,180,80,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(c),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  sprite.scale.setScalar(26);
  return sprite;
}

const sunSprite = makeSunSprite();
scene.add(sunSprite);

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
      targetRadius = clamp(targetRadius * (pinchDistance / distance), 1.55, 7);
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
    targetRadius = clamp(targetRadius * Math.exp(event.deltaY * 0.0011), 1.55, 7);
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
  else if (event.key === '+' || event.key === '=') targetRadius = clamp(targetRadius * 0.85, 1.55, 7);
  else if (event.key === '-') targetRadius = clamp(targetRadius * 1.18, 1.55, 7);
  else return;
  velocityLat = 0;
  velocityLon = 0;
  markInteraction();
});

function resetView(): void {
  view.lat = HOME.lat;
  view.lon = HOME.lon;
  targetRadius = homeRadius();
  velocityLat = 0;
  velocityLon = 0;
  markInteraction();
}

resetButton?.addEventListener('click', resetView);
cloudsToggle?.addEventListener('change', () => {
  clouds.visible = cloudsToggle.checked;
});
atmosphereToggle?.addEventListener('change', () => {
  atmosphere.visible = atmosphereToggle.checked;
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
  if (subsolarEl) {
    subsolarEl.textContent = `Sun overhead: ${formatLatLon(subsolarPoint(now))}`;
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
  const now = new Date();
  const sun = sunDirection(now);
  sunUniform.value.set(sun.x, sun.y, sun.z);
  sunSprite.position.set(sun.x * 70, sun.y * 70, sun.z * 70);

  // Clouds drift slowly eastward relative to the surface.
  if (!reducedMotion) clouds.rotation.y += dt * 0.0045;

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

  renderer.render(scene, camera);
}

updateStatus(new Date());
animate();

import * as THREE from 'three';
import './style.css';
import {
  clamp,
  formatLatLon,
  latLonToVec3,
  normalizeLon,
  subsolarPoint,
  sunDirection,
} from './astro';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const loading = document.querySelector<HTMLDivElement>('#loading');
const clockEl = document.querySelector<HTMLDivElement>('#utc-clock');
const subsolarEl = document.querySelector<HTMLDivElement>('#subsolar');
const cloudsToggle = document.querySelector<HTMLInputElement>('#toggle-clouds');
const atmosphereToggle =
  document.querySelector<HTMLInputElement>('#toggle-atmosphere');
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

function markInteraction(): void {
  lastInteraction = performance.now();
}

canvas.addEventListener('pointerdown', (event) => {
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
  const previous = pointers.get(event.pointerId);
  if (!previous) return;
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

  statusTimer += dt;
  if (statusTimer > 0.5) {
    statusTimer = 0;
    updateStatus(now);
  }

  renderer.render(scene, camera);
}

updateStatus(new Date());
animate();

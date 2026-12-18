export type BodyId =
  | 'sun'
  | 'mercury'
  | 'venus'
  | 'earth'
  | 'moon'
  | 'mars'
  | 'jupiter'
  | 'saturn'
  | 'uranus'
  | 'neptune';

export interface BodyInfo {
  id: BodyId;
  name: string;
  /** Texture under public/textures/planets/, null for Earth (NASA textures). */
  texture: string | null;
  /** Accent colour for the switcher dot and atmosphere rim. */
  color: string;
  /** Axial tilt in degrees (visual). */
  tilt: number;
  /** Visual rotation speed, radians/sec. Negative = retrograde. */
  rotationSpeed: number;
  /** Camera distance factor relative to the home view (Saturn needs room for rings). */
  viewScale: number;
  tagline: string;
  diameter: string;
  dayLength: string;
  yearLength: string;
  moons: string;
  temperature: string;
}

/**
 * The switchable bodies, in solar-system order with the Moon after Earth.
 * Earth stays the focus: it is the default view and the only body with
 * country borders, clouds and night lights. Sizes and distances are not
 * to scale — every body fills the view so its surface can be explored.
 */
export const BODIES: BodyInfo[] = [
  {
    id: 'sun',
    name: 'Sun',
    texture: 'sun.jpg',
    color: '#ffc857',
    tilt: 7.25,
    rotationSpeed: 0.008,
    viewScale: 1.3,
    tagline: 'Our star — 99.86% of the solar system by mass.',
    diameter: '1.39 million km',
    dayLength: '~27 Earth days at the equator',
    yearLength: '~230 million years around the galaxy',
    moons: '8 planets',
    temperature: '5,505°C surface',
  },
  {
    id: 'mercury',
    name: 'Mercury',
    texture: 'mercury.jpg',
    color: '#b8a89a',
    tilt: 0.03,
    rotationSpeed: 0.01,
    viewScale: 0.95,
    tagline: 'The swift, cratered iron world closest to the Sun.',
    diameter: '4,879 km',
    dayLength: '59 Earth days',
    yearLength: '88 Earth days',
    moons: '0',
    temperature: '167°C average',
  },
  {
    id: 'venus',
    name: 'Venus',
    texture: 'venus.jpg',
    color: '#e8c07a',
    tilt: 177.4,
    rotationSpeed: -0.006,
    viewScale: 1,
    tagline: 'A runaway-greenhouse world wrapped in sulphuric-acid cloud.',
    diameter: '12,104 km',
    dayLength: '243 Earth days (retrograde)',
    yearLength: '225 Earth days',
    moons: '0',
    temperature: '464°C',
  },
  {
    id: 'earth',
    name: 'Earth',
    texture: null,
    color: '#5ea8ff',
    tilt: 0,
    rotationSpeed: 0,
    viewScale: 1,
    tagline: 'The sunlit side matches the real Earth right now.',
    diameter: '12,742 km',
    dayLength: '23.9 hours',
    yearLength: '365.25 days',
    moons: '1',
    temperature: '15°C average',
  },
  {
    id: 'moon',
    name: 'Moon',
    texture: 'moon.jpg',
    color: '#cfd4da',
    tilt: 6.7,
    rotationSpeed: 0.008,
    viewScale: 0.92,
    tagline: "Earth's companion — its phase matches tonight's sky.",
    diameter: '3,474 km',
    dayLength: '27.3 Earth days',
    yearLength: '27.3 days around Earth',
    moons: '0',
    temperature: '-20°C average',
  },
  {
    id: 'mars',
    name: 'Mars',
    texture: 'mars.jpg',
    color: '#e07a4a',
    tilt: 25.2,
    rotationSpeed: 0.02,
    viewScale: 0.95,
    tagline: 'The red planet: tallest volcano, deepest canyon, polar ice.',
    diameter: '6,779 km',
    dayLength: '24.6 hours',
    yearLength: '687 Earth days',
    moons: '2',
    temperature: '-65°C average',
  },
  {
    id: 'jupiter',
    name: 'Jupiter',
    texture: 'jupiter.jpg',
    color: '#d8b48f',
    tilt: 3.1,
    rotationSpeed: 0.035,
    viewScale: 1.12,
    tagline: 'The giant — its Great Red Spot storm is wider than Earth.',
    diameter: '139,820 km',
    dayLength: '9.9 hours',
    yearLength: '11.9 Earth years',
    moons: '95 known',
    temperature: '-110°C average',
  },
  {
    id: 'saturn',
    name: 'Saturn',
    texture: 'saturn.jpg',
    color: '#e3cf9e',
    tilt: 26.7,
    rotationSpeed: 0.032,
    viewScale: 1.85,
    tagline: 'Ringed jewel of the solar system, less dense than water.',
    diameter: '116,460 km',
    dayLength: '10.7 hours',
    yearLength: '29.4 Earth years',
    moons: '274 known',
    temperature: '-140°C average',
  },
  {
    id: 'uranus',
    name: 'Uranus',
    texture: 'uranus.jpg',
    color: '#9fd8dd',
    tilt: 97.8,
    rotationSpeed: -0.025,
    viewScale: 1,
    tagline: 'An ice giant knocked on its side, rolling around the Sun.',
    diameter: '50,724 km',
    dayLength: '17.2 hours (retrograde)',
    yearLength: '84 Earth years',
    moons: '28 known',
    temperature: '-195°C average',
  },
  {
    id: 'neptune',
    name: 'Neptune',
    texture: 'neptune.jpg',
    color: '#6f8fff',
    tilt: 28.3,
    rotationSpeed: 0.026,
    viewScale: 1,
    tagline: 'The windiest world — supersonic storms on a deep-blue giant.',
    diameter: '49,244 km',
    dayLength: '16.1 hours',
    yearLength: '164.8 Earth years',
    moons: '16 known',
    temperature: '-200°C average',
  },
];

export function bodyById(id: BodyId): BodyInfo {
  const body = BODIES.find((b) => b.id === id);
  if (!body) throw new Error(`Unknown body: ${id}`);
  return body;
}

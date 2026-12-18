import { describe, expect, it } from 'vitest';
import {
  displayDistance,
  heliocentricPosition,
  miniRadius,
  relativeDisplayPosition,
} from '../src/system';

const date = new Date(Date.UTC(2026, 11, 18));

describe('heliocentricPosition', () => {
  it('places Earth 1 AU from the Sun and Neptune far beyond Jupiter', () => {
    const earth = heliocentricPosition('earth', date);
    expect(Math.hypot(earth.x, earth.z)).toBeCloseTo(1, 5);
    const jupiter = heliocentricPosition('jupiter', date);
    const neptune = heliocentricPosition('neptune', date);
    expect(Math.hypot(neptune.x, neptune.z)).toBeGreaterThan(
      Math.hypot(jupiter.x, jupiter.z) * 4,
    );
    expect(heliocentricPosition('sun', date)).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('moves Mercury faster than Earth', () => {
    const later = new Date(date.getTime() + 30 * 86_400_000);
    const angle = (id: 'mercury' | 'earth', d: Date) => {
      const p = heliocentricPosition(id, d);
      return Math.atan2(-p.z, p.x);
    };
    const mercuryMove = Math.abs(angle('mercury', later) - angle('mercury', date));
    const earthMove = Math.abs(angle('earth', later) - angle('earth', date));
    expect(mercuryMove).toBeGreaterThan(earthMove * 3);
  });
});

describe('display placement', () => {
  it('compresses distances logarithmically', () => {
    expect(displayDistance(0.3)).toBeGreaterThan(4);
    expect(displayDistance(30)).toBeLessThan(11);
    expect(displayDistance(5)).toBeGreaterThan(displayDistance(1));
  });

  it('puts Mars and Jupiter at display distance from Earth, Sun opposite-ish', () => {
    for (const other of ['mars', 'jupiter', 'saturn', 'sun'] as const) {
      const pos = relativeDisplayPosition('earth', other, date);
      const dist = Math.hypot(pos.x, pos.y, pos.z);
      expect(dist).toBeGreaterThan(4);
      expect(dist).toBeLessThan(11);
    }
  });

  it('places Earth prominently from the Moon', () => {
    const pos = relativeDisplayPosition('moon', 'earth', date);
    expect(Math.hypot(pos.x, pos.y, pos.z)).toBeGreaterThan(3.5);
    expect(miniRadius('sun')).toBeGreaterThan(miniRadius('jupiter'));
    // Neighbours look tiny from afar, Jupiter biggest of the planets.
    expect(miniRadius('jupiter')).toBeLessThan(0.2);
    expect(miniRadius('jupiter')).toBeGreaterThan(miniRadius('mars'));
    expect(miniRadius('earth', 'moon')).toBeGreaterThan(miniRadius('earth'));
  });
});

import { distantDirection, distantScale } from '../src/system';

describe('distant sky imagery', () => {
  it('gives unit directions from any viewpoint', () => {
    for (const current of ['earth', 'moon', 'saturn', 'sun'] as const) {
      for (const other of ['jupiter', 'mars', 'neptune'] as const) {
        const dir = distantDirection(current, other, date);
        expect(Math.hypot(dir.x, dir.y, dir.z)).toBeCloseTo(1, 5);
      }
    }
  });

  it('keeps Jupiter the largest distant planet image', () => {
    expect(distantScale('jupiter')).toBeGreaterThan(distantScale('mars'));
    expect(distantScale('sun')).toBeGreaterThan(distantScale('jupiter'));
  });
});

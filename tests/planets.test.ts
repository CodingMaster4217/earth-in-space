import { describe, expect, it } from 'vitest';
import { BODIES, bodyById } from '../src/planets';
import { moonPhase } from '../src/astro';

describe('bodies', () => {
  it('lists the Sun, all eight planets and the Moon', () => {
    expect(BODIES.map((b) => b.id)).toEqual([
      'sun', 'mercury', 'venus', 'earth', 'moon', 'mars',
      'jupiter', 'saturn', 'uranus', 'neptune',
    ]);
  });

  it('every non-Earth body has a texture and facts', () => {
    for (const body of BODIES) {
      if (body.id !== 'earth') expect(body.texture).toMatch(/\.jpg$/);
      expect(body.diameter).not.toBe('');
      expect(body.tagline).not.toBe('');
    }
    expect(bodyById('saturn').viewScale).toBeGreaterThan(1.2);
  });
});

describe('moonPhase', () => {
  it('is new at the epoch new moon', () => {
    const phase = moonPhase(new Date(Date.UTC(2000, 0, 6, 18, 14)));
    expect(phase.ageDays).toBeCloseTo(0, 5);
    expect(phase.illumination).toBeCloseTo(0, 5);
    expect(phase.name).toBe('New moon');
  });

  it('is full half a synodic month later', () => {
    const phase = moonPhase(new Date(Date.UTC(2000, 0, 6, 18, 14) + 14.765 * 86_400_000));
    expect(phase.illumination).toBeGreaterThan(0.99);
    expect(phase.name).toBe('Full moon');
  });

  it('is first quarter a week after new', () => {
    const phase = moonPhase(new Date(Date.UTC(2000, 0, 6, 18, 14) + 7.38 * 86_400_000));
    expect(phase.illumination).toBeCloseTo(0.5, 1);
    expect(phase.name).toBe('First quarter');
  });
});

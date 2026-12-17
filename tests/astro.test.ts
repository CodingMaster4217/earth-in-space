import { describe, expect, it } from 'vitest';
import {
  formatLatLon,
  latLonToVec3,
  normalizeLon,
  subsolarPoint,
  sunDirection,
} from '../src/astro';

describe('normalizeLon', () => {
  it('wraps into [-180, 180)', () => {
    expect(normalizeLon(190)).toBe(-170);
    expect(normalizeLon(-190)).toBe(170);
    expect(normalizeLon(540)).toBe(-180);
    expect(normalizeLon(45)).toBe(45);
  });
});

describe('latLonToVec3', () => {
  it('maps the prime meridian / equator to +x', () => {
    const v = latLonToVec3(0, 0);
    expect(v.x).toBeCloseTo(1);
    expect(v.y).toBeCloseTo(0);
    expect(v.z).toBeCloseTo(0);
  });

  it('maps 90°E to -z, matching SphereGeometry UVs', () => {
    const v = latLonToVec3(0, 90);
    expect(v.x).toBeCloseTo(0);
    expect(v.z).toBeCloseTo(-1);
  });

  it('maps the north pole to +y and scales with radius', () => {
    const v = latLonToVec3(90, 123, 2.5);
    expect(v.y).toBeCloseTo(2.5);
    expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(2.5);
  });
});

describe('subsolarPoint', () => {
  it('is near the Tropic of Cancer at the June solstice', () => {
    const p = subsolarPoint(new Date('2026-06-21T12:00:00Z'));
    expect(p.lat).toBeGreaterThan(23);
    expect(p.lat).toBeLessThan(23.6);
    expect(Math.abs(p.lon)).toBeLessThan(3);
  });

  it('is near the Tropic of Capricorn at the December solstice', () => {
    const p = subsolarPoint(new Date('2026-12-21T12:00:00Z'));
    expect(p.lat).toBeLessThan(-23);
    expect(p.lat).toBeGreaterThan(-23.6);
    expect(Math.abs(p.lon)).toBeLessThan(3);
  });

  it('moves west about 15° per hour', () => {
    const a = subsolarPoint(new Date('2026-03-20T12:00:00Z'));
    const b = subsolarPoint(new Date('2026-03-20T18:00:00Z'));
    expect(normalizeLon(b.lon - a.lon)).toBeCloseTo(-90, 0);
    expect(Math.abs(a.lat)).toBeLessThan(1.5); // near the equinox
  });

  it('puts the Sun over the Pacific at 00:00 UTC', () => {
    const p = subsolarPoint(new Date('2026-09-22T00:00:00Z'));
    expect(Math.abs(Math.abs(p.lon) - 180)).toBeLessThan(4);
  });
});

describe('sunDirection', () => {
  it('is a unit vector', () => {
    const v = sunDirection(new Date('2026-12-17T04:17:00Z'));
    expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(1);
    // 04:17 UTC in December: morning over East/Southeast Asia, southern declination.
    expect(v.y).toBeLessThan(0);
  });
});

describe('formatLatLon', () => {
  it('formats hemispheres', () => {
    expect(formatLatLon({ lat: 23.4, lon: -101.2 })).toBe('23.4°N, 101.2°W');
    expect(formatLatLon({ lat: -23.4, lon: 115.8 })).toBe('23.4°S, 115.8°E');
  });
});

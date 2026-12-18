import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  countryAt,
  formatPopulation,
  pointInRing,
  prepareCountries,
  unwrapRing,
  type Country,
} from '../src/countries';

const raw = JSON.parse(
  readFileSync(new URL('../public/data/countries.json', import.meta.url), 'utf8'),
) as Country[];
const countries = prepareCountries(raw);

describe('countries data', () => {
  it('has the full Natural Earth set with capitals for major countries', () => {
    expect(countries.length).toBeGreaterThan(230);
    const canada = countries.find((c) => c.iso === 'CAN');
    expect(canada?.capital).toBe('Ottawa');
    expect(canada?.population).toBeGreaterThan(30_000_000);
  });
});

describe('countryAt', () => {
  it('finds Canada from Toronto coordinates', () => {
    expect(countryAt(43.65, -79.38, countries)?.shortName).toBe('Canada');
  });

  it('finds the United States, Brazil, Australia, Japan', () => {
    expect(countryAt(39.8, -98.6, countries)?.iso).toBe('USA');
    expect(countryAt(-14.2, -51.9, countries)?.iso).toBe('BRA');
    expect(countryAt(-33.87, 151.21, countries)?.iso).toBe('AUS');
    expect(countryAt(36.2, 138.25, countries)?.iso).toBe('JPN');
  });

  it('finds the UK and France either side of the Channel', () => {
    expect(countryAt(51.5, -0.12, countries)?.iso).toBe('GBR');
    expect(countryAt(48.85, 2.35, countries)?.iso).toBe('FRA');
  });

  it('handles the antimeridian: Chukotka and Fiji', () => {
    expect(countryAt(66.5, -172, countries)?.iso).toBe('RUS');
    expect(countryAt(65, 178, countries)?.iso).toBe('RUS');
    expect(countryAt(-17.8, 178.4, countries)?.iso).toBe('FJI');
  });

  it('finds Antarctica near the pole', () => {
    expect(countryAt(-82, 40, countries)?.shortName).toBe('Antarctica');
  });

  it('returns null for open ocean', () => {
    expect(countryAt(0, -150, countries)).toBeNull(); // Pacific
    expect(countryAt(-25, -15, countries)).toBeNull(); // South Atlantic
    expect(countryAt(75, 0, countries)).toBeNull(); // Arctic Ocean
  });

  it('prefers enclaves over the surrounding country', () => {
    expect(countryAt(41.905, 12.435, countries)?.shortName).toBe('Vatican');
    expect(countryAt(-29.6, 28.23, countries)?.shortName).toBe('Lesotho');
  });
});

describe('unwrapRing', () => {
  it('keeps antimeridian-crossing rings continuous', () => {
    const ring: [number, number][] = [
      [178, 65],
      [-179, 66],
      [-172, 65],
      [179, 64],
    ];
    const unwrapped = unwrapRing(ring, 180);
    for (let i = 1; i < unwrapped.length; i++) {
      expect(Math.abs(unwrapped[i][0] - unwrapped[i - 1][0])).toBeLessThan(20);
    }
  });
});

describe('pointInRing', () => {
  it('tests a simple square, including across the antimeridian', () => {
    const square: [number, number][] = [
      [170, 0],
      [-170, 0],
      [-170, 10],
      [170, 10],
    ];
    expect(pointInRing(5, 180, square)).toBe(true);
    expect(pointInRing(5, -175, square)).toBe(true);
    expect(pointInRing(5, 0, square)).toBe(false);
    expect(pointInRing(15, 180, square)).toBe(false);
  });
});

describe('formatPopulation', () => {
  it('formats magnitudes', () => {
    expect(formatPopulation(1_410_000_000)).toBe('1.41 billion');
    expect(formatPopulation(38_200_000)).toBe('38.2 million');
    expect(formatPopulation(12_400)).toBe('12.4 thousand');
    expect(formatPopulation(null)).toBeNull();
  });
});

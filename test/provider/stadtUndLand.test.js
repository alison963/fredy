/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, describe, expect, it } from 'vitest';
import { readFile } from 'fs/promises';
import * as provider from '../../lib/provider/stadtUndLand.js';

const fixture = JSON.parse(await readFile(new URL('../testFixtures/stadtUndLand_list.json', import.meta.url), 'utf-8'));

const response = (body) => ({ ok: true, statusText: 'OK', json: async () => body });

describe('#stadtUndLand provider', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('builds the live API payload from the search URL', () => {
    expect(
      provider.buildSearchPayload('https://www.stadtundland.de/wohnungssuche?district=berlin&maxRooms=3&offset=99'),
    ).toEqual({
      district: 'berlin',
      minRooms: 0,
      maxRooms: 3,
      offset: 0,
      cat: 'wohnung',
    });
  });

  it('uses all and apartment defaults and converts maxRooms to a number', () => {
    expect(provider.buildSearchPayload('https://www.stadtundland.de/wohnungssuche')).toEqual({
      district: 'all',
      minRooms: 0,
      maxRooms: 0,
      offset: 0,
      cat: 'wohnung',
    });
    expect(provider.buildSearchPayload('https://www.stadtundland.de/wohnungssuche?maxRooms=2.5').maxRooms).toBe(2.5);
    expect(
      provider.buildSearchPayload('https://www.stadtundland.de/wohnungssuche?district=all&minRooms=5&maxRooms=5'),
    ).toMatchObject({ minRooms: 5, maxRooms: 5 });
  });

  it('paginates in ten-row offsets and stops at the total count', async () => {
    const offsets = [];
    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(init.body);
      offsets.push(payload.offset);
      const start = payload.offset;
      const data = Array.from({ length: Math.min(10, 25 - start) }, (_, index) => {
        const row = fixture.data[index % fixture.data.length];
        return { ...row, details: { ...row.details, immoNumber: `test/${start + index}` } };
      });
      return response({ data, count: 25 });
    };

    const listings = await provider.config.getListings(
      'https://www.stadtundland.de/wohnungssuche?district=treptow&maxRooms=2',
    );

    expect(offsets).toEqual([0, 10, 20]);
    expect(listings).toHaveLength(25);
  });

  it('stops on an empty page instead of walking beyond the result set', async () => {
    let calls = 0;
    globalThis.fetch = async (_url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      return response(payload.offset === 0 ? { data: fixture.data, count: 25 } : { data: [], count: 25 });
    };

    const listings = await provider.config.getListings(
      'https://www.stadtundland.de/wohnungssuche?district=all&maxRooms=2',
    );
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(listings).toHaveLength(2);
  });

  it('normalizes confirmed fields, address, price, area and rooms', () => {
    const listing = provider.normalize(fixture.data[0]);

    expect(listing.id).toMatch(/^\w{64}$/);
    expect(listing.title).toBe('Geräumige 2-Zimmer-Wohnung mit separater Wohnküche');
    expect(listing.address).toBe('Vereinsstr. 12A, 12487 Berlin');
    expect(listing.link).toBe('https://www.stadtundland.de/wohnungssuche/1001%2F5156%2F00090');
    expect(listing.price).toBe(1217);
    expect(listing.size).toBe(72.68);
    expect(listing.rooms).toBe(2);
    expect(listing.charges).toBe(171);
    expect(listing.chargesIncluded).toBe(true);
    expect(listing.image).toBe(
      'https://d2396ha8oiavw0.cloudfront.net/wohnungshelden/stadt_und_land_b6b07051-735b-45d9-b4f6-940891ae8a4f.jpg',
    );
    expect(listing.images).toHaveLength(1);
  });

  it('creates independent run configurations and applies its own blacklist', () => {
    const first = provider.createConfig(
      { url: 'https://www.stadtundland.de/wohnungssuche?district=berlin&maxRooms=2', enabled: true },
      ['Seniorenwohnung'],
    );
    const second = provider.createConfig(
      { url: 'https://www.stadtundland.de/wohnungssuche?district=pankow&maxRooms=3', enabled: true },
      [],
    );

    expect(first).not.toBe(second);
    expect(first.url).not.toBe(second.url);
    expect(provider.applyBlacklist(provider.normalize(fixture.data[1]), ['Seniorenwohnung'])).toBe(false);
    expect(first.filter(provider.normalize(fixture.data[1]))).toBe(false);
    expect(second.filter(provider.normalize(fixture.data[1]))).toBe(true);
  });

  it('exposes stable provider metadata', () => {
    expect(provider.metaInformation).toMatchObject({
      name: 'STADT UND LAND',
      id: 'stadtUndLand',
      countries: ['de'],
      baseUrl: 'https://www.stadtundland.de',
    });
  });
});

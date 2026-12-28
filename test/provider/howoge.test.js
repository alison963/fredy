/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { config } from '../../lib/provider/howoge.js';

it('posts the selected filters, ignores project teasers and stops on a repeated page', async () => {
  const fixture = JSON.parse(readFileSync(new URL('../testFixtures/howoge_list.json', import.meta.url)));
  const fetch = vi.fn(async () => Response.json(fixture));
  vi.stubGlobal('fetch', fetch);
  try {
    const rows = await config.getListings('https://www.howoge.de/?rooms=2&wbs=yes');
    expect(rows).toHaveLength(10);
    expect(fetch.mock.calls.map(([, init]) => Object.fromEntries(new URLSearchParams(init.body)))).toEqual(
      ['1', '2'].map((page) => ({
        'tx_howrealestate_json_list[page]': page,
        'tx_howrealestate_json_list[limit]': '12',
        'tx_howrealestate_json_list[lang]': '',
        'tx_howrealestate_json_list[rooms]': '2',
        'tx_howrealestate_json_list[wbs]': 'yes',
      })),
    );
    expect(config.normalize(rows[0])).toMatchObject({
      address: 'Celsiusstraße 72, 12207 Berlin',
      price: 1255.85,
      latitude: 52.411235,
      rooms: 3,
      link: 'https://www.howoge.de/immobiliensuche/wohnungssuche/detail/1771-31120-16.html',
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

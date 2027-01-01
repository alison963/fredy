/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { buildHash, isOneOf } from '../utils.js';

export const metaInformation = { countries: ['de'], id: 'howoge', name: 'HOWOGE', baseUrl: 'https://www.howoge.de' };
const prefix = 'tx_howrealestate_json_list';

/**
 * Read individual apartments from HOWOGE's paged search. Job URLs can carry the
 * form values as query parameters, e.g. ?rooms=2&wbs=yes. Rooms is a minimum.
 * @param {string} url
 */
async function getListings(url) {
  const params = new URL(url).searchParams;
  const body = new URLSearchParams();
  body.set(prefix + '[limit]', '12');
  body.set(prefix + '[lang]', '');
  for (const key of ['rooms', 'wbs']) {
    const field = prefix + '[' + key + ']';
    const value = params.get(key) ?? params.get(field);
    if (value) body.set(field, value);
  }

  for (const [key, value] of params) {
    if (key === 'kiez[]' || key === prefix + '[kiez][]') body.append(prefix + '[kiez][]', value);
  }

  const apartments = new Map();
  for (let page = 1; page <= 100; page++) {
    body.set(prefix + '[page]', String(page));
    const response = await fetch(metaInformation.baseUrl + '/?type=999&' + prefix + '[action]=immoList', {
      method: 'POST',
      body: body.toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!response.ok) throw new Error('HOWOGE search failed (HTTP ' + response.status + ')');
    const { immoobjects } = await response.json();
    const previousSize = apartments.size;
    for (const item of immoobjects) {
      if (item.uid && item.link) apartments.set(item.uid, item);
    }
    if (apartments.size === previousSize) break;
  }
  return [...apartments.values()];
}

/** Convert a HOWOGE search result into Fredy's listing format. */
function normalize(item) {
  return {
    id: buildHash(String(item.uid)),
    address: item.title,
    title: item.notice || item.title,
    description: [item.district, ...(item.features ?? [])].filter(Boolean).join(', '),
    link: new URL(item.link, metaInformation.baseUrl).href,
    image: item.image ? new URL(item.image, metaInformation.baseUrl).href : null,
    price: item.rent,
    size: item.area,
    rooms: item.rooms,
    latitude: item.coordinates?.lat ? Number(item.coordinates.lat) : null,
    longitude: item.coordinates?.lng ? Number(item.coordinates.lng) : null,
  };
}

/** @type {import('../types/providerConfig.js').ProviderConfig} */
export const config = {
  url: null,
  needsBrowser: false,
  requiredFieldNames: ['id', 'link', 'title'],
  crawlFields: {},
  getListings,
  normalize,
};

/** Bind the URL and blacklist for a single job run. */
export const createConfig = (sourceConfig, blacklist = []) => ({
  ...config,
  url: sourceConfig.url,
  enabled: sourceConfig.enabled,
  filter: (listing) => !isOneOf(listing.title, blacklist) && !isOneOf(listing.description, blacklist),
});

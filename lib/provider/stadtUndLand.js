/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * STADT UND LAND Wohnbauten-Gesellschaft provider.
 *
 * The public search page `https://www.stadtundland.de/wohnungssuche` sends a JSON POST to
 * `https://d2396ha8oiavw0.cloudfront.net/sul-main/immoSearch`. A live response is the object
 * `{ data: Listing[], count: number }`; the API provides 10 rows per request in the observed
 * response. `count` is the total result count, and `offset` is the row offset (0, 10, 20, ...).
 *
 * Live field mapping:
 * - Listing-ID: `details.immoNumber`
 * - title: `headline`
 * - street: `address.street`
 * - house number: `address.house_number`
 * - postal code: `address.postal_code`
 * - city: `address.city`
 * - cold rent: `costs.coldRent`
 * - warm rent: `costs.warmRent`
 * - heating costs: `costs.heatingCosts`
 * - additional costs: `costs.additionalCosts`
 * - living area: `details.livingSpace`
 * - rooms: `details.rooms`
 * - image: `image.filename`
 * - detail ID: `details.immoNumber`
 * - total hits: top-level `count`
 * - WBS/accessibility: no dedicated WBS field was present in the live response. WBS is visible in
 *   the headline in some listings; accessibility fields are `details.wheelchairFriendly`,
 *   `details.seniorsFriendly`, and `details.barrierFree`.
 * - latitude/longitude: not present in the live search or detail payloads inspected here.
 *
 * The API itself supplies all listing fields. A detail fetch is therefore not required.
 */

import { buildHash, isOneOf } from '../utils.js';
import { extractNumber } from '../utils/extract-number.js';
import { toListingImages } from '../utils/listingImages.js';
import checkIfListingIsActive from '../services/listings/listingActiveTester.js';
import logger from '../services/logger.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

/** The CloudFront search API. */
export const IMMO_SEARCH_URL = 'https://d2396ha8oiavw0.cloudfront.net/sul-main/immoSearch';
/** The CDN root used by image filenames returned by the API. */
export const IMAGE_CDN_URL = 'https://d2396ha8oiavw0.cloudfront.net';
/** Observed page size and fallback offset step. */
export const API_PAGE_SIZE = 10;
/** Maximum number of offsets walked to keep malformed responses from looping forever. */
export const MAX_PAGES = 20;

/**
 * Convert a STADT UND LAND search URL into the JSON POST payload.
 *
 * @param {string} url Pasted search URL.
 * @returns {{district: string, minRooms: number, maxRooms: number, offset: number, cat: 'wohnung'}}
 */
export function buildSearchPayload(url) {
  const parsed = new URL(url);
  const district = parsed.searchParams.get('district')?.trim() || 'all';
  const requestedRooms = Number.parseFloat(parsed.searchParams.get('maxRooms') ?? '');
  const requestedMinRooms = Number.parseFloat(parsed.searchParams.get('minRooms') ?? '');

  return {
    district,
    minRooms: Number.isFinite(requestedMinRooms) && requestedMinRooms >= 0 ? requestedMinRooms : 0,
    maxRooms: Number.isFinite(requestedRooms) && requestedRooms >= 0 ? requestedRooms : 0,
    offset: 0,
    cat: 'wohnung',
  };
}

/** Alias for callers that describe the pasted URL as a web-to-API conversion. */
export const convertWebToApi = buildSearchPayload;
/** Descriptive alias for buildSearchPayload(). */
export const convertWebToPayload = buildSearchPayload;

/**
 * Build the street, house number, postal code and city into one address string.
 *
 * @param {any} item Live API listing.
 * @returns {string} Address, or an empty string when no address fields exist.
 */
export function buildAddress(item) {
  const address = item?.address ?? {};
  const streetLine = [address.street?.trim(), address.house_number?.trim()].filter(Boolean).join(' ').trim();
  const cityLine = [address.postal_code?.trim(), address.city?.trim()].filter(Boolean).join(' ').trim();
  return [streetLine, cityLine].filter(Boolean).join(', ');
}

/**
 * Build the public detail URL from the listing's immoNumber.
 *
 * @param {string|null|undefined} immoNumber
 * @returns {string|null}
 */
export function buildDetailLink(immoNumber) {
  if (typeof immoNumber !== 'string' || immoNumber.length === 0) return null;
  return `${metaInformation.baseUrl}/wohnungssuche/${encodeURIComponent(immoNumber)}`;
}

/**
 * Build an absolute image URL from a live response filename.
 *
 * @param {string|null|undefined} filename
 * @returns {string|null}
 */
export function buildImageUrl(filename) {
  if (typeof filename !== 'string' || filename.length === 0) return null;
  return /^https?:\/\//.test(filename) ? filename : `${IMAGE_CDN_URL}/${filename.replace(/^\/+/, '')}`;
}

/**
 * Fetch all live STADT UND LAND result pages.
 *
 * Invoked with a run-scoped config by the pipeline. The district parameter is sent as requested,
 * but live `district=all` currently answers an empty result. In that case the provider retries
 * once without district, matching the API's working all-listings payload.
 *
 * @this {{_providerConfig?: {url?: string|null}}}
 * @param {string} url Pasted search URL or API URL.
 * @returns {Promise<any[]>}
 */
export async function getListings(url) {
  let payload;
  try {
    payload = buildSearchPayload(url);
  } catch (error) {
    logger.warn('Could not translate STADT UND LAND search URL.', error?.message || error);
    return [];
  }

  const staticHeaders = { 'Content-Type': 'application/json', Accept: 'application/json' };
  const rows = [];
  let pageSize = API_PAGE_SIZE;
  let total = null;

  const fetchPage = async (requestPayload) => {
    const response = await fetch(IMMO_SEARCH_URL, {
      method: 'POST',
      headers: staticHeaders,
      body: JSON.stringify(requestPayload),
    });
    if (!response.ok) {
      logger.error('Error fetching data from STADT UND LAND API:', response.statusText);
      return null;
    }
    return response.json();
  };

  /** @type {any} */
  let requestPayload = { ...payload };
  let firstResponse = await fetchPage(requestPayload);

  // Live observation: `district=all` is currently empty, while omitting district returns all rentals.
  if (firstResponse && payload.district === 'all' && !Array.isArray(firstResponse.data)) {
    firstResponse = null;
  }
  if (firstResponse && payload.district === 'all' && firstResponse.data?.length === 0 && firstResponse.count === 0) {
    const { district: _district, ...withoutDistrict } = payload;
    requestPayload = withoutDistrict;
    firstResponse = await fetchPage(requestPayload);
  }

  if (!firstResponse) return [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const currentPayload = page === 0 ? requestPayload : { ...requestPayload, offset: page * pageSize };
    const response = page === 0 ? firstResponse : await fetchPage(currentPayload);
    if (!response) break;

    const data = Array.isArray(response.data) ? response.data : [];
    if (page === 0) {
      total = Number.isFinite(Number(response.count)) ? Number(response.count) : null;
      if (data.length > 0) pageSize = data.length;
    }

    rows.push(...data);

    if (data.length === 0) break;
    if (total != null && rows.length >= total) break;
    if (total == null && data.length < pageSize) break;
  }

  return rows;
}

/**
 * Normalize a STADT UND LAND API row into a ParsedListing.
 *
 * @param {any} item
 * @returns {ParsedListing}
 */
export function normalize(item) {
  const details = item?.details ?? {};
  const costs = item?.costs ?? {};
  const immoNumber = typeof details.immoNumber === 'string' ? details.immoNumber : null;
  const coldRent = extractNumber(costs.coldRent);
  const warmRent = extractNumber(costs.warmRent);
  const additionalCosts = extractNumber(costs.additionalCosts);
  const filename = item?.image?.filename;
  const image = buildImageUrl(filename);

  return {
    id: buildHash(immoNumber),
    link: buildDetailLink(immoNumber),
    title: typeof item?.headline === 'string' ? item.headline.trim() : '',
    price: coldRent != null ? Math.round(coldRent) : null,
    size: extractNumber(details.livingSpace),
    rooms: extractNumber(details.rooms),
    address: buildAddress(item) || null,
    image,
    images: toListingImages(image ? [image] : []),
    description: null,
    chargesIncluded: warmRent != null && coldRent != null,
    charges: additionalCosts,
    latitude: null,
    longitude: null,
  };
}

/**
 * Apply title and description blacklist terms.
 *
 * @param {ParsedListing} listing
 * @param {string[]} appliedBlackList
 * @returns {boolean}
 */
export function applyBlacklist(listing, appliedBlackList) {
  return !isOneOf(listing.title, appliedBlackList) && !isOneOf(listing.description, appliedBlackList);
}

/** @type {ProviderConfig} */
const config = {
  requiredFieldNames: ['id', 'link', 'title', 'price', 'size', 'rooms', 'address', 'image'],
  url: null,
  crawlFields: {
    id: 'details.immoNumber',
    title: 'headline',
    price: 'costs.coldRent',
    size: 'details.livingSpace',
    rooms: 'details.rooms',
    link: 'details.immoNumber',
    address: 'address',
    image: 'image.filename',
  },
  normalize,
  getListings,
  activityProbe: checkIfListingIsActive,
};

/**
 * Build a fresh provider configuration for one pipeline run.
 *
 * @param {{url: string, enabled?: boolean}} sourceConfig
 * @param {string[]} [blacklist]
 * @returns {ProviderConfig}
 */
export const createConfig = (sourceConfig, blacklist = []) => ({
  ...config,
  enabled: sourceConfig.enabled,
  url: sourceConfig.url,
  filter: (listing) => applyBlacklist(listing, blacklist ?? []),
});

export const metaInformation = {
  countries: ['de'],
  name: 'STADT UND LAND',
  baseUrl: 'https://www.stadtundland.de',
  id: 'stadtUndLand',
};

export { config };

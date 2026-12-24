/**
 * Custom shops as WORLD DATA ([[shopping-design]] round-7). Shops are no longer Actors — each shop is
 * a plain object ("ShopDef") stored in the world setting `shops` ({ [id]: ShopDef }). The GM owns the
 * setting (only GMs can write world settings); every client can READ it, so players see published
 * shops. Player purchases charge the player's own actor and RELAY the stock decrement to the GM (who
 * writes the setting) via the socket in catalog.js.
 *
 * ShopDef = {
 *   id, name, notes,
 *   open:        boolean,                 // visible/buyable to players
 *   fullSearch:  boolean,                 // players may browse the whole catalog (curated = featured)
 *   discountPct: number,                  // 0..100 shop-wide discount the GM can nudge live
 *   publishedTo: "all" | string[],        // which players see it when open (default "all")
 *   items: { [sourceKey]: ShopItem }      // sourceKey = "packId.itemId", "Item.<id>" (a world item), or an
 *                                         // AMMUNITION key "ammo:<caliber>:<load>" (a caliber × load box — see below)
 * }
 * ShopItem = { price: number|null, unlimited: boolean, qty: number, style: string|null }
 *   style = LEGACY (the clothing style tier, retired 2026-12-23 — clothing is priced as printed); kept on read, never applied.
 */

const SCOPE = "cp2020-augmented";
const KEY = "shops";

/**
 * AMMUNITION ON A SHELF (community report 2026-12-16: ".22 ammo can't be placed in a custom shop like a guy has a few
 * boxes in the gun store"). Bullets are generated catalog rows — a caliber × load matrix, not documents — so they
 * had no key to stock. A stock entry may now be an ammunition box: "ammo:<caliber>:<load>", one box of that caliber
 * loaded that way, priced at the catalog's box price unless the shop prices it, counted in boxes like any other line.
 */
export const AMMO_STOCK_PREFIX = "ammo:";
export function ammoStockKey(caliber, modifier = "standard") { return `${AMMO_STOCK_PREFIX}${String(caliber ?? "").trim()}:${String(modifier ?? "standard").trim() || "standard"}`; }
/** The caliber and load an ammunition stock key names, or null for any other key. PURE. */
export function parseAmmoStockKey(sourceKey) {
  const sk = String(sourceKey ?? "");
  if (!sk.startsWith(AMMO_STOCK_PREFIX)) return null;
  const rest = sk.slice(AMMO_STOCK_PREFIX.length);
  const cut = rest.lastIndexOf(":");
  if (cut <= 0) return null;
  return { caliber: rest.slice(0, cut), modifier: rest.slice(cut + 1) || "standard" };
}

/** Default fields merged onto any ShopDef read (forward-compatible if the shape grows). */
function _normalizeDef(id, raw) {
  const d = raw ?? {};
  return {
    id,
    name: typeof d.name === "string" ? d.name : "Shop",
    notes: typeof d.notes === "string" ? d.notes : "",
    open: d.open === true,
    fullSearch: d.fullSearch === true,
    discountPct: Math.min(100, Math.max(0, Number(d.discountPct) || 0)),
    publishedTo: Array.isArray(d.publishedTo) ? d.publishedTo : "all",
    items: (d.items && typeof d.items === "object") ? d.items : {}
  };
}

/** Normalize a single stock entry. Missing flag = unlimited (safe default). */
export function normalizeShopItem(raw) {
  const e = raw ?? {};
  // price is an OPTIONAL override: null/undefined/"" → no override (use catalog cost). Only a real
  // number sets it. (Number(null) is 0 — must NOT treat that as a 0eb override, or items go free.)
  let price = null;
  if (e.price !== null && e.price !== undefined && e.price !== "") {
    const n = Number(e.price);
    if (Number.isFinite(n)) price = Math.max(0, Math.round(n));
  }
  // style = a clothing style-tier key (Gear/Fashion only); null = Generic / not clothing. (Replaces the
  // old boolean `fashion` flag — style pricing is now category-derived + GM-set per clothing item.)
  return {
    price,
    unlimited: e.unlimited !== false,
    qty: Math.max(0, Math.floor(Number(e.qty) || 0)),
    style: typeof e.style === "string" && e.style ? e.style : null
  };
}

/** Raw setting map (defensive: always an object). */
function _rawMap() {
  try { return game.settings.get(SCOPE, KEY) || {}; } catch { return {}; }
}

/** All shops, normalized, as a { [id]: ShopDef } map. */
export function getShops() {
  const raw = _rawMap();
  const out = {};
  for (const [id, def] of Object.entries(raw)) out[id] = _normalizeDef(id, def);
  return out;
}

/** A single shop by id (normalized) or null. */
export function getShop(id) {
  const raw = _rawMap();
  return raw[id] ? _normalizeDef(id, raw[id]) : null;
}

/** Shops as an array, sorted by name. */
export function listShops() {
  return Object.values(getShops()).sort((a, b) => a.name.localeCompare(b.name));
}

/** Shops a given user may SEE (GM sees all; players see open + published-to-them).
 *  `asPlayer` makes a GM's list the player's (the shop window's "view as player"). */
export function shopsVisibleTo(user = game.user, { asPlayer = false } = {}) {
  const all = listShops();
  if (user?.isGM && !asPlayer) return all;
  return all.filter(s => s.open && (s.publishedTo === "all" || (Array.isArray(s.publishedTo) && s.publishedTo.includes(user.id))));
}

/** Persist the whole map (GM only). */
async function _save(map) {
  if (!game.user.isGM) { console.warn("cp2020-augmented | non-GM tried to write shops"); return false; }
  try { await game.settings.set(SCOPE, KEY, map); return true; }
  catch (e) { console.error("cp2020-augmented | failed to save shops", e); return false; }
}

/** Create a new shop; returns its ShopDef (GM only). */
export async function createShop({ name } = {}) {
  if (!game.user.isGM) return null;
  const id = foundry.utils.randomID();
  const map = _rawMap();
  map[id] = _normalizeDef(id, { name: name?.trim() || game.i18n.localize("CYBERPUNK.ShopNewDefault") });
  await _save(map);
  return getShop(id);
}

/** Shallow-merge a patch onto a shop's top-level fields (GM only). */
export async function updateShop(id, patch = {}) {
  const map = _rawMap();
  if (!map[id]) return false;
  map[id] = { ..._normalizeDef(id, map[id]), ...patch };
  // never let the merge clobber the items map with undefined
  if (!map[id].items || typeof map[id].items !== "object") map[id].items = {};
  return _save(map);
}

/** Delete a shop (GM only). */
export async function deleteShop(id) {
  const map = _rawMap();
  if (!map[id]) return false;
  delete map[id];
  return _save(map);
}

/** Duplicate a shop (name + " (Copy)"), returns the new ShopDef (GM only). */
export async function duplicateShop(id) {
  const src = getShop(id);
  if (!src || !game.user.isGM) return null;
  const newId = foundry.utils.randomID();
  const map = _rawMap();
  map[newId] = { ...foundry.utils.deepClone(src), id: newId, name: game.i18n.format("CYBERPUNK.ShopCopySuffix", { name: src.name }), open: false };
  await _save(map);
  return getShop(newId);
}

/** Add a catalog item (by sourceKey) to a shop with default stock (GM only). No-op if already present. */
export async function addShopItem(id, sourceKey) {
  const map = _rawMap();
  if (!map[id] || !sourceKey) return false;
  map[id].items = map[id].items ?? {};
  if (map[id].items[sourceKey]) return false;
  map[id].items[sourceKey] = normalizeShopItem({ unlimited: true, qty: 0, price: null });
  return _save(map);
}

/** Add many sourceKeys at once (bulk "Add all shown"); returns the count added (GM only). */
export async function addShopItems(id, entries = []) {
  const map = _rawMap();
  if (!map[id]) return 0;
  map[id].items = map[id].items ?? {};
  let n = 0;
  for (const e of entries) {
    const sk = typeof e === "string" ? e : e?.sourceKey;
    if (!sk || map[id].items[sk]) continue;
    map[id].items[sk] = normalizeShopItem({ unlimited: true, qty: 0, price: null });
    n++;
  }
  if (n) await _save(map);
  return n;
}

/** Remove a stocked item from a shop (GM only). */
export async function removeShopItem(id, sourceKey) {
  const map = _rawMap();
  if (!map[id]?.items?.[sourceKey]) return false;
  delete map[id].items[sourceKey];
  return _save(map);
}

/** Remove ALL stocked items from a shop, returning the count removed (GM only). */
export async function clearShopItems(id) {
  const map = _rawMap();
  if (!map[id]) return 0;
  const n = Object.keys(map[id].items ?? {}).length;
  map[id].items = {};
  if (n) await _save(map);
  return n;
}

/** Patch a stocked item's metadata (price/unlimited/qty/style) (GM only). */
export async function setShopItem(id, sourceKey, patch = {}) {
  const map = _rawMap();
  if (!map[id]?.items?.[sourceKey]) return false;
  map[id].items[sourceKey] = normalizeShopItem({ ...map[id].items[sourceKey], ...patch });
  return _save(map);
}

/** Apply a stock patch ({unlimited?, qty?}) to EVERY item in a shop ("Set all"); count touched (GM only). */
export async function setAllShopStock(id, patch = {}) {
  const map = _rawMap();
  const items = map[id]?.items;
  if (!items) return 0;
  const keys = Object.keys(items);
  for (const sk of keys) items[sk] = normalizeShopItem({ ...items[sk], ...patch });
  if (keys.length) await _save(map);
  return keys.length;
}

/** Decrement a stocked item's quantity (used by the GM relay when a player buys) (GM only).
 *  Authoritative oversell guard: the buyer's Buy gate reads the buyer's LOCAL (possibly stale) copy of
 *  the shops setting, so two buyers can both pass it for the last unit. This is the ONE writer, so when
 *  the requested `by` exceeds what we actually hold we still clamp to 0 (never negative) but SURFACE the
 *  oversell to the GM (naming the item + buyer) for adjudication — the least-invasive close of the
 *  otherwise-silent both-buyers-keep-the-item case (no cross-socket refund needed). */
export async function decrementShopStock(id, sourceKey, by = 1, { buyerName = "" } = {}) {
  const map = _rawMap();
  const e = map[id]?.items?.[sourceKey];
  if (!e || e.unlimited === true) return false;
  const want = Math.floor(Number(by)) || 1;
  const had = Math.floor(Number(e.qty)) || 0;
  e.qty = Math.max(0, had - want);
  const ok = await _save(map);
  if (ok && want > had) {
    // Resolve the DISPLAY name for the GM-facing warning (run-4): sourceKey is the opaque
    // "packId.itemId" storage key (packId itself contains dots — split on the LAST one).
    let name = sourceKey;
    try {
      const am = parseAmmoStockKey(sourceKey);
      if (am) name = `${am.caliber} ${am.modifier}`;
      const cut = sourceKey.lastIndexOf(".");
      const pack = game.packs.get(sourceKey.slice(0, cut));
      const itemId = sourceKey.slice(cut + 1);
      name = pack?.index?.get?.(itemId)?.name
        ?? (pack ? (await pack.getIndex()).get(itemId)?.name : null)
        ?? sourceKey;
    } catch (e) { /* fall back to the raw key */ }
    ui.notifications?.warn(game.i18n.format("CYBERPUNK.ShopOversold", { name, buyer: buyerName || "?", had, want }));
  }
  return ok;
}

/**
 * Effective unit price for a stocked item: (the shop's own price OR the catalog price) × style × shop discount.
 * `catalogPrice` is the RESOLVED catalog price (purchase.js resolveCatalogPrice: compendium cost, else the
 * GM's saved override), or null when the item has none. An item with no price is not free: with no shop
 * price either, this returns null and the caller routes the buy through the GM price request.
 * @param {ShopDef} def
 * @param {string} sourceKey
 * @param {number|null} catalogPrice
 * @param {number} [styleMult=1]
 * @returns {number|null}
 */
export function effectivePrice(def, sourceKey, catalogPrice, styleMult = 1) {
  const e = normalizeShopItem(def?.items?.[sourceKey]);
  if (e.price == null && catalogPrice == null) return null;
  const base = e.price != null ? e.price : (Number(catalogPrice) || 0);
  const disc = 1 - (Math.min(100, Math.max(0, Number(def?.discountPct) || 0)) / 100);
  return Math.max(0, Math.round(base * (Number(styleMult) || 1) * disc));
}

// NOTE: the base system's one-time `shop`-Actor → ShopDef migration is intentionally NOT ported. The
// module never shipped a `shop` Actor type, so there is nothing to migrate; shops are world-data from
// the first install (see the `shops` world setting).

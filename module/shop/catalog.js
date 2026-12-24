import { buyItem, resolveCatalogPrice, isValidPrice } from "./purchase.js";
import { correctionFor, correctedCost, parseCompendiumSource } from "../data-corrections.js";
import { buyAndInstallCyberware, askCyberwareChoice, resolveInstallRequest, isSlottedChip } from "../cyberware/install.js";
import { classifyService, payOneOffService } from "./services.js";
import { classifySupplement, shortSupplement, isVisibleTo, knownOfficialSupplements, knownNoncanonSources } from "./supplements.js";
import { categoryOfPack, resolveCategory, CATEGORIES, EXCLUDED_TYPES, EXCLUDED_PACKS, catalogPacks, catalogPackGroup } from "./categories.js";
import { shoppingEnabled, shopBuySource, shopSourceConfig, shopShowSource, shopAllowHomebrew, getShopPriceOverrides, setShopPriceOverride, catalogPackEnabled, setCatalogPackEnabled } from "../settings.js";
import { glyphForIndexEntry } from "../item-glyphs.js";
import { shimmerWindow } from "../shimmer.js";
import { isShopSetupMode, toggleShopSetupMode } from "./setup-mode.js";
import { isShopViewAsPlayer, toggleShopViewAsPlayer } from "./view-as-player.js";
import { renderChatCard, getHtmlElement } from "../compat.js";
import { onChatCardRender } from "../chat-render-compat.js";
import { getCalibers, getCaliberBox, getAmmoBoxPrice, modifiersForCaliber, ammoCatalogSignature, AMMO_MODIFIERS, modifierAppliesToCaliber, isGrenadeRoundCaliber } from "../lookups.js";
import { purchaseAmmo, canBuyAmmo } from "./buy-ammo.js";
import { isPrimaryGMSession } from "../gm-session-primary.js";
import {
  getShop, getShops, listShops, shopsVisibleTo, createShop, updateShop, deleteShop, duplicateShop,
  addShopItem, addShopItems, removeShopItem, clearShopItems, setShopItem, setAllShopStock, decrementShopStock,
  normalizeShopItem, effectivePrice, ammoStockKey, parseAmmoStockKey
} from "./shops.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

// ── Render-edge i18n for the (pure, English) shop taxonomy ──────────────────────────
// CATEGORIES (categories.js) stays i18n-free + unit-tested — its keys
// are STABLE English identities (matched against item category/sub and stored on shop items). We map those
// identities to label keys HERE, at the render edge, so localization never enters the pure data (the
// pure/impure boundary: no game.i18n in unit-tested code). Unknown keys fall back to the English identity
// (categories) or "" (style), matching the pre-i18n behavior.
const SHOP_CAT_LABEL_KEYS = {
  Weapons: "CYBERPUNK.ShopCatWeapons", Armor: "CYBERPUNK.ShopCatArmor", Ammo: "CYBERPUNK.ShopCatAmmo",
  Cyberware: "CYBERPUNK.ShopCatCyberware", FBC: "CYBERPUNK.ShopCatFBC", Gear: "CYBERPUNK.ShopCatGear", Netrunning: "CYBERPUNK.ShopCatNetrunning",
  Programs: "CYBERPUNK.ShopCatPrograms", Vehicles: "CYBERPUNK.ShopCatVehicles",
};
const SHOP_SUB_LABEL_KEYS = {
  Pistols: "CYBERPUNK.ShopSubPistols", SMGs: "CYBERPUNK.ShopSubSMGs", Rifles: "CYBERPUNK.ShopSubRifles",
  Shotguns: "CYBERPUNK.ShopSubShotguns", Heavy: "CYBERPUNK.ShopSubHeavy", Melee: "CYBERPUNK.ShopSubMelee",
  Exotic: "CYBERPUNK.ShopSubExotic", Other: "CYBERPUNK.ShopSubOther",
  Cyberlimbs: "CYBERPUNK.ShopSubCyberlimbs", Cyberoptics: "CYBERPUNK.ShopSubCyberoptics",
  Cyberaudio: "CYBERPUNK.ShopSubCyberaudio", Neuralware: "CYBERPUNK.ShopSubNeuralware",
  Implants: "CYBERPUNK.ShopSubImplants", Bioware: "CYBERPUNK.ShopSubBioware",
  Fashionware: "CYBERPUNK.ShopSubFashionware", Cyberweapons: "CYBERPUNK.ShopSubCyberweapons",
  Chipware: "CYBERPUNK.ShopSubChipware",
  Communication: "CYBERPUNK.ShopSubCommunication", Electronics: "CYBERPUNK.ShopSubElectronics",
  Entertainment: "CYBERPUNK.ShopSubEntertainment", Fashion: "CYBERPUNK.ShopSubFashion",
  Furnishing: "CYBERPUNK.ShopSubFurnishing", Medical: "CYBERPUNK.ShopSubMedical",
  Security: "CYBERPUNK.ShopSubSecurity", Surveillance: "CYBERPUNK.ShopSubSurveillance",
  Tools: "CYBERPUNK.ShopSubTools", "Rentals & Services": "CYBERPUNK.ShopSubRentalsServices",
  Cars: "CYBERPUNK.ShopSubCars", Cycles: "CYBERPUNK.ShopSubCycles", Trucks: "CYBERPUNK.ShopSubTrucks",
  AVs: "CYBERPUNK.ShopSubAVs", Aircraft: "CYBERPUNK.ShopSubAircraft",
  Watercraft: "CYBERPUNK.ShopSubWatercraft", Spacecraft: "CYBERPUNK.ShopSubSpacecraft",
  Military: "CYBERPUNK.ShopSubMilitary", ACPA: "CYBERPUNK.ShopSubACPA",
  Unclassified: "CYBERPUNK.ShopSubUnclassified",
};
/** Localized top-category label (falls back to the English identity). */
const shopCatLabel = (key) => SHOP_CAT_LABEL_KEYS[key] ? game.i18n.localize(SHOP_CAT_LABEL_KEYS[key]) : key;
/** Localized sub-type label (falls back to the English identity). */
const shopSubLabel = (sub) => SHOP_SUB_LABEL_KEYS[sub] ? game.i18n.localize(SHOP_SUB_LABEL_KEYS[sub]) : sub;
/** "1 item" / "4 items". Foundry's i18n layer has no plural rule, so the choice is made here and the
 *  two forms are separate strings — which is also what a translator needs. */
const itemCountLabel = (n) => game.i18n.format(n === 1 ? "CYBERPUNK.ShopItemCountOne" : "CYBERPUNK.ShopItemCountMany", { n });

/**
 * The Shop window ([[shopping-design]] round-7). ONE standalone window (a singleton) that navigates
 * between four internal VIEWS — no native sidebar tab (V14-friendlier; see the design note):
 *   • "home"       — a directory: a pinned "Catalog" entry + every custom shop + (GM) "Create Custom Shop".
 *   • "catalog"    — the global master list (flat Core cost; GM source-curation; GM "Add to shop ▾").
 *   • "build"      — GM curation of a ShopDef: a vendor TRAY (curated stock + inline economics) docked
 *                    above the searchable catalog, with ＋Add / drag / "Add all shown", a config bar
 *                    (name / open / fullSearch / live discount / publish / delete).
 *   • "storefront" — the player view of a shop: curated items in the catalog row style (lighter chrome),
 *                    or the whole visible catalog when the shop's fullSearch is on (curated featured).
 *
 * Shops are WORLD DATA (module/shop/shops.js), not Actors. Player purchases charge the player and relay
 * the stock decrement to the GM over the socket.
 */

const SCOPE = "cp2020-augmented";

/** "Add all shown" asks for confirmation above this many NEW items (guards against dumping the whole catalog). */
const BULK_ADD_CONFIRM_OVER = 20;

/** Above this many rows a list is long enough that the A–Z strip earns its line (Chipware is 205). */
const JUMP_ROWS_OVER = 60;

/**
 * THE LIST WINDOW — only ~a screenful of items exists in the DOM at once; two spacer divs stand in
 * for everything scrolled out. The point is MUTATION MASS: a 2,500-row paint hands ~25,000 nodes to
 * every DOM observer on the page in one batch, and the 2026-08-18 lag investigation measured a
 * password manager's page scanner spending 5-6 s per such batch (import-staging/
 * SHOP-LAG-INVESTIGATION.md — the module's own render was 410 ms and is now ~a tenth of that).
 * Windowing caps every batch, initial paint and scroll alike, at ~window size.
 *
 * Geometry is MEASURED, never assumed: item strides are read off the first painted window
 * (per kind — letter headers and rows differ), and a prefix-offset table maps scrollTop⇄index, so
 * the CSS keeps styling rows however it likes and the look does not change.
 */
const LIST_WINDOW = Object.freeze({
  // A list at or under this many ITEMS renders whole — windowing overhead is pure loss at shelf
  // scale, and every pre-window behavior (scrollIntoView jumps, DOM-complete lists) holds there.
  bypassAt: 150,
  // Items painted beyond each edge of the viewport, so a scroll has settled rows waiting instead
  // of blank spacer. A repaint triggers only when the window's edge enters the overscan.
  overscan: 14,
  // The initial paint's item count (before the first measure knows the real viewport/stride).
  initialCount: 60,
  // Stride fallbacks (px) for a window too empty to measure — one render later they self-correct.
  fallbackRowH: 30, fallbackHeaderH: 24,
});

/**
 * The filter drawer's own state — open/collapsed, and which category groups are expanded.
 *
 * BROWSER-LOCAL, deliberately, and not a game setting. It is a per-person view preference about a
 * window, in the same class as a scroll position: it belongs to the seat someone is sitting in, not
 * to the world, and pushing it through the settings layer would both replicate it to every client
 * and add a world-write to a control that is pressed dozens of times an evening.
 */
const DRAWER_STORE = "cp2020-augmented.shopDrawer";
function readDrawerState() {
  try {
    const o = JSON.parse(localStorage.getItem(DRAWER_STORE) || "null");
    return { open: o?.open !== false, groups: (o && typeof o.groups === "object" && o.groups) ? { ...o.groups } : {} };
  } catch { return { open: true, groups: {} }; }
}
function writeDrawerState(state) {
  try { localStorage.setItem(DRAWER_STORE, JSON.stringify({ open: !!state.open, groups: state.groups ?? {} })); }
  catch { /* storage disabled — the drawer just stops remembering */ }
}

/** The one category a fresh catalog leaves out of its opening set. Ammunition is not a shelf of
 *  goods but a generated caliber × load matrix, and two dozen rows of it sitting at the head of the
 *  alphabet is not what the window is opened for. It is one chip away for anyone who wants it. */
const AMMO_CATEGORY = "Ammo";

/**
 * The category set a fresh catalog carries: every top category the taxonomy names, except Ammo.
 *
 * Derived from CATEGORIES rather than written out, so a category added to the taxonomy is part of
 * the opening set the day it is added and there is no second list to keep in step. A NEW Set per
 * call — the set is mutated in place by every filter click, so one shared instance would leak one
 * window's filters into the next.
 */
function defaultCatalogCats() {
  return new Set(CATEGORIES.map(c => c.key).filter(k => k !== AMMO_CATEGORY));
}

// ── The stall signpost ──────────────────────────────────────────────────────
/**
 * A ONE-TIME, MEASUREMENT-TRIGGERED notice for the person whose browser is stalling around this
 * window. The 2026-08-18 investigation traced exactly this experience to a password-manager
 * extension's page scanner (import-staging/SHOP-LAG-INVESTIGATION.md) — nothing a module can detect
 * by name or fix from inside the page. What it CAN do honestly is measure: a main-thread stall this
 * long while a shop window is open is the symptom, whoever owns it, and the person seeing it gets
 * the pointer everyone in that investigation needed. The observer lives only while a shop window
 * does; the notice fires at most once a session; a client setting mutes it for good.
 */
const STALL_SIGNPOST = Object.freeze({
  // The module's own worst measured main-thread task with the window open was 91 ms (extensionless
  // profile, 2026-08-18); the scanner's passes ran 3,000-6,000 ms. 1,500 sits an order of magnitude
  // above the first and cannot miss the second.
  taskMs: 1500,
});
let _stallObserver = null;
let _stallNoticed = false;
function armShopStallSignpost() {
  if (_stallObserver || _stallNoticed) return;
  try { if (game.settings.get(SCOPE, "shopStallNotice") === false) return; } catch { /* unregistered — arm anyway */ }
  try {
    _stallObserver = new PerformanceObserver((entries) => {
      for (const e of entries.getEntries()) {
        if (e.duration < STALL_SIGNPOST.taskMs || _stallNoticed) continue;
        _stallNoticed = true;
        disarmShopStallSignpost();
        ui.notifications?.warn(game.i18n.format("CYBERPUNK.ShopStallNotice", { seconds: (e.duration / 1000).toFixed(1) }), { permanent: true });
        console.info(`${SCOPE} | a main-thread task of ${Math.round(e.duration)} ms ran with a shop window open. `
          + `The module's own render work measures well under 100 ms — a browser extension scanning the page `
          + `(password managers and ad blockers commonly do) is the usual owner. Limiting that extension's `
          + `site access for this address removes the stall.`);
        return;
      }
    });
    _stallObserver.observe({ entryTypes: ["longtask"] });
  } catch { _stallObserver = null; /* longtask unsupported on this browser */ }
}
function disarmShopStallSignpost() {
  try { _stallObserver?.disconnect(); } catch { /* already gone */ }
  _stallObserver = null;
}

/**
 * "Buy as" by clicking a character sheet. While a shop window is open, a click anywhere on the sheet of
 * a character the user owns makes that character the buyer in every open shop window — the sheet twin
 * of the token-selection gesture (see the controlToken hook in registerShopHooks), and the only one
 * of the two that reaches an actor with no token on the scene.
 *
 * One capture-phase listener on the document, armed by the first shop window's render and removed
 * when the last one closes (the stall signpost's lifecycle): a document-level listener outlives the
 * window that registered it unless it is taken down by hand. Capture, because sheet controls stop
 * their own clicks from bubbling. A `click`, not a pointer press: dragging an item off a sheet starts
 * with a press on it and must not hand the bill to the sheet it was dragged from. The window's own
 * header buttons (close, the ⋮ menu) are left out for the same reason — closing a sheet is not
 * choosing it.
 */
let _sheetBuyerListener = null;
function armSheetBuyerGesture() {
  if (_sheetBuyerListener) return;
  _sheetBuyerListener = (ev) => {
    const frame = ev.target?.closest?.(".application, .window-app");
    if (!frame || ev.target.closest(".window-header button, .window-header .header-control")) return;
    const app = foundry.applications.instances.get(frame.id)
      ?? Object.values(ui.windows ?? {}).find(w => w.id === frame.id);
    const actor = app?.document ?? app?.object;
    if (actor?.documentName !== "Actor" || !canShopAs(actor) || !actor.isOwner) return;
    for (const w of foundry.applications.instances.values()) {
      if (!(w instanceof CatalogBrowser) || w.view === "build") continue;
      if (w.buyer?.uuid === actor.uuid) continue;   // unchanged → don't disturb an open window
      w._cpSyncBuyer(actor, { flash: true });
    }
  };
  document.addEventListener("click", _sheetBuyerListener, true);
}
function disarmSheetBuyerGesture() {
  if (_sheetBuyerListener) document.removeEventListener("click", _sheetBuyerListener, true);
  _sheetBuyerListener = null;
}

/** Split a "packId.itemId" sourceKey (packId itself contains a dot). */
function splitSourceKey(sk) {
  const i = String(sk ?? "").lastIndexOf(".");
  return i < 0 ? [sk, ""] : [sk.slice(0, i), sk.slice(i + 1)];
}

/**
 * THE WORLD'S OWN ITEMS AS A CATALOG SOURCE (2026-12-23; community report 12-16: a homebrew item dragged from the
 * Items sidebar onto a shop's stock tray lit the tray and stocked nothing — stock keys were compendium keys only).
 * A world Item the referee stocks is keyed by its own uuid, "Item.<id>": the "pack" half of that key is the
 * literal `Item`, so every reader that splits a key keeps working, and `resolveSourceDoc` answers it from the
 * world collection instead of a pack. The item is the row's source — no copy — so the shelves follow its edits.
 * Which world items count: those flagged by a tray drop, plus any a shop already stocks (a flag lost to an
 * import or a copy never strands a shelf).
 */
export const WORLD_SOURCE = "Item";
const FLAG_CATALOG = "catalog";
function worldItemInCatalog(item) {
  if (!item || item.pack || item.parent || item.documentName !== "Item") return false;
  if (item.getFlag?.(SCOPE, FLAG_CATALOG) === true) return true;
  const key = `${WORLD_SOURCE}.${item.id}`;
  return Object.values(getShops()).some(sh => !!sh.items?.[key]);
}
/** The document behind a stock key's two halves: a compendium record, or the world's own Item. */
export async function resolveSourceDoc(packId, itemId) {
  if (packId === WORLD_SOURCE) return game.items.get(itemId) ?? null;
  try { return (await game.packs.get(packId)?.getDocument(itemId)) ?? null; } catch { return null; }
}
/** The short pack name categories and services are mapped by; "" for a world item (its own data decides). */
function sourcePackName(packId) { return packId === WORLD_SOURCE ? "" : (game.packs.get(packId)?.metadata?.name ?? ""); }

/** Does a drag carry something the stock tray can take — a catalog row's key, or a document payload? Read from
 *  the transfer's TYPES: the data itself is sealed during dragover. */
function dropCarriesStock(ev) { const t = [...(ev.dataTransfer?.types ?? [])]; return t.includes("text/cp-sourcekey") || t.includes("text/plain"); }
/** The JSON payload of a document drag (the Items sidebar, a compendium, a sheet), or null. */
function dropPayload(ev) { try { const raw = ev.dataTransfer?.getData("text/plain"); return raw ? JSON.parse(raw) : null; } catch { return null; } }
/**
 * THE STOCK KEY FOR A DROPPED DOCUMENT — the ladder, in order:
 *   1. an item in a compendium → that record's key (any Item compendium; a pack the referee has left out of the
 *      catalog still resolves for a shop that stocks it);
 *   2. a world item imported FROM a compendium record that still exists → that record's key (the shelf stays tied
 *      to the book entry rather than to a copy of it);
 *   3. any other world item → the item itself: flagged as a catalog source, indexed, keyed "Item.<id>".
 * An item on a character sheet is refused with a notice naming where to drag from; anything that is not an Item
 * is refused. Returns the key, or null.
 */
export async function stockKeyForDrop(data) {
  const refuse = (key) => { ui.notifications?.warn(game.i18n.localize(`CYBERPUNK.${key}`)); return null; };
  if (!data || data.type !== "Item" || typeof data.uuid !== "string") return refuse("ShopDropNotAnItem");
  const parsed = foundry.utils.parseUuid(data.uuid);
  const docId = parsed?.id ?? parsed?.documentId ?? null;
  if (!docId) return refuse("ShopDropNotAnItem");
  if (parsed.embedded?.length) return refuse("ShopDropEmbedded");
  if (data.uuid.startsWith("Compendium.")) {
    const pack = game.packs.get(parsed.collection?.collection ?? parsed.collection?.metadata?.id ?? "");
    if (!pack || pack.metadata?.type !== "Item" || EXCLUDED_PACKS.has(pack.metadata?.name)) return refuse("ShopDropNotAnItem");
    return `${pack.collection}.${docId}`;
  }
  const item = game.items.get(docId);
  if (!item) return refuse("ShopDropNotAnItem");
  const origin = parseCompendiumSource(item._stats?.compendiumSource);
  if (origin) {
    const pack = game.packs.get(origin.packId);
    if (pack?.metadata?.type === "Item" && !EXCLUDED_PACKS.has(pack.metadata?.name) && pack.index.has(origin.itemId)) return `${origin.packId}.${origin.itemId}`;
  }
  if (item.getFlag(SCOPE, FLAG_CATALOG) !== true) await item.setFlag(SCOPE, FLAG_CATALOG, true);
  clearCatalogIndexCache(); await getCatalogIndex();   // the row exists before the tray that shows it is drawn
  return `${WORLD_SOURCE}.${item.id}`;
}

// ── Catalog index (session cache) ───────────────────────────────────────────
let _catalogIndexPromise = null;
let _catalogIndexBuilt = false;   // set when the build RESOLVES, so a render can test readiness without awaiting
let _indexedPackSig = null;       // the Item compendiums the index was built from, so a pack added or removed since is noticed
const catalogPackSignature = () => catalogPacks().map(p => p.collection).sort().join("|");

async function buildCatalogIndex() {
  _indexedPackSig = catalogPackSignature();
  // Read the GM price-override map ONCE for the whole index (avoids a settings read per row).
  const overrides = getShopPriceOverrides();
  const results = await Promise.all(catalogPacks().map(async (pack) => {
    const packName = pack.metadata.name;
    let idx;
    // `system.attackType` + `system.ammoType` ride the index for the Goon Factory's chemical-posture
    // steer (npcgen/goon-factory.js chemicalCapableRow) — the delivery mechanism and the chambered
    // caliber are what identify a chemical-capable weapon without loading the document.
    try { idx = await pack.getIndex({ fields: ["system.cost", "system.source", "system.weaponType", "system.vehicleType", "system.cyberwareType", "system.cyberwareSubtype", "system.attackType", "system.ammoType", "system.caliber", "flags.cp2020-augmented.borgBody", "type", "img"] }); }
    catch (e) { return []; }
    const items = [];
    for (const e of idx) {
      const type = e.type ?? "misc";
      // A LAUNCHED-GRENADE ROUND is the one ammo document the catalog offers as itself. Bullets are
      // generated caliber x load rows (_buildAmmoCatalogRows) and their documents stay out; a grenade
      // round is a pack document with its own warhead (lookups.js GRENADE_CALIBERS), so it is a row on
      // the Ammo shelf like any other good, keyed, priced at its record and stockable in a shop.
      const grenadeRound = type === "ammo" && isGrenadeRoundCaliber(e.system?.caliber ?? e.system?.ammoType);
      if (EXCLUDED_TYPES.has(type) && !grenadeRound) continue;
      // Pack identity, then item data — the precedence lives in categories.js (resolveCategory).
      const { category, sub } = grenadeRound ? { category: "Ammo", sub: "" } : resolveCategory(packName, type, e.system, e.flags);
      const { supplement, canon } = classifySupplement(e.system?.source);
      // Book-verified corrections to base-pack data (name/cost/priceRange) — data-corrections.js.
      const corr = correctionFor(pack.collection, e._id);
      // Price precedence (compendium → GM override → unpurchasable): an item the base leaves unpriced
      // is NOT free — it shows "GM-priced" and routes a buy through the GM price-request flow. For a
      // variable-price item (corr.priceRange) the GM override wins instead (the range is a suggestion).
      const pr = resolveCatalogPrice(correctedCost(pack.collection, e._id, e.system?.cost), e._id, overrides, { preferOverride: !!corr?.priceRange });
      items.push({
        // A weapon or a piece of cyberware carrying only a placeholder picture shows its glyph (item-glyphs.js).
        id: e._id, packId: pack.collection, name: corr?.name ?? e.name, img: glyphForIndexEntry({ ...e, name: corr?.name ?? e.name }, pack.collection) ?? e.img,
        // A second record of a weapon another pack carries (data-corrections.js `duplicateOf`): kept in the
        // index so a shop that stocks it still resolves, left off the shelves by `browsable`.
        duplicateOf: corr?.duplicateOf ?? null,
        cost: pr.price ?? 0, unpriced: !pr.purchasable, priceRange: corr?.priceRange ?? null,
        type, category, sub, supplement, supplementShort: shortSupplement(supplement), canon,
        attackType: e.system?.attackType ?? "", ammoType: e.system?.ammoType ?? "",
        key: `${pack.collection}.${e._id}`
      });
    }
    return items;
  }));
  const all = results.flat();
  // The world's own stocked items, indexed like compendium rows (WORLD_SOURCE above). A world item has no pack to
  // map a category by, so its own type and data decide; its source tag is classified like any record's.
  for (const item of game.items) {
    if (!worldItemInCatalog(item)) continue;
    const type = item.type ?? "misc";
    const grenadeRound = type === "ammo" && isGrenadeRoundCaliber(item.system?.caliber ?? item.system?.ammoType);
    if (EXCLUDED_TYPES.has(type) && !grenadeRound) continue;
    const { category, sub } = grenadeRound ? { category: "Ammo", sub: "" } : resolveCategory("", type, item.system, item.flags);
    const { supplement, canon } = classifySupplement(item.system?.source);
    const pr = resolveCatalogPrice(item.system?.cost, item.id, overrides, { preferOverride: false });
    const entry = { _id: item.id, name: item.name, type, img: item.img, system: item.system, flags: item.flags };
    all.push({
      id: item.id, packId: WORLD_SOURCE, name: item.name, img: glyphForIndexEntry(entry, WORLD_SOURCE) ?? item.img,
      duplicateOf: null, cost: pr.price ?? 0, unpriced: !pr.purchasable, priceRange: null,
      type, category, sub, supplement, supplementShort: shortSupplement(supplement), canon,
      attackType: item.system?.attackType ?? "", ammoType: item.system?.ammoType ?? "",
      key: `${WORLD_SOURCE}.${item.id}`
    });
  }
  all.sort((a, b) => a.name.localeCompare(b.name));
  return all;
}

/**
 * The part of the index a catalog view may OFFER: everything except the compendiums the referee has left out
 * (settings.js `catalogPackEnabled` — the drawer's Compendiums section; read live so a toggle needs no rebuild)
 * and the records the corrections registry marks as a second copy of another record. The full index stays the
 * lookup for a shop's own stock, so an item stocked from a pack turned off keeps its name, picture and price.
 * An unarmed technique is left out too: it is something a character does, not something a shop sells.
 */
function browsable(all) {
  // A generated row (the ammunition shelf: a caliber × load matrix, no document) belongs to no compendium, so the
  // pack filter has nothing to say about it. Asking the filter about a missing pack id hid the whole shelf.
  return all.filter(it => !it.duplicateOf && (!it.packId || catalogPackEnabled(it.packId)) && !isUnarmedTechnique(it));
}

/** Is this index row an unarmed technique? The base melee pack files Strike and Kick as weapons with the
 *  attack type "Martial" so a sheet can roll them; the attack type is what says so, not the name. PURE. */
function isUnarmedTechnique(it) {
  return it.type === "weapon" && String(it.attackType ?? "").trim().toLowerCase() === "martial";
}

export function getCatalogIndex() {
  if (!_catalogIndexPromise) {
    // Each settle checks it is still THE build: a cache cleared mid-build must not have the stale
    // build mark the new one ready (or clear the new one's promise when it fails).
    const build = buildCatalogIndex()
      .then(all => { if (_catalogIndexPromise === build) _catalogIndexBuilt = true; return all; })
      .catch(e => { if (_catalogIndexPromise === build) _catalogIndexPromise = null; throw e; });
    _catalogIndexPromise = build;
  }
  return _catalogIndexPromise;
}
/** Is the index BUILT? Answers synchronously, so a render can choose between the rows and the pending
 *  panel without awaiting (awaiting is what would hold the whole window closed on the first open). */
export function catalogIndexReady() { return _catalogIndexBuilt; }
export function clearCatalogIndexCache() { _catalogIndexPromise = null; _catalogIndexBuilt = false; }

/**
 * A GM price override was saved or cleared — the `shopPriceOverrides` setting's onChange, which runs
 * on every connected client (module/settings.js).
 *
 * The index resolves each row's price once, when it is built, and is then kept for the session; so an
 * approved price request charged the new price while every open catalog went on showing "GM-priced"
 * until a reload. Dropping the index and re-rendering the open shop windows rebuilds it against the
 * new map (the windows show their loading panel for the length of that build, then the rows).
 */
export function refreshCatalogIndex() {
  clearCatalogIndexCache();
  for (const w of foundry.applications.instances.values()) {
    if (w instanceof CatalogBrowser && w.rendered) w.render();
  }
}
export const refreshCatalogPrices = refreshCatalogIndex;

/** key → index row, for resolving a shop's sourceKeys to catalog entries. */
function indexByKey(all) { const m = new Map(); for (const it of all) m.set(it.key, it); return m; }

/** The generated ammo rows + the signature of the settings they were generated from (see
 *  _ammoCatalogRows). Module scope, so every window shares one build per session. */
let _ammoRowsCache = null;
let _ammoRowsSig = null;
/** The load a generated ammunition row's picker shows (catalog-rows.hbs .cp-catalog-ammo-load); standard when it has none. */
const pickedLoadOf = (rowEl) => rowEl?.querySelector(".cp-catalog-ammo-load")?.value ?? "standard";
export function clearAmmoCatalogRowsCache() { _ammoRowsCache = null; _ammoRowsSig = null; }

/** The buyer strip's own template — rendered whole by the initial render and again, alone, whenever
 *  the buyer changes. */
const BUYER_BAR_TEMPLATE = "modules/cp2020-augmented/templates/shop/buyer-bar.hbs";

export class CatalogBrowser extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {Actor|null} buyer
   * @param {{view?:string, shopId?:string}} [options]
   */
  constructor(buyer, options = {}) {
    super(options);
    this.buyer = buyer ?? null;
    this.view = options.view ?? "home";   // home | catalog | build | storefront
    this.shopId = options.shopId ?? null;
    this._search = "";
    /** Opening state, not an empty state: the window opens on its item list already filtered to
     *  the default set (see defaultCatalogCats). An empty set still means "no category filter",
     *  which is what the drawer's Clear returns it to. */
    this._cats = defaultCatalogCats();
    /** @see _takeCatsOffDefault — true only while `_cats` is still the set the window built. */
    this._catsPristine = true;
    this._books = new Set();
    this._drawer = readDrawerState();
    this._catalogIndexWait = null;   // the one pending "re-render when the index lands" (see _awaitCatalogIndex)
    /**
     * Per-row dropdown choices the GM/player has made — the ammo LOAD — keyed by
     * row identity and re-applied after every render (see _activateRowChoices).
     *
     * ⛔ WHY THIS EXISTS. Every buy ends in `this.render()`, and a render rebuilds the rows from the
     * template, where both selects are emitted at their DEFAULT option. So picking Armor-Piercing and
     * buying a box silently reset the row to Standard — and the next box, bought by clicking the same
     * button in the same place, was a different kind of ammunition. The reset was invisible unless you
     * happened to re-read the dropdown, which is exactly the sort of thing nobody re-reads.
     *
     * Instance state, not a setting: it is a working choice inside one window session, so it lives as
     * long as the window and dies with it. Reopening the shop is a fresh counter.
     */
    this._rowChoices = new Map();
  }

  static DEFAULT_OPTIONS = {
    classes: ["cyberpunk", "cp-catalog"],
    // 820 tall: the filter drawer stacks categories over the books column, and at 720 the books
    // list showed ~5 of 33 rows (field report 2026-08-19). Still comfortably inside a 1080p screen
    // at 175% OS scaling (~1097 CSS px). Resizable as ever; this is only the first impression.
    position: { width: 880, height: 820 },
    window: { title: "CYBERPUNK.ShopTitle", resizable: true },
  };

  static PARTS = {
    // Single part = the existing one-template, conditional-by-view shop UI. `scrollable` preserves the
    // scroll position of EACH listed container across the `this.render()` a filter/search click triggers
    // (replaces the old V1 _render scroll-capture override). All three panels carry their own
    // `overflow-y:auto` (css §.cp-catalog-list/.cp-catalog-filters/.cp-src-scroll), so each needs listing —
    // otherwise clicking a category/book chip while the filter compartment is scrolled snaps it back to top.
    // ⛔ `.cp-catalog-list` is NOT core-scrollable. Core restores scroll positions BEFORE _onRender
    // inflates the windowing pads, so a mid-scroll re-render clamps scrollTop against the bare
    // ~60-row strip (field-measured 2026-08-19: 3000 → 1623 on a drawer toggle, = strip height
    // minus viewport). The window restores its own position in `_activateListWindow`, after the
    // pads exist. The drawer/book columns stay core-managed — they have no pads to wait for.
    main: { template: "modules/cp2020-augmented/templates/shop/catalog.hbs", scrollable: [".cp-drawer-cats", ".cp-src-scroll"] },
  };

  /** True when this view is ABOUT a shop and that shop is gone (deleted from under the window). */
  _shopMissing() { return (this.view === "build" || this.view === "storefront") && !this._shop(); }

  get title() {
    // A window pointed at a deleted shop is neither a builder nor a storefront nor the catalog —
    // titling it "Shopping Catalog" was the last thing left claiming it still had content.
    if (this._shopMissing())        return game.i18n.localize("CYBERPUNK.ShopGoneTitle");
    if (this.view === "build")      return game.i18n.format("CYBERPUNK.ShopBuilderTitle", { name: this._shop()?.name ?? "" });
    if (this.view === "storefront") return this._shop()?.name ?? game.i18n.localize("CYBERPUNK.ShopTitle");
    if (this.view === "catalog")    return game.i18n.localize("CYBERPUNK.CatalogTitle");
    return game.i18n.localize("CYBERPUNK.ShopTitle");
  }

  _shop() { return this.shopId ? getShop(this.shopId) : null; }

  /** Characters the current user can shop AS (players: their owned chars; GM: see below).
   *  Lets a player with several characters pick who's buying instead of fishing for the right token.
   *
   *  The GM list used to be just [own character, current buyer], which for a typical GM is [] — an
   *  empty picker. A GM who opened the shop with nothing selected therefore had no way to name a buyer
   *  at all and had to close and reopen the window with a token pre-selected. It now also carries the
   *  actors of any CONTROLLED tokens and every player's ASSIGNED character, so "buy ammo for her" is a
   *  pick rather than canvas gymnastics. Deliberately NOT every actor in the world — a GM's actor
   *  directory is thousands long and the picker is a strip, not a browser. */
  _buyerOptions() {
    let cands;
    if (game.user.isGM) cands = [
      ...(canvas?.tokens?.controlled ?? []).map(t => t.actor),
      ...(game.users?.contents ?? []).map(u => u.character),
      game.user.character,
      this.buyer,
    ].filter(Boolean);
    else cands = (game.actors?.contents ?? []).filter(a => a?.isOwner);
    const seen = new Set();
    return cands
      .filter(a => (a?.type === "character" || a?.type === "npc") && !seen.has(a.id) && seen.add(a.id))
      .map(a => ({ id: a.id, name: a.name, selected: a.id === this.buyer?.id }))
      .sort((x, y) => x.name.localeCompare(y.name));
  }

  /** Switch view (+ optional shop) and re-render. */
  navigate(view, shopId = null, render = true) {
    this.view = view;
    this.shopId = shopId;
    this._search = "";
    this._cats = defaultCatalogCats();
    this._catsPristine = true;
    this._books = new Set();
    // Plain render (NOT force): in-window navigation (Catalog, a custom shop, Back, …) just swaps the
    // view — it must not "reopen" the window, which would trip the global shimmer-on-reopen wrap. The
    // genuine external reopen (openShopWindow) keeps its own explicit shimmer.
    if (render) this.render();
  }

  // ── Shared row helpers ─────────────────────────────────────────────────────
  _filterRows(all, { isGM, cfg, search }) {
    // Both filter dimensions are additive (OR within, AND across): no chips in a dimension = that dimension
    // matches everything; selecting chips narrows to the UNION of those chips. The "Core" book chip uses the
    // synthetic key "__core__" and matches by canon (covers both the tagged core book and untagged core gear).
    const catsActive = this._cats.size > 0;
    const booksActive = this._books.size > 0;
    const matchesCat = (it) => !catsActive || this._cats.has(it.category) || this._cats.has(`${it.category}/${it.sub}`);
    const matchesBook = (it) => !booksActive || (it.canon === "core" && this._books.has("__core__")) || this._books.has(it.supplement);
    const rows = [];
    for (const it of browsable(all)) {
      if (!isVisibleTo(it.supplement, it.canon, cfg, isGM)) continue;
      if (!matchesCat(it)) continue;
      if (!matchesBook(it)) continue;
      if (search && !it.name.toLowerCase().includes(search)) continue;
      rows.push({ ...it });
    }
    return rows;
  }
  _assignLetters(arr, collect, letters) {
    const seen = new Set();
    for (const r of arr) {
      const L = (r.name[0] || "#").toUpperCase();
      r._letter = /[A-Z]/.test(L) ? L : "#";
      if (!seen.has(r._letter)) { seen.add(r._letter); r._first = true; if (collect) letters.push(r._letter); }
    }
  }
  _greedySort(rows, search) {
    const band = (n) => { const s = n.toLowerCase(); return s === search ? 0 : s.startsWith(search) ? 1 : 2; };
    rows.sort((a, b) => band(a.name) - band(b.name) || a.name.localeCompare(b.name));
  }
  /**
   * The live counts painted on every filter button and every landing tile.
   *
   * ⛔ PER VIEWER, and that is the point. The pool is what THIS viewer is allowed to see — a player
   * whose GM has hidden three books gets counts that never mention their contents, and a category
   * whose whole content is hidden counts zero and is not offered at all. Handing a player a "Weapons
   * 1,079" tile that opens onto 103 rows is worse than not offering the tile.
   *
   * Faceted, in the ordinary way: a category's count is taken with the BOOK filters applied and its
   * own dimension ignored, and a book's count the other way round. So the numbers answer "how many
   * would I get if I picked this next", which is the question a filter list is asked.
   */
  _facetCounts(all, { isGM, cfg }) {
    const pool = browsable(all).filter(it => isVisibleTo(it.supplement, it.canon, cfg, isGM));
    const booksActive = this._books.size > 0;
    const catsActive = this._cats.size > 0;
    const matchesBook = (it) => !booksActive || (it.canon === "core" && this._books.has("__core__")) || this._books.has(it.supplement);
    const matchesCat = (it) => !catsActive || this._cats.has(it.category) || this._cats.has(`${it.category}/${it.sub}`);
    const cat = new Map(), sub = new Map(), book = new Map();
    let core = 0;
    for (const it of pool) {
      if (matchesBook(it)) {
        cat.set(it.category, (cat.get(it.category) ?? 0) + 1);
        const k = `${it.category}/${it.sub}`;
        sub.set(k, (sub.get(k) ?? 0) + 1);
      }
      if (matchesCat(it)) {
        book.set(it.supplement, (book.get(it.supplement) ?? 0) + 1);
        if (it.canon === "core") core++;
      }
    }
    book.set("__core__", core);
    return { cat, sub, book, total: pool.length };
  }

  /** The category half of the drawer: two levels, live counts, and no shelf this viewer would find
   *  empty (an ACTIVE shelf is always kept, so a filter can never become unreachable mid-session). */
  _catTree(counts) {
    // An UNTOUCHED default set shows NO highlights (user ruling 2026-08-19): the opening wall of
    // lit chips read as "several filters already applied" when it was just the default view. The
    // highlight now marks a DELIBERATE choice — the first click/stroke consumes the pristine flag
    // and lights normally from there. Membership (`has`) still drives shelf reachability and the
    // filter itself; only the lit look is suppressed while pristine. Books are untouched — their
    // always-on active marks are the visibility signal the user wants kept.
    const lit = !this._catsPristine;
    return CATEGORIES.map(c => {
      const subs = c.subs
        .map(s => {
          const has = this._cats.has(`${c.key}/${s}`);
          return { key: `${c.key}/${s}`, label: shopSubLabel(s), active: has && lit, has, count: counts.sub.get(`${c.key}/${s}`) ?? 0 };
        })
        .filter(s => s.count > 0 || s.has);
      const count = counts.cat.get(c.key) ?? 0;
      return {
        key: c.key, label: shopCatLabel(c.key), active: this._cats.has(c.key) && lit, count,
        // Groups start CLOSED (user ruling 2026-08-19): the top row is the overview, the caret +
        // indent say "more under here", and the books column gets the space. Only an explicit
        // expand is remembered (browser-local), so anyone who prefers open pays one click once.
        subs, hasSubs: subs.length > 0, expanded: this._drawer.groups[c.key] === true,
      };
    }).filter(c => c.count > 0 || this._cats.has(c.key) || c.subs.some(s => s.has));
  }

  /** The whole drawer's render context — the one component both the catalog and the builder mount. */
  _drawerContext(all, { isGM, cfg, canCurate }) {
    const counts = this._facetCounts(all, { isGM, cfg });
    return {
      counts,
      drawer: {
        open: this._drawer.open !== false,
        anyActive: this._cats.size > 0 || this._books.size > 0,
        cats: this._catTree(counts),
        books: this._booksPanel(all, { isGM, cfg, canCurate, counts }),
        packs: this._packsPanel(all, { isGM, canCurate }),
      },
    };
  }

  /** The Compendiums panel (the GM's catalog and build views only): every Item compendium the catalog scans,
   *  grouped by where it comes from — the referee's own world first — each with its membership checkbox and the
   *  number of rows it puts on the shelves. The groups are the pack's package (categories.js catalogPackGroup). */
  _packsPanel(all, { isGM, canCurate }) {
    if (!isGM || !canCurate) return { show: false, groups: [] };
    const counts = new Map();
    for (const it of all) if (!it.duplicateOf) counts.set(it.packId, (counts.get(it.packId) ?? 0) + 1);
    const groups = { world: [], module: [], base: [], addon: [], other: [] };
    // The world's own stocked items are one row of the world group, under the pseudo pack id "Item".
    const worldCount = counts.get(WORLD_SOURCE) ?? 0;
    if (worldCount > 0) groups.world.push({ id: WORLD_SOURCE, label: game.i18n.localize("CYBERPUNK.CatalogWorldItems"), count: worldCount, enabled: catalogPackEnabled(WORLD_SOURCE) });
    for (const pack of catalogPacks()) {
      const id = pack.collection;
      groups[catalogPackGroup(pack)].push({ id, label: pack.metadata.label ?? pack.metadata.name, count: counts.get(id) ?? 0, enabled: catalogPackEnabled(id) });
    }
    const labelKeys = { world: "CatalogPacksGroupWorld", module: "CatalogPacksGroupModule", base: "CatalogPacksGroupBase", addon: "CatalogPacksGroupAddon", other: "CatalogPacksGroupOther" };
    const list = Object.keys(groups)
      .map(k => ({ key: k, label: game.i18n.localize(`CYBERPUNK.${labelKeys[k]}`), packs: groups[k].sort((a, b) => a.label.localeCompare(b.label)) }))
      .filter(g => g.packs.length);
    return { show: list.length > 0, groups: list, expanded: this._drawer.groups.__packs__ === true };
  }

  /** The "Books" filter panel: one chip per source book that has items (Core pinned at the top, then
   *  official, then homebrew). Each chip is a display filter; on the GM's catalog/build view each official
   *  /homebrew chip also carries an eye toggle for player visibility (the old per-source curation). */
  _booksPanel(all, { isGM, cfg, canCurate, counts }) {
    all = browsable(all);   // a book whose only items sit in a hidden pack gets no chip
    const present = new Set(all.map(i => i.supplement + " " + i.canon));
    const enabled = cfg.enabledSources ?? {};
    const seen = (name, canon) => present.has(name + " " + canon) && (isGM || isVisibleTo(name, canon, cfg, false));
    const mk = (names, canon) => names.filter(n => seen(n, canon)).map(n => ({
      key: n, name: n, short: shortSupplement(n), count: counts?.book.get(n) ?? 0,
      active: this._books.has(n), curate: canCurate, enabled: enabled[n] === true
    }));
    const coreLabel = game.i18n.localize("CYBERPUNK.CatalogCore");
    const core = all.some(i => i.canon === "core")
      ? [{ key: "__core__", name: coreLabel, short: coreLabel, count: counts?.book.get("__core__") ?? 0, active: this._books.has("__core__"), curate: false }]
      : [];
    // A tag the classifier does not recognise names a book of its own (supplements.js
    // classifySupplement), so the list is the known titles PLUS every such book the index carries.
    const officialNames = new Set(knownOfficialSupplements());
    for (const i of all) if (i.canon === "official") officialNames.add(i.supplement);
    const official = mk([...officialNames].sort(), "official");
    const homebrew = shopAllowHomebrew() ? mk(knownNoncanonSources(), "noncanon") : [];
    const total = core.length + official.length + homebrew.length;
    // canCurate gates the eye-toggles AND the one-line hint that explains them (GM catalog/build only).
    // Show the panel for the GM whenever any book exists; for players only when there's >1 to pick between.
    return { core, official, homebrew, allowHomebrew: shopAllowHomebrew(), canCurate, show: total > 0 && (isGM || total > 1) };
  }
  /** Resolve a shop's stock to display rows (joined to the catalog index). */
  _vendorRows(def, idxMap) {
    // The index is a session cache, so a GM price saved since it was built (an approved price request)
    // is not in it. Re-resolve against the live override map so the shelf shows that price at once.
    const overrides = getShopPriceOverrides();
    return Object.keys(def.items).map(sk => {
      const e = normalizeShopItem(def.items[sk]);
      // An AMMUNITION line (shops.js ammoStockKey): a caliber × load box the catalog generates rather than a record —
      // its row is built here from the registry, priced at the box price unless the shop prices it.
      const am = parseAmmoStockKey(sk);
      if (am) {
        const cal = getCalibers()[am.caliber];
        const mod = AMMO_MODIFIERS[am.modifier];
        const available = !!cal && !!mod && modifierAppliesToCaliber(am.modifier, am.caliber);
        const catalogCost = available ? getAmmoBoxPrice(am.caliber, am.modifier) : 0;
        const eff = available ? effectivePrice(def, sk, catalogCost) : null;
        return {
          sourceKey: sk, packId: "", itemId: "", available, ammoStock: am,
          name: available ? `${cal.label ?? am.caliber} — ${mod.label ?? am.modifier}` : game.i18n.localize("CYBERPUNK.ShopItemUnavailable"),
          img: "modules/cp2020-augmented/img/weapon-icon.svg",
          category: "Ammo", sub: "", supplement: "", boxSize: available ? (Number(getCaliberBox(am.caliber).box) || 1) : 0,
          catalogCost, override: e.price, unlimited: e.unlimited, qty: e.qty,
          stockLabel: game.i18n.format("CYBERPUNK.ShopStockCount", { n: e.qty }),
          eff, unpriced: eff === null, soldOut: !e.unlimited && e.qty <= 0
        };
      }
      const idx = idxMap.get(sk);
      const [packId, itemId] = splitSourceKey(sk);
      const catalogCost = idx ? idx.cost : 0;
      const pr = idx ? resolveCatalogPrice(idx.unpriced ? 0 : idx.cost, itemId, overrides, { preferOverride: !!idx.priceRange }) : null;
      // ⏪ The clothing style multiplier is RETIRED (2026-12-23): the base fashion pack already prices every
      // garment at every style, so the tier multiplied a printed price a second time. A `style` left on an old
      // stock entry is read and ignored; clothing is priced as printed like everything else.
      // No shop price and no catalog price: eff is null, the row says "GM-priced" and a buy asks the GM
      // for a price (purchaseShopItem). A row whose item is missing from the index keeps a 0 base.
      const eff = effectivePrice(def, sk, pr ? pr.price : 0);
      return {
        sourceKey: sk, packId, itemId, available: !!idx,
        name: idx?.name ?? game.i18n.localize("CYBERPUNK.ShopItemUnavailable"),
        img: idx?.img ?? "icons/svg/item-bag.svg",
        category: idx?.category ?? "", sub: idx?.sub ?? "", supplement: idx?.supplement ?? "",
        catalogCost, override: e.price, unlimited: e.unlimited, qty: e.qty,
        // "(4)" beside a price reads as a footnote or a second price. Say what the number counts.
        stockLabel: game.i18n.format("CYBERPUNK.ShopStockCount", { n: e.qty }),
        eff, unpriced: eff === null, soldOut: !e.unlimited && e.qty <= 0
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Generated catalog rows for ammunition — one per caliber (incl. GM-custom calibers). Price shown is
   *  the STANDARD box price; the per-row load dropdown re-prices live and the Buy charges box × boxes.
   *
   *  Memoized at module scope against `ammoCatalogSignature()`. The caliber × load matrix is the same
   *  object graph on every render of every window, and rebuilding it was ~5ms of every catalog render
   *  for a set that changes only when the GM registers a custom caliber or changes the pricing mode —
   *  both of which move the signature. `_filterRows` copies every row before anything decorates it, so
   *  the shared originals are only ever read. */
  _ammoCatalogRows() {
    const sig = ammoCatalogSignature();
    if (_ammoRowsCache && _ammoRowsSig === sig) return _ammoRowsCache;
    _ammoRowsSig = sig;
    _ammoRowsCache = this._buildAmmoCatalogRows();
    return _ammoRowsCache;
  }

  _buildAmmoCatalogRows() {
    const img = "modules/cp2020-augmented/img/weapon-icon.svg";
    // A bore the registry carries UNPRICED (costClass "none": a printed bore no book prices, kept so its weapon can
    // load — lookups.js, the printed-bores block) gets no generated row: a 0eb box of one round is not a thing to
    // sell. Such ammunition is made by hand until the referee prices the bore.
    return Object.entries(getCalibers()).filter(([, c]) => (c?.costClass ?? "none") !== "none").map(([id, c]) => ({
      ammo: true, caliber: id,
      name: (c && c.label) ? c.label : id,
      img, cost: getAmmoBoxPrice(id, "standard"), boxSize: Number(getCaliberBox(id).box) || 1,
      // Load dropdown scoped to THIS caliber's family (arrow loads never appear on a bullet and vice
      // versa) — the same helper the item sheet uses. Standard is first (universal), matching `cost`.
      loads: modifiersForCaliber(id).map(([mid, m]) => ({ id: mid, label: (m && m.label) ? m.label : mid })),
      type: "ammo", category: "Ammo", sub: "",
      supplement: "Untagged", supplementShort: "", canon: "core",
      key: ""   // not a compendium doc → no source key (keeps it out of shop curation; its drag-to-buy
                // payload is the caliber + load instead — see _activatePurchaseDrag)
    }));
  }

  // ── context (V2 _prepareContext; was getData) ───────────────────────────────
  async _prepareContext(options) {
    const isGM = game.user.isGM;
    // A compendium created or deleted since the index was built (Foundry raises no document hook for that):
    // the next render rebuilds rather than serving a pack set that no longer exists.
    if (_catalogIndexBuilt && _indexedPackSig !== null && catalogPackSignature() !== _indexedPackSig) clearCatalogIndexCache();
    // "View as player" covers every view a player can stand in — the shop directory, the catalog and a
    // storefront. The builder is the GM's own workbench and keeps the GM's view whatever the switch says.
    const playerFacing = this.view !== "build";
    const viewAsPlayer = playerFacing && isShopViewAsPlayer();
    const common = {
      isGM, view: this.view,
      isHome: this.view === "home", isCatalog: this.view === "catalog",
      isBuild: this.view === "build", isStorefront: this.view === "storefront",
      hasBuyer: !!this.buyer,
      buyerName: this.buyer?.name ?? "",
      buyerFunds: this.buyer ? (Number(this.buyer.system?.eurobucks) || 0) : 0,
      buyerOptions: this._buyerOptions(),
      showSource: shopShowSource(), search: this._search,
      searching: !!this._search.trim(),
      // GM setup mode is CLIENT state (module/shop/setup-mode.js), so it is read fresh into every
      // render rather than stored on the app — two shop windows on one client agree by construction.
      // Its badge belongs to the two GM workbenches; the storefront is the player-facing view, and a
      // GM standing in it is looking at what a player sees, not furnishing.
      setupMode: isShopSetupMode(),
      showSetupToggle: isGM && (this.view === "catalog" || this.view === "build"),
      // Client state like setup mode (module/shop/view-as-player.js), read fresh into every render.
      viewAsPlayer, showViewAsPlayerToggle: isGM && playerFacing,
    };
    // Who the LIST is drawn for. Only the visibility rule, the book chips and their counts read this;
    // everything else (Manage, add-to-shop, the buy routes) keeps reading the real `isGM`.
    const listAsGM = isGM && !viewAsPlayer;
    if (this.view === "home") return { ...common, ...this._dataHome(isGM, listAsGM) };
    // A view that is ABOUT a shop, whose shop has been deleted, is a dead end — it gets its own
    // panel with a route out rather than a sentence under a header full of inert controls.
    if (this._shopMissing()) return { ...common, missing: true, showSearch: false };

    // Every other view lists compendium rows, which come from the catalog index — built on first demand
    // (one field-projected getIndex per pack). The cost depends on the core version: measured ~931ms over
    // 52 real pack-index requests on v13, but ~4ms with no extra requests on v14, which already has the
    // indices resident by `ready`. Awaiting it inline holds the window shut for however long that takes,
    // so the first open renders the pending panel instead and `_awaitCatalogIndex` re-renders into the
    // real rows the moment the build lands — on v14 that is a frame or less, and the panel is not meant
    // to linger past the genuine wait. Once built, `catalogIndexReady()` stays true for the session and
    // this branch never runs again.
    if (!catalogIndexReady()) {
      this._awaitCatalogIndex();
      return { ...common, catalogLoading: true };
    }
    const all = await getCatalogIndex();
    const cfg = shopSourceConfig();
    // The TEXT search is applied CLIENT-SIDE (_applySearch) — the server renders the full
    // category/book-filtered set once, and typing just shows/hides rows with NO re-render. This keeps the
    // search box responsive (a full re-render per keystroke lags badly + drops input when popped out).
    const search = "";
    if (this.view === "catalog") {
      // Ammo isn't a compendium pack (caliber × load matrix, box pricing) — fold it into the master
      // catalog as generated rows. Only the catalog view shows ammo; custom shops curate compendium docs.
      const merged = [...all, ...this._ammoCatalogRows()].sort((a, b) => a.name.localeCompare(b.name));
      return this._windowListContext({ ...common, ...this._dataCatalog(merged, { isGM: listAsGM, cfg, search }) });
    }
    if (this.view === "build")      return this._windowListContext({ ...common, ...this._dataBuild(all, { isGM, cfg, search }) });
    return this._windowListContext({ ...common, ...this._dataStorefront(all, { isGM, listAsGM, cfg, search }) });
  }

  /**
   * The window's data half, run once per render on whichever view carries a row list: flatten the
   * rows into the item strip (headers interleaved, exactly as the template used to), remember the
   * base set + the flags the row partial reads, and hand the context only the initial window. The
   * template's spacers + `_activateListWindow` take it from there.
   */
  _windowListContext(ctx) {
    this._itemStrides = null;   // stale the geometry — the coming render may restyle anything
    this._itemOffsets = null;
    this._winRange = null;
    this._searchDirty = false;  // the fresh render paints the unsearched strip
    if (!Array.isArray(ctx.rows)) { this._baseRows = null; this._listItems = []; return ctx; }
    this._baseRows = ctx.rows;
    this._listFlags = {
      isBuild: ctx.isBuild, isCatalog: ctx.isCatalog, isGM: ctx.isGM,
      showSource: ctx.showSource, hasBuyer: ctx.hasBuyer,
    };
    this._listItems = this._flattenListItems(ctx.rows, { searching: false });
    const n = this._listItems.length;
    ctx.windowItems = n <= LIST_WINDOW.bypassAt ? this._listItems : this._listItems.slice(0, LIST_WINDOW.initialCount);
    return ctx;
  }

  /** Rows → the item strip the partial paints: divider/letter headers become their own entries
   *  (dropped while a text search narrows — headers are meaningless mid-search, exactly the rule
   *  the old `.cp-searching` CSS applied), and a row a buyer has typed a quantity into gets it
   *  back through the same `_rowChoices` register the load/style dropdowns already use. */
  _flattenListItems(rows, { searching = false } = {}) {
    const items = [];
    for (const r of rows) {
      if (!searching) {
        if (r._featuredDivider) items.push({ header: `★ ${game.i18n.localize("CYBERPUNK.ShopFeatured")}` });
        if (r._restDivider) items.push({ header: game.i18n.localize("CYBERPUNK.ShopMoreCatalog") });
        if (r._first) items.push({ header: r._letter, headerLetter: r._letter });
      }
      const key = this._rowDataKey(r);
      const qty = key ? this._rowChoices.get(key)?.qty : null;
      // `buyQty`, not `qty`: a shop row's `qty` is the shelf's STOCK count, and the quantity box used
      // to read that same field — so a storefront row opened pre-filled with the whole shelf.
      items.push({ r: qty ? { ...r, buyQty: qty } : r });
    }
    return items;
  }

  /** The data-side twin of `_rowChoiceKey` (which reads the rendered row's dataset). */
  _rowDataKey(r) {
    if (r.ammo && r.caliber) return `ammo:${r.caliber}`;
    return r.key || r.sourceKey || r.itemId || r.id || "";
  }

  /** Start (or join) the index build behind the pending panel and re-render once it resolves.
   *  Two guards: `_catalogIndexWait` keeps ONE pending re-render per window no matter how many renders
   *  happen while the build runs, and the resolve leg checks `this.rendered` so a window the user closed
   *  mid-build re-renders nothing. A failed build logs and leaves the panel up — re-rendering there would
   *  just kick the build again and spin. */
  _awaitCatalogIndex() {
    if (this._catalogIndexWait) return;
    this._catalogIndexWait = getCatalogIndex().then(
      () => { this._catalogIndexWait = null; if (this.rendered) this.render(); },
      (err) => { this._catalogIndexWait = null; console.error(`${SCOPE} | catalog index build failed`, err); }
    );
  }

  /** The directory. Drawn for a player when the GM is viewing as one (`listAsGM` false): only the shops
   *  a player is offered — open, and shared with them — and no Create entry. */
  _dataHome(isGM, listAsGM = isGM) {
    const shops = shopsVisibleTo(game.user, { asPlayer: !listAsGM }).map(s => {
      const count = Object.keys(s.items).length;
      return { id: s.id, name: s.name, open: s.open, fullSearch: s.fullSearch, count, countLabel: itemCountLabel(count) };
    });
    return { shops, canCreate: listAsGM, hasShops: shops.length > 0 };
  }

  /**
   * THE FIRST TOUCH of the category set replaces it; every touch after that adds to it.
   *
   * ⛔ WHY. The window opens with every top category lit, which is an honest picture of what is on
   * screen but a poor thing to filter FROM: the set is additive, so pressing Pistols on a set that
   * already holds Weapons widens it and the list does not move. The obvious control appeared to do
   * nothing. So the FIRST press against an untouched default set means "I want this one" — it wipes
   * the eight defaults and keeps the one pressed. From then on the column behaves exactly as it
   * always has, and Clear still empties the set outright.
   *
   * ⛔ TRACKED BY FLAG, NOT BY COMPARING CONTENTS. A person who empties the set and then hand-rebuilds
   * the same eight categories has said something deliberate, and the next click must add to their
   * work rather than throw it away. Only a set this window BUILT is pristine; a set that merely looks
   * like one is not. The flag is raised at the two places the default is built (the constructor and
   * `navigate`) and lowered by the first mutation from any route.
   *
   * @param {string} [key] the chip being pressed; it becomes the whole set
   * @returns {boolean} true if this call consumed the pristine state (the caller's own toggle is then
   *                    already done and must not run)
   */
  _takeCatsOffDefault(key) {
    if (!this._catsPristine) return false;
    this._catsPristine = false;
    this._cats.clear();
    if (key) this._cats.add(key);
    return true;
  }

  /** The A–Z strip earns its line on any list long enough that scrolling it is a chore — which the
   *  opening list, filtered to the default set, comfortably is. A 22-row shotgun shelf gets a strip
   *  of two letters and no benefit, so the row count is the whole of the question: the set of active
   *  filters says nothing about how far the list runs. */
  _showJump(rows) { return rows.length > JUMP_ROWS_OVER; }

  _dataCatalog(all, { isGM, cfg, search }) {
    const { drawer } = this._drawerContext(all, { isGM, cfg, canCurate: isGM });
    const rows = this._filterRows(all, { isGM, cfg, search });
    const letters = [];
    if (search) this._greedySort(rows, search);
    else this._assignLetters(rows, true, letters);
    return {
      showFilters: true, showJump: this._showJump(rows), showSearch: true,
      rows, rowCount: rows.length, letters, drawer,
    };
  }

  _dataBuild(all, { isGM, cfg, search }) {
    const def = this._shop();
    if (!def) return { missing: true, showSearch: false };
    const idxMap = indexByKey(all);
    const vendor = this._vendorRows(def, idxMap);
    // The builder lists the generated ammunition rows beside the records: a shop stocks a caliber at a load from them
    // (shops.js ammoStockKey), so they must be here to be added. (The catalog view has always listed them.)
    const rows = this._filterRows([...all, ...this._ammoCatalogRows()].sort((a, b) => a.name.localeCompare(b.name)), { isGM, cfg, search }).map(it => ({ ...it, inShop: !!it.key && !!def.items[it.key] }));
    const letters = [];
    if (search) this._greedySort(rows, search);
    else this._assignLetters(rows, true, letters);
    return {
      showFilters: true, showJump: this._showJump(rows), showSearch: true,
      shop: { id: def.id, name: def.name, open: def.open, fullSearch: def.fullSearch, discountPct: def.discountPct, notes: def.notes },
      vendor, vendorCount: vendor.length,
      rows, rowCount: rows.length, letters,
      ...this._drawerContext(all, { isGM, cfg, canCurate: isGM }),
    };
  }

  _dataStorefront(all, { isGM, listAsGM = isGM, cfg, search }) {
    const def = this._shop();
    if (!def) return { missing: true, showSearch: false };
    // A closed shop shows a player its "closed" notice and nothing else; the GM sees its shelves — unless
    // viewing as a player, when the GM gets the notice too.
    // Manage stays the GM's whatever the switch says, so the builder is one click away from the notice.
    if (def.open === false && !listAsGM) return { closed: true, showSearch: false, shop: { id: def.id, name: def.name }, manageBack: isGM };
    const idxMap = indexByKey(all);
    const fullSearch = def.fullSearch === true;
    let curated = this._vendorRows(def, idxMap)
      .filter(r => fullSearch || !search || r.name.toLowerCase().includes(search))
      .map(r => ({ ...r, curated: true }));

    if (!fullSearch) {
      this._assignLetters(curated, false, []);
      return {
        showSearch: true, showFilters: false, showJump: false,
        shop: { id: def.id, name: def.name, open: def.open, discountPct: def.discountPct },
        rows: curated, rowCount: curated.length, letters: [], manageBack: isGM, fullSearch: false
      };
    }
    // fullSearch: whole visible catalog + curated featured.
    const featuredKeys = new Set(curated.map(r => r.sourceKey));
    const featured = curated.map(r => ({ ...r, featured: true }));
    const rest = this._filterRows(all, { isGM: listAsGM, cfg, search }).filter(it => !featuredKeys.has(it.key));
    const letters = [];
    if (search) { this._greedySort(featured, search); this._greedySort(rest, search); }
    else { featured.sort((a, b) => a.name.localeCompare(b.name)); rest.sort((a, b) => a.name.localeCompare(b.name)); this._assignLetters(rest, true, letters); }
    if (featured.length) featured[0]._featuredDivider = true;
    if (rest.length && featured.length) rest[0]._restDivider = true;
    return {
      showSearch: true, showFilters: true, showJump: this._showJump(rest),
      shop: { id: def.id, name: def.name, open: def.open, discountPct: def.discountPct },
      rows: [...featured, ...rest], rowCount: featured.length + rest.length, letters,
      ...this._drawerContext(all, { isGM: listAsGM, cfg, canCurate: false }),
      manageBack: isGM, fullSearch: true
    };
  }

  /**
   * The buyer for a buy gesture happening RIGHT NOW, re-resolving if the window opened without one.
   *
   * The buyer used to be decided once, in the constructor, and never again. A GM who opened the shop
   * with nothing selected got `null`, and because the GM picker was also empty (see _buyerOptions) the
   * window was a dead end: selecting the token afterwards changed nothing, every Buy button stayed
   * grey, and the only way out was to close it and reopen with the token already selected. Re-resolving
   * at the gesture — the moment the user has just made their selection — turns that into the obvious
   * thing working: select the token, click Buy.
   *
   * Adoption goes through _cpSyncBuyer so the buyer strip, the funds readout and the Buy buttons'
   * `cp-buy-nobuyer` styling all repaint; without that the purchase would succeed under a button still
   * painted grey. Precedence is resolveSidebarBuyer's, so item C's player/GM split is respected here
   * too. Still nothing to find → the same warn as before.
   * @returns {Promise<Actor|null>}
   */
  async _resolveBuyerForGesture() {
    if (this.buyer) return this.buyer;
    const found = resolveSidebarBuyer();
    if (!found) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopBuyerNeeded")); return null; }
    await this._cpSyncBuyer(found);
    return this.buyer;
  }

  // ── Purchase routing (the buy logic lives in module-level fns so the actor-sheet drop-to-buy can reuse it) ──
  async _directBuy(packId, itemId, opts) {
    const buyer = await this._resolveBuyerForGesture();
    if (!buyer) return;
    return purchaseCatalogItem(buyer, packId, itemId, opts);
  }

  /** Buy a curated item from a shop: shop pricing (GM-set clothing style + discount), deplete stock. */
  async _shopBuy(sourceKey, opts) {
    const buyer = await this._resolveBuyerForGesture();
    if (!buyer) return;
    return purchaseShopItem(buyer, this.shopId, sourceKey, opts);
  }

  /** Buy ammunition by caliber + load (box pricing). Routes through the shared purchaseAmmo engine. */
  async _buyAmmo(caliber, modifier, boxes) {
    const buyer = await this._resolveBuyerForGesture();
    if (!buyer) return;
    return purchaseAmmo(buyer, { caliber, modifier, boxes });
  }

  /** A row's stable identity for `_rowChoices`. Generated ammo rows are not compendium documents and
   *  carry no source key, so they key on their caliber; everything else keys on the source key (or the
   *  item id, which the vendor rows carry instead). */
  _rowChoiceKey(rowEl) {
    if (rowEl.dataset.ammoCaliber) return `ammo:${rowEl.dataset.ammoCaliber}`;
    return rowEl.dataset.sourceKey || rowEl.dataset.itemId || "";
  }

  /**
   * Restore, then remember, the per-row dropdown choices — the ammo LOAD.
   *
   * Runs on EVERY render (it is called from activateListeners), so the order matters: the stored value
   * is written back onto the freshly-rendered `<select>` FIRST, and only then is the price readout
   * refreshed from it. Doing it the other way round would show the restored load beside the default
   * load's price.
   *
   * The listeners are bound to elements this render created and die with them, so there is nothing to
   * tear down — but the map they write to outlives the render, which is the whole point.
   */
  _activateRowChoices(root) {
    if (this.view !== "catalog" && this.view !== "storefront") return;
    for (const row of root.querySelectorAll(".cp-catalog-row")) {
      const key = this._rowChoiceKey(row);
      if (!key) continue;
      const saved = this._rowChoices.get(key);

      // The typed quantity survives window repaints and full renders through the same register —
      // restored here for the DOM the flatten didn't see (typing after the paint), and at flatten
      // time for the DOM it did.
      const qty = row.querySelector(".cp-catalog-qty");
      if (qty) {
        if (saved?.qty) qty.value = saved.qty;
        qty.addEventListener("input", () => {
          const v = Math.max(1, parseInt(qty.value, 10) || 1);
          this._rowChoices.set(key, { ...(this._rowChoices.get(key) ?? {}), qty: v });
        });
      }

      const load = row.querySelector(".cp-catalog-ammo-load");
      if (load) {
        // Only restore a value the row still offers: the per-caliber load list is filtered by family,
        // and a GM who removes a custom load should not leave rows stuck on a value that is gone.
        if (saved?.load && [...load.options].some(o => o.value === saved.load)) load.value = saved.load;
        const price = row.querySelector(".cp-cat-price b");
        if (price && row.dataset.ammoCaliber) price.textContent = getAmmoBoxPrice(row.dataset.ammoCaliber, load.value);
        load.addEventListener("change", () => {
          this._rowChoices.set(key, { ...(this._rowChoices.get(key) ?? {}), load: load.value });
          const pe = row.querySelector(".cp-cat-price b");
          if (pe && row.dataset.ammoCaliber) pe.textContent = getAmmoBoxPrice(row.dataset.ammoCaliber, load.value);
        });
      }

    }
  }

  async _openItemSheet(rowEl) {
    if (rowEl.dataset.ammoCaliber) return;   // generated ammo rows have no compendium sheet to open
    if (parseAmmoStockKey(rowEl.dataset.sourceKey)) return;   // nor does an ammunition line on a shelf
    let { packId, itemId } = rowEl.dataset;
    if ((!packId || !itemId) && rowEl.dataset.sourceKey) [packId, itemId] = splitSourceKey(rowEl.dataset.sourceKey);
    if (!packId || !itemId) return;
    try { (await resolveSourceDoc(packId, itemId))?.sheet?.render({ force: true }); } catch { /* gone */ }
  }

  /** Bind the buyer picker. Its own helper because the in-place buyer repaint replaces the strip's
   *  markup, and the old listener leaves with it. */
  _activateBuyerPick(root) {
    root.querySelector(".cp-buyer-pick")?.addEventListener("change", (ev) => {
      const id = ev.currentTarget.value;
      this._cpSyncBuyer(id ? (game.actors?.get(id) ?? null) : null);
    });
  }

  /** Change who is shopping without re-rendering the window.
   *
   *  A catalog render rebuilds ~2,500 rows and ~25,000 nodes — measured at ~410ms median on the rig,
   *  nearly all of it in core's part-sync — and `controlToken` fires on both halves of every click,
   *  the select AND the release. Ten clicks was twenty of those renders and something like fifteen
   *  seconds of a frozen window. The buyer reaches only three things in the markup: the picker's own
   *  option list, the funds readout (both inside the buyer-bar partial, so this is still a template
   *  render and not string-building) and the Buy buttons' no-buyer styling, which depends on whether
   *  there is a buyer at all and not on which one — so it is touched only when that flips.
   *
   *  Not patched here, deliberately: the build view has no buyer strip at all, and a home view has no
   *  rows; both just carry the new buyer into their next real render.
   *
   *  `flash` is for a change made by a gesture OUTSIDE this window (a token selected, a character
   *  sheet clicked): the strip lights for a moment so the new payer is noticed. The lit state is a
   *  class the stylesheet animates, taken off again when the animation ends. */
  async _cpSyncBuyer(buyer, { flash = false } = {}) {
    const had = !!this.buyer;
    this.buyer = buyer ?? null;
    const root = this.element;
    if (!root) return;

    const strip = root.querySelector(".cp-catalog-buyer");
    if (strip) {
      const render = foundry?.applications?.handlebars?.renderTemplate ?? renderTemplate;
      strip.innerHTML = await render(BUYER_BAR_TEMPLATE, {
        buyerOptions: this._buyerOptions(),
        hasBuyer: !!this.buyer,
        buyerName: this.buyer?.name ?? "",
        buyerFunds: this.buyer ? (Number(this.buyer.system?.eurobucks) || 0) : 0,
      });
      this._activateBuyerPick(root);
      // Toggled both ways: a strip emptied while an earlier change is still lit goes dark at once. The
      // class comes off when ITS animation ends — animationend bubbles, so a descendant's animation
      // ending must not put the light out early.
      const lit = flash && !!this.buyer;
      strip.classList.toggle("cp-buyer-changed", lit);
      if (lit) {
        const done = (ev) => {
          if (ev.target !== strip || ev.animationName !== "cp-buyer-changed") return;
          strip.classList.remove("cp-buyer-changed");
          strip.removeEventListener("animationend", done);
        };
        strip.addEventListener("animationend", done);
      }
    }

    if (had !== !!this.buyer) {
      const title = game.i18n.localize(this.buyer ? "CYBERPUNK.ShopBuy" : "CYBERPUNK.ShopBuyerNeeded");
      for (const btn of root.querySelectorAll(".cp-catalog-buy")) {
        btn.classList.toggle("cp-buy-nobuyer", !this.buyer);
        btn.title = title;
      }
    }
  }

  /** V2: re-invoke the preserved `activateListeners` on each render (V2 has no auto-listener wiring),
   *  and keep the window header title in sync with the dynamic, view-based `get title()`. */
  _onRender(context, options) {
    super._onRender?.(context, options);
    armSheetBuyerGesture();
    armShopStallSignpost();
    const titleEl = this.element?.querySelector?.(".window-title");
    if (titleEl) titleEl.textContent = this.title;
    if (this.element) this.activateListeners(this.element);
    // The index build can land while THIS loading-panel render is still in flight: `_awaitCatalogIndex`
    // then finds the window not yet `rendered`, skips its re-render, and the panel would stay up for
    // good. A price change rebuilds the index (refreshCatalogPrices), which made that race a routine
    // one, so the render that painted the panel checks once more on its way out.
    if (context?.catalogLoading && catalogIndexReady()) this.render();
    // Typing the first character on the landing page swaps the whole pane, which takes the focus off
    // the box the person is typing into. Put it back, with the caret at the end, so the second
    // character lands where the first one did.
    if (this._search) {
      const box = this.element?.querySelector?.(".cp-catalog-search");
      if (box && this.element.ownerDocument?.activeElement !== box) {
        try { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } catch { /* not focusable yet */ }
      }
    }
  }

  /** The signpost and the sheet-click buyer gesture listen only while a shop window exists — the last
   *  one closing stands both down. */
  async _preClose(options) {
    await super._preClose?.(options);
    const others = [...foundry.applications.instances.values()].some(w => w !== this && w instanceof CatalogBrowser);
    if (!others) { disarmShopStallSignpost(); disarmSheetBuyerGesture(); }
  }

  // ── Listeners ────────────────────────────────────────────────────────────────
  activateListeners(html) {
    // _onRender passes a plain HTMLElement; the normalizer also covers a jQuery wrapper, which a v13
    // caller can still hand in. Reading a bare `jQuery` global would throw where none is exposed.
    const root = getHtmlElement(html);
    if (!root) return;
    const isGM = game.user.isGM;

    // Navigation.
    root.querySelector(".cp-shop-back")?.addEventListener("click", (e) => { e.preventDefault(); this.navigate("home"); });
    root.querySelector(".cp-home-catalog")?.addEventListener("click", (e) => { e.preventDefault(); this.navigate("catalog"); });
    // Storefront "Manage" → builder. Bound here (not in _activateBuildControls, which only runs in the build
    // view) because the button lives in the STOREFRONT header for the GM.
    root.querySelector(".cp-shop-manage")?.addEventListener("click", (e) => { e.preventDefault(); if (this.shopId) this.navigate("build", this.shopId); });
    root.querySelectorAll(".cp-home-shop").forEach(el => el.addEventListener("click", (e) => {
      e.preventDefault();
      const id = el.dataset.shopId;
      this.navigate(isGM ? "build" : "storefront", id);
    }));
    root.querySelector(".cp-home-create")?.addEventListener("click", async (e) => {
      e.preventDefault();
      if (!isGM) return;
      const name = await promptText(game.i18n.localize("CYBERPUNK.ShopNewTitle"), game.i18n.localize("CYBERPUNK.ShopNewDefault"));
      if (name === null) return;
      const def = await createShop({ name });
      if (def) this.navigate("build", def.id);
    });
    // Home directory context menu (Open/Edit/Publish/Duplicate/Rename/Delete).
    root.querySelectorAll(".cp-home-shop").forEach(el => el.addEventListener("contextmenu", (e) => { e.preventDefault(); if (isGM) this._shopContextMenu(el.dataset.shopId, e); }));

    // Buyer picker (shop AS a chosen owned character).
    this._activateBuyerPick(root);

    // The dead-end panel's way out.
    root.querySelector(".cp-shop-missing-back")?.addEventListener("click", (e) => { e.preventDefault(); this.navigate("home"); });

    // Search. It narrows the item strip from data (never a full window re-render), so the box stays
    // responsive even when the window is popped out into a second one. See _applySearch.
    root.querySelector(".cp-catalog-search")?.addEventListener("input", (ev) => {
      this._search = ev.currentTarget.value;
      this._applySearch(root).catch(err => console.warn(`${SCOPE} | search repaint failed`, err));
    });
    root.querySelector(".cp-catalog-showsource")?.addEventListener("change", async (ev) => { try { await game.settings.set(SCOPE, "shopShowSource", ev.currentTarget.checked); } catch {} this.render(); });

    // Filter buttons: categories and books toggle the same way, and both are PAINTABLE (see
    // _activateFilterPaint — a stroke across several is one gesture, not five clicks).
    // The category column carries the first-touch-replaces rule (_takeCatsOffDefault); the book
    // column has no default set of its own and so has nothing to take off.
    this._activateFilterPaint(root, ".cp-cat-chip", "cat", this._cats, (k) => this._takeCatsOffDefault(k));
    this._activateFilterPaint(root, ".cp-book-chip", "book", this._books);
    // Clear is a mutation like any other, so it spends the pristine state too — the clicks after a
    // Clear add up from empty instead of the next one wiping the set the person just started.
    root.querySelector(".cp-drawer-clear")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      this._catsPristine = false;
      this._cats.clear(); this._books.clear();
      this.render();
    });
    // A–Z jump. A windowed list can't scrollIntoView a row that isn't painted — the jump computes the
    // target's OFFSET from the item strip instead and lets the scroll event paint it. A bypass-sized
    // list keeps the smooth scrollIntoView (every row exists there).
    root.querySelectorAll(".cp-jump").forEach(el => el.addEventListener("click", (ev) => {
      ev.preventDefault();
      const L = ev.currentTarget.dataset.letter;
      const items = this._listItems ?? [];
      const list = root.querySelector(".cp-catalog-list");
      if (items.length <= LIST_WINDOW.bypassAt || !list) {
        root.querySelector(`.cp-catalog-row[data-letter="${L}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
        return;
      }
      const idx = items.findIndex(it => it.headerLetter === L || it.r?._letter === L);
      if (idx >= 0) list.scrollTop = this._listOffsets(list)[idx];
    }));

    // Drawer: the one collapse affordance, and the per-group expanders. Both are browser-local
    // PRESENTATION state, so neither re-renders the window — the collapse is the aside's
    // `data-open` attribute and a group's expansion is its `.cp-expanded` class (the css owns
    // both looks). A full render here cost a scroll-position clamp mid-list (field report
    // 2026-08-19) and threw away the painted strip for nothing.
    root.querySelector(".cp-drawer-toggle")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      this._drawer.open = !this._drawer.open;
      writeDrawerState(this._drawer);
      const aside = root.querySelector(".cp-filter-drawer");
      if (aside) aside.dataset.open = this._drawer.open ? "1" : "0";
      ev.currentTarget.setAttribute("aria-expanded", this._drawer.open ? "true" : "false");
    });
    root.querySelectorAll(".cp-cat-expand").forEach(el => el.addEventListener("click", (ev) => {
      ev.preventDefault();
      const k = ev.currentTarget.dataset.cat;
      const open = this._drawer.groups[k] !== true;       // groups default CLOSED — absent means collapsed
      this._drawer.groups[k] = open;
      writeDrawerState(this._drawer);
      const group = root.querySelector(`.cp-cat-group[data-cat="${k}"]`);
      group?.classList.toggle("cp-expanded", open);
      const caret = ev.currentTarget.querySelector("i");
      caret?.classList.toggle("fa-caret-down", open);
      caret?.classList.toggle("fa-caret-right", !open);
      ev.currentTarget.title = game.i18n.localize(open ? "CYBERPUNK.CatalogGroupCollapse" : "CYBERPUNK.CatalogGroupExpand");
    }));

    // PAINT-DRAG for the eye column (user ruling 2026-08-19 — the eyes get the same stroke
    // treatment as the filter buttons; this retires the old "eyes are deliberately not paintable"
    // rule). Same grammar as _activateFilterPaint: the first eye pressed decides the direction,
    // every eye crossed follows it, painting pauses off-eye and resumes, and the stroke ends ONLY
    // on release — where the WORLD SETTING commits ONCE and one render follows. Visual state
    // (checkbox, eye/eye-slash glyph, .on) is flipped by hand mid-stroke because no render happens
    // until release. The keyboard/assistive path is untouched: a click with no pointer behind it
    // falls through to the change handler below, which commits per-toggle exactly as before.
    this._activateEyePaint(root);
    // GM per-book player-visibility (eye) toggles — the keyboard/assistive commit path.
    root.querySelectorAll(".cp-src-toggle").forEach(el => el.addEventListener("change", async (ev) => {
      const name = ev.currentTarget.dataset.source;
      const map = { ...(() => { try { return game.settings.get(SCOPE, "shopEnabledSources") || {}; } catch { return {}; } })() };
      if (ev.currentTarget.checked) map[name] = true; else delete map[name];
      try { await game.settings.set(SCOPE, "shopEnabledSources", map); } catch (e) { console.warn(e); }
      this.render();
    }));

    // Compendiums (GM): a membership checkbox writes the world setting, whose onChange rebuilds the index and
    // redraws every open shop window on every client — this one included — so nothing is rendered here. The
    // Refresh control rebuilds on demand.
    root.querySelectorAll(".cp-pack-toggle").forEach(el => el.addEventListener("change", async (ev) => {
      try { await setCatalogPackEnabled(ev.currentTarget.dataset.pack, ev.currentTarget.checked); } catch (e) { console.warn(`${SCOPE} | catalog source toggle failed`, e); }
    }));
    root.querySelector(".cp-packs-refresh")?.addEventListener("click", (ev) => { ev.preventDefault(); refreshCatalogIndex(); });
    // The section's disclosure: browser-local presentation state like the category groups', flipped in place.
    root.querySelector(".cp-packs-expand")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      const open = this._drawer.groups.__packs__ !== true;
      this._drawer.groups.__packs__ = open;
      writeDrawerState(this._drawer);
      root.querySelector(".cp-catalog-packs")?.classList.toggle("cp-expanded", open);
      const caret = ev.currentTarget.querySelector("i");
      caret?.classList.toggle("fa-caret-down", open);
      caret?.classList.toggle("fa-caret-right", !open);
      ev.currentTarget.title = game.i18n.localize(open ? "CYBERPUNK.CatalogGroupCollapse" : "CYBERPUNK.CatalogGroupExpand");
    });

    this._activateRowControls(root);
    this._activateBuildControls(root, isGM);
    this._activateSetupMode(root, isGM);
    this._activateViewAsPlayer(root, isGM);
    this._activateListWindow(root);

    // A render rebuilt the rows — re-apply any active text search so it composes with filter changes.
    this._applySearch(root);
  }

  /**
   * Everything bound INSIDE the windowed item strip, in one place — because a window repaint
   * (`_repaintListWindow`) replaces those nodes wholesale, and their listeners die with them. A full
   * render reaches here through `activateListeners`; a scroll repaint calls it directly. Binding is
   * naturally once-per-node either way: every call sees only freshly-created rows.
   */
  _activateRowControls(root) {
    const isGM = game.user.isGM;

    // Click name/thumb → compendium sheet.
    root.querySelectorAll(".cp-cat-itemname, .cp-cat-thumb").forEach(el => el.addEventListener("click", async (ev) => {
      const rowEl = ev.currentTarget.closest("[data-item-id], [data-source-key]"); if (!rowEl) return;
      ev.preventDefault(); ev.stopPropagation(); await this._openItemSheet(rowEl);
    }));

    const qtyOf = (rowEl) => Math.max(1, parseInt(rowEl.querySelector(".cp-catalog-qty")?.value, 10) || 1);

    // Buy (catalog + storefront).
    root.querySelectorAll(".cp-catalog-buy").forEach(btn => btn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      // Disable the clicked button for the whole async buy so a double-click can't fire two purchases
      // (buyItem's per-actor claim is the authoritative backstop; the re-render below also rebuilds a
      // fresh, enabled button). Re-enable in finally in case the flow bails before re-rendering.
      const button = ev.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      try {
        const rowEl = button.closest("[data-ammo-caliber], [data-item-id], [data-source-key]"); if (!rowEl) return;
        const qty = qtyOf(rowEl);
        // Ammo rows: box pricing via the selected load. qty = number of boxes.
        if (rowEl.dataset.ammoCaliber) { await this._buyAmmo(rowEl.dataset.ammoCaliber, pickedLoadOf(rowEl), qty); this.render(); return; }
        // Storefront items use the GM-set style (handled in _shopBuy); the open catalog lets the buyer pick.
        if (this.view === "storefront" && rowEl.dataset.curated === "1") await this._shopBuy(rowEl.dataset.sourceKey, { qty });
        else await this._directBuy(rowEl.dataset.packId, rowEl.dataset.itemId, { qty });
        this.render();
      } finally {
        button.disabled = false;
      }
    }));

    // Build view: the per-row add-to-vendor button lives in the strip (its tray siblings do not —
    // they stay wired by _activateBuildControls, which a repaint never disturbs).
    if (this.view === "build" && isGM && this.shopId) {
      const id = this.shopId;
      root.querySelectorAll(".cp-list-items .cp-shop-add").forEach(btn => btn.addEventListener("click", async (ev) => {
        ev.preventDefault();
        const rowEl = ev.currentTarget.closest("[data-source-key]"); if (!rowEl) return;
        // A generated ammunition row has no record key: its Add stocks the caliber AT THE LOAD the row's picker shows
        // (shops.js ammoStockKey). Every other row stocks its record.
        const sk = rowEl.dataset.ammoCaliber ? ammoStockKey(rowEl.dataset.ammoCaliber, pickedLoadOf(rowEl)) : rowEl.dataset.sourceKey;
        if (sk) { await addShopItem(id, sk); this.render(); }
      }));
    }

    this._activateCatalogShopAdd(root, isGM);
    this._activatePurchaseDrag(root);
    this._activateRowChoices(root);
  }

  /**
   * PAINT-DRAG MULTI-TOGGLE for a column of filter buttons.
   *
   * Setting up a filter means pressing several buttons in a row, and pressing several buttons in a
   * row is one intention, not five. Pressing one and dragging down the column applies the SAME
   * direction — the direction the first button flipped in — to every button crossed. Starting on an
   * off button turns the whole run on; starting on an on button turns the whole run off. Mixed
   * states resolve to the stroke's direction rather than each inverting, which is what makes a
   * stroke predictable: you can see where it will end before you make it.
   *
   * ⛔ NOT the per-book visibility EYES. A chip changes what the person dragging sees; an eye changes
   * what their players see, and that wants a deliberate click on a specific book. They are excluded
   * by selector, not by accident.
   *
   * ⚠ MOUSE AND PEN ONLY. The drawer is a vertical scrolling column, and on a touch screen a
   * vertical drag down a column of buttons is how you scroll it. Engaging there would take the
   * scroll away; touch keeps plain taps, which still work through the click path below.
   *
   * One render, at the end. Re-rendering per crossed button would replace the very nodes the stroke
   * is being drawn over — so the set and the `active` class are updated live, and the list is
   * rebuilt once on release.
   *
   * `onFirstTouch` is the category column's first-touch-replaces rule (_takeCatsOffDefault). It is
   * consulted at the START of a gesture, click or stroke alike: when it reports that it consumed the
   * pristine state, the set has already been replaced with the pressed button alone, so a stroke
   * REPLACES and then PAINTS ON from there — the rest of the run adds, which is the same rule a
   * single click follows, extended over a gesture. A column without the rule passes nothing.
   *
   * @param {(key:string)=>boolean} [onFirstTouch]
   */
  _activateFilterPaint(root, selector, datasetKey, set, onFirstTouch = null) {
    // The release backstop at the bottom listens on the window ROOT, which is the persistent frame —
    // unlike the buttons, it is not replaced by a re-render. Each render must retire the previous
    // render's pair first, or every render stacks another (dead, but accumulating) pair on the frame.
    this._paintRootEnd ??= {};
    const prev = this._paintRootEnd[datasetKey];
    if (prev) {
      root.removeEventListener("pointerup", prev);
      root.removeEventListener("pointercancel", prev);
      delete this._paintRootEnd[datasetKey];
    }
    const buttons = [...root.querySelectorAll(selector)];
    if (!buttons.length) return;
    let stroke = null;   // { on: boolean, touched: Set<string> } while a stroke is live

    const apply = (btn) => {
      const k = btn.dataset[datasetKey];
      if (!k || stroke.touched.has(k)) return;
      stroke.touched.add(k);
      if (stroke.on) set.add(k); else set.delete(k);
      btn.classList.toggle("active", stroke.on);
    };
    const end = () => {
      if (!stroke) return;
      const touched = stroke.touched.size;
      stroke = null;
      root.removeEventListener("pointermove", onMove, true);
      if (touched) { this._paintConsumed = true; this.render(); }
    };
    // Hit-testing the point rather than trusting pointerover: a captured pointer sends its moves to
    // the capturing element, so the buttons underneath never hear from it directly.
    // ⏪ A STROKE ENDS ONLY ON RELEASE (field report 2026-08-19). This used to end the stroke the
    // moment the point under the pointer was not a button — which is every GAP between buttons, so
    // a slow drag died between chips (fast drags sampled over the gaps and lived), and the early
    // end's release-render then REFLOWED the column under a still-held pointer, which read as "the
    // reflow dropped my drag". Now the gaps and the rest of the column are simply dead air: painting
    // pauses off-button and resumes on the next button crossed, and nothing re-renders until the
    // pointer is actually released.
    const onMove = (ev) => {
      if (!stroke) return;
      const el = ev.currentTarget?.ownerDocument?.elementFromPoint(ev.clientX, ev.clientY);
      const btn = el?.closest?.(selector);
      if (btn && root.contains(btn)) apply(btn);
    };

    for (const btn of buttons) {
      btn.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || (ev.pointerType !== "mouse" && ev.pointerType !== "pen")) return;
        ev.preventDefault();
        this._paintConsumed = false;   // a stroke whose click never arrived must not swallow the next one
        const k = btn.dataset[datasetKey];
        // A stroke begun on an untouched default set replaces first: the pressed button becomes the
        // whole set, and the run paints ON from there. The `active` classes are repainted here by
        // hand because no render happens until release, and the buttons the default had lit would
        // otherwise stay lit over a set that no longer holds them.
        if (onFirstTouch?.(k)) {
          stroke = { on: true, touched: new Set([k]) };
          for (const other of buttons) other.classList.toggle("active", other.dataset[datasetKey] === k);
        } else {
          stroke = { on: !set.has(k), touched: new Set() };
          apply(btn);
        }
        try { root.setPointerCapture?.(ev.pointerId); } catch { /* capture unsupported — moves still hit-test */ }
        root.addEventListener("pointermove", onMove, true);
      });
      btn.addEventListener("pointerup", end);
      btn.addEventListener("pointercancel", end);
      // The click that follows a stroke has already been handled by the stroke. A click with NO
      // preceding pointerdown — the keyboard's Enter, an assistive click — falls through and toggles
      // the one button, so the control never stops working without a pointer.
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        if (this._paintConsumed) { this._paintConsumed = false; return; }
        const k = ev.currentTarget.dataset[datasetKey];
        // A click with no pointer behind it still gets the first-touch rule; when it fires, the set
        // is already the pressed button alone and there is nothing left to toggle.
        if (!onFirstTouch?.(k)) set.has(k) ? set.delete(k) : set.add(k);
        this.render();
      });
    }
    this._paintRootEnd[datasetKey] = end;
    root.addEventListener("pointerup", end);
    root.addEventListener("pointercancel", end);
  }

  /**
   * PAINT-DRAG for the per-book visibility EYES — the chips' stroke grammar applied to the eye
   * column (user ruling 2026-08-19, retiring the old eyes-are-not-paintable rule). Two deliberate
   * differences from _activateFilterPaint: the eyes commit to a WORLD SETTING, so the stroke
   * batches every flip and writes the merged map ONCE on release (per-eye writes mid-stroke would
   * re-render the column out from under the held pointer); and the mid-stroke visual is flipped by
   * hand in three parts (checkbox, eye/eye-slash glyph, `.on`) because nothing renders until
   * release. Mouse and pen only, exactly like the chips — touch keeps plain taps. A click with no
   * pointer behind it (keyboard, assistive) falls through to the per-toggle change handler.
   */
  _activateEyePaint(root) {
    if (this._eyeRootEnd) {
      root.removeEventListener("pointerup", this._eyeRootEnd);
      root.removeEventListener("pointercancel", this._eyeRootEnd);
      this._eyeRootEnd = null;
    }
    const eyes = [...root.querySelectorAll(".cp-book-eye")];
    if (!eyes.length) return;
    let stroke = null;   // { on: boolean, touched: Set<sourceName> } while a stroke is live

    const paint = (label) => {
      const box = label.querySelector(".cp-src-toggle");
      const name = box?.dataset.source;
      if (!name || stroke.touched.has(name)) return;
      stroke.touched.add(name);
      box.checked = stroke.on;
      label.classList.toggle("on", stroke.on);
      const glyph = label.querySelector("i");
      glyph?.classList.toggle("fa-eye", stroke.on);
      glyph?.classList.toggle("fa-eye-slash", !stroke.on);
    };
    const end = () => {
      if (!stroke) return;
      const { on, touched } = stroke;
      stroke = null;
      root.removeEventListener("pointermove", onMove, true);
      if (!touched.size) return;
      this._eyePaintConsumed = true;
      const map = { ...(() => { try { return game.settings.get(SCOPE, "shopEnabledSources") || {}; } catch { return {}; } })() };
      for (const name of touched) { if (on) map[name] = true; else delete map[name]; }
      Promise.resolve(game.settings.set(SCOPE, "shopEnabledSources", map))
        .then(() => this.render())
        .catch(err => console.warn(`${SCOPE} | eye stroke commit failed`, err));
    };
    const onMove = (ev) => {
      if (!stroke) return;
      const el = ev.currentTarget?.ownerDocument?.elementFromPoint(ev.clientX, ev.clientY);
      const label = el?.closest?.(".cp-book-eye");
      if (label && root.contains(label)) paint(label);
    };
    for (const label of eyes) {
      label.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || (ev.pointerType !== "mouse" && ev.pointerType !== "pen")) return;
        ev.preventDefault();
        this._eyePaintConsumed = false;
        const box = label.querySelector(".cp-src-toggle");
        stroke = { on: !box?.checked, touched: new Set() };
        paint(label);
        try { root.setPointerCapture?.(ev.pointerId); } catch { /* capture unsupported — moves still hit-test */ }
        root.addEventListener("pointermove", onMove, true);
      });
      label.addEventListener("pointerup", end);
      label.addEventListener("pointercancel", end);
      // The click that trails a pointer stroke must NOT run the label's native checkbox toggle —
      // the change handler would land a second, contradictory per-eye commit on top of the batch.
      label.addEventListener("click", (ev) => {
        if (this._eyePaintConsumed) { ev.preventDefault(); ev.stopPropagation(); this._eyePaintConsumed = false; }
      }, true);
    }
    this._eyeRootEnd = end;
    root.addEventListener("pointerup", end);
    root.addEventListener("pointercancel", end);
  }

  /** Catalog + storefront rows are draggable onto a character sheet to BUY (purchaseByDrop). Curated
   *  storefront rows carry the shopId (shop pricing/stock); everything else buys at flat catalog cost.
   *
   *  A generated ammo row is not a compendium document and has no source key to carry, so its payload
   *  is the purchase itself — the caliber, plus the load and the box count as the row shows them at
   *  the moment the drag starts (read then, not at bind time, so a pick made after the paint counts). */
  _activatePurchaseDrag(root) {
    if (this.view !== "catalog" && this.view !== "storefront") return;
    const start = (ev, payload) => {
      ev.stopPropagation();
      try {
        ev.dataTransfer.setData("text/plain", JSON.stringify({ type: "cp2020-augmentedPurchase", ...payload }));
        ev.dataTransfer.effectAllowed = "copy";
      } catch { /* dnd unsupported */ }
    };
    root.querySelectorAll(".cp-catalog-list .cp-catalog-row[data-source-key]").forEach(row => {
      const sk = row.dataset.sourceKey;
      if (!sk) return;
      const shopId = (this.view === "storefront" && row.dataset.curated === "1") ? this.shopId : null;
      row.setAttribute("draggable", "true");
      row.classList.add("cp-buy-draggable");
      row.addEventListener("dragstart", (ev) => start(ev, { sourceKey: sk, shopId }));
    });
    root.querySelectorAll(".cp-catalog-list .cp-catalog-row[data-ammo-caliber]").forEach(row => {
      row.setAttribute("draggable", "true");
      row.classList.add("cp-buy-draggable");
      row.addEventListener("dragstart", (ev) => start(ev, { ammo: {
        caliber: row.dataset.ammoCaliber,
        modifier: pickedLoadOf(row),
        boxes: Math.max(1, parseInt(row.querySelector(".cp-catalog-qty")?.value, 10) || 1),
      } }));
    });
  }

  // ── The list window's engine ────────────────────────────────────────────────

  /** Wire the scroll → repaint loop for an over-bypass list; set the spacers either way. The list
   *  container is recreated by every full render, so the listener binds once per container by
   *  construction (no guard flag needed — the old container died with its listener). */
  _activateListWindow(root) {
    const list = root.querySelector(".cp-catalog-list");
    if (!list) return;
    this._setListPads(root);
    // Restore OUR scroll position — after the pads above gave the list its full height, which is
    // the whole reason core's scrollable-part restore was retired for this element (it ran before
    // the pads existed and clamped; see DEFAULT_OPTIONS). Keyed by view+shop so navigating to a
    // different row list starts at the top instead of a stale depth.
    const scrollKey = `${this.view}|${this.shopId ?? ""}`;
    if (this._listScrollKey === scrollKey && (this._listScroll ?? 0) > 0) {
      list.scrollTop = this._listScroll;
      this._repaintListWindow(root, { force: true }).catch(err => console.warn(`${SCOPE} | list window repaint failed`, err));
    }
    this._listScrollKey = scrollKey;
    if ((this._listItems?.length ?? 0) <= LIST_WINDOW.bypassAt) return;
    let ticking = false;
    list.addEventListener("scroll", () => {
      this._listScroll = list.scrollTop;
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        this._repaintListWindow(root).catch(err => console.warn(`${SCOPE} | list window repaint failed`, err));
      });
    }, { passive: true });
  }

  /** Per-kind item strides (margin-box px), measured off the painted strip — never assumed from CSS.
   *  Staled by `_windowListContext` so a restyle corrects itself at the next render. */
  _measureStrides(list) {
    if (this._itemStrides) return this._itemStrides;
    let rowH = 0, headerH = 0;
    for (const el of list.querySelectorAll(".cp-list-items > *")) {
      const isHeader = el.classList.contains("cp-letter-header");
      if (isHeader ? headerH : rowH) { if (rowH && headerH) break; continue; }
      const cs = getComputedStyle(el);
      const h = el.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
      if (isHeader) headerH = h; else rowH = h;
    }
    return (this._itemStrides = {
      row: rowH || LIST_WINDOW.fallbackRowH,
      header: headerH || LIST_WINDOW.fallbackHeaderH,
    });
  }

  /** offsets[i] = the strip-relative top of item i; offsets[n] = the whole strip's height. */
  _listOffsets(list) {
    const items = this._listItems ?? [];
    if (this._itemOffsets?.length === items.length + 1) return this._itemOffsets;
    const { row, header } = this._measureStrides(list);
    const out = new Array(items.length + 1);
    let y = 0;
    for (let i = 0; i < items.length; i++) { out[i] = y; y += items[i].header ? header : row; }
    out[items.length] = y;
    return (this._itemOffsets = out);
  }

  /** Repaint the strip to the window the scroll position asks for. The overscan means most scroll
   *  events change nothing (`_winRange` short-circuit); a paint that IS due replaces ~a screenful of
   *  nodes and rewires just them. `_winPaintSeq` drops a stale async render that lost the race. */
  async _repaintListWindow(root, { force = false } = {}) {
    const list = root.querySelector(".cp-catalog-list");
    const itemsEl = list?.querySelector(".cp-list-items");
    if (!list || !itemsEl) return;
    const items = this._listItems ?? [];
    const offsets = this._listOffsets(list);
    const top = list.scrollTop;
    let lo = 0, hi = items.length;                       // smallest i with offsets[i+1] > top
    while (lo < hi) { const mid = (lo + hi) >> 1; if (offsets[mid + 1] > top) hi = mid; else lo = mid + 1; }
    const first = Math.max(0, lo - LIST_WINDOW.overscan);
    let last = lo;
    const bottomEdge = top + list.clientHeight;
    while (last < items.length && offsets[last] < bottomEdge) last++;
    last = Math.min(items.length, last + LIST_WINDOW.overscan);
    const range = `${first}:${last}:${items.length}`;
    if (!force && this._winRange === range) return;
    this._winRange = range;
    const seq = (this._winPaintSeq = (this._winPaintSeq ?? 0) + 1);
    const html = await this._renderRowsPartial(items.slice(first, last));
    if (seq !== this._winPaintSeq) return;
    itemsEl.innerHTML = html;
    const padTop = list.querySelector(".cp-list-pad-top");
    const padBottom = list.querySelector(".cp-list-pad-bottom");
    if (padTop) padTop.style.height = `${offsets[first]}px`;
    if (padBottom) padBottom.style.height = `${Math.max(0, offsets[items.length] - offsets[last])}px`;
    this._activateRowControls(root);
  }

  /** One template for both paints: the include in catalog.hbs and every repaint render THIS. */
  async _renderRowsPartial(items) {
    const render = foundry?.applications?.handlebars?.renderTemplate ?? renderTemplate;
    return render("modules/cp2020-augmented/templates/shop/catalog-rows.hbs", { items, ...(this._listFlags ?? {}) });
  }

  /** Post-render pad state: the strip holds items [0, painted); the bottom spacer stands in for the
   *  rest. `data-total` carries the full row count the DOM no longer shows (keepers read it). */
  _setListPads(root) {
    const list = root.querySelector(".cp-catalog-list");
    if (!list) return;
    const items = this._listItems ?? [];
    list.dataset.total = String(items.reduce((n, it) => n + (it.r ? 1 : 0), 0));
    const padTop = list.querySelector(".cp-list-pad-top");
    const padBottom = list.querySelector(".cp-list-pad-bottom");
    if (!padTop || !padBottom) return;
    padTop.style.height = "0px";
    const painted = list.querySelectorAll(".cp-list-items > *").length;
    if (painted >= items.length) { padBottom.style.height = "0px"; return; }
    const offsets = this._listOffsets(list);
    padBottom.style.height = `${Math.max(0, offsets[items.length] - offsets[painted])}px`;
  }

  /** Client-side text search, DATA-DRIVEN: the term narrows the item strip and the strip repaints —
   *  never a full window re-render (typing stays instant, popped-out included), and never more DOM
   *  than a screenful. Match ordering keeps the old rule: exact → prefix → substring (`_greedySort`),
   *  alphabetical inside a band; headers drop while a term is live, exactly as `.cp-searching` used
   *  to hide them. The `cp-searching` class still hides the A–Z strip. */
  async _applySearch(root) {
    const term = (this._search || "").trim().toLowerCase();
    root.querySelector(".cp-catalog-center")?.classList.toggle("cp-searching", !!term);
    const list = root.querySelector(".cp-catalog-list");
    if (!list || !Array.isArray(this._baseRows)) return;
    // A fresh render already painted the unsearched strip — nothing to redo until a term has
    // actually narrowed it once.
    if (!term && !this._searchDirty) return;
    this._searchDirty = !!term;
    let rows = this._baseRows;
    if (term) {
      rows = rows.filter(r => r.name.toLowerCase().includes(term));
      this._greedySort(rows, term);
    }
    this._listItems = this._flattenListItems(rows, { searching: !!term });
    this._itemOffsets = null;
    this._winRange = null;
    list.scrollTop = 0;
    this._listScroll = 0;      // the search reset IS a deliberate scroll — keep the restore memory honest
    const n = this._listItems.length;
    const count = n <= LIST_WINDOW.bypassAt ? n : LIST_WINDOW.initialCount;
    const html = await this._renderRowsPartial(this._listItems.slice(0, count));
    const itemsEl = list.querySelector(".cp-list-items");
    if (itemsEl) {
      itemsEl.innerHTML = html;
      this._activateRowControls(root);
    }
    this._setListPads(root);
    const nomatch = list.querySelector(".cp-catalog-nomatch");
    if (nomatch) nomatch.style.display = (term && n === 0) ? "" : "none";
  }

  /**
   * The GM setup-mode badge. GM-only, client-local, and loud about being on.
   *
   * The lit state is a CLASS toggle (`.cp-active`), never a colour computed here — the module's
   * standing idiom for a badge that means something, so the palette lives in the stylesheet where a
   * human can restyle it. Flipping it re-renders, because the Buy buttons' own labels and the badge
   * both have to agree about what pressing them will do.
   */
  _activateSetupMode(root, isGM) {
    const btn = root.querySelector(".cp-shop-setup-toggle");
    if (!btn) return;
    if (!isGM) { btn.remove(); return; }     // belt-and-braces: the template already gates on isGM
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      toggleShopSetupMode();
      this.render();
    });
  }

  /** The GM "view as player" switch — the setup-mode badge's twin: GM-only, client-local, a class
   *  toggle for the lit state. Flipping it re-renders, because the whole list, the book chips and
   *  their counts are drawn for a different viewer. */
  _activateViewAsPlayer(root, isGM) {
    const btn = root.querySelector(".cp-shop-viewas-toggle");
    if (!btn) return;
    if (!isGM) { btn.remove(); return; }     // belt-and-braces: the template already gates on isGM
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      toggleShopViewAsPlayer();
      this.render();
    });
  }

  /** Catalog-view GM "Add to shop": a compact cart icon per row that opens a shop-picker menu
   *  (replaces a per-row <select>, which stamped a wide dropdown on every row and overflowed). */
  _activateCatalogShopAdd(root, isGM) {
    if (this.view !== "catalog" || !isGM) return;
    root.querySelectorAll(".cp-add-to-shop-btn").forEach(btn => btn.addEventListener("click", (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      const rowEl = ev.currentTarget.closest("[data-source-key]"); if (rowEl) this._catalogAddMenu(rowEl, ev);
    }));
  }

  /**
   * Open a small cursor-positioned popup menu. `items` = [{action, label, handler}]. The structure
   * comes from templates/shop/context-menu.hbs (templates own the HTML); only the cursor x/y is set
   * inline (genuinely dynamic — the box itself lives in the .cp-context-menu CSS class). Mounts in the
   * event's OWN document (PopOut!-safe) and closes on an outside click. Each button's handler is wired
   * by its data-action after render.
   */
  async _openContextMenu(ev, items) {
    const doc = ev.currentTarget?.ownerDocument || ev.target?.ownerDocument || document;
    const render = foundry?.applications?.handlebars?.renderTemplate ?? renderTemplate;
    const html = await render("modules/cp2020-augmented/templates/shop/context-menu.hbs",
      { items: items.map(i => ({ action: i.action, label: i.label })) });
    const tmp = doc.createElement("div");
    tmp.innerHTML = html;
    const menu = tmp.firstElementChild;
    menu.style.left = `${ev.clientX}px`;
    menu.style.top = `${ev.clientY}px`;
    const handlers = new Map(items.map(i => [i.action, i.handler]));
    for (const btn of menu.querySelectorAll("button[data-action]")) {
      btn.addEventListener("click", async () => { menu.remove(); await handlers.get(btn.dataset.action)?.(); });
    }
    doc.body.appendChild(menu);
    const close = (e) => { if (!menu.contains(e.target)) { menu.remove(); doc.removeEventListener("click", close); } };
    setTimeout(() => doc.addEventListener("click", close), 0);
  }

  /** Localized Yes/No confirm whose body comes from the generic confirm-body template (no inline HTML). */
  async _confirm(title, body) {
    return foundry.applications.api.DialogV2.confirm({
      window: { title }, rejectClose: false,
      content: await renderChatCard("confirm-body.hbs", { body }),
    });
  }

  /** Popup menu listing every shop (+ create new) to add a catalog item to. */
  _catalogAddMenu(rowEl, ev) {
    const sk = rowEl.dataset.sourceKey; if (!sk) return;
    const addTo = async (shopId) => {
      if (!shopId) return;
      const added = await addShopItem(shopId, sk);
      ui.notifications?.info(added ? game.i18n.format("CYBERPUNK.ShopAddedTo", { shop: getShop(shopId)?.name ?? "" }) : game.i18n.localize("CYBERPUNK.ShopAlreadyStocked"));
    };
    const items = listShops().map(s => ({ action: `shop:${s.id}`, label: s.name, handler: () => addTo(s.id) }));
    items.push({
      action: "new", label: "＋ " + game.i18n.localize("CYBERPUNK.ShopNew"),
      handler: async () => {
        const name = await promptText(game.i18n.localize("CYBERPUNK.ShopNewTitle"), game.i18n.localize("CYBERPUNK.ShopNewDefault"));
        if (name === null) return;
        const def = await createShop({ name });
        if (def) await addTo(def.id);
      },
    });
    this._openContextMenu(ev, items);
  }

  /** Build-view curation: ＋add / drag-in / bulk add / remove / economics / config. */
  _activateBuildControls(root, isGM) {
    if (this.view !== "build" || !isGM || !this.shopId) return;
    const id = this.shopId;
    const skOf = (el) => el?.closest?.("[data-source-key]")?.dataset?.sourceKey;

    // (.cp-shop-add — the STRIP-side add button — is wired by _activateRowControls, which windowed
    // repaints re-run; everything below lives outside the strip and binds once per full render.)
    root.querySelectorAll(".cp-shop-remove").forEach(btn => btn.addEventListener("click", async (ev) => { ev.preventDefault(); const sk = skOf(ev.currentTarget); if (sk) { await removeShopItem(id, sk); this.render(); } }));
    root.querySelector(".cp-bulk-add")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      const def = getShop(id);
      // Only the items NOT already stocked will be added — confirm before a large bulk add (e.g. the
      // whole catalog when no search/filter is applied) so you can't accidentally dump 900+ items.
      // "All shown" reads the ITEM STRIP DATA, not the DOM: the windowed list only paints a
      // screenful, and any active text search has already narrowed `_listItems` (_applySearch).
      const newKeys = (this._listItems ?? [])
        .map(it => it.r ? (it.r.key || it.r.sourceKey || "") : "")
        .filter(sk => sk && !def?.items?.[sk]);
      if (!newKeys.length) { ui.notifications?.info(game.i18n.localize("CYBERPUNK.ShopBulkNone")); return; }
      if (newKeys.length > BULK_ADD_CONFIRM_OVER &&
          !(await this._confirm(def?.name ?? "", game.i18n.format("CYBERPUNK.ShopBulkAddConfirm", { n: newKeys.length })))) return;
      const n = await addShopItems(id, newKeys.map(sk => ({ sourceKey: sk })));
      ui.notifications?.info(game.i18n.format("CYBERPUNK.ShopBulkAdded", { n }));
      this.render();
    });
    root.querySelector(".cp-vendor-clear")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      const def = getShop(id);
      const count = Object.keys(def?.items ?? {}).length;
      if (!count) return;
      if (await this._confirm(def?.name ?? "", game.i18n.format("CYBERPUNK.ShopClearVendorConfirm", { n: count }))) {
        await clearShopItems(id);
        this.render();
      }
    });

    // Inline economics (vendor tray).
    root.querySelectorAll(".cp-shop-price").forEach(el => el.addEventListener("change", async (ev) => { const sk = skOf(ev.currentTarget); if (!sk) return; const raw = ev.currentTarget.value.trim(); await setShopItem(id, sk, { price: raw === "" ? null : Math.max(0, Math.round(Number(raw) || 0)) }); this.render(); }));
    // Stock: the qty field is always editable — typing a number makes the item limited (no need to flip
    // ∞ off first). An empty field is a no-op (use the ∞ button for unlimited).
    root.querySelectorAll(".cp-shop-stock-qty").forEach(el => el.addEventListener("change", async (ev) => {
      const sk = skOf(ev.currentTarget); if (!sk) return;
      const raw = ev.currentTarget.value.trim();
      if (raw === "") { this.render(); return; }
      await setShopItem(id, sk, { qty: Math.max(0, parseInt(raw, 10) || 0), unlimited: false });
      this.render();
    }));
    // ∞ button toggles unlimited; flipping OFF defaults qty to 1 if it was 0 (so it isn't instantly sold out).
    root.querySelectorAll(".cp-shop-inf").forEach(el => el.addEventListener("click", async (ev) => {
      ev.preventDefault();
      const sk = skOf(ev.currentTarget); if (!sk) return;
      const e = normalizeShopItem(getShop(id)?.items?.[sk]);
      await setShopItem(id, sk, e.unlimited ? { unlimited: false, qty: e.qty > 0 ? e.qty : 1 } : { unlimited: true });
      this.render();
    }));
    // "Set all" (vendor header): apply one stock value to every item at once.
    root.querySelector(".cp-stockall-apply")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      const n = Math.max(0, parseInt(root.querySelector(".cp-stockall-qty")?.value, 10) || 0);
      await setAllShopStock(id, { unlimited: false, qty: n });
      this.render();
    });
    root.querySelector(".cp-stockall-inf")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      await setAllShopStock(id, { unlimited: true });
      this.render();
    });

    // Config bar.
    root.querySelector(".cp-shop-name")?.addEventListener("change", async (ev) => { const name = ev.currentTarget.value.trim(); if (name) { await updateShop(id, { name }); this.render(); } });
    root.querySelector(".cp-shop-open")?.addEventListener("change", async (ev) => { await updateShop(id, { open: ev.currentTarget.checked }); this.render(); });
    root.querySelector(".cp-shop-fullsearch")?.addEventListener("change", async (ev) => { await updateShop(id, { fullSearch: ev.currentTarget.checked }); });
    root.querySelector(".cp-shop-discount")?.addEventListener("change", async (ev) => { await updateShop(id, { discountPct: Math.min(100, Math.max(0, parseInt(ev.currentTarget.value, 10) || 0)) }); this.render(); });
    root.querySelector(".cp-shop-notes")?.addEventListener("change", async (ev) => { await updateShop(id, { notes: ev.currentTarget.value }); });
    // ANNOUNCE, not publish. The old button opened the shop AND posted the link, next to a checkbox
    // that also opened it — so "tell the players about this" reopened a shop the GM had just shut.
    // This posts the link and touches nothing; the checkbox above owns open/closed on its own.
    root.querySelector(".cp-shop-announce")?.addEventListener("click", async (ev) => { ev.preventDefault(); await announceShop(id); this.render(); });
    root.querySelector(".cp-shop-preview")?.addEventListener("click", (ev) => { ev.preventDefault(); this.navigate("storefront", id); });
    root.querySelector(".cp-shop-delete")?.addEventListener("click", async (ev) => { ev.preventDefault(); if (await this._confirm(getShop(id)?.name ?? "", game.i18n.localize("CYBERPUNK.ShopDeleteConfirm"))) { await deleteShop(id); this.navigate("home"); } });
    // NOTE: the storefront "Manage" button is bound in activateListeners (this method early-returns outside build view).

    // Drag a catalog row into the vendor tray (in addition to ＋Add).
    root.querySelectorAll(".cp-catalog-list .cp-catalog-row[data-source-key]").forEach(row => {
      row.setAttribute("draggable", "true");
      // An ammunition row carries no record key: the drag carries the caliber at the load its picker shows.
      row.addEventListener("dragstart", (ev) => { const sk = row.dataset.ammoCaliber ? ammoStockKey(row.dataset.ammoCaliber, pickedLoadOf(row)) : row.dataset.sourceKey; if (sk) ev.dataTransfer?.setData("text/cp-sourcekey", sk); });
    });
    const tray = root.querySelector(".cp-vendor-tray");
    if (tray) {
      // The tray takes a catalog row's key AND a document drop (the Items sidebar, a compendium) — stockKeyForDrop
      // is the ladder. It lights only for a transfer that carries one of those, and a refusal says why.
      tray.addEventListener("dragover", (ev) => { if (!dropCarriesStock(ev)) return; ev.preventDefault(); tray.classList.add("cp-drop-hot"); });
      tray.addEventListener("dragleave", () => tray.classList.remove("cp-drop-hot"));
      tray.addEventListener("drop", async (ev) => {
        ev.preventDefault(); tray.classList.remove("cp-drop-hot");
        const sk = ev.dataTransfer?.getData("text/cp-sourcekey") || await stockKeyForDrop(dropPayload(ev));
        if (!sk) return;
        if (!(await addShopItem(id, sk))) ui.notifications?.info(game.i18n.localize("CYBERPUNK.ShopDropAlreadyStocked"));
        this.render();
      });
    }
  }

  /** Right-click directory context menu for a shop. */
  _shopContextMenu(shopId, ev) {
    const def = getShop(shopId); if (!def) return;
    this._openContextMenu(ev, [
      { action: "edit", label: game.i18n.localize("CYBERPUNK.ShopCtxEdit"), handler: () => this.navigate("build", shopId) },
      { action: "preview", label: game.i18n.localize("CYBERPUNK.ShopCtxPreview"), handler: () => this.navigate("storefront", shopId) },
      { action: "toggle", label: def.open ? game.i18n.localize("CYBERPUNK.ShopClose") : game.i18n.localize("CYBERPUNK.ShopStatusOpen"), handler: async () => { await updateShop(shopId, { open: !def.open }); this.render(); } },
      { action: "announce", label: game.i18n.localize("CYBERPUNK.ShopAnnounce"), handler: async () => { await announceShop(shopId); this.render(); } },
      { action: "duplicate", label: game.i18n.localize("CYBERPUNK.ShopCtxDuplicate"), handler: async () => { await duplicateShop(shopId); this.render(); } },
      { action: "rename", label: game.i18n.localize("CYBERPUNK.ShopCtxRename"), handler: async () => { const name = await promptText(game.i18n.localize("CYBERPUNK.ShopName"), def.name); if (name) { await updateShop(shopId, { name }); this.render(); } } },
      { action: "delete", label: game.i18n.localize("CYBERPUNK.ShopCtxDelete"), handler: async () => { if (await this._confirm(def.name, game.i18n.localize("CYBERPUNK.ShopDeleteConfirm"))) { await deleteShop(shopId); this.render(); } } },
    ]);
  }
}

// ── Purchase engine (shared by the Buy button AND the actor-sheet drag-to-buy) ────────────────────────

/** A compendium item's catalog unit price (compendium cost, else the GM's saved override), or null when
 *  it has neither. The base price a shop row falls back to when the shop sets no price of its own. */
function catalogPriceOf(packId, itemId, doc) {
  const corr = correctionFor(packId, itemId);
  return resolveCatalogPrice(correctedCost(packId, itemId, doc.system?.cost), itemId, undefined, { preferOverride: !!corr?.priceRange }).price;
}

/** Buy a catalog item at flat Core cost for `buyer`. Routes cyberware → install, services → pay/subscribe.
 *
 * Returns an OUTCOME rather than nothing, because one caller — the GM's Approve button
 * (resolvePurchaseRequest) — has already written "approved" to a chat card by the time this runs and
 * must be able to take it back if the buy refuses. Every other caller ignores the return, so the
 * shape is free to be descriptive:
 *   {ok:true}                              the goods were delivered
 *   {ok:false, reason:"noBuyer"|"noItem"}  nothing to buy, or nobody to buy it
 *   {ok:false, reason:"requested"}         re-routed to a GM request instead of buying (unpriced / player gate)
 *   {ok:false, reason:"cancelled"}         the buyer backed out of the cyberware install question
 *   {ok:false, reason:"funds", need, have} refused for money — `need` and `have` are in eurobucks
 *   {ok:false, reason:"refused"}           buyItem said no for another reason (buy in flight, create failed)
 * `cyber` = the answers a buyer already gave to the cyberware install question (askCyberwareChoice),
 * carried on their request and handed back by resolvePurchaseRequest together with `requesterId`.
 * @returns {Promise<{ok:boolean, reason?:string, need?:number, have?:number}>}
 */
export async function purchaseCatalogItem(buyer, packId, itemId, { qty = 1, styleMult = 1, styleLabel = "", requesterId = null, cyber = null, shop = null } = {}) {
  if (!buyer) return { ok: false, reason: "noBuyer" };
  const doc = await resolveSourceDoc(packId, itemId);
  if (!doc) return { ok: false, reason: "noItem" };
  const isCyberware = doc.type === "cyberware";
  // The install question is for chrome that goes in through a surgery. A chip is slotted, not implanted
  // (install.js isSlottedChip), so its buyer is asked nothing and its request carries no install answers.
  const asksInstall = isCyberware && !isSlottedChip(doc);
  // Price precedence: compendium cost → GM override → unpurchasable. An item the base leaves unpriced
  // is not free to a customer — route it (for ANYONE, GM included) through the price-request flow so the
  // GM sets a price first; that price is saved as a self-disengaging override (re-runs here once set).
  // For a variable-price item (data-corrections priceRange) the GM override wins over the compendium cost.
  // The one exception is the GM's own setup mode: everything a GM furnishes there is free, and an item
  // with no price is no different — asking the GM to price something for themselves at zero is a
  // question with one answer (module/shop/setup-mode.js). Never for somebody else's request.
  const corr = correctionFor(packId, itemId);
  const pr = resolveCatalogPrice(correctedCost(packId, itemId, doc.system?.cost), itemId, undefined, { preferOverride: !!corr?.priceRange });
  const setupFree = !pr.purchasable && isShopSetupMode() && !requesterId;
  if (!pr.purchasable && !setupFree) {
    // Cyberware: the buyer answers the install question on their own client BEFORE the request goes
    // out, so the GM is asked one thing — approve or deny (module/cyberware/install.js askCyberwareChoice).
    const choice = asksInstall ? await askCyberwareChoice(buyer, doc, { partPrice: null }) : null;
    if (asksInstall && !choice) return { ok: false, reason: "cancelled" };
    await requestPurchase(buyer, { packId, itemId, name: doc.name, qty, styleMult, styleLabel, needsPrice: true, cyber: choice, shop });
    return { ok: false, reason: "requested" };
  }
  const unitPrice = setupFree ? 0 : Math.max(0, Math.round(pr.price * (Number(styleMult) || 1)));
  const label = styleLabel && styleMult !== 1 ? `${styleLabel} ×${styleMult}` : "";
  // Published-shops-only: a player may BROWSE the full catalog but needs GM permission to buy from it
  // directly — route the buy through a GM purchase request instead. (Published-shop buys go through
  // purchaseShopItem and are unaffected; a GM buying here is unaffected.) A variable-price item's
  // request carries the book range so the GM can set the final price right on the card.
  if (!game.user.isGM && shopBuySource() === "shops") {
    const choice = asksInstall ? await askCyberwareChoice(buyer, doc, { partPrice: unitPrice }) : null;
    if (asksInstall && !choice) return { ok: false, reason: "cancelled" };
    await requestPurchase(buyer, { packId, itemId, name: doc.name, qty, unitPrice, styleMult, styleLabel, priceRange: corr?.priceRange ?? null, cyber: choice, shop });
    return { ok: false, reason: "requested" };
  }
  if (isCyberware) {
    // Who decides: the person buying. A buyer acting for themselves — a player whose table lets them buy
    // freely, a GM buying for an NPC — gets the install dialog right here, on their own client. A buyer
    // whose purchase needed approval already answered it before the request was sent (`cyber`), so the
    // GM's Approve carries those answers out and asks the GM nothing more. `requesterId` is set only by
    // resolvePurchaseRequest. (A request made before this flow existed carries no answers; its
    // approval falls back to asking on the approving client.)
    const have = Number(buyer.system?.eurobucks ?? 0);
    const cw = await buyAndInstallCyberware(buyer, doc, (requesterId && cyber)
      ? { partPrice: unitPrice, requesterId, confirm: false, install: cyber.install !== false, paySurgery: cyber.paySurgery !== false,
          rollHumanity: cyber.rollHumanity !== false, applyDamage: cyber.applyDamage !== false }
      : { partPrice: unitPrice, requesterId });
    if (cw !== false) return { ok: true };
    return have < unitPrice ? { ok: false, reason: "funds", need: unitPrice, have } : { ok: false, reason: "refused" };
  }
  // Read funds BEFORE the buy so a refusal can be attributed. buyItem warns the clicking client and
  // returns false without saying why; the money reason is the one the GM's Approve button has to be
  // able to name on the card, and it is the only one derivable from outside.
  const have = Number(buyer.system?.eurobucks ?? 0);
  const svc = classifyService(doc, sourcePackName(packId));
  let ok;
  let need = Math.max(0, Math.round(unitPrice * qty));
  // `requesterId` is threaded into the buy for the same reason it is threaded into the cyberware
  // branch above: it is what says these goods are settling somebody else's REQUEST rather than being
  // furnished by the GM for themselves. buyItem uses it to keep GM setup mode off an approved
  // purchase entirely — charged, receipted, armor unworn (user ruling 2026-08-20; the reasoning is
  // written out at the `setup` line in module/shop/purchase.js).
  if (svc === "oneoff") { ok = await payOneOffService(buyer, doc, { unitPrice, priceLabel: label }); need = Math.max(0, Math.round(unitPrice)); }
  else if (svc === "recurring") { ok = await buyItem(buyer, doc, { qty: 1, unitPrice, priceLabel: label, flagPatch: { serviceMode: "recurring" }, requesterId }); need = Math.max(0, Math.round(unitPrice)); }
  else ok = await buyItem(buyer, doc, { qty, unitPrice, priceLabel: label, requesterId });
  if (ok === false) return have < need ? { ok: false, reason: "funds", need, have } : { ok: false, reason: "refused" };
  return { ok: true };
}

/** Buy a curated shop item for `buyer`: shop pricing (override × style × discount), then deplete stock. */
export async function purchaseShopItem(buyer, shopId, sourceKey, { qty } = {}) {
  if (!buyer) return;
  const def = getShop(shopId);
  if (!def) return;
  if (def.open === false && !game.user.isGM) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopClosed")); return; }
  const e = normalizeShopItem(def.items[sourceKey]);
  const n = Math.max(1, Math.floor(Number(qty) || 1));
  if (!e.unlimited && e.qty < n) { ui.notifications?.warn(game.i18n.format("CYBERPUNK.ShopOutOfStock", { name: sourceKey, qty: e.qty })); return; }
  // Limited stock can only be depleted GM-side (the GM owns the setting) — directly if we ARE the GM,
  // else via the shopBuyRelay socket to an ACTIVE GM. With neither, the charge would land but stock
  // would never move (silent oversell). Refuse the buy BEFORE charging — mirror the unpriced-buy refusal.
  // Unlimited-stock items have no decrement to drop and stay buyable.
  if (!e.unlimited && !game.user.isGM && !game.users.activeGM) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopNoGmForStock")); return; }
  // An AMMUNITION line: the box engine (buy-ammo.js) at the shelf's price, then the shelf is debited in boxes.
  const am = parseAmmoStockKey(sourceKey);
  if (am) {
    if (!getCalibers()[am.caliber] || !modifierAppliesToCaliber(am.modifier, am.caliber)) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopItemUnavailable")); return; }
    const unitPrice = effectivePrice(def, sourceKey, getAmmoBoxPrice(am.caliber, am.modifier));
    const ok = await purchaseAmmo(buyer, { caliber: am.caliber, modifier: am.modifier, boxes: n, unitPrice });
    if (ok !== false && !e.unlimited && !isShopSetupMode()) {
      if (game.user.isGM) await decrementShopStock(def.id, sourceKey, n, { buyerName: buyer?.name ?? "" });
      else if (game.users.activeGM) game.socket.emit("module.cp2020-augmented", { type: "shopBuyRelay", shopId: def.id, sourceKey, qty: n, buyerName: buyer?.name ?? "" });
    }
    return;
  }
  const [packId, itemId] = splitSourceKey(sourceKey);
  const doc = await resolveSourceDoc(packId, itemId);
  if (!doc) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopItemUnavailable")); return; }
  const unitPrice = effectivePrice(def, sourceKey, catalogPriceOf(packId, itemId, doc));
  // Neither the shop nor the catalog has a price for it: it is not free. The catalog's own path asks the
  // GM for a price (or, in the GM's setup mode, hands it over free). The request carries the shop so the
  // GM's approval also takes the units off this shelf.
  if (unitPrice === null) {
    return purchaseCatalogItem(buyer, packId, itemId, { qty: n, shop: { shopId: def.id, sourceKey } });
  }
  const bits = [];
  if (def.discountPct) bits.push(`-${def.discountPct}%`);
  const label = bits.join(", ");

  let ok = false;
  if (doc.type === "cyberware") ok = await buyAndInstallCyberware(buyer, doc, { partPrice: unitPrice });
  else {
    const svc = classifyService(doc, sourcePackName(packId));
    if (svc === "oneoff") ok = await payOneOffService(buyer, doc, { unitPrice, priceLabel: label });
    else if (svc === "recurring") ok = await buyItem(buyer, doc, { qty: 1, unitPrice, priceLabel: label, flagPatch: { serviceMode: "recurring" } });
    else ok = await buyItem(buyer, doc, { qty: n, unitPrice, priceLabel: label });
  }
  // GM setup mode takes nothing off the shelf. A GM kitting an NPC out of a vendor's stock is not a
  // customer, and emptying the shop while furnishing is the half of the old behaviour that was hardest
  // to notice and hardest to undo (module/shop/setup-mode.js).
  if (ok !== false && !e.unlimited && !isShopSetupMode()) {
    if (game.user.isGM) await decrementShopStock(def.id, sourceKey, n, { buyerName: buyer?.name ?? "" });
    else if (game.users.activeGM) game.socket.emit("module.cp2020-augmented", { type: "shopBuyRelay", shopId: def.id, sourceKey, qty: n, buyerName: buyer?.name ?? "" });
  }
}

/* ── Published-shops-only: GM purchase-request flow ───────────────────────────────────────────────────
 * When "Player buy source" = published shops only, a player can browse the full catalog but cannot buy
 * from it directly. Instead we whisper the GMs a request card (Approve / Deny). Approve runs the exact
 * same purchaseCatalogItem AS the GM (the gate above is GM-exempt), so the buyer is charged + stocked
 * through the normal path; Deny whispers the requester. Buttons are bound per-viewer for GMs in
 * registerShopHooks (the card itself is viewer-neutral, like the apply-damage card). */

/** Post a GM-whispered purchase request for a full-catalog item; notify the requesting player.
 *  `needsPrice` = the item has no catalog price; the card shows the GM a price input to set first.
 *  `priceRange` = a variable-price item (data-corrections): the card shows the book's range and an
 *  OPTIONAL price input — the GM may set the final price or approve at the listed one.
 *  `cyber` = a cyberware buyer's own answers to the install question, asked on their client before this
 *  request was posted (askCyberwareChoice). The card states them so the GM approves what will happen.
 *  `shop` = {shopId, sourceKey} when the buy came off a published shop's shelf, so the approval can take
 *  the units off that shelf (resolvePurchaseRequest). */
async function requestPurchase(buyer, { packId, itemId, name, qty = 1, unitPrice = 0, styleMult = 1, styleLabel = "", needsPrice = false, priceRange = null, cyber = null, shop = null } = {}) {
  const n = Math.max(1, Math.floor(Number(qty) || 1));
  const total = Math.max(0, Math.round((Number(unitPrice) || 0) * n)) + cyberSurgeryDue(cyber);
  const label = styleLabel && styleMult !== 1 ? `${styleLabel} ×${styleMult}` : "";
  const content = await renderChatCard("shop/purchase-request.hbs", {
    requester: game.user.name, buyer: buyer?.name ?? "", name, qty: n, total, label, pending: true, needsPrice, priceRange,
    cyberLine: cyberRequestLine(cyber),
  });
  const gms = ChatMessage.getWhisperRecipients("GM").map((u) => u.id);
  await ChatMessage.create({
    content, whisper: gms, speaker: ChatMessage.getSpeaker({ actor: buyer }),
    flags: { "cp2020-augmented": { purchaseRequest: {
      buyerId: buyer?.id ?? "", packId, itemId, qty: n, styleMult, styleLabel,
      name, total, needsPrice, priceRange, cyber, requesterId: game.user.id, status: "pending",
      shopId: shop?.shopId ?? null, sourceKey: shop?.sourceKey ?? null,
    } } },
  });
  ui.notifications?.info(game.i18n.localize("CYBERPUNK.ShopRequestSent"));
}

/** The surgery fee a cyberware request will charge on top of the part: only when it is to be installed
 *  now and the fee is to be paid. PURE. */
function cyberSurgeryDue(cyber) {
  return (cyber?.install && cyber?.paySurgery) ? Math.max(0, Math.round(Number(cyber.surgeryCost) || 0)) : 0;
}

/** One line for the request card saying what the buyer asked to have done with their cyberware, or ""
 *  for anything that is not cyberware. Assembled here so the template stays a plain `{{cyberLine}}`. */
function cyberRequestLine(cyber) {
  if (!cyber) return "";
  if (!cyber.install) return game.i18n.localize("CYBERPUNK.CyberRequestBuyOnly");
  const surgery = game.i18n.has(`CYBERPUNK.${cyber.surgeryLabel}`) ? game.i18n.localize(`CYBERPUNK.${cyber.surgeryLabel}`) : (cyber.surgeryLabel ?? "");
  return game.i18n.format(cyber.paySurgery ? "CYBERPUNK.CyberRequestInstall" : "CYBERPUNK.CyberRequestInstallUnpaid",
    { surgery, cost: Math.max(0, Math.round(Number(cyber.surgeryCost) || 0)) });
}

// Purchase requests already being resolved on THIS client — a synchronous claim (add before the first
// await) makes a double-click / a re-fire a no-op; the shared pending flag (flipped early below) guards a
// concurrent second GM. Mirrors the area-confirm claim idiom (combat/damage-hooks.js).
const _resolvingPurchaseRequests = new Set();

/** GM resolves a pending purchase request: Approve runs the buy as GM; Deny whispers the requester.
 *  For a price-request (needsPrice), `price` is the GM-entered value: it's saved as a self-disengaging
 *  override (never written to the compendium) BEFORE the buy, so purchaseCatalogItem resolves to it.
 *  For a variable-price request (priceRange) the input is OPTIONAL: a GM-entered price is saved as the
 *  item's override (which WINS for range items — see resolveCatalogPrice preferOverride); left blank,
 *  the buy runs at the listed price.
 *  @returns {Promise<boolean>} false only when the GM should be able to retry (e.g. a price is still
 *    needed); true once claimed/resolved (or already gone) so the caller can keep the buttons disabled. */
async function resolvePurchaseRequest(message, approve, price) {
  if (!game.user.isGM) return true;
  const req = message?.getFlag?.("cp2020-augmented", "purchaseRequest");
  if (!req || req.status !== "pending") return true;   // already resolved / claimed elsewhere
  const buyer = game.actors.get(req.buyerId);
  // Pre-claim validation (non-destructive, retriable): a missing buyer or an unset price mustn't burn the
  // request — warn and let the GM fix it and click again.
  if (approve) {
    if (!buyer) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopNoActor")); return false; }
    if (req.needsPrice && !isValidPrice(price)) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopPriceNeeded")); return false; }
  }
  // Claim synchronously (before any await) so a double-click / a second click on this client can't
  // double-charge; a concurrent second GM is caught by the early status flip below.
  if (_resolvingPurchaseRequests.has(message.id)) return true;
  _resolvingPurchaseRequests.add(message.id);
  try {
    // Flip the shared pending flag as early as possible — before the awaited buy — so another client's
    // `status !== "pending"` guard fails and only one resolution charges + stocks.
    await message.update({ "flags.cp2020-augmented.purchaseRequest.status": approve ? "approved" : "denied" });
    let outcome = { ok: true };
    if (approve) {
      if (req.needsPrice) await setShopPriceOverride(req.itemId, price);   // self-disengaging: compendium cost always wins later
      else if (req.priceRange && isValidPrice(price)) await setShopPriceOverride(req.itemId, price);   // range item: the GM's price becomes the standing final price
      outcome = await purchaseCatalogItem(buyer, req.packId, req.itemId, { qty: req.qty, styleMult: req.styleMult, styleLabel: req.styleLabel, requesterId: req.requesterId, cyber: req.cyber ?? null });
      // A request that came off a shop's shelf leaves that shelf only once the goods are delivered. This
      // runs on the approving GM's client, which owns the shops setting; an unlimited entry is untouched
      // (decrementShopStock refuses it).
      if (outcome?.ok !== false && req.shopId && req.sourceKey) {
        await decrementShopStock(req.shopId, req.sourceKey, req.qty, { buyerName: buyer?.name ?? "" });
      }
      // The status flag is written BEFORE the buy (it is the concurrency claim — see above), so an
      // approval whose buy then refuses would leave a card permanently reading "Approved" for goods
      // that were never delivered, with nothing but a transient GM-side toast to say otherwise. The
      // flag and the outcome must never disagree: walk it back to "failed" and say why, to the
      // REQUESTER as well as the GMs — the player is the one who saw an approval and got nothing.
      if (outcome?.ok === false) {
        await message.update({ "flags.cp2020-augmented.purchaseRequest.status": "failed" });
        const player = game.users.get(req.requesterId);
        const safeName = foundry.utils.escapeHTML(req.name ?? "");
        const body = outcome.reason === "funds"
          ? game.i18n.format("CYBERPUNK.ShopRequestFailedFunds", {
              buyer: foundry.utils.escapeHTML(buyer?.name ?? ""), name: safeName, cost: outcome.need, funds: outcome.have })
          : game.i18n.format("CYBERPUNK.ShopRequestFailedOther", { name: safeName });
        ChatMessage.create({
          whisper: [...new Set([...(game.users.filter(u => u.isGM).map(u => u.id)), ...(player ? [player.id] : [])])],
          content: body,
        });
      }
    } else {
      const player = game.users.get(req.requesterId);
      if (player) ChatMessage.create({
        whisper: [player.id],
        content: game.i18n.format("CYBERPUNK.ShopRequestDeniedWhisper", { name: foundry.utils.escapeHTML(req.name ?? "") }),
      });
    }
    const label = req.styleLabel && req.styleMult !== 1 ? `${req.styleLabel} ×${req.styleMult}` : "";
    // After a price-request approval the total is now known (price × qty); a range request the GM
    // repriced recomputes the same way; otherwise keep the original.
    const gmPriced = approve && (req.needsPrice || (req.priceRange && isValidPrice(price)));
    const total = gmPriced ? Math.max(0, Math.round((Number(price) || 0) * req.qty)) + cyberSurgeryDue(req.cyber) : req.total;
    const content = await renderChatCard("shop/purchase-request.hbs", {
      requester: game.users.get(req.requesterId)?.name ?? "", buyer: buyer?.name ?? req.buyerId,
      name: req.name, qty: req.qty, total, label, cyberLine: cyberRequestLine(req.cyber),
      // `approved` stays false when the buy refused, so the card can never claim an approval that
      // delivered nothing; `failed` distinguishes that from a GM's deliberate Deny.
      pending: false, approved: approve && outcome?.ok !== false, failed: approve && outcome?.ok === false,
      resolvedBy: game.user.name,
    });
    await message.update({ content });
  } finally {
    _resolvingPurchaseRequests.delete(message.id);
  }
  return true;
}

/** A small Buy/Cancel confirm for drag-to-buy. Resolves to the chosen qty, or null on cancel.
 *  `ammoRounds` (rounds per box) marks an ammunition purchase: the sentence prices it per BOX and the
 *  quantity field counts boxes. `qty` is where the quantity field starts.
 *  `free` = the GM's setup mode, where nothing is charged: the sentence says so instead of naming a
 *  price and a charge that will not happen (each kind has its own "…Setup" wording). */
async function confirmPurchaseDialog({ name, unitPrice, buyerName, isService, allowQty, ammoRounds = 0, qty = 1, free = false }) {
  const kind = ammoRounds ? "CYBERPUNK.ShopDropConfirmAmmo"
    : isService ? "CYBERPUNK.ShopDropConfirmService" : "CYBERPUNK.ShopDropConfirmItem";
  const key = free ? `${kind}Setup` : kind;
  const msg = game.i18n.format(key,
    { name: foundry.utils.escapeHTML(name), price: unitPrice, buyer: foundry.utils.escapeHTML(buyerName), rounds: ammoRounds });
  const content = await renderChatCard("shop/purchase-confirm.hbs", { msg, allowQty, qty, ammo: !!ammoRounds });
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: game.i18n.localize("CYBERPUNK.ShopBuy") },
    content,
    buttons: [
      { action: "buy", icon: "fa-solid fa-cart-shopping", label: game.i18n.localize("CYBERPUNK.ShopBuy"), default: true,
        callback: (ev, btn, dlg) => allowQty ? Math.max(1, parseInt(dlg.element.querySelector('[name="qty"]')?.value, 10) || 1) : 1 },
      { action: "cancel", label: game.i18n.localize("CYBERPUNK.Cancel"), callback: () => null },
    ],
    rejectClose: false,
  });
  // DialogV2.wait resolves to the chosen button callback's return value; a null/undefined return
  // (Cancel) falls back to the button's action id ("cancel"), and X-close (rejectClose:false)
  // resolves null. So only a numeric result means a real purchase quantity.
  return typeof result === "number" ? result : null;
}

/**
 * Drag-to-buy: a shop row dropped on a character sheet purchases it for that actor. `shopId` set = curated
 * shop pricing/stock; null = flat catalog cost. Cyberware skips the generic confirm (its install flow has its
 * own surgery/Humanity confirm); items + services get a quick Buy/Cancel confirm with a quantity field.
 * A generated ammo row arrives as `ammo` ({caliber, modifier, boxes}) instead of a source key.
 */
export async function purchaseByDrop(buyer, { sourceKey, shopId = null, ammo = null } = {}) {
  if (!shoppingEnabled() || !buyer) return;
  if (ammo) return purchaseAmmoByDrop(buyer, ammo);
  if (!sourceKey) return;
  // An ammunition line dragged off a shelf: the box confirm at the shelf's price, then the shelf buy (which debits).
  const am = parseAmmoStockKey(sourceKey);
  if (am) {
    const def = shopId ? getShop(shopId) : null;
    if (!def) return;
    if (def.open === false && !game.user.isGM) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopClosed")); return; }
    return purchaseAmmoByDrop(buyer, { caliber: am.caliber, modifier: am.modifier, boxes: 1, shopId: def.id, sourceKey });
  }
  const [packId, itemId] = splitSourceKey(sourceKey);
  const doc = await resolveSourceDoc(packId, itemId);
  if (!doc) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopItemUnavailable")); return; }
  const packName = sourcePackName(packId);
  const svc = classifyService(doc, packName);

  // Unit price for the confirm display (matches what the purchase fn will charge).
  let unitPrice;
  if (shopId) {
    const def = getShop(shopId);
    if (!def) return;
    if (def.open === false && !game.user.isGM) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopClosed")); return; }
    unitPrice = effectivePrice(def, sourceKey, catalogPriceOf(packId, itemId, doc));
    if (unitPrice === null) {
      // No price anywhere: skip the 0eb confirm, as the catalog branch below does — purchaseShopItem
      // hands it to the GM price request. In the GM's setup mode it is free, so the confirm reads 0eb.
      if (!isShopSetupMode()) { await purchaseShopItem(buyer, shopId, sourceKey, { qty: 1 }); return; }
      unitPrice = 0;
    }
  } else {
    const corr = correctionFor(packId, itemId);
    const pr = resolveCatalogPrice(correctedCost(packId, itemId, doc.system?.cost), itemId, undefined, { preferOverride: !!corr?.priceRange });
    if (!pr.purchasable && !isShopSetupMode()) {
      // Unpriced catalog item: skip the misleading 0eb confirm — purchaseCatalogItem routes the drop
      // through the GM price-request flow (no free buy). Qty defaults to 1 until a price is set.
      await purchaseCatalogItem(buyer, packId, itemId, { qty: 1 });
      return;
    }
    // In the GM's setup mode an unpriced item is free like everything else (see purchaseCatalogItem).
    unitPrice = pr.purchasable ? pr.price : 0;
  }

  // Cyberware: straight through (buyAndInstallCyberware shows its own surgery/Humanity confirm). A chip
  // has no install dialog (install.js isSlottedChip), so it takes the ordinary confirm — one chip a buy.
  const chip = doc.type === "cyberware" && isSlottedChip(doc);
  if (doc.type === "cyberware" && !chip) {
    if (shopId) await purchaseShopItem(buyer, shopId, sourceKey, { qty: 1 });
    else await purchaseCatalogItem(buyer, packId, itemId, { qty: 1 });
    return;
  }
  const isService = svc === "oneoff" || svc === "recurring";
  const qty = await confirmPurchaseDialog({
    name: doc.name, unitPrice, buyerName: buyer.name, isService, allowQty: !isService && !chip, free: isShopSetupMode() });
  if (qty == null) return;
  if (shopId) await purchaseShopItem(buyer, shopId, sourceKey, { qty });
  else await purchaseCatalogItem(buyer, packId, itemId, { qty });
}

/**
 * Drag-to-buy for a generated ammo row. The same Buy/Cancel confirm as any other drop, priced per box
 * at the load the dragged row showed and starting at its box count, then the SAME engine the row's own
 * Buy button calls (purchaseAmmo) — so the access gate, the funds check, setup mode and the stacking
 * onto a matching ammo item are one code path whichever gesture was used. The gate and the
 * caliber/load fit are checked before the confirm so a purchase that cannot happen never asks first.
 */
async function purchaseAmmoByDrop(buyer, { caliber, modifier = "standard", boxes = 1, shopId = null, sourceKey = null } = {}) {
  const cal = getCalibers()[caliber];
  if (!cal || !modifierAppliesToCaliber(modifier, caliber)) {
    ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopItemUnavailable"));
    return;
  }
  const gate = canBuyAmmo();
  if (!gate.ok) { ui.notifications?.warn(gate.reason); return; }
  // The created item's own (English) name — a stored document name is data, not a render label.
  const name = `${cal.label ?? caliber} ${AMMO_MODIFIERS[modifier]?.label ?? modifier}`;
  // Off a shelf, the confirm quotes the shelf's price and the buy debits the shelf; off the catalog, the box price.
  const def = shopId ? getShop(shopId) : null;
  const shelfPrice = def && sourceKey ? effectivePrice(def, sourceKey, getAmmoBoxPrice(caliber, modifier)) : null;
  const qty = await confirmPurchaseDialog({
    name, buyerName: buyer.name, isService: false, allowQty: true,
    unitPrice: shelfPrice ?? getAmmoBoxPrice(caliber, modifier), free: isShopSetupMode(),   // setup mode waives the bill
    ammoRounds: Number(getCaliberBox(caliber).box) || 1,
    qty: Math.max(1, Math.floor(Number(boxes) || 1)),
  });
  if (qty == null) return;
  if (def && sourceKey) { await purchaseShopItem(buyer, def.id, sourceKey, { qty }); return; }
  await purchaseAmmo(buyer, { caliber, modifier, boxes: qty });
}

/** Modal text prompt; resolves to the entered string, or null on cancel. */
async function promptText(title, initial = "") {
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title },
    content: await renderChatCard("shop/prompt-text.hbs", { initial }),
    buttons: [
      { action: "ok", label: game.i18n.localize("CYBERPUNK.ShopCreate"), default: true,
        callback: (ev, btn, dlg) => ({ ok: true, text: (dlg.element.querySelector('[name="t"]')?.value ?? "").trim() }) },
      { action: "cancel", label: game.i18n.localize("CYBERPUNK.Cancel"), callback: () => null },
    ],
    rejectClose: false,
  });
  // Only the OK button returns an object; Cancel falls back to its action id and X-close to null
  // (see confirmPurchaseDialog). This distinguishes "OK with (possibly empty) text" from cancel.
  return (result && typeof result === "object" && result.ok) ? result.text : null;
}

// ── Window + entry points ─────────────────────────────────────────────────────
/** Can this actor stand at the counter? Characters AND npcs — the two types share the same `gear`
 *  template (eurobucks + inventory), so the purchase engine treats them identically; the old
 *  character-only filter just made "buy ammo for an NPC" silently impossible (user-hit 2026-08-12:
 *  a selected npc token was filtered out and the shop kept demanding a buyer). */
function canShopAs(actor) {
  return actor?.type === "character" || actor?.type === "npc";
}

/**
 * Which actor stands at the counter when the shop is opened from the sidebar (no explicit buyer)?
 *
 * The order is DIFFERENT for players and GMs, because a controlled token means different things to them:
 *
 *  • PLAYER — their assigned character first. A player's own character is who they mean by "me"; a
 *    token they happen to have selected is usually incidental (clicking around the scene, a test token
 *    someone dropped). Token-first silently spent another actor's money with nothing on screen naming
 *    the substitution, which is the whole defect. Falling back: their single owned shoppable actor if
 *    they own exactly one (unambiguous, so no silent choice is being made), then the controlled token,
 *    then null → the caller's existing "no buyer" warn.
 *  • GM — controlled token first, UNCHANGED. Selecting an NPC token and shopping for it is the GM
 *    workflow the 2026-08-12 fix exists to serve (see canShopAs); a GM has no single "my character"
 *    to prefer, and the token IS their deliberate pick.
 *
 * The buyer strip in the shop window remains the explicit override for everyone — a player buying for
 * a different owned actor picks it there, deliberately, instead of by whatever was selected on canvas.
 * @returns {Actor|null}
 */
export function resolveSidebarBuyer() {
  const controlled = canvas?.tokens?.controlled?.find(t => canShopAs(t.actor))?.actor ?? null;
  if (game.user.isGM) return controlled ?? (canShopAs(game.user.character) ? game.user.character : null);

  if (canShopAs(game.user.character)) return game.user.character;
  // Exactly one owned shoppable actor = no ambiguity to resolve, so prefer it over an incidental
  // selection. Two or more and we do NOT guess — the token rule below stays the tiebreak.
  const owned = game.actors?.filter?.(a => canShopAs(a) && a.isOwner) ?? [];
  if (owned.length === 1) return owned[0];
  return controlled;
}

/** Open (or focus) the single Shop window at the given view. */
export function openShopWindow(buyer, { view = "home", shopId = null } = {}) {
  if (!shoppingEnabled()) { ui.notifications?.warn(game.i18n.localize("CYBERPUNK.ShopDisabled")); return; }
  let win = [...foundry.applications.instances.values()].find(w => w instanceof CatalogBrowser) ?? null;
  if (!win) { win = new CatalogBrowser(buyer ?? resolveSidebarBuyer(), { view, shopId }); win.render({ force: true }); return win; }
  win.buyer = buyer ?? win.buyer;
  win.navigate(view, shopId, false);
  if (win.rendered && win.element) { win.render(); try { win.bringToFront?.(); } catch { /* not ready */ } shimmerWindow(win); }
  else win.render({ force: true });
  return win;
}

/** Back-compat alias (character-sheet button, chat links). */
export function openShopForPlayer(buyer) { openShopWindow(buyer, { view: "home" }); }
export function openCatalogBrowser(buyer) { openShopWindow(buyer, { view: "catalog" }); }

function openShopFromSidebar() { openShopWindow(resolveSidebarBuyer(), { view: "home" }); }

function injectSidebarShopButton(html) {
  try {
    if (!shoppingEnabled()) return;
    // The sidebar render hook hands a jQuery wrapper on v13 and an HTMLElement on v14.
    const root = getHtmlElement(html);
    const menu = root?.querySelector?.("nav.tabs menu") ?? root?.querySelector?.(".tabs menu");
    if (!menu || menu.querySelector(".cp-shop-tab")) return;
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ui-control plain icon fa-solid fa-cart-shopping cp-shop-tab";
    btn.setAttribute("aria-label", game.i18n.localize("CYBERPUNK.ShopTitle"));
    btn.dataset.tooltip = game.i18n.localize("CYBERPUNK.ShopTitle");
    btn.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); openShopFromSidebar(); });
    li.appendChild(btn);
    const actorsLi = menu.querySelector('[data-tab="actors"]')?.closest("li");
    const collapseLi = menu.querySelector('[data-action="toggleState"]')?.closest("li");
    if (actorsLi) actorsLi.after(li);
    else if (collapseLi) menu.insertBefore(li, collapseLi);
    else menu.appendChild(li);
  } catch (e) { console.warn("cp2020-augmented | shop sidebar button failed", e); }
}

/**
 * Post a clickable chat link to a shop, and change nothing else.
 *
 * The announce half of the old "Show to Players", split out: whether a shop is open is one decision
 * with one control, and telling the table where it is is a separate act a GM may want to repeat (or
 * do for a shop that is deliberately shut, to show a closed sign). A closed shop still gets its
 * link, with a notice so the GM knows the players will find the door locked.
 */
export async function announceShop(shopId) {
  const def = getShop(shopId); if (!def) return;
  const content = await renderChatCard("shop-published.hbs", { shopName: foundry.utils.escapeHTML(def.name), shopId });
  await ChatMessage.create({ content });
  if (def.open === false) ui.notifications?.info(game.i18n.localize("CYBERPUNK.ShopAnnouncedClosed"));
}

/** Open the shop AND announce it, in one call. Kept as the API/back-compat entry point (chat macros,
 *  the module API) — the builder's own controls are the two halves above, separately. */
export async function publishShop(shopId) {
  const def = getShop(shopId); if (!def) return;
  await updateShop(shopId, { open: true });
  await announceShop(shopId);
}

/**
 * Render pass: wire the controls on a shop chat card (the storefront link, and for a GM the
 * Approve/Deny pair on a pending purchase request). Kept separate from its registration so the same
 * function serves both the per-message render hook and the scrollback catch-up in
 * chat-render-compat.js. Idempotent — each control is marked `cpBound` once and skipped thereafter.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
function _wireShopCardControls(message, html) {
  // Cheap first-line bail (perf audit S9), matching the other two chat-card passes: this runs for
  // EVERY message the log renders, including a whole scrollback batch at load. The controls it wires
  // live only on the shop's own cards (the shop link, the purchase request and the cyberware install
  // request), and `cp-shop-` appears in no other chat template — so scanning
  // the stored content string settles it, and a non-shop card costs one property read instead of two
  // querySelectorAll walks over its subtree.
  if (!message?.content?.includes("cp-shop-")) return;

  // The chat-card render hook hands a jQuery wrapper on v13 and an HTMLElement on v14.
  const root = getHtmlElement(html);
  root?.querySelectorAll?.(".cp-shop-open-link").forEach(btn => {
    if (btn.dataset.cpBound === "1") return;
    btn.dataset.cpBound = "1";
    btn.addEventListener("click", (ev) => { ev.preventDefault(); openShopWindow(resolveSidebarBuyer(), { view: "storefront", shopId: btn.dataset.shopId }); });
  });
  // GM Approve/Deny on a pending purchase request (the card is whispered to GMs, so only GMs see it).
  // On a price-request, Approve reads the GM's entered price from the card's price input.
  if (game.user.isGM) root?.querySelectorAll?.(".cp-shop-request-btn").forEach(btn => {
    if (btn.dataset.cpBound === "1") return;
    btn.dataset.cpBound = "1";
    btn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      // Disable both buttons synchronously on click so a double-click can't fire a second resolution
      // (the async race is guarded by the in-memory claim + status flip in resolvePurchaseRequest).
      const card = btn.closest(".cp-shop-request");
      const btns = card ? [...card.querySelectorAll(".cp-shop-request-btn")] : [btn];
      btns.forEach(b => b.disabled = true);
      const price = card?.querySelector(".cp-shop-request-price")?.value;
      // The cyberware install request (module/cyberware/install.js) shares this card shape and these
      // buttons; its flag says which resolver owns it.
      const resolved = message.getFlag("cp2020-augmented", "installRequest")
        ? await resolveInstallRequest(message, btn.dataset.action === "approve")
        : await resolvePurchaseRequest(message, btn.dataset.action === "approve", price);
      if (resolved === false) btns.forEach(b => b.disabled = false);   // retriable bail (e.g. a price is still needed)
    });
  });
}

/** Ready-time hooks: sidebar button + chat links + live buyer sync + the GM stock-decrement relay. */
export function registerShopHooks() {
  Hooks.on("renderSidebar", (app, html) => injectSidebarShopButton(html));
  if (ui.sidebar?.element) injectSidebarShopButton(ui.sidebar.element);

  // THE CATALOG FOLLOWS THE COMPENDIUMS (2026-12-23). The index is a session cache, and until now a compendium
  // made after the first shop open, or an item edited inside one, stayed invisible until a reload (community
  // report 2026-12-16). Three signals drop the cache and redraw the open windows, debounced so a bulk import is
  // one rebuild rather than one per item:
  //   · an Item created, updated or deleted INSIDE an Item compendium the catalog scans;
  //   · the Compendium sidebar re-rendering with a different set of Item compendiums than the index was built
  //     from (a compendium created or deleted — Foundry raises no document hook for that; _prepareContext makes
  //     the same check on the next render as a second net);
  //   · the Compendiums list changing (settings.js `catalogPackSources` onChange → refreshCatalogIndex).
  let _refreshTimer = null;
  const scheduleCatalogRefresh = () => { clearTimeout(_refreshTimer); _refreshTimer = setTimeout(() => refreshCatalogIndex(), 400); };
  const inCatalogPack = (doc) => {
    const pack = doc?.pack ? game.packs.get(doc.pack) : null;
    return !!pack && pack.metadata?.type === "Item" && !EXCLUDED_PACKS.has(pack.metadata?.name);
  };
  // A WORLD item moves the catalog when it is a source (flagged or stocked) or when a change flips its flag.
  const touchesCatalog = (doc, changes) => inCatalogPack(doc) || worldItemInCatalog(doc) || (!doc?.pack && !doc?.parent && changes?.flags?.[SCOPE]?.[FLAG_CATALOG] !== undefined);
  Hooks.on("createItem", (doc) => { if (touchesCatalog(doc)) scheduleCatalogRefresh(); });
  Hooks.on("updateItem", (doc, changes) => { if (touchesCatalog(doc, changes)) scheduleCatalogRefresh(); });
  Hooks.on("deleteItem", (doc) => { if (touchesCatalog(doc)) scheduleCatalogRefresh(); });
  Hooks.on("renderCompendiumDirectory", () => { if (_indexedPackSig !== null && catalogPackSignature() !== _indexedPackSig) scheduleCatalogRefresh(); });
  // The catalog index is DEMAND-BUILT: getCatalogIndex() memoizes its own promise and the only
  // consumer (_prepareContext) awaits it, so nothing needs warming here. The ready-time warm-up that
  // used to sit on this line was removed 2026-08-10 (perf audit S1: it issued one field-projected
  // getIndex() request per Item compendium in the WHOLE installation — every source, not just ours —
  // on every client, whether or not the shop was ever opened). Deliberate trade: the first shop open
  // now pays the build instead of the boot.

  let _ctrlTimer = null;
  Hooks.on("controlToken", () => {
    clearTimeout(_ctrlTimer);
    _ctrlTimer = setTimeout(() => {
      const buyer = resolveSidebarBuyer();
      for (const w of foundry.applications.instances.values()) {
        if (!(w instanceof CatalogBrowser) || w.view === "build") continue;
        if (w.buyer?.id === buyer?.id) continue;   // unchanged → don't disturb an open window
        // Patch the buyer in place. A render here is what made token selection feel broken with a big
        // catalog open — see _cpSyncBuyer. Scroll is untouched because nothing is replaced.
        w._cpSyncBuyer(buyer, { flash: true });
      }
    }, 50);
  });

  // Registered through onChatCardRender, not Hooks.on directly: the log's first scrollback batch
  // fires the render hook for every message in it BEFORE `ready`, so a plain registration would miss
  // every shop card already in the log and its controls would do nothing after a reload.
  // See module/chat-render-compat.js.
  onChatCardRender(_wireShopCardControls);

  game.socket.on("module.cp2020-augmented", async (data) => {
    if (data?.type !== "shopBuyRelay") return;
    // ⛔ NOT idempotent: `decrementShopStock` is read-modify-write on the shop's quantity, so a second
    // acting client debits the shelf twice for one purchase.
    if (!isPrimaryGMSession()) return;
    try { await decrementShopStock(data.shopId, data.sourceKey, data.qty, { buyerName: data.buyerName ?? "" }); }
    catch (e) { console.warn("cp2020-augmented | shopBuyRelay failed", e); }
  });

  // Drag-to-buy: dropping a catalog/storefront row onto a character sheet purchases it for that actor.
  // The core `dropActorSheetData` hook fires for BOTH the v1 and v2 actor sheets BEFORE the sheet
  // processes the drop, so this works without overriding the system's sheet class or coupling to its
  // (v1-vs-v2) DOM. Returning false cancels the default drop so the purchase payload isn't mistaken
  // for an item drop. (The catalog rows emit this payload via _activatePurchaseDrag.)
  Hooks.on("dropActorSheetData", (actor, sheet, data) => {
    if (data?.type !== "cp2020-augmentedPurchase") return true;
    if (actor?.isOwner) purchaseByDrop(actor, data);
    return false;
  });
}

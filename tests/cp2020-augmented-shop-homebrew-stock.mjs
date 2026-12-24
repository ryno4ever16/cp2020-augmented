/**
 * HOMEBREW STOCK — a referee's own items on a shop's shelf, through the stock tray.
 *
 * Community report (2026-12-16): dragging a homebrew item from the Items sidebar onto a shop's stock tray lit
 * the tray and stocked nothing. Rig-verified 12-23: the drop handler read only a catalog row's key, and world
 * items were never part of the catalog. This suite pins the replacement — the tray takes a document drop and
 * resolves it down a ladder, and a world item becomes a catalog source keyed by its uuid:
 *   §1 a world item dropped on the tray: the tray lights, the item is stocked under "Item.<id>", flagged, and
 *      the vendor tray draws its name and price from the live document
 *   §2 a compendium item dropped (a world compendium's, then a base pack's): stocked under the record's key
 *   §3 a world item that was imported from a compendium record: the RECORD is stocked, the copy left unflagged
 *   §4 something that is not an item: nothing stocked, the tray not left lit
 *   §5 a player-side buy of the stocked world item charges the buyer, delivers the item, and takes one off the shelf
 *   §6 the shelf follows the document: a rename shows, a deletion leaves the row unavailable
 *   §7 the Compendiums section counts the world items it stocks
 *   §8 0 module console errors
 */
import { chromium } from "@playwright/test";

const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";
const SCOPE = "cp2020-augmented";

async function joinGM(p) {
  await p.goto(BASE + "/join", { waitUntil: "domcontentloaded" });
  const s = p.locator('select[name="userid"]');
  await s.waitFor({ state: "visible", timeout: 30000 });
  const us = await s.locator("option").evaluateAll(o => o.map(x => ({ v: x.value, l: (x.textContent || "").trim() })).filter(x => x.v));
  const g = us.find(u => /gamemaster/i.test(u.l));
  await s.selectOption(g.v);
  await p.locator('input[name="password"]').fill(PW);
  await Promise.all([p.waitForNavigation({ url: /\/game/, timeout: 45000 }).catch(() => {}), p.locator('button[name="join"]').click()]);
  await p.waitForFunction(() => window.game?.ready === true, undefined, { timeout: 60000 });
}

let fail = 0;
const check = (ok, label, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  — " + detail : ""}`); if (!ok) fail++; };

const b = await chromium.launch({ headless: true });
const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
p.on("pageerror", e => errors.push("pageerror: " + e.message));
p.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
await joinGM(p);

await p.evaluate(async (SCOPE) => {
  const CAT = await import("/modules/cp2020-augmented/module/shop/catalog.js");
  const SH = await import("/modules/cp2020-augmented/module/shop/shops.js");
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  window.__PWH = {
    CAT, SH, sleep,
    async openBuild(shopId) {
      const w = new CAT.CatalogBrowser(null, { view: "build", shopId }); await w.render(true);
      for (let i = 0; i < 60; i++) { if (w.element?.querySelector(".cp-vendor-tray")) break; await sleep(250); }
      window.__PWH.w = w; return w;
    },
    tray() { return window.__PWH.w?.element?.querySelector(".cp-vendor-tray") ?? null; },
    /** A document drag as Foundry emits it: text/plain JSON { type, uuid }. Returns the tray's lit state at dragover. */
    async drop(payload) {
      const tray = window.__PWH.tray(); if (!tray) return { noTray: true };
      const dt = new DataTransfer(); dt.setData("text/plain", JSON.stringify(payload));
      tray.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
      const lit = tray.classList.contains("cp-drop-hot");
      tray.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      await sleep(1500);
      const after = window.__PWH.tray();
      return { lit, litAfter: !!after?.classList.contains("cp-drop-hot") };
    },
    vendorRows() {
      const tray = window.__PWH.tray(); if (!tray) return null;
      return [...tray.querySelectorAll(".cp-vendor-row")].map(r => ({ key: r.dataset.sourceKey, text: (r.textContent || "").replace(/\s+/g, " ").trim(), dimmed: r.classList.contains("cp-dimmed") }));
    },
    async pollVendor(pred, ms = 9000) {
      const t0 = Date.now(); let last = null;
      while (Date.now() - t0 < ms) { last = window.__PWH.vendorRows(); if (last && pred(last)) return { ok: true, rows: last, ms: Date.now() - t0 }; await sleep(400); }
      return { ok: false, rows: last, ms: Date.now() - t0 };
    },
    stock(shopId) { return Object.keys(window.__PWH.SH.getShop(shopId)?.items ?? {}); },
  };
}, SCOPE);

let fx = null;
try {
  fx = await p.evaluate(async () => {
    const { SH, CAT, sleep } = window.__PWH;
    for (const s of SH.listShops().filter(x => x.name.startsWith("__PW__"))) await SH.deleteShop(s.id);
    for (const it of game.items.filter(i => i.name.startsWith("__PW__"))) await it.delete().catch(() => {});
    for (const a of game.actors.filter(i => i.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    for (const pk of game.packs.filter(x => /^__PW__/.test(x.metadata.label))) { try { await pk.deleteCompendium(); } catch (e) {} }
    const shop = await SH.createShop({ name: "__PW__ Homebrew Shop" });
    const gadget = await Item.create({ name: "__PW__ Homebrew Gadget", type: "misc", system: { cost: 60, source: "" } });
    const pistolsPack = game.packs.get("cyberpunk2020.pistols"); const pistolEntry = pistolsPack.index.contents[0];
    const pistolDoc = await pistolsPack.getDocument(pistolEntry._id);
    const imported = await Item.create({ ...game.items.fromCompendium(pistolDoc), name: "__PW__ Imported " + pistolDoc.name });
    const pack = await foundry.documents.collections.CompendiumCollection.createCompendium({ label: "__PW__ Stock Pack", type: "Item" });
    const [packWidget] = await Item.createDocuments([{ name: "__PW__ Pack Widget", type: "misc", system: { cost: 30 } }], { pack: pack.collection });
    const buyer = await Actor.create({ name: "__PW__ Buyer", type: "character", system: { eurobucks: 1000 } });
    await sleep(300);
    CAT.clearCatalogIndexCache(); await CAT.getCatalogIndex();
    await window.__PWH.openBuild(shop.id);
    return { shopId: shop.id, gadgetId: gadget.id, gadgetUuid: gadget.uuid, importedId: imported.id, importedUuid: imported.uuid, importedOrigin: imported._stats?.compendiumSource ?? null,
      pistolKey: `cyberpunk2020.pistols.${pistolEntry._id}`, pistolUuid: pistolDoc.uuid, packId: pack.collection, packWidgetId: packWidget.id, packWidgetUuid: packWidget.uuid, buyerId: buyer.id, trayFound: !!window.__PWH.tray() };
  });
  console.log("fixtures:", JSON.stringify(fx));
  check(fx.trayFound, "fixture: the shop builder's stock tray is drawn");

  // §1 a world item
  const s1 = await p.evaluate(async (fx) => {
    const r = await window.__PWH.drop({ type: "Item", uuid: fx.gadgetUuid });
    const stock = window.__PWH.stock(fx.shopId);
    const item = game.items.get(fx.gadgetId);
    const vend = await window.__PWH.pollVendor(rows => rows.some(x => x.key === `Item.${fx.gadgetId}` && x.text.includes("__PW__ Homebrew Gadget") && x.text.includes("60") && !x.dimmed));
    const all = await window.__PWH.CAT.getCatalogIndex();
    const row = all.find(x => x.key === `Item.${fx.gadgetId}`);
    return { ...r, stock, flagged: item?.getFlag("cp2020-augmented", "catalog") === true, vend, row: row ? { packId: row.packId, cost: row.cost, category: row.category, canon: row.canon } : null };
  }, fx);
  check(s1.lit === true, "§1 the tray lights for an item drag");
  check(s1.stock.includes(`Item.${fx.gadgetId}`), "§1 the dropped world item is stocked under its uuid key", JSON.stringify(s1.stock));
  check(s1.flagged === true, "§1 the world item is flagged as a catalog source");
  check(s1.vend?.ok === true, "§1 the vendor tray draws the item's name and price from the live document", `${s1.vend?.ms} ms ${JSON.stringify(s1.vend?.rows?.slice(0, 2))}`);
  check(s1.row?.packId === "Item" && s1.row?.cost === 60 && s1.row?.category === "Gear" && s1.row?.canon === "core", "§1 the catalog index carries the world item as a row", JSON.stringify(s1.row));

  // §2 compendium items
  const s2 = await p.evaluate(async (fx) => {
    const a = await window.__PWH.drop({ type: "Item", uuid: fx.packWidgetUuid });
    const b = await window.__PWH.drop({ type: "Item", uuid: fx.pistolUuid });
    return { a, b, stock: window.__PWH.stock(fx.shopId) };
  }, fx);
  check(s2.stock.includes(`${fx.packId}.${fx.packWidgetId}`), "§2 a world compendium's item is stocked under its record key", JSON.stringify(s2.stock));
  check(s2.stock.includes(fx.pistolKey), "§2 a base pack's item is stocked under its record key");

  // §3 an imported copy resolves to its record
  const s3 = await p.evaluate(async (fx) => {
    const before = window.__PWH.stock(fx.shopId).length;
    const r = await window.__PWH.drop({ type: "Item", uuid: fx.importedUuid });
    const stock = window.__PWH.stock(fx.shopId);
    return { r, before, stock, flagged: game.items.get(fx.importedId)?.getFlag("cp2020-augmented", "catalog") === true };
  }, fx);
  check(!s3.stock.includes(`Item.${fx.importedId}`) && s3.stock.includes(fx.pistolKey) && s3.stock.length === s3.before, "§3 a copy imported from a compendium stocks the RECORD (already there), not the copy", JSON.stringify(s3.stock));
  check(s3.flagged === false, "§3 the imported copy is not flagged");

  // §4 not an item
  const s4 = await p.evaluate(async (fx) => {
    const before = window.__PWH.stock(fx.shopId).length;
    const r = await window.__PWH.drop({ type: "Actor", uuid: `Actor.${fx.buyerId}` });
    return { r, before, after: window.__PWH.stock(fx.shopId).length };
  }, fx);
  check(s4.after === s4.before && s4.r.litAfter === false, "§4 an Actor drop stocks nothing and leaves the tray unlit", JSON.stringify(s4));

  // §5 buy the world item
  const s5 = await p.evaluate(async (fx) => {
    const { SH, CAT } = window.__PWH;
    const key = `Item.${fx.gadgetId}`;
    await SH.setShopItem(fx.shopId, key, { unlimited: false, qty: 2 });
    const buyer = game.actors.get(fx.buyerId);
    const ebBefore = Number(buyer.system.eurobucks);
    await CAT.purchaseShopItem(buyer, fx.shopId, key, { qty: 1 });
    await window.__PWH.sleep(800);
    const got = buyer.items.find(i => i.name === "__PW__ Homebrew Gadget");
    return { ebBefore, ebAfter: Number(game.actors.get(fx.buyerId).system.eurobucks), got: !!got, gotType: got?.type, qty: SH.getShop(fx.shopId).items[key]?.qty };
  }, fx);
  check(s5.got === true && s5.gotType === "misc", "§5 the buyer receives a copy of the world item");
  check(s5.ebBefore - s5.ebAfter === 60, "§5 the buyer is charged the item's price", `${s5.ebBefore} → ${s5.ebAfter}`);
  check(s5.qty === 1, "§5 one unit leaves the shelf", `qty=${s5.qty}`);

  // §6 the shelf follows the document
  const s6 = await p.evaluate(async (fx) => {
    const item = game.items.get(fx.gadgetId);
    await item.update({ name: "__PW__ Renamed Gadget" });
    const renamed = await window.__PWH.pollVendor(rows => rows.some(x => x.key === `Item.${fx.gadgetId}` && x.text.includes("__PW__ Renamed Gadget")));
    await item.delete();
    const gone = await window.__PWH.pollVendor(rows => { const r = rows.find(x => x.key === `Item.${fx.gadgetId}`); return !!r && r.dimmed && !r.text.includes("__PW__ Renamed Gadget"); });
    return { renamed, gone };
  }, fx);
  check(s6.renamed?.ok === true, "§6 renaming the world item renames its shelf row, no reload", `${s6.renamed?.ms} ms`);
  check(s6.gone?.ok === true, "§6 deleting the world item leaves its row unavailable", `${s6.gone?.ms} ms ${JSON.stringify(s6.gone?.rows?.find(x => x.key === `Item.${fx.gadgetId}`))}`);

  // §7 the Compendiums section
  const s7 = await p.evaluate(async (fx) => {
    const g2 = await Item.create({ name: "__PW__ Second Gadget", type: "misc", system: { cost: 5 } });
    await window.__PWH.drop({ type: "Item", uuid: g2.uuid });
    await window.__PWH.sleep(1200);
    const row = window.__PWH.w.element.querySelector('.cp-catalog-packs .cp-pack-toggle[data-pack="Item"]');
    return { present: !!row, checked: row?.checked ?? null, count: Number(row?.closest(".cp-pack-row")?.querySelector(".cp-pack-count")?.textContent) || 0 };
  }, fx);
  check(s7.present && s7.checked === true && s7.count >= 1, "§7 the Compendiums section lists the world items it stocks, on, with a count", JSON.stringify(s7));
} finally {
  const cl = await p.evaluate(async (fx) => {
    const { SH } = window.__PWH;
    try { await window.__PWH.w?.close(); } catch {}
    for (const s of SH.listShops().filter(x => x.name.startsWith("__PW__"))) await SH.deleteShop(s.id);
    for (const it of game.items.filter(i => i.name.startsWith("__PW__"))) await it.delete().catch(() => {});
    for (const a of game.actors.filter(i => i.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    for (const pk of game.packs.filter(x => /^__PW__/.test(x.metadata.label))) { try { await pk.deleteCompendium(); } catch (e) {} }
    return { shops: SH.listShops().filter(x => x.name.startsWith("__PW__")).length, items: game.items.filter(i => i.name.startsWith("__PW__")).length, packs: game.packs.filter(x => /^__PW__/.test(x.metadata.label)).length };
  }, fx).catch(e => ({ err: String(e) }));
  console.log("cleanup:", JSON.stringify(cl));
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e) && !/Failed to initialize Item/.test(e));
check(moduleErrors.length === 0, "§8 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

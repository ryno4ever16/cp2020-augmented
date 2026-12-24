/**
 * AMMUNITION ON A SHELF — a custom shop can stock a caliber at a load, a box at a time.
 *
 * Community report (2026-12-16): ".22 ammo can't be placed in a custom shop like a guy has a few boxes in the gun
 * store" — only grenade rounds could, because bullets are generated catalog rows (caliber × load), not documents, and
 * a stock entry was a record key. A stock entry may now be an ammunition box, "ammo:<caliber>:<load>".
 *   §1 the builder: the catalog's ammunition row offers its load picker and an Add; the Add stocks the caliber at
 *      that load; the vendor tray names the box and prices it at the catalog's box price; stock is counted in boxes
 *   §2 the storefront: the line shows with the shop's discount applied; a buy delivers a box of that load, charges the
 *      shelf's price and takes one box off the shelf; the shop's own price overrides the catalog's
 *   §3 NEGATIVE: a load that does not fit the caliber reads unavailable and cannot be bought
 *   §4 0 module console errors
 */
import { chromium } from "@playwright/test";

const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";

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

try {
  await p.evaluate(async () => {
    const CAT = await import("/modules/cp2020-augmented/module/shop/catalog.js");
    const SH = await import("/modules/cp2020-augmented/module/shop/shops.js");
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    for (const s of SH.listShops().filter(x => x.name.startsWith("__PW__"))) await SH.deleteShop(s.id);
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    const shop = await SH.createShop({ name: "__PW__ Gun Store" });
    const buyer = await Actor.create({ name: "__PW__ Customer", type: "character", system: { eurobucks: 2000 } });
    window.__PWA = {
      CAT, SH, sleep, shopId: shop.id, buyerId: buyer.id,
      // The catalog/builder opens on every category EXCEPT Ammo (catalog.js defaultCatalogCats): press the Ammo chip first, as a referee would.
      async open(view) { const w = new CAT.CatalogBrowser(game.actors.get(buyer.id), { view, shopId: shop.id }); await w.render(true); for (let i = 0; i < 60; i++) { if (w.element?.querySelector(".cp-catalog-search")) break; await sleep(250); } await sleep(500); const chip = w.element?.querySelector('.cp-cat-chip.cp-cat-top[data-cat="Ammo"]'); if (chip) { chip.click(); await sleep(900); } return w; },
      async search(w, term) { const s = w.element.querySelector(".cp-catalog-search"); s.value = term; s.dispatchEvent(new Event("input", { bubbles: true })); await sleep(900); },
      stock() { return SH.getShop(shop.id).items; },
      vendorRows(w) { return [...w.element.querySelectorAll(".cp-vendor-row")].map(r => ({ key: r.dataset.sourceKey, text: (r.textContent || "").replace(/\s+/g, " ").trim(), dimmed: r.classList.contains("cp-dimmed") })); },
    };
  });

  // §1 the builder
  const s1 = await p.evaluate(async () => {
    const A = window.__PWA; const w = await A.open("build");
    await A.search(w, "00 Buck");
    const row = [...w.element.querySelectorAll(".cp-list-items .cp-catalog-row, .cp-catalog-list .cp-catalog-row")].find(r => r.dataset.ammoCaliber === "00");
    const sel = row?.querySelector(".cp-catalog-ammo-load"); const add = row?.querySelector(".cp-shop-add");
    const out = { rowFound: !!row, picker: !!sel, add: !!add, options: sel ? [...sel.options].map(o => o.value) : [] };
    if (sel && add) { sel.value = "thermite"; add.click(); await A.sleep(1200); }
    out.stock = Object.keys(A.stock());
    const vend = A.vendorRows(w).find(r => r.key === "ammo:00:thermite");
    out.vendor = vend ?? null;
    // the GM sets a limited stock of 2 boxes through the real stock input
    const qtyInput = w.element.querySelector(`.cp-vendor-row[data-source-key="ammo:00:thermite"] .cp-shop-stock-qty`);
    if (qtyInput) { qtyInput.value = "2"; qtyInput.dispatchEvent(new Event("change", { bubbles: true })); await A.sleep(900); }
    out.entry = A.stock()["ammo:00:thermite"] ?? null;
    await w.close();
    return out;
  });
  check(s1.rowFound && s1.picker && s1.add && s1.options.includes("thermite"), "§1 the builder's ammunition row carries a load picker and an Add", JSON.stringify({ picker: s1.picker, add: s1.add, options: s1.options }));
  check(s1.stock.includes("ammo:00:thermite"), "§1 Add stocks the caliber at the picked load under its ammunition key", JSON.stringify(s1.stock));
  check(!!s1.vendor && /00 Buck \/ Slug — Thermite/.test(s1.vendor.text) && /360/.test(s1.vendor.text) && !s1.vendor.dimmed, "§1 the vendor tray names the box and prices it at the catalog's box price (360)", JSON.stringify(s1.vendor));
  check(s1.entry && s1.entry.unlimited === false && s1.entry.qty === 2, "§1 the GM's stock count is boxes: 2 on the shelf", JSON.stringify(s1.entry));

  // §2 the storefront + a buy at a discount, then the shop's own price
  const s2 = await p.evaluate(async () => {
    const A = window.__PWA;
    await A.SH.updateShop(A.shopId, { open: true, discountPct: 50 });
    const w = await A.open("storefront");
    const row = [...w.element.querySelectorAll(".cp-catalog-row")].find(r => r.dataset.sourceKey === "ammo:00:thermite");
    const out = { row: row ? { text: (row.textContent || "").replace(/\s+/g, " ").trim(), price: (row.querySelector(".cp-cat-price")?.textContent || "").replace(/\s+/g, " ").trim(), curated: row.dataset.curated } : null };
    await w.close();
    const buyer = game.actors.get(A.buyerId); const before = Number(buyer.system.eurobucks);
    await A.CAT.purchaseShopItem(buyer, A.shopId, "ammo:00:thermite", { qty: 1 });
    await A.sleep(900);
    const box = game.actors.get(A.buyerId).items.find(i => i.type === "ammo" && i.system?.modifier === "thermite");
    out.charged = before - Number(game.actors.get(A.buyerId).system.eurobucks);
    out.box = box ? { name: box.name, qty: box.system.quantity, boxCost: box.system.boxCost, notes: String(box.system.notes ?? "").slice(0, 40) } : null;
    out.qtyAfter = A.SH.getShop(A.shopId).items["ammo:00:thermite"]?.qty;
    // the shop's own price wins over the catalog's
    await A.SH.updateShop(A.shopId, { discountPct: 0 });
    await A.SH.setShopItem(A.shopId, "ammo:00:thermite", { price: 500 });
    const before2 = Number(game.actors.get(A.buyerId).system.eurobucks);
    await A.CAT.purchaseShopItem(buyer, A.shopId, "ammo:00:thermite", { qty: 1 });
    await A.sleep(900);
    out.charged2 = before2 - Number(game.actors.get(A.buyerId).system.eurobucks);
    out.qtyAfter2 = A.SH.getShop(A.shopId).items["ammo:00:thermite"]?.qty;
    out.rounds = game.actors.get(A.buyerId).items.find(i => i.type === "ammo" && i.system?.modifier === "thermite")?.system?.quantity;
    return out;
  });
  check(!!s2.row && /Thermite/.test(s2.row.text) && /180/.test(s2.row.price) && s2.row.curated === "1", "§2 the storefront lists the box with the shop's 50% off: 180", JSON.stringify(s2.row));
  check(s2.charged === 180 && s2.box?.qty === 12 && s2.box?.boxCost === 180 && /Thermite/.test(s2.box?.name ?? "") && s2.box?.notes.length > 0, "§2 the buy delivers a box of 12 thermite shells, charged the shelf's 180, the book's line on the box", JSON.stringify({ charged: s2.charged, box: s2.box }));
  check(s2.qtyAfter === 1, "§2 one box leaves the shelf", `qty=${s2.qtyAfter}`);
  check(s2.charged2 === 500 && s2.qtyAfter2 === 0 && s2.rounds === 24, "§2 the shop's own price (500) overrides the catalog's; the second box empties the shelf and stacks to 24 rounds", JSON.stringify({ charged2: s2.charged2, qty: s2.qtyAfter2, rounds: s2.rounds }));

  // §3 negative
  const s3 = await p.evaluate(async () => {
    const A = window.__PWA;
    await A.SH.addShopItem(A.shopId, "ammo:9mm:thermite");
    const w = await A.open("build");
    const vend = A.vendorRows(w).find(r => r.key === "ammo:9mm:thermite"); await w.close();
    const buyer = game.actors.get(A.buyerId); const before = Number(buyer.system.eurobucks);
    await A.CAT.purchaseShopItem(buyer, A.shopId, "ammo:9mm:thermite", { qty: 1 });
    await A.sleep(600);
    return { vend, charged: before - Number(game.actors.get(A.buyerId).system.eurobucks), got: game.actors.get(A.buyerId).items.filter(i => i.type === "ammo" && i.system?.caliber === "9mm").length };
  });
  check(!!s3.vend && s3.vend.dimmed && s3.charged === 0 && s3.got === 0, "§3 a load that does not fit the caliber reads unavailable on the shelf and sells nothing", JSON.stringify(s3));
} finally {
  const cl = await p.evaluate(async () => {
    const A = window.__PWA;
    for (const app of [...foundry.applications.instances.values()]) if (typeof app._filterRows === "function") { try { await app.close({ animate: false }); } catch {} }
    for (const s of A.SH.listShops().filter(x => x.name.startsWith("__PW__"))) await A.SH.deleteShop(s.id);
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    return { shops: A.SH.listShops().filter(x => x.name.startsWith("__PW__")).length, actors: game.actors.filter(a => a.name.startsWith("__PW__")).length };
  }).catch(e => ({ err: String(e) }));
  console.log("cleanup:", JSON.stringify(cl));
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e) && !/Failed to initialize Item/.test(e));
check(moduleErrors.length === 0, "§4 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

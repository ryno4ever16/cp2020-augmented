/**
 * CLOTHING IS PRICED AS PRINTED — the fashion style multiplier is gone from the shop.
 *
 * Community report (2026-12-16): the Fashion shelf showed "Core Rulebook items plus a selectable fashion box".
 * Rig-verified 12-23: the base fashion pack already lists every garment at every style's price (Jacket –
 * Generic Chic 35eb … Jacket – High Fashion 140eb — the book's base-times-style arithmetic, done once), and the
 * catalog's style dropdown multiplied that price AGAIN at purchase, while the row's price label never moved.
 * This suite pins the replacement — no style control anywhere, and every clothing price is the printed one:
 *   §1 the catalog rows for a Generic Chic and a High Fashion garment show their printed prices and carry no
 *      style control
 *   §2 a direct buy of the High Fashion garment charges the printed price
 *   §3 a custom shop stocking it — with a LEGACY style stored on the stock entry — prices it as printed in the
 *      builder, the storefront and the buy; the builder's vendor table has no Style column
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

await p.evaluate(async () => {
  const CAT = await import("/modules/cp2020-augmented/module/shop/catalog.js");
  const SH = await import("/modules/cp2020-augmented/module/shop/shops.js");
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  window.__PWF = {
    CAT, SH, sleep,
    async open(view, shopId = null) {
      const w = new CAT.CatalogBrowser(null, { view, shopId }); await w.render(true);
      for (let i = 0; i < 60; i++) { if (w.element?.querySelector(".cp-catalog-search")) break; await sleep(250); }
      await sleep(600); return w;
    },
    async rows(w, term) {
      const search = w.element.querySelector(".cp-catalog-search");
      search.value = term; search.dispatchEvent(new Event("input", { bubbles: true })); await sleep(900);
      return [...w.element.querySelectorAll(".cp-catalog-row")].filter(r => !r.classList.contains("cp-vendor-row")).map(r => ({
        text: (r.textContent || "").replace(/\s+/g, " ").trim(), key: r.dataset.sourceKey,
        price: (r.querySelector(".cp-cat-price")?.textContent || "").replace(/\s+/g, " ").trim(),
        styleSelect: !!r.querySelector(".cp-catalog-style"), styleTag: !!r.querySelector(".cp-style-tag"),
      }));
    },
  };
});

let fx = null;
try {
  fx = await p.evaluate(async () => {
    const { CAT, SH } = window.__PWF;
    for (const s of SH.listShops().filter(x => x.name.startsWith("__PW__"))) await SH.deleteShop(s.id);
    for (const a of game.actors.filter(i => i.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    CAT.clearCatalogIndexCache(); const all = await CAT.getCatalogIndex();
    const hf = all.find(r => r.packId === "cyberpunk2020.fashion" && r.name === "Jacket – High Fashion");
    const gc = all.find(r => r.packId === "cyberpunk2020.fashion" && r.name === "Jacket – Generic Chic");
    const buyer = await Actor.create({ name: "__PW__ Buyer", type: "character", system: { eurobucks: 2000 } });
    return { hf: hf ? { key: hf.key, id: hf.id, cost: hf.cost, cat: `${hf.category}/${hf.sub}` } : null, gc: gc ? { key: gc.key, cost: gc.cost } : null, buyerId: buyer.id };
  });
  console.log("fixtures:", JSON.stringify(fx));
  check(fx.hf?.cost === 140 && fx.gc?.cost === 35 && fx.hf?.cat === "Gear/Fashion", "fixture: the base fashion pack prices the Jacket at 35 (Generic Chic) and 140 (High Fashion)", JSON.stringify([fx.hf, fx.gc]));

  // §1 catalog rows
  const s1 = await p.evaluate(async () => {
    const w = await window.__PWF.open("catalog");
    const rows = await window.__PWF.rows(w, "Jacket –");
    await w.close();
    return rows.filter(r => /Jacket – (High Fashion|Generic Chic)/.test(r.text));
  });
  const hfRow = s1.find(r => r.text.startsWith("Jacket – High Fashion")), gcRow = s1.find(r => r.text.startsWith("Jacket – Generic Chic"));
  check(!!hfRow && hfRow.price.includes("140") && !hfRow.styleSelect && !hfRow.styleTag, "§1 the High Fashion jacket row shows 140eb and carries no style control", JSON.stringify(hfRow));
  check(!!gcRow && gcRow.price.includes("35") && !gcRow.styleSelect, "§1 the Generic Chic jacket row shows 35eb and carries no style control", JSON.stringify(gcRow));

  // §2 a direct buy charges the printed price
  const s2 = await p.evaluate(async (fx) => {
    const { CAT, sleep } = window.__PWF;
    const buyer = game.actors.get(fx.buyerId); const before = Number(buyer.system.eurobucks);
    await CAT.purchaseCatalogItem(buyer, "cyberpunk2020.fashion", fx.hf.id, { qty: 1 });
    await sleep(600);
    return { before, after: Number(game.actors.get(fx.buyerId).system.eurobucks), got: game.actors.get(fx.buyerId).items.filter(i => i.name === "Jacket – High Fashion").length };
  }, fx);
  check(s2.got === 1 && s2.before - s2.after === 140, "§2 buying the High Fashion jacket charges the printed 140eb", JSON.stringify(s2));

  // §3 a custom shop with a legacy style on the stock entry
  const s3 = await p.evaluate(async (fx) => {
    const { CAT, SH, sleep } = window.__PWF;
    const shop = await SH.createShop({ name: "__PW__ Boutique" });
    await SH.addShopItem(shop.id, fx.hf.key);
    await SH.setShopItem(shop.id, fx.hf.key, { style: "highfashion", unlimited: true });
    await SH.updateShop(shop.id, { open: true });
    const bw = await window.__PWF.open("build", shop.id);
    const vendorRow = bw.element.querySelector(`.cp-vendor-row[data-source-key="${fx.hf.key}"]`);
    const build = { present: !!vendorRow, text: (vendorRow?.textContent || "").replace(/\s+/g, " ").trim(), styleSelect: !!vendorRow?.querySelector(".cp-shop-style"), styleColumnHeader: [...bw.element.querySelectorAll(".cp-vendor-colhead span")].map(e => e.textContent.trim()).includes("Style") };
    await bw.close();
    const sw = await window.__PWF.open("storefront", shop.id);
    const srow = [...sw.element.querySelectorAll(".cp-catalog-row")].find(r => r.dataset.sourceKey === fx.hf.key);
    const store = { present: !!srow, price: (srow?.querySelector(".cp-cat-price")?.textContent || "").replace(/\s+/g, " ").trim(), styleTag: !!srow?.querySelector(".cp-style-tag"), text: (srow?.textContent || "").replace(/\s+/g, " ").trim() };
    await sw.close();
    const buyer = game.actors.get(fx.buyerId); const before = Number(buyer.system.eurobucks);
    await CAT.purchaseShopItem(buyer, shop.id, fx.hf.key, { qty: 1 });
    await sleep(600);
    return { build, store, charged: before - Number(game.actors.get(fx.buyerId).system.eurobucks) };
  }, fx);
  check(s3.build.present && s3.build.text.includes("140") && !s3.build.text.includes("560") && !s3.build.styleSelect, "§3 the builder's vendor row prices the garment as printed with no style control, the legacy style ignored", JSON.stringify(s3.build));
  check(s3.build.styleColumnHeader === false, "§3 the vendor table has no Style column");
  check(s3.store.present && s3.store.price.includes("140") && !s3.store.styleTag, "§3 the storefront row shows 140eb and no style tag", JSON.stringify(s3.store));
  check(s3.charged === 140, "§3 buying from the shop charges the printed 140eb", `charged ${s3.charged}`);
} finally {
  const cl = await p.evaluate(async () => {
    const { SH } = window.__PWF;
    for (const app of [...foundry.applications.instances.values()]) if (typeof app._filterRows === "function") { try { await app.close({ animate: false }); } catch {} }
    for (const s of SH.listShops().filter(x => x.name.startsWith("__PW__"))) await SH.deleteShop(s.id);
    for (const a of game.actors.filter(i => i.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    return { shops: SH.listShops().filter(x => x.name.startsWith("__PW__")).length, actors: game.actors.filter(i => i.name.startsWith("__PW__")).length };
  }).catch(e => ({ err: String(e) }));
  console.log("cleanup:", JSON.stringify(cl));
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e) && !/Failed to initialize Item/.test(e));
check(moduleErrors.length === 0, "§4 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

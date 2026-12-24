/**
 * THE SHOTGUN SHELF — the loads a shotgun's ammunition row offers are the shells the books print, at the printed price.
 *
 * Community report (2026-12-17): "ammo types (Street Weapons) for shotguns in the shop instead of the normal ammo type
 * selection". The shotgun row offered the bullet loads (hollow point, incendiary, dual-purpose, safety, brass-cased, rubber)
 * and none of the shells Blackhand's Street Weapons 2020 p.46 (and Chromebook 2 p.47) print for a shotgun. User ruling
 * 2026-12-23: list and price them first, their mechanics later.
 *   §1 pure: the 00 load list is exactly the printed set; the 9mm list is unchanged; the box prices are the book's
 *   §2 the catalog's shotgun row offers the shells in its load dropdown, and re-prices live when one is picked
 *   §3 a purchase of a printed shell delivers a box carrying the book's line in its notes, charged the printed price
 *   §4 the ammo item sheet's load picker lists the shells for a shotgun box and not for a pistol box
 *   §5 0 module console errors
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
const SHELLS = ["standard", "ap", "flechette", "slug", "stundart", "apfsds", "flare", "flashBang", "gasShell", "heShell", "smoke", "stingers", "thermite"];
const BULLET_ONLY = ["hollowPoint", "api", "dualPurpose", "rubber", "safety", "brassCased"];

const b = await chromium.launch({ headless: true });
const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
p.on("pageerror", e => errors.push("pageerror: " + e.message));
p.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
await joinGM(p);

try {
  const s1 = await p.evaluate(async () => {
    const L = await import("/modules/cp2020-augmented/module/lookups.js");
    const ids = (cal) => L.modifiersForCaliber(cal).map(([id]) => id);
    const price = (m) => L.getAmmoBoxPrice("00", m);
    return {
      shotgun: ids("00"), pistol: ids("9mm"),
      prices: Object.fromEntries(["standard", "ap", "slug", "flechette", "stundart", "apfsds", "flare", "flashBang", "gasShell", "heShell", "smoke", "stingers", "thermite"].map(m => [m, price(m)])),
      pistolFlechette: L.getAmmoBoxPrice("9mm", "flechette"), pistolStandard: L.getAmmoBoxPrice("9mm", "standard"),
      printed: Object.fromEntries(["apfsds", "thermite", "stundart", "slug"].map(m => [m, L.AMMO_MODIFIERS[m]?.printed ?? ""])),
      pending: Object.fromEntries(["apfsds", "stingers", "slug", "ap"].map(m => [m, L.AMMO_MODIFIERS[m]?.pending === true])),
    };
  });
  check(JSON.stringify([...s1.shotgun].sort()) === JSON.stringify([...SHELLS].sort()), "§1 the shotgun's load list is exactly the printed set (shot, AP, flechette, slug, stundart, APFSDS, flare, flash-bang, gas, HE, smoke, stingers, thermite)", JSON.stringify(s1.shotgun));
  check(BULLET_ONLY.every(m => !s1.shotgun.includes(m)), "§1 the bullet loads are off the shotgun list (hollow point, API, dual-purpose, rubber, safety, brass-cased)", JSON.stringify(s1.shotgun));
  check(["standard", "ap", "hollowPoint", "api", "dualPurpose", "rubber", "flechette", "safety", "brassCased"].every(m => s1.pistol.includes(m)) && SHELLS.filter(m => !["standard", "ap", "flechette"].includes(m)).every(m => !s1.pistol.includes(m)), "§1 the pistol list is unchanged and carries no shell", JSON.stringify(s1.pistol));
  const P = s1.prices;
  check(P.standard === 15 && P.ap === 45 && P.slug === 15, "§1 shot 15eb a box of 12 (Core p.66), AP 3× (45), slug at the shell price (15)", JSON.stringify(P));
  check(P.apfsds === 120 && P.thermite === 360 && P.stundart === 60 && P.heShell === 60 && P.gasShell === 60 && P.flechette === 96, "§1 per-round shells × the box of 12: APFSDS 120, thermite 360, stundart 60 (20eb/4), HE 60, gas 60, flechette 96 (8eb apiece)", JSON.stringify(P));
  check(P.flare === 13 && P.flashBang === 16 && P.smoke === 8 && P.stingers === 7, "§1 boxed shells at the book's midpoint per round: flare 13, flash-bang 16, smoke 8, stingers 7", JSON.stringify(P));
  check(s1.pistolFlechette === 75 && s1.pistolStandard === 15, "§1 NEGATIVE: a pistol's flechette keeps the generic 5× (75 on a 15eb box); its standard box is 15", JSON.stringify([s1.pistolFlechette, s1.pistolStandard]));
  check(/6D6 AP/.test(s1.printed.apfsds) && /8D6 AP/.test(s1.printed.thermite) && /-2 to Stun/.test(s1.printed.stundart) && /4D6\+2/.test(s1.printed.slug), "§1 each shell carries the book's own line", JSON.stringify(s1.printed));
  check(s1.pending.apfsds === true && s1.pending.stingers === true && s1.pending.slug === false && s1.pending.ap === false, "§1 the shells whose mechanics are not yet modelled say so; slug and AP are modelled", JSON.stringify(s1.pending));

  // fixtures + §2 the catalog row
  const s2 = await p.evaluate(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    const buyer = await Actor.create({ name: "__PW__ Buyer", type: "character", system: { eurobucks: 2000 } });
    const CAT = await import("/modules/cp2020-augmented/module/shop/catalog.js");
    const w = new CAT.CatalogBrowser(buyer, { view: "catalog" }); await w.render(true);
    for (let i = 0; i < 60; i++) { if (w.element?.querySelector(".cp-catalog-search")) break; await sleep(250); }
    // The catalog opens on every category EXCEPT Ammo (catalog.js defaultCatalogCats): the ammunition shelf is reached
    // the way a buyer reaches it, by pressing the Ammo chip in the drawer; the window re-renders on the press.
    const chip2 = w.element.querySelector('.cp-cat-chip.cp-cat-top[data-cat="Ammo"]'); chip2?.click(); await sleep(900);
    for (let i = 0; i < 60; i++) { if (w.element?.querySelector(".cp-catalog-search")) break; await sleep(250); }
    const search = w.element.querySelector(".cp-catalog-search"); search.value = "00 Buck"; search.dispatchEvent(new Event("input", { bubbles: true })); await sleep(900);
    const rows = [...w.element.querySelectorAll(".cp-catalog-row")];
    const row = rows.find(r => r.dataset.ammoCaliber === "00");
    const diag = { rowCount: rows.length, names: rows.slice(0, 6).map(r => r.dataset.name), calibers: rows.slice(0, 6).map(r => r.dataset.ammoCaliber ?? null) };
    const sel = row?.querySelector(".cp-catalog-ammo-load");
    const options = sel ? [...sel.options].map(o => o.value) : [];
    const priceBefore = (row?.querySelector(".cp-cat-price b")?.textContent || "").trim();
    let priceAfter = null;
    if (sel && [...sel.options].some(o => o.value === "apfsds")) { sel.value = "apfsds"; sel.dispatchEvent(new Event("change", { bubbles: true })); await sleep(300); priceAfter = (row.querySelector(".cp-cat-price b")?.textContent || "").trim(); }
    window.__PWS = { w, buyerId: buyer.id };
    return { rowFound: !!row, options, priceBefore, priceAfter, diag };
  });
  check(s2.rowFound && JSON.stringify([...s2.options].sort()) === JSON.stringify([...SHELLS].sort()), "§2 the catalog's shotgun row offers exactly the printed shells", JSON.stringify({ options: s2.options, diag: s2.diag }));
  check(s2.priceBefore === "15" && s2.priceAfter === "120", "§2 picking APFSDS re-prices the row live from 15 to 120", JSON.stringify([s2.priceBefore, s2.priceAfter]));

  // §3 a purchase
  const s3 = await p.evaluate(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const BA = await import("/modules/cp2020-augmented/module/shop/buy-ammo.js");
    const buyer = game.actors.get(window.__PWS.buyerId); const before = Number(buyer.system.eurobucks);
    const ok = await BA.purchaseAmmo(buyer, { caliber: "00", modifier: "thermite", boxes: 1 });
    await sleep(500);
    const box = buyer.items.find(i => i.type === "ammo" && i.system?.modifier === "thermite");
    return { ok, charged: before - Number(game.actors.get(window.__PWS.buyerId).system.eurobucks), box: box ? { name: box.name, qty: box.system.quantity, notes: String(box.system.notes ?? ""), caliber: box.system.caliber, boxCost: box.system.boxCost } : null };
  });
  check(s3.ok !== false && s3.charged === 360 && s3.box?.qty === 12 && s3.box?.caliber === "00", "§3 a box of thermite shells: 12 rounds, charged the printed 360", JSON.stringify({ charged: s3.charged, box: s3.box }));
  check(/8D6 AP/.test(s3.box?.notes ?? "") && /Thermite/.test(s3.box?.name ?? ""), "§3 the box carries the book's line in its notes and the shell's name", JSON.stringify(s3.box));

  // §4 the ammo sheet's load picker
  const s4 = await p.evaluate(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const buyer = game.actors.get(window.__PWS.buyerId);
    const [pistolBox] = await buyer.createEmbeddedDocuments("Item", [{ name: "__PW__ 9mm box", type: "ammo", system: { caliber: "9mm", ammoType: "9mm", quantity: 50, modifier: "standard" } }]);
    const shellBox = buyer.items.find(i => i.type === "ammo" && i.system?.modifier === "thermite");
    const read = async (item) => { const sh = item.sheet; await sh.render(true); await sleep(1000); const sel = sh.element.querySelector('select[name="system.modifier"], .cp-ammo-modifier'); const opts = sel ? [...sel.options].map(o => o.value) : []; await sh.close(); return opts; };
    return { shell: await read(shellBox), pistol: await read(pistolBox) };
  });
  check(JSON.stringify([...s4.shell].sort()) === JSON.stringify([...SHELLS].sort()), "§4 a shotgun box's load picker lists the shells", JSON.stringify(s4.shell));
  check(SHELLS.filter(m => !["standard", "ap", "flechette"].includes(m)).every(m => !s4.pistol.includes(m)) && s4.pistol.includes("hollowPoint"), "§4 a pistol box's load picker lists no shell and keeps its bullet loads", JSON.stringify(s4.pistol));
} finally {
  const cl = await p.evaluate(async () => {
    try { await window.__PWS?.w?.close(); } catch {}
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    return { actors: game.actors.filter(a => a.name.startsWith("__PW__")).length };
  }).catch(e => ({ err: String(e) }));
  console.log("cleanup:", JSON.stringify(cl));
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e) && !/Failed to initialize Item/.test(e));
check(moduleErrors.length === 0, "§5 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

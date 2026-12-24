/**
 * CATALOG SOURCES — which compendiums stock the shop catalog, and the catalog following them live.
 *
 * Community reports (2026-12-16): a referee's new compendium "did not work" in the shop, and the base
 * system's add-on packs put second copies of core weapons on the shelves. Causes, rig-verified 12-23:
 * the catalog index was a once-per-session cache (a compendium made after the first shop open stayed
 * invisible until a reload), and the add-on packs were filtered only through the player-permission
 * switch. This suite pins the replacement:
 *   §1 defaults — the four base add-on packs are off, every other Item compendium (base, module, world) on;
 *      the GM's filter drawer carries a Compendiums section listing them with their states and counts
 *   §2 the real checkbox turns a pack on and off; the rows follow without a reload; the second copy of
 *      the Rapid Assault 12 stays off the shelf while its core record shows
 *   §3 a compendium created AFTER the index was built appears in the open window, no reload
 *   §4 an item renamed in a compendium shows its new name; a deleted item leaves
 *   §5 the Refresh control rebuilds the index (wiring + outcome)
 *   §6 the Rapid Assault 12 correction: an imported copy of the add-on record carries the book's figures
 *   §7 0 module console errors
 */
import { chromium } from "@playwright/test";

const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";
const SCOPE = "cp2020-augmented";
const ADDONS = ["cyberpunk2020.pistols-add", "cyberpunk2020.rifles-add", "cyberpunk2020.smgs-add", "cyberpunk2020.armor-add"];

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

// In-page helpers, installed once: the window, the search, the drawer reads, the polling.
await p.evaluate(async (SCOPE) => {
  const CAT = await import("/modules/cp2020-augmented/module/shop/catalog.js");
  const SET = await import("/modules/cp2020-augmented/module/settings.js");
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  window.__PWK = {
    CAT, SET, sleep,
    api: { catalogPackEnabled: typeof SET.catalogPackEnabled === "function", setCatalogPackEnabled: typeof SET.setCatalogPackEnabled === "function", refreshCatalogIndex: typeof CAT.refreshCatalogIndex === "function", catalogIndexReady: typeof CAT.catalogIndexReady === "function" },
    async open() {
      const w = new CAT.CatalogBrowser(null, { view: "catalog" }); await w.render(true);
      for (let i = 0; i < 60; i++) { if (w.element?.querySelector(".cp-catalog-search") && w.element?.querySelector(".cp-catalog-row, .cp-catalog-list")) break; await sleep(250); }
      window.__PWK.w = w; return w;
    },
    async rows(term) {
      const w = window.__PWK.w; const root = w.element; if (!root) return null;
      const search = root.querySelector(".cp-catalog-search"); if (!search) return null;
      search.value = term; search.dispatchEvent(new Event("input", { bubbles: true })); await sleep(900);
      return [...root.querySelectorAll(".cp-catalog-row")].map(r => (r.textContent || "").replace(/\s+/g, " ").trim());
    },
    async pollRows(term, pred, ms = 9000) {
      const t0 = Date.now(); let last = null;
      while (Date.now() - t0 < ms) { last = await window.__PWK.rows(term); if (last && pred(last)) return { ok: true, rows: last, ms: Date.now() - t0 }; await sleep(400); }
      return { ok: false, rows: last, ms: Date.now() - t0 };
    },
    drawer() {
      const root = window.__PWK.w?.element; const sec = root?.querySelector(".cp-catalog-packs");
      if (!sec) return { present: false };
      const toggles = [...sec.querySelectorAll(".cp-pack-toggle[data-pack]")].map(el => ({ pack: el.dataset.pack, checked: el.checked, count: Number(el.closest(".cp-pack-row")?.querySelector(".cp-pack-count")?.textContent) || 0 }));
      return { present: true, toggles, refresh: !!sec.querySelector(".cp-packs-refresh"), groups: [...sec.querySelectorAll(".cp-pack-group-label")].map(e => e.textContent.trim()) };
    },
    setting() { try { return game.settings.get(SCOPE, "catalogPackSources"); } catch { return undefined; } },
  };
}, SCOPE);

const api = await p.evaluate(() => window.__PWK.api);
console.log("api surface:", JSON.stringify(api));
const prior = await p.evaluate(() => window.__PWK.setting());

try {
  // ── fixtures: sweep, a world compendium with one item, the one rifles-add-only weapon name ──
  const fx = await p.evaluate(async () => {
    const { CAT, sleep } = window.__PWK;
    for (const pk of game.packs.filter(x => /^__PW__/.test(x.metadata.label))) { try { await pk.deleteCompendium(); } catch (e) {} }
    for (const it of game.items.filter(i => i.name.startsWith("__PW__"))) await it.delete().catch(() => {});
    const pack = await foundry.documents.collections.CompendiumCollection.createCompendium({ label: "__PW__ Sources", type: "Item" });
    await Item.createDocuments([{ name: "__PW__ Source Widget", type: "misc", system: { cost: 20, source: "" } }], { pack: pack.collection });
    await sleep(300);
    CAT.clearCatalogIndexCache();
    const all = await CAT.getCatalogIndex();
    // The toggle leg's probe item: a rifles-add weapon that is ITS OWN record (no `duplicateOf`), carries a
    // book source the shop files as core or official (a fan-site URL classifies as homebrew and is absent
    // until the Allow-homebrew setting is on — a different gate from the one under test), and whose name
    // no other pack carries, so a row by that name can only have come from this pack.
    // (The search is a substring match, so no other pack's row may even CONTAIN the probe name.)
    const otherNames = all.filter(r => r.packId !== "cyberpunk2020.rifles-add").map(r => r.name.toLowerCase());
    const uniq = all.find(r => r.packId === "cyberpunk2020.rifles-add" && r.type === "weapon" && !r.duplicateOf && r.canon !== "noncanon" && !/rapid assault/i.test(r.name) && r.name.length > 6 && !otherNames.some(n => n.includes(r.name.toLowerCase())));
    return { packId: pack.collection, uniqName: uniq?.name ?? null, uniqCanon: uniq?.canon ?? null, rows: all.length };
  });
  console.log("fixtures:", JSON.stringify(fx));

  // §1 defaults
  const s1 = await p.evaluate(async (ADDONS) => {
    const { SET } = window.__PWK;
    const en = (id) => window.__PWK.api.catalogPackEnabled ? SET.catalogPackEnabled(id) : null;
    const w = await window.__PWK.open();
    const d = window.__PWK.drawer();
    const uniqRows = await window.__PWK.rows(window.__PWK_uniq ?? "");
    return { addons: Object.fromEntries(ADDONS.map(id => [id, en(id)])), shotguns: en("cyberpunk2020.shotguns"), modulePistols: en("cp2020-augmented.supplement-pistols"), drawer: d };
  }, ADDONS);
  check(Object.values(s1.addons).every(v => v === false), "§1 the four base add-on packs are OFF by default", JSON.stringify(s1.addons));
  check(s1.shotguns === true && s1.modulePistols === true, "§1 a core pack and a module pack are ON by default", `shotguns=${s1.shotguns} module=${s1.modulePistols}`);
  check(s1.drawer.present === true, "§1 the GM's drawer carries a Compendiums section", JSON.stringify(s1.drawer).slice(0, 200));
  const tog = (id) => s1.drawer.toggles?.find(t => t.pack === id);
  check(tog("cyberpunk2020.rifles-add")?.checked === false && tog("cyberpunk2020.shotguns")?.checked === true, "§1 the section's checkboxes read the pack states", JSON.stringify([tog("cyberpunk2020.rifles-add"), tog("cyberpunk2020.shotguns")]));
  check((tog("cyberpunk2020.shotguns")?.count ?? 0) === 3 && (tog("cyberpunk2020.rifles-add")?.count ?? 0) > 300, "§1 each row counts the pack's catalog rows", `shotguns=${tog("cyberpunk2020.shotguns")?.count} rifles-add=${tog("cyberpunk2020.rifles-add")?.count}`);
  check(tog(fx.packId)?.checked === true, "§1 a world compendium is listed and ON", JSON.stringify(tog(fx.packId)));
  check(s1.drawer.refresh === true, "§1 the section carries a Refresh control");
  const r1 = await p.evaluate(async (name) => window.__PWK.rows(name), fx.uniqName);
  check(fx.uniqName && r1 && !r1.some(t => t.includes(fx.uniqName)), "§1 a rifles-add-only weapon is off the shelf by default", `${fx.uniqName}: ${r1?.length} rows`);
  const r1b = await p.evaluate(async () => window.__PWK.rows("__PW__ Source Widget"));
  check(r1b?.some(t => t.includes("__PW__ Source Widget")), "§1 the world compendium's item is on the shelf", JSON.stringify(r1b));

  // §2 the real checkbox
  const s2 = await p.evaluate(async (name) => {
    const { sleep } = window.__PWK;
    const el = window.__PWK.w.element.querySelector('.cp-pack-toggle[data-pack="cyberpunk2020.rifles-add"]');
    if (!el) return { noToggle: true };
    el.click();   // a real click: toggles checked + fires change
    let t0 = Date.now(), setting = null;
    while (Date.now() - t0 < 6000) { setting = window.__PWK.setting(); if (setting?.["cyberpunk2020.rifles-add"] === true) break; await sleep(200); }
    const on = await window.__PWK.pollRows(name, rows => rows.some(t => t.includes(name)));
    const raa = await window.__PWK.rows("Arasaka Rapid Assault");
    return { setting, on, raa };
  }, fx.uniqName);
  check(!s2.noToggle && s2.setting?.["cyberpunk2020.rifles-add"] === true, "§2 ticking the box writes the world setting", JSON.stringify(s2.setting));
  check(s2.on?.ok === true, "§2 the pack's rows appear without a reload", `${s2.on?.ms} ms, ${s2.on?.rows?.length} rows`);
  check(Array.isArray(s2.raa) && s2.raa.some(t => t.includes("Arasaka Rapid Assault Shot 12")) && !s2.raa.some(t => /Arasaka Rapid Assault 12\b/.test(t)), "§2 with rifles-add on, the core Rapid Assault shows and its add-on copy stays off the shelf", JSON.stringify(s2.raa));
  const s2b = await p.evaluate(async (name) => {
    const el = window.__PWK.w.element.querySelector('.cp-pack-toggle[data-pack="cyberpunk2020.rifles-add"]');
    if (!el) return { noToggle: true };
    el.click();
    const off = await window.__PWK.pollRows(name, rows => !rows.some(t => t.includes(name)));
    return { setting: window.__PWK.setting(), off };
  }, fx.uniqName);
  check(!s2b.noToggle && s2b.setting?.["cyberpunk2020.rifles-add"] !== true && s2b.off?.ok === true, "§2 unticking removes the rows again", `${s2b.off?.ms} ms`);

  // §3 a compendium created after the index exists
  const s3 = await p.evaluate(async () => {
    const { sleep } = window.__PWK;
    const pack = await foundry.documents.collections.CompendiumCollection.createCompendium({ label: "__PW__ Later", type: "Item" });
    await Item.createDocuments([{ name: "__PW__ Later Widget", type: "misc", system: { cost: 10 } }], { pack: pack.collection });
    const r = await window.__PWK.pollRows("__PW__ Later Widget", rows => rows.some(t => t.includes("__PW__ Later Widget")), 12000);
    return { packId: pack.collection, r, listed: !!window.__PWK.drawer().toggles?.find(t => t.pack === pack.collection) };
  });
  check(s3.r?.ok === true, "§3 a compendium created after the index was built reaches the open window, no reload", `${s3.r?.ms} ms`);
  check(s3.listed === true, "§3 the new compendium is listed in the Compendiums section");

  // §4 rename + delete propagate
  const s4 = await p.evaluate(async (packId) => {
    const pack = game.packs.get(packId); const docs = await pack.getDocuments(); const it = docs.find(d => d.name === "__PW__ Later Widget");
    await it.update({ name: "__PW__ Renamed Widget" });
    const renamed = await window.__PWK.pollRows("__PW__ Renamed Widget", rows => rows.some(t => t.includes("__PW__ Renamed Widget")), 10000);
    await it.delete();
    const gone = await window.__PWK.pollRows("__PW__ Renamed Widget", rows => !rows.some(t => t.includes("__PW__ Renamed Widget")), 10000);
    return { renamed, gone };
  }, s3.packId);
  check(s4.renamed?.ok === true, "§4 an item renamed inside a compendium shows its new name", `${s4.renamed?.ms} ms`);
  check(s4.gone?.ok === true, "§4 an item deleted from a compendium leaves the shelf", `${s4.gone?.ms} ms`);

  // §5 Refresh
  const s5 = await p.evaluate(async () => {
    const { CAT, sleep } = window.__PWK;
    const btn = window.__PWK.w.element.querySelector(".cp-packs-refresh"); if (!btn) return { noButton: true };
    const before = CAT.catalogIndexReady?.();
    btn.click();
    const justAfter = CAT.catalogIndexReady?.();
    let t0 = Date.now(), ready = false; while (Date.now() - t0 < 10000) { if (CAT.catalogIndexReady?.()) { ready = true; break; } await sleep(200); }
    return { before, justAfter, ready, ms: Date.now() - t0 };
  });
  check(!s5.noButton && s5.before === true && s5.justAfter === false && s5.ready === true, "§5 Refresh drops the index and rebuilds it", JSON.stringify(s5));

  // §6 the Rapid Assault correction on imported copies
  const s6 = await p.evaluate(async () => {
    const pick = (it) => { const s = it.system; return { weaponType: s.weaponType, attackType: s.attackType, rof: s.rof, rofSemi: s.rofSemi, ammoType: s.ammoType, shots: s.shots, concealability: s.concealability, availability: s.availability, damage: s.damage, cost: s.cost, applied: it.getFlag("cp2020-augmented", "correctionApplied") === true }; };
    const ra = await game.packs.get("cyberpunk2020.rifles-add").getDocument("vLW1fJoQXjzprj1N");
    const sh = await game.packs.get("cyberpunk2020.shotguns").getDocument("Tq1XUDo1GXYdCvHv");
    const a = await Item.create({ ...game.items.fromCompendium(ra), name: "__PW__ RAA add-on copy" });
    const c = await Item.create({ ...game.items.fromCompendium(sh), name: "__PW__ RAA core copy" });
    return { addon: pick(a), core: pick(c) };
  });
  const A = s6.addon, C = s6.core;
  check(A.rof === 10 && A.rofSemi === 2 && A.ammoType === "00" && A.shots === 20, "§6 the add-on Rapid Assault copy carries ROF 10 / semi 2 / 00 shells / 20 shots (Core p.61, Blackhand's 2/10)", JSON.stringify(A));
  check(A.weaponType === "Shotgun" && A.attackType === "Autoshotgun" && A.concealability === "ConcealNoHide" && A.availability === "Common" && A.applied === true, "§6 … and the book's type, concealability and availability", JSON.stringify(A));
  check(A.damage === "4D6" && A.cost === 900 && C.damage === "4D6" && C.cost === 900, "§6 negative: damage and cost untouched on both copies");
  check(C.rof === 10 && C.rofSemi === 2, "§6 the core copy keeps its own correction (ROF 10, semi 2)", JSON.stringify(C));
} finally {
  const cl = await p.evaluate(async (prior) => {
    try { await window.__PWK.w?.close(); } catch {}
    for (const it of game.items.filter(i => i.name.startsWith("__PW__"))) await it.delete().catch(() => {});
    for (const pk of game.packs.filter(x => /^__PW__/.test(x.metadata.label))) { try { await pk.deleteCompendium(); } catch (e) {} }
    try { await game.settings.set("cp2020-augmented", "catalogPackSources", prior ?? {}); } catch {}
    return { packsLeft: game.packs.filter(x => /^__PW__/.test(x.metadata.label)).length, items: game.items.filter(i => i.name.startsWith("__PW__")).length };
  }, prior).catch(e => ({ err: String(e) }));
  console.log("cleanup:", JSON.stringify(cl));
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e) && !/Failed to initialize Item/.test(e));
check(moduleErrors.length === 0, "§7 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

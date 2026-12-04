/**
 * CALIBER REGISTRY — the printed bores (ammo audit 2026-11, Table C; user ruling 2026-11-05: every printed bore
 * with a weapon on it gets a registry entry) and the spellings the data writes them with.
 *
 * Proves, by VALUE, on the ship target (:30004, base 1.1.1 + module), against module/lookups.js as served:
 *   §1  every added bore is a registry entry carrying the cost class the audit named, and prices at that class's
 *       Core box (a printed figure for the two rounds the books price on their own line; 0eb/1 for the bores no
 *       book prices — a placeholder, never an invented number; the shop offers no row for such a bore, which
 *       cp2020-augmented-shop-setup-mode.mjs asserts on the rendered catalog);
 *   §2  every data spelling the audit lists resolves onto its bore through `normalizeCaliber`, and the reload
 *       match (`caliberMatches`) accepts a box of the bore for a weapon written with the spelling;
 *   §3  the negatives: a different bore does not match; the scrape's real-world vocabulary no book prints is still
 *       unresolved (not in scope of the ruling); the launched-grenade families are untouched;
 *   §4  the family a new bore hands the load list: firearm for the bullets, shotgun for the two 12-gauge load
 *       spellings, airgun for the compressed-air Airhammer.
 * Settings moved: `cp2020-augmented.ammoBlackhandsPricing` → "off" for the run (Core boxes), restored after.
 * Red-first; wording names mechanisms. Run: node tests/cp2020-augmented-caliber-registry.mjs (default :30004).
 */
import { chromium } from "@playwright/test";
const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";
async function joinGM(p){await p.goto(BASE+"/join",{waitUntil:"domcontentloaded"});const s=p.locator('select[name="userid"]');await s.waitFor({state:"visible",timeout:30000});const us=await s.locator("option").evaluateAll(o=>o.map(x=>({v:x.value,l:(x.textContent||"").trim()})).filter(x=>x.v));const g=us.find(u=>/gamemaster/i.test(u.l));await s.selectOption(g.v);await p.locator('input[name="password"]').fill(PW);await Promise.all([p.waitForNavigation({url:/\/game/,timeout:45000}).catch(()=>{}),p.locator('button[name="join"]').click()]);await p.waitForFunction(()=>window.game?.ready===true,undefined,{timeout:60000});}

const b = await chromium.launch({ headless: true });
const page = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
const errors = [];
page.on("pageerror", e => errors.push("pageerror: " + e.message));
page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 240)); });
await joinGM(page);

const r = await page.evaluate(async () => {
  const out = { checks: [], notes: {} };
  const add = (name, ok, detail = "") => out.checks.push({ name, ok: !!ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  const L = await import("/modules/cp2020-augmented/module/lookups.js");
  const SCOPE = "cp2020-augmented";
  let pricingWas = null;
  try { pricingWas = game.settings.get(SCOPE, "ammoBlackhandsPricing"); await game.settings.set(SCOPE, "ammoBlackhandsPricing", "off"); } catch (_e) { /* unregistered: Core applies */ }
  try {
    // id → [costClass, box, price] — the audit's band per bore; the two printed-price classes; the unpriced placeholders.
    const ENTRIES = {
      "5.45": ["assaultRifle", 100, 40], "6.5mm": ["assaultRifle", 100, 40], ".300": ["assaultRifle", 100, 40],
      "4.5mm": ["assaultRifle", 100, 40], "5.5mm": ["assaultRifle", 100, 40], "7mm": ["assaultRifle", 100, 40],
      "7.5mm": ["assaultRifle", 100, 40], "8.5mm": ["assaultRifle", 100, 40],
      ".454": ["veryHeavyPistol", 50, 20], ".477": ["veryHeavyPistol", 50, 20], "14mm": ["veryHeavyPistol", 50, 20],
      ".50short": ["veryHeavyPistol", 50, 20], ".666": ["veryHeavyPistol", 50, 20],
      ".41": ["heavyPistol", 50, 18], ".338": ["heavyPistol", 50, 18], "5.7mm": ["heavyPistol", 50, 18],
      "5.2mm": ["pistol52mm", 50, 50], "18mm": ["gyrojet18mm", 1, 20],
      "5.3mm": ["airgun", 100, 6],
      "12.7mm": ["none", 1, 0], "13mm": ["none", 1, 0], "14.5mm": ["none", 1, 0], "15mm": ["none", 1, 0],
      "25mm": ["none", 1, 0], "30mmEHI": ["none", 1, 0], ".177": ["none", 1, 0], "4mm": ["none", 1, 0], "7.7mm": ["none", 1, 0],
    };
    const cals = L.getCalibers();
    // §1 entries, by value
    for (const [id, [cls, box, price]] of Object.entries(ENTRIES)) {
      const e = cals[id]; const b = L.getCaliberBox(id);
      add(`§1 registry entry "${id}" carries class ${cls} and prices at ${price}eb / ${box} (Core)`,
        !!e && e.costClass === cls && b.box === box && b.price === price && L.getAmmoBoxPrice(id, "standard") === price,
        { entry: e ?? null, box: b });
    }
    add("§1 the two printed-price classes exist with the printed figures (5.2mm 50eb/50 · 18mm gyrojet 20eb/round)",
      L.AMMO_COST_CLASSES.pistol52mm?.core?.box === 50 && L.AMMO_COST_CLASSES.pistol52mm?.core?.price === 50
      && L.AMMO_COST_CLASSES.gyrojet18mm?.core?.box === 1 && L.AMMO_COST_CLASSES.gyrojet18mm?.core?.price === 20,
      { p52: L.AMMO_COST_CLASSES.pistol52mm ?? null, g18: L.AMMO_COST_CLASSES.gyrojet18mm ?? null });
    const unpriced = Object.entries(cals).filter(([, c]) => c.costClass === "none").map(([id]) => id).sort();
    add("§1 the unpriced placeholders are exactly the nine bores no book prices (his pricing list)",
      JSON.stringify(unpriced) === JSON.stringify([".177", "12.7mm", "13mm", "14.5mm", "15mm", "25mm", "30mmEHI", "4mm", "7.7mm"]), unpriced);
    out.notes.registrySize = Object.keys(cals).length;
    add("§1 the registry grew by the 28 printed bores (23 → 51 entries)", Object.keys(cals).length === 51, Object.keys(cals).length);

    // §2 spellings → bores, and the reload match through them
    const SPELLINGS = {
      "5.45S": "5.45", "5.45SV": "5.45", "5.45mm": "5.45",
      "6.5 mm C": "6.5mm", "6.5 mm": "6.5mm", "6.5mm Hybrid": "6.5mm", "6.5 ET": "6.5mm", "3.5FF": "6.5mm", "3.5mm FF": "6.5mm",
      ".300M": ".300", ".300WM": ".300", "4.5 mm C": "4.5mm", "4.5 mm LP": "4.5mm", "5.5D": "5.5mm", "5.7 mm": "5.7mm",
      "7 mm": "7mm", "7 mm C": "7mm", "7mm caseless": "7mm", "7.5LP": "7.5mm", "8.5mm Ramjet": "8.5mm",
      ".454 C": ".454", ".454 ET": ".454", "CAL477": ".477", ".50 Short": ".50short", ".50S": ".50short", ".666 Magnum": ".666",
      ".41 C": ".41", ".41 ET": ".41", "5.2 mm": "5.2mm", "5.2mm ET": "5.2mm", "18mm G": "18mm", "18mm HEAT": "18mm",
      "15mm Kurz": "15mm", "15mm BMG": "15mm", "25mm Cockerill": "25mm", "30mm EHI": "30mmEHI", ".177 caseless explosive": ".177",
      ".357 ET": ".357", "CAL12 E": "00", "CAL12 MAG": "00", ".22/5mm": ".22",
    };
    const bad = Object.entries(SPELLINGS).filter(([s, t]) => L.normalizeCaliber(s) !== t || !cals[t]);
    add(`§2 every data spelling resolves onto its bore (${Object.keys(SPELLINGS).length} spellings)`, bad.length === 0, bad);
    const noMatch = Object.entries(SPELLINGS).filter(([s, t]) => !L.caliberMatches(s, t) || !L.caliberMatches(t, s));
    add("§2 the reload match accepts a box of the bore for a weapon written with the spelling, both ways", noMatch.length === 0, noMatch);
    add("§2 the bare bore spellings the audit's own rows use resolve unchanged (5.45 · 6.5mm · .454 · .338)",
      ["5.45", "6.5mm", ".454", ".338"].every(id => L.normalizeCaliber(id) === id && !!cals[id]));

    // §3 negatives
    add("§3 NEGATIVE: a neighbouring bore does not match (5.45 vs 5.56 · 6.5mm vs 7mm · .454 vs .45)",
      !L.caliberMatches("5.45S", "5.56") && !L.caliberMatches("6.5 mm", "7mm") && !L.caliberMatches(".454", ".45"));
    const scrape = [".40 S&W", ".50 AE", "4.7 mm", "5.8 mm", "8 mm", "30mm", ".41AE", "micromissile"];
    const resolved = scrape.filter(s => Object.prototype.hasOwnProperty.call(cals, L.normalizeCaliber(s)));
    add("§3 NEGATIVE: the scrape's unprinted vocabulary and the Wrist Rocket's bare 30mm are still unresolved (not in the ruling)", resolved.length === 0, resolved);
    add("§3 the launched-grenade families are untouched (30mm caseless → 40mm grenade · 25mm grenades → 25mm grenade)",
      L.normalizeCaliber("30mm caseless") === "40mm grenade" && L.normalizeCaliber("25mm grenades") === "25mm grenade" && L.isGrenadeRoundCaliber("40mm grenade"));

    // §4 families
    add("§4 a bullet bore hands out the firearm load list (5.45 · 7.7mm) and the two 12-gauge load spellings the shotgun list",
      L.caliberFamily("5.45S") === "firearm" && L.caliberFamily("7.7mm") === "firearm" && L.caliberFamily("CAL12 E") === "shotgun" && L.caliberFamily("CAL12 MAG") === "shotgun",
      { a: L.caliberFamily("5.45S"), b: L.caliberFamily("CAL12 E") });
    add("§4 the Airhammer's 5.3mm is airgun-priced (6eb / 100) — a documented placeholder for his ruling",
      cals["5.3mm"]?.costClass === "airgun" && L.getCaliberBox("5.3mm").price === 6, L.getCaliberBox("5.3mm"));
  } catch (e) {
    add("§x run completed without a thrown error", false, e?.stack ?? String(e));
  } finally {
    try { if (pricingWas !== null) await game.settings.set(SCOPE, "ammoBlackhandsPricing", pricingWas); } catch (_e) { /* ignore */ }
  }
  return out;
});
await b.close();

let fail = 0;
for (const c of r.checks) { if (!c.ok) fail++; console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : "  got=" + c.detail}`); }
const errLeg = errors.length === 0;
console.log(`${errLeg ? "PASS" : "FAIL"}  0 console errors${errLeg ? "" : "  got=" + JSON.stringify(errors.slice(0, 5))}`);
if (!errLeg) fail++;
console.log("notes:", JSON.stringify(r.notes));
console.log(`RESULT: ${fail ? "FAIL" : "ALL GREEN"}  ${r.checks.length + 1 - fail}/${r.checks.length + 1}`);
process.exit(fail ? 1 : 0);

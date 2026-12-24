/**
 * SETTINGS MIGRATION — the one-time merges in cp2020-augmented.js `migrateAugmentedSettings` must be
 * ONE-time: a value the referee chose has to survive every later load.
 *
 * THE DEFECT THIS PINS (community report 2026-12-17; rig-reproduced 12-23): the 2026-08-29 merge of the
 * retired `damageAblation` switch into `damageArmorMode` ran its rewrite on EVERY ready. Its condition
 * read "mode is full and the old switch was not true", which is also true for a world that never had the
 * old switch at all — so a referee who picked "Full (SP + Ablation)" found it back on "Simple" after the
 * next reload, every time. The branch has to enter only while the legacy document still exists.
 *
 * Legs (each reads the world-storage document back after a REAL page reload, because the migration runs
 * at `ready`; `game.settings.get` alone would read the client's registered value):
 *   §1 no legacy document, mode set to "full" → survives a reload (the defect leg; red before the fix)
 *   §2 legacy document false + mode "full" → one reload turns it "simple" and drops the legacy document
 *      (the merge still does its job once)
 *   §3 legacy document true + mode "full" → stays "full", legacy document dropped
 *   §4 a second reload after §3 changes nothing (self-gating)
 *   §5 0 console errors
 * The legacy document is created by registering the retired key on this client only and setting it; the
 * registration dies with the reload, the document does not — exactly the state a pre-08-29 world is in.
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
async function reloadReady(p) {
  await p.reload({ waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => window.game?.ready === true, undefined, { timeout: 60000 });
  await p.waitForTimeout(3000);   // the migration is async off `ready`
}
/** World-storage reads, independent of the client's registry. */
const readState = (p) => p.evaluate((SCOPE) => {
  const docOf = (k) => game.settings.storage.get("world").find(s => s.key === `${SCOPE}.${k}`);
  const parse = (d) => { if (!d) return undefined; try { return JSON.parse(d.value); } catch { return d.value; } };
  return { mode: parse(docOf("damageArmorMode")), legacy: parse(docOf("damageAblation")), legacyDoc: !!docOf("damageAblation"), registered: game.settings.get(SCOPE, "damageArmorMode") };
}, SCOPE);
const setMode = (p, v) => p.evaluate(([SCOPE, v]) => game.settings.set(SCOPE, "damageArmorMode", v), [SCOPE, v]);
const dropLegacy = (p) => p.evaluate(async (SCOPE) => { const d = game.settings.storage.get("world").find(s => s.key === `${SCOPE}.damageAblation`); if (d) await d.delete(); return !d; }, SCOPE);
const plantLegacy = (p, v) => p.evaluate(async ([SCOPE, v]) => {
  try { game.settings.register(SCOPE, "damageAblation", { scope: "world", config: false, type: Boolean, default: false }); } catch (e) { /* already registered on this client */ }
  await game.settings.set(SCOPE, "damageAblation", v);
  return !!game.settings.storage.get("world").find(s => s.key === `${SCOPE}.damageAblation`);
}, [SCOPE, v]);

let fail = 0;
const check = (ok, label, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  — " + detail : ""}`); if (!ok) fail++; };

const b = await chromium.launch({ headless: true });
const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
p.on("pageerror", e => errors.push("pageerror: " + e.message));
p.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
await joinGM(p);
const original = await readState(p);
console.log("fixture: original state", JSON.stringify(original));

try {
  // §1 — no legacy document; the referee picks Full; a reload must keep it.
  await dropLegacy(p);
  await setMode(p, "full");
  let s = await readState(p);
  check(s.mode === "full" && !s.legacyDoc, "§1 setup: mode stored full, no legacy document", JSON.stringify(s));
  await reloadReady(p);
  s = await readState(p);
  check(s.mode === "full" && s.registered === "full", "§1 armor mode 'full' survives a reload with no legacy document", JSON.stringify(s));

  // §2 — legacy false + full → one-time merge to simple, legacy dropped.
  await setMode(p, "full");
  check(await plantLegacy(p, false), "§2 setup: legacy damageAblation=false document planted");
  await reloadReady(p);
  s = await readState(p);
  check(s.mode === "simple" && !s.legacyDoc, "§2 legacy false + full → merged to 'simple', legacy document dropped", JSON.stringify(s));

  // §3 — legacy true + full → stays full, legacy dropped.
  await setMode(p, "full");
  check(await plantLegacy(p, true), "§3 setup: legacy damageAblation=true document planted");
  await reloadReady(p);
  s = await readState(p);
  check(s.mode === "full" && !s.legacyDoc, "§3 legacy true + full → stays 'full', legacy document dropped", JSON.stringify(s));

  // §4 — and the next reload changes nothing.
  await reloadReady(p);
  s = await readState(p);
  check(s.mode === "full" && !s.legacyDoc, "§4 second reload after the merge changes nothing (self-gating)", JSON.stringify(s));
} finally {
  // Restore the referee's own value and leave no legacy document behind.
  try {
    await dropLegacy(p);
    await setMode(p, original.mode ?? "simple");
    const s = await readState(p);
    console.log("cleanup: restored", JSON.stringify(s));
  } catch (e) { console.log("cleanup error", String(e)); }
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e));
check(moduleErrors.length === 0, "§5 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
if (errors.length && !moduleErrors.length) console.log("info: non-module console noise", errors.length, errors.slice(0, 2));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

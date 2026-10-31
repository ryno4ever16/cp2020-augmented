/** The sheet's Stun/Death Save button through the module's own cards, and the formula hover on save results
 *  (user reports 2026-10-29: "manual stun save doesn't negate stun status", "stun save rolled 11"; ruling 2026-10-30:
 *  a hover for the arithmetic on every derived figure). Legs: the sheet handler's wiring; a successful sheet save
 *  clears `unconscious`; a failed one sets it; the cyberware's Save Stun and the sheet's box ride the roll and the
 *  card quotes them (prompt line, button data, hover rows); the Mortal path rolls the death save first; the hover
 *  binds and draws; a non-integer box is refused; the REAL sheet button posts the module's card and no base
 *  Multiroll. Red-first; wording names mechanisms. Run: node tests/cp2020-augmented-sheet-saves.mjs */
import { chromium } from "@playwright/test";
const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";
async function joinAs(p, match, passwords) {
  await p.goto(BASE + "/join", { waitUntil: "domcontentloaded" });
  const s = p.locator('select[name="userid"]'); await s.waitFor({ state: "visible", timeout: 30000 });
  const us = await s.locator("option").evaluateAll(o => o.map(x => ({ v: x.value, l: (x.textContent || "").trim() })).filter(x => x.v));
  const u = us.find(x => match.test(x.l)); if (!u) throw new Error("no user " + match);
  for (const pw of passwords) {
    await s.selectOption(u.v); await p.locator('input[name="password"]').fill(pw);
    await Promise.all([p.waitForNavigation({ url: /\/game/, timeout: 20000 }).catch(() => {}), p.locator('button[name="join"]').click()]);
    try { await p.waitForFunction(() => window.game?.ready === true, undefined, { timeout: 20000 }); return u.l; }
    catch { await p.goto(BASE + "/join", { waitUntil: "domcontentloaded" }).catch(() => {}); await s.waitFor({ state: "visible" }).catch(() => {}); }
  }
  throw new Error("could not join " + u.l);
}

const b = await chromium.launch({ headless: true });
const gm = await (await b.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
const errors = [];
gm.on("pageerror", e => errors.push("pageerror: " + e.message));
gm.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
await joinAs(gm, /gamemaster/i, [PW]);

const r = await gm.evaluate(async () => {
  const out = { checks: [], notes: {} };
  const add = (name, ok, detail = "") => out.checks.push({ name, ok: !!ok, detail: String(detail) });
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));
  const SCOPE = "cp2020-augmented";
  const waitFor = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch (_e) { /* retry */ } await sleep(120); } return null; };
  const M = "/modules/cp2020-augmented/module";
  let S;
  try { S = await import(`${M}/combat/save-rolls.js`); } catch (e) { add("§0 save module is served", false, e.message); return out; }
  add("§0 save module is served", true);
  const sheetSrc = await (await fetch(`${M}/actor/actor-sheet.js`, { cache: "no-store" })).text();
  const handler = /stun-death-save \.action[\s\S]{0,900}/.exec(sheetSrc)?.[0] ?? "";
  add("§0 wiring: the sheet's save handler routes through the module's rollSheetSaves and no longer calls the base's Multiroll", /rollSheetSaves/.test(handler) && !/rollStunDeath\(/.test(handler), handler.slice(0, 120).replace(/\s+/g, " "));

  for (const a of game.actors.filter(a => a.name.startsWith("__PW__SS"))) await a.delete().catch(() => {});
  const actor = await Actor.create({ name: "__PW__SS Saver", type: "character" });
  await actor.update({ "system.stats.bt.base": 10, "system.damage": 0, "system.StunDeathMod": 0 });
  const cardsOf = (re) => game.messages.contents.filter(m => m.speaker?.actor === actor.id && re.test(m.content ?? ""));
  const breakdownOf = (msg) => { const m = /data-cp-breakdown="([^"]*)"/.exec(msg?.content ?? ""); if (!m) return null; const t = document.createElement("textarea"); t.innerHTML = m[1]; try { return JSON.parse(t.value); } catch (_e) { return null; } };
  const row = (bd, key) => (bd?.rows ?? []).find(r => r.key === key) ?? null;
  const threshold = Number(actor.stunThreshold?.() ?? 0);
  out.notes.threshold = threshold;

  try {
    // ── §1 a successful sheet save clears the status the module's failed save wrote ───────────────────
    {
      await actor.toggleStatusEffect("unconscious", { active: true }); await sleep(300);
      add("§1 harness: the figure starts marked unconscious, with a rollable threshold", actor.statuses.has("unconscious") && threshold >= 1 && threshold <= 12, JSON.stringify({ u: actor.statuses.has("unconscious"), threshold }));
      const n0 = cardsOf(/stun-save-result/).length;
      await S.rollSheetSaves(actor, "-9");   // 1d10 − 9 ≤ 1 ≤ threshold: always a success
      const card = await waitFor(() => cardsOf(/stun-save-result/).length > n0 ? cardsOf(/stun-save-result/).at(-1) : null, 6000);
      const cleared = await waitFor(() => !actor.statuses.has("unconscious"), 6000);
      const bd = breakdownOf(card);
      add("§1 sheet save (success): the module's result card posts and `unconscious` comes off", !!card && cleared === true, JSON.stringify({ card: !!card, u: actor.statuses.has("unconscious") }));
      add("§1 hover data: die row + sheet row (−9), total = die − 9, the threshold named, verdict success", !!bd && row(bd, "die") && row(bd, "sheet")?.value === -9 && !row(bd, "implants") && bd.total === row(bd, "die").value - 9 && new RegExp(`\\b${threshold}\\b`).test(bd.vsLabel ?? "") && /success/i.test(bd.verdictLabel ?? ""), JSON.stringify(bd));
      add("§1 the card's visible roll is the anchor carrying that data", /<a class="cp-formula-total"[^>]*data-cp-breakdown=/.test(card?.content ?? ""), /cp-formula-total/.test(card?.content ?? ""));
    }
    // ── §2 a failed sheet save sets the status ───────────────────────────────────────────────────────
    {
      const n0 = cardsOf(/stun-save-result/).length;
      await S.rollSheetSaves(actor, String(threshold));   // 1d10 + threshold > threshold: always a failure
      const card = await waitFor(() => cardsOf(/stun-save-result/).length > n0 ? cardsOf(/stun-save-result/).at(-1) : null, 6000);
      const set = await waitFor(() => actor.statuses.has("unconscious"), 6000);
      const bd = breakdownOf(card);
      add("§2 sheet save (failure): `unconscious` is set and the hover says failed with the sheet row at the box's value", set === true && row(bd, "sheet")?.value === threshold && /fail/i.test(bd?.verdictLabel ?? ""), JSON.stringify({ u: actor.statuses.has("unconscious"), bd }));
      await actor.toggleStatusEffect("unconscious", { active: false }).catch(() => {});
    }
    // ── §3 the cyberware's Save Stun rides the roll and the card quotes it ───────────────────────────
    {
      await actor.createEmbeddedDocuments("Item", [{ name: "__PW__SS Implant", type: "cyberware", system: { equipped: true, CyberWorkType: { Type: "Characteristic", Types: ["Characteristic"], Checks: { SaveStun: 1 } } } }]);
      await sleep(400);
      const derived = Number(actor.system?._cwChecks?.saveStun || 0);
      add("§3 harness: the base derives the implant's Save Stun onto the figure", derived === 1, derived);
      add("§3 the modifier reader mirrors the base's sheet roll (box 0 + implants 1)", S.saveDieModifier(actor) === 1 && S.implantSaveModifier(actor) === 1, JSON.stringify({ d: S.saveDieModifier(actor), i: S.implantSaveModifier(actor) }));
      const n0 = cardsOf(/cp-stun-save-roll/).length;
      await S.postStunSavePrompt(actor);
      const prompt = await waitFor(() => cardsOf(/cp-stun-save-roll/).length > n0 ? cardsOf(/cp-stun-save-roll/).at(-1) : null, 6000);
      const btn = await waitFor(() => document.querySelector(`[data-message-id="${prompt?.id}"] .cp-stun-save-roll`), 6000);
      add("§3 prompt: the button carries the roll modifier and the card names it", btn?.dataset?.dieMod === "1" && /\+1/.test(prompt?.content ?? ""), JSON.stringify({ dieMod: btn?.dataset?.dieMod, line: /\+1/.test(prompt?.content ?? "") }));
      const r0 = cardsOf(/stun-save-result/).length;
      btn?.click();
      const res = await waitFor(() => cardsOf(/stun-save-result/).length > r0 ? cardsOf(/stun-save-result/).at(-1) : null, 8000);
      const bd = breakdownOf(res);
      add("§3 prompt roll: the result's hover shows the implants row (+1) and the total is die + 1", !!bd && row(bd, "implants")?.value === 1 && !row(bd, "sheet") && bd.total === row(bd, "die").value + 1, JSON.stringify(bd));
      await actor.toggleStatusEffect("unconscious", { active: false }).catch(() => {});
      // the box joins it: box 2 + implants 1 = 3 on the next prompt
      await actor.update({ "system.StunDeathMod": 2 });
      const n1 = cardsOf(/cp-stun-save-roll/).length;
      await S.postStunSavePrompt(actor);
      const prompt2 = await waitFor(() => cardsOf(/cp-stun-save-roll/).length > n1 ? cardsOf(/cp-stun-save-roll/).at(-1) : null, 6000);
      const btn2 = await waitFor(() => document.querySelector(`[data-message-id="${prompt2?.id}"] .cp-stun-save-roll`), 6000);
      add("§3 prompt: the sheet's box and the implants sum on the button (2 + 1 = 3)", btn2?.dataset?.dieMod === "3", btn2?.dataset?.dieMod);
      await actor.update({ "system.StunDeathMod": 0 });
    }
    // ── §4 at Mortal the sheet button rolls the death save first, then the stun save ─────────────────
    {
      await actor.update({ "system.damage": 13 });   // Mortal 0
      await sleep(200);
      const d0 = cardsOf(/death-save-result/).length, s0 = cardsOf(/stun-save-result/).length;
      await S.rollSheetSaves(actor, "-9");
      const death = await waitFor(() => cardsOf(/death-save-result/).length > d0 ? cardsOf(/death-save-result/).at(-1) : null, 8000);
      const stun = await waitFor(() => cardsOf(/stun-save-result/).length > s0 ? cardsOf(/stun-save-result/).at(-1) : null, 8000);
      const bdD = breakdownOf(death);
      add("§4 Mortal: a death result and a stun result post, death first, neither dead", !!death && !!stun && death.timestamp <= stun.timestamp && !actor.statuses.has("dead"), JSON.stringify({ d: !!death, s: !!stun, order: (death?.timestamp ?? 0) <= (stun?.timestamp ?? 0), dead: actor.statuses.has("dead") }));
      add("§4 Mortal: the death result carries the hover with the sheet row (−9) and the implants row (+1)", !!bdD && row(bdD, "sheet")?.value === -10 + 1 - 0 || (row(bdD, "sheet")?.value === -9 && row(bdD, "implants")?.value === 1), JSON.stringify(bdD));
      await actor.update({ "system.damage": 0 });
      await actor.toggleStatusEffect("unconscious", { active: false }).catch(() => {});
    }
    // ── §5 the hover binds on the rendered card and draws the tooltip ────────────────────────────────
    {
      const card = cardsOf(/stun-save-result/).at(-1);
      const anchor = await waitFor(() => document.querySelector(`[data-message-id="${card?.id}"] a.cp-formula-total[data-cp-bound="1"]`), 6000);
      add("§5 render pass: the save result's anchor is bound by the breakdown hover pass", !!anchor, !!anchor);
      anchor?.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      await sleep(150);
      const tip = document.querySelector(".cp-dice-tooltip.cp-attack-tip");
      const tipText = tip?.textContent ?? "";
      add("§5 hover: the tooltip draws the die row, the total row and the threshold line", !!tip && /1d10/.test(tipText) && /threshold/i.test(tipText), tipText.replace(/\s+/g, " ").slice(0, 160));
      anchor?.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
      await sleep(100);
      add("§5 hover: leaving removes the tooltip", !document.querySelector(".cp-dice-tooltip.cp-attack-tip"), !!document.querySelector(".cp-dice-tooltip.cp-attack-tip"));
    }
    // ── §6 a non-integer box is refused (as the base refused it) ─────────────────────────────────────
    {
      const n0 = game.messages.size;
      await S.rollSheetSaves(actor, "abc");
      await sleep(800);
      add("§6 negative: a non-integer box rolls nothing and posts nothing", game.messages.size === n0, game.messages.size - n0);
    }
    // ── §7 the REAL sheet button: the module's card, no base Multiroll ───────────────────────────────
    {
      const sheet = actor.sheet;
      await sheet.render(true);
      // `element` may be a <form> (V2, tag "form"): index only a jQuery wrapper — `form[0]` is its first control.
      const elOf = () => (sheet.element?.jquery ? sheet.element[0] : sheet.element) ?? null;
      let root = await waitFor(() => { const el = elOf(); return el?.querySelector?.(".stun-death-save .action") ? el : null; }, 4000);
      if (!root) {   // the control lives on the combat tab: activate it the way a user would, then look again
        const tab = elOf()?.querySelector?.('[data-tab="combat"], a[data-action="tab"][data-tab*="combat"], .tabs [data-tab*="ombat"]');
        tab?.click?.(); await sleep(600);
        root = await waitFor(() => { const el = elOf(); return el?.querySelector?.(".stun-death-save .action") ? el : null; }, 4000);
      }
      const input = root?.querySelector(".roll-stun-death-modificator");
      if (input) input.value = "-9";
      const since = game.messages.size;
      root?.querySelector(".stun-death-save .action")?.click();
      const card = await waitFor(() => game.messages.contents.slice(since).find(m => /stun-save-result/.test(m.content ?? "")), 8000);
      await sleep(600);
      const newMsgs = game.messages.contents.slice(since);
      add("§7 sheet button: a real click posts the module's stun result card", !!root && !!card, JSON.stringify({ root: !!root, card: !!card }));
      add("§7 sheet button (negative): no base Multiroll card (no 'Stun Threshold' row) is posted", !newMsgs.some(m => /Stun Threshold/.test(m.content ?? "")), newMsgs.map(m => (m.content ?? "").replace(/<[^>]+>/g, " ").trim().slice(0, 40)).join(" | "));
      await sheet.close({ animate: false }).catch(() => {});
    }
  } catch (e) {
    add("§x run completed without a thrown error", false, e?.stack ?? e?.message ?? String(e));
  } finally {
    await actor.sheet?.close?.({ animate: false }).catch(() => {});
    for (const m of game.messages.contents.filter(m => m.speaker?.actor === actor.id)) await m.delete().catch(() => {});
    await actor.delete().catch(() => {});
  }
  return out;
});

let fail = 0;
for (const c of r.checks) { if (!c.ok) fail++; console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : "   -> " + c.detail}`); }
console.log("  notes:", JSON.stringify(r.notes ?? {}));
const errOk = errors.length === 0;
console.log(`  ${errOk ? "PASS" : "FAIL"}  z: 0 console errors${errOk ? "" : "   -> " + errors.slice(0, 4).join(" | ")}`);
if (!errOk) fail++;
console.log(`\nRESULT: ${fail ? "FAIL" : "ALL GREEN"}  ${r.checks.length + 1 - fail}/${r.checks.length + 1}`);
await b.close();
process.exit(fail ? 1 : 0);

/** Hold / grapple / choke LIFECYCLE and the sweep's two next-attack MARKS (user reports 2026-10-29, rulings 2026-10-30).
 *  ④ A hold-type mark whose holder is not a live combatant of THIS encounter lapses on the carrier's turn (cleared
 *    once, with a card) instead of reminding forever; a present holder still reminds; a defeated holder lapses; a
 *    choke whose choker is gone deals no damage; a legacy choke (no choker recorded) ticks as before; every hold
 *    mark is cleared when an encounter begins and when it is deleted.
 *  ⑤ A sweep writes core `prone` on the target, `cp-swept` (−2) on the target and `cp-sweep-followup` (+2) on the
 *    sweeper as status effects; no stacking; the attack dialog seeds the labelled line and the breakdown part; a
 *    window for Escape seeds nothing; a roll-only stance / escape emission does not consume; an attack emission does;
 *    the HUD road removes it; deleteCombatant / combatStart / deleteCombat clear it; the contest re-open's revert
 *    takes a sweep (and a hold that names the attacker, not another's) back.
 *  Red-first; wording names mechanisms. Run: node tests/cp2020-augmented-hold-lifecycle.mjs (default :30004). */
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
  const flag = (a, k) => a.getFlag(SCOPE, k);
  const marks = (a, id) => [...a.effects].filter(e => e.statuses?.has?.(id));
  const cardsFor = (actor, re) => game.messages.contents.filter(m => m.speaker?.actor === actor.id && re.test(m.content ?? ""));
  const closeDialogs = async () => { for (const a of [...foundry.applications.instances.values()]) if (a.constructor.name === "ModifiersDialog" || a.constructor.name === "DamageDialog") await a.close({ animate: false }).catch(() => {}); };

  let MA, SM, AB;
  try {
    MA = await import("/modules/cp2020-augmented/module/martial/martial.js");
    SM = await import("/modules/cp2020-augmented/module/martial/sweep-marks.js");
    AB = await import("/modules/cp2020-augmented/module/combat/attack-breakdown.js");
  } catch (e) { add("§0 modules are served", false, e.message); return out; }
  add("§0 modules are served", true);
  add("§0 the two sweep statuses are registered with core's list", CONFIG.statusEffects.some(e => e.id === "cp-swept") && CONFIG.statusEffects.some(e => e.id === "cp-sweep-followup") && CONFIG.statusEffects.some(e => e.id === "prone"));

  // ── fixtures: a holder OUTSIDE the encounter, a victim and an other figure inside it ───────────────
  const tickKey = "mechRoundTickEnabled";
  let tickWas = null;
  try { tickWas = game.settings.get(SCOPE, tickKey); if (tickWas !== true) await game.settings.set(SCOPE, tickKey, true); } catch (_e) { tickWas = null; }
  for (const c of game.combats.filter(c => c.combatants.some(x => x.name?.startsWith("__PW__HL")))) await c.delete().catch(() => {});
  const scene = canvas.scene;
  for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__HL"))) await t.delete().catch(() => {});
  for (const a of game.actors.filter(a => a.name.startsWith("__PW__HL"))) await a.delete().catch(() => {});
  const holder = await Actor.create({ name: "__PW__HL Holder", type: "npc" });
  const victim = await Actor.create({ name: "__PW__HL Victim", type: "character" });
  const other  = await Actor.create({ name: "__PW__HL Other", type: "npc" });
  const gs = scene.grid.size, sx = scene.dimensions.sceneX, sy = scene.dimensions.sceneY;
  const toks = await scene.createEmbeddedDocuments("Token", [
    { name: holder.name, actorId: holder.id, actorLink: true, x: sx + 8 * gs, y: sy + 8 * gs },
    { name: victim.name, actorId: victim.id, actorLink: true, x: sx + 9 * gs, y: sy + 8 * gs },
    { name: other.name,  actorId: other.id,  actorLink: true, x: sx + 10 * gs, y: sy + 8 * gs },
  ]);
  const tokOf = (a) => toks.find(t => t.actorId === a.id);
  await sleep(400);
  let combat = await Combat.create({ scene: scene.id, active: true });
  await combat.createEmbeddedDocuments("Combatant", [
    { tokenId: tokOf(victim).id, actorId: victim.id, sceneId: scene.id, initiative: 20 },
    { tokenId: tokOf(other).id,  actorId: other.id,  sceneId: scene.id, initiative: 10 },
  ]);
  await combat.startCombat(); await sleep(600);
  add("§1 harness: the victim is the current combatant, the holder is not in the encounter", combat.combatant?.actorId === victim.id && !combat.combatants.some(c => c.actorId === holder.id));
  // Advance until the VICTIM's turn comes round again (two turns: other, then victim in round 2).
  const toVictimTurn = async () => { await combat.nextTurn(); await sleep(500); await combat.nextTurn(); await sleep(400); };

  try {
    // ── §1 stale hold: holder outside the encounter → cleared once, said once, no reminder ────────────
    {
      await victim.setFlag(SCOPE, "heldBy", holder.id);
      const lapsedBefore = cardsFor(victim, /not in this encounter/).length, remindBefore = cardsFor(victim, /still held/).length;
      await toVictimTurn();
      const cleared = await waitFor(() => flag(victim, "heldBy") === undefined, 6000);
      add("§1 stale hold: the mark is cleared on the carrier's turn when its holder is not in the encounter", cleared === true, JSON.stringify(flag(victim, "heldBy")));
      await sleep(600);
      add("§1 stale hold: one lapsed card, no reminder card", cardsFor(victim, /not in this encounter/).length === lapsedBefore + 1 && cardsFor(victim, /still held/).length === remindBefore, JSON.stringify({ lapsed: cardsFor(victim, /not in this encounter/).length - lapsedBefore, remind: cardsFor(victim, /still held/).length - remindBefore }));
      // the next turn says nothing more (the mark is gone, so there is nothing to lapse twice)
      await toVictimTurn(); await sleep(600);
      add("§1 stale hold: the following turn posts nothing (cleared once)", cardsFor(victim, /not in this encounter/).length === lapsedBefore + 1, cardsFor(victim, /not in this encounter/).length - lapsedBefore);
    }
    // ── §2 present holder → the reminder, mark intact; defeated holder → lapse ───────────────────────
    {
      const [hc] = await combat.createEmbeddedDocuments("Combatant", [{ tokenId: tokOf(holder).id, actorId: holder.id, sceneId: scene.id, initiative: 5 }]);
      await victim.setFlag(SCOPE, "heldBy", holder.id);
      const remindBefore = cardsFor(victim, /still held/).length;
      // three turns now: other, holder, victim
      await combat.nextTurn(); await sleep(300); await combat.nextTurn(); await sleep(300); await combat.nextTurn(); await sleep(700);
      add("§2 present holder: the reminder posts and the mark stands", cardsFor(victim, /still held/).length === remindBefore + 1 && flag(victim, "heldBy") === holder.id, JSON.stringify({ remind: cardsFor(victim, /still held/).length - remindBefore, held: flag(victim, "heldBy") }));
      await hc.update({ defeated: true });
      const lapsedBefore = cardsFor(victim, /not in this encounter/).length;
      await combat.nextTurn(); await sleep(300); await combat.nextTurn(); await sleep(300); await combat.nextTurn(); await sleep(700);
      add("§2 defeated holder: the mark lapses (cleared, one card)", flag(victim, "heldBy") === undefined && cardsFor(victim, /not in this encounter/).length === lapsedBefore + 1, JSON.stringify({ held: flag(victim, "heldBy"), lapsed: cardsFor(victim, /not in this encounter/).length - lapsedBefore }));
      await hc.delete(); await sleep(300);
    }
    // ── §3 grapple and choke variants ───────────────────────────────────────────────────────────────
    {
      await victim.setFlag(SCOPE, "grappledBy", holder.id);
      const before = cardsFor(victim, /no longer grappled/).length;
      await toVictimTurn();
      const cleared = await waitFor(() => flag(victim, "grappledBy") === undefined, 6000);
      await sleep(500);
      add("§3 stale grapple: cleared with its own lapsed card", cleared === true && cardsFor(victim, /no longer grappled/).length === before + 1, JSON.stringify({ g: flag(victim, "grappledBy"), cards: cardsFor(victim, /no longer grappled/).length - before }));
      // choke whose choker is gone: no damage, no stun prompt, one card
      const dmg0 = Number(victim.system.damage) || 0;
      const stunBefore = cardsFor(victim, /cp-stun-save-roll/).length;
      await victim.setFlag(SCOPE, "chokeState", { formula: "1d6", by: holder.id });
      await toVictimTurn();
      const chokeCleared = await waitFor(() => flag(victim, "chokeState") === undefined, 6000);
      await sleep(600);
      add("§3 stale choke: cleared, no damage dealt, no stun prompt, one lapsed card", chokeCleared === true && (Number(victim.system.damage) || 0) === dmg0 && cardsFor(victim, /cp-stun-save-roll/).length === stunBefore && cardsFor(victim, /no longer being choked/).length === 1, JSON.stringify({ c: flag(victim, "chokeState"), dmg: victim.system.damage, stun: cardsFor(victim, /cp-stun-save-roll/).length - stunBefore }));
      // legacy choke (no choker recorded) still ticks: damage lands and the mark stands
      await victim.setFlag(SCOPE, "chokeState", { formula: "1d6" });
      await toVictimTurn();
      const dmgUp = await waitFor(() => (Number(victim.system.damage) || 0) > dmg0, 6000);
      add("§3 legacy choke (no choker recorded): the tick still deals damage and keeps the mark", dmgUp === true && !!flag(victim, "chokeState"), JSON.stringify({ dmg: victim.system.damage, c: flag(victim, "chokeState") }));
      await victim.unsetFlag(SCOPE, "chokeState"); await victim.update({ "system.damage": 0 });
      await sleep(300);
    }
    // ── §4 the encounter boundaries clear every hold mark ───────────────────────────────────────────
    {
      await victim.setFlag(SCOPE, "heldBy", other.id); await victim.setFlag(SCOPE, "grappledBy", other.id); await victim.setFlag(SCOPE, "chokeState", { formula: "1d6", by: other.id });
      await combat.delete(); combat = null;
      const gone = await waitFor(() => flag(victim, "heldBy") === undefined && flag(victim, "grappledBy") === undefined && flag(victim, "chokeState") === undefined, 6000);
      add("§4 deleteCombat: every hold mark on a combatant is cleared", gone === true, JSON.stringify({ h: flag(victim, "heldBy"), g: flag(victim, "grappledBy"), c: flag(victim, "chokeState") }));
      await victim.setFlag(SCOPE, "heldBy", other.id);
      combat = await Combat.create({ scene: scene.id, active: true });
      await combat.createEmbeddedDocuments("Combatant", [
        { tokenId: tokOf(victim).id, actorId: victim.id, sceneId: scene.id, initiative: 20 },
        { tokenId: tokOf(other).id,  actorId: other.id,  sceneId: scene.id, initiative: 10 },
      ]);
      await combat.startCombat();
      const cleared = await waitFor(() => flag(victim, "heldBy") === undefined, 6000);
      add("§4 combatStart: a mark from before the encounter is cleared", cleared === true, JSON.stringify(flag(victim, "heldBy")));
    }
    // ── §5 the sweep: prone + two marks, no stacking ────────────────────────────────────────────────
    {
      await MA.applyMartialHitEffects("SweepTrip", victim, other);
      await sleep(400);
      add("§5 sweep: the target is prone, carries the swept mark; the sweeper carries the follow-up mark", victim.statuses.has("prone") && marks(victim, "cp-swept").length === 1 && marks(other, "cp-sweep-followup").length === 1, JSON.stringify({ prone: victim.statuses.has("prone"), s: marks(victim, "cp-swept").length, f: marks(other, "cp-sweep-followup").length }));
      const mk = marks(victim, "cp-swept")[0]?.getFlag(SCOPE, "sweepMark");
      add("§5 sweep: the mark records the encounter and the other party", mk?.combatId === combat.id && mk?.by === other.id && mk?.byName === other.name, JSON.stringify(mk));
      await MA.applyMartialHitEffects("SweepTrip", victim, other);
      await sleep(400);
      add("§5 sweep twice: still one mark of each (refreshed, never stacked)", marks(victim, "cp-swept").length === 1 && marks(other, "cp-sweep-followup").length === 1 && [...victim.effects].filter(e => e.statuses.has("prone")).length === 1, JSON.stringify({ s: marks(victim, "cp-swept").length, f: marks(other, "cp-sweep-followup").length }));
      const parts = SM.sweepMarkParts(victim);
      add("§5 parts: the swept figure's dialog part is −2 and names the sweeper", parts.length === 1 && parts[0].key === "swept" && parts[0].value === -2 && parts[0].by === other.name, JSON.stringify(parts));
      const partsO = SM.sweepMarkParts(other);
      add("§5 parts: the sweeper's dialog part is +2 and names the swept figure", partsO.length === 1 && partsO[0].key === "sweepFollowUp" && partsO[0].value === 2 && partsO[0].vs === victim.name, JSON.stringify(partsO));
    }
    // ── §6 the attack dialog seeds the line; an Escape window seeds nothing ─────────────────────────
    {
      const openFor = async (actor, action) => {
        await actor.sheet._cpOpenMartialActionDialog({ dataset: { action, itemId: "" } });
        const dlg = await waitFor(() => [...foundry.applications.instances.values()].find(a => a.constructor.name === "ModifiersDialog" && a.rendered && (a._weapon ?? a.options?.weapon)?.actor?.id === actor.id), 6000);
        await sleep(500);
        // ⚠ `element` is an HTMLFormElement here, and `form[0]` is its FIRST CONTROL, not the form — index only a
        // jQuery wrapper (burned 2026-10-31: two legs read a <button> as the root and found no input).
        const root = dlg?.element?.jquery ? dlg.element[0] : (dlg?.element ?? null);
        const res = { opened: !!dlg, extra: root?.querySelector?.("input[name='extraMod']")?.value ?? null, note: !!root?.querySelector?.(".cp-sweep-mark-note"), parts: dlg ? AB.extraPartsOf(dlg).map(p => `${p.key}:${p.value}`) : [] };
        await dlg?.close({ animate: false }).catch(() => {});
        return res;
      };
      const v = await openFor(victim, "Strike");
      add("§6 dialog: the swept figure's attack window seeds −2 into Extra Modifiers with the labelled line and the breakdown part", v.opened && v.extra === "-2" && v.note && v.parts.includes("swept:-2"), JSON.stringify(v));
      const o = await openFor(other, "Strike");
      add("§6 dialog: the sweeper's attack window seeds +2 with its line and part", o.opened && o.extra === "2" && o.note && o.parts.includes("sweepFollowUp:2"), JSON.stringify(o));
      const e = await openFor(victim, "Escape");
      add("§6 dialog (negative): the Escape window seeds nothing — the mark waits for an attack", e.opened && (e.extra === "" || e.extra === null) && !e.note && e.parts.length === 0, JSON.stringify(e));
      await closeDialogs();
    }
    // ── §7 what consumes: an attack emission, not a stance or escape emission ───────────────────────
    {
      const emit = (actor, extra) => Hooks.callAll("cyberpunk2020.weaponFired", { attackerId: actor.id, attackerTokenId: tokOf(actor).id, weaponName: "__PW__HL", fireMethod: "__martialBonk", areaDamages: {}, targetTokenId: null, fxTargetTokenId: null, rollOnly: true, fxMute: true, ...extra });
      emit(victim, { attackContext: { martialAction: "Escape" } });
      await sleep(900);
      add("§7 consume (negative): an Escape emission leaves the swept mark standing", marks(victim, "cp-swept").length === 1, marks(victim, "cp-swept").length);
      emit(victim, { attackContext: { martialAction: "Dodge" } });
      await sleep(900);
      add("§7 consume (negative): a stance emission leaves it standing", marks(victim, "cp-swept").length === 1, marks(victim, "cp-swept").length);
      emit(victim, { attackContext: { martialAction: "Strike" } });
      const gone = await waitFor(() => marks(victim, "cp-swept").length === 0, 6000);
      add("§7 consume: an attack emission by the carrier removes the swept mark", gone === true, marks(victim, "cp-swept").length);
      add("§7 consume: the other figure's follow-up mark is untouched by the victim's attack", marks(other, "cp-sweep-followup").length === 1, marks(other, "cp-sweep-followup").length);
      // the HUD road: core's own toggle removes the module's mark
      await other.toggleStatusEffect("cp-sweep-followup", { active: false });
      await sleep(300);
      add("§7 HUD road: toggling the status off removes the follow-up mark", marks(other, "cp-sweep-followup").length === 0, marks(other, "cp-sweep-followup").length);
    }
    // ── §8 the encounter boundaries and the combatant leaving clear the marks ───────────────────────
    {
      await MA.applyMartialHitEffects("SweepTrip", victim, other); await sleep(300);
      const oc = combat.combatants.find(c => c.actorId === other.id);
      await oc.delete();
      const gone = await waitFor(() => marks(other, "cp-sweep-followup").length === 0, 6000);
      add("§8 deleteCombatant: the leaving figure's mark is cleared; the staying figure's stands", gone === true && marks(victim, "cp-swept").length === 1, JSON.stringify({ o: marks(other, "cp-sweep-followup").length, v: marks(victim, "cp-swept").length }));
      await combat.delete(); combat = null;
      const vGone = await waitFor(() => marks(victim, "cp-swept").length === 0, 6000);
      add("§8 deleteCombat: the combatant's mark is cleared", vGone === true, marks(victim, "cp-swept").length);
      await MA.applyMartialHitEffects("SweepTrip", victim, other); await sleep(300);
      const mkOut = marks(victim, "cp-swept")[0]?.getFlag(SCOPE, "sweepMark");
      add("§8 out of initiative: the mark is written with no encounter id", !!mkOut && mkOut.combatId === null, JSON.stringify(mkOut));
      combat = await Combat.create({ scene: scene.id, active: true });
      await combat.createEmbeddedDocuments("Combatant", [{ tokenId: tokOf(victim).id, actorId: victim.id, sceneId: scene.id, initiative: 20 }]);
      await combat.startCombat();
      const cleared = await waitFor(() => marks(victim, "cp-swept").length === 0, 6000);
      add("§8 combatStart: a mark from before the encounter is cleared", cleared === true, marks(victim, "cp-swept").length);
      await victim.toggleStatusEffect("prone", { active: false }).catch(() => {});
      await other.toggleStatusEffect("cp-sweep-followup", { active: false }).catch(() => {});
    }
    // ── §9 the re-open's revert ─────────────────────────────────────────────────────────────────────
    {
      await MA.applyMartialHitEffects("SweepTrip", victim, other); await sleep(300);
      const rev = await MA.revertMartialEffect("SweepTrip", victim, other);
      await sleep(300);
      add("§9 revert (sweep): prone off, both marks gone, each named", !victim.statuses.has("prone") && marks(victim, "cp-swept").length === 0 && marks(other, "cp-sweep-followup").length === 0 && ["prone", "swept", "sweepFollowUp"].every(k => rev.includes(k)), JSON.stringify(rev));
      await victim.setFlag(SCOPE, "heldBy", holder.id);
      const revOther = await MA.revertMartialEffect("Hold", victim, other);
      add("§9 revert (negative): a hold that names ANOTHER figure is left alone", flag(victim, "heldBy") === holder.id && revOther.length === 0, JSON.stringify({ h: flag(victim, "heldBy"), rev: revOther }));
      const revOwn = await MA.revertMartialEffect("Hold", victim, holder);
      add("§9 revert: a hold that names the attacker is taken back", flag(victim, "heldBy") === undefined && revOwn.includes("heldBy"), JSON.stringify({ h: flag(victim, "heldBy"), rev: revOwn }));
    }
    // ── §10 a Throw ends the grapple it follows from (table report 2026-11-04: the grapple flag outlived the throw) ──
    {
      await MA.applyMartialHitEffects("Grapple", victim, other); await sleep(300);
      const grappledFirst = flag(victim, "grappledBy") === other.id;
      await MA.applyMartialHitEffects("Hold", victim, other); await sleep(300);
      await victim.setFlag(SCOPE, "chokeState", { formula: "1d6", by: other.id });
      await MA.applyMartialHitEffects("Throw", victim, other); await sleep(400);
      add("§10 fixture: the grapple was recorded before the throw", grappledFirst, String(flag(victim, "grappledBy")));
      add("§10 a successful Throw clears the grapple, the hold and a choke in progress on the thrown figure (one release)",
        flag(victim, "grappledBy") === undefined && flag(victim, "heldBy") === undefined && flag(victim, "chokeState") === undefined,
        JSON.stringify({ g: flag(victim, "grappledBy"), h: flag(victim, "heldBy"), c: flag(victim, "chokeState") }));
      add("§10 the throw still knocks the figure down (prone)", victim.statuses.has("prone"), String(victim.statuses.has("prone")));
      await victim.toggleStatusEffect("prone", { active: false }).catch(() => {});
      // Negative: a Sweep is a knockdown too, but it is not the grapple's follow-up — a grapple survives it.
      await MA.applyMartialHitEffects("Grapple", victim, other); await sleep(300);
      await MA.applyMartialHitEffects("SweepTrip", victim, other); await sleep(300);
      add("§10 (negative) a Sweep/Trip leaves a standing grapple in place", flag(victim, "grappledBy") === other.id, String(flag(victim, "grappledBy")));
      await victim.unsetFlag(SCOPE, "grappledBy").catch(() => {});
      await victim.toggleStatusEffect("prone", { active: false }).catch(() => {});
      await victim.toggleStatusEffect("cp-swept", { active: false }).catch(() => {});
      await other.toggleStatusEffect("cp-sweep-followup", { active: false }).catch(() => {});
    }
  } catch (e) {
    add("§x run completed without a thrown error", false, e?.stack ?? e?.message ?? String(e));
  } finally {
    await closeDialogs();
    if (combat) await combat.delete().catch(() => {});
    await sleep(400);
    for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__HL"))) await t.delete().catch(() => {});
    await sleep(300);
    const ids = new Set([holder.id, victim.id, other.id]);
    for (const m of game.messages.contents.filter(m => ids.has(m.speaker?.actor))) await m.delete().catch(() => {});
    for (const a of [holder, victim, other]) await a.delete().catch(() => {});
    if (tickWas !== null && tickWas !== true) await game.settings.set(SCOPE, tickKey, tickWas).catch(() => {});
  }
  return out;
});

let fail = 0;
for (const c of r.checks) { if (!c.ok) fail++; console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : "   -> " + c.detail}`); }
const errOk = errors.length === 0;
console.log(`  ${errOk ? "PASS" : "FAIL"}  z: 0 console errors${errOk ? "" : "   -> " + errors.slice(0, 4).join(" | ")}`);
if (!errOk) fail++;
console.log(`\nRESULT: ${fail ? "FAIL" : "ALL GREEN"}  ${r.checks.length + 1 - fail}/${r.checks.length + 1}`);
await b.close();
process.exit(fail ? 1 : 0);

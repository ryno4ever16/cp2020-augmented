/**
 * sweep-marks.js  —  module/martial/sweep-marks.js
 *
 * THE SWEEP'S TWO NUMBERS — CP2020 p.111, the Martial Arts moves: "Sweep/Trip: Knock opponent to ground. He is -2
 * to his next attack; you gain +2 to your next attack."
 *
 * Reported from the table 2026-10-29 ("next attack -2 for sweep not being used"): the hint said it and nothing
 * applied it. The two numbers are now MARKS on the two figures — module status effects, the way the Stench Bomb's
 * "must leave the area" is one (save-rolls.js MODULE_STATUS_EFFECTS) — so each shows on its token and in the
 * effects list, and the referee clears one from the token HUD like any other condition. The user's questions of
 * 2026-10-30 fixed the lifecycle, and it is all here:
 *
 *   WHAT CONSUMES A MARK — the carrier's next ATTACK, and only an attack: the `weaponFired` seam, which the base's
 *   fire modes and its two melee resolvers raise and nothing else does. A skill or stat roll, a save, a move and the
 *   contest's defense roll never see it. The roll-only martial cards for the stances (Dodge, Block/Parry, the
 *   all-out pair) and for Escape are not attacks and leave it standing. Dual Wield and a multi-target burst are one
 *   trigger pull: the first card consumes, the rest find nothing.
 *
 *   WHERE IT IS APPLIED — the attack dialog seeds the value into Extra Modifiers as a LABELLED, editable line (the
 *   multi-action penalty's idiom, damage-hooks.js), and the card's Attack hover names the row (attack-breakdown.js
 *   setExtraPart). The book says simply "next attack", not "against the swept target", so the follow-up applies to
 *   whatever the sweeper attacks next; its line names who was swept, so a referee reading it otherwise zeroes it.
 *
 *   WHEN IT ENDS — consumed (above); the encounter is deleted; a new encounter begins (a mark never crosses into
 *   another fight: the book names no clock, and this knockdown rule lives inside one fight's rounds); the carrier
 *   leaves the encounter; the referee clears it from the HUD. Out of initiative the mark is written with no
 *   encounter id and lives until one of those.
 *
 *   NO STACKING — a second sweep refreshes the one mark. −2 and +2 on one figure are two marks and two rows.
 */
import { localize, localizeParam, firingActorOf } from "../utils.js";
import { setExtraPart } from "../combat/attack-breakdown.js";
import { isPrimaryGMSession } from "../gm-session-primary.js";
import { martialActions } from "../lookups.js";

const SCOPE = "cp2020-augmented";
export const SWEPT_STATUS = "cp-swept";
export const FOLLOWUP_STATUS = "cp-sweep-followup";
export const SWEPT_MOD = -2;
export const FOLLOWUP_MOD = 2;
const MARK_FLAG = "sweepMark";

/** The two statuses, registered with the module's others (save-rolls.js registerModuleStatusEffects). */
export const SWEEP_STATUS_EFFECTS = Object.freeze([
  { id: SWEPT_STATUS,    name: "CYBERPUNK.StatusSwept",        img: "icons/svg/falling.svg" },
  { id: FOLLOWUP_STATUS, name: "CYBERPUNK.StatusSweepFollowUp", img: "icons/svg/upgrade.svg" },
]);

/** The martial actions whose roll is not an attack: the stances and the escape roll. */
export const NON_ATTACK_ACTIONS = new Set([
  martialActions.dodge, martialActions.blockParry, martialActions.allOutDodge, martialActions.allOutParry, martialActions.escape,
].filter(Boolean));

/** PURE. Does this seam payload describe an ATTACK by its firing figure? */
export function payloadIsAttack(payload) {
  if (!payload?.fireMethod) return false;
  return !NON_ATTACK_ACTIONS.has(String(payload?.attackContext?.martialAction ?? ""));
}

const _marksOf = (actor, statusId) => [...(actor?.effects ?? [])].filter(e => e.statuses?.has?.(statusId));

/** The parts the attack dialog seeds for this figure, swept first. Each names the other party for its line. */
export function sweepMarkParts(actor) {
  const parts = [];
  const swept = _marksOf(actor, SWEPT_STATUS)[0];
  if (swept) parts.push({ key: "swept", value: SWEPT_MOD, label: localize("AttackBreakdownSwept"), by: swept.getFlag?.(SCOPE, MARK_FLAG)?.byName ?? "" });
  const follow = _marksOf(actor, FOLLOWUP_STATUS)[0];
  if (follow) parts.push({ key: "sweepFollowUp", value: FOLLOWUP_MOD, label: localize("AttackBreakdownSweepFollowUp"), vs: follow.getFlag?.(SCOPE, MARK_FLAG)?.vsName ?? "" });
  return parts;
}

async function _setMark(actor, statusId, mark) {
  if (!actor?.effects) return false;
  const existing = _marksOf(actor, statusId);
  if (existing.length) {   // refresh, never stack
    await existing[0].update({ [`flags.${SCOPE}.${MARK_FLAG}`]: mark }).catch(() => {});
    return true;
  }
  // Core's own status → effect road (what the token HUD takes), with the mark's facts on the effect's flags.
  const effect = await ActiveEffect.implementation.fromStatusEffect(statusId, { parent: actor });
  effect.updateSource({ flags: { [SCOPE]: { [MARK_FLAG]: mark } } });
  await ActiveEffect.implementation.create(effect.toObject(), { parent: actor, keepId: true });
  return true;
}

/** A sweep landed: the swept figure takes −2, the sweeper +2 — each to its own next attack. */
export async function applySweepMarks(targetActor, attackerActor) {
  const combatId = game.combat?.started ? game.combat.id : null;
  await _setMark(targetActor, SWEPT_STATUS, { combatId, by: attackerActor?.id ?? null, byName: attackerActor?.name ?? "" });
  if (attackerActor) await _setMark(attackerActor, FOLLOWUP_STATUS, { combatId, vs: targetActor?.id ?? null, vsName: targetActor?.name ?? "" });
}

/** Remove this figure's marks (both by default). Returns how many effects went. */
export async function clearSweepMarks(actor, statuses = [SWEPT_STATUS, FOLLOWUP_STATUS]) {
  if (!actor?.effects) return 0;
  const ids = [...actor.effects].filter(e => statuses.some(s => e.statuses?.has?.(s))).map(e => e.id);
  if (ids.length) await actor.deleteEmbeddedDocuments("ActiveEffect", ids).catch(() => {});
  return ids.length;
}

async function _clearForCombatants(combat) {
  for (const c of [...(combat?.combatants ?? [])]) if (c.actor) await clearSweepMarks(c.actor);
}

export function registerSweepMarks() {
  // CONSUMED by the carrier's next attack. The seam is raised on the client that resolved the shot, which owns
  // the figure (its player, or the referee), so the delete is that client's own to make.
  Hooks.on("cyberpunk2020.weaponFired", (payload) => {
    if (!payloadIsAttack(payload)) return;
    const actor = firingActorOf(payload);
    if (!actor) return;
    clearSweepMarks(actor).catch(() => {});
  });
  // The encounter boundaries, on the primary GM session (one writer, like every combat-boundary write).
  Hooks.on("combatStart",     async (combat)    => { if (isPrimaryGMSession()) await _clearForCombatants(combat); });
  Hooks.on("deleteCombat",    async (combat)    => { if (isPrimaryGMSession()) await _clearForCombatants(combat); });
  Hooks.on("deleteCombatant", async (combatant) => { if (isPrimaryGMSession() && combatant?.actor) await clearSweepMarks(combatant.actor); });
  _hookDialogPrefill();
}

/** The attack dialog: the marks seed Extra Modifiers as labelled lines (the multi-action penalty's idiom). */
function _hookDialogPrefill() {
  Hooks.on("renderModifiersDialog", async (app, html) => {
    const weapon = app._weapon ?? app.options?.weapon;
    const actor  = weapon?.actor;
    if (!actor) return;
    // The sheet names the martial action it opened the window for (actor-sheet.js `action`); a window for a roll
    // that is not an attack (Escape) seeds nothing — the mark waits for the attack.
    if (NON_ATTACK_ACTIONS.has(String(app.options?.action ?? ""))) return;
    const root = html instanceof jQuery ? html[0] : (Array.isArray(html) ? html[0] : html);
    if (!root?.querySelector || root.querySelector(".cp-sweep-mark-note")) return;   // second render pass: the line is the receipt
    const input = root.querySelector("input[name='extraMod']");
    if (!input) return;
    const parts = sweepMarkParts(actor);
    if (!parts.length) return;
    const total = parts.reduce((s, p) => s + p.value, 0);
    const foundEmpty = String(input.value ?? "").trim() === "";
    const next = (Number(input.value) || 0) + total;
    input.value = (next === 0 && foundEmpty) ? "" : String(next);
    for (const p of parts) setExtraPart(app, p.key, p.label, p.value);
    const notes = parts.map(p => p.key === "swept"
      ? localizeParam("SweepMarkDialogNoteSwept",    { name: actor.name, by: p.by || localize("Attacker"), mod: Math.abs(p.value) })
      : localizeParam("SweepMarkDialogNoteFollowUp", { name: actor.name, vs: p.vs, mod: p.value }));
    const render = foundry?.applications?.handlebars?.renderTemplate ?? renderTemplate;
    const holder = document.createElement("div");
    holder.innerHTML = await render("modules/cp2020-augmented/templates/dialog/declared-defense-note.hbs", { notes });
    const node = holder.firstElementChild;
    if (!node) return;
    // The shared note template carries the declared-defence hook's own marker classes; re-tag to this line's, so
    // neither hook mistakes the other's line for its receipt (the multi-action hook takes the same step).
    node.classList.replace("cp-declared-defense", "cp-sweep-mark-note");
    node.querySelectorAll(".cp-declared-defense-note").forEach(p => p.classList.replace("cp-declared-defense-note", "cp-sweep-mark-note-line"));
    // Directly above the confirm row, the last thing read before the roll goes out (the other two notes' anchor).
    const buttonRow = root.querySelector("button[type='submit']")?.closest(".flexrow") ?? null;
    if (buttonRow) buttonRow.before(node);
    else (root.querySelector(".weapon-modifiers") ?? root).append(node);
  });
}

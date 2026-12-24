/**
 * stun-weapons.js  —  module/combat/stun-weapons.js
 *
 * A weapon whose printed damage is the word STUN — tasers, shock gloves, stundart pistols, the beanbag gun —
 * deals no hit-point damage: a hit asks the target for a save (or a check) instead. Until 2026-12-23 every one of
 * them was unusable: the fire guard declined "Stun -3" and its kin as "not a dice formula", and a bare "Stun" fired
 * as a zero-damage shot that asked nothing. Nine such weapons ship (the base exotics pack's Militech Electronics
 * Taser and eight in the module's supplement-exotics pack).
 *
 * WHAT THE BOOKS PRINT (text layers; memory reference-stun-weapons-raw, 2026-12-23):
 *   · Core p.107 — "Tasers require the victim to make a save against stun (see Saves, pg. 104). The save number
 *     is reduced by -2 for every successive shot in a three-turn time period."
 *   · Deep Space p.59 — Dynatech Hand Taser: "must be touched to bare skin … Stun Save at -2, or be stunned
 *     unconscious for 1D10 minutes. If the save is made, REF & COOL are still halved for 1D10 minutes."
 *     Mitsubishi Taser: "The darts will penetrate up to 5SP of soft armor … Stun Save at -1 or be stunned for 2D6
 *     minutes. Should the save be made, REF & COOL are still halved for 1D6+1 minutes."
 *   · Chromebook 2 p.45 — Taser II: "Target must make a Stun Save with an additional -1 … See taser rules in CP2020."
 *   · Chromebook 1 p.49 — Stundart Pistol: "(-1 to Stun Save) … penetration of soft armor up to 5SP is possible.
 *     Incapacitation is instantaneous and lasts up to one hour." Black-Zap Glove: "effects equal to a taser".
 *   · Chromebook 4 p.55 / p.61 — Shock Touch Gloves ("Stun damage on a successful Brawling Hit"), Stun Knuks
 *     ("Stun damage as per Black Zap gloves").
 *   · Solo of Fortune 2 p.36 — Beanbag Gun: "Any area hit that is not armored will be numbed unless a Very Difficult
 *     BOD check is made (Endurance skill applies)."
 *
 * WHAT THE ENGINE DOES ON A HIT (user-confirmed reading, 2026-12-23):
 *   1. No hit-point damage. The attack gesture's guard hands the base roll a rollable zero for the word
 *      (actor-sheet.js `_cpFireThroughDamageGuard`, as it already does for a word warhead), so the shot completes
 *      and its card, target and hit location exist like any other's.
 *   2. The hit is resolved HERE, at the target's own seat (the same hand-over the apply window uses), not in the
 *      apply window: a shock has no rows to apply.
 *   3. Armor: a weapon that prints a soft-armor cap (the darts) fails against hard armor at the location, or soft
 *      armor above its cap, and the card says so; a contact weapon prints its "bare skin" condition for the referee.
 *      A machine body takes no shock (docs/BODY-PLANS-SPEC.md R33).
 *   4. The stun save is asked at the weapon's printed modifier (0, −1, −2). Every successive taser hit on the same
 *      figure within three turns adds −2 (Core p.107) through the taser state the stundart round already keeps.
 *      The prompt prints the weapon's printed consequences — what a failed save means, what a made save still
 *      costs — as a note for the referee; a failed save applies the module's unconscious state as every stun save does.
 *   5. The Beanbag Gun is the check branch: an armored location takes no effect; an unarmored one asks a Very
 *      Difficult (25) Body check with Endurance applying, and a failure marks the figure Numbed.
 *
 * WHERE A WEAPON'S RULE LIVES. The printed damage word carries the modifier ("Stun -1"); the rest — the soft-armor
 * cap, the contact condition, the printed consequences, the check — is item data: `flags.cp2020-augmented.stun`
 * on the module's own pack records, or a corrections entry's `stun` for a base-pack record (read-time, like
 * `armorType`). A weapon with the word and no data gets the Core rule and nothing else.
 */
import { localize, localizeParam, resolveActorRef } from "../utils.js";
import { postStunSavePrompt, updateTaserState, postStatCheckPrompt, postSavePromptCard } from "./save-rolls.js";
import { spLocationKey } from "./DamageApplicator.js";
import { getArmorContributors, getArmorHardness } from "./armor-layers.js";
import { correctionFor, parseCompendiumSource } from "../data-corrections.js";
import { damageSeatUserId, actorRefOf } from "./damage-receipt.js";
import { isPrimaryGMSession } from "../gm-session-primary.js";
import { isMachinePlan } from "../body/structure.js";

const SCOPE = "cp2020-augmented";
const SOCKET = `module.${SCOPE}`;
const STUN_HIT_TYPE = "resolveStunHit";

/** Core p.107: the save number drops by 2 for every successive taser shot within three turns. */
export const TASER_SUCCESSIVE_PENALTY = -2;
/** The Numbed mark the beanbag's failed check raises (registered with the module's other statuses). */
export const NUMBED_STATUS_ID = "cp-numbed";

/**
 * PURE. The stun profile printed on a damage line, or null when the line is not the word.
 *   "Stun" → { saveMod: 0 } · "Stun -3" → { saveMod: -3 } · "Stun (.45 LVD)" → { saveMod: 0 } · "4D6" → null ·
 *   "Stunning Blow" → null (the word, not a prefix).
 */
export function stunWordOf(damage) {
  const m = String(damage ?? "").trim().match(/^stun\b(?:\s*[-−]\s*(\d+))?/i);
  if (!m) return null;
  return { saveMod: m[1] ? -Number(m[1]) : 0 };
}
export function isStunWeaponDamage(damage) { return !!stunWordOf(damage); }

/**
 * The rule a weapon ITEM carries: the printed word's modifier, completed by the record's declared data (its own
 * flag, else a corrections entry for a base-pack record). Null for a weapon that does not print the word.
 */
export function stunRuleOf(weapon) {
  const sys = weapon?._getWeaponSystem?.() ?? weapon?.system ?? {};
  const word = stunWordOf(sys.damage);
  if (!word) return null;
  const src = parseCompendiumSource(weapon?._stats?.compendiumSource ?? weapon?._source?._stats?.compendiumSource ?? weapon?.uuid);
  const declared = weapon?.flags?.[SCOPE]?.stun ?? (src ? correctionFor(src.packId, src.itemId)?.stun : null) ?? {};
  return normalizeStunRule({ ...declared, saveMod: declared.saveMod ?? word.saveMod, weaponName: weapon?.name ?? "" });
}

/** PURE. One shape for a rule wherever it was read from. */
export function normalizeStunRule(r) {
  if (!r) return null;
  const cap = Number(r.softSpCap);
  const check = r.check && typeof r.check === "object"
    ? { stat: String(r.check.stat || "bt"), dc: Number(r.check.dc) || 25, skill: String(r.check.skill || ""), unarmoredOnly: r.check.unarmoredOnly !== false }
    : null;
  return {
    saveMod: Math.min(0, Math.floor(Number(r.saveMod) || 0)),
    softSpCap: Number.isFinite(cap) && cap >= 0 ? cap : null,
    contact: r.contact === true,
    fail: String(r.fail ?? ""),
    made: String(r.made ?? ""),
    check,
    weaponName: String(r.weaponName ?? ""),
  };
}

/** The rule a fired PAYLOAD carries (the seam copies `stunRuleOf` onto it at the trigger pull); a payload from a
 *  build before that field falls back to the printed word it does carry. Null for a weapon without the word. */
export function stunRuleOfPayload(payload) {
  if (payload?.stun && typeof payload.stun === "object") return normalizeStunRule({ ...payload.stun, weaponName: payload.stun.weaponName || payload.weaponName || "" });
  const word = stunWordOf(payload?.weaponDamage);
  return word ? normalizeStunRule({ ...word, weaponName: payload?.weaponName ?? "" }) : null;
}

/** The soft and hard armor SP at a location, summed per hardness, from the same contributors the damage math folds. */
export function armorAtLocation(target, location) {
  const spKey = spLocationKey(location);
  const c = getArmorContributors(target, spKey);
  let soft = 0, hard = 0;
  for (const item of [...(c.cwItems ?? []), ...(c.orderedLayers ?? []), ...(c.unassigned ?? [])]) {
    const sp = (item.type === "cyberware")
      ? Number(item.system?.CyberWorkType?.Locations?.[spKey]) || 0
      : Number(item.system?.coverage?.[spKey]?.stoppingPower) || 0;
    if (!(sp > 0)) continue;
    let hardness = "";
    try { hardness = getArmorHardness(item); } catch (_e) { hardness = ""; }
    if (hardness === "hard") hard += sp; else soft += sp;
  }
  return { soft, hard, spKey };
}

/**
 * PURE. Does the armor at the location stop the charge? Only a weapon that prints a soft-armor cap is stopped by
 * armor at all; for it, any hard armor stops the darts (they are built to pass cloth), and soft armor above the
 * cap stops them. Returns null when the charge gets through, else { by: "hard"|"soft", sp }.
 */
export function chargeStoppedBy(rule, armor) {
  if (!rule || rule.softSpCap == null) return null;
  if ((armor?.hard ?? 0) > 0) return { by: "hard", sp: armor.hard };
  if ((armor?.soft ?? 0) > rule.softSpCap) return { by: "soft", sp: armor.soft };
  return null;
}

/** The first location the shot's own roll put the hit at, or Torso when the roll carried none. */
export function hitLocationOf(payload) {
  const keys = Object.keys(payload?.areaDamages ?? {});
  return keys[0] ?? "Torso";
}

function _tokenFor(payload, target) {
  const tok = payload?.targetTokenId ? canvas?.tokens?.get(payload.targetTokenId) : null;
  return tok?.actor === target ? tok : (canvas?.tokens?.placeables?.find(t => t.actor === target) ?? null);
}

/**
 * Resolve a stun weapon's HIT on this client (the target's seat). Posts the hit card, then the save or check the
 * book asks for. Never writes hit points.
 */
export async function resolveStunHit(payload, target) {
  const rule = stunRuleOfPayload(payload);
  if (!rule || !target) return null;
  const weapon = rule.weaponName || payload?.weaponName || localize("StunWeaponGeneric");
  const location = hitLocationOf(payload);
  const tok = _tokenFor(payload, target);
  const speaker = ChatMessage.getSpeaker({ actor: target });
  const locLabel = game.i18n.has(`CYBERPUNK.${location}`) ? localize(location) : location;

  // A machine body takes no shock (R33) — the card says so and nothing is asked.
  if (isMachinePlan(target)) {
    await postSavePromptCard({ body: localizeParam("StunHitMachine", { weapon, target: target.name }), speaker });
    return { outcome: "machine" };
  }

  const armor = armorAtLocation(target, location);

  // The beanbag's branch: a Body check, only on an unarmored location.
  if (rule.check) {
    if (rule.check.unarmoredOnly && (armor.soft + armor.hard) > 0) {
      await postSavePromptCard({ body: localizeParam("StunHitBeanbagArmored", { weapon, target: target.name, location: locLabel, sp: armor.soft + armor.hard }), speaker });
      return { outcome: "armored" };
    }
    await postSavePromptCard({ body: localizeParam("StunHitBeanbagLine", { weapon, target: target.name, location: locLabel }), speaker });
    await postStatCheckPrompt(target, tok, {
      stats: [rule.check.stat], dc: rule.check.dc, statusId: NUMBED_STATUS_ID, skill: rule.check.skill,
      titleKey: "BeanbagCheckTitle", bodyKey: "BeanbagCheckBody", failKey: "BeanbagFailConsequence",
    });
    return { outcome: "check" };
  }

  // The charge against the armor at the location.
  const stopped = chargeStoppedBy(rule, armor);
  if (stopped) {
    const key = stopped.by === "hard" ? "StunHitStoppedHard" : "StunHitStoppedSoft";
    await postSavePromptCard({ body: localizeParam(key, { weapon, target: target.name, location: locLabel, sp: stopped.sp, cap: rule.softSpCap }), speaker });
    return { outcome: "stopped", by: stopped.by };
  }
  const clause = rule.softSpCap != null && armor.soft > 0
    ? localizeParam("StunHitThroughSoft", { sp: armor.soft, cap: rule.softSpCap })
    : (rule.contact ? localize("StunHitContactNote") : "");
  await postSavePromptCard({ body: localizeParam("StunHitLine", { weapon, target: target.name, location: locLabel, clause }), speaker });

  // Core p.107: the successive-shot penalty rides the taser state the stun threshold already reads; the flag is
  // written BEFORE the prompt, which quotes the threshold. The weapon's own modifier rides the prompt itself.
  await updateTaserState(target, { stunSaveMod: TASER_SUCCESSIVE_PENALTY });
  const note = [rule.fail, rule.made].filter(Boolean).join(" ");
  await postStunSavePrompt(target, tok, { saveMod: rule.saveMod, eventLabel: weapon, note });
  return { outcome: "save", saveMod: rule.saveMod };
}

/**
 * Resolve the hit at the TARGET'S seat: locally when this client holds it (the target's player, or a referee for a
 * figure with no player seat), else handed over the socket exactly as the apply window is (damage-receipt.js).
 * @returns {"local"|"player"|"gm"}
 */
export async function resolveStunHitAtSeat(payload, target) {
  const seat = damageSeatUserId(target);
  const mine = seat ? seat === game.user?.id : !!game.user?.isGM;
  if (mine || (!seat && !game.users?.activeGM)) { await resolveStunHit(payload, target); return "local"; }
  game.socket.emit(SOCKET, { type: STUN_HIT_TYPE, forUserId: seat, payload, targetRef: actorRefOf(target, payload) });
  return seat ? "player" : "gm";
}

/** Wiring — the seat hand-over's receiving half, on the same channel the apply window uses. */
export function registerStunWeapons() {
  game.socket.on(SOCKET, async (data) => {
    if (data?.type !== STUN_HIT_TYPE) return;
    const mine = data.forUserId ? data.forUserId === game.user?.id : (game.user?.isGM && isPrimaryGMSession());
    if (!mine) return;
    const target = resolveActorRef(data.targetRef ?? {});
    if (!target) { console.warn(`${SCOPE} | resolveStunHit: target not found`, data.targetRef); return; }
    await resolveStunHit(data.payload, target);
  });
}

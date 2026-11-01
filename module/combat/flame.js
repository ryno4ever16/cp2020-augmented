/**
 * flame.js  —  module/combat/flame.js
 *
 * THE FLAMETHROWER'S OWN RULES — Core p.110 "Flamethrowers", p.99 Area Effect Table, p.91 the cyberweapon flamer,
 * Chromebook 1 the Kendachi Dragon. User rulings 2026-10-31, the whole set, so nothing here is invented:
 *
 *   IDENTITY. A flame attack is the WEAPON's attack type ("Flamethrow"), never the fuel. The F-253, the cyberlimb
 *   flamer and the Dragon are flame weapons whatever ammo item is loaded, and the fuel item's load fields — AP,
 *   hollow-point, whatever an old item carries — are IGNORED (flameProfileFields, applied at the seam). Napalm
 *   burns as napalm.
 *
 *   THE LADDER IS PER WEAPON, AND IT IS DATA: the weapon's own `overTime` fire row with a `ladder` — the F-253's
 *   "2D10 the 1st turn, 1D10 and 1D6 the following two turns" (p.110), the cyberlimb flamer's "2D6 the 1st rnd.,
 *   1D6/2 for 2 rnds." (p.91), the Dragon's "2D6 … 1st round, 1D6 to 1 area the second" (Chromebook 1). The first
 *   turn is the weapon's own damage roll; the ladder is the turns that follow (data-corrections.js for the two base
 *   items, the pack source for the Dragon).
 *
 *   IGNITION IS UNCONDITIONAL — "Anything caught in the sweep between the two points is ignited" (p.110): the burn
 *   follows a flame hit whether or not the splash got through armour (save-rolls.js applyDotFromPayload, `always`).
 *   Whether ARMOUR reduces the burning turns the book does not say; that is the one referee control
 *   (settings.js `flameBurnArmor`: "bypass", the default — the ruleset's one precedent, the API round's "Armor
 *   does not stop this" — or "armor", the flame armour rule applied to every burning turn).
 *
 *   ARMOUR vs THE SPLASH — "Hard armors protect normally. Soft armors must be >15 SP to protect the target, and are
 *   damaged 2 pts/hit": a soft layer of 15 or less contributes nothing (DamageApplicator.js _deriveLiveSP with
 *   `flame`), hard layers protect as always, and every soft layer at the hit location loses 2 SP on the splash
 *   (ablateFlameSoftLayers) — the flame rule's own wear, independent of the armour-mode setting that gates ordinary
 *   wear. The damage type is "fire", so a fire-rated garment answers with its typed rating.
 *
 *   WIDTH — the Area Effect Table: Flamethrower 2 m, cyberlimb flamethrower 1 m (`flameWidthM` on the weapon; the
 *   Dragon, a hand-held jet, takes 1 m by ruling). The Dragon spreads its first-turn damage over TWO random body
 *   areas (`flameHitAreas: 2`): one die to each (splitFlameHitAreas).
 */
import { rangedAttackTypes } from "../lookups.js";
import { rollRandomLocation } from "../utils.js";

/** The base's attack-type spelling for a flamethrower (lookups.js rangedAttackTypes). */
export const FLAME_ATTACK_TYPE = rangedAttackTypes.flamethrow;
/** p.110: "Soft armors must be >15 SP to protect the target" — a soft layer at this SP or below protects nothing. */
export const FLAME_SOFT_ARMOR_MAX_SP = 15;
/** p.110: soft armors "are damaged 2 pts/hit". */
export const FLAME_SOFT_ARMOR_WEAR = 2;
/** p.99 Area Effect Table: "Flamethrower 2m" — the width a weapon with no figure of its own takes. */
export const FLAME_WIDTH_DEFAULT_M = 2;

/** Is this item a flame weapon? Reads the weapon block the base reads (a cyberweapon's is nested). */
export function isFlameWeapon(weapon) {
  const sys = weapon?._getWeaponSystem?.() ?? weapon?.system ?? {};
  return String(sys?.attackType ?? "") === FLAME_ATTACK_TYPE;
}

/** PURE. Does this seam payload describe a flame attack? The profile marks it; the attack type is the fallback. */
export function payloadIsFlame(payload) {
  return payload?.flame === true || String(payload?.attackType ?? "") === FLAME_ATTACK_TYPE;
}

/**
 * THE SWEEP THE SHOOTER DECLARED — the two scene-pixel points a flamethrower was swept between — or null. PURE.
 *
 * Core p.110: flamethrowers "can be 'swept' between two points… Anything caught in the sweep between the two points is
 * ignited." The sheet's gesture (combat/spread-placement.js armFlameSweep) writes the record onto the fire options, the
 * seam carries it on the payload, and this is the one reader the plant and the keeper both use — so a record either
 * names two finite points and a positive width or it is absent. A malformed one degrades to the single-target shot
 * rather than planting a strip of NaN (the corridor's `declaredSpreadAim` makes the same choice).
 *
 * @returns {null|{ax:number, ay:number, bx:number, by:number, widthM:number, lengthM:number|null}}
 */
export function declaredFlameSweep(payload) {
  const s = payload?.flameSweep;
  if (!s) return null;
  const ax = Number(s.ax), ay = Number(s.ay), bx = Number(s.bx), by = Number(s.by);
  const widthM = Number(s.widthM);
  if (![ax, ay, bx, by].every(Number.isFinite) || !(widthM > 0)) return null;
  const lengthM = Number(s.lengthM);
  return { ax, ay, bx, by, widthM, lengthM: lengthM > 0 ? lengthM : null };
}

/**
 * PURE. Is this payload a flame weapon's SWEEP — the area shot — rather than the jet aimed at one figure? The ONE
 * predicate both gates ask (damage-hooks.js: the single-target road stands down for exactly the payloads the sweep hook
 * picks up), so a shot cannot be resolved twice or not at all.
 */
export function payloadIsFlameSweep(payload) {
  return payloadIsFlame(payload) && declaredFlameSweep(payload) !== null;
}

/**
 * The effect fields a flame weapon's shot carries, in place of whatever the fuel item said. PURE.
 * Keeps only the cartridge and the weapon's own over-time rows (its ladder); every load-derived statement — armour
 * multipliers, penetration, shock, spread, blast, the fuel's own burn fields — is dropped, and the flame facts the
 * resolvers read are set: `flame`, the width, the number of first-turn areas.
 * @param {Item} weapon
 * @param {object} fields   what ammoEffectFields assembled from the fuel item and the weapon
 */
export function flameProfileFields(weapon, fields = {}) {
  const sys = weapon?.system ?? {};
  const out = { modifier: "napalm", flame: true };
  if (fields.caliber !== undefined) out.caliber = fields.caliber;
  if (Array.isArray(fields.overTime)) out.overTime = fields.overTime;
  out.flameWidthM = Number(sys.flameWidthM) > 0 ? Number(sys.flameWidthM) : FLAME_WIDTH_DEFAULT_M;
  out.flameHitAreas = Math.max(1, Math.floor(Number(sys.flameHitAreas) || 1));
  return out;
}

/** The dice faces the base's inline damage anchor carries (`data-roll`, the Roll's JSON), or null. PURE. */
function _diceFacesOf(damageHtml) {
  try {
    const m = /data-roll="([^"]+)"/.exec(String(damageHtml ?? ""));
    if (!m) return null;
    const data = JSON.parse(decodeURIComponent(m[1]));
    const die = (data?.terms ?? []).find(t => Array.isArray(t?.results));
    const faces = (die?.results ?? []).filter(r => !r.discarded).map(r => Number(r.result)).filter(Number.isFinite);
    return faces.length ? faces : null;
  } catch (_e) { return null; }
}

/**
 * The Dragon's splash — "2D6 spread over 2 random body areas" (user ruling: two location rolls, one die to each).
 * The base rolled ONE location for the whole damage; the first row keeps that location with the first die, each
 * further area gets its own location (the module's own roller, gone limbs re-rolled) and the next die. A roll whose
 * faces cannot be read is split evenly instead, larger share first. `hitAreas` ≤ 1, or a map with no hit, comes
 * back untouched. Returns a NEW map.
 */
export async function splitFlameHitAreas(areaDamages, hitAreas, targetActor) {
  const n = Math.max(1, Math.floor(Number(hitAreas) || 1));
  const entries = Object.entries(areaDamages ?? {});
  const first = entries.find(([, hits]) => Array.isArray(hits) && hits.length);
  if (n <= 1 || !first) return areaDamages;
  const [location, hits] = first;
  const hit = hits[0];
  const total = Number(hit?.damage ?? hit?.dmg) || 0;
  let shares = _diceFacesOf(hit?.damageHtml);
  if (!shares || shares.length !== n) {
    const base = Math.floor(total / n);
    shares = Array.from({ length: n }, (_, i) => base + (i < total - base * n ? 1 : 0));
  }
  const out = {};
  const add = (loc, dmg) => { (out[loc] ??= []).push({ damage: dmg }); };
  add(location, shares[0]);
  for (let i = 1; i < n; i++) add(await rollRandomLocation(targetActor), shares[i]);
  // the rest of the map (other rows of a burst — a flame shot has none) rides along untouched
  for (const [loc, rows] of entries) if (loc !== location) for (const r of rows) add(loc, Number(r?.damage ?? r?.dmg) || 0);
  for (const r of hits.slice(1)) add(location, Number(r?.damage ?? r?.dmg) || 0);
  return out;
}

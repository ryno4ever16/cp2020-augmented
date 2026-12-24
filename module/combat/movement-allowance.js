/**
 * movement-allowance.js  —  module/combat/movement-allowance.js
 *
 * The token ruler's label reads how far a figure has moved THIS TURN against its Run (CP2020 p.99: Run =
 * MA × 3 metres per turn) as "used / Run". Information only: nothing is refused, coloured or advised.
 *
 * ⏪ REDUCED 2026-12-23 (user ruling: "the used / Run readout is fine; the restrictive behavior was not"):
 * the path and square tint past the allowance, the label's state colour and the drop-time advisory are
 * gone, and movement-gate.js (the one-move-after-acting warning) is deleted outright — Core p.99 lists
 * "move up to your full Movement" AMONG the actions a character may take in a round, so a move after an
 * action breaks no printed rule. The referee adjudicates movement; the ruler shows the numbers.
 *
 * Core supplies every piece. `TokenDocument#movementHistory` is recorded while a started encounter exists
 * and cleared at every turn start (combat.mjs `_clearMovementHistoryOnStartTurn`); the TokenRuler measures
 * that history and the planned path as ONE path, so `waypoint.measurement.cost` already IS the turn's
 * running total; and the label-context method wrapped below is a documented seam a system or module
 * overrides. It is patched on the prototype for the reason fx/afterimage.js gives for its own wrap: this
 * registers at `ready`, when every drawn token already holds a ruler INSTANCE, and a class swap would
 * miss them all. The wrap calls whatever was there before it, so the afterimage's quiet-highlight wrap
 * and this one compose in either order.
 *
 * Run is in METRES. A scene measured in other units converts through vehicle-grid.js `metersPerUnit`
 * (an unknown unit reads as metres, like every other rules-to-scene conversion in the module).
 */
import { localizeParam } from "../utils.js";
import { metersPerUnit } from "../vehicle/vehicle-grid.js";

const SCOPE = "cp2020-augmented";

/** Vehicles have their own movement model (vehicle-control.js); their Run is not a figure's Run. */
const VEHICLE_TYPE = `${SCOPE}.vehicle`;

/** Round to the ruler's own precision (it prints to 0.01) so "exactly the allowance" means what the label shows. */
const r2 = (n) => Math.round(Number(n) * 100) / 100;

/**
 * PURE. Where a running total stands against the allowance.
 * @param {object} o
 * @param {number} o.usedUnits      distance used, in SCENE units
 * @param {number} o.runMeters      the figure's Run, in metres (0 / NaN / missing → no allowance)
 * @param {number} [o.metersPerUnit=1]  metres per scene unit
 * @returns {{runUnits:number, usedUnits:number, remainingUnits:number, state:"within"|"at"|"over"|"none"}}
 */
export function runBudget({ usedUnits, runMeters, metersPerUnit: mpu = 1 } = {}) {
  const per = Number(mpu) > 0 ? Number(mpu) : 1;
  const run = Number(runMeters);
  const used = Number(usedUnits);
  const runUnits = Number.isFinite(run) && run > 0 ? run / per : 0;
  if (!(runUnits > 0) || !Number.isFinite(used)) {
    return { runUnits, usedUnits: Number.isFinite(used) ? used : 0, remainingUnits: 0, state: "none" };
  }
  const u = r2(used), r = r2(runUnits);
  const state = u > r ? "over" : u === r ? "at" : "within";
  return { runUnits, usedUnits: used, remainingUnits: Math.max(0, runUnits - used), state };
}

/** Run in metres for an actor (or an actor-like object). 0 when it has none to speak of. */
export function runMetersOf(actor) {
  if (!actor || actor.type === VEHICLE_TYPE) return 0;
  const run = Number(actor.system?.stats?.ma?.run);
  return Number.isFinite(run) && run > 0 ? run : 0;
}

/** Metres per scene unit, guarded. */
export function metersPerUnitOf(scene) {
  return metersPerUnit(scene) || 1;
}

/** Is the per-turn allowance in force for this token: a STARTED encounter that the token is part of (which is
 *  exactly when core records its movement history). */
export function allowanceActiveFor(tokenDoc) {
  const combat = game?.combat;
  if (!combat?.started || !tokenDoc?.id) return false;
  return combat.combatants.some(c => c.tokenId === tokenDoc.id);
}

/** Distance used THIS TURN in scene units: the sum of core's recorded history costs. */
export function usedUnitsOf(tokenDoc) {
  let sum = 0;
  for (const w of tokenDoc?.movementHistory ?? []) {
    const c = Number(w?.cost);
    if (Number.isFinite(c)) sum += c;
  }
  return sum;
}

/** The budget at a given running total for this token, or null when no allowance is in force. */
function budgetAt(tokenDoc, costUnits) {
  if (!allowanceActiveFor(tokenDoc)) return null;
  const b = runBudget({
    usedUnits: costUnits,
    runMeters: runMetersOf(tokenDoc.actor),
    metersPerUnit: metersPerUnitOf(tokenDoc.parent ?? canvas?.scene)
  });
  return b.state === "none" ? null : b;
}

/** The live reading for a token: the history already walked this turn against its Run. */
export function allowanceFor(tokenDoc) {
  const b = budgetAt(tokenDoc, usedUnitsOf(tokenDoc));
  if (!b) {
    return { active: false, state: "none", usedUnits: usedUnitsOf(tokenDoc), runUnits: 0, remainingUnits: 0 };
  }
  return { active: true, ...b };
}

const fmt = (n) => Number(n).toNearest(0.01).toLocaleString(game.i18n.lang);

/** The readout a ruler label carries for a path whose running total is `costUnits`: "used / Run", plain.
 *  Null when no allowance is in force (the label then stays stock). `state` is reported for readers; the
 *  label no longer colours by it. */
export function runReadoutFor(tokenDoc, costUnits) {
  const b = budgetAt(tokenDoc, costUnits);
  if (!b) return null;
  return {
    text: localizeParam("MovementRunReadout", { used: fmt(b.usedUnits), run: fmt(b.runUnits) }),
    state: b.state
  };
}

/**
 * Patch the ruler's label seam on the prototype (idempotent). The wrap calls the prior implementation and
 * only ever ADDS to its answer; any failure inside the addition falls back to the stock answer.
 */
export function registerMovementAllowanceRuler() {
  const proto = CONFIG?.Token?.rulerClass?.prototype;
  if (!proto) return false;
  if (proto._getWaypointLabelContext?.__cpMovementAllowance) return false;

  const wrap = (name, extend) => {
    const orig = proto[name];
    if (typeof orig !== "function") return;
    const wrapped = function (...args) {
      const stock = orig.apply(this, args);
      try { return extend.call(this, stock, ...args) ?? stock; } catch (_e) { return stock; }
    };
    // Carry the markers of the wrap beneath (the afterimage's `__cpAfterimageQuiet`) so every registration's
    // own idempotency check still sees its flag on the method whichever wrap ended up outermost.
    for (const k of Object.keys(orig)) if (k.startsWith("__cp")) wrapped[k] = orig[k];
    wrapped.__cpMovementAllowance = true;
    proto[name] = wrapped;
  };

  // The label: the running total becomes "used / Run" (the template appends the units). The context is data for
  // core's own template — no markup here, and no class: the label is not coloured by the state.
  wrap("_getWaypointLabelContext", function (stock, waypoint) {
    if (!stock?.cost) return stock;
    const readout = runReadoutFor(this.token?.document, waypoint?.measurement?.cost);
    if (!readout) return stock;
    stock.cost.total = readout.text;
    return stock;
  });
  return true;
}

/** Wiring — called once from the module's ready hook, inside the combat layer. */
export function registerMovementAllowance() {
  try { registerMovementAllowanceRuler(); } catch (err) {
    console.warn(`${SCOPE} | movement allowance ruler failed to register`, err);
  }
}

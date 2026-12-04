/**
 * P7 — Timed consumables (SPECIAL-MECHANICS-PROPOSAL.md; dose-priced drugs/patches, the Adrenal
 * Booster's "3x per day, 1d6+2 turns" class).
 *
 * Split of responsibilities: P7 owns TIME + USES only. The effect math stays where it already
 * lives — an Activatable cyberware's payload (the base engine applies it while EffectActive) or
 * the GM's adjudication for prose effects. So:
 *   - "Use" (misc items; sheet button) — spends one dose, posts a card, and if the item carries a
 *     duration, starts a per-actor timer.
 *   - Activating a consumable-tagged Activatable cyberware spends one dose and starts the timer;
 *     the timer's expiry flips EffectActive back off (which switches the base payload off) and
 *     posts a wear-off card. Activation with an empty counter is blocked.
 *   - The round tick mirrors the acid/fire pattern in combat/damage-hooks.js: the ACTIVE GM
 *     processes the CURRENT combatant's timers when their turn comes up (per-owner turns, the
 *     same reading the other per-turn effects use). Out of combat, timers simply wait — the card
 *     states the rolled duration and the GM adjudicates.
 *
 * Timer storage: actor flag `cp2020-augmented.consumableState` = [{ itemId, name, note, turnsLeft }].
 * Pure helpers are exported for the rig spec; hooks are wired by registerMechConsumable().
 */

import { localizeParam } from "../utils.js";
import { mechRoundTickEnabled, mechDocumentAutomationEnabled } from "../settings.js";
import { postSavePromptCard } from "../compat.js";
import { enqueueApply } from "./light.js";
import { isPrimaryGMSession } from "../gm-session-primary.js";

const SCOPE = "cp2020-augmented";
const FLAG = "consumableState";

/** The item's consumable block when enabled, else null. Pure. */
export function consumableOf(item) {
  const mc = item?.system?.mechConsumable;
  if (!mc?.enabled) return null;
  return mc;
}

/** Doses remaining (0 floor). Pure. */
export function dosesLeft(item) {
  return Math.max(0, Number(consumableOf(item)?.doses) || 0);
}

/**
 * Is this item's use un-rationed — no dose spent, no empty gate, no count on the card?
 *
 * The books print a DURATION for some implants and no use limit at all (the Sandevistan runs 5 turns
 * and may be switched on again whenever its user likes; the Adrenal Booster prints "3x per day" and is
 * the reason the counter exists). P7 owns time AND uses, and this flag says an item bought only the
 * time half — so the timer, the cards, the icon and the expiry off-flip all still run, and the dose
 * arithmetic is skipped rather than faked with an invented ration. Pure.
 */
export function isUnlimitedUse(item) {
  return !!consumableOf(item)?.unlimited;
}

/** One tick over a marker array: { surviving, expired }. Pure. */
export function tickMarkers(markers) {
  const surviving = [];
  const expired = [];
  for (const m of markers ?? []) {
    const left = (Number(m?.turnsLeft) || 0) - 1;
    if (left <= 0) expired.push(m);
    else surviving.push({ ...m, turnsLeft: left });
  }
  return { surviving, expired };
}

/** Roll the duration spec ("", number, or dice formula) → integer turns (0 = untimed). Impure (dice). */
export async function rollDurationTurns(spec) {
  const s = String(spec ?? "").trim();
  if (!s) return 0;
  try {
    const roll = await new Roll(s).evaluate();
    return Math.max(0, Math.floor(roll.total));
  } catch (e) {
    console.warn(`${SCOPE} | consumable duration "${s}" is not rollable`, e);
    return 0;
  }
}

/** Add/REPLACE the item's timer (one timer per item): re-use/re-activation restarts the clock —
 *  stacking a second marker would let the OLDER sibling's expiry switch the fresh dose off early.
 *  Serialized per actor through the shared apply queue (light.js): the flag is a read-modify-write,
 *  so two activations landing quickly would otherwise interleave and drop the first-written marker. */
async function addMarker(actor, marker) {
  return enqueueApply(actor, async () => {
    const raw = actor.getFlag?.(SCOPE, FLAG);
    const list = Array.isArray(raw) ? raw.slice() : (raw ? [raw] : []);
    const rest = list.filter(m => m.itemId !== marker.itemId);
    await actor.setFlag(SCOPE, FLAG, [...rest, marker]);
  });
}

/** Drop an item's timer marker(s) + icon (manual switch-off, item deletion). Owner-side. The flag
 *  read-modify-write (and the follow-on icon prune) is serialized per actor (light.js queue) so it
 *  never races a concurrent add and drops the survivor. */
async function clearMarkersFor(actor, itemId) {
  if (!actor) return;
  return enqueueApply(actor, async () => {
    const raw = actor.getFlag?.(SCOPE, FLAG);
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    const rest = list.filter(m => m.itemId !== itemId);
    if (rest.length !== list.length) {
      if (rest.length) await actor.setFlag(SCOPE, FLAG, rest);
      else await actor.unsetFlag(SCOPE, FLAG);
    }
    await pruneTimerIcons(actor, new Set(rest.map(m => m.itemId)));
  });
}

/**
 * Display-only token icon for a running timer (§3c visibility): an ActiveEffect with NO changes —
 * mechanically inert on any system — whose icon rides the token while the timer runs. Created by
 * the initiating client (an owner); deleted when the marker expires. `duration.rounds` is set so
 * the effect registers as temporary (that's what token overlays render).
 */
async function addTimerIcon(actor, item, turns) {
  // Embedded-document write: gated by the document-automation toggle (settings.js) like the sibling
  // create/delete engines — a GM who disabled it gets no module-authored token effects.
  if (!mechDocumentAutomationEnabled()) return;
  try {
    // One icon per item: a restart replaces the old icon rather than stacking a twin.
    const prior = (actor.effects?.contents ?? [])
      .filter(e => e.getFlag?.(SCOPE, "consumableItemId") === item.id)
      .map(e => e.id);
    if (prior.length) await actor.deleteEmbeddedDocuments("ActiveEffect", prior);
    // ⭐ ONE CLOCK (table report 2026-11-04: the icon vanished at a different moment from the countdown). Core v14
    // counts an effect temporary when it has a duration value OR an expiry, and expires it from ITS registry on the
    // expiry event — at turn start, or on any world-time advance when the expiry is blank. So the icon carries no
    // duration value and a MODULE-NAMED expiry: temporary (the token draws it), yet never core's to expire —
    // `isExpiryEvent` matches only its own event names, and a named non-core expiry is not satisfied by time. The
    // turns left are written into its name and refreshed by the module's tick, so the token HUD and the effects
    // panel answer "how long is left" the way the sheet's status strip does.
    await actor.createEmbeddedDocuments("ActiveEffect", [{
      name: timerIconName(item.name, turns), img: item.img,
      duration: { value: null, units: "rounds", expiry: TIMER_EXPIRY },
      changes: [], disabled: false, transfer: false,
      flags: { [SCOPE]: { consumableItemId: item.id } }
    }]);
  } catch (err) {
    console.warn(`${SCOPE} | timer icon create failed:`, err);
  }
}

/** The module's own expiry name on a timer icon: no core event ever carries it, so only the module's tick ends the icon. */
export const TIMER_EXPIRY = "cp2020-augmented.consumableTick";
/** "Name (N turns left)" — the icon's label, refreshed each tick. Pure. */
export function timerIconName(name, turns) {
  return localizeParam("ConsumableIconName", { name, turns: Math.max(0, Number(turns) || 0) });
}

/** Re-label the surviving timers' icons with their remaining turns (GM-side, after the tick's persist). */
async function refreshTimerIcons(actor, surviving) {
  if (!mechDocumentAutomationEnabled()) return;
  try {
    const updates = [];
    for (const m of surviving) {
      const eff = (actor.effects?.contents ?? []).find(e => e.getFlag?.(SCOPE, "consumableItemId") === m.itemId);
      if (!eff) continue;
      const name = timerIconName(m.name, m.turnsLeft);
      if (eff.name !== name) updates.push({ _id: eff.id, name });
    }
    if (updates.length) await actor.updateEmbeddedDocuments("ActiveEffect", updates);
  } catch (err) {
    console.warn(`${SCOPE} | timer icon refresh failed:`, err);
  }
}

/** Remove the timer icons whose markers are gone (expiry + stray reconciliation). GM-side. */
async function pruneTimerIcons(actor, survivingItemIds) {
  // Embedded-document write: same document-automation gate as addTimerIcon (settings.js taxonomy).
  if (!mechDocumentAutomationEnabled()) return;
  try {
    const stale = (actor.effects?.contents ?? []).filter(e => {
      const tag = e.getFlag?.(SCOPE, "consumableItemId");
      return tag && !survivingItemIds.has(tag);
    });
    if (stale.length) await actor.deleteEmbeddedDocuments("ActiveEffect", stale.map(e => e.id));
  } catch (err) {
    console.warn(`${SCOPE} | timer icon prune failed:`, err);
  }
}

/** The used/activated chat card (JS-assembled clauses, GasCloudTurnBody pattern). An un-rationed
 *  item has no count to report, so it uses the body WITHOUT the doses-left sentence rather than
 *  printing a number that means nothing. */
async function postUseCard(item, { turns, dosesAfter }) {
  const mc = consumableOf(item) ?? {};
  const noteClause = mc.note ? localizeParam("ConsumableNoteClause", { note: mc.note }) : "";
  const durationClause = turns > 0 ? localizeParam("ConsumableDurationClause", { turns }) : "";
  const body = isUnlimitedUse(item)
    ? localizeParam("ConsumableUsedBodyUnlimited", { name: item.name, noteClause, durationClause })
    : localizeParam("ConsumableUsedBody", { name: item.name, noteClause, durationClause, doses: dosesAfter });
  await postSavePromptCard({
    body,
    speaker: item.actor ? ChatMessage.getSpeaker({ actor: item.actor }) : undefined
  });
}

/**
 * Spend one dose of a consumable-tagged item (the sheet's Use button; misc or manual cyberware
 * use). Warns and no-ops when the block is off or the counter is empty. Starts the timer when the
 * item carries a duration and is owned by an actor.
 */
export async function useConsumable(item) {
  const mc = consumableOf(item);
  if (!mc) return false;
  const unlimited = isUnlimitedUse(item);
  const left = dosesLeft(item);
  if (!unlimited && left <= 0) {
    ui.notifications?.warn(localizeParam("ConsumableEmpty", { name: item.name }));
    return false;
  }
  const dosesAfter = unlimited ? left : left - 1;
  // An un-rationed item spends nothing, so it writes nothing — the counter is not merely ignored on
  // read, it is left untouched on disk.
  if (!unlimited) await item.update({ "system.mechConsumable.doses": dosesAfter });
  const turns = await rollDurationTurns(mc.durationTurns);
  if (turns > 0 && item.actor) {
    await addMarker(item.actor, { itemId: item.id, name: item.name, note: mc.note ?? "", turnsLeft: turns });
    await addTimerIcon(item.actor, item, turns);
  }
  await postUseCard(item, { turns, dosesAfter });
  return true;
}

/** True when this update flips EffectActive on (diffed updates only carry changed keys). */
function activationInChanges(changes) {
  return foundry.utils.getProperty(changes ?? {}, "system.EffectActive") === true;
}

/**
 * Process the CURRENT combatant's consumable timers by one turn: expire any that reach zero (switch a
 * cyberware payload back off + post the wear-off card), persist the survivors, and drop the expired
 * token icons. No settings gate here: the updateCombat handler gates before calling, and the GM
 * manual-tick button (another lane) gates on its own. Exported for that button.
 */
export async function runConsumableTickOnce(combat) {
  const actor = combat?.combatant?.actor;
  if (!actor) return;

  // Route the marker read + survivor persist through the shared per-actor apply queue (light.js) — the
  // SAME serialization addMarker/clearMarkersFor use — so a dose activation or a manual switch-off that
  // lands mid-tick can't be clobbered by this write (the tick was the one writer outside the queue). The
  // job re-reads the flag fresh at run time and writes it in one shot; its only await is that single
  // setFlag, so it never holds the queue across the unrelated expiry side-effects below (item off-flip,
  // wear-off card, icon prune) — those touch the item / chat / ActiveEffects, never the consumableState
  // flag, so running them outside the queue can lose no write. A concurrent add now either runs fully
  // before this job (its marker is read + ticked) or fully after (it re-reads the survivors we wrote and
  // appends) — never interleaved, so the lost write is impossible.
  let expired = [];
  let surviving = [];
  await enqueueApply(actor, async () => {
    const raw = actor.getFlag?.(SCOPE, FLAG);
    const markers = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    if (!markers.length) return;
    const res = tickMarkers(markers);
    expired = res.expired;
    surviving = res.surviving;
    if (surviving.length) await actor.setFlag(SCOPE, FLAG, surviving);
    else await actor.unsetFlag(SCOPE, FLAG);
  });
  if (!expired.length && !surviving.length) return;   // no markers this turn

  for (const m of expired) {
    // A cyberware timer switches the item back off — the base engine drops its payload with it.
    // Tag the update so the EffectActive-off hook doesn't ALSO clear (the tick prunes below); the
    // hook only cleans a manual switch-off, so the icon isn't deleted twice.
    const item = actor.items.get(m.itemId);
    if (item?.type === "cyberware" && item.system?.EffectActive) {
      await item.update({ "system.EffectActive": false }, { cp2020TimerExpiry: true }).catch(() => {});
    }
    const noteClause = m.note ? localizeParam("ConsumableNoteClause", { note: m.note }) : "";
    await postSavePromptCard({
      body: localizeParam("ConsumableExpiredBody", { name: m.name, actor: actor.name, noteClause }),
      speaker: ChatMessage.getSpeaker({ actor })
    });
  }
  // Drop the expired timers' token icons (and any stray icon whose marker is gone). Outside the queue:
  // an ActiveEffect delete, not a consumableState write — it races no marker persist.
  await pruneTimerIcons(actor, new Set(surviving.map(m => m.itemId)));
  // The survivors' icons say how many turns are left.
  await refreshTimerIcons(actor, surviving);
}

export function registerMechConsumable() {
  // Block switching an EMPTY consumable on (runs on the initiating client, before the write).
  Hooks.on("preUpdateItem", (item, changes) => {
    if (!activationInChanges(changes)) return;
    if (item.type !== "cyberware" || !consumableOf(item)) return;
    if (isUnlimitedUse(item)) return;   // un-rationed: nothing to run out of, so nothing to block
    if (dosesLeft(item) > 0) return;
    ui.notifications?.warn(localizeParam("ConsumableEmpty", { name: item.name }));
    return false;
  });

  // Activating a consumable-tagged Activatable cyberware spends a dose + starts its timer;
  // switching it OFF (manually or via the tick's own off-flip) ends the timer with the payload,
  // so a re-activation starts fresh instead of inheriting a stale countdown.
  // Initiating client only (it holds owner rights); the dose decrement's own update carries no
  // EffectActive key, so this never re-enters.
  Hooks.on("updateItem", async (item, changes, options, userId) => {
    if (userId !== game.user.id) return;
    if (item.type !== "cyberware") return;
    const mc = consumableOf(item);
    if (!mc) return;
    if (foundry.utils.getProperty(changes ?? {}, "system.EffectActive") === false) {
      // A tick-expiry flip already owns the marker + icon cleanup (below); re-clearing here would
      // race it into a double ActiveEffect delete ("does not exist"). Only a MANUAL switch-off cleans.
      if (options?.cp2020TimerExpiry) return;
      await clearMarkersFor(item.actor, item.id);
      return;
    }
    if (!activationInChanges(changes)) return;
    // The switch on an UNINSTALLED implant is inert: no dose spent, no timer, no icon, no card — the base's payload
    // sum ignores it the same way (actor.js `_getCharacteristicChecksMods` asks `equipped` first).
    if (item.system?.equipped !== true) return;
    // An un-rationed implant spends nothing on activation (see isUnlimitedUse): no decrement, and no
    // write at all — only the timer, the icon and the card follow the switch-on.
    const unlimited = isUnlimitedUse(item);
    const dosesAfter = unlimited ? dosesLeft(item) : Math.max(0, dosesLeft(item) - 1);
    if (!unlimited) await item.update({ "system.mechConsumable.doses": dosesAfter });
    const turns = await rollDurationTurns(mc.durationTurns);
    if (turns > 0 && item.actor) {
      await addMarker(item.actor, { itemId: item.id, name: item.name, note: mc.note ?? "", turnsLeft: turns });
      await addTimerIcon(item.actor, item, turns);
    }
    await postUseCard(item, { turns, dosesAfter });
  });

  // A consumable item deleted while its timer runs would orphan the marker + icon (out of combat
  // nothing ever ticks them out) — clear them with the item, like the sibling engines do.
  Hooks.on("deleteItem", async (item, options, userId) => {
    if (userId !== game.user?.id) return;
    if (!item.actor?.isOwner) return;
    if (!consumableOf(item)) return;
    await clearMarkersFor(item.actor, item.id ?? item._id);
  });

  // Round tick — the PRIMARY GM SESSION processes the CURRENT combatant's timers when their turn comes
  // up (mirrors the acid/fire per-turn block in combat/damage-hooks.js, including its multi-client guard).
  // Gated by the round-tick toggle: off = timers wait; Use/activation and the cards still work.
  Hooks.on("updateCombat", async (combat, updateData) => {
    if (!mechRoundTickEnabled()) return;
    if (!isPrimaryGMSession()) return;
    if (updateData.turn === undefined && updateData.round === undefined) return;
    // Starting combat is not a turn elapsing (matches the damage-hooks per-turn blocks): an
    // effect running when the GM clicks Begin Combat keeps its full remaining duration.
    const prevRound = combat.previous?.round;
    if (prevRound !== undefined && prevRound < 1) return;
    await runConsumableTickOnce(combat);
  });
}

import { localize } from "../utils.js";
import { postSavePromptCard } from "../compat.js";
import { skillIpMultiplier } from "../lookups.js";
import { isPrimaryGMSession } from "../gm-session-primary.js";
import {
  ipEnabled, ipRawTracking, ipAwardModel, ipAutoBaselineAmount, ipThrottle, ipSkillLockMode, ipShowPending
} from "../settings.js";

/**
 * IP (Improvement Points) tracker — core logic ([[ip-tracker-design]]).
 *
 * Augmented Edition port: the IP fields are stored as MODULE FLAGS (flags.cp2020-augmented.*) on
 * Tilt's existing character/npc + skill documents, NOT on system.*, so the feature works on the
 * vanilla cyberpunk2020 system (which has no IP fields).
 *
 * Model A dual-bucket store (both additive, migration-safe, always present):
 *   • a skill's flag `ip` = BANKED IP earmarked to that skill (RAW per-skill attribution);
 *   • the actor's flag `ipPool` = a fungible, unattributed IP pool;
 *   • a skill's flag `ipPending` = IP the GM has attributed but NOT released (hidden from the player
 *     until the GM clicks Apply, which moves ipPending → ip).
 * Spendable on skill X = X's bank + the pool; a level-up spends the bank first, then the pool, so
 * banked RAW IP is never stranded by toggling RAW off. Plus a GM-only world queue `ipQueue` of skill
 * rolls awaiting an IP decision (RAW auto-tracking), and `ipThrottleCounts` per Apply cycle. Skill
 * `level`/`diffMod` are Tilt's own fields and stay on system.*.
 *
 * RAW on → new IP is attributed per-skill (queue); RAW off → the GM tops up the pool.
 */

const SCOPE = "cp2020-augmented";

// --- Flag accessors (the relocation boundary) ---
const skillIp      = (skill) => Number(skill?.getFlag?.(SCOPE, "ip")) || 0;
const skillPending = (skill) => Number(skill?.getFlag?.(SCOPE, "ipPending")) || 0;
const actorPool    = (actor) => Number(actor?.getFlag?.(SCOPE, "ipPool")) || 0;

/** The flat price of the very first level, before any multiplier (Core p.53). */
export const FIRST_LEVEL_IP_COST = 10;

/**
 * IP cost to raise this skill one level.
 *
 * Core p.53, verbatim: "The first level of a skill will always cost 10 IP. To determine how many
 * points are required to raise a skill higher than this, multiply the current level of skill by 10."
 * The multiplier clause is scoped to the raises AFTER that one — it "multiplies the number of points
 * required to learn the NEXT level of skill" — so:
 *
 *   • 0 → 1  costs a flat 10, with NO multiplier, whatever the skill is;
 *   • L → L+1 (L ≥ 1) costs L × 10 × multiplier.
 *
 * Both printed worked examples land on the second branch: Brawling +4→+5 = 40 (p.53) and the ×3
 * Choi Li Fut +4→+5 = 120 (p.54). A ×3 style's 1→2 is therefore 1 × 10 × 3 = 30.
 *
 * The multiplier comes from `skillIpMultiplier` — the item's own `system.diffMod` when a GM has set
 * one, else the module's style table (see lookups.js) while the field is still the neutral 1.
 */
export function ipCost(skill) {
  const level = Number(skill?.system?.level) || 0;
  if (level < 1) return FIRST_LEVEL_IP_COST;
  return level * 10 * Math.max(1, skillIpMultiplier(skill));
}

/**
 * PURE dual-bucket spend breakdown (Model A): pay `cost` from the skill's own bank first, then from the
 * fungible pool. So banked RAW IP is spent before pool IP and is never stranded by toggling RAW off.
 * @returns {{fromBank:number, fromPool:number, newBank:number, newPool:number, affordable:boolean}}
 */
export function ipSpendBreakdown(bank, pool, cost) {
  const b = Math.max(0, Number(bank) || 0);
  const p = Math.max(0, Number(pool) || 0);
  const c = Math.max(0, Number(cost) || 0);
  const fromBank = Math.min(b, c);
  const fromPool = c - fromBank;
  return { fromBank, fromPool, newBank: b - fromBank, newPool: p - fromPool, affordable: (b + p) >= c };
}

/* --------------------------------------------------------------------- */
/*  Skill lock (two-tier: owner soft-lock + GM hard-lock)                 */
/* --------------------------------------------------------------------- */

/** Resolve the lock state for an actor under the active mode. */
export function ipLockState(actor) {
  const owner = actor?.getFlag?.(SCOPE, "ipOwnerLock") === true;
  const gm = actor?.getFlag?.(SCOPE, "ipGmLock") === true;
  const mode = ipSkillLockMode();
  let locked;
  if (mode === "gm") locked = gm;
  else if (mode === "mutual") locked = owner || gm;
  else locked = owner;          // "owner" (default)
  return { owner, gm, mode, locked };
}

/** Whether raw hand-editing of skill levels/IP is currently allowed for this actor. */
export function canEditSkillLevels(actor) {
  if (!ipEnabled()) return true;          // lock only applies when the IP system is on
  return !ipLockState(actor).locked;
}

/** Toggle the appropriate lock tier for the current user (owner vs GM), honoring the mode. */
export async function toggleSkillLock(actor) {
  if (!actor) return;
  const { mode } = ipLockState(actor);
  const isGM = game.user.isGM;
  let flag;
  if (mode === "gm") flag = "ipGmLock";
  else if (mode === "owner") flag = "ipOwnerLock";
  else flag = isGM ? "ipGmLock" : "ipOwnerLock";   // mutual
  if (mode === "gm" && !isGM) { ui.notifications?.warn(localize("IpLockGmOnly")); return; }
  const cur = actor.getFlag(SCOPE, flag) === true;
  await actor.setFlag(SCOPE, flag, !cur);
}

/* --------------------------------------------------------------------- */
/*  In-sheet display payload                                              */
/* --------------------------------------------------------------------- */

/**
 * Build the in-sheet IP display payload for an actor: the global flags (Simple-mode pool, lock state,
 * GM pending visibility) plus a per-skill `{ cost, banked, pending, canLevel, fromPool }` map. Reads the
 * relocation-boundary flag accessors so the in-sheet injection ([[ip-tracker-design]]) has a single
 * flag-based data source — the module mirror of the system's `_prepareIp`, but flag-stored so it
 * works on the vanilla cyberpunk2020 system.
 */
export function ipDisplayForActor(actor) {
  if (!actor || !ipEnabled()) return { enabled: false, bySkill: {} };
  const simple = !ipRawTracking();
  const isGM = game.user?.isGM === true;
  const lock = ipLockState(actor);
  const pool = actorPool(actor);
  const bySkill = {};
  for (const s of actor.items) {
    if (s.type !== "skill") continue;
    const cost = ipCost(s);
    const banked = skillIp(s);
    // Dual-bucket (Model A): available = the skill's own bank + the fungible pool, in every mode.
    // The row must PRINT what the predicate SPENDS, so the payload carries the same breakdown the
    // spend uses: `fromPool` is what the pool would put toward this raise (0 when the bank covers it,
    // and 0 on a row nobody can pay for — an unaffordable row must not advertise a pool it can't use).
    const spend = ipSpendBreakdown(banked, pool, cost);
    bySkill[s.id] = {
      cost, banked, pending: skillPending(s),
      canLevel: spend.affordable,
      fromPool: spend.affordable ? spend.fromPool : 0,
    };
  }
  return { enabled: true, simple, locked: lock.locked, lockMode: lock.mode, pool, showPending: isGM && ipShowPending(), bySkill };
}

/* --------------------------------------------------------------------- */
/*  Queue (auto-queue of skill rolls awaiting a GM IP decision)           */
/* --------------------------------------------------------------------- */

export function getQueue() {
  try { return foundry.utils.deepClone(game.settings.get(SCOPE, "ipQueue") || []); } catch { return []; }
}
async function setQueue(q) {
  try { await game.settings.set(SCOPE, "ipQueue", q); } catch (e) { console.warn("cp2020-augmented | IP queue write failed", e); }
}

/** ⛔ WHY EVERY QUEUE WRITE FUNNELS THROUGH ONE CLIENT: the mutators below are read-modify-write on
 *  the `ipQueue` world setting, so a second acting client enqueues/resolves the same row twice — or
 *  clobbers the other's write outright. `isPrimaryGMSession()` (module/gm-session-primary.js) is that
 *  single-writer question, asked at SESSION level: this file used to hold its own `_isActiveGM()`
 *  user-id comparison, which was true in every tab the referee had open. */

/** Relay a queue mutation to the primary GM session (mirrors recordSkillRoll's `ipSkillRolled` relay).
 *  Called by the queue mutators when this client is not the acting one, so all queue writes funnel
 *  through a single client. That client re-broadcasts the resulting setting change, which re-renders
 *  every open tracker (see updateSetting). */
function _relayToPrimaryGMSession(type, payload) {
  if (game.users.activeGM) game.socket.emit("module.cp2020-augmented", { type, payload });
}

/** Re-render an open IP tracker (if any) after queue/pending changes. V2 apps live in
 *  foundry.applications.instances (a Map), not the legacy ui.windows registry. */
function _rerenderTracker() {
  const insts = foundry.applications?.instances;
  if (insts?.values) {
    for (const app of insts.values()) {
      if (app?.id === "cp-ip-tracker" || app?.options?.classes?.includes?.("cp-ip-tracker")) app.render(false);
    }
    return;
  }
  for (const app of Object.values(ui.windows ?? {})) {
    if (app?.options?.classes?.includes?.("cp-ip-tracker")) app.render(false);
  }
}

/* --------------------------------------------------------------------- */
/*  Neglect detector — nudge the GM when RAW IP is accruing un-worked     */
/* --------------------------------------------------------------------- */

/** The pending-queue length at which the RAW-IP neglect nudge fires (tunable). */
export const NEGLECT_THRESHOLD = 20;

/**
 * PURE: should the RAW-IP neglect nudge fire right now? True only when RAW auto-tracking is on, the
 * queue is at/over the threshold, the GM hasn't muted it, and a nudge hasn't already fired for this
 * over-threshold episode.
 */
export function shouldNudgeNeglect({ rawOn, queueLength, muted, nudged } = {}) {
  return !!rawOn && (Number(queueLength) || 0) >= NEGLECT_THRESHOLD && !muted && !nudged;
}

function _neglectFlag(key) { try { return game.settings.get(SCOPE, key) === true; } catch { return false; } }

/** Fire the once-per-episode GM neglect nudge when the queue crosses the threshold (active GM only). */
async function _maybeNudgeNeglect(queueLength) {
  if (!isPrimaryGMSession() || !ipRawTracking()) return;
  if (!shouldNudgeNeglect({ rawOn: true, queueLength, muted: _neglectFlag("ipNeglectMuted"), nudged: _neglectFlag("ipNeglectNudged") })) return;
  try { await game.settings.set(SCOPE, "ipNeglectNudged", true); } catch (e) { /* ignore */ }
  try {
    const { showIpNeglectNudge } = await import("../dialog/ip-neglect.js");
    await showIpNeglectNudge(queueLength);
  } catch (e) { console.warn("cp2020-augmented | IP neglect nudge failed", e); }
}

/**
 * Re-arm both "the queue is piling up" notices once the queue has actually SHRUNK past their
 * trigger levels, so a future buildup speaks again. Called from every path that REMOVES rows
 * (clear, award, dismiss, prune) — and from none that doesn't: Apply no longer empties the queue,
 * so re-arming there would let the full-log warning nag once per Apply while still over the cap.
 */
async function _rearmQueueNotices() {
  if (!isPrimaryGMSession()) return;
  const length = getQueue().length;
  if (length < QUEUE_MAX) _overflowNotified = false;
  if (length < NEGLECT_THRESHOLD && _neglectFlag("ipNeglectNudged")) {
    try { await game.settings.set(SCOPE, "ipNeglectNudged", false); } catch (e) { /* ignore */ }
  }
}

/** Empty the queue without awarding — the tracker's Clear control and the nudge's "Clear the
 *  backlog" off-ramp. Active-GM only; a non-active GM relays, like every other queue mutation. */
export async function clearQueue() {
  if (!isPrimaryGMSession()) { _relayToPrimaryGMSession("ipClearQueue", {}); return; }
  await setQueue([]);
  await _rearmQueueNotices();
  _rerenderTracker();
}

/** Prune queue rows whose source actor no longer exists — a deleted PC/NPC, or leftover test-actor
 *  debris. Such rows can never be awarded (`resolveQueueRow` already no-ops on a missing actor/skill)
 *  and would otherwise linger in the tracker forever, because the queue is a name/id SNAPSHOT in a
 *  world setting, independent of the actor document. Active-GM only (world-setting write). Returns the
 *  number of rows removed. `rerender:false` when called from inside a tracker render (avoids re-entry). */
export async function pruneOrphanQueue({ rerender = true } = {}) {
  if (!isPrimaryGMSession()) return 0;
  const q = getQueue();
  const live = q.filter(r => game.actors.get(r.actorId));
  if (live.length === q.length) return 0;
  await setQueue(live);
  await _rearmQueueNotices();
  if (rerender) _rerenderTracker();
  return q.length - live.length;
}

/** Drop every queued row for one actor id — called when that actor is deleted. Active-GM only. */
export async function removeActorFromQueue(actorId) {
  if (!isPrimaryGMSession()) return 0;
  const q = getQueue();
  const kept = q.filter(r => r.actorId !== actorId);
  if (kept.length === q.length) return 0;
  await setQueue(kept);
  await _rearmQueueNotices();
  _rerenderTracker();
  return q.length - kept.length;
}

/* --------------------------------------------------------------------- */
/*  Queue cap — bound the auto-queue so a muted backlog can't grow forever */
/* --------------------------------------------------------------------- */

/** Hard cap on the auto-queue: older un-awarded rolls age out (FIFO) beyond this, so even a MUTED
 *  neglect nudge can never let the log balloon to thousands of rows. */
export const QUEUE_MAX = 100;
/** The rolls kept behind ONE coalesced row (newest first to go is the oldest). */
export const ROLLS_PER_ROW_MAX = 50;

// Has the "queue full" notice already fired for the current over-cap episode? (Reset on apply/clear.)
let _overflowNotified = false;

/** Inform everyone (a chat notice) + the GM (a warning), ONCE per over-cap episode, that old rolls are
 *  aging out — so a capped backlog is never silent, even when the neglect nudge is muted. */
async function _notifyQueueOverflow() {
  if (_overflowNotified) return;
  _overflowNotified = true;
  try { await postSavePromptCard({ body: localize("IpQueueOverflow", { max: QUEUE_MAX }), speaker: {} }); }
  catch (e) { /* chat notice is best-effort */ }
  ui.notifications?.warn(localize("IpQueueOverflowGm", { max: QUEUE_MAX }));
}

/**
 * Record a skill roll into the auto-queue. RAW mode only (Simple mode has no per-skill attribution).
 * Called from the cyberpunkSkillRolled hook; relays to the active GM if the roller isn't the GM.
 */
export function recordSkillRoll(payload) {
  if (!ipRawTracking()) return;
  if (!isTrackedActor(payload?.actorId)) return;
  if (isPrimaryGMSession()) return _enqueue(payload);
  else if (game.users.activeGM) game.socket.emit("module.cp2020-augmented", { type: "ipSkillRolled", payload });
}

/**
 * The figures the tracker follows: PLAYER characters — any actor a player owns. The referee's own NPC rolls
 * used to land in the queue beside them, and the pick-lists offered every figure in the world (reported from
 * the table 2026-10-21). An actor no player owns reports nothing and is listed nowhere; the manual add offers
 * the same set. Takes the actor or its id (a relayed row carries the id).
 */
export function isTrackedActor(actorOrId) {
  const actor = typeof actorOrId === "string" ? game.actors?.get(actorOrId) : actorOrId;
  if (!actor) return false;
  const pin = ipTrackedPin(actor);
  if (pin !== null) return pin;
  return !!actor.hasPlayerOwner;
}

/**
 * The referee's explicit pin on the tracked set (actor flag `ipTracked`): `true` tracks a figure no player owns (an
 * NPC the table advances, a debug figure), `false` leaves out a figure a player does own. Absent (`null`) means the
 * ownership rule decides. Table request 2026-11-25: "a way to
 * add or remove players tracked by the IP tracker window".
 */
export function ipTrackedPin(actor) {
  const v = actor?.getFlag?.(SCOPE, "ipTracked");
  return v === true || v === false ? v : null;
}

/** Pin a figure in (`true`), out (`false`), or hand it back to the ownership rule (`null`). */
export async function setIpTracked(actor, value) {
  if (!actor) return false;
  if (value === null || value === undefined) await actor.unsetFlag(SCOPE, "ipTracked").catch(() => {});
  else await actor.setFlag(SCOPE, "ipTracked", value === true);
  return true;
}

/** Every figure the tracked-set dialog may offer: characters and npcs. */
export function trackableActors() {
  return game.actors.filter(a => a.type === "character" || a.type === "npc");
}

/**
 * Whether any IP at all sits on a figure — the pool, a skill's bank or its pending. The ledger lists such a figure
 * even when it is not tracked, so IP can always be seen and cleared: a figure dropped from the tracked set used to
 * vanish from the ledger with its IP still on it.
 */
export function actorCarriesIp(actor) {
  if (!actor) return false;
  if (actorPool(actor) > 0) return true;
  return actor.items.some(s => s.type === "skill" && (skillIp(s) > 0 || skillPending(s) > 0));
}

/** Referee cleanup: zero the pool and every skill's banked + pending IP, one embedded write and one flag write.
 *  Returns what it removed. */
export async function clearActorIp(actor) {
  if (!actor) return null;
  const removed = { pool: actorPool(actor), bank: 0, pending: 0 };
  const updates = [];
  for (const s of actor.items) {
    if (s.type !== "skill") continue;
    const bank = skillIp(s), pend = skillPending(s);
    if (!bank && !pend) continue;
    removed.bank += bank; removed.pending += pend;
    updates.push({ _id: s.id, [`flags.${SCOPE}.ip`]: 0, [`flags.${SCOPE}.ipPending`]: 0 });
  }
  if (updates.length) await actor.updateEmbeddedDocuments("Item", updates);
  if (removed.pool) await actor.setFlag(SCOPE, "ipPool", 0);
  _rerenderTracker();
  return removed;
}

/**
 * The individual rolls behind a queue row, oldest first. A row written before rows carried a `rolls`
 * array is one roll — read it as such rather than migrating the stored queue, which is a transient
 * world setting that empties itself in normal use.
 */
export function queueRolls(row) {
  if (Array.isArray(row?.rolls) && row.rolls.length) return row.rolls;
  if (!row) return [];
  return [{ id: row.id, total: Number(row.total) || 0, ts: Number(row.ts) || 0 }];
}

/**
 * Record one roll into the queue. Rolls of the SAME skill by the SAME character COALESCE into a
 * single row carrying every roll: a player who rolls Handgun eleven times in a fight is one line to
 * rule on, not eleven, and — because the cap counts ROWS — that spree can no longer push anybody
 * else's roll out of the log. The merged row is re-queued at the end so the cap ages rows out by
 * last activity, and its `total`/`ts` track the NEWEST roll, which is what a one-roll row displays
 * and what the tracker sorts on.
 */
async function _enqueue(row) {
  const q = getQueue();
  const roll = { id: foundry.utils.randomID(), total: Number(row.total) || 0, ts: Date.now() };
  const at = q.findIndex(r => r.actorId === row.actorId && r.skillId === row.skillId);
  if (at >= 0) {
    const [existing] = q.splice(at, 1);
    // The roll history behind a row is CAPPED (server-impact audit 2026-09-19): the queue is a world
    // setting rewritten and broadcast on every roll, and the row cap bounds rows, not rolls — a row that
    // kept every roll of a six-month campaign grew the blob without limit. The newest stay; the award is
    // ruled at row level, so the oldest of a long spree carry nothing the GM still needs.
    existing.rolls = queueRolls(existing).concat(roll).slice(-ROLLS_PER_ROW_MAX);
    existing.total = roll.total;
    existing.ts = roll.ts;
    q.push(existing);
  } else {
    q.push({
      id: foundry.utils.randomID(),
      actorId: row.actorId, skillId: row.skillId,
      actorName: row.actorName ?? "", skillName: row.skillName ?? "",
      // Under the auto-baseline model a use is worth the baseline unless the GM says otherwise, so
      // the row arrives already ticked and ✓ (or Enter) is the whole gesture; unticking sticks,
      // because the tick is stored on the row rather than defaulted at paint time.
      total: roll.total, rolls: [roll], ip: 0, success: ipAwardModel() === "autoBaseline", ts: roll.ts
    });
  }
  let overflowed = false;
  while (q.length > QUEUE_MAX) { q.shift(); overflowed = true; }   // FIFO: oldest un-awarded rolls age out
  await setQueue(q);
  _rerenderTracker();
  if (overflowed) await _notifyQueueOverflow();
  await _maybeNudgeNeglect(q.length);
}

/** Remove a queue row without awarding (skip). Active-GM only; a non-active GM relays. */
export async function dismissQueueRow(rowId) {
  if (!isPrimaryGMSession()) { _relayToPrimaryGMSession("ipDismissRow", { rowId }); return; }
  await setQueue(getQueue().filter(r => r.id !== rowId));
  await _rearmQueueNotices();
  _rerenderTracker();
}

/**
 * Drop ONE roll out of a coalesced row — the curation verb inside an opened row, for the junk and
 * the spam that shouldn't count toward what the group is worth. The last roll leaving takes the row
 * with it (an empty group is not a decision anybody can make). Active-GM only; a non-active GM relays.
 */
export async function pruneQueueRoll(rowId, rollId) {
  if (!isPrimaryGMSession()) { _relayToPrimaryGMSession("ipPruneRoll", { rowId, rollId }); return; }
  const q = getQueue();
  const row = q.find(r => r.id === rowId);
  if (!row) return;
  const kept = queueRolls(row).filter(r => r.id !== rollId);
  if (kept.length === queueRolls(row).length) return;
  if (kept.length) {
    const newest = kept.reduce((a, b) => (b.ts > a.ts ? b : a));
    row.rolls = kept;
    row.total = newest.total;
    row.ts = newest.ts;
    await setQueue(q);
  } else {
    await setQueue(q.filter(r => r.id !== rowId));
  }
  await _rearmQueueNotices();
  _rerenderTracker();
}

/** Patch a queue row in place (e.g. the GM-entered IP amount or success tick). Active-GM only; relay. */
export async function updateQueueRow(rowId, patch) {
  if (!isPrimaryGMSession()) { _relayToPrimaryGMSession("ipUpdateRow", { rowId, patch }); return; }
  const q = getQueue();
  const row = q.find(r => r.id === rowId);
  if (!row) return;
  Object.assign(row, patch);
  await setQueue(q);
}

/* --------------------------------------------------------------------- */
/*  Throttle (per-skill awards within an Apply cycle)                     */
/* --------------------------------------------------------------------- */

function getThrottleCounts() {
  try { return foundry.utils.deepClone(game.settings.get(SCOPE, "ipThrottleCounts") || {}); } catch { return {}; }
}
async function setThrottleCounts(c) {
  try { await game.settings.set(SCOPE, "ipThrottleCounts", c); } catch (e) { console.warn(e); }
}
export async function resetThrottle() {
  await setThrottleCounts({});
}

/** Apply the throttle to a proposed award for a skill, updating the per-cycle counter. With
 *  `bypass` (an explicit GM manual add, R6): the reduction is skipped (award = full amount), BUT the
 *  per-cycle counter is STILL incremented exactly as a normal award would — so subsequent automatic
 *  awards throttle as if the manual award had gone through normally (no counter corruption). */
async function _throttleAward(skillId, amount, { bypass = false } = {}) {
  const mode = ipThrottle();
  if (mode === "off" || amount <= 0) return amount;
  const counts = getThrottleCounts();
  const n = Number(counts[skillId]) || 0;
  let award;
  if (bypass) {
    award = amount;                     // explicit GM add: full amount regardless of prior awards...
  } else if (mode === "hardcap") {
    award = n >= 1 ? 0 : amount;
  } else { // diminishing: halve per prior award this cycle, floor 1
    award = Math.max(1, Math.floor(amount / Math.pow(2, n)));
  }
  counts[skillId] = n + 1;              // ...but the cycle counter advances identically either way.
  await setThrottleCounts(counts);
  return award;
}

/* --------------------------------------------------------------------- */
/*  Awarding pending IP                                                   */
/* --------------------------------------------------------------------- */

/**
 * Add pending IP to a skill (GM action). Honors the throttle. Used by the tracker (per row) and the
 * manual add. `amount` is the raw figure the GM entered (or the auto-baseline amount). Pass
 * `{ bypassThrottle: true }` for an explicit GM manual add (R6): the throttle reduction is skipped but
 * the per-cycle counter still advances, so later automatic awards throttle normally.
 */
export async function awardPending(actor, skill, amount, { bypassThrottle = false } = {}) {
  if (!actor || !skill) return false;
  const typed = Math.max(0, Math.floor(Number(amount) || 0));
  const award = await _throttleAward(skill.id, typed, { bypass: bypassThrottle });
  // The throttle silently eating a GM's typed figure reads as a broken button — under "hardcap" the
  // second award for a skill in one cycle comes back as 0 and the row is dropped either way. Say so
  // here, the one place that knows both the number asked for and the number granted.
  if (award < typed) ui.notifications?.warn(localize("IpThrottleReduced", { skill: skill.name, typed, awarded: award }));
  if (award <= 0) return false;
  await skill.setFlag(SCOPE, "ipPending", skillPending(skill) + award);
  return true;
}

/**
 * Resolve one queue row: award its IP (RAW = the typed amount; auto-baseline = baseline on success
 * plus any typed bonus) to the rolled skill's pending, then drop the row.
 */
export async function resolveQueueRow(rowId) {
  if (!isPrimaryGMSession()) { _relayToPrimaryGMSession("ipResolveRow", { rowId }); return; }
  const row = getQueue().find(r => r.id === rowId);
  if (!row) return;
  const actor = game.actors.get(row.actorId);
  const skill = actor?.items.get(row.skillId);
  if (skill) {
    let amount = Number(row.ip) || 0;
    if (ipAwardModel() === "autoBaseline" && row.success) amount += ipAutoBaselineAmount();
    if (amount > 0) await awardPending(actor, skill, amount);
  }
  // Re-read at write time (not the pre-await snapshot): a row enqueued during awardPending's await
  // window must survive — only THIS row is removed. Mirrors dismissQueueRow.
  await setQueue(getQueue().filter(r => r.id !== rowId));
  await _rearmQueueNotices();
  _rerenderTracker();
}

/* --------------------------------------------------------------------- */
/*  Apply (release pending → banked) + reset                              */
/* --------------------------------------------------------------------- */

/**
 * Release all pending IP to banked across every party actor (or one actor if given): for each
 * skill, ip += ipPending, ipPending = 0. Starts a new throttle cycle.
 *
 * Apply APPLIES, and nothing else — it does not touch the queue. A roll nobody has ruled on yet
 * stays queued (and lands in the next cycle's pending when it is finally awarded, which is exactly
 * what the throttle reset here means); a roll that arrives mid-Apply cannot be swallowed either.
 * Discarding queued rolls is a deliberate, counted act of its own — see clearQueue.
 */
export async function applyPending(actor = null) {
  const actors = actor ? [actor] : game.actors.filter(a => a.type === "character" || a.type === "npc");
  let released = 0;
  for (const a of actors) {
    const updates = [];
    for (const skill of a.items) {
      if (skill.type !== "skill") continue;
      const pending = skillPending(skill);
      if (pending <= 0) continue;
      updates.push({
        _id: skill.id,
        [`flags.${SCOPE}.ip`]: skillIp(skill) + pending,
        [`flags.${SCOPE}.ipPending`]: 0,
      });
      released += pending;
    }
    if (updates.length) await a.updateEmbeddedDocuments("Item", updates);
  }
  await resetThrottle();          // a new cycle for the per-skill award counters; the queue stands
  _rerenderTracker();
  ui.notifications?.info(localize("IpApplied", { ip: released }));
  return released;
}

/* --------------------------------------------------------------------- */
/*  Level-up (player self-service, confirm dialog)                        */
/* --------------------------------------------------------------------- */

/**
 * Raise a skill one level, spending the skill's own bank first then the fungible pool (dual-bucket).
 * Shows a confirm dialog. The skill `level` is Tilt's own field and stays on system.*; the IP banks are
 * module flags. Honors the skill lock only for raw hand-editing — leveling via this button is allowed.
 */
export async function levelUpSkill(actor, skill, { confirm = true } = {}) {
  if (!actor || !skill || skill.type !== "skill") return false;
  if (!ipEnabled()) return false;
  const cost = ipCost(skill);
  const bank = skillIp(skill);
  const pool = actorPool(actor);
  const spend = ipSpendBreakdown(bank, pool, cost);   // dual-bucket: bank first, then pool
  if (!spend.affordable) { ui.notifications?.warn(localize("IpNotEnough", { cost, have: bank + pool })); return false; }

  if (confirm) {
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: localize("IpLevelUpTitle", { skill: skill.name }) },
      content: `<p>${localize("IpLevelUpBody", { skill: skill.name, from: Number(skill.system?.level) || 0, to: (Number(skill.system?.level) || 0) + 1, cost })}</p>`,
      yes: { callback: () => true },
      no:  { default: true, callback: () => false },
    });
    if (!ok) return false;
  }

  const newLevel = (Number(skill.system?.level) || 0) + 1;
  const skillUpdate = { "system.level": newLevel };
  if (spend.fromBank > 0) skillUpdate[`flags.${SCOPE}.ip`] = spend.newBank;
  await skill.update(skillUpdate);
  if (spend.fromPool > 0) await actor.setFlag(SCOPE, "ipPool", spend.newPool);
  await postSavePromptCard({
    body: localize("IpLeveledUp", { actor: actor.name, skill: skill.name, level: newLevel, cost }),
    speaker: ChatMessage.getSpeaker({ actor }),
  });
  return true;
}

/** Add IP to the Simple-mode pool (GM). */
export async function addToPool(actor, amount) {
  if (!actor) return false;
  await actor.setFlag(SCOPE, "ipPool", Math.max(0, actorPool(actor) + Math.floor(Number(amount) || 0)));
  return true;
}

/** GM correction: set an actor's fungible IP pool to an absolute value (clamped ≥ 0). */
export async function setActorPool(actor, value) {
  if (!actor) return false;
  await actor.setFlag(SCOPE, "ipPool", Math.max(0, Math.floor(Number(value) || 0)));
  return true;
}

/** GM correction: set a skill's banked IP to an absolute value (clamped ≥ 0). Fixes mis-awards. */
export async function setSkillBank(skill, value) {
  if (!skill || skill.type !== "skill") return false;
  await skill.setFlag(SCOPE, "ip", Math.max(0, Math.floor(Number(value) || 0)));
  return true;
}

/** Per-skill banked IP + pending IP (read for the tracker summary / balances). */
export function pendingForSkill(skill) { return skillPending(skill); }
export function bankForSkill(skill) { return skillIp(skill); }
export function poolForActor(actor) { return actorPool(actor); }

/* --------------------------------------------------------------------- */
/*  Hook + socket registration                                            */
/* --------------------------------------------------------------------- */

export function registerIpHooks() {
  // Local skill-roll hook → auto-queue (RAW mode). The system's rollSkill fires this on the roller's
  // client (a seam — vanilla systems that don't emit it simply get no auto-queue; manual award works).
  Hooks.on("cyberpunkSkillRolled", (payload) => {
    try { recordSkillRoll(payload); } catch (e) { console.warn("cp2020-augmented | IP queue failed", e); }
  });

  // GM-side: receive relayed skill rolls (from players) AND relayed queue mutations (from a non-active
  // GM whose tracker is open) — every queue write funnels through the single active-GM client.
  game.socket.on("module.cp2020-augmented", async (data) => {
    if (!isPrimaryGMSession()) return;
    try {
      switch (data?.type) {
        case "ipSkillRolled": if (isTrackedActor(data.payload?.actorId)) await _enqueue(data.payload); break;
        case "ipDismissRow":  await dismissQueueRow(data.payload?.rowId); break;
        case "ipUpdateRow":   await updateQueueRow(data.payload?.rowId, data.payload?.patch); break;
        case "ipPruneRoll":   await pruneQueueRoll(data.payload?.rowId, data.payload?.rollId); break;
        case "ipResolveRow":  await resolveQueueRow(data.payload?.rowId); break;
        case "ipClearQueue":  await clearQueue(); break;
      }
    } catch (e) { console.warn("cp2020-augmented | IP relay action failed", e); }
  });

  // A remote ipQueue change (the active GM applying a relayed mutation) must re-render a NON-active GM's
  // open tracker. Foundry broadcasts world-setting writes as updateSetting; our own writes already call
  // _rerenderTracker (and the deliberate no-re-render on amount edits stays intact), so skip self-writes.
  Hooks.on("updateSetting", (setting, _changes, _options, userId) => {
    if (userId === game.user.id) return;
    if (setting?.key === `${SCOPE}.ipQueue`) _rerenderTracker();
  });

  // Deleting an actor orphans its queued skill-roll rows (the queue snapshots actorId/name in a world
  // setting, independent of the actor doc), so drop them — else the tracker shows phantom rows for a
  // deleted PC. The active-GM-only write is enforced inside removeActorFromQueue.
  Hooks.on("deleteActor", (actor) => {
    removeActorFromQueue(actor.id).catch(e => console.warn("cp2020-augmented | IP queue prune on actor delete failed", e));
  });
}

import {
  getQueue, queueRolls, pruneOrphanQueue, pruneQueueRoll, updateQueueRow, resolveQueueRow,
  dismissQueueRow, clearQueue, applyPending, resetThrottle, awardPending, addToPool, pendingForSkill,
  bankForSkill, poolForActor, setActorPool, setSkillBank, isTrackedActor, ipTrackedPin, setIpTracked,
  trackableActors, actorCarriesIp, clearActorIp
} from "./ip.js";
import { ipRawTracking, ipAwardModel, ipThrottle, ipAutoBaselineAmount } from "../settings.js";
import { localize } from "../utils.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** How long ago a roll happened, in core's own words ("3 minutes ago"), so the reading is localized
 *  and phrased the way the rest of Foundry phrases it. A clock time is the fallback if core's
 *  helper is unavailable — the roll's total is the load-bearing figure either way. */
function _rollAge(ts) {
  const when = Number(ts) || 0;
  if (!when) return "";
  try { return foundry.utils.timeSince(when); }
  catch (e) { return new Date(when).toLocaleTimeString(); }
}

/**
 * GM IP Tracker (RAW mode) — [[ip-tracker-design]].
 *
 * Shows the auto-queue of skill rolls awaiting an IP decision (each row = actor · skill · result),
 * a column to enter IP (manual model) or tick success (auto-baseline model), plus a manual-add and
 * a per-skill pending summary. "Apply" resolves all rows and releases pending → banked (visible to
 * players), clearing the queue + throttle for a new cycle. GM-only. Pending IP lives in module flags.
 */
export class IpTracker extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "cp-ip-tracker",
    classes: ["cyberpunk", "cp-ip-tracker"],
    // ApplicationV2 reads `resizable` from window.*; the old top-level `resizable: true` was dead
    // config, which is why the tracker shipped without resize handles.
    window: { title: "CYBERPUNK.IpTrackerTitle", resizable: true },
    position: { width: 560, height: 600 },
    actions: {
      ipApply:  IpTracker._onApply,
      ipClear:  IpTracker._onClear,
      ipOpenRow: IpTracker._onOpenRow,
      ipOpenActor: IpTracker._onOpenActor,
      ipPruneRoll: IpTracker._onPruneRoll,
      ipReset:  IpTracker._onReset,
      ipManual: IpTracker._onManual,
      ipAward:  IpTracker._onAward,
      ipSkip:   IpTracker._onSkip,
      ipTracked: IpTracker._onTracked,
      ipClearActor: IpTracker._onClearActor,
    },
  };

  static PARTS = {
    main: { template: "modules/cp2020-augmented/templates/ip/tracker.hbs" },
  };

  /** View state, held on the window rather than in the store, and re-applied on every render — the
   *  queue re-renders on every write, and an open group, an opened character, a half-typed filter or
   *  the figure the GM has been awarding all evening must not blink out from under them. */
  _openRows = new Set();
  _openActors = new Set();
  _filter = "";
  _lastAmount = 0;

  async _prepareContext(_options) {
    const auto = ipAwardModel() === "autoBaseline";
    // Self-heal: drop any rows whose source actor was deleted (e.g. old test-actor debris) before
    // building the list — rerender:false since we're already inside a render.
    await pruneOrphanQueue({ rerender: false });
    const rows = getQueue().map(r => {
      const rolls = queueRolls(r);
      const newest = rolls.reduce((a, b) => (b.ts > a.ts ? b : a), rolls[0] ?? { ts: 0 });
      return {
        ...r,
        count: rolls.length,
        single: rolls.length === 1,
        newestTs: Number(newest?.ts) || 0,
        open: this._openRows.has(r.id),
        // Newest first: a spree is read from its latest roll backwards.
        rolls: rolls.slice().sort((a, b) => b.ts - a.ts).map(x => ({ id: x.id, total: x.total, age: _rollAge(x.ts) })),
        // The totals of a coalesced row, inline on the label in the same order: a GM read "×3" and had to
        // open the row to see what was rolled (reported 2026-10-21).
        totals: rolls.slice().sort((a, b) => b.ts - a.ts).map(x => x.total).join(" · "),
      };
    }).sort((a, b) => b.newestTs - a.newestTs);   // fresh activity stays at the top of the list
    // Forget rows that have since been awarded or discarded, so the open-set can't grow forever.
    this._openRows = new Set(rows.filter(r => r.open).map(r => r.id));

    // GM correction / balances view: one collapsed header per actor (pool + everything banked),
    // opening to the skills that carry IP. Pool + bank are GM-editable; pending is read-only. Player
    // characters only (isTrackedActor) — a figure no player owns is not an IP ledger.
    const balances = [];
    let pendingTotal = 0;
    let bankedTotal = 0;
    let poolTotal = 0;      // the characters' unattributed IP, a store beside the banks (not a pipeline stage)
    // Every tracked figure — and any figure that still CARRIES IP though it is not tracked, so a pool or a
    // bank can always be seen and cleared (a figure dropped from the set used to vanish with its IP on it).
    for (const a of game.actors.filter(x => isTrackedActor(x) || actorCarriesIp(x))) {
      const skills = [];
      let bankTotal = 0;
      for (const s of a.items) {
        if (s.type !== "skill") continue;
        const bank = bankForSkill(s);
        const pend = pendingForSkill(s);
        pendingTotal += pend;
        bankedTotal += bank;
        bankTotal += bank;
        if (bank > 0 || pend > 0) skills.push({ skillId: s.id, skillName: s.name, bank, pending: pend });
      }
      const pool = poolForActor(a);
      poolTotal += pool;
      if (pool > 0 || skills.length) {
        skills.sort((x, y) => x.skillName.localeCompare(y.skillName));
        balances.push({ actorId: a.id, actorName: a.name, pool, bankTotal, skills, open: this._openActors.has(a.id), tracked: isTrackedActor(a) });
      }
    }
    balances.sort((x, y) => x.actorName.localeCompare(y.actorName));
    this._openActors = new Set(balances.filter(b => b.open).map(b => b.actorId));

    return {
      auto,
      simple: !ipRawTracking(),
      throttle: ipThrottle(),
      rows,
      rowCount: rows.length,
      // The amount a row arrives carrying, so ✓ (or Enter) is the whole gesture in the common case.
      // Under the auto-baseline model the row already carries the baseline via its success tick, so
      // the number field stays a pure bonus; under the manual model it repeats the last figure typed.
      prefill: auto ? 0 : this._lastAmount,
      baseline: ipAutoBaselineAmount(),
      balances,
      hasBalances: balances.length > 0,
      pendingTotal,
      bankedTotal,
      poolTotal,
      filter: this._filter,
    };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const root = this.element;
    if (!root) return;
    const rowId = (el) => el.closest("[data-row-id]")?.dataset?.rowId;

    root.querySelectorAll(".cp-ip-amount").forEach(el => {
      el.addEventListener("change", (ev) => {
        const value = Math.max(0, parseInt(ev.currentTarget.value, 10) || 0);
        this._lastAmount = value;            // the next row arrives carrying it
        updateQueueRow(rowId(ev.currentTarget), { ip: value });
      });
      // Enter awards the row being typed into — working a queue is type, Enter, type, Enter.
      el.addEventListener("keydown", async (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault();
        const row = ev.currentTarget.closest("[data-row-id]");
        this._lastAmount = Math.max(0, parseInt(ev.currentTarget.value, 10) || 0);
        await IpTracker._awardRow(row);
      });
    });
    root.querySelectorAll(".cp-ip-success").forEach(el => el.addEventListener("change", (ev) => {
      updateQueueRow(rowId(ev.currentTarget), { success: ev.currentTarget.checked });
    }));

    // Balances filter: a live text match over character AND skill names. Filtering is done on the
    // painted rows rather than by re-rendering, so the box keeps focus and the caret while typing.
    const filter = root.querySelector(".cp-ip-filter");
    if (filter) {
      filter.addEventListener("input", (ev) => {
        this._filter = ev.currentTarget.value;
        this._applyBalanceFilter();
      });
      if (this._filter) this._applyBalanceFilter();
    }
    // GM correction: edit a skill's banked IP or an actor's pool to an absolute value (add or remove).
    // No re-render — the field already shows the typed value, and a re-render would steal focus.
    // Bound HERE, once per render. Until 2026-11-19 these lived inside _applyBalanceFilter, which runs
    // only when the filter box is typed in — so on a fresh window the boxes wrote nothing, and every
    // keystroke in the filter bound them again (table report: "the number wouldn't update").
    root.querySelectorAll(".cp-ip-bank").forEach(el => el.addEventListener("change", async (ev) => {
      const r = ev.currentTarget.closest("[data-skill-id]");
      const actor = game.actors.get(r?.dataset?.actorId);
      const skill = actor?.items.get(r?.dataset?.skillId);
      if (skill) await setSkillBank(skill, ev.currentTarget.value);
    }));
    root.querySelectorAll(".cp-ip-pool").forEach(el => el.addEventListener("change", async (ev) => {
      const actor = game.actors.get(ev.currentTarget.dataset?.actorId);
      if (actor) await setActorPool(actor, ev.currentTarget.value);
    }));
  }

  /**
   * Show only the characters and skills matching the filter box. A character whose own name matches
   * keeps all of their skills; a character kept for a skill match is opened onto just those skills,
   * because a hit you cannot see is the same as no hit. An empty box restores the accordion.
   */
  _applyBalanceFilter() {
    const root = this.element;
    if (!root) return;
    const term = (this._filter || "").trim().toLowerCase();
    for (const block of root.querySelectorAll(".cp-ip-bal-block")) {
      const actorName = (block.dataset.actorName || "").toLowerCase();
      const actorHit = !!term && actorName.includes(term);
      let skillHits = 0;
      for (const skillRow of block.querySelectorAll(".cp-ip-bal-skill")) {
        const hit = !term || actorHit || (skillRow.dataset.skillName || "").toLowerCase().includes(term);
        skillRow.classList.toggle("cp-hidden", !hit);
        if (hit) skillHits++;
      }
      block.classList.toggle("cp-hidden", !!term && !actorHit && skillHits === 0);
      const skills = block.querySelector(".cp-ip-bal-skills");
      if (skills) skills.classList.toggle("cp-hidden", term ? false : !this._openActors.has(block.dataset.actorId));
    }

  }

  // ---------- actions (static, bound by V2 via data-action) ----------

  /** Apply = release pending IP to the players and start a new throttle cycle. It deliberately does
   *  NOT resolve or drop queued rows: rows the GM hasn't ruled on are still theirs to rule on after
   *  an Apply, and can be awarded into the next cycle. Discarding them is _onClear's job. */
  static async _onApply(event, target) {
    await applyPending();
    this.render(false);
  }

  /** Discard every queued roll without awarding anything — the one control that empties the queue,
   *  so it says how many rolls are about to go. */
  static async _onClear(event, target) {
    const count = getQueue().length;
    if (!count) return;
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: localize("IpClearTitle") },
      content: `<p>${localize("IpClearBody", { count })}</p>`,
      yes: { callback: () => true },
      no: { default: true, callback: () => false },
    });
    if (!ok) return;
    await clearQueue();
    this.render(false);
  }

  static async _onReset(event, target) {
    await resetThrottle();
    ui.notifications?.info(localize("IpThrottleReset"));
  }

  static _onManual(event, target) {
    this._manualAdd();
  }

  static async _onAward(event, target) {
    await IpTracker._awardRow(target.closest("[data-row-id]"));
  }

  /** Award one row from what its controls currently show — the ✓ button and the Enter key are the
   *  same act, so they run the same code. The row's own fields are read at press time because a
   *  typed figure that hasn't blurred yet is still the GM's answer. */
  static async _awardRow(row) {
    const rowId = row?.dataset?.rowId;
    if (!rowId) return;
    const amt = row.querySelector(".cp-ip-amount");
    const suc = row.querySelector(".cp-ip-success");
    const patch = {};
    if (amt) patch.ip = Math.max(0, parseInt(amt.value, 10) || 0);
    if (suc) patch.success = suc.checked;
    await updateQueueRow(rowId, patch);
    await resolveQueueRow(rowId);
  }

  /** Open (or close) one character's skill rows in the balances accordion. */
  static _onOpenActor(event, target) {
    const block = target.closest(".cp-ip-bal-block");
    const actorId = block?.dataset?.actorId;
    const skills = block?.querySelector(".cp-ip-bal-skills");
    if (!actorId || !skills) return;
    const open = skills.classList.contains("cp-hidden");
    skills.classList.toggle("cp-hidden", !open);
    block.classList.toggle("cp-ip-bal-open", open);
    if (open) this._openActors.add(actorId); else this._openActors.delete(actorId);
  }

  static async _onSkip(event, target) {
    const rowId = target.closest("[data-row-id]")?.dataset?.rowId;
    await dismissQueueRow(rowId);
  }

  /** Open (or close) a coalesced row's list of individual rolls. The class is toggled in place
   *  rather than re-rendered: an amount the GM has already typed into a neighbouring row keeps its
   *  focus, and the window's own record of what is open carries the state through the next render. */
  static _onOpenRow(event, target) {
    const row = target.closest("[data-row-id]");
    const rowId = row?.dataset?.rowId;
    const list = row?.querySelector(".cp-ip-row-rolls");
    if (!rowId || !list) return;
    const open = list.classList.contains("cp-hidden");
    list.classList.toggle("cp-hidden", !open);
    if (open) this._openRows.add(rowId); else this._openRows.delete(rowId);
  }

  /** Remove one roll from an opened group (curation, not awarding). */
  static async _onPruneRoll(event, target) {
    const rowId = target.closest("[data-row-id]")?.dataset?.rowId;
    const rollId = target.closest("[data-roll-id]")?.dataset?.rollId;
    await pruneQueueRoll(rowId, rollId);
  }


  /** The tracked-set dialog (toolbar). */
  static _onTracked(event, target) {
    this._trackedDialog();
  }

  /** Zero one figure's pool, banks and pending after a confirm — the referee's cleanup for a debug figure or a
   *  mis-award too wide for the boxes. */
  static async _onClearActor(event, target) {
    const actor = game.actors.get(target.closest(".cp-ip-bal-block")?.dataset?.actorId);
    if (!actor) return;
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: localize("IpClearActorTitle", { name: actor.name }) },
      content: `<p>${localize("IpClearActorBody", { name: actor.name })}</p>`,
      yes: { callback: () => true },
      no: { default: true, callback: () => false },
    });
    if (!ok) return;
    const removed = await clearActorIp(actor);
    if (removed) ui.notifications?.info(localize("IpClearedActor", { name: actor.name, ...removed }));
    this.render(false);
  }

  /**
   * Who the tracker follows: one row per character or npc (machines excluded), ticked by the effective rule. Saving
   * writes a PIN only where the tick differs from what ownership says, and clears the pin where it agrees — so a
   * figure left at its default carries no flag, and a player-owned figure later unassigned is tracked no more
   * unless the referee pinned it. Singleton, like the manual add.
   */
  async _trackedDialog() {
    if (_trackedDlg?.rendered) { (_trackedDlg.bringToFront ?? _trackedDlg.bringToTop)?.call(_trackedDlg); return _trackedDlg; }
    const actors = trackableActors().sort((x, y) => x.name.localeCompare(y.name));
    const rows = actors.map(a => {
      const pin = ipTrackedPin(a);
      const noteKey = pin === true ? "IpTrackedPinnedIn" : pin === false ? "IpTrackedPinnedOut" : a.hasPlayerOwner ? "IpTrackedByOwner" : "IpTrackedNoOwner";
      return { id: a.id, name: a.name, tracked: isTrackedActor(a), note: localize(noteKey), title: localize(noteKey + "Tip") };
    });
    const renderTemplate = foundry?.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate;
    const content = await renderTemplate("modules/cp2020-augmented/templates/ip/tracked.hbs", { rows });
    _trackedDlg = new foundry.applications.api.DialogV2({
      window: { title: localize("IpTrackedTitle"), resizable: true },
      position: { width: 420 },
      classes: ["cyberpunk", "cp-ip-tracked-dialog"],
      content,
      buttons: [
        {
          action: "save",
          label: localize("IpTrackedSave"),
          default: true,
          callback: async (ev, btn, dialog) => {
            const boxes = [...dialog.element.querySelectorAll('input[name="tracked"]')];
            for (const box of boxes) {
              const a = game.actors.get(box.value);
              if (!a) continue;
              const wanted = box.checked;
              await setIpTracked(a, wanted === !!a.hasPlayerOwner ? null : wanted);
            }
            this.render(false);
          },
        },
        { action: "cancel", label: localize("Cancel") },
      ],
    });
    await _trackedDlg.render({ force: true });
    return _trackedDlg;
  }

  /** Manual add: pick an actor, then a skill (RAW mode), then an IP amount (or add to the pool in
   *  simple mode). Singleton — re-invoking focuses the open dialog instead of stacking a new one. */
  async _manualAdd() {
    // The same set the queue follows: player characters, not every figure in the world (isTrackedActor).
    const actors = game.actors.filter(a => isTrackedActor(a)).sort((x, y) => x.name.localeCompare(y.name));
    if (!actors.length) { ui.notifications?.warn(localize("IpManualNoPlayers")); return; }
    if (_manualDlg?.rendered) { (_manualDlg.bringToFront ?? _manualDlg.bringToTop)?.call(_manualDlg); return _manualDlg; }   // singleton

    const simple = !ipRawTracking();
    const renderTemplate = foundry?.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate;
    const content = await renderTemplate("modules/cp2020-augmented/templates/ip/manual-add.hbs", {
      simple,
      actorOptions: actors.map(a => ({ value: a.id, label: a.name })),
    });
    _manualDlg = new foundry.applications.api.DialogV2({
      // A bare DialogV2 sizes itself to its shortest field and ships without resize handles — the
      // reported opens-too-small/can't-resize defect — so give it a workable width and real handles.
      window: { title: localize("IpManualTitle"), resizable: true },
      position: { width: 420 },
      classes: ["cyberpunk", "cp-ip-manual-add"],
      content,
      buttons: [
        {
          action: "add",
          label: localize("IpManualAdd"),
          default: true,
          callback: async (ev, btn, dialog) => {
            const r = dialog.element;
            const actor = game.actors.get(r.querySelector('[name="actor"]')?.value);
            const amount = Math.max(1, parseInt(r.querySelector('[name="amount"]')?.value, 10) || 1);
            if (!actor) return;
            // The destination select offers the general pool AND every skill in both modes (table request
            // 2026-11-05); the pool is the simple mode's default, the first skill the RAW mode's.
            const dest = r.querySelector('[name="skill"]')?.value ?? "__pool__";
            const skill = dest === "__pool__" ? null : actor.items.get(dest);
            if (!skill) { await addToPool(actor, amount); }
            else {
              // Explicit GM manual add BYPASSES the anti-grind throttle (R6) — but still records the
              // award in the cycle bookkeeping. Warn if it fails for any other reason (invalid input).
              if (!(await awardPending(actor, skill, amount, { bypassThrottle: true }))) {
                ui.notifications?.warn(localize("IpAwardFailed"));
              }
            }
            this.render(false);
          },
        },
        { action: "cancel", label: localize("Cancel") },
      ],
    });
    await _manualDlg.render({ force: true });

    // Populate the skill <select> AFTER render and keep it in sync with the chosen actor. DialogV2 has
    // no render-callback option, so the old inline `render:` config was silently ignored and the
    // dropdown never filled; wiring it on the live DOM here is the fix.
    {
      const r = _manualDlg.element;
      const actorSel = r?.querySelector('[name="actor"]');
      const skillSel = r?.querySelector('[name="skill"]');
      const fillSkills = () => {
        if (!skillSel) return;
        const a = game.actors.get(actorSel?.value);
        const skills = (a?.items.filter(i => i.type === "skill") ?? []).sort((x, y) => x.name.localeCompare(y.name));
        const pool = document.createElement("option");
        pool.value = "__pool__";
        pool.textContent = localize("IpManualPool");
        skillSel.replaceChildren(pool, ...skills.map(s => {
          const opt = document.createElement("option");
          opt.value = s.id;
          opt.textContent = s.name;
          return opt;
        }));
        // Simple mode keeps the pool as its default; RAW mode defaults to the first skill, the old behaviour.
        skillSel.value = simple || !skills.length ? "__pool__" : skills[0].id;
      };
      actorSel?.addEventListener("change", fillSkills);
      fillSkills();
    }
    return _manualDlg;
  }
}

let _ipTracker = null;
let _manualDlg = null;
let _trackedDlg = null;

/** Open (or focus) the GM IP Tracker. GM-only. */
export function openIpTracker() {
  if (!game.user.isGM) { ui.notifications?.warn(localize("IpTrackerGmOnly")); return; }
  // ApplicationV2 exposes bringToFront (not the V1 bringToTop) — calling bringToTop() here THREW, so
  // re-opening the tracker crashed. Prefer bringToFront, fall back to bringToTop on a V1 host; optional-call.
  if (_ipTracker?.rendered) { (_ipTracker.bringToFront ?? _ipTracker.bringToTop)?.call(_ipTracker); return _ipTracker; }
  _ipTracker = new IpTracker();
  _ipTracker.render(true);
  return _ipTracker;
}

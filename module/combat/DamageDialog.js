/**
 * DamageDialog.js  —  module/combat/DamageDialog.js
 *
 * Preview shows: Roll − SP = after-SP damage (editable by GM)
 * On Apply:      after-SP − BTM = final HP damage (min 1 if penetrated)
 *
 * BTM is intentionally excluded from the preview rows. It represents the
 * character's personal toughness applied at receive-time — not a property
 * of the attack. Showing it per-row would conflate armor and body toughness.
 * BTM is displayed as a summary line below the hit list instead.
 *
 * Cover SP: GM enters the obstacle SP; combined with armor as the outermost
 * layer via the proportional table (CP2020 p.99).
 */

import { ARMOR_MODES, resolveAreaDamagesSync, applyBTM, computeNetDamage, ablateLocationOnce, applyLocationDamage, ablateFlameSoftLayers } from "./DamageApplicator.js";
// One apply = one application: the rows share a severity ledger, which emits one progression card and
// one mortal prompt at the final tier (combat/severity-batch.js).
import { makeSeverityBatch, closeSeverityBatch, severityBatchHandledMortal, severityBatchHandledStun } from "./severity-batch.js";
import { postStunSavePrompt, postDeathSavePrompt, updateTaserState, applyAcidDotState, applyDotFromPayload } from "./save-rolls.js";
import { damageBreakdownRows } from "./damage-breakdown.js";
import { routesToSdp, cyberlimbSdp } from "../mech/cyberlimb.js";
// ⛔ WHOSE CLOCK THE IMPACT SOUND IS ON. This window is clock 3 — it opens after the presentation has
// settled — and the rail has already sounded every round that landed at its measured arrival (clock 2).
// The rail owns the answer so the two cannot disagree; see railSoundedImpacts for the regression that
// left this window sounding a second impact per round, seconds behind the first.
import { railSoundedImpacts } from "../fx/effects.js";
import { requestCoverChew, aimedCoverVerdict, coverChewSummary, AREA_COVER_EXEMPT, COVER_PRESETS } from "./cover.js";
import { localize, localizeParam } from "../utils.js";
// The apply's receipt and the snapshot Undo restores from (user ruling 2026-10-22); the card lock is what
// keeps a shot from being applied twice from two seats.
import { snapshotTarget, postDamageReceipt, actorRefOf } from "./damage-receipt.js";
import { isCardResolved, markCardResolved } from "../card-lock.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Announced (locally, on the client holding the window) when an apply window closes WITHOUT the damage
 * having been applied — the X, the Cancel button, Escape, or any other close that is not the one Apply
 * performs. Carries the payload the window was opened with, and the resolved target.
 *
 * The window deliberately does not know what should happen next: it reports its own dismissal, and the
 * hooks layer decides (damage-hooks.js puts the apply button back on the shot's chat card). Same shape as
 * the other module-local announcements, e.g. SUPPRESSIVE_ZONE_ENTERED_HOOK.
 */
export const DAMAGE_DIALOG_DISMISSED_HOOK = "cp2020-augmented.damageDialogDismissed";

export class DamageDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  constructor(payload, target, { cardMessageId = null, receipt = null, ...options } = {}) {
    super(options);
    this.payload    = payload;
    this.target     = target;
    // The shot's own chat card, when the opener knows it: the lock that refuses a second apply of the
    // same shot (two seats can hold a window for it — the target's controller and the card's Apply).
    this.cardMessageId = cardMessageId;
    // A receipt makes this a READ-ONLY view: the rows come from the receipt, nothing is computed and
    // nothing is written (combat/damage-receipt.js — the card's View control).
    this.receipt = receipt;
    // Applied-close vs dismissed-close. Apply is the ONE close that resolves the shot, and it sets this
    // immediately before asking the window to close; every other route out (X, Cancel, Escape, a close
    // the framework performs) leaves it false and is therefore a dismissal. Read once, in _preClose,
    // which is the single teardown all of those routes pass through. A read-only view is never a
    // dismissal of anything.
    this._damageApplied      = !!receipt;
    this._dismissalAnnounced = false;
    this._overrides = {};   // { flatIndex: after-SP override }
    this._armorMode = null;
    // "" / null = a normal hit; "fire" | "radiation" | "heat". A flame weapon's shot (combat/flame.js) opens as a
    // fire hit, so a fire-rated garment answers with its typed rating and the flame armour rule applies.
    this._damageType = payload?.flame === true ? "fire" : null;
    this._ablate    = null;
    this._coverSP   = 0;
    // WHICH cover object the shot went through. There is no picker control any more: the window
    // shows a typed Cover SP field and nothing else, and the object is identified by the segment
    // auto-detect below. The uuid is internal state, kept because it is the ONLY attribution path
    // left — without it a chewed pool could not be charged to a document. "" = no object known
    // (a hand-typed Cover SP still folds into the math, it just has nothing to debit).
    this._coverZoneUuid = "";
    this._coverRow      = null;   // the detected row snapshot: label / displayLabel / sp / pool / poolMax
    // The segment auto-detect is a ONE-SHOT seed on the first context build — this latch is what
    // keeps a later re-render from re-picking over a value the GM typed.
    this._autoCoverTried = false;
    // ⭐ DID THIS SHOT GET PAST A NAKED WALL? (user report 2026-08-27: aimed fire crossed unvalued
    // move-blocking walls while pattern weapons were stopped by them.) Resolved with the cover seed
    // below, from the same one call, and null until that runs — see `_wallBlocked`.
    this._blockedByWall = null;
    // The cover-only control is a one-shot too, for the ordinary reason a write-once control is: a
    // second press would take a second debit out of the same object for the same damage number.
    this._coverOnlyCharged = false;
  }

  static DEFAULT_OPTIONS = {
    classes:   ["cyberpunk", "dialog", "damage-dialog"],
    tag:       "form",
    window:    { title: "CYBERPUNK.ApplyDamageTitle" },
    position:  { width: 500, height: "auto" },
    resizable: true,
    actions: {
      applyDamage:   DamageDialog._onApply,
      chewCoverOnly: DamageDialog._onChewCoverOnly,
      cancelDialog:  DamageDialog._onCancel,
    },
    form: {
      // No meaningful submit — the Apply button is handled via action.
      handler:        DamageDialog._formHandler,
      submitOnChange: false,
      closeOnSubmit:  false,
    },
  };

  static PARTS = {
    main: { template: "modules/cp2020-augmented/templates/dialog/damage-dialog.hbs" },
  };

  /** A read-only view names itself as the receipt's. */
  get title() {
    return this.receipt ? localize("DamageDlgReceiptTitle") : super.title;
  }

  /**
   * The read-only context: the receipt's rows as they were applied, verbatim — no armour read, no cover
   * seed, no wall verdict, no override box. What the referee asked for ("go back into the same window, if
   * only to see it"): the same window, on the numbers that were written, after the fact.
   */
  _receiptContext() {
    const r = this.receipt;
    const resolvedHits = (r.rows ?? []).map(x => ({
      location: x.location, rawDamage: x.raw, spUsed: x.sp, afterSP: x.afterSP, penetrates: !!x.penetrates,
      sdp: !!x.sdp, overridden: !!x.overridden, btm: Number(r.btm) || 0, breakdownRows: null,
    }));
    return {
      readOnly: true,
      receiptLine: localizeParam("DamageDlgReadOnlyLine", { user: r.appliedByName ?? "" }),
      weaponName: r.weaponName ?? "", targetName: r.targetName ?? "",
      resolvedHits, totalNet: Number(r.totalApplied) || 0, totalSdp: 0, hasSdpRows: resolvedHits.some(h => h.sdp),
      btm: Number(r.btm) || 0, armorMode: r.armorMode ?? "full", ablate: !!r.ablate, armorModes: Object.values(ARMOR_MODES),
      damageType: "", ap: false, coverSP: Number(r.coverSP) || 0, coverRowLabel: "", blockedByWall: false,
      canChewCoverOnly: false, coverOnlyCharged: false, coverOnlyDamage: 0,
    };
  }

  /** The target's token document (payload token first, else the actor's active token). */
  _targetTokenDoc() {
    const tid = this.payload?.targetTokenId;
    const fromId = tid ? canvas?.scene?.tokens?.get(tid) : null;
    return fromId ?? this.target?.getActiveTokens?.(true, true)?.[0] ?? null;
  }

  /** The attacker's token document (payload token first, else the shooter actor's placeable). */
  _attackerTokenDoc() {
    const tid = this.payload?.attackerTokenId;
    const fromId = tid ? canvas?.scene?.tokens?.get(tid) : null;
    if (fromId) return fromId;
    const aid = this.payload?.attackerId ?? this.payload?.actorId;
    if (!aid) return null;
    return canvas?.tokens?.placeables?.find(t => t.actor?.id === aid)?.document ?? null;
  }

  /**
   * ⭐ WAS THIS SHOT STOPPED BY A WALL NOBODY VALUED? Resolved once, lazily, and cached — the preview
   * build normally settles it, and this method is what makes the Apply path safe if it is ever reached
   * without one (a relayed or hand-driven apply). Never re-asks: the answer is a property of where the
   * two figures stood when the shot was resolved, and re-asking after somebody walked would change the
   * verdict under a window the referee is already reading.
   */
  _wallBlocked() {
    if (this._blockedByWall === null) {
      try {
        this._blockedByWall = aimedCoverVerdict(this._attackerTokenDoc(), this._targetTokenDoc()).state === AREA_COVER_EXEMPT;
      } catch (e) { this._blockedByWall = false; }
    }
    return this._blockedByWall === true;
  }

  /**
   * THE SEEDED after-SP FOR ONE ROW, and the seeded penetration beside it — ONE definition, read by the
   * preview and by the Apply, so the number a referee looks at is the number that gets written.
   *
   * ⏪ A NAKED WALL NO LONGER ZEROES THE ROWS (user ruling 2026-10-23: "it blocks you completely and tells
   * you to manually type in damage… I'd rather it let you allow it to pass through and simply use the wall
   * as cover"). The rows are seeded as rolled; the wall the shot crossed is STATED on the window and offered
   * as COVER — the Cover SP field, with the book's "Common Cover SPs" beside it to price the wall from — and
   * the referee applies as rolled, or with the wall's SP folded in. The geometry still answers strictly
   * (cover.js `aimedCoverVerdict`); what changed is that its answer is a note and an offer, not a veto.
   */
  _seededAfterSP(hit) { return hit.damageAfterSP; }
  _seededPenetrates(hit) { return hit.penetrates; }

  async _prepareContext(_options) {
    if (this.receipt) return this._receiptContext();
    const armorMode = this._armorMode ?? game.settings.get("cp2020-augmented", "damageArmorMode");
    // ⏪ `damageAblation` RETIRED 2026-08-29 (settings-trim) — MERGED into `damageArmorMode`: the "full"
    // mode now MEANS SP-with-wear-on-penetration, so the mode alone supplies the DEFAULT. This window's
    // own `input[name='ablate']` checkbox still overrides it per application — that is the point-of-use
    // control the merge preserves.
    const ablate    = this._ablate    ?? (game.settings.get("cp2020-augmented", "damageArmorMode") === "full");

    // Segment auto-detect: FIRST context build only, and it never overrides a value already set —
    // it is purely a starting value, the Cover SP input stays editable. Seeding _coverSP here
    // (before resolveAreaDamagesSync reads it below) means the preview folds the cover on the very
    // first render. There is no world setting in front of this: placing a cover object on the map
    // IS the opt-in, and the segment test returns nothing on a scene that carries none, so a table
    // that never places cover never sees it. It needs an attacker token, so it reaches only shots
    // that came from a fire card — a hand-opened Apply Damage window has no line to test.
    if (!this._autoCoverTried && !this._coverZoneUuid) {
      this._autoCoverTried = true;
      try {
        // ⭐ ONE QUESTION, ONE ANSWER (2026-08-27). `aimedCoverVerdict` returns the rows this shot
        // crossed AND whether an unvalued move-blocking wall stopped it — the second half is the gap the
        // field report found, and asking it here rather than in a second call is what guarantees the
        // seed and the block are decided about the same line.
        const verdict = aimedCoverVerdict(this._attackerTokenDoc(), this._targetTokenDoc());
        this._blockedByWall = verdict.state === AREA_COVER_EXEMPT;
        const picked = verdict.rows[0];
        if (picked) {
          this._coverZoneUuid = picked.uuid;
          // TWO NAMES, ON PURPOSE. `label` is the object's own clean name and is what the wear
          // receipt is written against; `displayLabel` is what this window calls the row, and it
          // carries the per-attack verdict when the row was decided by a roll (an open-topped
          // vehicle covers its riders only part of the time). Folding the verdict into the one name
          // would put it on the wear card too — "Riot 8 — covered this attack (75%) absorbed 12
          // damage" — which is a statement about one attack pasted onto a fact about the vehicle.
          this._coverRow = {
            uuid: picked.uuid, label: picked.label, displayLabel: picked.displayLabel || picked.label,
            sp: picked.sp, pool: picked.pool, poolMax: picked.poolMax, destroyed: picked.destroyed,
            // ⭐ WHICH COVER MODEL THIS ROW IS IN (2026-08-26 — cover.js COVER_MODE_CORE). Carried on the
            // snapshot rather than re-derived, so the ledger, the cover-only control and the card all
            // read the one answer. `structured === false` is CORE cover: it soaks and keeps no pool.
            structured: picked.structured,
          };
          this._coverSP = Math.max(0, Number(picked.sp) || 0);
        }
      } catch (e) { /* auto-pick is best-effort; a typed Cover SP is the fallback */ }
    }
    // Read AFTER the auto-pick so a seeded value reaches both the preview math and the input.
    const coverSP = this._coverSP;

    const rawHits = resolveAreaDamagesSync({
      target:      this.target,
      areaDamages: this.payload.areaDamages,
      ap:            Boolean(this.payload.ap),
      edged:         Boolean(this.payload.edged),
      mono:          Boolean(this.payload.mono),
      armorMultSoft: Number(this.payload.armorMultSoft ?? 1.0),
      armorMultHard: Number(this.payload.armorMultHard ?? 1.0),
      penDamageMult: Number(this.payload.penDamageMult ?? 1.0),
      armorMode,
      ablate,
      coverSP,
      cover: this._coverRow,
      damageType: this._damageType ?? "",
      flame: this.payload.flame === true,
    });

    const btm = Number(this.target.system.stats?.bt?.modifier) || 0;

    const resolvedHits = rawHits.map((hit, i) => {
      const afterSP = this._overrides[i] !== undefined ? this._overrides[i] : this._seededAfterSP(hit);
      const penetrates = this._overrides[i] !== undefined ? hit.penetrates : this._seededPenetrates(hit);
      // A machine-zone (SDP) row exposes its zone's remaining/max pool for the tag tooltip. This is a
      // pure synchronous lookup — cyberlimbSdp reads the same sdp.sum/current pool the seam reduces,
      // and it already covers a full borg's Head/Torso zones as well as ordinary cyberlimbs.
      const pool = hit.sdp ? cyberlimbSdp(this.target, hit.location) : null;
      return {
        ...hit,
        afterSP,
        penetrates,
        overridden:   this._overrides[i] !== undefined,
        btm,   // per-row so the flesh after-SP tooltip needs no fragile parent-path lookup
        sdpRemaining: pool ? pool.current : null,
        sdpMax:       pool ? pool.max : null,
        breakdownRows: this._breakdownRows(hit, btm, afterSP, this._overrides[i] !== undefined),
      };
    });

    // Two honest summaries, each mirroring EXACTLY what Apply does to its row (applyLocationDamage):
    //  - flesh rows → computeNetDamage (BTM subtraction, min-1 floor, head/limb doubling)
    //  - SDP rows   → the structural value a machine zone absorbs: penetrating afterSP, rounded, NO BTM
    const totalNet = resolvedHits.reduce(
      (s, h) => s + (h.sdp ? 0 : computeNetDamage(h.afterSP, btm, h.penetrates, h.location)), 0
    );
    const totalSdp = resolvedHits.reduce(
      (s, h) => s + (h.sdp && h.penetrates ? Math.max(0, Math.round(h.afterSP)) : 0), 0
    );
    const hasSdpRows = resolvedHits.some(h => h.sdp);

    return {
      weaponName:   this.payload.weaponName,
      targetName:   this.target.name,
      resolvedHits,
      totalNet,
      totalSdp,
      hasSdpRows,
      btm,
      armorMode,
      ablate,
      armorModes:   Object.values(ARMOR_MODES),
      damageType:   this._damageType ?? "",
      ap:           Boolean(this.payload.ap),
      coverSP,
      // The picked row's own name, shown beside the Cover SP field. It is the row's statement of what
      // it is — and, when the row was decided by a roll, of which way that roll went. An EXPOSED row
      // carries no SP at all, so it produces no line in the breakdown; this is where it speaks.
      coverRowLabel: this._coverRow?.displayLabel ?? "",
      // ⭐ THE SHOT CROSSED A WALL NOBODY VALUED. Stated on the face of the window and offered as cover
      // (see `_seededAfterSP`): the book's cover table is listed beside the Cover SP field so the wall can
      // be priced in one pick; the rows stay as rolled until it is.
      blockedByWall: this._wallBlocked(),
      wallPresets: this._wallBlocked() ? COVER_PRESETS.map(p => ({ key: p.key, label: p.label, sp: p.sp, selected: Number(p.sp) === Number(coverSP) && coverSP > 0 })) : [],
      // ⭐ THE COVER-ONLY CONTROL, offered only when there is an OBJECT to charge. A hand-typed Cover SP
      // folds into the math but names no document, so there would be nothing for the button to debit.
      // ⛔ NOT OFFERED FOR CORE-MODE COVER. The control debits a structure pool; an SP the GM typed
      // with no structure has none, so the press would write nothing and post nothing — a button that
      // does nothing is worse than no button. (`structured === false` only; a row shape that predates
      // the field, and every vehicle row, keeps the control it already had.)
      canChewCoverOnly: !!this._coverZoneUuid && !this._coverOnlyCharged
        && this._coverRow?.structured !== false,
      coverOnlyCharged: !!this._coverOnlyCharged,
      coverOnlyDamage:  this._rawDamageTotal(),
    };
  }

  /**
   * The RAW damage this window is holding — every row of the payload, before armour, cover or BTM.
   *
   * It is the number the cover-only control charges, and raw is the right number for the same reason
   * the burst ledger uses raw: MM p.58 counts damage RECEIVED against an object's structure. The
   * per-row after-SP overrides are deliberately NOT consulted — they are the GM's edits to what reaches
   * the BODY, and the object was hit by the bullet, not by the remainder.
   */
  _rawDamageTotal() {
    let total = 0;
    for (const hits of Object.values(this.payload?.areaDamages ?? {})) {
      for (const h of (hits ?? [])) total += Number(h?.damage ?? h?.dmg) || 0;
    }
    return Math.max(0, Math.round(total));
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const root = this.element;
    if (!root) return;

    root.querySelector("select[name='armorMode']")?.addEventListener("change", ev => {
      this._armorMode = ev.currentTarget.value;
      this._overrides = {};
      this.render(false);
    });

    root.querySelector("select[name='damageType']")?.addEventListener("change", ev => {
      this._damageType = ev.currentTarget.value;
      this._overrides = {};
      this.render(false);
    });

    root.querySelector("input[name='coverSP']")?.addEventListener("change", ev => {
      const v = Number(ev.currentTarget.value);
      this._coverSP   = (Number.isFinite(v) && v >= 0) ? v : 0;
      this._overrides = {};
      this.render(false);
    });

    // The crossed wall priced from the book's cover table: a pick writes the preset's SP into Cover SP.
    root.querySelector("select[name='wallPreset']")?.addEventListener("change", ev => {
      const v = Number(ev.currentTarget.value);
      if (!Number.isFinite(v) || v < 0) return;
      this._coverSP   = v;
      this._overrides = {};
      this.render(false);
    });

    root.querySelector("input[name='ablate']")?.addEventListener("change", ev => {
      this._ablate = ev.currentTarget.checked;
    });

    // Override stores the after-SP value; BTM applied on Apply
    root.querySelectorAll("input.after-sp-override").forEach(el => {
      el.addEventListener("change", ev => {
        const idx = Number(ev.currentTarget.dataset.hitIndex);
        const val = Number(ev.currentTarget.value);
        if (Number.isFinite(val) && val >= 0) {
          this._overrides[idx] = val;
        } else {
          delete this._overrides[idx];
        }
        this._updateTotalDisplay();
      });
    });
  }

  /**
   * ⏩ THE ASSEMBLY MOVED to `combat/damage-breakdown.js` on 2026-08-28, and this method is what is left
   * of it: one call, so that the window's math line and the AREA CARDS' new per-figure disclosures are
   * rendered by ONE builder and can never state the same hit two ways (user ruling, option A).
   *
   * ⛔ NOTHING ABOUT THIS WINDOW'S RENDERING CHANGED. The body is verbatim at its new site, the argument
   * order is the same, and `hit.sdp` is still what decides the machine-zone branch — the shared function
   * reads it off the row exactly as this did. The regression leg in the keeper reads the window's own
   * rows by value for that reason.
   */
  _breakdownRows(hit, btm, afterSP, overridden) {
    return damageBreakdownRows(hit, btm, afterSP, overridden, !!hit?.sdp);
  }

  _updateTotalDisplay() {
    const root = this.element;
    if (!root || this.receipt) return;
    const armorMode = this._armorMode ?? game.settings.get("cp2020-augmented", "damageArmorMode");
    // ⏪ `damageAblation` MERGED into `damageArmorMode` 2026-08-29 (settings-trim): "full" MEANS wear.
    const ablate    = this._ablate    ?? (game.settings.get("cp2020-augmented", "damageArmorMode") === "full");
    const btm = Number(this.target.system.stats?.bt?.modifier) || 0;
    const base = resolveAreaDamagesSync({
      target:      this.target,
      areaDamages: this.payload.areaDamages,
      ap:            Boolean(this.payload.ap),
      edged:         Boolean(this.payload.edged),
      mono:          Boolean(this.payload.mono),
      armorMultSoft: Number(this.payload.armorMultSoft ?? 1.0),
      armorMultHard: Number(this.payload.armorMultHard ?? 1.0),
      penDamageMult: Number(this.payload.penDamageMult ?? 1.0),
      armorMode,
      ablate,
      coverSP:     this._coverSP,
      cover:       this._coverRow,
      damageType: this._damageType ?? "",
      flame: this.payload.flame === true,
    });
    // Keep the two displayed totals in exact parity with _prepareContext: flesh HP (BTM math) on
    // non-SDP rows, structural SDP (penetrating afterSP, rounded, no BTM) on machine-zone rows.
    let fleshTotal = 0;
    let sdpTotal   = 0;
    base.forEach((hit, i) => {
      // THE SAME TWO SEEDS the preview and the Apply use — this is the live readout, and a total that
      // recomputed a blocked shot's untouched rows at full damage would contradict the column above it.
      const afterSP    = this._overrides[i] !== undefined ? this._overrides[i] : this._seededAfterSP(hit);
      const penetrates = this._overrides[i] !== undefined ? hit.penetrates : this._seededPenetrates(hit);
      if (hit.sdp) {
        sdpTotal += penetrates ? Math.max(0, Math.round(afterSP)) : 0;
      } else {
        fleshTotal += computeNetDamage(afterSP, btm, penetrates, hit.location);
      }
    });
    const el = root.querySelector(".damage-total-value");
    if (el) el.textContent = String(fleshTotal);
    // The SDP total line only renders when the volley has machine-zone rows (hasSdpRows) — guard it.
    const sdpEl = root.querySelector(".damage-sdp-total-value");
    if (sdpEl) sdpEl.textContent = String(sdpTotal);
  }

  /**
   * Record the burst's wear on the cover object it was shot through.
   *
   * The per-round bookkeeping already happened inside the resolver (cover.js makeCoverLedger), so
   * this reads the receipts off the resolved rows rather than re-deriving anything: ONE document
   * write for the whole burst, carrying the round-by-round detail the summary card reports. That
   * split is deliberate — the MATH degrades per round so a broken object stops protecting the
   * rounds behind it, while the WRITE happens once so a six-round burst is one debit and one card.
   * requestCoverChew self-routes: the active GM writes directly, everyone else relays. No-op when
   * the shot went through no object (a hand-typed Cover SP has nothing to charge).
   */
  _chewCoverForBurst(resolvedRows) {
    const summary = coverChewSummary(resolvedRows);
    if (!summary || summary.absorbed <= 0) return;
    requestCoverChew({
      behaviorUuid: summary.uuid,
      // The row's label can name the PART that was crossed (a vehicle's engine block), so it rides
      // along rather than being re-derived from the document on the GM's side.
      label: summary.label,
      damage: summary.absorbed,
      weaponName: String(this.payload?.weaponName || ""),
      rounds: summary.rounds,
      destroyedAtRound: summary.destroyedAtRound,
    });
  }

  static async _onApply(event, target) {
    event.preventDefault();
    if (this.receipt) return;   // a read-only view writes nothing
    // ⛔ ONE APPLY PER SHOT. The window can be held on two seats at once — the target's controller and
    // whoever presses the card's Apply — so the shot's card is stamped on the first apply (the card lock)
    // and a second window for the same shot refuses here rather than writing the rows again.
    const card = this.cardMessageId ? game.messages?.get(this.cardMessageId) : null;
    if (card && isCardResolved(card)) {
      ui.notifications?.warn(localize("DamageDlgAlreadyApplied"));
      this._damageApplied = true;
      this.close();
      return;
    }

    const armorMode = this._armorMode ?? game.settings.get("cp2020-augmented", "damageArmorMode");
    const coverSP   = this._coverSP;
    const btm       = Number(this.target.system.stats?.bt?.modifier) || 0;

    // The per-application checkbox WINS whenever the window rendered one — the point-of-use control.
    // ⏪ `damageAblation` MERGED into `damageArmorMode` 2026-08-29 (settings-trim): with no checkbox to
    // read, the fallback default is "the mode is full", which now MEANS wear-on-penetration.
    const ablateEl = this.element?.querySelector("input[name='ablate']");
    const ablate   = ablateEl ? ablateEl.checked
                              : (this._ablate ?? (game.settings.get("cp2020-augmented", "damageArmorMode") === "full"));

    const rawHits = resolveAreaDamagesSync({
      target:      this.target,
      areaDamages: this.payload.areaDamages,
      ap:            Boolean(this.payload.ap),
      edged:         Boolean(this.payload.edged),
      mono:          Boolean(this.payload.mono),
      armorMultSoft: Number(this.payload.armorMultSoft ?? 1.0),
      armorMultHard: Number(this.payload.armorMultHard ?? 1.0),
      penDamageMult: Number(this.payload.penDamageMult ?? 1.0),
      armorMode,
      ablate,
      coverSP,
      cover: this._coverRow,
      damageType: this._damageType ?? "",
      flame: this.payload.flame === true,
    });

    // Pre-compute all per-hit final values (shared between socket relay and direct paths).
    // computeNetDamage centralizes head doubling (p.103) + the optional Listen Up limb model,
    // so the player-side resolved values match the GM-side and area paths exactly.
    const resolvedHits = rawHits.map((hit, i) => {
      // ⭐ THE SAME TWO SEEDS THE PREVIEW USED (`_seededAfterSP` / `_seededPenetrates`), so a shot the
      // window showed as stopped by a wall is applied as stopped by it — and a row the referee typed
      // over is applied as they typed it, wall or no wall.
      const afterSP    = this._overrides[i] !== undefined ? this._overrides[i] : this._seededAfterSP(hit);
      const penetrates = this._overrides[i] !== undefined ? hit.penetrates : this._seededPenetrates(hit);
      const btmResult = applyBTM(afterSP, btm, penetrates);
      const netDamage = computeNetDamage(afterSP, btm, penetrates, hit.location);
      return { location: hit.location, afterSP, penetrates, btmResult, netDamage };
    });
    const totalApplied = resolvedHits.reduce((s, h) => s + h.netDamage, 0);

    // THE RECEIPT'S OWN ROWS — the arithmetic exactly as this apply is about to write it, per location
    // (combat/damage-receipt.js). Built here for both branches: the direct apply posts it with the
    // snapshot it took; the relay carries it and the GM session, which writes the target, takes the
    // snapshot there and posts.
    const receiptBase = {
      v: 1, targetName: this.target.name, weaponName: String(this.payload.weaponName || ""),
      appliedBy: game.user.id, appliedByName: game.user.name, at: Date.now(),
      armorMode, ablate, coverSP, btm,
      rows: rawHits.map((h, i) => ({
        location: h.location, raw: Number(h.rawDamage) || 0, sp: Number(h.spUsed) || 0,
        afterSP: resolvedHits[i].afterSP, penetrates: !!resolvedHits[i].penetrates, net: resolvedHits[i].netDamage,
        sdp: !!h.sdp, overridden: this._overrides[i] !== undefined,
      })),
      totalApplied, woundBefore: Number(this.target.woundState?.() ?? 0) || 0,
    };
    // The first apply of this shot locks its card (relayed when this client cannot write the card).
    if (this.cardMessageId) markCardResolved(this.cardMessageId, "damageApplied").catch(() => {});

    // ⭐ RESOLVED ONCE, HERE, FOR BOTH BRANCHES — and resolved on THIS client rather than on the GM's,
    // because it is a property of the SHOT (did the rail sound this payload's arrivals?) and this is the
    // client that watched the shot. The relay carries the answer rather than re-asking it: the GM's
    // client may be looking at another scene, where the aimed-at figure resolves to nothing and the same
    // question would answer "no" and sound the impact a second time.
    const railSounded = railSoundedImpacts(this.payload);

    if (!game.user.isGM) {
      // Route through GM socket relay — player cannot write to unowned actor documents
      game.socket.emit("module.cp2020-augmented", {
        type:             "applyDamage",
        mode:             "resolved",
        requesterId:      game.user.id,
        targetActorId:    this.target.id,
        // Unambiguous refs (the module's standard relay shape): a synthetic actor's id collides with its world
        // actor's — the uuid + scene-qualified token keep the GM-side write on the token that was hit.
        targetActorUuid:  this.target.uuid ?? null,
        targetTokenId:    this.payload?.targetTokenId ?? null,
        targetSceneId:    (this.payload?.targetTokenId ? canvas?.tokens?.get(this.payload.targetTokenId)?.document?.parent?.id : null) ?? canvas?.scene?.id ?? null,
        resolvedHits,
        totalApplied,
        // Rides the datagram beside the other per-load statements, for the reason above: the answer is
        // the firing client's to give. A relay emitted before this field existed arrives undefined and
        // the GM side reads it as false, i.e. exactly the behaviour that shipped before.
        fxSilent:         railSounded,
        ablate,
        armorMode,
        damageType:       this._damageType ?? "",
        // A flame weapon's shot (combat/flame.js): the GM side wears the soft layers and ignites regardless.
        flame:            this.payload.flame === true,
        stunSaveOnHit:    Boolean(this.payload.stunSaveOnHit),
        stunSaveMod:      Number(this.payload.stunSaveMod     ?? 0),
        dotEnabled:       Boolean(this.payload.dotEnabled),
        dotTurns:         Number(this.payload.dotTurns        ?? 0),
        dotDamageFormula: String(this.payload.dotDamageFormula || "1d6"),
        dotType:          String(this.payload.dotType         || "acid"),
        // Whether that burn's multiplier diminishes — the fifth field of the same statement, on the
        // datagram for the same reason as the four above it: the GM side seeds the tick's state from
        // what arrives here. A relay emitted before this field existed reads false on arrival, which is
        // the halving that shipped before.
        dotFlat:          Boolean(this.payload.dotFlat),
        // The weapon's own over-time rows and the first hit's rolled damage (2026-09-19): the GM side
        // seeds the acid marker from what arrives here, and a blank-formula row eats with that roll.
        overTime:         Array.isArray(this.payload.overTime) ? this.payload.overTime : [],
        firstHitDamage:   Number(rawHits[0]?.rawDamage) || 0,
        weaponName:       String(this.payload.weaponName      || ""),
        firstHitLocation: rawHits[0]?.location ?? null,
        // The receipt's rows; the GM session that writes the target takes the snapshot and posts the card.
        receiptBase,
      });
      this._chewCoverForBurst(rawHits);
      this._damageApplied = true;   // an applied close — see the flag's note in the constructor
      this.close();
      return;
    }

    // The direct apply: the figure as it stands, before any row is written — what Undo restores.
    const snapshot = snapshotTarget(this.target);

    // GM direct path — route each hit through the shared seam (cyberlimb zones absorb into their SDP,
    // flesh advances the wound track + runs the limb/head severity check). `applied` counts only the
    // flesh HP written, so the notification isn't inflated by damage a cyberlimb soaked.
    // Resolve the actual target token (the shot's payload carries its id) so a destroyed borg core and
    // the post-hit prompts use the RIGHT token, not the first canvas token of a multi-token actor.
    const token = this.payload?.targetTokenId ? (canvas?.tokens?.get(this.payload.targetTokenId) ?? null)
                : (canvas?.tokens?.placeables?.find(t => t.actor === this.target) ?? null);
    let applied = 0;
    // ⭐ THE WINDOW'S ROWS ARE ONE APPLICATION. Every row this Apply writes is one moment of the fight,
    // so they share a severity ledger and produce ONE progression card and ONE mortal prompt between
    // them, at the tier the whole apply finished on (combat/severity-batch.js). It owns the wound-track
    // prompt because the tail at the end of this method is this window's own.
    const severity = makeSeverityBatch({ ownsWoundTrackPrompt: true });
    for (const hit of resolvedHits) {
      // `fxSilent` — the shot's impacts were sounded on arrival; this click must not sound them again.
      const outcome = await applyLocationDamage({ target: this.target, location: hit.location, netDamage: hit.netDamage, structuralDamage: hit.afterSP, penetrates: hit.penetrates, token, fxSilent: railSounded, severityBatch: severity });
      applied += outcome.applied;

      // Ablation gates on the bullet penetrating, not on the doubled HP value.
      if (ablate && armorMode === ARMOR_MODES.FULL && hit.btmResult > 0) {
        await ablateLocationOnce(this.target, hit.location, this._damageType);
      }
      // A flame splash wears every soft layer it touched by 2, whatever the armour mode (combat/flame.js).
      if (this.payload.flame === true) await ablateFlameSoftLayers(this.target, hit.location);
    }
    await closeSeverityBatch(severity);

    await this.target.sheet?.render(false);
    this._chewCoverForBurst(rawHits);
    ui.notifications.info(localizeParam("DamageApplied", { amount: applied, name: this.target.name }));

    // Taser flag must be updated BEFORE the save prompt — threshold calculation reads it. Cyberlimb-
    // routed hits carry no shock/stun (RAW), so they don't accumulate the cumulative-save penalty
    // (mirrors the relay-compute branch's `!routesToSdp` gate).
    if (this.payload.stunSaveOnHit && resolvedHits.some(h => h.penetrates && !routesToSdp(this.target, h.location))) {
      // ⏪ `taserCumPenaltyEnabled` RETIRED 2026-08-29 (settings-trim): firing the round that carries the
      // shock rider is the consent, and a payload without one never reaches this line.
      await updateTaserState(this.target, this.payload);
    }

    // DOT routes by dotType (fire -> HP burn, acid -> armor degradation); see save-rolls.js.
    await applyDotFromPayload(this.target, rawHits[0]?.location ?? null, this.payload, resolvedHits.some(h => h.penetrates), Number(rawHits[0]?.rawDamage) || 0);

    // Gate the stun/death prompt on FLESH HP actually written — a hit fully soaked by a cyberlimb's
    // SDP raises no consciousness check (H7: was `totalApplied`, which counted cyberlimb-soaked damage).
    if (applied > 0) {
      // The event's own stun-save penalty rides the wound prompt (as the area rail has always carried a
      // word's −5): a Throw's −2 arrives here on `stunSaveMod` (martial/melee-contest.js). NOT for a shock
      // rider — its `stunSaveMod` is the taser's per-hit accumulation, read by the threshold itself
      // (updateTaserState above), and carrying it on the card as well would charge it twice.
      await _postSavePrompts(this.target, token, severity, { saveMod: this.payload.stunSaveOnHit ? 0 : (Number(this.payload.stunSaveMod) || 0) });
    }

    // The receipt: the rows as written, the wound state after, and the snapshot Undo restores.
    await postDamageReceipt({
      ...receiptBase, totalApplied: applied, woundAfter: Number(this.target.woundState?.() ?? 0) || 0,
      targetRef: actorRefOf(this.target, this.payload), snapshot,
    }).catch(e => console.warn("cp2020-augmented | damage receipt failed", e));

    this._damageApplied = true;   // an applied close — see the flag's note in the constructor
    this.close();
  }

  /**
   * ⭐ CHARGE THE OBJECT, AND ONLY THE OBJECT (user ruling 2026-08-26, built this batch).
   *
   * The affordance the book has no mechanic for: a referee who wants a shot to land on the cover
   * itself — someone shooting the lock off, a burst walked into a door nobody is standing behind, a
   * called shot at the engine block. The book prints no aimed-miss landing model, so nothing here
   * GUESSES where a missed shot went; the referee says "this went into that object" by pressing this,
   * and the module does the bookkeeping it already knows how to do.
   *
   * ⛔ IT TOUCHES NO ACTOR. No wound track, no armour ablation, no severity ledger, no save prompts —
   * the one write is the structure debit, through the SAME relay every other chew uses
   * (`requestCoverChew`: the active GM writes, everyone else relays), producing the SAME structure card.
   * A DOOR ground to zero swings open through that same path (cover.js `chewCoverWall`), so the
   * affordance needs no door handling of its own.
   *
   * The window is deliberately left OPEN and the button latched instead: charging the object is not
   * resolving the shot, so the referee may still want to Apply to the body afterwards — and because
   * `_damageApplied` stays false, dismissing the window afterwards still hands the shot back to its own
   * card (see `_preClose`), which is what keeps the shot applicable at all.
   */
  static async _onChewCoverOnly(event, target) {
    event?.preventDefault?.();
    if (this._coverOnlyCharged) return;                 // latched: one debit per window
    const uuid = String(this._coverZoneUuid || "");
    if (!uuid) return;                                  // nothing to charge — the control is not offered
    const damage = this._rawDamageTotal();
    if (damage <= 0) { ui.notifications?.warn?.(localize("DamageDlgChewCoverNoDamage")); return; }

    this._coverOnlyCharged = true;
    await requestCoverChew({
      behaviorUuid: uuid,
      // The row's own clean name, for the same reason the burst debit sends it: a vehicle row can be
      // named after the PART the line crossed, and the wear receipt should say so.
      label:      this._coverRow?.label ?? "",
      damage,
      weaponName: String(this.payload?.weaponName || ""),
    });
    ui.notifications?.info?.(localizeParam("DamageDlgChewCoverDone", {
      amount: damage, name: this._coverRow?.displayLabel || this._coverRow?.label || "",
    }));
    this.render(false);   // re-render so the latched control shows as spent
  }

  static _onCancel(event, target) {
    this.close();
  }

  /**
   * The single teardown every close route passes through — the Apply action's own close, the Cancel
   * button, the window's X, Escape, and any close the framework performs. So it is the one honest place
   * to tell an applied close apart from a dismissed one, and the announcement is made here rather than
   * from each button.
   *
   * WHY the announcement exists at all: this window took over the routing for a shot that had a target
   * (PATH A in damage-hooks.js), and that path deliberately does NOT flag the shot's chat card — one
   * path, not both. Dismissing the window used to throw the whole affordance away, so a shot that was
   * not followed through on could not be applied at all afterwards. Announcing the dismissal lets the
   * hooks layer hand the shot back to its own card, which is where the button lived before.
   *
   * Announce-once guard in the same spirit as the sheet-listener bind-once guards: the announcement is
   * an event with a side effect at the other end, so it must not be repeatable by a second teardown pass.
   */
  async _preClose(options) {
    await super._preClose?.(options);
    if (this._dismissalAnnounced) return;
    this._dismissalAnnounced = true;
    if (this._damageApplied) return;
    // The card id rides along for a window that was handed to this seat over the socket: its payload is a
    // copy the hooks layer never saw, so the card can only be found by the id the opener sent.
    Hooks.callAll(DAMAGE_DIALOG_DISMISSED_HOOK, this.payload, this.target, this.cardMessageId);
  }

  /** Satisfy the V2 form contract — real work is in the applyDamage action. */
  static async _formHandler(event, form, formData) {}
}

async function _postSavePrompts(actor, token = null, severityBatch = null, { saveMod = 0 } = {}) {
  const woundState = actor.woundState?.() ?? 0;
  if (woundState === 0) return;
  const tok = token ?? canvas?.tokens?.placeables?.find(t => t.actor?.id === actor.id) ?? null;
  if (woundState >= 4) {
    // The mortal half is the application's ledger's when there is one — offered once, at the tier the
    // apply finished on. Without a ledger this is exactly what it always was.
    if (!severityBatchHandledMortal(severityBatch, actor, tok)) await postDeathSavePrompt(actor, tok);
    // ⭐ AND THE CONSCIOUSNESS QUESTION WITH IT (2026-08-27) — a correction, not a new rule. Both
    // SIBLING rails post the pair at Mortal: save-rolls.js `postSavePrompts` has always done so on
    // p.99's reading (the stun save governs whether the body stays on its feet, the death save whether
    // it survives at all), and damage-hooks.js `_postWoundSavePrompts` was corrected to match. This
    // one asked only whether the figure lived, so a body dropped to Mortal through the apply window
    // was never asked whether it was still standing.
    // ⛔ ONCE, NOT ZERO. The user's once-per-batch ruling (2026-08-27) moved the stun prompt onto the
    // application's ledger where there IS one — so this posts only when the ledger is not carrying it,
    // which is the same test the mortal half above makes and for the same reason. Death first, in the
    // single-target rail's own order: the more urgent question is the one a reader should meet first.
    if (!severityBatchHandledStun(severityBatch, actor, tok)) await postStunSavePrompt(actor, tok, { saveMod });
  } else {
    await postStunSavePrompt(actor, tok, { saveMod });
  }
}

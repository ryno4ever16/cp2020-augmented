import { weaponTypes, meleeAttackTypes, rangedAttackTypes, attackSkills, concealability, availability, reliability, getStatNames, MARTIAL_BONUS_ACTIONS, martialArtIpMultiplier, getCalibers, AMMO_MODIFIERS, modifiersForCaliber, modifierAppliesToCaliber, caliberMatches, normalizeCaliber, getCaliberBox, getAmmoBoxPrice, VEHICLE_TYPE_SUGGESTIONS } from "../lookups.js";
import { canBuyAmmo, applyAmmoModifierUpdate } from "../dialog/buy-ammo.js";
import { serviceModeOf, servicePeriodOf } from "../shop/services.js";
import { formulaHasDice } from "../dice.js";
import { beginCyberwareInstall, isSlottedChip } from "../cyberware/install.js";
import { deleteFieldUpdate, localize, localizeParam, cwHasType, getSkillIndex, pickCwType } from "../utils.js";
import { MECH_PROTECTION_HAZARDS } from "../data/mech-item-data.js";
import { VISION_DEVICE_MODES } from "../mech/vision.js";
import { useConsumable } from "../mech/consumable.js";
import { canRestoreArmor, restoreArmorToCatalog } from "../mech/armor-restore.js";
import { takeDrug, endDrug, drugMarkersFor } from "../mech/drug.js";
import { resetChipChoice } from "../mech/chip-grant.js";
import { isContainer, freeSlots, slotsTakenOf, installedInOf, descendantIds, usedSlots, checkInstall } from "../mech/container.js";
import { createCyberpunkChatMessage, getHtmlElement, getPublicMessageMode, getRichEditorHTML, saveRichEditorHTML, rollToCyberpunkChatMessage } from "../compat.js";
import { findDeployedVehicleActor, deployRequestPending } from "../vehicle/vehicle-deploy-request.js";
import { FACES, FACE_MM, FACE_ACPA, facePatch, resolveVehicleItemFace } from "../vehicle/vehicle-face.js";
import { mmEnabled } from "../settings.js";
import { refuseUnreadableNumberFields, refuseUnreadableFormulaFields, isReadableFormula } from "../form-number-guard.js";

const { HandlebarsApplicationMixin } = foundry.applications.api;
const { ItemSheetV2 } = foundry.applications.sheets;
const { Tabs } = foundry.applications.ux;

/** @extends {foundry.applications.sheets.ItemSheetV2} */
export class CyberpunkItemSheet extends HandlebarsApplicationMixin(ItemSheetV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    classes: ["cyberpunk", "sheet", "item", "flexcol"],
    tag: "form",
    position: {
      width: 520,
      height: 480
    },
    window: {
      resizable: true
    },
    form: {
      submitOnChange: true,
      closeOnSubmit: false
    }
  };

  /** @override */
  static PARTS = {
    form: {
      template: "modules/cp2020-augmented/templates/item/item-sheet.hbs"
    }
  };

  /**
   * Kept empty while the item sheet still uses the legacy monolithic template.
   * Tabs are bound manually in _cpActivateTabs().
   */
  static TABS = {};

  /** @override */
  async _prepareContext(options) {
    const data = await super._prepareContext(options);

    data.item = this.item;
    data.system = this.item.system;
    // Expose flags at top level so the skill martial-art fields can read/write
    // flags.cp2020-augmented.* (his skill DataModel lacks system.isMartialArt/martialBonuses, so on the
    // base system those fields live in module flags — the martial engine reads them there). The module
    // namespace (and martialBonuses) MUST be guaranteed present: the field partials read via the base
    // system's deepLookup helper, which throws on a missing intermediate (e.g. a fresh skill with no
    // cp2020-augmented flags yet).
    const flags = foundry.utils.deepClone(this.item.flags ?? {});
    const cpNs = flags["cp2020-augmented"] ?? {};
    cpNs.martialBonuses = cpNs.martialBonuses ?? {};
    flags["cp2020-augmented"] = cpNs;
    data.flags = flags;
    data.owner = this.item.isOwner;
    data.editable = this.isEditable ?? this.options?.editable ?? false;
    data.cssClass = ["cyberpunk", "sheet", "item"].join(" ");
    data.notesEditing = this._cpNotesEditing ?? false;
    data.isGM = game.user.isGM;
    data.canEditCyberwareHumanity = game.user.isGM
      || game.settings.get("cyberpunk2020", "playersCanEditCyberwareHumanity");
    // P3/P4 special-mechanics fields live on misc gear + cyberware only (the shared footer partial
    // gates on this). Vision-mode options are built here — JS owns data, labels localized.
    // The weapon's over-time rows, one per type at most (RYNO's review, 2026-09-19 night): each row knows
    // whether it is fire — the flat opt-out is drawn only then, acid never halves — and which type the
    // other row already holds, so that option is disabled. Add is offered only while a type is missing.
    // A stored duplicate from before the rule renders (so it can be removed) but is not honoured at
    // hit time (save-rolls.js overTimeEntries keeps the first row of each type).
    if (this.item.type === "weapon") {
      const rows = (Array.isArray(this.item.system?.overTime) ? this.item.system.overTime : [])
        .map((r, i) => ({ i, type: String(r?.type ?? "acid") === "fire" ? "fire" : "acid", turns: Number(r?.turns) || 0, formula: String(r?.formula ?? ""), flat: !!r?.flat }));
      const hasAcid = rows.some((r) => r.type === "acid"), hasFire = rows.some((r) => r.type === "fire");
      data.overTimeRows = rows.map((r) => ({ ...r, isFire: r.type === "fire", acidTaken: r.type !== "acid" && hasAcid, fireTaken: r.type !== "fire" && hasFire }));
      data.overTimeCanAdd = !(hasAcid && hasFire);
    }
    data.mechFieldsEligible = this.item.type === "misc" || this.item.type === "cyberware";
    if (data.mechFieldsEligible) {
      const current = this.item.system?.mechVision?.mode ?? "lowlight";
      data.mechVisionModes = VISION_DEVICE_MODES.map(m => ({
        value: m, selected: m === current,
        label: localize("MechVisionMode" + m.charAt(0).toUpperCase() + m.slice(1))
      }));
      const mp = this.item.system?.mechProtection ?? {};
      data.mechProtectionRows = MECH_PROTECTION_HAZARDS.map(h => ({
        key: h,
        label: localize("MechProtection" + h.charAt(0).toUpperCase() + h.slice(1)),
        immuneLabel: localize("MechProtectionImmune"),
        modLabel: localize("MechProtectionMod"),
        percentLabel: localize("MechProtectionPercent"),
        damageMultLabel: localize("MechProtectionDamageMult"),
        immune: !!mp[h]?.immune,
        mod: Number(mp[h]?.mod) || 0,
        percent: Number(mp[h]?.percent) || 0,
        damageMult: Number(mp[h]?.damageMult) || 0
      }));
      // P5 roll-mod provider: canonical skill names for the block's datalist (the same index the
      // CyberWorkType skill UI uses; cached). Fetched only once the block is enabled — the enable
      // checkbox submit re-renders, so the datalist is there when the fields appear.
      if (this.item.system?.mechRollMods?.enabled) {
        const skills = await getSkillIndex(game.i18n.lang);
        data.mechSkillOptions = skills.map(s => s.name);
      }
      // Q6 container: eligible parent containers on the actor for the "installed in" select — items
      // with free capacity, excluding self + this item's own descendants (no cycles). Cyberware
      // uses its own Module.ParentId UI, so this select is offered for misc gear.
      if (this.item.type === "misc" && this.actor) {
        const items = this.actor.items?.contents ?? [];
        const banned = new Set([this.item.id, ...descendantIds(items, this.item.id)]);
        const selfSlots = slotsTakenOf(this.item);
        const currentParent = installedInOf(this.item);
        const targets = items
          .filter(it => isContainer(it) && !banned.has(it.id))
          .map(it => ({
            id: it.id, name: it.name,
            free: freeSlots(it, items),
            fits: freeSlots(it, items) >= selfSlots || currentParent === it.id
          }))
          .filter(t => t.fits);
        // Unconditionally keep the CURRENT parent in the list even when it no longer qualifies as a
        // container (its capacity was zeroed with this item still installed) — otherwise the select
        // drops the selected option and a routine submit would blank installedIn.
        if (currentParent && !targets.some(t => t.id === currentParent)) {
          const p = items.find(it => it.id === currentParent);
          if (p) targets.push({ id: p.id, name: p.name, free: freeSlots(p, items) });
        }
        targets.sort((a, b) => a.name.localeCompare(b.name));
        data.mechContainerTargets = targets;
        data.mechContainerInstalledIn = currentParent;
      }
      // D4 combat drug: is a dose of THIS drug currently active on the owning actor? Drives the
      // "Wear off now" control (shown only while active); "Take" is always available.
      if (this.item.system?.mechDrug?.enabled && this.actor) {
        data.mechDrugActive = drugMarkersFor(this.actor).some(m => m.itemId === this.item.id);
      }
    }

    switch (this.item.type) {
      case "weapon":
        this._prepareWeapon(data);
        break;

      case "armor":
        this._prepareArmor(data);
        break;

      case "skill":
        this._prepareSkill(data);
        break;

      case "cyberware":
        await this._prepareCyberware(data);
        break;

      case "ammo":
        this._prepareAmmo(data);
        break;

      case "vehicle":
        this._prepareVehicle(data);
        break;

      case "misc":
        // Service classification lives in module flags (the base `misc` DataModel strips unknown
        // system fields). Normalize via the accessors so the settings partial binds/reads the flags.
        data.serviceMode = serviceModeOf(this.item);
        data.servicePeriod = servicePeriodOf(this.item);
        break;

      default:
        break;
    }

    return data;
  }

  /**
   * Vehicle item: speed & range are stored as a RAW value + a unit (mph|kph, mi|km) because CP2020
   * prints vehicles in mixed units. Precompute the converted ("the other unit") values so the sheet
   * can show e.g. "150 kph (93 mph)" without baking a conversion into stored data.
   */
  _prepareVehicle(sheet) {
    const sys = this.item?.system ?? {};
    const MI_PER_KM = 0.621371, KM_PER_MI = 1.609344;
    const sUnit = (sys.speed?.unit === "kph") ? "kph" : "mph";
    const sAltUnit = sUnit === "mph" ? "kph" : "mph";
    const sFactor = sUnit === "mph" ? KM_PER_MI : MI_PER_KM;
    const conv = (v) => Math.round((Number(v) || 0) * sFactor);
    const rUnit = (sys.rangeUnit === "km") ? "km" : "mi";
    const rAltUnit = rUnit === "mi" ? "km" : "mi";
    const rFactor = rUnit === "mi" ? KM_PER_MI : MI_PER_KM;

    // Fuel unit (gal|liters) drives the capacity + efficiency suffixes ("gal"/"mpg" vs "L"/"km/L").
    // Raw designations, same convention as mph/kph — no i18n keys for unit designations.
    const fUnit = (sys.fuel?.unit === "liters") ? "liters" : "gal";

    sheet.veh = {
      speedUnit: sUnit,
      speedAltUnit: sAltUnit,
      speedAlt: {
        max:          conv(sys.speed?.max),
        value:        conv(sys.speed?.value),
        maneuver:     conv(sys.speed?.maneuver),
        acceleration: conv(sys.speed?.acceleration),
        deceleration: conv(sys.speed?.deceleration)
      },
      rangeUnit: rUnit,
      rangeAltUnit: rAltUnit,
      rangeAlt: Math.round((Number(sys.range) || 0) * rFactor),
      speedUnitOptions: { mph: "mph", kph: "kph" },
      rangeUnitOptions: { mi: "mi", km: "km" },
      fuelUnit: fUnit,
      fuelCapSuffix: fUnit === "gal" ? "gal" : "L",
      fuelEffSuffix: fUnit === "gal" ? "mpg" : "km/L",
      // What ONE press of the +/− controls actually does, in the figures this vehicle carries, so
      // the tooltip can state the step rather than describe it. `decFallback` marks the case the
      // handler has always had and the sheet never said out loud: a vehicle with no DEC recorded
      // brakes at its ACC. (User ruling 2026-08-25: tooltips only — no step or granularity change.)
      speedStep: (() => {
        const acc = Number(sys.speed?.acceleration) || 0;
        const dec = Number(sys.speed?.deceleration) || 0;
        return { acc, dec: dec || acc, decFallback: dec === 0 };
      })(),
      // Fuel is DEMOTED in the UI (VEHICLE-SPEC.md §4 — printed on ~1% of vehicles): a locked sheet
      // with no fuel data skips the block; an editable sheet always shows it (data entry).
      showFuel: !!sheet.editable || !!(Number(sys.fuel?.max) || Number(sys.fuel?.value)
        || Number(sys.fuel?.efficiency) || String(sys.fuel?.type ?? "").trim()),
      // Soft-enum suggestions for the class datalist (VEHICLE_TYPE_SUGGESTIONS, module/lookups.js).
      vehicleTypeSuggestions: VEHICLE_TYPE_SUGGESTIONS,
      // Deploy discoverability: the vehicle ACTOR this item is linked to (flags-keyed, rename-proof)
      // — the Deploy row shows "Deployed as X" + Open instead.
      //
      // ⭐ THE LINK IS THE ITEM'S, NOT (ITEM, USER)'S (bug bundle 2026-08-25). It used to be keyed on
      // `createdBy === game.user.id`, so a GM deploying a player's truck left the player's own row
      // still reading "Deploy" — she pressed it, the request was approved, and the world ended up
      // with TWO trucks. `canOpen` is asked separately because "a vehicle exists for this pink slip"
      // and "I am allowed to open it" are different questions, and only the first one may gate a
      // second deploy.
      deployedActor: (() => {
        try {
          const a = findDeployedVehicleActor(sheet.item);
          return a ? { id: a.id, name: a.name, canOpen: a.testUserPermission(game.user, "LIMITED") } : null;
        } catch (e) { return null; }
      })(),
      // A request this client has sent and the GM has not yet answered. Without it the row stayed
      // on "Deploy" through the whole approval round trip and took a second click happily.
      deployPending: (() => {
        try { return deployRequestPending(sheet.item); } catch (e) { return false; }
      })(),
      // The sheet-face designation this pink slip carries — which face a vehicle deployed from it
      // opens on. Same control, same partial, same one table as the vehicle actor's own strip
      // (module/vehicle/vehicle-face.js); see _cpActivateVehicleFaceSelect for the write.
      faceControl: this._cpVehicleFaceControl(sheet)
    };
  }

  /**
   * Render data for the vehicle ITEM's sheet-face strip — the mirror of the actor sheet's, built
   * from the same resolver and the same option table so the two can never offer different faces.
   *
   * Shown even on a locked (compendium) sheet, disabled: what face this pink slip deploys onto is
   * worth reading off a catalog vehicle, it just cannot be changed there.
   */
  _cpVehicleFaceControl(sheet) {
    let mmOn = false;
    try { mmOn = mmEnabled(); } catch (e) { /* settings not ready */ }
    const state = resolveVehicleItemFace(this.item, { mmOn });
    const KEYS = { standard: "Vehicle.FaceStandard", mm: "Vehicle.FaceMM", acpa: "Vehicle.FaceACPA" };
    return {
      show: true,
      domId: this.item.id,
      locked: !sheet.editable,
      value: state.chosen,
      mmGated: state.mmGated,
      derivedOnly: !state.explicit,
      // See the actor sheet's twin: the derived-only line names the face it is showing.
      chosenLabel: localize(KEYS[state.chosen] ?? KEYS.standard),
      options: FACES.map(key => ({
        value: key,
        label: localize(KEYS[key]),
        selected: key === state.chosen,
        disabled: key === FACE_MM && state.mmGated,
      })),
    };
  }

  _prepareSkill(sheet) {
    sheet.stats = withStoredValue(getStatNames(), this.item.system?.stat);
    // Action keys for the per-style bonus editor (shown when the skill is a martial art). Our net-new.
    sheet.martialBonusActions = MARTIAL_BONUS_ACTIONS;
    // The Difficulty Mod box binds the stored `system.diffMod`, which every built-in martial style
    // ships as the neutral 1. While it is neutral the IP cost helper falls back to the module's style
    // table, so the number the box shows and the number the raise is priced at can differ. Surface the
    // table's value as a read-only note so the box stops lying by omission; anything the GM types wins
    // and the note goes away. Nothing is written — this is a display read only.
    const stored = Number(this.item.system?.diffMod);
    const fromTable = martialArtIpMultiplier(this.item);
    sheet.ipMultiplierFromTable = (fromTable !== null && (!Number.isFinite(stored) || stored === 1))
      ? fromTable
      : null;
  }

  _prepareAmmo(sheet) {
    const sys = this.item?.system ?? {};
    const updates = {};
    const setIfMissing = (key, value) => {
      if (sys[key] === null || sys[key] === undefined) updates[`system.${key}`] = value;
    };
    setIfMissing("quantity", 0);
    // Buy-box fields (our net-new): per-item box size/price + manual-quantity lock.
    setIfMissing("boxSize", 0);
    setIfMissing("boxCost", 0);
    setIfMissing("qtyLocked", true);

    setIfMissing("armorMultSoft", 1);
    setIfMissing("armorMultHard", 1);
    setIfMissing("rawDamageMult", 1);
    setIfMissing("penDamageMult", 1);
    setIfMissing("bonusDamageFormula", "");
    setIfMissing("accuracyMod", 0);

    setIfMissing("stunSaveOnHit", false);
    setIfMissing("stunSaveMod", 0);

    setIfMissing("dotEnabled", false);
    setIfMissing("dotTurns", 0);
    setIfMissing("dotDamageFormula", "");

    setIfMissing("blastRadius", 0);
    setIfMissing("blastZones", 4);
    setIfMissing("blastShrapnel", false);
    setIfMissing("blastFullDamageWithin", 1);

    const zones = Math.max(1, Math.min(10, Number(sys.blastZones ?? 4)));

    const defaultMult = (i) => 1 / (2 ** (i + 1));
    if (Array.isArray(sys.blastMultipliers) && sys.blastMultipliers.length && Number(sys.blastMultipliers[0]) === 1) {
      const fixed = sys.blastMultipliers.slice(1);

      while (fixed.length < zones) fixed.push(defaultMult(fixed.length));
      fixed.length = zones;

      updates["system.blastMultipliers"] = fixed;
    }

    if (!sys.blastMultipliers) {
      updates["system.blastMultipliers"] = Array.from({ length: zones }, (_, i) => defaultMult(i));
    } else if (!Array.isArray(sys.blastMultipliers)) {
      const obj = sys.blastMultipliers;
      const arr = Array.from({ length: zones }, (_, i) => {
        const raw = obj[i] ?? obj[String(i)];
        const n = Number(String(raw ?? "").replace(",", "."));
        return Number.isFinite(n) ? n : defaultMult(i);
      });
      updates["system.blastMultipliers"] = arr;
    } else {
      let cur = sys.blastMultipliers.slice();

      if (cur.length && Number(cur[0]) === 1) cur.shift();

      cur = cur.slice(0, zones).map((v, i) => {
        const n = Number(String(v ?? "").replace(",", "."));
        return Number.isFinite(n) ? n : defaultMult(i);
      });

      while (cur.length < zones) cur.push(defaultMult(cur.length));

      const prev = sys.blastMultipliers;
      const changed =
        cur.length !== prev.length ||
        cur.some((v, i) => v !== prev[i]);

      if (changed) {
        updates["system.blastMultipliers"] = cur;
      }
    }

    setIfMissing("spreadMode", "single");
    setIfMissing("spreadDistance", 0);
    setIfMissing("spreadDamageShort", "");
    setIfMissing("spreadDamageMedium", "");
    setIfMissing("spreadDamageLong", "");
    setIfMissing("spreadWidthShort", 1);
    setIfMissing("spreadWidthMedium", 2);
    setIfMissing("spreadWidthLong", 3);

    if (Object.keys(updates).length) {
      this.item.updateSource(updates);
      sheet.system = this.item.system;
    }

    // Weapon type (category of weapon for which the ammunition is intended)
    sheet.ammoReloadTypes = [
      // Bullet weapons.
      "AmmoReloadLightPistolSMG",
      "AmmoReloadMediumPistolSMG",
      "AmmoReloadHeavyPistolSMG",
      "AmmoReloadVeryHeavyPistol",
      "AmmoReloadAssaultRifle",
      "AmmoReloadShotgun",

      // Individual categories
      "AmmoWeaponArrows",
      "AmmoWeaponCrossbowQuarrels",
      "AmmoWeaponAirguns",
      "AmmoWeaponPaintloads",
      "AmmoReloadNeedlegunRounds",
      "AmmoReload20mmCannonRound",
      "AmmoWeaponGauss",
      "AmmoReloadFlamethrower",

      "AmmoReloadGrenades",
      "AmmoReloadRockets",
      "AmmoReloadOther"
    ];

    // Blast zones selector options
    sheet.blastZonesOptions = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => {
        const n = i + 1;
        return [n, n];
      })
    );

    // Indices for rendering multiplier inputs dynamically
    sheet.blastMultiplierIndices = Array.from(
      { length: Math.max(1, Math.min(10, Number(this.item.system?.blastZones ?? 4))) },
      (_, i) => i
    );

    // Two-axis ammo (our net-new): caliber (what weapons accept) + modifier (load). Built-in + custom calibers.
    const calibers = getCalibers();
    sheet.caliberChoices = Object.entries(calibers)
      .map(([id, c]) => ({ value: id, label: (c && c.label) ? c.label : id }))
      .sort((a, b) => a.label.localeCompare(b.label));
    // Modifier dropdown, scoped to this ammo's caliber family (arrow loads never appear on a bullet
    // and vice versa). The currently-stored modifier is always kept in the list so a legacy/mismatched
    // item still shows its value and can be changed away from it.
    const ammoCaliber = this.item.system?.caliber;
    const currentMod = this.item.system?.modifier ?? "standard";
    const validMods = modifiersForCaliber(ammoCaliber);
    if (!validMods.some(([id]) => id === currentMod)) {
      validMods.push([currentMod, AMMO_MODIFIERS[currentMod] ?? { label: currentMod }]);
    }
    sheet.modifierChoices = validMods.map(([id, m]) => ({ value: id, label: (m && m.label) ? m.label : id }));

    // Spread mode selector. "Single" no longer means "never a pattern" on a shotgun cartridge — the
    // pattern is derived from the CALIBER at fire time (spreadModeForAmmo), so a shell left on Single
    // fires buckshot. "Slug" is the value that says single projectile out of a shotgun barrel and is
    // the only way to hold a shell OFF the pattern; it is what the Slug ammo modifier seeds.
    sheet.ammoSpreadModes = [
      { value: "single", localKey: "AmmoSpreadModeSingle" },
      { value: "spread", localKey: "AmmoSpreadModeSpread" },
      { value: "slug",   localKey: "AmmoSpreadModeSlug" }
    ];

    const effectTypes = Array.isArray(sys.effectTypes)
      ? sys.effectTypes
      : (sys.effectTypes ? [sys.effectTypes] : ["None"]);

    const effectKeyMap = {
      None: "AmmoEffect_None",
      CoreMods: "AmmoEffect_CoreMods",
      Stun: "AmmoEffect_Stun",
      DoT: "AmmoEffect_DoT",
      Blast: "AmmoEffect_Blast",
      Spread: "AmmoEffect_Spread"
    };

    sheet.ammoFx = {
      typeLabels: (effectTypes.length ? effectTypes : ["None"])
        .map(t => localize(effectKeyMap[t] ?? "AmmoEffect_None"))
    };
  }

  _prepareWeapon(sheet) {
    const sys = this.item.system ?? {};
    sheet.weaponTypes = withStoredValue(Object.values(weaponTypes).sort(), sys.weaponType);
    const isMelee = this.item.system.weaponType === weaponTypes.melee;
    sheet.isMelee = isMelee;
    sheet.attackTypes = withStoredValue(isMelee ? Object.values(meleeAttackTypes).sort() : Object.values(rangedAttackTypes).sort(), sys.attackType);
    sheet.concealabilities = withStoredValue(Object.values(concealability), sys.concealability);
    sheet.availabilities = withStoredValue(Object.values(availability), sys.availability);
    sheet.reliabilities = withStoredValue(Object.values(reliability), sys.reliability);

    if (this.item.system?.ammoItemId == null) {
      this.item.updateSource({ "system.ammoItemId": "" });
    }

    sheet.ammoChoices = [];
    const ammoOwner = this.item?.parent;

    if (ammoOwner) {
      // The weapon's caliber. ammoType holds the caliber id (e.g. "9mm"); normalize known typos.
      // Our net-new: only show ammo of a matching caliber (blank ammo caliber = wildcard, back-compat).
      const weaponCaliber = normalizeCaliber(this.item.system?.ammoType ?? "");
      const ammoItemsRaw = ammoOwner.itemTypes?.ammo ?? ammoOwner.items.filter(i => i.type === "ammo");
      const ammoItems = ammoItemsRaw
        .filter(a => a.system?.equipped !== false)
        .filter(a => caliberMatches(weaponCaliber, a.system?.caliber ?? ""));
      sheet.ammoChoices = [...ammoItems]
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        .map(a => {
          const cal = String(a.system?.caliber ?? "");
          const tag = cal || String(a.system?.ammoType ?? "");
          const label = tag ? `${a.name} (${tag})` : a.name;
          return { value: a.id, localKey: label };
        });
    }

    const actor = this.item?.parent;
    const wType = this.item.system.weaponType || weaponTypes.pistol;
    const baseKeys = attackSkills[wType] || [];
    const includeMartials = (wType === weaponTypes.melee) && (this.item.system.attackType === meleeAttackTypes.martial);
    const martialKeys = includeMartials ? (actor?.trainedMartials?.() || []) : [];
    const toAttackSkillChoice = (key) => {
      const martialLabel = actor?.getMartialDisplayName?.(key);
      const localized = localize("Skill" + key);
      return {
        value: key,
        label: martialLabel ?? (localized.includes("Skill") ? key : localized)
      };
    };

    sheet.attackSkills = [...baseKeys, ...martialKeys].map(toAttackSkillChoice);

    if (!sheet.attackSkills.length && actor?.itemTypes?.skill) {
      sheet.attackSkills = actor.itemTypes.skill
        .map(skill => ({ value: skill.name, label: skill.name }))
        .sort((a, b) => String(a.label).localeCompare(String(b.label)));
    }
  }

  _prepareArmor(sheet) {
    // Hard/soft classification select. Value "" = "Auto" (getArmorHardness falls back to its
    // name/encumbrance heuristic); "soft"/"hard" force the classification. Labels localized here so
    // the shared select partial renders them directly (JS owns data, labels are i18n).
    sheet.armorTypeChoices = withStoredValue([
      { value: "",     label: localize("ArmorTypeAuto") },
      { value: "soft", label: localize("ArmorTypeSoft") },
      { value: "hard", label: localize("ArmorTypeHard") }
    ], this.item.system?.armorType);
    // Catalog-restore control: offered only to a GM, and only on a copy whose pack entry still
    // resolves — hand-made armor has no catalog to restore from and gets no control at all. The
    // check is a registry/index read, not a document fetch; the numbers are read when it is pressed.
    sheet.canRestoreArmor = game.user.isGM && canRestoreArmor(this.item);
  }

/**
 * Prepares data for the cyberware item sheet template.
 * Gathers option lists, selected values, and labels.
*/
async _prepareCyberware(sheet) {
  const L = (k) => {
    if (game.i18n.has(`CYBERPUNK.${k}`)) return game.i18n.localize(`CYBERPUNK.${k}`);
    if (game.i18n.has(k)) return game.i18n.localize(k);
    return k;
  };

  const sys = this.item?.system ?? {};
  const cwt = sys.CyberWorkType ?? {};
  sheet.cw = sheet.cw ?? {};

  sheet.cw.types = Array.isArray(cwt.Types) && cwt.Types.length
    ? [...cwt.Types]
    : (cwt.Type ? [cwt.Type] : ["Descriptive"]);

  const mapKeyToLoc = (k) => {
    switch (k) {
      case "Descriptive": return game.i18n.localize("CYBERPUNK.CWT_Type_Descriptive");
      case "Characteristic": return game.i18n.localize("CYBERPUNK.CWT_Type_Characteristic");
      case "Armor": return game.i18n.localize("CYBERPUNK.CWT_Type_Armor");
      case "Weapon": return game.i18n.localize("CYBERPUNK.CWT_Type_Weapon");
      case "Implant": return game.i18n.localize("CYBERPUNK.CWT_Type_Implant");
      case "Chip": return game.i18n.localize("CYBERPUNK.CWT_Type_Chip");
      default: return k;
    }
  };
  sheet.cw.typeLabels = sheet.cw.types.map(mapKeyToLoc);
  // A chip is slotted, not implanted — the settings part words its install control accordingly.
  sheet.cw.isChip = isSlottedChip(this.item);

  // Ensure Module exists for bindings
  if (!this.item.system.Module) {
    this.item.updateSource({
      "system.Module": {
        IsModule: false,
        ParentId: "",
        SlotsTaken: 0,
        AllowedParentCyberwareType: ""
      }
    });
  }

  if (this.item.system?.EffectMode == null) {
    this.item.updateSource({ "system.EffectMode": "Permanent" });
  }
  if (this.item.system?.EffectActive == null) {
    this.item.updateSource({ "system.EffectActive": false });
  }

  // Characteristic: stats and checks
  const STAT_KEYS = [
    { key: "int", label: L("IntFull") },
    { key: "ref", label: L("RefFull") },
    { key: "tech", label: L("TechFull") },
    { key: "cool", label: L("CoolFull") },
    { key: "attr", label: L("AttrFull") },
    { key: "luck", label: L("LuckFull") },
    { key: "ma", label: L("MaFull") },
    { key: "bt", label: L("BtFull") },
    { key: "emp", label: L("EmpFull") }
  ];

  const CHECK_KEYS = [
    { key: "Initiative", label: L("CWT_Checks_Initiative") },
    { key: "SaveStun", label: L("CWT_Checks_SaveStun") }
  ];

  const findLabel = (list, key) => list.find((i) => i.key === key)?.label ?? key;

  const statObj = cwt.Stat ?? {};
  sheet.cw.currentStats = Object.keys(statObj).map((k) => ({ key: k, label: findLabel(STAT_KEYS, k) }));
  sheet.cw.statRemain = STAT_KEYS.filter((s) => !(s.key in statObj));

  const checkObj = cwt.Checks ?? {};
  sheet.cw.currentChecks = Object.keys(checkObj).map((k) => ({ key: k, label: findLabel(CHECK_KEYS, k) }));
  sheet.cw.checkRemain = CHECK_KEYS.filter((c) => !(c.key in checkObj));

  // Armor: locations and penalties
  const LOCATION_KEYS = [
    { key: "Head", label: L("Head") },
    { key: "Torso", label: L("Torso") },
    { key: "lArm", label: L("lArm") },
    { key: "rArm", label: L("rArm") },
    { key: "lLeg", label: L("lLeg") },
    { key: "rLeg", label: L("rLeg") }
  ];

  const PENALTY_KEYS = STAT_KEYS;

  const locObj = cwt.Locations ?? {};
  sheet.cw.currentLocations = Object.keys(locObj).map((k) => ({ key: k, label: findLabel(LOCATION_KEYS, k) }));
  sheet.cw.locationRemain = LOCATION_KEYS.filter((l) => !(l.key in locObj));

  const penObj = cwt.Penalties ?? {};
  sheet.cw.currentPenalties = Object.keys(penObj).map((k) => ({ key: k, label: findLabel(PENALTY_KEYS, k) }));
  sheet.cw.penaltyRemain = PENALTY_KEYS.filter((p) => !(p.key in penObj));

  // Skills:
  // - If we have an Actor: use Actor's embedded skill Items (supports custom skills).
  // - If there is no Actor (e.g. compendium/world item): load skills from locale compendiums.
  // IMPORTANT: store selected skills in implants by Skill Item _id (stable across localizations).
  const actorSkills = this.actor?.itemTypes?.skill ?? [];
  const skillsList = actorSkills.length
    ? actorSkills.map((s) => ({ id: s.id, name: s.name }))
    : await getSkillIndex(game.i18n.lang);

  skillsList.sort((a, b) => a.name.localeCompare(b.name));

  sheet.cw.skillOptions = skillsList.map((s) => s.name);
  sheet.cw.hasActor = !!this.actor;

  // Maps used by sheet interaction handlers (name -> id) and for display (id -> name).
  this._cwSkillNameToId = new Map(skillsList.map((s) => [s.name, s.id]));
  this._cwSkillIdToName = new Map(skillsList.map((s) => [s.id, s.name]));

  const resolveSkillLabel = (key) => {
    // Prefer actor's current localized name, if actor has the skill
    const byId = this.actor?.items?.get(key);
    if (byId?.type === "skill") return byId.name;
    // Otherwise resolve via compendium index for current UI language
    return this._cwSkillIdToName.get(key) || key;
  };

  sheet.cw.currentSkills = Object.keys(cwt.Skill ?? {})
    .map((k) => ({ key: k, label: resolveSkillLabel(k) }))
    .sort((a, b) => a.label.localeCompare(b.label));

  sheet.cw.currentChipSkills = Object.keys(cwt.ChipSkills ?? {})
    .map((k) => ({ key: k, label: resolveSkillLabel(k) }))
    .sort((a, b) => a.label.localeCompare(b.label));

  // Q2 choose-chip: once a parameterized chip's "(choose)" key is resolved to a skill, the original
  // ChipSkills map is stashed in a flag — surface a reset so it can be slotted for a different skill.
  sheet.cw.chipChoiceResettable = this.item.getFlag?.("cp2020-augmented", "chipChooseOriginal") !== undefined;

  // Weapon options: from the actor's inventory or from Items
  if (this.actor) {
    sheet.cw.weaponOptions = (this.actor.itemTypes.weapon ?? [])
      .map((w) => ({ id: w.id, name: w.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } else {
    const allItems = Array.from(game.items ?? []);
    sheet.cw.weaponOptions = allItems
      .filter((i) => i.type === "weapon")
      .map((w) => ({ id: w.id, name: w.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // Implant: allowed installation slot
  const bodyAll = [
    { key: "Head", label: L("Head") },
    { key: "Torso", label: L("Torso") },
    { key: "Arm", label: L("Arm") },
    { key: "Leg", label: L("Leg") },
    { key: "Nervous", label: L("Nervous") },
    { key: "Chip", label: L("Chip") }
  ];
  sheet.cw.bodyZones = bodyAll;

  const cwW = this.item.system?.CyberWorkType?.Weapon || {};
  sheet.weaponTypes = withStoredValue(Object.values(weaponTypes).sort(), cwW.weaponType);
  const isMelee = cwW.weaponType === weaponTypes.melee;
  sheet.cwWeaponIsMelee = isMelee;
  sheet.attackTypes = withStoredValue(isMelee ? Object.values(meleeAttackTypes).sort() : Object.values(rangedAttackTypes).sort(), cwW.attackType);
  sheet.concealabilities = withStoredValue(Object.values(concealability), cwW.concealability);
  sheet.availabilities = withStoredValue(Object.values(availability), cwW.availability);
  sheet.reliabilities = withStoredValue(Object.values(reliability), cwW.reliability);

  if (this.item.system?.CyberWorkType?.Weapon?.ammoItemId == null) {
    this.item.updateSource({ "system.CyberWorkType.Weapon.ammoItemId": "" });
  }

  sheet.cwAmmoChoices = [];
  const ammoOwner = this.actor;

  if (ammoOwner) {
    const ammoItemsRaw = ammoOwner.itemTypes?.ammo ?? ammoOwner.items.filter(i => i.type === "ammo");
    const ammoItems = ammoItemsRaw.filter(a => a.system?.equipped !== false);

    sheet.cwAmmoChoices = [...ammoItems]
      .sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .map(a => {
        const ammoType = String(a.system?.ammoType ?? "");
        const label = ammoType ? `${a.name} (${ammoType})` : a.name;
        return { value: a.id, localKey: label };
      });
  }

  const actor = this.item?.parent;
  const baseKeys = attackSkills[cwW.weaponType || weaponTypes.pistol] || [];
  const includeMartials = isMelee && (cwW.attackType === meleeAttackTypes.martial);
  const martialKeys = includeMartials ? (actor?.trainedMartials?.() || []) : [];
  const toAttackSkillChoice = (key) => {
    const martialLabel = actor?.getMartialDisplayName?.(key);
    const localized = localize("Skill" + key);
    return {
      value: key,
      label: martialLabel ?? (localized.includes("Skill") ? key : localized)
    };
  };

  sheet.attackSkills = [...baseKeys, ...martialKeys].map(toAttackSkillChoice);
  
  if (!sheet.attackSkills.length && this.actor) {
    sheet.attackSkills = (this.actor.itemTypes.skill || [])
      .map(skill => ({ value: skill.name, label: skill.name }))
      .sort((a, b) => String(a.label).localeCompare(String(b.label)));
  }

  const TYPE_CHOICES_BASE = [
    { value: "CyberArm", localKey: "CWT_ImplantType_CyberArm" },
    { value: "CyberLeg", localKey: "CWT_ImplantType_CyberLeg" },
    { value: "CyberAudio", localKey: "CWT_ImplantType_CyberAudio" },
    { value: "CyberOptic", localKey: "CWT_ImplantType_CyberOptic" },
    { value: "CyberTorso", localKey: "CWT_ImplantType_CyberTorso" }
  ];

  // Cyberware type normalizer — now the shared utils.pickCwType (single source; the container
  // install-check reuses the same mapping). Aliased locally so the rest of this method is unchanged.
  const pickType = pickCwType;

    // Only module-capable implant base types (no dynamic extras)
    sheet.cw.parentCwTypeChoices = TYPE_CHOICES_BASE;

      sheet.cw.cyberwareTypeSelected = pickType(this.item.system?.cyberwareType) || "";
    sheet.cw.allowedParentCwTypeSelected =
      pickType(this.item.system?.Module?.AllowedParentCyberwareType) ||
      String(this.item.system?.Module?.AllowedParentCyberwareType || "");

    // Implant: free/taken options — the engine's accessors, so this display always agrees with
    // checkInstall enforcement and the actor-sheet badges (they also count non-module children:
    // stowed misc gear, slotted chips).
    const provided = Number(this.item.system?.CyberWorkType?.OptionsAvailable) || 0;
    const used = this.actor ? usedSlots(this.actor.items?.contents || [], this.item.id) : 0;
    sheet.cw.implantSlotsUsed = used;
    sheet.cw.implantSlotsTotal = provided;
    sheet.cw.implantSlotsLeft = Math.max(0, provided - used);

    // Module: host candidates enumerated by the SAME engine gate the drag-install uses
    // (container.checkInstall: module/implant rules, AllowedParent type matching, zone/side,
    // capacity, AND the AcceptsTypes mixed-family mounts the old hand-rolled filter never
    // learned) — so the picker can never offer a host the drop would refuse, and never hides
    // one it would accept. Full hosts are withheld (nothing can be selected into them); the
    // CURRENT host stays listed so the select keeps reflecting reality.
    const isModule = !!this.item.system?.Module?.IsModule;
    if (isModule && this.actor) {
      const all = this.actor.items?.contents || [];
      const current = String(this.item.system?.Module?.ParentId ?? "");
      const leftFor = (p) => freeSlots(p, all);
      sheet.cw.parentImplants = all
        .filter(i => {
          if (i.type !== "cyberware" || i.id === this.item.id) return false;
          // Keep the CURRENT host before the equipped test — an unequipped current host must stay
          // listed so the select keeps its selected option; otherwise a routine submit blanks ParentId.
          if (i.id === current) return true;
          if (!i.system?.equipped) return false;
          return checkInstall(this.item, i, all).ok && leftFor(i) > 0;
        })
        .map(i => ({ id: i.id, name: i.name, left: leftFor(i) }));
    } else {
      sheet.cw.parentImplants = [];
    }
}

  async _ammoSet(path, value) {
    const update = {};
    foundry.utils.setProperty(update, path, value);
    await this.item.update(update);
    this.render(false);
  }
  _resolveSkillKey(query) {
    const q = String(query || "").trim();
    if (!q) return null;

    // Allow pasting a skill _id directly
    const byId = this.actor?.items?.get(q);
    if (byId?.type === "skill") return q;
    if (this._cwSkillIdToName?.has(q)) return q;

    // Exact match by displayed name (from prepared option list)
    const idFromName = this._cwSkillNameToId?.get(q);
    if (idFromName) return idFromName;

    // Fallback: exact name match on actor skills (custom skills)
    const skills = this.actor?.itemTypes?.skill || [];
    const exact = skills.find((s) => s.name === q);
    return exact ? exact.id : null;
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);

    const root = getHtmlElement(this.element);
    if (!root) return;

    this._cpActivateTabs(root);
    this._cpActivateNotesEditor(root);
    this._cpActivateVehicleSpeedControls(root);
    this._cpActivateVehicleDeployControls(root);
    this._cpActivateVehicleFaceSelect(root);
    this._cpActivateBasicItemActions(root);
    this._cpActivateCyberwareBasicControls(root);
    this._cpActivateCyberwareMechanicTypeControls(root);
    this._cpActivateCyberwareSkillSearchControls(root);
    this._cpActivateCyberwareSyncControls(root);
    this._cpActivateCyberwareSiblingRefresh();
    this._cpActivateSkillItemControls(root);

    // Net-new feature controls (not on upstream): ammo system, vehicle-weapon shells,
    // cyberware surgical install, comma-decimal inputs. See the helper block further below.
    this._cpActivateNumericCommaInputs(root);
    this._cpActivateCyberwareInstall(root);
    this._cpActivateVehicleWeaponShellControls(root);
    this._cpActivateAmmoControls(root);
    // Over-time effect rows on a weapon (add / remove / seed-on-type; 2026-09-19).
    this._cpActivateWeaponOverTimeControls(root);
    this._cpActivateMechConsumableControls(root);
    this._cpActivateArmorRestoreControl(root);
  }

  /**
   * The armor catalog-restore button (bind-once, one delegated click handler — the same idiom as
   * the consumable controls above). The engine re-checks the GM tier and the pack source itself, so
   * this handler only has to route the press.
   */
  _cpActivateArmorRestoreControl(root) {
    if (!root?.ownerDocument) return;
    if (this.item.type !== "armor") return;
    if (!this.isEditable) return;
    if (root.dataset.cpArmorRestoreBound === "1") return;
    root.dataset.cpArmorRestoreBound = "1";
    root.addEventListener("click", async (event) => {
      if (!event.target?.closest?.(".cp-armor-restore")) return;
      event.preventDefault();
      await restoreArmorToCatalog(this.item);
    });
  }

  /** P7 consumable Use button + Q2 chip-choice reset — both spend/reset via the mech engines
   *  (bind-once, one delegated click handler). */
  _cpActivateMechConsumableControls(root) {
    if (!root?.ownerDocument) return;
    if (!this.isEditable) return;
    if (root.dataset.cpMechConsumableBound === "1") return;
    root.dataset.cpMechConsumableBound = "1";
    root.addEventListener("click", async (event) => {
      if (event.target?.closest?.(".cp-consumable-reset")) {
        // The referee's "new day": the uses go back to the printed count (table request 2026-11-05).
        event.preventDefault();
        if (!game.user?.isGM) return;
        const max = this.item.system?.mechConsumable?.dosesMax;
        if (max === null || max === undefined) return;
        await this.item.update({ "system.mechConsumable.doses": Math.max(0, Math.floor(Number(max) || 0)) });
        return;
      }
      if (event.target?.closest?.(".cp-consumable-use")) {
        event.preventDefault();
        await useConsumable(this.item);
        return;
      }
      if (event.target?.closest?.(".cp-drug-take")) {
        event.preventDefault();
        await takeDrug(this.item);
        return;
      }
      if (event.target?.closest?.(".cp-drug-end")) {
        event.preventDefault();
        await endDrug(this.item);
        return;
      }
      if (event.target?.closest?.(".cp-chip-choice-reset")) {
        event.preventDefault();
        await resetChipChoice(this.item);
      }
    });
  }

  /**
   * Deploy button (vehicle items): item → vehicle-actor bridge, GM-approved for players.
   *
   * ⭐ THE OPEN BUTTON RE-RESOLVES (bug bundle 2026-08-25). It used to open whatever
   * `data-actor-id` said and do NOTHING AT ALL when that actor had been deleted — a dead control
   * that stayed dead until the sheet was closed and reopened. The id is now a hint: the link is
   * re-read from the item, and a row that turns out to point at nothing says so and reverts itself
   * to Deploy on the spot.
   */
  _cpActivateVehicleDeployControls(root) {
    if (!root?.ownerDocument) return;
    if (this.item.type !== "vehicle" || !this.isEditable) return;
    if (root.dataset.cpVehicleDeployBound === "1") return;
    root.dataset.cpVehicleDeployBound = "1";
    root.addEventListener("click", async (event) => {
      const open = event.target?.closest?.(".cp-vehicle-open");
      if (open) {
        event.preventDefault();
        // The id first (it is the row's own answer), then the live link, so a stale button on a
        // sheet that has not re-rendered yet still lands on the right vehicle.
        const byId = game.actors.get(open.dataset.actorId);
        const actor = (byId?.flags?.["cp2020-augmented"]?.sourceItemUuid === this.item.uuid)
          ? byId
          : findDeployedVehicleActor(this.item);
        if (actor?.testUserPermission(game.user, "LIMITED")) actor.sheet?.render(true);
        else if (!actor) ui.notifications?.warn?.(localize("VehicleDeployLinkGone"));
        else ui.notifications?.warn?.(localizeParam("VehicleDeployNotVisible", { name: actor.name }));
        // Either way the row is repainted from what is true NOW: a vanished vehicle reverts the
        // control to Deploy instead of leaving a button that does nothing.
        this.render();
        return;
      }
      const deploy = event.target?.closest?.(".cp-vehicle-deploy");
      if (!deploy) return;
      event.preventDefault();
      if (deploy.disabled) return;
      const { requestVehicleDeploy } = await import("../vehicle/vehicle-deploy-request.js");
      await requestVehicleDeploy(this.item);
      // Re-render so a GM's direct create flips the row to "Deployed as …" immediately, and a
      // player's sent request flips it to the pending state instead of leaving Deploy armed.
      this.render();
    });
  }

  /**
   * The vehicle ITEM's sheet-face picker — the pink-slip mirror of the actor sheet's strip
   * (module/actor/vehicle-sheet.js `_cpActivateFaceSelect`), down to the capture phase and the
   * ACPA confirm. Both booleans travel in ONE `Item#update` from the one table in vehicle-face.js.
   *
   * CAPTURE phase (the trailing `true`) for the same reason the actor sheet uses it: the sheet root
   * IS the form, so ApplicationV2's submitOnChange listener sits on this very node. The select
   * carries no `name`, so nothing but this handler writes it — but a bubble-phase listener would
   * still let the form's re-render fire underneath an open confirm dialog.
   */
  _cpActivateVehicleFaceSelect(root) {
    if (!root?.ownerDocument) return;
    if (this.item.type !== "vehicle") return;
    if (root.dataset.cpVehicleFaceBound === "1") return;
    root.dataset.cpVehicleFaceBound = "1";
    root.addEventListener("change", async (event) => {
      const sel = event.target?.closest?.("select.cp-veh-face-select");
      if (!sel || !root.contains(sel)) return;
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      if (!this.isEditable) { this.render(); return; }
      const next = String(sel.value ?? "");
      const prev = String(sel.dataset.faceCurrent ?? "");
      if (!FACES.includes(next) || next === prev) return;
      // The ACPA boundary in either direction. On the ITEM it is a statement about what this
      // vehicle IS, and a deploy reads it to decide how the new actor derives Body Value and what
      // "destroyed" means for it — the same reason the actor-side flip confirms.
      if (next === FACE_ACPA || prev === FACE_ACPA) {
        const ok = await foundry.applications.api.DialogV2.confirm({
          window: { title: localize("Vehicle.FaceAcpaConfirmTitle") },
          content: `<p>${localize(next === FACE_ACPA ? "Vehicle.FaceItemAcpaConfirmOn" : "Vehicle.FaceItemAcpaConfirmOff")}</p>`,
          rejectClose: false, modal: true,
        });
        if (!ok) { this.render(); return; }
      }
      await this.item.update(facePatch(next));
    }, true);
  }

  _cpActivateVehicleSpeedControls(root) {
    if (!root?.ownerDocument) return;

    // Always remove a previously-bound handler first, so a sheet that re-renders from editable to
    // locked (e.g. opening the same item out of a locked compendium) un-wires the +/- controls.
    if (this._cpVehicleSpeedRoot && this._cpVehicleSpeedHandler) {
      try {
        this._cpVehicleSpeedRoot.ownerDocument.removeEventListener("click", this._cpVehicleSpeedHandler, true);
      } catch (_) {}
      this._cpVehicleSpeedRoot = null;
      this._cpVehicleSpeedHandler = null;
    }

    // The +/- accel/decel controls write speed.value to the item, so only wire them when the sheet
    // is editable — otherwise a click on a locked compendium item fires item.update() and Foundry
    // warns "you can't modify a locked compendium." (The template also hides them when !editable.)
    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;

    const handler = async (event) => {
      const target = event.target;
      if (!target?.closest) return;

      const control = target.closest(".accel, .decel");
      if (!control) return;
      if (!root.contains(control)) return;
      if (this.item.type !== "vehicle") return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      const readNumber = (selector, path, fallback = 0) => {
        const input = root.querySelector(selector);
        const raw = input?.value ?? foundry.utils.getProperty(this.item.system, path) ?? fallback;
        const value = Number(String(raw).replace(",", "."));
        return Number.isFinite(value) ? value : fallback;
      };

      const current = readNumber('input[name="system.speed.value"]', "speed.value", 0);
      const acceleration = readNumber('input[name="system.speed.acceleration"]', "speed.acceleration", 0);
      // The books print ACC/DEC as separate values — the brake uses deceleration when the
      // vehicle records one, falling back to acceleration (long-standing behavior) when not.
      const deceleration = readNumber('input[name="system.speed.deceleration"]', "speed.deceleration", 0) || acceleration;
      const max = readNumber('input[name="system.speed.max"]', "speed.max", current);

      const isDecel = control.classList.contains("decel");
      const rawNext = isDecel ? current - deceleration : current + acceleration;
      const upperLimit = Number.isFinite(max) ? max : rawNext;
      const next = Math.max(0, Math.min(rawNext, upperLimit));

      const valueInput = root.querySelector('input[name="system.speed.value"]');
      if (valueInput) valueInput.value = String(next);

      await this.item.update({ "system.speed.value": next }, { render: false });
      await this.render({ force: true });
    };

    root.ownerDocument.addEventListener("click", handler, true);

    this._cpVehicleSpeedRoot = root;
    this._cpVehicleSpeedHandler = handler;
  }

  _cpActivateTabs(root) {
    const nav = root.querySelector(".sheet-tabs");
    const body = root.querySelector(".sheet-body");
    if (!nav || !body) return;

    const activeTab =
      this._cpActiveTab
      ?? nav.querySelector("[data-tab].active")?.dataset.tab
      ?? body.querySelector(".tab.active")?.dataset.tab
      ?? "settings";

    nav.addEventListener("click", async (event) => {
      const target = event.target?.closest?.("[data-tab]");
      if (!target) return;

      const nextTab = target.dataset.tab || "settings";

      if (this._cpNotesEditing && nextTab !== "notes") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();

        await this._cpExitNotesEditing(root, { render: false });
        this._cpActiveTab = nextTab;

        await this.render({ force: true });
        return;
      }

      this._cpActiveTab = nextTab;
    }, true);

    const tabs = new Tabs({
      navSelector: ".sheet-tabs",
      contentSelector: ".sheet-body",
      initial: activeTab
    });

    tabs.bind(root);
    tabs.activate(activeTab, false);

    this._cpTabs = tabs;
  }

  /* NOTE: this class used to override _onPosition to stamp an inline
   * `.sheet-body { height: <window height - 192>px }`. That is gone. It only ran when the
   * window's POSITION changed, so the fresh .sheet-body produced by every re-render (the
   * Notes "Edit" click is one) carried no height at all and the tab collapsed; and the 192
   * was a hard-coded stand-in for the header+tab-bar height. The sheet's height chain is
   * CSS now (`.cp-item-sheet-root` / `.sheet-body` in css/cp2020-augmented.css), which
   * survives re-renders and measures the real header instead of guessing it. */

  _cpActivateBasicItemActions(root) {
    if (!root?.addEventListener) return;
    if (root.dataset.cpBasicItemActionsBound === "1") return;

    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;

    // Set the bind-once flag only once we're actually binding. A read-only first render must NOT claim
    // it — otherwise a later editable render is skipped by the guard above and the roll/humanity
    // handlers never bind (dead buttons until close+reopen). This matches the guard order the module's
    // own _cpActivate* helpers already use + document below. (F6)
    root.dataset.cpBasicItemActionsBound = "1";

    root.addEventListener("click", async (event) => {
      const target = event.target;
      if (!target?.closest) return;

      const itemRoll = target.closest(".item-roll");
      if (itemRoll) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();

        await this.item.roll();
        return;
      }

      const humanityRoll = target.closest(".humanity-cost-roll");
      if (humanityRoll) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();

        await this._cpRollHumanityCost();
      }
    }, true);
  }

  async _cpRollHumanityCost() {
    if (this.item.type !== "cyberware") return;

    const cyber = this.item;
    const hc = cyber.system?.humanityCost;
    let loss = 0;
    let roll = null;

    if (formulaHasDice(hc)) {
      roll = await new Roll(hc).evaluate();
      loss = roll?.total ? roll.total : 0;
    } else {
      const num = Number(hc);
      loss = Number.isFinite(num) ? num : 0;
    }

    await cyber.update({ "system.humanityLoss": loss });

    const actor = cyber.actor ?? null;
    const speaker = ChatMessage.getSpeaker(actor ? { actor } : {});
    const messageMode = getPublicMessageMode();

    if (roll) {
      await rollToCyberpunkChatMessage(
        roll,
        {
          speaker,
          flavor: game.i18n.format("CYBERPUNK.Chat.HumanityRollFlavor", {
            actor: actor?.name ?? game.user.name,
            item: cyber.name
          })
        },
        { messageMode }
      );

      return;
    }

    await createCyberpunkChatMessage({
      speaker,
      content: game.i18n.format("CYBERPUNK.Chat.HumanityLossSet", {
        actor: actor?.name ?? game.user.name,
        item: cyber.name,
        loss
      })
    }, { messageMode });
  }

  _cpRemoveCyberwareBasicListeners() {
    try {
      if (this._cpCyberwareBasicControlsRoot && this._cpCyberwareBasicAddHandler) {
        this._cpCyberwareBasicControlsRoot.removeEventListener("change", this._cpCyberwareBasicAddHandler, true);
      }

      if (this._cpCyberwareBasicControlsRoot && this._cpCyberwareBasicRemoveHandler) {
        this._cpCyberwareBasicControlsRoot.removeEventListener("click", this._cpCyberwareBasicRemoveHandler, true);
      }
    } catch (_) {}

    this._cpCyberwareBasicControlsRoot = null;
    this._cpCyberwareBasicAddHandler = null;
    this._cpCyberwareBasicRemoveHandler = null;
  }

  async _cpUpdateCyberwareDocument(update) {
    const actor = this.item.actor ?? this.actor ?? null;

    if (actor) {
      await actor.updateEmbeddedDocuments("Item", [
        { _id: this.item.id, ...update }
      ], { render: false });
    } else {
      await this.item.update(update, { render: false });
    }

    await this._cpRenderCyberwareDependentSheets(actor);
  }

  async _cpRenderCyberwareDependentSheets(actor = null) {
    const owner = actor ?? this.item.actor ?? this.actor ?? null;

    await this._cpRenderOpenSheet(owner);
    await this.render({ force: true });
  }

  async _cpSetCyberwarePath(path, value) {
    const update = {};
    foundry.utils.setProperty(update, path, value);
    await this._cpUpdateCyberwareDocument(update);
  }

  async _cpDeleteCyberwarePath(path) {
    await this._cpUpdateCyberwareDocument(deleteFieldUpdate(path));
  }

  _cpGetCyberwareMountPolicyList() {
    const mountPolicy = this.item.system?.CyberWorkType?.MountPolicy;
    if (Array.isArray(mountPolicy)) return [...mountPolicy];
    if (mountPolicy) return [mountPolicy];
    return [];
  }

  _cpActivateCyberwareBasicControls(root) {
    this._cpRemoveCyberwareBasicListeners();

    if (!root?.addEventListener) return;
    if (this.item.type !== "cyberware") return;

    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;

    const addSelectSelector = [
      "select.cw-add-stat",
      "select.cw-add-check",
      "select.cw-add-location",
      "select.cw-add-penalty",
      "select.cw-add-mountpolicy"
    ].join(", ");

    const removeControlSelector = [
      ".cw-remove-stat",
      ".cw-remove-check",
      ".cw-remove-skill",
      ".cw-remove-location",
      ".cw-remove-penalty",
      ".cw-remove-mount"
    ].join(", ");

    const addHandler = async (event) => {
      const select = event.target?.closest?.(addSelectSelector);
      if (!select || !root.contains(select)) return;

      const key = String(select.value ?? "");
      if (!key) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      try {
        if (select.matches("select.cw-add-stat")) {
          await this._cpSetCyberwarePath(`system.CyberWorkType.Stat.${key}`, 0);
          return;
        }

        if (select.matches("select.cw-add-check")) {
          const checks = foundry.utils.duplicate(this.item.system?.CyberWorkType?.Checks || {});
          if (checks[key] == null) checks[key] = 0;
          await this._cpSetCyberwarePath("system.CyberWorkType.Checks", checks);
          return;
        }

        if (select.matches("select.cw-add-location")) {
          await this._cpSetCyberwarePath(`system.CyberWorkType.Locations.${key}`, 0);
          return;
        }

        if (select.matches("select.cw-add-penalty")) {
          await this._cpSetCyberwarePath(`system.CyberWorkType.Penalties.${key}`, 0);
          return;
        }

        if (select.matches("select.cw-add-mountpolicy")) {
          const list = this._cpGetCyberwareMountPolicyList();
          if (!list.includes(key)) list.push(key);
          await this._cpSetCyberwarePath("system.CyberWorkType.MountPolicy", list);
        }
      } finally {
        select.value = "";
      }
    };

    const removeHandler = async (event) => {
      const control = event.target?.closest?.(removeControlSelector);
      if (!control || !root.contains(control)) return;

      const key = String(control.dataset.key ?? "");
      if (!key) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      if (control.matches(".cw-remove-stat")) {
        await this._cpDeleteCyberwarePath(`system.CyberWorkType.Stat.${key}`);
        return;
      }

      if (control.matches(".cw-remove-check")) {
        await this._cpDeleteCyberwarePath(`system.CyberWorkType.Checks.${key}`);
        return;
      }

      if (control.matches(".cw-remove-skill")) {
        await this._cpDeleteCyberwarePath(`system.CyberWorkType.Skill.${key}`);
        return;
      }

      if (control.matches(".cw-remove-location")) {
        await this._cpDeleteCyberwarePath(`system.CyberWorkType.Locations.${key}`);
        return;
      }

      if (control.matches(".cw-remove-penalty")) {
        await this._cpDeleteCyberwarePath(`system.CyberWorkType.Penalties.${key}`);
        return;
      }

      if (control.matches(".cw-remove-mount")) {
        const list = this._cpGetCyberwareMountPolicyList().filter((value) => value !== key);
        await this._cpSetCyberwarePath("system.CyberWorkType.MountPolicy", list);
      }
    };

    root.addEventListener("change", addHandler, true);
    root.addEventListener("click", removeHandler, true);

    this._cpCyberwareBasicControlsRoot = root;
    this._cpCyberwareBasicAddHandler = addHandler;
    this._cpCyberwareBasicRemoveHandler = removeHandler;
  }

  _cpRemoveCyberwareMechanicTypeListeners() {
    try {
      if (this._cpCyberwareMechanicTypeRoot && this._cpCyberwareMechanicTypeClickHandler) {
        this._cpCyberwareMechanicTypeRoot.removeEventListener("click", this._cpCyberwareMechanicTypeClickHandler, true);
      }

      if (this._cpCyberwareMechanicTypeRoot && this._cpCyberwareMechanicTypeChangeHandler) {
        this._cpCyberwareMechanicTypeRoot.removeEventListener("change", this._cpCyberwareMechanicTypeChangeHandler, true);
      }

      if (this._cpCyberwareMechanicTypeDocument && this._cpCyberwareMechanicTypeDocumentClickHandler) {
        this._cpCyberwareMechanicTypeDocument.removeEventListener("click", this._cpCyberwareMechanicTypeDocumentClickHandler, true);
      }
    } catch (_) {}

    this._cpCyberwareMechanicTypeRoot = null;
    this._cpCyberwareMechanicTypeClickHandler = null;
    this._cpCyberwareMechanicTypeChangeHandler = null;
    this._cpCyberwareMechanicTypeDocument = null;
    this._cpCyberwareMechanicTypeDocumentClickHandler = null;
  }

  _cpActivateCyberwareMechanicTypeControls(root) {
    this._cpRemoveCyberwareMechanicTypeListeners();

    if (!root?.addEventListener) return;
    if (this.item.type !== "cyberware") return;

    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;

    root.querySelectorAll(".cw-ms").forEach((menuRoot) => {
      menuRoot.closest(".field")?.classList.add("cw-ms-field");
    });

    const clearMenu = (menuRoot) => {
      if (!menuRoot) return;

      menuRoot.classList.remove("open");
      menuRoot.classList.remove("drop-up");
    };

    const closeOpenMenus = (except = null) => {
      root.querySelectorAll(".cw-ms.open").forEach((menuRoot) => {
        if (menuRoot !== except) clearMenu(menuRoot);
      });
    };

    const closeAllMenus = () => {
      root.querySelectorAll(".cw-ms.open").forEach((menuRoot) => clearMenu(menuRoot));
    };

    const updateMenuPlacement = (trigger, menuRoot, menu) => {
      menuRoot.classList.remove("drop-up");

      const view = root.ownerDocument?.defaultView ?? window;
      const viewportHeight = view.innerHeight ?? document.documentElement.clientHeight;
      const scrollRoot = trigger.closest?.(".window-content");
      const scrollRect = scrollRoot?.getBoundingClientRect?.();
      const triggerRect = trigger.getBoundingClientRect();

      const clipTop = Math.max(0, scrollRect?.top ?? 0);
      const clipBottom = Math.min(viewportHeight, scrollRect?.bottom ?? viewportHeight);

      const spaceAbove = triggerRect.top - clipTop;
      const spaceBelow = clipBottom - triggerRect.bottom;
      const menuHeight = Math.min(menu.scrollHeight || 240, 240);

      const dropUp = spaceBelow < menuHeight + 8 && spaceAbove > spaceBelow;
      menuRoot.classList.toggle("drop-up", dropUp);
    };

    const clickHandler = (event) => {
      const target = event.target;
      if (!target?.closest) return;

      const trigger = target.closest(".cw-ms-trigger");
      if (trigger && root.contains(trigger)) {
        const menuRoot = trigger.closest(".cw-ms");
        const menu = menuRoot?.querySelector(".cw-ms-menu");

        if (!menuRoot || !menu) return;

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();

        const wasOpen = menuRoot.classList.contains("open");

        closeOpenMenus(menuRoot);

        if (wasOpen) {
          clearMenu(menuRoot);
          return;
        }

        menuRoot.classList.add("open");
        updateMenuPlacement(trigger, menuRoot, menu);
        return;
      }

      if (!target.closest(".cw-ms")) {
        closeAllMenus();
      }
    };

    const documentClickHandler = (event) => {
      const target = event.target;
      if (!target?.closest) {
        closeAllMenus();
        return;
      }

      const menuRoot = target.closest(".cw-ms");
      if (menuRoot && root.contains(menuRoot)) return;

      closeAllMenus();
    };

    const changeHandler = async (event) => {
      const input = event.target?.closest?.(".cw-ms-menu input[type='checkbox']");
      if (!input || !root.contains(input)) return;

      const menuRoot = input.closest(".cw-ms");
      if (!menuRoot) return;

      const path = String(menuRoot.dataset.path ?? "");
      if (path !== "system.CyberWorkType.Types") return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      const menu = menuRoot.querySelector(".cw-ms-menu");
      if (!menu) return;

      let next = Array.from(menu.querySelectorAll("input[type='checkbox']:checked"))
        .map((checkbox) => String(checkbox.value || ""))
        .filter(Boolean);

      const changed = String(input.value || "");
      const turnedOn = !!input.checked;

      if (changed === "Descriptive" && turnedOn) {
        next = ["Descriptive"];

        menu.querySelectorAll("input[type='checkbox']").forEach((checkbox) => {
          checkbox.checked = checkbox.value === "Descriptive";
        });
      } else if (turnedOn) {
        const descriptive = menu.querySelector('input[value="Descriptive"]');
        if (descriptive) descriptive.checked = false;

        next = next.filter((value) => value !== "Descriptive");
      }

      if (!next.length) {
        next = ["Descriptive"];

        const descriptive = menu.querySelector('input[value="Descriptive"]');
        if (descriptive) descriptive.checked = true;
      }

      await this._cpSetCyberwarePath("system.CyberWorkType.Types", next);
    };

    root.addEventListener("click", clickHandler, true);
    root.addEventListener("change", changeHandler, true);
    root.ownerDocument.addEventListener("click", documentClickHandler, true);

    this._cpCyberwareMechanicTypeRoot = root;
    this._cpCyberwareMechanicTypeClickHandler = clickHandler;
    this._cpCyberwareMechanicTypeChangeHandler = changeHandler;
    this._cpCyberwareMechanicTypeDocument = root.ownerDocument;
    this._cpCyberwareMechanicTypeDocumentClickHandler = documentClickHandler;
  }

  _cpRemoveCyberwareSkillSearchListeners() {
    try {
      if (this._cpCyberwareSkillSearchRoot && this._cpCyberwareSkillSearchInputHandler) {
        this._cpCyberwareSkillSearchRoot.removeEventListener("input", this._cpCyberwareSkillSearchInputHandler, true);
      }

      if (this._cpCyberwareSkillSearchRoot && this._cpCyberwareSkillSearchChangeHandler) {
        this._cpCyberwareSkillSearchRoot.removeEventListener("change", this._cpCyberwareSkillSearchChangeHandler, true);
      }

      if (this._cpCyberwareSkillSearchRoot && this._cpCyberwareSkillSearchMouseDownHandler) {
        this._cpCyberwareSkillSearchRoot.removeEventListener("mousedown", this._cpCyberwareSkillSearchMouseDownHandler, true);
      }

      if (this._cpCyberwareSkillSearchRoot && this._cpCyberwareSkillSearchClickHandler) {
        this._cpCyberwareSkillSearchRoot.removeEventListener("click", this._cpCyberwareSkillSearchClickHandler, true);
      }
    } catch (_) {}

    this._cpCyberwareSkillSearchRoot = null;
    this._cpCyberwareSkillSearchInputHandler = null;
    this._cpCyberwareSkillSearchChangeHandler = null;
    this._cpCyberwareSkillSearchMouseDownHandler = null;
    this._cpCyberwareSkillSearchClickHandler = null;
  }

  async _cpSyncCyberwareChipSkills() {
    if (typeof this._cp_syncChipLevelsToSkills === "function") {
      await this._cp_syncChipLevelsToSkills();
    }

    if (typeof this._cp_syncActiveFlagsToSkills === "function") {
      await this._cp_syncActiveFlagsToSkills();
    }
  }

  async _cpRenderCyberwareSkillKeySheets(skillKey) {
    const actor = this.item.actor ?? this.actor ?? null;
    if (!actor || !skillKey) return;

    const byId = actor.items.get(skillKey);
    if (byId?.type === "skill") {
      await this._cpRenderOpenSheet(byId);
    }

    // Legacy fallback: older maps may still store localized skill names as keys.
    const byName = actor.items.filter((item) => item.type === "skill" && item.name === skillKey);
    for (const skill of byName) {
      await this._cpRenderOpenSheet(skill);
    }
  }

  async _cpAddCyberwareSkillFromInput(input, pathPrefix, { syncChipSkills = false } = {}) {
    if (!input) return false;

    const rawValue = String(input.value ?? "").trim();
    if (!rawValue) return false;

    const skillKey = this._resolveSkillKey(rawValue);
    if (!skillKey) return false;

    const current = foundry.utils.getProperty(this.item.system, pathPrefix.replace(/^system\./, "")) || {};
    if (current[skillKey] != null) {
      input.value = "";
      input.blur();
      return true;
    }

    await this._cpSetCyberwarePath(`${pathPrefix}.${skillKey}`, 0);

    if (syncChipSkills) {
      await this._cpSyncCyberwareChipSkills();
      await this._cpRenderCyberwareSkillKeySheets(skillKey);
      await this._cpRenderCyberwareDependentSheets(this.item.actor ?? this.actor ?? null);
    }

    input.value = "";
    input.blur();

    return true;
  }

  _cpActivateCyberwareSkillSearchControls(root) {
    this._cpRemoveCyberwareSkillSearchListeners();

    if (!root?.addEventListener) return;
    if (this.item.type !== "cyberware") return;

    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;

    const handleSkillSearch = async (event) => {
      const input = event.target?.closest?.("input[name='cw-skill-search'], input[name='cw-chip-skill-search']");
      if (!input || !root.contains(input)) return;

      const isChipSkillSearch = input.name === "cw-chip-skill-search";
      const pathPrefix = isChipSkillSearch
        ? "system.CyberWorkType.ChipSkills"
        : "system.CyberWorkType.Skill";

      const added = await this._cpAddCyberwareSkillFromInput(input, pathPrefix, {
        syncChipSkills: isChipSkillSearch
      });

      if (!added) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
    };

    const handleSkillSearchMouseDown = (event) => {
      const input = event.target?.closest?.("input[name='cw-skill-search'], input[name='cw-chip-skill-search']");
      if (!input || !root.contains(input)) return;
      if (root.ownerDocument.activeElement !== input) return;

      const listId = input.getAttribute("list");
      if (!listId) return;

      event.preventDefault();

      input.removeAttribute("list");
      input.blur();

      setTimeout(() => {
        input.setAttribute("list", listId);
        input.focus();
      }, 150);
    };

    const handleSkillRemove = async (event) => {
      const control = event.target?.closest?.(".cw-remove-chipskill");
      if (!control || !root.contains(control)) return;

      const skillKey = String(control.dataset.key ?? "");
      if (!skillKey) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      await this._cpDeleteCyberwarePath(`system.CyberWorkType.ChipSkills.${skillKey}`);
      await this._cpSyncCyberwareChipSkills();
      await this._cpRenderCyberwareSkillKeySheets(skillKey);
      await this._cpRenderCyberwareDependentSheets(this.item.actor ?? this.actor ?? null);
    };

    root.addEventListener("input", handleSkillSearch, true);
    root.addEventListener("change", handleSkillSearch, true);
    root.addEventListener("mousedown", handleSkillSearchMouseDown, true);
    root.addEventListener("click", handleSkillRemove, true);

    this._cpCyberwareSkillSearchRoot = root;
    this._cpCyberwareSkillSearchInputHandler = handleSkillSearch;
    this._cpCyberwareSkillSearchChangeHandler = handleSkillSearch;
    this._cpCyberwareSkillSearchMouseDownHandler = handleSkillSearchMouseDown;
    this._cpCyberwareSkillSearchClickHandler = handleSkillRemove;
  }

  _cpRemoveCyberwareSyncListeners() {
    try {
      if (this._cpCyberwareSyncRoot && this._cpCyberwareSyncHandler) {
        this._cpCyberwareSyncRoot.removeEventListener("change", this._cpCyberwareSyncHandler, true);
      }
    } catch (_) {}

    this._cpCyberwareSyncRoot = null;
    this._cpCyberwareSyncHandler = null;
  }

  /** The "Left" side default the equip path applies to an arm/leg mount that has no side yet.
   *  Shared by the form submit path (_processFormData) and the equipped-checkbox handler below so
   *  the two can never drift. Returns null when no default applies. Pure. */
  _cpCyberwareEquipSideDefault(zone, location) {
    const z = String(zone ?? "");
    if (z !== "Arm" && z !== "Leg") return null;
    return String(location ?? "") ? null : "Left";
  }

  /**
   * Cyberware-sheet controls the base system's own item sheet wires and ours had lost, restored
   * with HIS semantics (base item-sheet.js 984-996, 999-1022, 1024-1048, 1319-1350):
   *
   *  - `system.cyberwareType`  → derive `CyberBodyType.Type` from the implant type and clear the
   *                              side field for any non-limb type.
   *  - `ChipSkills.<key>`      → after storing the entered level, push it onto the affected SKILL
   *                              item (his _cp_syncChipLevelsToSkills / _cp_syncActiveFlagsToSkills).
   *  - `ChipActive`            → the same two-way sync, so ticking the chip's own activation box
   *                              writes chipLevel/isChipped onto the skills it grants.
   *  - `system.equipped`       → unequipping a CHIP forces ChipActive off and resyncs.
   *
   * These write the document themselves and stop the change from reaching the V2 form's
   * submit-on-change listener — the sheet's established idiom for controls with derived side
   * effects (see _cpActivateCyberwareBasicControls) — because a form submit racing our own update
   * would re-render the form out from under the in-flight write. The equip-side default the submit
   * path applies is reproduced through the shared helper above, so the persisted result is identical.
   *
   * NOTE on the module's chip-grant engine (mech/chip-grant.js): it reacts to the SAME ChipActive /
   * equipped updates to create or delete GRANTED skill items, and never touches
   * skill.system.isChipped/chipLevel — so the field sync here and the grant layer act on disjoint
   * data and compose without fighting. Verified with document automation both on and off.
   */
  _cpActivateCyberwareSyncControls(root) {
    this._cpRemoveCyberwareSyncListeners();

    if (!root?.addEventListener) return;
    if (this.item.type !== "cyberware") return;

    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;

    const CHIP_SKILL_PREFIX = "system.CyberWorkType.ChipSkills.";

    const handler = async (event) => {
      const el = event.target;
      if (!el?.name || !root.contains(el)) return;

      const isChipSkillLevel = el.name.startsWith(CHIP_SKILL_PREFIX);
      const known = isChipSkillLevel
        || el.name === "system.cyberwareType"
        || el.name === "system.CyberWorkType.ChipActive"
        || el.name === "system.equipped";
      if (!known) return;

      // Claim the event synchronously, BEFORE the first await — once the handler yields, dispatch
      // has already finished and stopping propagation would be a no-op.
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      if (el.name === "system.cyberwareType") {
        await this._cpHandleCyberwareTypeChange(el);
        return;
      }

      if (isChipSkillLevel) {
        await this._cpHandleChipSkillLevelChange(el, el.name.slice(CHIP_SKILL_PREFIX.length));
        return;
      }

      if (el.name === "system.CyberWorkType.ChipActive") {
        await this._cpHandleChipActiveChange(el);
        return;
      }

      await this._cpHandleCyberwareEquippedChange(el);
    };

    root.addEventListener("change", handler, true);

    this._cpCyberwareSyncRoot = root;
    this._cpCyberwareSyncHandler = handler;
  }

  /** Implant type → body zone derivation (his item-sheet.js 984-996). */
  async _cpHandleCyberwareTypeChange(select) {
    const value = String(select.value ?? "");

    let bodyType = "";
    if (value === "CyberArm") bodyType = "Arm";
    else if (value === "CyberLeg") bodyType = "Leg";
    else if (value === "CyberTorso") bodyType = "Torso";
    else if (value === "CyberAudio" || value === "CyberOptic") bodyType = "Head";

    const patch = {
      "system.cyberwareType": value,
      "system.CyberBodyType.Type": bodyType
    };

    if (bodyType !== "Arm" && bodyType !== "Leg") {
      patch["system.CyberBodyType.Location"] = "";
    }

    await this._cpUpdateCyberwareDocument(patch);
  }

  /** A ChipSkills level input: store it, then mirror it onto the skill (his 999-1022). */
  async _cpHandleChipSkillLevelChange(input, skillKey) {
    const n = Number(input.value);
    await this._cpSetCyberwarePath(input.name, Number.isFinite(n) ? n : 0);

    await this._cpSyncCyberwareChipSkills();
    await this._cpRenderCyberwareSkillKeySheets(skillKey);
    await this._cpRenderCyberwareDependentSheets();
  }

  /** The chip's own activation checkbox: write it, then sync every skill it grants (his 1024-1048). */
  async _cpHandleChipActiveChange(input) {
    const checked = !!input.checked;
    const prev = !!this.item.system?.CyberWorkType?.ChipActive;
    if (prev === checked) {
      await this.render({ force: true });
      return;
    }

    const affectedKeys = Object.keys(this.item.system?.CyberWorkType?.ChipSkills || {});

    await this._cpUpdateCyberwareDocument({ "system.CyberWorkType.ChipActive": checked });
    await this._cpSyncCyberwareChipSkills();

    for (const key of affectedKeys) {
      await this._cpRenderCyberwareSkillKeySheets(key);
    }

    await this._cpRenderCyberwareDependentSheets();
  }

  /** Equipped checkbox: an unequipped CHIP cannot stay active, so force it off and resync
   *  (his 1319-1350). Also refreshes the host implant's open sheet so "slots left" stays live. */
  async _cpHandleCyberwareEquippedChange(input) {
    const checked = !!input.checked;
    const isChip = cwHasType(this.item, "Chip");

    const patch = { "system.equipped": checked };

    if (checked) {
      const side = this._cpCyberwareEquipSideDefault(
        this.item.system?.MountZone || this.item.system?.CyberBodyType?.Type,
        this.item.system?.CyberBodyType?.Location
      );
      if (side) patch["system.CyberBodyType.Location"] = side;
    }

    const affectedKeys = Object.keys(this.item.system?.CyberWorkType?.ChipSkills || {});
    const deactivating = !checked && isChip;
    if (deactivating) patch["system.CyberWorkType.ChipActive"] = false;

    await this._cpUpdateCyberwareDocument(patch);

    if (deactivating) {
      await this._cpSyncCyberwareChipSkills();
      for (const key of affectedKeys) {
        await this._cpRenderCyberwareSkillKeySheets(key);
      }
    }

    const actor = this.item.actor ?? this.actor ?? null;
    const parentId = this.item.system?.Module?.ParentId || "";
    const parent = parentId ? actor?.items?.get(parentId) : null;
    if (parent) await this._cpRenderOpenSheet(parent);

    await this._cpRenderCyberwareDependentSheets(actor);
  }

  /** Live slot accounting (his item-sheet.js 1270-1316): when a sibling cyberware on the same actor
   *  changes in a way that moves the module/implant slot maths, re-render this sheet so its
   *  "slots left" readout stays true without the player closing and reopening it. Bound once per
   *  sheet instance; released in _preClose. */
  _cpActivateCyberwareSiblingRefresh() {
    if (this.item.type !== "cyberware") return;
    if (this._cpBoundOnSiblingItemUpdate) return;

    const actor = this.item.actor ?? this.actor ?? null;
    if (!actor) return;

    const actorId = actor.id;

    this._cpBoundOnSiblingItemUpdate = (item, changes) => {
      if (!this.rendered) return;
      if (item?.parent?.id !== actorId) return;
      if (item.type !== "cyberware") return;

      const sys = changes?.system || {};
      const touched =
        ("equipped" in sys) ||
        ("MountZone" in sys) ||
        ("cyberwareType" in sys) ||
        ("CyberBodyType" in sys) ||
        ("Module" in sys) ||
        (sys.CyberWorkType && ("OptionsAvailable" in sys.CyberWorkType));

      if (!touched) return;

      const isThisModule = !!this.item.system?.Module?.IsModule;
      const isThisImplant = cwHasType(this.item, "Implant");

      // Module sheet: any sibling change can move the host list / free slots it offers.
      if (isThisModule) {
        this.render();
        return;
      }

      // Implant sheet: only a module that is mounted in THIS implant moves its slot count.
      if (isThisImplant) {
        const mod = item.system?.Module;
        if (mod?.IsModule && mod?.ParentId === this.item.id) this.render();
      }
    };

    Hooks.on("updateItem", this._cpBoundOnSiblingItemUpdate);
  }

  _cpRemoveCyberwareSiblingRefresh() {
    if (!this._cpBoundOnSiblingItemUpdate) return;
    try { Hooks.off("updateItem", this._cpBoundOnSiblingItemUpdate); } catch (_) {}
    this._cpBoundOnSiblingItemUpdate = null;
  }

  _cpActivateSkillItemControls(root) {
    if (!root?.addEventListener) return;
    if (this.item.type !== "skill") return;

    if (this._cpSkillItemControlsRoot && this._cpSkillItemControlsHandler) {
      try {
        this._cpSkillItemControlsRoot.removeEventListener("change", this._cpSkillItemControlsHandler, true);
      } catch (_) {}
    }

    const handler = async (event) => {
      const input = event.target;
      if (!input?.matches?.(
        'input[name="system.level"], input[name="system.chipLevel"], input[name="system.isChipped"]'
      )) return;

      if (!root.contains(input)) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      if (input.name === "system.level") {
        await this._cpHandleSkillLevelChange(input);
        return;
      }

      if (input.name === "system.chipLevel") {
        await this._cpHandleSkillChipLevelChange(input);
        return;
      }

      if (input.name === "system.isChipped") {
        await this._cpHandleSkillIsChippedChange(input);
      }
    };

    root.addEventListener("change", handler, true);

    this._cpSkillItemControlsRoot = root;
    this._cpSkillItemControlsHandler = handler;
  }

  _cpParseSkillNumber(value) {
    const n = Number.parseInt(value ?? 0, 10);
    return Number.isFinite(n) ? n : 0;
  }

  async _cpUpdateThisSkill(patch) {
    const actor = this.item.actor ?? this.actor ?? null;

    if (actor) {
      await actor.updateEmbeddedDocuments("Item", [
        { _id: this.item.id, ...patch }
      ], { render: false });
      return;
    }

    await this.item.update(patch, { render: false });
  }

  _cpFindChipsForThisSkill() {
    const actor = this.item.actor ?? this.actor ?? null;
    if (!actor) return [];

    const skillId = this.item.id;
    const skillName = this.item.name;

    return actor.items.filter((item) => {
      if (item.type !== "cyberware") return false;
      if (!cwHasType(item, "Chip")) return false;
      if (item.system?.equipped === false) return false;

      const chipSkills = item.system?.CyberWorkType?.ChipSkills;
      if (!chipSkills) return false;

      return (
        (skillId && Object.prototype.hasOwnProperty.call(chipSkills, skillId)) ||
        Object.prototype.hasOwnProperty.call(chipSkills, skillName)
      );
    });
  }

  _cpIsSheetOpen(sheet) {
    return !!(sheet?.rendered || sheet?.element);
  }

  async _cpRenderOpenSheet(document) {
    const sheet = document?.sheet;
    if (!this._cpIsSheetOpen(sheet)) return;

    try {
      await sheet.render({ force: true });
    } catch (_) {
      try {
        await sheet.render(true);
      } catch (_) {}
    }
  }

  async _cpRenderSkillRelatedSheets({ actor = null, chips = [] } = {}) {
    await this._cpRenderOpenSheet(actor);

    for (const chip of chips) {
      await this._cpRenderOpenSheet(chip);
    }

    await this.render({ force: true });
  }

  async _cpHandleSkillLevelChange(input) {
    const value = this._cpParseSkillNumber(input.value);
    const prev = Number(this.item.system?.level || 0);

    if (prev !== value) {
      await this._cpUpdateThisSkill({ "system.level": value });
    }

    const actor = this.item.actor ?? this.actor ?? null;

    await this._cpRenderSkillRelatedSheets({ actor });
  }

  async _cpHandleSkillIsChippedChange(input) {
    const checked = !!input.checked;
    const prev = !!this.item.system?.isChipped;

    if (prev === checked) {
      await this.render({ force: true });
      return;
    }

    const actor = this.item.actor ?? this.actor ?? null;
    const chips = this._cpFindChipsForThisSkill();

    if (actor && chips.length) {
      const chipUpdates = chips.map((chip) => ({
        _id: chip.id,
        "system.CyberWorkType.ChipActive": checked
      }));

      await actor.updateEmbeddedDocuments("Item", chipUpdates, { render: false });

      if (typeof this._cp_syncChipLevelsToSkills === "function") {
        await this._cp_syncChipLevelsToSkills();
      }

      if (typeof this._cp_syncActiveFlagsToSkills === "function") {
        await this._cp_syncActiveFlagsToSkills();
      }
    } else {
      await this._cpUpdateThisSkill({
        "system.isChipped": checked,
        ...deleteFieldUpdate("system.chipped")
      });
    }

    await this._cpRenderSkillRelatedSheets({ actor, chips });
  }

  async _cpHandleSkillChipLevelChange(input) {
    const value = this._cpParseSkillNumber(input.value);
    const prev = Number(this.item.system?.chipLevel || 0);

    if (prev !== value) {
      await this._cpUpdateThisSkill({ "system.chipLevel": value });
    }

    const actor = this.item.actor ?? this.actor ?? null;
    const chips = this._cpFindChipsForThisSkill();

    if (actor && chips.length) {
      const skillId = this.item.id;
      const skillName = this.item.name;

      const chipUpdates = chips.map((chip) => {
        const chipSkills = chip.system?.CyberWorkType?.ChipSkills || {};
        const patch = { _id: chip.id };

        if (skillId && Object.prototype.hasOwnProperty.call(chipSkills, skillId)) {
          patch[`system.CyberWorkType.ChipSkills.${skillId}`] = value;
        }

        // Legacy fallback: older data may still store chip skill maps by localized name.
        if (Object.prototype.hasOwnProperty.call(chipSkills, skillName)) {
          patch[`system.CyberWorkType.ChipSkills.${skillName}`] = value;
        }

        return patch;
      }).filter((patch) => Object.keys(patch).length > 1);

      if (chipUpdates.length) {
        await actor.updateEmbeddedDocuments("Item", chipUpdates, { render: false });
      }

      if (typeof this._cp_syncChipLevelsToSkills === "function") {
        await this._cp_syncChipLevelsToSkills();
      }
    }

    await this._cpRenderSkillRelatedSheets({ actor, chips });
  }

  /* -------------------------------------------------------------------------- */
  /*  Net-new feature controls (not present on upstream supercoon/v1.2.0-dev).    */
  /*  Ammo system (blast/spread/buy-box/modifier/effect-menu/locker), vehicle-     */
  /*  weapon shell variants, cyberware surgical install, comma-decimal inputs.     */
  /*                                                                               */
  /*  These mirror his bind-once delegated idiom (_cpActivateBasicItemActions):    */
  /*  one capture-phase listener on the persistent V2 root + closest() dispatch.   */
  /*  All are root-bound (no ownerDocument/document listeners), so they die with   */
  /*  the root on close — no _preClose teardown needed (unlike his MechanicType/   */
  /*  VehicleSpeed helpers, which bind to ownerDocument and therefore tear down).  */
  /*                                                                               */
  /*  NOTE on guard order: the editable-check runs BEFORE the dataset bind-flag.   */
  /*  His _cpActivateBasicItemActions sets the flag first, which permanently       */
  /*  un-binds a sheet that first renders non-editable and later becomes editable  */
  /*  (the persistent root keeps the flag). The actor-sheet A2 migration hit this; */
  /*  we use the corrected order here.                                             */
  /* -------------------------------------------------------------------------- */

  /** Comma-decimal nicety: rewrite "1,5" -> "1.5" on number inputs (locale-friendly). */
  _cpActivateNumericCommaInputs(root) {
    if (!root?.addEventListener) return;
    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;
    if (root.dataset.cpNumericCommaBound === "1") return;
    root.dataset.cpNumericCommaBound = "1";

    // Capture phase so the value is normalized before the V2 form's submitOnChange reads it.
    root.addEventListener("change", (event) => {
      const el = event.target?.closest?.('input[type="number"]');
      if (!el || !root.contains(el)) return;
      if (typeof el.value === "string" && el.value.includes(",")) {
        el.value = el.value.replace(",", ".");
      }
    }, true);
  }

  /** Cyberware "Install (Surgery)": pay surgery cost, roll humanity, apply damage, mark installed. */
  _cpActivateCyberwareInstall(root) {
    if (!root?.addEventListener) return;
    if (this.item.type !== "cyberware") return;
    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;
    if (root.dataset.cpCyberInstallBound === "1") return;
    root.dataset.cpCyberInstallBound = "1";

    root.addEventListener("click", async (event) => {
      const control = event.target?.closest?.(".cyber-install");
      if (!control || !root.contains(control)) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      const actor = this.item?.actor;
      if (!actor) { ui.notifications?.warn(localize("ShopNoActor")); return; }
      // A chip is slotted, not implanted (install.js isSlottedChip): it goes in with no surgery and no
      // prompt, the same write a chip dropped on the actor sheet's chip slots gets.
      if (isSlottedChip(this.item)) {
        await this.item.update({ "system.equipped": true, "system.CyberWorkType.ChipActive": true });
        if (typeof this._cp_syncChipLevelsToSkills === "function") await this._cp_syncChipLevelsToSkills();
        if (typeof this._cp_syncActiveFlagsToSkills === "function") await this._cp_syncActiveFlagsToSkills();
        return;
      }
      // The button is the PAID path every time (owner ruling 2026-10-12): the install dialog with the fee
      // and the Humanity roll as ticked, for chrome already in the body as well. The free re-install for
      // chrome that has been in this body before is the DRAG onto a body location (actor sheet), not this.
      await beginCyberwareInstall(actor, this.item, { fromSheet: true });
    }, true);
  }

  /** Vehicle-weapon shell/warhead variants editor (array of {name,pen,burst,warhead,ap}). */
  _cpActivateVehicleWeaponShellControls(root) {
    if (!root?.addEventListener) return;
    if (this.item.type !== "vehicleWeapon") return;
    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;
    if (root.dataset.cpShellControlsBound === "1") return;
    root.dataset.cpShellControlsBound = "1";

    const svArray = () => Array.isArray(this.item.system?.shellVariants)
      ? foundry.utils.duplicate(this.item.system.shellVariants)
      : [];

    root.addEventListener("click", async (event) => {
      const add = event.target?.closest?.(".cp-sv-add");
      if (add && root.contains(add)) {
        event.preventDefault();
        const arr = svArray();
        arr.push({
          name: localize("Vehicle.NewShell"),
          pen: Number(this.item.system?.penetration) || 0,
          burst: Number(this.item.system?.burst) || 0,
          warhead: "",
          ap: false
        });
        await this.item.update({ "system.shellVariants": arr });
        return;
      }

      const remove = event.target?.closest?.(".cp-sv-remove");
      if (remove && root.contains(remove)) {
        event.preventDefault();
        const idx = Number(remove.dataset.index);
        const arr = svArray();
        if (Number.isFinite(idx) && idx >= 0 && idx < arr.length) {
          arr.splice(idx, 1);
          await this.item.update({ "system.shellVariants": arr });
        }
      }
    }, true);

    root.addEventListener("change", async (event) => {
      const field = event.target?.closest?.(".cp-sv");
      if (!field || !root.contains(field)) return;
      const idx = Number(field.closest(".cp-shellvar")?.dataset?.index);
      const key = field.dataset.field;
      const arr = svArray();
      if (!Number.isFinite(idx) || !key || idx < 0 || idx >= arr.length) return;
      arr[idx][key] = field.type === "checkbox"
        ? !!field.checked
        : (field.type === "number" ? (Number(String(field.value).replace(",", ".")) || 0) : field.value);
      await this.item.update({ "system.shellVariants": arr }, { render: false });
    }, true);
  }

  /** Ammo item controls: blast multipliers, quantity lock, buy-box, modifier load, effect-type menu. */
  /**
   * The weapon's over-time effect rows (user-ruled 2026-09-19; RYNO's review the same night). The row
   * FIELDS are name-bound (`system.overTime.N.*`) and travel on the sheet's ordinary submit — the
   * platform's ArrayField casts the numbered object back to an array. What needs a hand is the shape of
   * the list: ADD appends the type the weapon does not have yet (acid first, then fire; the button is
   * not drawn once both exist), REMOVE splices one, and choosing a TYPE seeds that row's numbers so the
   * referee never has to know them (acid: 3 rounds of 1d6 — Core p.107's per-pellet figure; fire:
   * 2 rounds of 1d6 — the incendiary load's own). One row per type: a second row of a type the weapon
   * already carries is refused here and ignored at hit time (save-rolls.js overTimeEntries), because
   * two acid rows are one longer etch under the stack mode and a double erosion under "separate" —
   * nothing a referee means by it. The roll box marks itself while its text is not a dice formula
   * (the submit-time refusal is in _processFormData). Bound once on the persistent root.
   */
  _cpActivateWeaponOverTimeControls(root) {
    if (!root?.addEventListener) return;
    if (this.item.type !== "weapon") return;
    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;
    if (root.dataset.cpWeaponOtBound === "1") return;
    root.dataset.cpWeaponOtBound = "1";
    const rows = () => (Array.isArray(this.item.system?.overTime) ? this.item.system.overTime : [])
      .map((r) => ({ type: String(r?.type ?? "acid") === "fire" ? "fire" : "acid", turns: Number(r?.turns) || 0, formula: String(r?.formula ?? ""), flat: !!r?.flat }));
    const seed = (type) => (type === "fire" ? { type: "fire", turns: 2, formula: "1d6", flat: false } : { type: "acid", turns: 3, formula: "1d6", flat: false });
    const missingType = (list) => (list.some((r) => r.type === "acid") ? (list.some((r) => r.type === "fire") ? null : "fire") : "acid");

    root.addEventListener("click", async (event) => {
      const add = event.target?.closest?.(".cp-ot-add");
      if (add && root.contains(add)) {
        event.preventDefault(); event.stopPropagation();
        const cur = rows();
        const type = missingType(cur);
        if (!type) return;
        await this.item.update({ "system.overTime": [...cur, seed(type)] });
        return;
      }
      const remove = event.target?.closest?.(".cp-ot-remove");
      if (remove && root.contains(remove)) {
        event.preventDefault(); event.stopPropagation();
        const idx = Number(remove.dataset.index);
        const next = rows().filter((_r, n) => n !== idx);
        await this.item.update({ "system.overTime": next });
      }
    });
    // Choosing a type re-seeds THAT row's numbers, written explicitly so the form's own submit cannot
    // race a stale snapshot over the seed (the ammo modifier select's idiom). A type the other row
    // already holds is refused (its option is disabled in the template; this is the belt to that brace).
    root.addEventListener("change", async (event) => {
      const sel = event.target?.closest?.("select.cp-ot-type");
      if (!sel || !root.contains(sel)) return;
      event.preventDefault(); event.stopPropagation();
      const idx = Number(sel.closest(".cp-ot-row")?.dataset.index);
      const next = rows();
      if (!Number.isInteger(idx) || !next[idx]) return;
      const type = String(sel.value) === "fire" ? "fire" : "acid";
      if (next.some((r, n) => n !== idx && r.type === type)) { sel.value = next[idx].type; return; }
      next[idx] = seed(type);
      await this.item.update({ "system.overTime": next });
    }, { capture: true });
    // The roll box says so while its text is not a dice formula — the NPC generator's at-the-field
    // check, reused. Blank is a meaning of its own (the weapon's own damage) and is never marked.
    root.addEventListener("input", (event) => {
      const box = event.target?.closest?.("input.cp-formula-field");
      if (!box || !root.contains(box)) return;
      box.classList.toggle("cp-field-invalid", !isReadableFormula(box.value));
    });
  }

  _cpActivateAmmoControls(root) {
    if (!root?.addEventListener) return;
    if (this.item.type !== "ammo") return;
    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;
    if (root.dataset.cpAmmoControlsBound === "1") return;
    root.dataset.cpAmmoControlsBound = "1";

    root.addEventListener("change", async (event) => {
      const target = event.target;
      if (!target?.closest) return;

      // Event-flow policy (capture-phase listener): a branch that owns its own write calls
      // stopPropagation so AppV2's submitOnChange full-form submit can't re-render over our scoped
      // render:false or race a stale form snapshot over seeded values (name-bound modifier select).
      // Branches with no name-bound control (the effect menu) may fall through harmlessly.

      // Blast multiplier input (no name=; persisted manually).
      const blast = target.closest("input.ammo-blast-mult");
      if (blast && root.contains(blast)) {
        event.preventDefault();
        event.stopPropagation();

        const idx = Number(blast.dataset.index);
        if (!Number.isFinite(idx)) return;

        const val = Number(String(blast.value ?? "").replace(",", "."));
        const zones = Math.max(1, Math.min(10, Number(this.item.system?.blastZones ?? 4)));
        const defaultMult = (i) => 1 / (2 ** (i + 1));

        let cur = this.item.system?.blastMultipliers;
        if (!Array.isArray(cur)) {
          cur = Array.from({ length: zones }, (_, i) => defaultMult(i));
        } else {
          cur = cur.slice(0, zones);
          while (cur.length < zones) cur.push(defaultMult(cur.length));
        }
        cur[idx] = Number.isFinite(val) ? val : cur[idx];

        await this.item.update({ "system.blastMultipliers": cur }, { render: false });
        this.render(false);
        return;
      }

      // Modifier (load) select: seed the mechanical fields from the modifier definition. Reject a
      // modifier that doesn't fit this ammo's caliber family (an arrow load on a bullet, or vice
      // versa) — warn and re-render to snap the select back to the stored value.
      const modifier = target.closest("select.cp-ammo-modifier");
      if (modifier && root.contains(modifier)) {
        event.preventDefault();
        event.stopPropagation();
        const modId = String(modifier.value ?? "standard");
        if (!modifierAppliesToCaliber(modId, this.item.system?.caliber)) {
          ui.notifications?.warn(localizeParam("AmmoModifierWrongFamily", { modifier: AMMO_MODIFIERS[modId]?.label ?? modId }));
          this.render(false);
          return;
        }
        await this.item.update(applyAmmoModifierUpdate(modId));
        return;
      }

      // Effect-type multi-select menu checkboxes ("None" is exclusive).
      const fxCheckbox = target.closest(".ammo-ms-menu input[type=checkbox]");
      if (fxCheckbox && root.contains(fxCheckbox)) {
        const menuRoot = fxCheckbox.closest(".ammo-ms");
        if (!menuRoot) return;
        const menu = menuRoot.querySelector(".ammo-ms-menu");

        let next = Array.from(menu.querySelectorAll("input[type=checkbox]:checked")).map(i => i.value);
        const changed = fxCheckbox.value;
        const turnedOn = fxCheckbox.checked;

        if (changed === "None" && turnedOn) {
          next = ["None"];
          menu.querySelectorAll("input[type=checkbox]").forEach(i => { i.checked = (i.value === "None"); });
        } else if (turnedOn) {
          const none = menu.querySelector('input[value="None"]');
          if (none) none.checked = false;
          next = next.filter(v => v !== "None");
        }

        if (!next.length) {
          next = ["None"];
          const none = menu.querySelector('input[value="None"]');
          if (none) none.checked = true;
        }

        await this._ammoSet("system.effectTypes", next);
        return;
      }
    }, true);

    root.addEventListener("click", async (event) => {
      const target = event.target;
      if (!target?.closest) return;

      // Manual-quantity lock toggle.
      const lock = target.closest(".cp-ammo-qty-lock");
      if (lock && root.contains(lock)) {
        event.preventDefault();
        event.stopPropagation();
        const locked = !(this.item.system?.qtyLocked ?? true);
        await this.item.update({ "system.qtyLocked": locked });
        return;
      }

      // Buy a box: restock this exact ammo item.
      const buyBox = target.closest(".cp-ammo-buy-box");
      if (buyBox && root.contains(buyBox)) {
        event.preventDefault();
        event.stopPropagation();
        await this._cpBuyAmmoBox();
        return;
      }

      // Effect-menu open/close trigger.
      const trigger = target.closest(".ammo-ms-trigger");
      if (trigger && root.contains(trigger)) {
        event.preventDefault();
        const menuRoot = trigger.closest(".ammo-ms");
        if (menuRoot) menuRoot.classList.toggle("open");
        return;
      }

      // Click anywhere outside an open effect-menu closes it.
      if (!target.closest(".ammo-ms")) {
        root.querySelectorAll(".ammo-ms.open").forEach(m => m.classList.remove("open"));
      }
    }, true);
  }

  /**
   * Restock THIS exact ammo item by one box. Box size/price come from the caliber+modifier
   * registry, with the item's own boxSize/boxCost as optional overrides; charges the owning actor.
   */
  async _cpBuyAmmoBox() {
    const sys = this.item.system ?? {};
    const registryBox = getCaliberBox(sys.caliber ?? "");
    const boxSize = Math.max(0, Math.floor(Number(sys.boxSize) > 0 ? Number(sys.boxSize) : registryBox.box));
    const boxCost = Math.max(0, Number(sys.boxCost) > 0 ? Number(sys.boxCost) : getAmmoBoxPrice(sys.caliber ?? "", sys.modifier ?? "standard"));

    if (boxSize <= 0) {
      ui.notifications.warn(game.i18n.localize("CYBERPUNK.AmmoBuyNoBoxSize"));
      return;
    }

    const actor = this.item.actor;
    const qty = Number(sys.quantity ?? 0);

    // Unowned (world/compendium) ammo has no one to charge — just stock the box.
    if (!actor) {
      await this.item.update({ "system.quantity": qty + boxSize });
      ui.notifications.info(game.i18n.format("CYBERPUNK.AmmoBoughtNoCharge", { count: boxSize }));
      return;
    }

    // Access gate: players may be restricted from buying (GM-only / "buy at a shop").
    const gate = canBuyAmmo();
    if (!gate.ok) { ui.notifications.warn(gate.reason); return; }

    const funds = Number(actor.system?.eurobucks ?? 0);
    if (funds < boxCost) {
      ui.notifications.warn(game.i18n.format("CYBERPUNK.AmmoBuyInsufficientFunds", { cost: boxCost, funds }));
      return;
    }

    // Charge first, then stock; if stocking throws, refund so eurobucks aren't lost (the charge-first/
    // refund-on-failure guard shop/purchase.js and the other buy paths use).
    await actor.update({ "system.eurobucks": funds - boxCost });
    try {
      await this.item.update({ "system.quantity": qty + boxSize });
    } catch (err) {
      console.error("cp2020-augmented | Ammo restock failed after charging, refunding.", err);
      await actor.update({ "system.eurobucks": funds }).catch(() => {});
      ui.notifications.error(game.i18n.localize("CYBERPUNK.AmmoBuyFailed"));
      return;
    }
    ui.notifications.info(game.i18n.format("CYBERPUNK.AmmoBought", { count: boxSize, cost: boxCost }));
  }

  _cpActivateNotesEditor(root) {
    this._cpSetupNotesActions(root);
    this._cpSetupNotesAutosave(root);
  }

  async _cpExitNotesEditing(root, { render = false } = {}) {
    if (!this._cpNotesEditing) return;

    await this._cpFlushNotesAutosave(root, { force: true, serialize: false });
    this._cpNotesEditing = false;

    if (render && this.rendered) {
      await this.render({ force: true });
    }
  }

  _cpSetupNotesActions(root) {
    if (!root?.addEventListener) return;

    if (this._cpNotesActionsRoot && this._cpNotesActionsHandler) {
      try {
        this._cpNotesActionsRoot.removeEventListener("click", this._cpNotesActionsHandler, true);
      } catch (_) {}
    }

    const handler = async (event) => {
      const target = event.target;
      if (!target?.closest) return;

      const editButton = target.closest('[data-action="notes-edit"]');
      if (!editButton) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();

      this._cpNotesEditing = true;
      await this.render({ force: true });
    };

    root.addEventListener("click", handler, true);

    this._cpNotesActionsRoot = root;
    this._cpNotesActionsHandler = handler;
  }

  _cpSetupNotesAutosave(root) {
    if (!root?.addEventListener) return;

    const editable = this.isEditable ?? this.options?.editable ?? false;
    if (!editable) return;

    if (!this._cpNotesAutosaveState) {
      this._cpNotesAutosaveState = {
        saving: false,
        pending: false,
        pendingForce: false,
        pendingSerialize: false,
        timer: null,
        lastSaved: String(this.item.system?.notes ?? "")
      };
    }

    if (this._cpNotesAutosaveRoot && this._cpNotesAutosaveHandler) {
      for (const eventName of ["save", "input", "change", "close"]) {
        try {
          this._cpNotesAutosaveRoot.removeEventListener(eventName, this._cpNotesAutosaveHandler, true);
        } catch (_) {}
      }
    }

    const isNotesEvent = (event) => {
      const target = event?.target;
      if (!target?.closest) return false;

      const editor = target.closest(".cp-notes-editor");
      if (!editor) return false;

      const notesTab = target.closest('.tab[data-tab="notes"]');
      return !!notesTab;
    };

    const scheduleFlush = ({ force = false, serialize = false, delay = 250 } = {}) => {
      const state = this._cpNotesAutosaveState;
      if (!state) return;

      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }

      state.timer = setTimeout(() => {
        state.timer = null;
        this._cpFlushNotesAutosave(root, { force, serialize });
      }, delay);
    };

    const handler = (event) => {
      if (!isNotesEvent(event)) return;

      if (event.type === "save" || event.type === "close") {
        window.setTimeout(async () => {
          await this._cpFlushNotesAutosave(root, { force: true, serialize: false });

          if (this._cpNotesEditing) {
            this._cpNotesEditing = false;
            await this.render({ force: true });
          }
        }, 0);

        return;
      }

      scheduleFlush({ force: false, serialize: false, delay: 350 });
    };

    for (const eventName of ["save", "input", "change", "close"]) {
      root.addEventListener(eventName, handler, true);
    }

    this._cpNotesAutosaveRoot = root;
    this._cpNotesAutosaveHandler = handler;
  }

  _cpReadNotesHTML(root, { serialize = false } = {}) {
    if (!root) return null;

    const reader = serialize ? saveRichEditorHTML : getRichEditorHTML;
    const html = reader(this, root, "system.notes", [".cp-notes-view"]);

    if (html != null) return html;

    return String(this.item.system?.notes ?? "");
  }

  async _cpFlushNotesAutosave(root, { force = false, serialize = false } = {}) {
    const st = this._cpNotesAutosaveState;
    if (!st) return;

    if (st.timer) {
      clearTimeout(st.timer);
      st.timer = null;
    }

    if (st.saving) {
      st.pending = true;
      st.pendingForce = st.pendingForce || force;
      st.pendingSerialize = st.pendingSerialize || serialize;
      return;
    }

    const html = this._cpReadNotesHTML(root, { serialize });
    if (html == null) return;
    if (!force && st.lastSaved === html) return;

    st.saving = true;
    try {
      await this.item.update({ "system.notes": html }, { render: false });
      st.lastSaved = html;
    } catch (err) {
      console.warn("CP2020: item notes save failed", err);
    } finally {
      st.saving = false;

      if (st.pending) {
        const pendingForce = st.pendingForce;
        const pendingSerialize = st.pendingSerialize;

        st.pending = false;
        st.pendingForce = false;
        st.pendingSerialize = false;

        await this._cpFlushNotesAutosave(root, {
          force: pendingForce,
          serialize: pendingSerialize
        });
      }
    }
  }

  /** @override */
  async _preClose(options) {
    try {
      const root = getHtmlElement(this.element);

      if (this._cpNotesAutosaveState?.timer) {
        clearTimeout(this._cpNotesAutosaveState.timer);
        this._cpNotesAutosaveState.timer = null;
      }

      await this._cpFlushNotesAutosave(root, { force: true, serialize: false });
      this._cpNotesEditing = false;
    } catch (_) {}

    try {
      if (this._cpNotesAutosaveRoot && this._cpNotesAutosaveHandler) {
        for (const eventName of ["save", "input", "change", "close"]) {
          this._cpNotesAutosaveRoot.removeEventListener(eventName, this._cpNotesAutosaveHandler, true);
        }
      }

      this._cpNotesAutosaveRoot = null;
      this._cpNotesAutosaveHandler = null;
    } catch (_) {}

    try {
      if (this._cpNotesActionsRoot && this._cpNotesActionsHandler) {
        this._cpNotesActionsRoot.removeEventListener("click", this._cpNotesActionsHandler, true);
      }

      this._cpNotesActionsRoot = null;
      this._cpNotesActionsHandler = null;
    } catch (_) {}

    try {
      if (this._cpVehicleSpeedRoot && this._cpVehicleSpeedHandler) {
        this._cpVehicleSpeedRoot.ownerDocument.removeEventListener("click", this._cpVehicleSpeedHandler, true);
      }

      this._cpVehicleSpeedRoot = null;
      this._cpVehicleSpeedHandler = null;
    } catch (_) {}

    try {
      this._cpRemoveCyberwareBasicListeners();
    } catch (_) {}

    try {
      this._cpRemoveCyberwareMechanicTypeListeners();
    } catch (_) {}

    try {
      this._cpRemoveCyberwareSkillSearchListeners();
    } catch (_) {}

    try {
      this._cpRemoveCyberwareSyncListeners();
    } catch (_) {}

    try {
      this._cpRemoveCyberwareSiblingRefresh();
    } catch (_) {}

    try {
      if (this._cpSkillItemControlsRoot && this._cpSkillItemControlsHandler) {
        this._cpSkillItemControlsRoot.removeEventListener("change", this._cpSkillItemControlsHandler, true);
      }

      this._cpSkillItemControlsRoot = null;
      this._cpSkillItemControlsHandler = null;
    } catch (_) {}

    return super._preClose(options);
  }

  /**
   * @override
   *
   * ⛔ THE NUMERIC REFUSAL RUNS FIRST, before any of the per-type coercion below. An unreadable box
   * (Firefox holds a letter in `input[type=number]`; Chromium holds "1e" the same way) reports an
   * EMPTY value, which the coercions here would faithfully turn into a stored 0 — `fixNum` on a skill
   * level, `Number.isFinite(n) ? n : 0` on a cyberware slot count. Refusing at the top means those
   * paths never see the empty read at all and the stored figure survives. Same guard, same idiom, as
   * the character sheet (`CyberpunkActorSheet._processFormData`).
   */
  _processFormData(event, form, formData) {
    const data = super._processFormData(event, form, formData);
    refuseUnreadableNumberFields(data, form, this.document);
    refuseUnreadableFormulaFields(data, form, this.document);

    if (this.item.type === "cyberware") {
      const pickLastString = (v) => {
        if (Array.isArray(v)) return v.length ? String(v[v.length - 1] ?? "") : "";
        return v == null ? "" : String(v);
      };
      const t = foundry.utils.getProperty(data, "system.cyberwareType");
      if (t !== undefined) {
        foundry.utils.setProperty(data, "system.cyberwareType", pickLastString(t));
      }

      const ap = foundry.utils.getProperty(data, "system.Module.AllowedParentCyberwareType");
      if (ap !== undefined) {
        foundry.utils.setProperty(data, "system.Module.AllowedParentCyberwareType", pickLastString(ap));
      }

      const slots = foundry.utils.getProperty(data, "system.Module.SlotsTaken");
      if (slots !== undefined) {
        const n = Number(slots);
        foundry.utils.setProperty(data, "system.Module.SlotsTaken", Number.isFinite(n) ? n : 0);
      }
    }

    if (this.item.type === "skill") {
      const fixNum = v => {
        const n = parseInt(v ?? 0, 10);
        return isNaN(n) ? 0 : n;
      };

      // In Foundry v14 an ItemSheet change submit may contain only the changed
      // input, not the complete form. Do not create missing skill fields here,
      // or changing level will overwrite chipLevel with 0 and vice versa.
      if (foundry.utils.hasProperty(data, "system.level")) {
        foundry.utils.setProperty(data, "system.level", fixNum(foundry.utils.getProperty(data, "system.level")));
      }
      if (foundry.utils.hasProperty(data, "system.chipLevel")) {
        foundry.utils.setProperty(data, "system.chipLevel", fixNum(foundry.utils.getProperty(data, "system.chipLevel")));
      }
    }

    const legacy = foundry.utils.getProperty(data, "system.chipped");
    if (legacy !== undefined) {
      foundry.utils.setProperty(data, "system.isChipped", !!legacy);
      if (data.system && "chipped" in data.system) delete data.system.chipped;
    }

    if (this.item.type === "cyberware") {
      const equip = foundry.utils.getProperty(data, "system.equipped");
      if (equip === true) {
        const zone = String(
          foundry.utils.getProperty(data, "system.MountZone") ||
          foundry.utils.getProperty(data, "system.CyberBodyType.Type") ||
          this.item.system?.MountZone ||
          this.item.system?.CyberBodyType?.Type ||
          ""
        );
        const loc = String(
          foundry.utils.getProperty(data, "system.CyberBodyType.Location") ||
          this.item.system?.CyberBodyType?.Location ||
          ""
        );
        const side = this._cpCyberwareEquipSideDefault(zone, loc);
        if (side) foundry.utils.setProperty(data, "system.CyberBodyType.Location", side);
      }
    }

    return data;
  }

  /**
   * Collect the chip level aggregate for all of the actor's chip implants
   * Take the maximum chip level for each affected skill.
  */
  async _cp_syncChipLevelsToSkills() {
    const actor = this.item.actor;
    if (!actor) return;

    const chipItems = actor.items.filter(i =>
      i.type === "cyberware" &&
      cwHasType(i, "Chip") &&
      i.system?.equipped !== false &&
      !!i.system?.CyberWorkType?.ChipActive
    );

    const agg = {};
    for (const cw of chipItems) {
      const map = cw.system?.CyberWorkType?.ChipSkills || {};
      for (const [key, lvl] of Object.entries(map)) {
        const n = Number(lvl) || 0;
        if (n < 0) continue;
        agg[key] = Math.max(agg[key] ?? 0, n);
      }
    }

    const skillItems = actor.items.filter(i => i.type === "skill");
    const updates = [];
    const updatedSkillIds = [];

    for (const s of skillItems) {
      const want = Number(agg[s.id] ?? agg[s.name] ?? 0);
      const cur  = Number(s.system?.chipLevel || 0);
      if (want !== cur) {
        updates.push({ _id: s.id, "system.chipLevel": want });
        updatedSkillIds.push(s.id);
      }
    }

    if (updates.length) {
      await actor.updateEmbeddedDocuments("Item", updates, { render: false });

      for (const sid of updatedSkillIds) {
        const sk = actor.items.get(sid);
        if (sk?.sheet?.rendered) sk.sheet.render(true);
      }
    }
  }
  /**
   * Set system.isChipped for skills based on all active chips of the actor
   * true — if there is at least one active chip for the skill that grants this skill
   * false — if there are no active chips for the skill
  */
  async _cp_syncActiveFlagsToSkills() {
    const actor = this.item.actor;
    if (!actor) return;

    const activeChips = actor.items.filter(i =>
      i.type === "cyberware" &&
      cwHasType(i, "Chip") &&
      i.system?.equipped !== false &&
      !!i.system?.CyberWorkType?.ChipActive
    );

    const activeMap = {};
    for (const ch of activeChips) {
      const skills = ch.system?.CyberWorkType?.ChipSkills || {};
      for (const key of Object.keys(skills)) activeMap[key] = true;
    }

    const skills = actor.items.filter(i => i.type === "skill");
    const updates = [];
    const updatedIds = [];
    for (const s of skills) {
      const want = !!(activeMap[s.id] ?? activeMap[s.name]);
      const cur  = !!(s.system?.isChipped);
      if (want !== cur) {
        updates.push({ _id: s.id, "system.isChipped": want });
        updatedIds.push(s.id);
      }
    }
    if (updates.length) {
      await actor.updateEmbeddedDocuments("Item", updates, { render: false });
      for (const sid of updatedIds) {
        const sk = actor.items.get(sid);
        if (sk?.sheet?.rendered) sk.sheet.render(true);
      }
    }
  }
}

/**
 * A dropdown that SHOWS an unrecognised stored value instead of hiding it (user ruling 2026-09-20).
 * The base select partial marks the option whose value equals the stored one; with none equal the browser
 * shows the first option (or the blank), and the next submit SAVES that - the rewrite this project spent a
 * day on. So when the stored value is not one of the choices, it is appended as its own entry, labelled
 * as not a listed choice: the GM sees "standard (not a listed choice)" sitting in the box, and a submit
 * keeps it. Read-time canonicalisation (the data models) means only a genuinely unknown string gets here.
 * Blank never does: blank is the partial's own allowBlank option. Pure.
 * @param {(string|{value:string,label?:string,localKey?:string})[]} choices
 * @param {*} stored
 */
export function withStoredValue(choices, stored) {
  const s = String(stored ?? "").trim();
  if (s === "") return choices;
  const has = (choices ?? []).some((c) => (typeof c === "string" ? c : c?.value) === s);
  if (has) return choices;
  return [...(choices ?? []), { value: s, label: localizeParam("SelectNotListed", { value: s }) }];
}

// This is where all the magic values go, because cyberpunk has SO many of those
// Any given string value is the same as its key in the localization file, and will be used for translation
import { cloneSystemDefault, DEFAULT_HIT_LOCATIONS, STAT_KEYS } from "./constants.js";
import { apiHelper } from "./system-api.js";
// ⚠ THIS IS A DELIBERATE IMPORT CYCLE, AND IT IS SAFE FOR ONE STATED REASON. `combat/area-delivery.js`
// imports `caliberMatches` / `normalizeCaliber` back out of this file, so the two modules reference each
// other. Neither one USES the other at module-evaluation time — every reference is inside a function
// body, and both sides' bindings are plain `export function` declarations, which ESM initialises during
// instantiation rather than during evaluation. So whichever of the two Foundry happens to load first,
// the other's names are already bound by the time anything calls them. Do NOT add a top-level constant
// here that is computed from an area-delivery export: that WOULD run during evaluation and would read
// undefined on one of the two load orders.
import { weaponDetonates } from "./combat/area-delivery.js";
import { correctedAttackType } from "./data-corrections.js";

// Prefer the base system's lookup helpers (game.cyberpunk.api.lookups) at call time; fall back to the
// local copies (the _-prefixed functions below). See module/system-api.js. (Data tables stay local.)
export const defaultHitLocations       = apiHelper("lookups", "defaultHitLocations", _defaultHitLocations);
export const strengthDamageBonus       = apiHelper("lookups", "strengthDamageBonus", _strengthDamageBonus);
export const getFnff2DamageBonusSymbol = apiHelper("lookups", "getFnff2DamageBonusSymbol", _getFnff2DamageBonusSymbol);
// Two SUPERSETS of the base's helpers of the same name, so they wait for a base that DECLARES it owns
// the martial layer before its versions are used — see module/system-api.js. _isFnff2Enabled resolves
// the toggle without throwing when the setting is not registered (the base reads it unguarded, and
// the martial engine calls this on a vanilla actor); _getMartialActionBonus takes a third argument,
// the per-skill bonus map that backs custom styles and per-skill overrides, which the base's
// two-argument copy accepts and drops.
export const isFnff2Enabled            = apiHelper("lookups", "isFnff2Enabled", _isFnff2Enabled, { requiresFeature: "martial" });
export const getMartialActionBonus     = apiHelper("lookups", "getMartialActionBonus", _getMartialActionBonus, { requiresFeature: "martial" });

// Module flag / settings scope (per-file convention used across the module).
const SCOPE = "cp2020-augmented";

export let weaponTypes = {
    pistol: "Pistol",
    submachinegun: "SMG",
    shotgun: "Shotgun",
    rifle: "Rifle",
    heavy: "Heavy",
    melee: "Melee",
    exotic: "Exotic"
}
export let attackSkills = {
    "Pistol": ["Handgun"],
    "SMG": ["Submachinegun"],
    "Shotgun": ["Rifle"],
    // "Rifle": [localize("Rifle")],
    "Rifle": ["Rifle"],
    "Heavy": ["HeavyWeapons"],
    // Trained martial arts get added in item-sheet for now
    "Melee": ["Fencing", "Melee", "Brawling"],
    // No limitations for exotic, go nuts
    "Exotic": []
}

export function getStatNames() {
  return [...STAT_KEYS];
}

// How a weapon attacks. Something like pistol or an SMG have rigid rules on how they can attack, but shotguns can be regular or auto shotgun, exotic can be laser, etc. So this is for weird and special stuff that isn't necessarily covered by the weapon's type or other information
// If we change attack type to be an array, we could say, have ["BEAM" "LASER"]
export let rangedAttackTypes = {
    semiAuto: "SemiAuto",
    auto: "Auto",
    // Strange ranged weapons
    paint: "Paint",
    drugs: "Drugs",
    acid: "Acid",
    taser: "Taser",
    dart: "Dart",
    squirt: "Squirt",
    throwable: "Throw",
    archer: "Archer",
    // Beam weapons
    laser: "Laser",
    microwave: "Microwave",
    // Area effect weapons
    shotgun: "Shotgun",
    autoshotgun: "Autoshotgun",
    grenade: "Grenade", // Separate entry from throwable because grenades have different throw distance
    gas: "Gas",
    flamethrow: "Flamethrow",
    landmine: "Landmine",
    claymore: "Claymore",
    rpg: "RPG", // Fired same as with other grenade launchers or shoulder mounts, so not sure if should be here,
    missile: "Missile",
    explosiveCharge: "Explocharge"
}

/**
 * Beam/energy weapons (laser, microwave) recharge from a power source instead of consuming
 * ammunition — CP2020 (FNFF): "Like lasers, microwavers recharge from a wall socket." They keep a
 * finite shot pool but are reloaded by recharging (no ammo item / no purchase). Keyed off attackType,
 * so it ignores the weapon's (often "Special"/blank) ammoType.
 * @param {string} attackType  the weapon's system.attackType
 * @returns {boolean}
 */
export function isEnergyAttackType(attackType) {
  const a = String(attackType ?? "").toLowerCase();
  return a === "laser" || a === "microwave";
}

export let meleeAttackTypes = {
    melee: "Melee", // Regular melee bonk
    mono: "Mono", // Monokatanas, etc
    martial: "Martial", // Martial arts! Here, the chosen attack skill does not matter
    cyberbeast: "Beast"
}

// There's a lot of these, so here's a sorted one for convenience 
export let sortedAttackTypes = Object.values(rangedAttackTypes).concat(Object.values(meleeAttackTypes)).sort();

// These are preceded by Conceal, as for example, conceal Jacket is in fact supposed to show "Jacket/Coat/Shoulder Rig", so just "Jacket" doesn't make sense
export let concealability = {
    pocket: "ConcealPocket",
    jacket: "ConcealJacket",
    longcoat: "ConcealLongcoat",
    noHide: "ConcealNoHide"
}

export let availability = {
    excellent: "Excellent",
    common: "Common",
    poor: "Poor",
    rare: "Rare"
}

export let reliability = {
    very: "VeryReliable",
    standard: "Standard",
    unreliable: "Unreliable"
}

export let fireModes = {
    fullAuto: "FullAuto",
    threeRoundBurst: "ThreeRoundBurst",
    suppressive: "Suppressive",
    // Really semi auto is any none auto with RoF with more than 1
    semiAuto: "SemiAuto"
}
// The same enum under a name no function shadows (rangedModifiers keeps a local `fireModes` ARRAY).
const FIRE_MODE = fireModes;

// Vehicle class suggestions for the item sheet's soft-enum datalist (VEHICLE-SPEC.md §4/§6:
// `vehicleType` is a free string so the books' own type vocabulary survives — "Super-heavy
// Construction Vehicle" stays intact — while these common values keep filtering consistent).
// Stored raw (data, not UI labels), same as the mph/kph unit designations.
export const VEHICLE_TYPE_SUGGESTIONS = [
  "Car", "Cycle", "Truck", "Hovercraft", "AV (Aerodyne)", "Helicopter", "Fixed-Wing",
  "Osprey", "Dirigible", "Boat", "Submarine", "Spacecraft", "Tank", "APC/IFV",
  "RPV/Drone", "Ultralight", "Construction", "ACPA (Powered Armor)"
];

/* ──────────────────────────────────────────────────────────────────────────
 * AMMUNITION: types (calibers) + modifiers (loads)
 *
 * CP2020 ammo has two axes:
 *   - TYPE (caliber): what a weapon accepts (weapon.system.ammoType), e.g. "9mm".
 *   - MODIFIER (load): how the round behaves and what it costs, e.g. AP / Hollow-Point.
 *
 * Box size & price come from the caliber's COST CLASS (CP2020 Core "Reloads & Options");
 * the modifier applies a cost multiplier. Two optional settings switch firearm pricing to
 * Blackhand's Guide conventions (uniform box-of-100; brass ×3).
 * Sources: CP2020 Core; Reference Book (7.62 NATO vs 7.62 Soviet); Blackhand's Guide
 * (consolidating Cyberpunk 2020 + Chromebook 1 & 2) for modifier cost multipliers.
 * ────────────────────────────────────────────────────────────────────────── */

// Per-class box size / price. Core defaults; Blackhand's Guide alternative.
export const AMMO_COST_CLASSES = {
  lightPistol:     { label: "Light Pistol / Lt. SMG",  core: { box: 100, price: 15 }, blackhands: { box: 100, price: 15 } },
  mediumPistol:    { label: "Medium Pistol / SMG",     core: { box: 50,  price: 15 }, blackhands: { box: 100, price: 30 } },
  heavyPistol:     { label: "Heavy Pistol / Hvy. SMG", core: { box: 50,  price: 18 }, blackhands: { box: 100, price: 36 } },
  veryHeavyPistol: { label: "Very Heavy Pistol",       core: { box: 50,  price: 20 }, blackhands: { box: 100, price: 40 } },
  assaultRifle:    { label: "Assault Rifle",           core: { box: 100, price: 40 }, blackhands: { box: 100, price: 40 } },
  shotgun:         { label: "Shotgun",                 core: { box: 12,  price: 15 }, blackhands: { box: 12,  price: 15 } },
  airgun:          { label: "Airgun",                  core: { box: 100, price: 6  }, blackhands: { box: 100, price: 6  } },
  needlegun:       { label: "Needlegun",               core: { box: 50,  price: 25 }, blackhands: { box: 100, price: 50 } },
  cannon20mm:      { label: "20mm Cannon",             core: { box: 1,   price: 25 }, blackhands: { box: 1,   price: 25 } },
  arrows:          { label: "Arrows",                  core: { box: 12,  price: 24 }, blackhands: { box: 12,  price: 24 } },
  crossbow:        { label: "Crossbow Bolts",          core: { box: 12,  price: 30 }, blackhands: { box: 12,  price: 30 } },
  // Core p.68 and Blackhand's p.45 both price a "Flamethrower Reload" at 50 eb — a TANK, not a shot. The F-253's
  // tank is 10 shots (its `shots`), so the box is one of its reloads; the 4-shot weapons (the cyberlimb flamer,
  // the Dragon) draw 4 of the 10 per reload. User ruling 2026-10-31.
  flamethrower:    { label: "Flamethrower Fuel",       core: { box: 10,  price: 50 }, blackhands: { box: 10,  price: 50 } },
  // Two rounds the books price on their own line rather than by weapon class (ammo audit 2026-11, Table C):
  // Blackhand's p.16 "5.2mm ammo costs 50eb per box of 50"; Blackhand's p.33, the 18mm gyrojet, "Ammunition costs
  // 20 eb per round". Each is its own class so the printed figure is the figure the shop charges.
  pistol52mm:      { label: "5.2mm ET Pistol",         core: { box: 50,  price: 50 }, blackhands: { box: 50,  price: 50 } },
  gyrojet18mm:     { label: "18mm Gyrojet (per round)",core: { box: 1,   price: 20 }, blackhands: { box: 1,   price: 20 } },
  none:            { label: "—",                       core: { box: 1,   price: 0  }, blackhands: { box: 1,   price: 0  } }
};

// Built-in calibers. costClass keys into AMMO_COST_CLASSES.
// 7.62 is split into NATO ("7.62") and Soviet ("7.62sov") per the Reference Book rifle table.
export const CALIBERS = {
  ".22":     { label: ".22",            costClass: "lightPistol" },
  ".25":     { label: ".25",            costClass: "lightPistol" },
  ".38":     { label: ".38",            costClass: "lightPistol" },
  "5mm":     { label: "5mm",            costClass: "lightPistol" },
  "6mm":     { label: "6mm",            costClass: "lightPistol" },
  "9mm":     { label: "9mm",            costClass: "mediumPistol" },
  ".45":     { label: ".45",            costClass: "mediumPistol" },
  ".357":    { label: ".357",           costClass: "heavyPistol" },
  "10mm":    { label: "10mm",           costClass: "heavyPistol" },
  "11mm":    { label: "11mm",           costClass: "heavyPistol" },
  ".44":     { label: ".44",            costClass: "veryHeavyPistol" },
  "12mm":    { label: "12mm",           costClass: "veryHeavyPistol" },
  "5.56":    { label: "5.56",           costClass: "assaultRifle" },
  "7.62":    { label: "7.62 (NATO)",    costClass: "assaultRifle" },
  "7.62sov": { label: "7.62 Soviet",    costClass: "assaultRifle" },
  "30-06":   { label: "30-06",          costClass: "assaultRifle" },
  "00":      { label: "00 Buck / Slug", costClass: "shotgun" },
  "20mm":    { label: "20mm",           costClass: "cannon20mm" },
  "Arrow":   { label: "Arrow",          costClass: "arrows" },
  "Bolt":    { label: "Crossbow Bolt",  costClass: "crossbow" },
  "Airgun":  { label: "Airgun Pellet",  costClass: "airgun" },
  "Needle":  { label: "Needlegun Round",costClass: "needlegun" },
  "Napalm":  { label: "Flamethrower Fuel", costClass: "flamethrower" },

  /* ── Printed bores the weapon data uses (ammo audit 2026-11, Table C; user ruling 2026-11-05: every printed bore
   * with a weapon on it gets an entry). The cost class is the band the audit named from the weapon's own damage
   * (CALIBER-REGISTRY-PROPOSAL.md §4); a bore whose damage sits in no band, and whose price no book prints, is
   * `none` — a 0eb row the referee can see and rule on, never an invented figure. ─────────────────────────── */
  // Rifle bores (assaultRifle band). 5.45: Corpbook 3 p.71 / Blackhand's p.27, p.29 — the Soviet 5.45 of the AK-74
  // family, the module's NATO/Soviet split as for 7.62. 6.5mm: Blackhand's p.28, p.34 (6.5MM HYBRID), Firestorm
  // Shockwave (6.5mm ETE). .300: Blackhand's p.31 (.300MAG), Chromebook 2 p.36. 4.5mm: Chromebook 1 p.45, Home of the
  // Brave p.82, Blackhand's p.28. 5.5mm: Chromebook 1 p.50, Blackhand's p.27. 7mm: Chromebook 1 p.54 (rifle, 5D6),
  // Blackhand's p.27 — the eleven "7 mm" PISTOL rows at 1D6+2 are priced in this band too (a pricing ruling owed:
  // the proposal's SPLIT). 7.5mm: Blackhand's p.29, Rough Guide p.34 (liquid propellant). 8.5mm: Blackhand's p.32 (ramjet).
  "5.45":    { label: "5.45 Soviet",    costClass: "assaultRifle" },
  "6.5mm":   { label: "6.5mm",          costClass: "assaultRifle" },
  ".300":    { label: ".300 Win. Mag.", costClass: "assaultRifle" },
  "4.5mm":   { label: "4.5mm",          costClass: "assaultRifle" },
  "5.5mm":   { label: "5.5mm",          costClass: "assaultRifle" },
  "7mm":     { label: "7mm",            costClass: "assaultRifle" },
  "7.5mm":   { label: "7.5mm",          costClass: "assaultRifle" },
  "8.5mm":   { label: "8.5mm Ramjet",   costClass: "assaultRifle" },
  // Pistol bores. .454: Chromebook 1 p.52 (.454 Casull), Blackhand's p.16, Interface 1.1 p.23. .477: Solo of Fortune
  // p.50, Blackhand's p.17. 14mm: Solo of Fortune 2, Blackhand's p.38. .50 Short: Solo of Fortune p.47, Blackhand's
  // p.14. .666: Solo of Fortune 2, Blackhand's p.38 (7D6+3 — above every band; the top pistol class is the nearest,
  // a pricing ruling owed). .41: Blackhand's p.11, Solo of Fortune 2 (Bronson). .338: Chromebook 2 p.40, Blackhand's
  // p.15. 5.7mm: Blackhand's p.32, p.34 (3D6).
  ".454":    { label: ".454",           costClass: "veryHeavyPistol" },
  ".477":    { label: ".477",           costClass: "veryHeavyPistol" },
  "14mm":    { label: "14mm",           costClass: "veryHeavyPistol" },
  ".50short":{ label: ".50 Short",      costClass: "veryHeavyPistol" },
  ".666":    { label: ".666 Magnum",    costClass: "veryHeavyPistol" },
  ".41":     { label: ".41",            costClass: "heavyPistol" },
  ".338":    { label: ".338",           costClass: "heavyPistol" },
  "5.7mm":   { label: "5.7mm",          costClass: "heavyPistol" },
  // Rounds the books price on their own line (the two classes above the registry).
  "5.2mm":   { label: "5.2mm ET",       costClass: "pistol52mm" },
  "18mm":    { label: "18mm Gyrojet",   costClass: "gyrojet18mm" },
  // The Tsunami "Airhammer" fires a 5.3x19mm projectile by compressed air (Blackhand's p.9) — the airgun class, a
  // pricing ruling owed.
  "5.3mm":   { label: "5.3mm Airhammer",costClass: "airgun" },
  // Printed, in use, and priced by no book: 12.7mm/.50 BMG (Blackhand's p.30, p.38 — 6D10), 13mm (Blackhand's p.32),
  // 14.5mm (Blackhand's p.38 — 7D10), 15mm Kurz/BMG (Blackhand's p.37, Neo Tribes), 25mm Cockerill (Blackhand's p.36),
  // 30mm EHI (Chromebook 2 p.41), .177 explosive caseless (Blackhand's p.18), 4mm flechette (Blackhand's p.14), 7.7mm
  // (Firestorm Stormfront — pistol-band damage on a rifle). Each resolves so its weapon can load; the price is his call.
  "12.7mm":  { label: "12.7mm / .50 BMG", costClass: "none" },
  "13mm":    { label: "13mm",           costClass: "none" },
  "14.5mm":  { label: "14.5mm",         costClass: "none" },
  "15mm":    { label: "15mm",           costClass: "none" },
  "25mm":    { label: "25mm Cockerill", costClass: "none" },
  "30mmEHI": { label: "30mm EHI",       costClass: "none" },
  ".177":    { label: ".177 Explosive", costClass: "none" },
  "4mm":     { label: "4mm Flechette",  costClass: "none" },
  "7.7mm":   { label: "7.7mm",          costClass: "none" }
};

// Ammo modifiers (loads). costMult = ×basic ammo cost. mech values are applied as DEFAULTS
// to an ammo item when its modifier is chosen, and remain editable on the item afterward.
// `families` scopes a modifier to compatible ammo families (see caliberFamily): a firearm load
// can't be put on arrows and an arrow load can't be put on a bullet (user constraint). A modifier
// with NO families is universal (Standard). D4: the arrow/shell variants (Broadhead/Spinner/Target/
// Stundart) are wired here as modifiers rather than as their own items (numbers from captured prose).
export const AMMO_MODIFIERS = {
  standard:    { label: "Standard",          costMult: 1,     mech: { armorMultSoft: 1,   armorMultHard: 1,   penDamageMult: 1,   bonusDamageFormula: "" } },
  ap:          { label: "Armor-Piercing",    costMult: 3,     families: ["firearm", "shotgun"], mech: { armorMultSoft: 0.5, armorMultHard: 0.5, penDamageMult: 0.5, bonusDamageFormula: "" } },
  hollowPoint: { label: "Hollow-Point",      costMult: 1.125, families: ["firearm"], mech: { armorMultSoft: 2,   armorMultHard: 2,   penDamageMult: 1.5, bonusDamageFormula: "" } },
  api:         { label: "Armor-Piercing Incendiary", costMult: 4, families: ["firearm"], mech: { armorMultSoft: 0.5, armorMultHard: 0.5, penDamageMult: 0.5, dotEnabled: true, dotTurns: 2, dotDamageFormula: "1d6", dotType: "fire" } },
  dualPurpose: { label: "Dual-Purpose",      costMult: 4,     families: ["firearm"], mech: { armorMultSoft: 0.5, armorMultHard: 0.5, penDamageMult: 0.5, bonusDamageFormula: "" } },
  rubber:      { label: "Rubber",            costMult: 0.333, families: ["firearm"], mech: { armorMultSoft: 1,   armorMultHard: 1,   penDamageMult: 0.5, stunSaveOnHit: true } },
  // Shotgun flechettes are their own printed shell — "8eb apiece … 4D6AP, armor and damage ×1/4" (Blackhand's p.46 /
  // Chromebook 2 p.47) — priced per round for the shotgun family; the generic Kendachi flechette (5× basic) is the bullet.
  flechette:   { label: "Flechette",         costMult: 5,     costPerRoundByFamily: { shotgun: 8 }, families: ["firearm", "shotgun"], mech: { armorMultSoft: 0.25, armorMultHard: 0.25, penDamageMult: 0.5, spreadMode: "flechette" } },
  safety:      { label: "Safety",            costMult: 6,     families: ["firearm"], mech: { armorMultSoft: 2,   armorMultHard: 2,   penDamageMult: 3 } },
  brassCased:  { label: "Brass-cased",       costMult: 2, costMultBlackhands: 3, families: ["firearm"], mech: {} },
  // D4 arrow loads (arrow/crossbow family only). Broadhead/Spinner "act as a knife for armor
  // penetration" → past-armor damage ×2 / ×3; Target arrows halve all armor SP.
  broadhead:   { label: "Broadhead",         costMult: 1,     families: ["arrow"], mech: { penDamageMult: 2 } },
  spinner:     { label: "Spinner",           costMult: 1,     families: ["arrow"], mech: { penDamageMult: 3 } },
  target:      { label: "Target",            costMult: 1,     families: ["arrow"], mech: { armorMultSoft: 0.5, armorMultHard: 0.5 } },
  // D4 shotgun load (shotgun family only). Stundart shell: -2 to the target's Stun save.
  stundart:    { label: "Stundart",          costMult: 1,     costPerRound: 5, families: ["shotgun"], mech: { stunSaveOnHit: true, stunSaveMod: -2 },
                 printed: "Stundart (Blackhand's p.46): a capacitor dart from any shotgun or 25mm launcher, to 100 m; -2 to Stun Saves; penetrates soft armor up to 10 SP. 20eb per pack of four." },
  // ⭐ THE SINGLE-PROJECTILE SHELL. The registry models ONE shotgun caliber — "00", labelled
  // "00 Buck / Slug" — so the cartridge cannot say which of the two is in the chamber, and the
  // pattern rule below reads the SHELL's default (buckshot) off that caliber. A slug is therefore
  // expressed as a LOAD, which is also what it physically is: the same hull, a different projectile.
  // `spreadMode: "slug"` is the whole mechanic — spreadModeForAmmo reads it and hands the shot back
  // to the ordinary single-target flow (CP2020 p.109 AP behaviour is the modifier's own business).
  slug:        { label: "Slug",              costMult: 1,     families: ["shotgun"], mech: { spreadMode: "slug" },
                 printed: "Slug (Core p.108, Blackhand's p.46): one rigid-core bullet instead of shot; 3D6+1 (20 ga), 4D6+2 (12 ga), 5D6+3 (10 ga) at all ranges, no pattern; AP, and damage that penetrates hard armor is not halved." },
  // ── THE SHOTGUN'S PRINTED SHELLS (Blackhand's Street Weapons 2020 p.46; Chromebook 2 p.47 / Home of the Brave) ──
  // User ruling 2026-12-23: the shelf lists what the books print for a shotgun, at the printed price, first; the
  // mechanics each shell describes come later (`pending: true` = not modelled yet — the shell fires as the pattern the
  // caliber already fires, and the bought box carries the book's line in its notes so the table can rule by hand).
  // Prices are per round where the book prints them so (`costPerRound`, × the box of 12); a book range is its midpoint.
  apfsds:      { label: "APFSDS",            costPerRound: 10,  families: ["shotgun"], mech: {}, pending: true,
                 printed: "APFSDS (Blackhand's p.46): a 5.5 mm fin-stabilised discarding-sabot penetrator from a 12 or 10 ga shotgun; 6D6 AP; effective range 25 m. 10eb per round." },
  flare:       { label: "Flare",             costPerRound: 1.1, families: ["shotgun"], mech: {}, pending: true,
                 printed: "Flare (Blackhand's p.46): lights a 30 m diameter; fired as a regular shell, 2D6+2 and 1D6/2 fire damage per round. 25–30eb per box of 25." },
  flashBang:   { label: "Flash-Bang",        costPerRound: 1.3, families: ["shotgun"], mech: {}, pending: true,
                 printed: "Flash-Bang (Blackhand's p.46): a small flash-bang: within 2 m (5 m indoors) a Stun/Shock Save and a Difficulty 20 REF test or stunned one turn and blinded two; anti-dazzle negates the flash; self-detonates at 25 m. 30–35eb per box of 25." },
  gasShell:    { label: "Gas",               costPerRound: 5,   families: ["shotgun"], mech: {}, pending: true,
                 printed: "Gas (Blackhand's p.46): a gas pellet affecting everyone within 1–2 m of the burst as a dose of the agent loaded. Tear or nausea 5eb per round; hallucinogen or sleep 10eb; biotoxin 25eb (military only)." },
  heShell:     { label: "HE",                costPerRound: 5,   families: ["shotgun"], mech: {}, pending: true,
                 printed: "HE (Blackhand's p.46): high explosive; 4D6 in a 1/2 m radius per shell. 5eb per round." },
  smoke:       { label: "Smoke",             costPerRound: 0.7, families: ["shotgun"], mech: {}, pending: true,
                 printed: "Smoke (Blackhand's p.46): no damage; obscures a 3 m circle with dense smoke. 15–20eb per box of 25." },
  // Stingers are the shotgun's less-than-lethal shell; until their own rule is modelled they fire as the rubber round does
  // (the same printed words: "damage is Stun only beyond 3m"), so a referee who loaded Rubber before loses nothing.
  stingers:    { label: "Stingers",          costPerRound: 0.6, families: ["shotgun"], mech: { armorMultSoft: 1, armorMultHard: 1, penDamageMult: 0.5, stunSaveOnHit: true }, pending: true,
                 printed: "Stingers (Blackhand's p.46): 12 ga — damage is Stun only beyond 3 m, 4D6 under it; 10 ga — Stun only beyond 9 m, 5D6 under it. 15eb (12 ga) or 20eb (10 ga) per box of 25." },
  thermite:    { label: "Thermite",          costPerRound: 30,  families: ["shotgun"], mech: {}, pending: true,
                 printed: "Thermite (Blackhand's p.46): a narrow spray (half a pattern's width) of burning metal; 8D6 AP, healed at 1/3 the normal rate; every thermite shell over five through one barrel adds a 1-in-10 chance of ruining it. 30eb per round." },
  // ⭐ THE FLAMETHROWER'S ONE LOAD (user ruling 2026-10-31): a flame weapon fires napalm whatever its fuel item says
  // — the seam replaces the fuel's load fields with the weapon's own flame statement (combat/flame.js), so these
  // mech values are what a bought fuel item SHOWS on its sheet, not what fires: the burn that fires is the
  // WEAPON's own ladder (its `overTime` fire row). The only load the flamethrower family offers — the bullet loads
  // never reach it (modifierAppliesToCaliber).
  napalm:      { label: "Napalm",            costMult: 1,     families: ["flamethrower"], mech: { dotEnabled: true, dotTurns: 2, dotType: "fire", dotDamageFormula: "1d10" } }
};

// Ammo families for modifier compatibility. A caliber's family comes from its costClass; a modifier
// (above) lists the families it fits. Bows/crossbows share the "arrow" family; 00/slug is "shotgun";
// every cartridge caliber is "firearm".
const CALIBER_FAMILY = { arrows: "arrow", crossbow: "arrow", shotgun: "shotgun", flamethrower: "flamethrower" };

/** The ammo family for a caliber id ("arrow" | "shotgun" | "firearm"), or "" for an unset/unknown caliber. Pure-ish. */
export function caliberFamily(caliberId) {
  const id = normalizeCaliber(caliberId);
  if (!id) return "";
  const cal = getCalibers()[id];
  return CALIBER_FAMILY[cal?.costClass] ?? "firearm";
}

/* ── The spread pattern is a property of the CARTRIDGE, not of a stored flag ──────────────────── */

/** Every value `spreadModeForAmmo` can return. `buck` is the caliber-derived one. */
export const SPREAD_MODE_SINGLE = "single";
export const SPREAD_MODE_BUCK = "buck";
export const SPREAD_MODE_SLUG = "slug";
export const SPREAD_MODE_FLECHETTE = "flechette";

/**
 * The spread mode a fired round ACTUALLY has (CP2020 p.109). Pure of documents — takes the three
 * fields the weaponFired payload carries and answers "single" | "buck" | "flechette" | …
 *
 * ⭐ WHY THIS IS DERIVED AT FIRE TIME RATHER THAN STORED. The shotgun IS an area weapon in the Core
 * rules — its own Area Effect table lists it — so a shell fires a pattern because of what it is, not
 * because someone ticked a box on an item. Every shotgun ammo item in every existing world was seeded
 * `spreadMode: "single"` (the ammo-modifier seeder's default), so a rule that read the stored field
 * would have made the book behaviour reachable only by hand-editing ammo. Deriving it means an
 * untouched world's buckshot fires the pattern on the next shot, with no migration and no re-seed.
 *
 * The cases, in the order they are decided:
 *   1. `slug` — the ONE load that puts a single projectile down a shotgun barrel. It is checked FIRST
 *      because it is the exception to the caliber rule, and it is asked of the load two ways (the
 *      seeded `spreadMode` and the modifier id itself) so an item whose fields were edited apart still
 *      resolves the same. Slugs must NOT gain a pattern.
 *   2. ⭐ `flechette` throws the dart cloud FROM A SHOTGUN BARREL ONLY (user-ruled 2026-08-28, the
 *      Militech Ronin report: a rifle loading flechette was firing shotgun patterns). The flechette
 *      MODIFIER serves two ammo families — rifles load it for its armor arithmetic — and its whole
 *      mech block, spreadMode included, is copied onto the ammo item, so the declaration rode into
 *      cartridge calibers where a flechette round is physically ONE dart. A flechette SHELL is a
 *      dart cloud (p.108's class: a spread of small projectiles) and keeps the pattern; a flechette
 *      CARTRIDGE keeps quarter-armor and the ordinary single-target flow.
 *   3. Any other explicitly declared non-single mode wins — a hand-authored mode on a homebrew item
 *      keeps working exactly as it did.
 *   4. A non-shotgun caliber (or a caliber the registry does not know, including a blank one) is
 *      single-target. A blank caliber answering "single" is the deliberate safe default: an item with
 *      no cartridge recorded must not start throwing patterns.
 *   5. Everything left is a shotgun-family caliber firing its default load — buckshot.
 *
 * @param {{spreadMode?: string, caliber?: string, modifier?: string}} ammoFields
 * @returns {string} the resolved mode; "single" means the ordinary single-target damage flow
 */
export function spreadModeForAmmo({ spreadMode, caliber, modifier } = {}) {
  const declared = String(spreadMode ?? "").trim();
  if (declared === SPREAD_MODE_SLUG || String(modifier ?? "").trim() === SPREAD_MODE_SLUG) return SPREAD_MODE_SINGLE;
  if (declared === SPREAD_MODE_FLECHETTE && caliberFamily(caliber) !== "shotgun") return SPREAD_MODE_SINGLE;
  if (declared && declared !== SPREAD_MODE_SINGLE) return declared;
  if (caliberFamily(caliber) !== "shotgun") return SPREAD_MODE_SINGLE;
  return SPREAD_MODE_BUCK;
}

/** ⏪ RETIRED AS A SWITCH 2026-08-29 (settings-trim): OFF made a spread-configured shell behave like
 *  a slug, which loading a slug already does — the AMMO choice is the consent, and the mechanic only
 *  ever engages for rounds explicitly configured to spread. Kept as a function so `spreadFlowModeOf`
 *  and every other call site is unchanged (its OFF-orphan history stays instructive below). */
export function shotgunPatternEnabled() { return true; }

/**
 * WHICH FLOW OWNS A FIRED PAYLOAD — the ONE site every caller asks, and the only one that may.
 *
 * `spreadModeForAmmo` above answers what the ROUND is; this answers what the module will DO with it,
 * which is the same question plus the world's own switch. Three callers ask it and they must never be
 * able to answer differently: the single-target damage gate and the pattern damage gate in
 * combat/damage-hooks.js (`_spreadModeOf`), and the presentation rail's `patternFlowOwns`
 * (fx/effects.js), which decides whether the fan-out draws the burning ground or leaves it to the
 * pattern's confirm.
 *
 * ⭐ WHY THE SETTING BELONGS HERE AND NOT AT THE PATTERN GATE ALONE. It used to be read only by
 * `_hookSpread`, so with the pattern switched OFF a shell was claimed by NEITHER flow: the
 * single-target gate stood down because the cartridge derived to `buck`, and the pattern hook stood
 * down because the setting said no. No apply window opened, no pattern was thrown, and the shot simply
 * did no damage. Folding the switch into the shared answer makes "off" mean what a reader expects —
 * the module does not do patterns, so every shell takes the ordinary single-target route, exactly as
 * the slug already does — and it keeps the either/or an identity rather than a coincidence. The
 * presentation follows for free: with the pattern off, an incendiary shell's fires are drawn by the
 * fan-out again, because the flow that would otherwise have placed them does not exist.
 *
 * @param {{spreadMode?: string, caliber?: string, modifier?: string}} payload
 * @returns {string} "single" when the ordinary damage flow owns this shot, else the pattern's mode
 */
export function spreadFlowModeOf(payload) {
  const derived = spreadModeForAmmo({
    spreadMode: payload?.spreadMode, caliber: payload?.caliber, modifier: payload?.modifier,
  });
  if (derived === SPREAD_MODE_SINGLE) return SPREAD_MODE_SINGLE;
  return shotgunPatternEnabled() ? derived : SPREAD_MODE_SINGLE;
}

/**
 * ⏪ THE BAND EDGES A CALLER GETS WHEN IT NAMES NO WEAPON RANGE — the fixed metres this ladder used
 * before the edges became per-weapon, kept as the COMPAT PATH and not as the rule.
 *
 * Every live caller now threads the firing weapon's own Range (see `spreadBandSpec` below), so these
 * two numbers are reached only by a payload assembled before that field existed, by a weapon whose
 * Range is blank or zero, or by a direct call (a macro, a keeper leg). Those callers keep exactly the
 * corridor they used to get rather than degrading to nonsense — a missing range must not collapse
 * every band onto "Close" or push every shot out to "Long".
 */
export const SPREAD_LEGACY_CLOSE_EDGE_M = 6;
export const SPREAD_LEGACY_MEDIUM_EDGE_M = 25;

/**
 * THE PATTERN'S RANGE BAND AND ITS WIDTH, from one distance — the ONE derivation, so the corridor a
 * shooter aims and the corridor the module plants cannot be two different shapes.
 *
 * Before placement moved to the front of the gesture this arithmetic existed once, inside the plant
 * (combat/damage-hooks.js `_placeSpreadZone`), and there was nothing else that needed it. There are two
 * readers now — the aim preview the shooter drags, and the plant that follows it — and a second copy of
 * a band ladder is how a preview starts promising a width the plant does not honour. Pure: no document,
 * no canvas, no setting.
 *
 * ⭐ THE BAND EDGES ARE FRACTIONS OF THE FIRING WEAPON'S OWN RANGE, NOT FIXED METRES (2026-08-16). The
 * shotgun table (Core **p.109**) prints its pattern against the range BANDS — Close/PB 1 m 4D6, Medium
 * 2 m 3D6, Long 3 m 2D6 — and the bands themselves are defined per weapon on p.99: Point Blank is
 * touching to 1 m, Close is a QUARTER of the weapon's Long range, Medium a HALF, Long the full range.
 * So the metre at which a pattern stops being Close is a fact about the gun, not a constant: a 50 m
 * shotgun turns Medium at 12.5 m, a 20 m holdout at 5 m. This ladder hard-coded 6 m / 25 m, which is
 * one particular weapon's answer applied to every weapon. The Close/PB row is one row in the book, so
 * the first edge is `max(1 m, range/4)` — a weapon whose quarter-range is under a metre still gives its
 * point-blank metre to the row that prints it.
 *
 * ⭐ PAST THE WEAPON'S FULL RANGE THE LONG ROW CONTINUES, and that is an INTERPRETATION the book leaves
 * open: p.99 names an Extreme band at 2× the range, but the shotgun table prints no Extreme row, so the
 * pattern beyond full range is simply unstated. The last printed row is what continues — the ladder
 * SATURATES at Long — rather than inventing a fourth width nobody printed.
 *
 * The widths default to the Core 1 / 2 / 3 metres and are overridden per load by the three
 * `spreadWidth*` fields the ammo carries.
 *
 * @param {number} distanceM  shooter → aim point, in metres
 * @param {{short?: number|string, medium?: number|string, long?: number|string}} widths per-load overrides
 * @param {number} [rangeM]   the firing weapon's own Long range in metres; absent → the compat edges
 * @returns {{band: string, widthM: number}}
 */
export function spreadBandSpec(distanceM, widths = {}, rangeM = null) {
  const d = Number(distanceM);
  const r = Number(rangeM);
  const known = Number.isFinite(r) && r > 0;
  const closeEdgeM = known ? Math.max(1, r / 4) : SPREAD_LEGACY_CLOSE_EDGE_M;
  const mediumEdgeM = known ? Math.max(closeEdgeM, r / 2) : SPREAD_LEGACY_MEDIUM_EDGE_M;
  const band = !Number.isFinite(d) || d <= closeEdgeM ? "Short" : (d <= mediumEdgeM ? "Medium" : "Long");
  const declared = band === "Short" ? widths.short : band === "Long" ? widths.long : widths.medium;
  const fallback = band === "Short" ? 1 : band === "Long" ? 3 : 2;
  const widthM = Number(declared);
  return { band, widthM: Number.isFinite(widthM) && widthM > 0 ? widthM : fallback };
}

/** The banded damage formula for a pattern — the load's own where it states one, else Core's. Pure. */
export function spreadBandDamage(band, formulas = {}) {
  const declared = band === "Short" ? formulas.short : band === "Long" ? formulas.long : formulas.medium;
  const stated = String(declared ?? "").trim();
  if (stated) return stated;
  return band === "Short" ? "4d6" : band === "Long" ? "2d6" : "3d6";
}

/**
 * DOES THIS WEAPON, AS IT STANDS RIGHT NOW, THROW A PATTERN? Asked BEFORE the trigger is pulled, which
 * is the one thing `spreadFlowModeOf` cannot be asked for on its own: that site reads a fired payload,
 * and the placement-first gesture has to know the answer while the payload does not exist yet.
 *
 * ⚠ IT MUST AGREE WITH THE SEAM, and the two read the cartridge from the same two places for that
 * reason: an AMMO item records the round it IS in `caliber`, a WEAPON records the round it TAKES in
 * `ammoType` (see seam-shim.js `ammoEffectFields`, which builds the fired payload the same way). A
 * disagreement here would arm an aim gesture for a shot that then resolves single-target, or skip the
 * gesture for one that patterns — so a keeper leg fires a real shell and asserts both answers match.
 *
 * @param {object} weapon a weapon Item (owned; the loaded ammo is looked up on its actor)
 * @returns {string} "single" when the ordinary flow owns it, else the pattern's mode
 */
export function weaponSpreadFlowMode(weapon) {
  const ammoSys = weapon?.actor?.items?.get?.(weapon?.system?.ammoItemId)?.system ?? null;
  const caliber = String(ammoSys?.caliber ?? "").trim() || String(weapon?.system?.ammoType ?? "").trim();
  return spreadFlowModeOf({ spreadMode: ammoSys?.spreadMode, caliber, modifier: ammoSys?.modifier });
}

/** True if `modifierId` can be loaded onto ammo of `caliberId`. Universal modifiers + unset calibers fit all. Pure-ish. */
export function modifierAppliesToCaliber(modifierId, caliberId) {
  const mod = AMMO_MODIFIERS[modifierId];
  if (!mod) return false;
  const fam = caliberFamily(caliberId);
  // ⭐ FUEL TAKES NO BULLET LOAD (user ruling 2026-10-31): the flamethrower family is CLOSED — only a load that names
  // it applies, and the universal Standard does not reach it either. A flame weapon shoots flame derived from
  // napalm; AP, hollow-point, rubber and the rest mean nothing to it.
  if (fam === "flamethrower") return Array.isArray(mod.families) && mod.families.includes(fam);
  if (!Array.isArray(mod.families) || !mod.families.length) return true;   // universal (Standard)
  if (!fam) return true;   // unset caliber → don't restrict yet
  return mod.families.includes(fam);
}

/** The modifiers valid for a caliber, as [id, def] entries (universal + family-matched). Pure-ish. */
export function modifiersForCaliber(caliberId) {
  return Object.entries(AMMO_MODIFIERS).filter(([id]) => modifierAppliesToCaliber(id, caliberId));
}

/** Merge built-in CALIBERS with any GM-registered custom calibers (world setting). */
export function getCalibers() {
  // Dual-scope: the fork's system copy is authoritative; fall back to the module shadow (vanilla).
  let custom = {};
  for (const scope of ["cyberpunk2020", "cp2020-augmented"]) {
    try {
      const raw = game.settings.get(scope, "customCalibers");
      if (raw && typeof raw === "object" && Object.keys(raw).length) { custom = raw; break; }
    } catch (e) { /* not registered under this scope */ }
  }
  return { ...CALIBERS, ...custom };
}

// Blackhand's-Guide ammo-pricing mode: "off" | "boxes" | "brass" | "both" (Core when unset). (Scope
// fixed: reads the cp2020-augmented setting, not the base system's — a copy-from-fork bug.)
function _blackhandsPricing() {
  try { return game.settings.get("cp2020-augmented", "ammoBlackhandsPricing") || "off"; } catch (e) { return "off"; }
}

/** A cheap fingerprint of everything the generated ammo catalog rows are built from: the GM's custom
 *  calibers and the Blackhand's pricing mode. Nothing else feeds them, so a caller that caches those
 *  rows can compare this string instead of rebuilding the whole caliber × load matrix every render,
 *  and a GM registering a caliber or flipping the pricing mode still lands on the next render. */
export function ammoCatalogSignature() {
  let custom = "";
  for (const scope of ["cyberpunk2020", "cp2020-augmented"]) {
    try {
      const raw = game.settings.get(scope, "customCalibers");
      if (raw && typeof raw === "object" && Object.keys(raw).length) { custom = JSON.stringify(raw); break; }
    } catch (e) { /* not registered under this scope */ }
  }
  return `${_blackhandsPricing()}|${custom}`;
}

/** Box size + price for a caliber, honoring the Blackhand's box-pricing mode. */
export function getCaliberBox(caliberId) {
  const cal = getCalibers()[caliberId];
  const cls = AMMO_COST_CLASSES[cal?.costClass] ?? AMMO_COST_CLASSES.none;
  const p = _blackhandsPricing();
  const conv = (p === "boxes" || p === "both") ? cls.blackhands : cls.core;
  return { box: Number(conv.box) || 1, price: Number(conv.price) || 0 };
}

/** Cost multiplier for a modifier, honoring the Blackhand's brass-pricing mode. */
export function getModifierCostMult(modifierId) {
  const mod = AMMO_MODIFIERS[modifierId] ?? AMMO_MODIFIERS.standard;
  const p = _blackhandsPricing();
  if (mod.costMultBlackhands !== undefined && (p === "brass" || p === "both")) {
    return Number(mod.costMultBlackhands) || 1;
  }
  return Number(mod.costMult) || 1;
}

/** Price for one box of (caliber + modifier). A load the books price PER ROUND (`costPerRound`, or per family —
 *  the shotgun's flechette shell) is priced as that × the box; every other load multiplies the caliber's box price. */
export function getAmmoBoxPrice(caliberId, modifierId) {
  const box = getCaliberBox(caliberId);
  const mod = AMMO_MODIFIERS[modifierId] ?? AMMO_MODIFIERS.standard;
  const perRound = Number(mod.costPerRoundByFamily?.[caliberFamily(caliberId)] ?? mod.costPerRound);
  if (Number.isFinite(perRound) && perRound > 0) return Math.round(perRound * box.box);
  return Math.round(box.price * getModifierCostMult(modifierId));
}

// Known data aliases/typos -> canonical caliber id. The Core rulebook prints the FN-FAL as
// "7.56" (a typo for 7.62) and the AK family as "7.62S" (Soviet), which the system data stored
// as "7.56"/"7.565". We normalize these at read-time so matching works WITHOUT mutating data.
const CALIBER_ALIASES = {
  "7.56":  "7.62",
  "7.565": "7.62sov",
  "7.62s": "7.62sov",
  "7.62S": "7.62sov",

  // Spelling variants shipped by the -add and supplement packs (import-staging/PACK-DATA-ROT-SWEEP.md
  // class A1). In every case the cartridge IS in CALIBERS above — the item just writes it with a
  // space, a leading dot, a trailing "mm", or in lower case. Aliasing here fixes every item that
  // spells it that way at once: both the reload match (caliberMatches) and the shop's box pricing
  // (getCaliberBox) read through normalizeCaliber. No item data is mutated.
  "5 mm":  "5mm",
  "6 mm":  "6mm",
  "9 mm":  "9mm",
  "10 mm": "10mm",
  "11 mm": "11mm",
  "12 mm": "12mm",
  ".30-06": "30-06",
  // The -add packs mark a cartridge's origin with a trailing letter ("S", "N", "C", …); CALIBERS
  // models one entry per bore, so the suffixed spelling resolves onto the same bore. Only the two
  // "S" spellings the sweep found are aliased — the rest of that vocabulary is an open registry
  // question (sweep class A2), deliberately left unaliased.
  "10 mm S": "10mm",
  "11 mm S": "11mm",
  // Trailing-"mm" spellings. 7.62 has two registry entries (NATO "7.62" / Soviet "7.62sov") and the
  // bare "7.62mm" spelling does not say which — it resolves to NATO, the sweep's suggestion; the
  // three items that use it are on the book-verification list.
  "5.56mm": "5.56",
  "7.62mm": "7.62",
  // Lower-cased, pluralized projectile names.
  "arrows": "Arrow",
  "bolt":   "Bolt",

  /* ── Designation vocabulary (import-staging/CALIBER-REGISTRY-PROPOSAL.md §7a, ratified) ────────
   * The packs write a cartridge as bore + a designation suffix — origin ("N" NATO, "SOV"/"S"
   * Soviet), case type ("C"/"CL"/"L" caseless / long caseless, "cased"), propellant or projectile
   * ("ET" electrothermal, "G" gyrojet, "R" rocket, "H" hybrid, "FF" frag-flechette, "EHI" extra
   * high impact, "LP" liquid propellant, "ramjet", "flechette"), or a load name ("M" magnum,
   * "ACP", "WM"). CALIBERS models ONE entry per BORE, and the module already models case type and
   * load on the MODIFIER axis (brassCased, flechette, ap, stundart …) — so every one of these
   * spellings resolves onto the bore its weapon actually fires. Book attestation per group is in
   * the proposal's §5a/§7a tables; nothing here invents a cartridge the registry does not have.
   *
   * Cost-neutral by construction: each group's observed weapon damage sits inside the band its
   * target entry's costClass already covers (proposal §4), so no item's ammo price moves into a
   * class its own damage does not already sit in.
   *
   * ⚠ normalizeCaliber is an EXACT, case-sensitive lookup after trim() — each spelling needs its
   * own key ("10mm Caseless" and "10mm caseless flechette" are two keys, not one pattern).
   * Deliberately NOT here: the bores the registry has no entry for (proposal §7b), the strings the
   * book sweep could not decode (§7c), and the values that are not cartridges at all (§7d).
   */

  // 7.62 NATO — the largest group. "N" is a printed RTG token (Solo of Fortune p74 prints 7.62N,
  // 7.62SOV and 7.62 NATO on one page); the rest are case-type/propellant suffixes on the same bore.
  "7.62N":            "7.62",
  "7.62C":            "7.62",
  "7.62E":            "7.62",
  "7.62x37 mm":       "7.62",
  "7.62mm EAE cased": "7.62",
  "7.62mm ETU":       "7.62",
  "7.62mm caseless":  "7.62",
  // 7.62 Soviet — the registry's own NATO/Soviet split. The x54R / SP-3 / SP-4 spellings are
  // real-world Russian designations the scrape imported; the bore is the Soviet one either way.
  "7.62x54R":         "7.62sov",
  "7.62 mm SP-3":     "7.62sov",
  "7.62 mm SP-4":     "7.62sov",

  // 9mm — "C"/"CL"/"L" case types; "M" (Makarov) and "SP-5"/"SP-6" are real-world 9x18/9x39 the
  // scrape imported, still a 9mm bore.
  "9 mm C":           "9mm",
  "9 mm M":           "9mm",
  "9 mm SP-5":        "9mm",
  "9 mm SP-6":        "9mm",
  "9mm CL":           "9mm",
  "9 mm CL":          "9mm",
  "9mm L":            "9mm",
  "9mm caseless":     "9mm",

  // 5.56
  "5.56C":            "5.56",
  "5.56 C":           "5.56",
  "5.56mm caseless":  "5.56",

  // .357 — "M"/"mag" = Magnum, "P" undecoded but the bore is not in doubt.
  ".357M":            ".357",
  ".357P":            ".357",
  ".357mag":          ".357",
  ".357 C":           ".357",

  // .44 — Magnum / caseless / electrothermal spellings; ".445" and ".44B" are scrape corruptions
  // of the same bore (the ".44B" weapon is literally named ".44 Bulldog").
  ".44M":             ".44",
  ".44 Mag":          ".44",
  ".44 C":            ".44",
  ".44 ET":           ".44",
  ".44B":             ".44",
  ".445":             ".44",

  // .45
  ".45 ACP":          ".45",
  ".45 ACPC":         ".45",
  ".45 LVD stundart": ".45",

  // 10mm
  "10 mm C":                "10mm",
  "10mm Caseless":          "10mm",
  "10mm cased":             "10mm",
  "10mm ramjet":            "10mm",
  "10mm caseless flechette":"10mm",

  // 11mm / 12mm
  "11 mm C":            "11mm",
  "12 mm C":            "12mm",
  "12mm R":             "12mm",
  "12mm Long Caseless": "12mm",

  // 5mm / 6mm / .22 / 20mm
  "5 mm C":         "5mm",
  "6 mm C":         "6mm",
  "6mm R":          "6mm",
  ".22LR":          ".22",
  "20/9mm":         "20mm",
  "20mm EHI":       "20mm",
  "20mm EHI cased": "20mm",

  // Shotgun gauges → the registry's single shotgun entry ("00" = 00 Buck / Slug). Every gauge is
  // priced identically (12 shells / 15eb), and resolving them also restores the SHOTGUN load list
  // (Stundart, spread) that caliberFamily hands out — these weapons were being offered firearm loads.
  "12ga":   "00",
  "10ga":   "00",
  "4ga":    "00",
  ".410ga": "00",
  "20ga":   "00",
  "28ga":   "00",
  "CAL12":  "00",
  "CAL10":  "00",
  "CAL20":  "00",
  "CAL28":  "00",
  "CAL410": "00",

  // Non-cartridge projectiles that already have a registry entry.
  "quarrels":       "Bolt",     // three crossbows — were being offered firearm loads
  "fuel (4 shots)": "Napalm",

  // ── The printed bores added 2026-11 (ammo audit Table C) — the data's spellings onto their entries. The suffix
  // vocabulary is the §7a one above (C/CL caseless, ET electrothermal, LP liquid propellant, G gyrojet, S/SV Soviet,
  // M/WM magnum, HEAT a warhead, Kurz/BMG a case length); the audit's quotes attest each bore, not the suffix.
  "5.45S":   "5.45",  "5.45SV": "5.45",  "5.45mm": "5.45",
  "6.5 mm C": "6.5mm", "6.5 mm": "6.5mm", "6.5mm Hybrid": "6.5mm", "6.5 ET": "6.5mm",
  // 3.5mm FF: Solo of Fortune 2 p.32 — a 3.5mm flechette "that actually rides a 6.5mm sabot"; the weapon chambers
  // the sabot, so the bore is 6.5mm (the proposal's fold; a ruling owed if he wants it priced apart).
  "3.5FF":   "6.5mm", "3.5mm FF": "6.5mm",
  ".300M":   ".300",  ".300WM": ".300",
  "4.5 mm C": "4.5mm", "4.5 mm LP": "4.5mm",
  "5.5D":    "5.5mm",            // the "D" is undecoded; the bore is 5.5 (Chromebook 1 p.50)
  "5.7 mm":  "5.7mm",
  "7 mm":    "7mm",   "7 mm C": "7mm",   "7mm caseless": "7mm",
  "7.5LP":   "7.5mm",
  "8.5mm Ramjet": "8.5mm",
  ".454 C":  ".454",  ".454 ET": ".454",
  "CAL477":  ".477",
  ".50 Short": ".50short", ".50S": ".50short",
  ".666 Magnum": ".666",
  ".41 C":   ".41",   ".41 ET": ".41",
  "5.2 mm":  "5.2mm", "5.2mm ET": "5.2mm",
  "18mm G":  "18mm",  "18mm HEAT": "18mm",
  "15mm Kurz": "15mm", "15mm BMG": "15mm",
  "25mm Cockerill": "25mm",
  "30mm EHI": "30mmEHI",         // the bare "30mm" (a rocket caliber) is still left alone, see the grenade block below
  ".177 caseless explosive": ".177",
  // Spellings of bores the registry already had (audit Table B3): the plasmatic .357, two 12-gauge loads, and the
  // Mini-Gat's one round named two ways (Chromebook 1 p.50: ".22 caseless (5mm)").
  ".357 ET": ".357",
  "CAL12 E": "00",    "CAL12 MAG": "00",
  ".22/5mm": ".22",

  // Launched grenades — the spellings the launcher records print, folded onto the four round families
  // of GRENADE_CALIBERS below. "30mm" launchers take 40mm rounds: Solo of Fortune 2 p.68 has the
  // Soviet underbarrel GL, the Mi-52 and the Mi-32 "count as 40mm", and Maximum Metal p.77 prints no
  // 30mm round list of its own ("similar to the 40mm"). The Wrist Rocket's bare "30mm" is a rocket
  // caliber and is left alone.
  "25mm grenades":     "25mm grenade",
  "25mm mini-grenade": "25mm grenade",
  "40mm grenades":     "40mm grenade",
  "30mm grenade":      "40mm grenade",
  "30mm caseless":     "40mm grenade"
};

/**
 * The four LAUNCHED-GRENADE round families, plus the Core's own "Grenade" (CP2020 p.111: every grenade
 * type comes "in hand or rifle-propelled versions", so the Core launcher's rounds are the Core grenades).
 * These are NOT entries of CALIBERS: a caliber there gets a generated box row in the shop and a load
 * list, which is the bullet model. A grenade round is a pack DOCUMENT with its own warhead (blast
 * radius, effect words, burn), and the shop offers those documents instead (shop/catalog.js).
 *   25mm grenade     Militech low-velocity: Mini-Grenade Launcher (Chromebook 1 p.46), U-55 Cowboy
 *                    (Corpbook 2 p.62), the pistol-grenade adaptor (Chromebook 2 p.48), Home of the Brave p.86
 *   25mm HP grenade  Arasaka Tsunami high-pressure (Solo of Fortune 2 p.12: "cannot be used in the Militech Mini-GL")
 *   40mm grenade     Home of the Brave p.86-87, Maximum Metal p.77; 30mm launchers load these (alias above)
 *   rifle grenade    muzzle-launched from any 5.56mm+ military rifle (Home of the Brave p.87)
 */
export const GRENADE_CALIBERS = Object.freeze({
  "Grenade":         { label: "Grenade (Core)" },
  "25mm grenade":    { label: "25mm grenade" },
  "25mm HP grenade": { label: "25mm high-pressure grenade" },
  "40mm grenade":    { label: "40mm grenade" },
  "rifle grenade":   { label: "Rifle grenade" }
});

/** Is this (normalised) caliber one of the launched-grenade families? Pure. */
export function isGrenadeRoundCaliber(id) {
  return Object.prototype.hasOwnProperty.call(GRENADE_CALIBERS, normalizeCaliber(id));
}

/**
 * Calibers a weapon ALSO accepts beyond its own. The Core's "Grenade Launchers" (CP2020 p.63) print no
 * caliber; Blackhand's Street Weapons p.42 restates the same entry — 150eb, 225m, under-barrel on any
 * assault rifle — as "Commercial Grenade Launchers ... VARIES (30-40MM)", so the Core launcher takes the
 * 40mm rounds, and a 40mm launcher takes the Core's rifle-propelled grenades in turn (user ruling 2026-10-12).
 */
const CALIBER_ACCEPTS = Object.freeze({
  "Grenade":      ["40mm grenade"],
  "40mm grenade": ["Grenade"]
});

/** Canonical caliber id for a stored value (resolves known typos/aliases). Never throws. */
export function normalizeCaliber(id) {
  const s = String(id ?? "").trim();
  if (!s) return "";
  return CALIBER_ALIASES[s] ?? s;
}

/**
 * True if ammo of `ammoCaliber` can be loaded into a weapon chambered for `weaponCaliber`.
 * A blank ammo caliber is treated as a WILDCARD (loads into any weapon) so that pre-existing
 * ammo items — which have no caliber yet — are never broken by the hard-block rule.
 */
export function caliberMatches(weaponCaliber, ammoCaliber) {
  const a = normalizeCaliber(ammoCaliber);
  if (a === "") return true;
  const w = normalizeCaliber(weaponCaliber);
  if (w === a) return true;
  return (CALIBER_ACCEPTS[w] ?? []).includes(a);
}

export let martialActions = {
  dodge: "Dodge",
  blockParry: "BlockParry",

  // FNFF2 defensive variants
  allOutParry: "AllOutParry",
  allOutDodge: "AllOutDodge",

  // Attacks
  strike: "Strike",
  punch: "Punch",
  kick: "Kick",
  disarm: "Disarm",
  sweepTrip: "SweepTrip",
  ram: "Ram",
  jumpKick: "JumpKick",
  cast: "Cast",

  // Grapple chain
  grapple: "Grapple",
  hold: "Hold",
  choke: "Choke",
  throw: "Throw",
  escape: "Escape"
};

export const MARTIAL_ART_ID_BY_KEY = {
  "Martial Arts: Aikido": "oeXfrhKtdtuxn5dx",
  "Martial Arts: AnimalKungFu": "x5mxWMFyRWHg5lEV",
  "Martial Arts: ArasakaTe": "nBVSZDIj1QOmd3nL",
  "Martial Arts: Boxing": "g75H0sMFUSaRIXfe",
  "Martial Arts: Capoeira": "hJsbE1MGbFpY4lyi",
  "Martial Arts: ChoiLiFut": "4DcaO3UAAv2wJE50",
  "Martial Arts: GunFu": "tdIiYYtLLF3HjO8Y",
  "Martial Arts: JeetKunDo": "abOBXqkPPrGfG3vs",
  "Martial Arts: Judo": "U7lhKboDQnnytPIe",
  "Martial Arts: Jujitsu": "i5D9nmQQf7bLTjgv",
  "Martial Arts: Karate": "JtA82aiEfaiKgkt4",
  "Martial Arts: Koppo": "fEBnTz80vz4hwuhd",
  "Martial Arts: Ninjutsu": "dDLyPjr39EQY6UwZ",
  "Martial Arts: PanzerFaust": "ONsXdXJVyBYGYgjH",
  "Martial Arts: Sambo": "sj9crrcjhlkhWIk9",
  "Martial Arts: Savate": "ZCnRa590mHEV6UBX",
  "Martial Arts: Sumo": "ZrVsKBYGxY56jnMb",
  "Martial Arts: TaeKwonDo": "E8XJt0vAzvlOspLU",
  "Martial Arts: TaiChiChuan": "3MsLf8ixMyBGG7je",
  "Martial Arts: Te": "v0W0oqDBHY2yqqt3",
  "Martial Arts: ThaiKickBoxing": "jgvFY5BWVsanP0md",
  "Martial Arts: Thamoc": "ZyMZ6C7r9V2TXmV9",
  "Martial Arts: WingChung": "WsPa5ZiNIjLhCIxH",
  "Martial Arts: Wrestling": "GZtVOGgtxv8CCuuz"
};

/**
 * Base-system catalog entries for the martial-arts ACTIONS that ship as real weapon items, pinned
 * by UUID (read off the installed system pack, packs/melee.db). Strike and Kick are the only two —
 * a closed sweep of every `cyberpunk2020` Item pack finds no other item named after a panel action.
 *
 * By UUID and never by name, so the pointer survives a rename: a player who calls their catalog
 * Strike "Super Punch" still has it answer the Strike row, and an unrelated item that happens to be
 * called "Strike" does not get promoted over it.
 *
 * Two consumers, both in the actor sheet's martial panel: the top rung of the per-action item
 * resolver, and the stand-in item the dialog builds when the actor owns nothing for the action —
 * that stand-in is a CLONE of the catalog entry, so the damage values stay in their single home
 * (the system's pack) instead of being copied into module code.
 */
export const MARTIAL_ACTION_CATALOG_UUID = Object.freeze({
  Strike: "Compendium.cyberpunk2020.melee.Item.TZoiQuE8fUzJ8Jta",
  Kick:   "Compendium.cyberpunk2020.melee.Item.TF0nBrjofPX2RiuG",
});

/* ═══════════════════════════════════════════════════════════════════════════════════════════════
 * UNARMED MANEUVER DAMAGE — mirrored VERBATIM from the upstream `cyberpunk2020` system's
 * v1.2.0-dev branch (commit 09e15ddc, his D200): the three tables, the two constants and the two
 * resolver functions below are his shape and his values, copied rather than re-derived so that a
 * base system which later ships them collides with an identical answer instead of a rival one.
 *
 * PROVENANCE, per value:
 *   · `unarmedManeuverDamage` (Strike 1D6/2 · Kick 1D6 · Throw 1D6 · Choke 1D6) — Core p.111,
 *     TEXT-LAYER verified on our side (the extraction recorded in memory
 *     `reference-martial-defense-raw`; ledger #23as / #23bf).
 *   · `JumpKick 1D6+5` and `JUMP_KICK_TO_HIT = -5` — Pacific Rim (FNFF2) idx145 / p.144,
 *     text-layer verified on our side.
 *   · `ramDamageFormula` — the Pacific Rim p.143 chart. ANCHOR-VALIDATED against the book's own
 *     worked example (BODY 12 → "3D6+4"); the remaining rows are his primary-verified
 *     transcription, adopted on the soft-defer-to-his-data rule.
 *   · `Punch 1D6/2` and `Cast 1D6` — his primary-verified transcription only. OUR INDEPENDENT
 *     EYES ARE STILL PENDING on those two values.
 *
 * Why the additive column of the Ram chart is NOT a second BODY bonus: at every printed row it is
 * exactly `strengthDamageBonus(BODY)` (checked row by row against the local copy below). The base
 * system composes martial damage as `<item damage> + @strengthBonus + @martialDamageBonus`, so a
 * caller that hands it a full chart row would count BODY twice — see `unarmedStandInDamage`.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * The four maneuvers the CORE rules price as a formula of their own. Every other unarmed action
 * either deals no damage or belongs to the FNFF2 set below.
 */
export const unarmedManeuverDamage = {
  Strike: "1D6/2",
  Kick: "1D6",
  Throw: "1D6",
  Choke: "1D6"
};

/**
 * FNFF2's extra unarmed maneuvers. No corebook line covers any of them, so they sit behind the same
 * ruleset toggle the rest of the FNFF2 layer does (`isFnff2Enabled`). Ram is absent because its
 * damage is a chart on the attacker's own BODY — `ramDamageFormula`.
 */
export const unarmedManeuverDamageFNFF2 = {
  Punch: "1D6/2",
  JumpKick: "1D6+5",
  Cast: "1D6"
};

/**
 * The Jump Kick's automatic to-hit penalty. Priced WITH the maneuver rather than after it: the
 * `1D6+5` alone would strictly dominate a plain Kick, and the book states the two together.
 */
export const JUMP_KICK_TO_HIT = -5;

/**
 * Ram's damage, by the attacker's own BODY. The chart's last printed row is "each + : each +1D6",
 * which is why a BODY past the top band keeps gaining dice rather than flattening.
 *
 * @param {number} body The attacker's BODY total
 * @returns {string} A rollable formula (dice AND the chart's additive column)
 */
export function ramDamageFormula(body) {
  const bod = Math.max(2, Math.floor(Number(body) || 0));
  if (bod <= 2) return "1D6-2";
  if (bod <= 4) return "1D6-1";
  if (bod <= 5) return "1D6";
  if (bod <= 7) return "2D6";
  if (bod <= 9) return "2D6+1";
  if (bod <= 10) return "2D6+2";
  if (bod <= 12) return "3D6+4";
  if (bod <= 14) return "3D6+6";
  if (bod <= 15) return "3D6+8";
  return `${4 + Math.max(0, bod - 20)}D6+8`;
}

/**
 * What one unarmed maneuver rolls, or `undefined` where neither table gives it a formula — which
 * leaves the caller's own damage untouched.
 *
 * @param {string} action A `martialActions` value
 * @param {number} body   The attacker's BODY total, for the one entry that reads it
 * @returns {string|undefined}
 */
export function unarmedManeuverFormula(action, body) {
  if (unarmedManeuverDamage[action]) return unarmedManeuverDamage[action];
  if (!isFnff2Enabled()) return undefined;
  if (action === martialActions.ram) return ramDamageFormula(body);
  return unarmedManeuverDamageFNFF2[action];
}

/**
 * MODULE-OWNED WIRING HELPER (not upstream's): the damage string to write on the empty-handed
 * stand-in item so that what the base system finally ROLLS is the table value.
 *
 * The base builds `<item damage> + @strengthBonus + @martialDamageBonus`, and `@strengthBonus` is
 * `strengthDamageBonus(BODY)`. For every maneuver but Ram that is exactly the HH(BODY) the rules
 * add on top of a flat die, so the table value is written through unchanged. Ram's chart already
 * HAS that bonus in its additive column, so the column is removed here and the base's own append
 * puts it back — one BODY bonus, not two. (Upstream solves the same double-count inside its own
 * `__martialBonk`, which a module cannot reach.)
 *
 * @param {string} action A `martialActions` value
 * @param {number} body   The attacker's BODY total
 * @returns {string|undefined} damage to stamp on the stand-in, or undefined to leave it alone
 */
export function unarmedStandInDamage(action, body) {
  const formula = unarmedManeuverFormula(action, body);
  if (!formula) return undefined;
  if (action !== martialActions.ram) return formula;
  const bonus = Number(strengthDamageBonus(body)) || 0;
  const dice = formula.replace(/[+-]\d+$/, "");
  const signed = bonus > 0 ? `+${bonus}` : (bonus < 0 ? String(bonus) : "");
  // Only strip when the additive column IS the strength bonus it is documented to be; anything
  // else stays whole rather than being silently rewritten.
  return `${dice}${signed}` === formula ? dice : formula;
}

export const MARTIAL_ART_KEY_BY_ID = Object.fromEntries(
  Object.entries(MARTIAL_ART_ID_BY_KEY).map(([k, id]) => [id, k])
);

export const FNFF2_ONLY_MARTIAL_ART_KEYS = new Set([
  "Martial Arts: ArasakaTe",
  "Martial Arts: GunFu",
  "Martial Arts: JeetKunDo",
  "Martial Arts: Jujitsu",
  "Martial Arts: Koppo",
  "Martial Arts: Ninjutsu",
  "Martial Arts: PanzerFaust",
  "Martial Arts: Sambo",
  "Martial Arts: Sumo",
  "Martial Arts: TaiChiChuan",
  "Martial Arts: Te",
  "Martial Arts: Thamoc",
  "Martial Arts: WingChung"
]);

export const FNFF2_ONLY_MARTIAL_ART_IDS = new Set(
  [...FNFF2_ONLY_MARTIAL_ART_KEYS]
    .map(k => MARTIAL_ART_ID_BY_KEY[k])
    .filter(Boolean)
);

export function isFnff2OnlyMartialArtKey(key) {
  return FNFF2_ONLY_MARTIAL_ART_KEYS.has(key);
}

export function isFnff2OnlyMartialArtId(id) {
  return FNFF2_ONLY_MARTIAL_ART_IDS.has(id);
}

function _isFnff2Enabled() {
  // FNFF2 is a fork feature. Prefer the system's setting when present (running on the fork),
  // then the module's own toggle (running on vanilla, where the system key is unregistered and
  // game.settings.get THROWS), then default off. Never throw — the martial engine calls this on
  // vanilla actors. See the module-owned fnff2Enabled registration in settings.js.
  try { return Boolean(game?.settings?.get("cyberpunk2020", "fnff2Enabled")); } catch { /* not on the fork */ }
  try { return Boolean(game?.settings?.get(SCOPE, "fnff2Enabled")); } catch { /* not registered (yet) */ }
  return false;
}

// A skill is treated as a martial art if it carries the explicit flag or is named with the
// "Martial Arts:" convention. Built-in styles are additionally matched by stable id in
// actor.trainedMartials() so localized packs (which may name them "Aikido(3)") still resolve.
export const MARTIAL_ART_PREFIX_RE = /^\s*martial\s*arts\s*:/i;

export function isMartialArtSkillItem(item) {
  if (!item || item.type !== "skill") return false;
  if (item.system?.isMartialArt === true) return true;
  return MARTIAL_ART_PREFIX_RE.test(String(item.name ?? ""));
}

// Clean display label for a martial art: drop the "Martial Arts:" prefix, the trailing
// "(N)" IP-difficulty tag (the real value lives in system.diffMod), and any "~" marker.
export function martialArtDisplayName(name) {
  return String(name ?? "")
    .replace(MARTIAL_ART_PREFIX_RE, "")
    .replace(/\s*\(\d+\)\s*$/g, "")
    .replace(/~/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/* ------------------------------------------------------------------------- */
/*  Improvement-point difficulty multipliers for the built-in martial styles  */
/* ------------------------------------------------------------------------- */

/**
 * Per-style IP difficulty multiplier, keyed by the canonical style key above.
 *
 * WHY THIS TABLE EXISTS. The multiplier is a real cost term (Core p.53: it "multiplies the number of
 * points required to learn the next level of skill"), and the base system's cost helper reads it from
 * the skill item's `system.diffMod`. Every one of the 24 built-in style documents in
 * `default-skills-en.db` ships that field UNSET, so the DataModel default (1) applies and a style
 * raise is priced exactly like a plain skill. The numbers exist upstream only inside the DISPLAY
 * strings in `lang/en.json` ("Karate(2)"), which no code reads as a number. This table is the read
 * side that was missing; it is CONSULTED ONLY while the item still carries the neutral 1, so a
 * hand-entered Difficulty Mod always wins and the upstream pack data is never patched.
 *
 * PROVENANCE, per row. Core p.51's skill entry prints ten forms and is the clean source; the styles
 * the core does not print take the value carried by the base system's own display strings, which
 * match the fan "Reference Book" (Andrew James, 2002) table style-for-style. Two deliberate
 * departures from those strings are marked below.
 */
export const MARTIAL_ART_IP_MULTIPLIER = {
  // ── Core p.51 (the printed ten) ────────────────────────────────────────────────────────────────
  "Martial Arts: Aikido": 3,          // Core p.51
  "Martial Arts: AnimalKungFu": 3,    // Core p.51
  "Martial Arts: Boxing": 1,          // Core p.51 (no suffix printed ⇒ neutral)
  "Martial Arts: Capoeira": 3,        // Core p.51
  "Martial Arts: ChoiLiFut": 3,       // Core p.51; the p.54 worked example (+4→+5 = 120) is this row
  "Martial Arts: Judo": 1,            // Core p.51 (no suffix printed ⇒ neutral)
  "Martial Arts: Karate": 2,          // Core p.51
  // Core p.51 prints (3). The p.100 martial table reads (4) — that page's text layer is garbled
  // (OCR), so p.51's prose entry is taken as canonical and the disagreement is recorded here.
  // 👁 Eyes on the printed p.100 would settle it; until then this row is p.51.
  "Martial Arts: TaeKwonDo": 3,       // Core p.51 (p.100 prints 4 — suspected OCR artifact)
  "Martial Arts: ThaiKickBoxing": 4,  // Core p.51
  "Martial Arts: Wrestling": 1,       // Core p.51 (no suffix printed ⇒ neutral)

  // ── DEPARTURE FROM THE UPSTREAM DISPLAY STRINGS ───────────────────────────────────────────────
  // The base system's string is a bare "Savate" with no suffix, so reading its strings would price
  // Savate as neutral. Both the p.100 table and the fan table print (2); the omission upstream is a
  // dropped suffix, not a statement that the style is neutral. Marked per the ruling, 2026-08-20.
  "Martial Arts: Savate": 2,          // Core p.100 table + fan Reference Book (upstream string omits it)

  // ── Styles the core does not print — the base system's display strings (= fan Reference Book) ──
  // Arasaka-Te also reads (1) in the LUYPS text layer, agreeing with the bare upstream string.
  "Martial Arts: ArasakaTe": 1,       // LUYPS text layer; upstream string carries no suffix
  "Martial Arts: GunFu": 3,           // upstream "Gun-Fu(3)"; LUYPS text layer agrees
  "Martial Arts: JeetKunDo": 3,       // upstream "Jeet Kun Do(3)"
  "Martial Arts: Jujitsu": 2,         // upstream "Jujitsu(2)" — absent from the primary corpus
  "Martial Arts: Koppo": 4,           // upstream "Koppo(4)"
  "Martial Arts: Ninjutsu": 5,        // upstream "Ninjutsu(5)"
  "Martial Arts: PanzerFaust": 5,     // upstream "PanzerFaust(5)~"
  "Martial Arts: Sambo": 3,           // upstream "Sambo(3)"
  "Martial Arts: Sumo": 3,            // upstream "Sumo(3)"
  "Martial Arts: TaiChiChuan": 4,     // upstream "Tai Chi Chuan(4)"
  "Martial Arts: Te": 3,              // upstream "Te(3)"
  "Martial Arts: Thamoc": 2,          // upstream "Thamoc(2)"; LUYPS text layer unreadable (display font)
  "Martial Arts: WingChung": 3        // upstream "Wing Chung(3)"
};

/**
 * Reduce a style name to a comparison form: drop the "Martial Arts:" prefix, the trailing "(N)"
 * display suffix, the "~" marker, then every space, hyphen and case difference. This is what lets
 * the pack's printed name ("Martial Arts: Tai Chi Chuan") meet the canonical key
 * ("Martial Arts: TaiChiChuan") — they differ only in spacing.
 */
function _martialNameSlug(name) {
  return martialArtDisplayName(name).replace(/[\s-]/g, "").toLowerCase();
}

const _MARTIAL_KEY_BY_SLUG = Object.fromEntries(
  Object.keys(MARTIAL_ART_ID_BY_KEY).map(k => [_martialNameSlug(k), k])
);

/** Every stable id that can identify an item: embedded id, source id, compendium origin. */
function _idCandidates(item) {
  const out = [];
  const add = (v) => { if (typeof v === "string" && v) out.push(v); };
  const addTail = (v) => { if (typeof v === "string" && v) out.push(v.split(".").pop()); };
  add(item?.id);
  add(item?._id);
  add(item?._source?._id);
  addTail(item?.flags?.core?.sourceId);
  addTail(item?._source?.flags?.core?.sourceId);
  addTail(item?._stats?.compendiumSource);
  addTail(item?._source?._stats?.compendiumSource);
  return out;
}

/**
 * The canonical style key for a skill item, or null.
 *
 * IDENTITY, in order: the stable compendium id first (the reference-by-id rule — the ids in
 * MARTIAL_ART_ID_BY_KEY are the base system's own and are what its martial engine already matches
 * on), then the item NAME reduced to a slug. The name leg is a documented fallback, not the primary:
 * it is what recovers a style whose id was lost (an item re-created by hand, imported from a world
 * export, or generated by our own NPC materializer, none of which carry a compendium origin), and it
 * is what a localized pack breaks — a translated name slugs to something this table has no row for,
 * which is a clean miss (neutral multiplier), not a wrong number.
 */
export function martialArtKeyForItem(item) {
  if (!item) return null;
  for (const id of _idCandidates(item)) {
    const key = MARTIAL_ART_KEY_BY_ID[id];
    if (key) return key;
  }
  return _MARTIAL_KEY_BY_SLUG[_martialNameSlug(item?.name)] ?? null;
}

/** The table's IP multiplier for a skill item's style, or null when the style is not a known one. */
export function martialArtIpMultiplier(item) {
  const key = martialArtKeyForItem(item);
  const mult = key ? MARTIAL_ART_IP_MULTIPLIER[key] : undefined;
  return Number.isFinite(mult) ? mult : null;
}

/**
 * The IP difficulty multiplier actually in force for a skill item.
 *
 * A hand-set `system.diffMod` ALWAYS wins: the field is the GM's override and the table only fills a
 * hole. The table is consulted only while the stored value is the neutral 1 — which is what every
 * built-in style ships and what a plain skill legitimately carries (a plain skill matches no row, so
 * it stays 1 either way).
 */
export function skillIpMultiplier(skill) {
  const stored = Number(skill?.system?.diffMod);
  if (Number.isFinite(stored) && stored !== 1 && stored > 0) return stored;
  return martialArtIpMultiplier(skill) ?? 1;
}

// Actions that can carry a per-style bonus, shown in the skill sheet's martial-art editor.
export const MARTIAL_BONUS_ACTIONS = [
  "Strike", "Punch", "Kick", "Disarm", "SweepTrip", "BlockParry",
  "Dodge", "Grapple", "Throw", "Hold", "Choke", "Escape", "Ram"
];

// CORE set rules martial action bonuses
export const martialActionBonusesCore = {
  "Martial Arts: Karate": { Strike: 2, Kick: 2, BlockParry: 2 },
  "Martial Arts: Judo": { Throw: 3, Hold: 3, Escape: 3 },
  "Martial Arts: Boxing": { Strike: 3, BlockParry: 3, Dodge: 1, Grapple: 2 },
  "Martial Arts: ThaiKickBoxing": { Strike: 3, Kick: 3, BlockParry: 2, Dodge: 1, Grapple: 1 },
  "Martial Arts: ChoiLiFut": { Strike: 2, Kick: 2, BlockParry: 2, Dodge: 1, Throw: 1 },
  "Martial Arts: Aikido": { BlockParry: 4, Dodge: 3, Throw: 3, Hold: 3, Escape: 3 },
  "Martial Arts: AnimalKungFu": { Strike: 2, Kick: 2, BlockParry: 2, SweepTrip: 1 },
  "Martial Arts: TaeKwonDo": { Strike: 3, Kick: 3, BlockParry: 2, Dodge: 1, SweepTrip: 2 },
  "Martial Arts: Savate": { Kick: 4, BlockParry: 1, Dodge: 1 },
  "Martial Arts: Wrestling": { Throw: 3, Hold: 4, Escape: 4, Choke: 2, SweepTrip: 2, Grapple: 4 },
  "Martial Arts: Capoeira": { Strike: 1, Kick: 2, Dodge: 2, SweepTrip: 3 },
  "Brawling": {}
};

// FNFF2 set rules martial action bonuses
export const martialActionBonusesFNFF2 = {
  "Martial Arts: Aikido": {
    Disarm: 3, SweepTrip: 3, BlockParry: 4, Dodge: 3, Grapple: 2, Throw: 3, Hold: 2, Choke: 1, Escape: 2
  },
  "Martial Arts: AnimalKungFu": {
    Strike: 2, Punch: 2, Kick: 2, Disarm: 1, SweepTrip: 1, BlockParry: 2
  },
  "Martial Arts: ArasakaTe": {
    Strike: 1, Punch: 1, Kick: 1, BlockParry: 1, Dodge: 1, Grapple: 1, Throw: 1, Hold: 1, Choke: 2, Escape: 1
  },
  "Martial Arts: Boxing": {
    Strike: 1, Punch: 2, Kick: 3, SweepTrip: 3, Dodge: 1, Throw: 1, Escape: 2
  },
  "Martial Arts: Capoeira": {
    Punch: 1, Kick: 2, SweepTrip: 3, BlockParry: 2, Dodge: 2
  },
  "Martial Arts: ChoiLiFut": {
    Strike: 2, Punch: 2, Kick: 2, Disarm: 1, SweepTrip: 2, BlockParry: 2, Dodge: 1, Grapple: 1, Throw: 1
  },
  "Martial Arts: GunFu": {
    SweepTrip: 3, BlockParry: 2, Dodge: 4, Grapple: 4, Escape: 2
  },
  "Martial Arts: JeetKunDo": {
    Strike: 3, Punch: 3, Kick: 2, Disarm: 1, SweepTrip: 1, BlockParry: 2
  },
  "Martial Arts: Judo": {
    SweepTrip: 2, Dodge: 1, Grapple: 2, Throw: 3, Hold: 2, Choke: 1, Escape: 2
  },
  "Martial Arts: Jujitsu": {
    SweepTrip: 2, BlockParry: 3, Dodge: 2, Throw: 2, Hold: 4, Choke: 3
  },
  "Martial Arts: Karate": {
    Punch: 2, Kick: 2, Disarm: 1, BlockParry: 2
  },
  "Martial Arts: Koppo": {
    Punch: 4, Kick: 2, SweepTrip: 3, BlockParry: 3, Grapple: 2, Hold: 2, Choke: 1, Escape: 2
  },
  "Martial Arts: Ninjutsu": {
    Strike: 3, Punch: 3, Kick: 1, Disarm: 2, SweepTrip: 2, BlockParry: 1, Dodge: 2, Grapple: 1, Throw: 1, Hold: 1, Choke: 1, Escape: 1
  },
  "Martial Arts: PanzerFaust": {
    Punch: 3, Kick: 3, SweepTrip: 1, Dodge: 3, Grapple: 3, Throw: 1, Escape: 4, Ram: 3
  },
  "Martial Arts: Sambo": {
    Strike: 2, Punch: 2, Kick: 2, Disarm: 2, SweepTrip: 2, Grapple: 2, Throw: 3, Hold: 2, Escape: 2
  },
  "Martial Arts: Savate": {
    Kick: 4, BlockParry: 1, Dodge: 1
  },
  "Martial Arts: Sumo": {
    Punch: 2, SweepTrip: 2, Dodge: 2, Grapple: 2, Throw: 3, Hold: 1, Escape: 1, Ram: 4
  },
  "Martial Arts: TaeKwonDo": {
    Punch: 3, Kick: 3, SweepTrip: 2, BlockParry: 2, Dodge: 1
  },
  "Martial Arts: TaiChiChuan": {
    Strike: 2, Punch: 2, Kick: 1, Disarm: 1, BlockParry: 2, Dodge: 1, Grapple: 1
  },
  "Martial Arts: Te": {
    Strike: 2, Punch: 2, Kick: 1, Disarm: 1, SweepTrip: 2, Dodge: 1
  },
  "Martial Arts: ThaiKickBoxing": {
    Punch: 3, Kick: 4, BlockParry: 2, Grapple: 1
  },
  "Martial Arts: Thamoc": {
    Strike: 1, Disarm: 4, SweepTrip: 1, BlockParry: 1, Dodge: 2, Grapple: 1, Escape: 2
  },
  "Martial Arts: WingChung": {
    Punch: 4, Kick: 2, SweepTrip: 1, BlockParry: 3, Dodge: 1, Hold: 2
  },
  "Martial Arts: Wrestling": {
    SweepTrip: 2, Grapple: 4, Throw: 3, Hold: 4, Choke: 2, Escape: 4
  },

  "Brawling": {}
};

export const fnff2DamageBonusSymbols = {
  Strike: "*",
  Punch: "*",
  Kick: "*",
  Disarm: "%",
  SweepTrip: "$",
  BlockParry: "@",
  Dodge: "@",
  Grapple: "%",
  Throw: "*",
  Hold: "$",
  Choke: "*",
  Escape: "@",
  Ram: "*"
};

function _getFnff2DamageBonusSymbol(actionKey) {
  return fnff2DamageBonusSymbols[actionKey] ?? "*";
}

/**
 * Action bonus for a martial style.
 * @param {string} martialKey  Built-in canonical key, or a custom skill name.
 * @param {string} actionKey   Martial action (Strike, Kick, ...).
 * @param {object|null} skillBonuses  Optional per-skill bonus map from skill.system.martialBonuses.
 *   Used for custom styles (no built-in table) and to let any skill override a built-in bonus.
 */
function _getMartialActionBonus(martialKey, actionKey, skillBonuses = null) {
  // Per-skill bonus takes priority — this is how custom styles (and overrides) work.
  const perSkill = skillBonuses ? Number(skillBonuses[actionKey] || 0) : 0;
  if (perSkill) return perSkill;

  const fnff2 = isFnff2Enabled();
  if (!fnff2 && FNFF2_ONLY_MARTIAL_ART_KEYS.has(martialKey)) {
    return 0;
  }

  const table = fnff2 ? martialActionBonusesFNFF2 : martialActionBonusesCore;
  const style = table[martialKey] || {};
  return Number(style[actionKey] || 0);
}

// Be warned that the localisations of these take a range parameter
export let ranges = {
    pointBlank: "RangePointBlank",
    close: "RangeClose",
    medium: "RangeMedium",
    long: "RangeLong",
    extreme: "RangeExtreme"
}
let rangeDCs = {}
rangeDCs[ranges.pointBlank] = 10;
rangeDCs[ranges.close] = 15;
rangeDCs[ranges.medium] = 20;
rangeDCs[ranges.long] = 25;
rangeDCs[ranges.extreme] = 30;
let rangeResolve = {};
rangeResolve[ranges.pointBlank] = range => 1;
rangeResolve[ranges.close] = range => range/4;
rangeResolve[ranges.medium] = range => range/2;
rangeResolve[ranges.long] = range => range;
rangeResolve[ranges.extreme] = range => range*2;
export { rangeDCs, rangeResolve }

/**
 * Cyberware-tab anatomy images the player can pick between. DEVELOPER-SIDE registry: add a new body
 * type by adding an entry here (players only choose from what's registered; they can't add images).
 *   - `svg: true`  → rendered via <object type="image/svg+xml"> (vector, scales to the box).
 *   - `svg: false` → a raster image rendered via <img object-fit:contain>.
 * Keep new art sized to the same proportions as the existing anatomy so the cyberware zone panels
 * stay aligned. The chosen key is stored per-actor in flags.cyberpunk2020.anatomyImage.
 */
export const ANATOMY_IMAGES = {
  male:   { label: "Male",   src: "modules/cp2020-augmented/img/male-anatomy-unsegmented.svg", svg: true  },
  female: { label: "Female", src: "modules/cp2020-augmented/img/female-anatomy-unsegmented.png", svg: false },
};
export const DEFAULT_ANATOMY_KEY = "male";

export let defaultTargetLocations = ["Head", "Torso", "lArm", "rArm", "lLeg", "rLeg"]
export let defaultAreaLookup = {
    1: "Head",
    2: "Torso",
    3: "Torso",
    4: "Torso",
    5: "rArm",
    6: "lArm",
    7: "lLeg",
    8: "lLeg",
    9: "rLeg",
    10: "rLeg"
}

function _defaultHitLocations() {
  return cloneSystemDefault(DEFAULT_HIT_LOCATIONS);
}

// W4RST4R's Limb Rules hit-location table (1d10): 1 Head, 2 R.Arm, 3 L.Arm, 4-7 Torso,
// 8 R.Leg, 9 L.Leg, 0(=10) Groin. Groin has no stored SP/hitLocation; the damage resolver maps it to
// Torso armor at runtime.
// ⛔ NOT WIRED TO ANY ROLL — kept as the reference definition only. Location rolls resolve on the
// Core map on both sides (see utils.js _hitLocationLookup): the base engine rolls every regular
// attack there, so selecting this map for the hits the MODULE rolls put two anatomies in one fight.
// The model's severity rules are unaffected. Re-wire only alongside a base hit-location seam (1.2).
export let W4RST4R_AREA_LOOKUP = {
  1: "Head",
  2: "rArm",
  3: "lArm",
  4: "Torso",
  5: "Torso",
  6: "Torso",
  7: "Torso",
  8: "rLeg",
  9: "lLeg",
  10: "Groin"
};

export function rangedModifiers(weapon, targetTokens=[], savedOptions={}) {
    // Read through the weapon-system indirection so a Weapon-typed cyberware reports its OWN range/rof/
    // shotsLeft (the nested CyberWorkType.Weapon block), not the item's bare system fallback.
    const sys = weapon._getWeaponSystem?.() ?? weapon.system ?? {};
    let range = sys.range || 50;
    let fireModes = weapon.__getFireModes() || [];
    // THE MODES THE BOOK GIVES THIS WEAPON (2026-09-30, source-checked review, import-staging/
    // ATTACKTYPE-SOURCE-REVIEW.md). The base keys its list on the stored attackType alone. Two things it
    // cannot see are read here: the registry's corrected attack type for a mis-tagged base weapon (the
    // CAWS, Core p.109's own autoshotgun example), and the weapon sheet's Burst Capable box, which marks
    // the select-fire pistols and rifles the books describe as single shot OR three-round burst and
    // never full auto (3-Spot, Glock 30, .357 carbine, M-2012). An automatic weapon keeps the base's
    // full list; a burst-capable semi-automatic gets Semi-Auto and Three-Round Burst, nothing more.
    const bookAtk = correctedAttackType(weapon) || String(sys.attackType ?? "");
    const autoClass = bookAtk === rangedAttackTypes.auto || bookAtk === rangedAttackTypes.autoshotgun;
    if (autoClass) {
      if (!fireModes.includes(FIRE_MODE.fullAuto)) fireModes = [FIRE_MODE.fullAuto, FIRE_MODE.suppressive, FIRE_MODE.threeRoundBurst, FIRE_MODE.semiAuto];
    } else if (sys.burstCapable === true && fireModes.includes(FIRE_MODE.semiAuto) && !fireModes.includes(FIRE_MODE.threeRoundBurst)) {
      fireModes = [...fireModes, FIRE_MODE.threeRoundBurst];
    }
    const rof = Math.max(0, Math.floor(Number(sys.rof) || 0));
    const shotsLeft = Math.max(0, Math.floor(Number(sys.shotsLeft) || 0));
    // Suppressive/rounds-fired can never exceed the loaded rounds (base semantics): cap at min(rof, shotsLeft).
    const roundsFiredMax = Math.min(rof, shotsLeft);
    // Saved attack options: pre-fill the weapon's last-used fire mode, if still a valid choice.
    const savedFireMode = savedOptions?.fireMode;
    const fireModeDefault = fireModes.includes(savedFireMode) ? savedFireMode : fireModes[0];
    // ⛔ A CALLED SHOT ON A WEAPON THAT DETONATES IS A PAID NO-OP, so the row is not offered.
    //
    // THE MECHANISM, not the fiction: the base's own attack builder charges for this row —
    // `targetAreaMod = attackMods.targetArea ? -4 : 0` (systems/cyberpunk2020/module/item/item.js) is
    // folded straight into the to-hit formula — and the thing it buys is that the DECLARED location
    // takes the damage instead of a rolled one. For a detonating delivery there is no such damage to
    // steer: the payload leaves the single-target apply entirely (`payloadDetonates` routes it to the
    // p.108 blast flow), and that flow rolls a location PER FIGURE it catches. Grepped, and it is a
    // closed answer: no module blast path reads `targetArea` anywhere. So on a grenade, a launcher or a
    // missile the row was a −4 to hit in exchange for a location line the card prints and nothing acts
    // on — the shooter paid for display.
    //
    // ⭐ REMOVED FROM THE ROWS, NOT HIDDEN IN CSS. The dialog renders what this returns and submits what
    // it rendered; a row hidden with a class is still a field, still carries `defaultValue`, and can
    // still be restored from saved options — i.e. it can still be submitted and still be charged for.
    // A row that is not in the array cannot be. Nothing else changes: `targetArea` defaults to "" for a
    // submission that never carried it, which is exactly what the base reads as "no called shot", and
    // no i18n string is added or retired (this is a subtraction).
    //
    // ⏪ REVERT is this one conditional spread. The MELEE and MARTIAL rows (below) keep theirs — those
    // weapons have no blast flow to route into, and their damage really does land where it is declared.
    const detonates = weaponDetonates(weapon);
    return [
        [{
            localKey: "FireMode",
            dataPath: "fireMode",
            choices: fireModes,
            defaultValue: fireModeDefault
        },
        {
            localKey: "Range", 
            dataPath: "range", 
            defaultValue: "RangeClose",
            choices: [
                {value:"RangePointBlank", localData: {range: 1}},
                {value:"RangeClose", localData: {range: range/4}},
                {value:"RangeMedium", localData: {range: range/2}},
                {value:"RangeLong", localData: {range: range}},
                {value:"RangeExtreme", localData: {range: range*2}}
            ]
        }],
        [{
            localKey: "Aiming",
            dataPath: "aimRounds",
            defaultValue: 0,
            choices: [0,1,2,3].map(x => {
                return { value: x, localKey: "Rounds", localData: {rounds: x}}
            }),
        },
        ...(detonates ? [] : [{
            localKey: "TargetArea",
            dataPath: "targetArea",
            defaultValue: "",
            choices: defaultTargetLocations,
            allowBlank: true
        }]),
        {localKey:"Ambush", dataPath:"ambush",defaultValue: false},
        {localKey:"Blinded", dataPath:"blinded",defaultValue: false},
        {localKey:"DualWield", dataPath:"dualWield",defaultValue: false},
        {localKey:"FastDraw", dataPath:"fastDraw",defaultValue: false},
        {localKey:"Hipfire", dataPath:"hipfire",defaultValue: false},
        {localKey:"Ricochet", dataPath:"ricochet",defaultValue: false},
        {localKey:"Running", dataPath:"running",defaultValue: false},
        {localKey:"TurnFace", dataPath:"turningToFace",defaultValue: false},
        // Full-auto only: how many rounds of the burst to fire. Shown for fullAuto, hidden otherwise.
        //
        // ⭐⭐ THIS IS THE BASE SYSTEM'S OWN FIELD, NOT ONE OF OURS, AND THE NAME IS THE WHOLE POINT.
        // `CyberpunkItem._resolveFullAutoRounds` (systems/cyberpunk2020/module/item/item.js) is the
        // single site that decides how long a burst is: it clamps a requested count into
        // 1..min(ROF, shotsLeft), reads a bare 0 or a missing value as "no preference" and hands back
        // the full maximum, and its answer drives BOTH the rounds actually fired and the ranged to-hit
        // term (+1/-1 per ten rounds). It reads exactly one key off the submitted modifiers:
        // `fullAutoRoundsFired`. A row under any other name is a number the fire path never sees —
        // which is what this row was until 2026-08-13, when it was called `autoRounds`: the shooter
        // could type any burst length they liked and every burst still fired the weapon's whole ROF.
        //
        // The bounds mirror the resolver's own clamp rather than plain ROF, so the input cannot offer
        // a number that would be quietly reduced at fire time; `roundsFiredMax` above is that same
        // min(ROF, shotsLeft). `extraClasses` matches the base's own row so its stylesheet applies.
        {localKey:"FullAutoRoundsFired", dataPath:"fullAutoRoundsFired", dtype:"Number",
         defaultValue: roundsFiredMax, min: 1, max: roundsFiredMax, step: 1, extraClasses: "full-auto-rounds"},
        // Suppressive fire declares a zone WIDTH (metres) plus the rounds fired. The width SEEDS the canvas
        // placement preview's opening corridor (module/combat/suppressive-placement.js) — the shooter can then
        // re-size it there — and it keeps the base system's own suppressive DC honest when the zone automation
        // is OFF (base: DC = ceil(rounds / max(2, zoneWidth))), so a wider lane can still be declared.
        //
        // ⭐ THE BOUNDS ARE PART OF THE ROW, NOT DECORATION. The shared number field renders `min`/`max`
        // as `data-min`/`data-max`, which is where the dialog's validator reads them from — so a row
        // that omits them hands the validator nothing to check against and the declaration is accepted
        // whatever it says. The base system's own rows carry all three (its zone width floors at the 2 m
        // its DC formula assumes, its rounds cap at min(ROF, shots left), its target count floors at 1);
        // ours had dropped everything but the rounds pair. Restored to his numbers, and his
        // `suppressive-field` selector classes with them so both dialogs address the rows the same way.
        // ⏪⭐⭐ THE CEILING IS RETIRED (2026-08-27), and by the upstream author's own ruling rather than
        // by a change of mind here. It shipped for one day: a zone wider than the burst's own round
        // count prices a save the formula can no longer state — rounds ÷ width falls below 1 — so the
        // width was bounded at `roundsFiredMax`, the dialog tightened it further to the rounds actually
        // entered, and the placement wheel stopped at the same number.
        //
        // The reading that supersedes it came back with PR #46 (landed upstream as `156c5c7`, reworked
        // by him in `d639eaf0`), stated as a house principle: **"this system prefers showing a bad
        // choice over refusing it."** So the width now floors at the book's 2 m and is OPEN above it,
        // here, in the dialog validator, and on the canvas wheel — and the save the over-wide zone earns
        // is DISPLAYED rather than propped up: `_dcFor` lost its `max(1, …)` in the same pass, so the
        // readout says **0** while the shooter is still scrolling. A save of 0 is not a broken number —
        // the evasion roll's minimum is 1, so everybody crossing passes — it is the bad choice, shown.
        //
        // ⛔ THE SAVE HAD **FOUR** FLOORS, and every one of them had to go or the readout and the plant
        // disagreed about the same zone: `_dcFor`'s `max(1, …)` (suppressive-placement.js), the plant's
        // `Math.max(1, … || 1)` and the evasion prompt's `|| 1` (damage-hooks.js), and — the silent one,
        // which is why the first three looked like they had not worked — the behaviour DataModel's
        // `saveDC: NumberField({ min: 1 })` (suppressive-zone-behavior.js), which clamped the honest 0
        // back to 1 on write. Its `initial` stays 1 so a hand-authored lane still opens at a real save.
        // ⏪ REVERT is this row's `max:`, the dialog validator's ceiling, the wheel's cap, and those four.
        {localKey:"FireZoneWidth",  dataPath:"zoneWidth",  dtype:"Number", defaultValue: 2,
         min: 2, step: 1, extraClasses: "suppressive-field suppressive-zone-width"},
        {localKey:"RoundsFiredLbl", dataPath:"roundsFired", dtype:"Number", defaultValue: roundsFiredMax,
         min: 1, max: roundsFiredMax, step: 1, extraClasses: "suppressive-field suppressive-rounds-fired"},
        {
            localKey: "TargetsCount",
            dataPath:"targetsCount",
            dtype:"Number",
            defaultValue: Math.max(1, targetTokens.length),
            min: 1,
            step: 1,
            extraClasses: "suppressive-field suppressive-targets-count"
        },
        ]
    ];
}

/**
 * Martial-arts ACTIONS grouped under the same subheaders the attack dialog used (Defensive /
 * Attacks / Grapple). FNFF2 adds the all-out defenses and the extra strikes. The combat tab renders
 * these as clickable buttons; the action is chosen by which button the player presses, so the
 * dialog no longer carries an Action dropdown. Returns [{ groupName, choices:[actionKey,...] }].
 */
export function martialActionGroups() {
    const base = [
        { groupName: "Defensive", choices: ["Dodge", "BlockParry"] },
        { groupName: "Attacks",   choices: ["Strike", "Kick", "Disarm", "SweepTrip"] },
        { groupName: "Grapple",   choices: ["Grapple", "Hold", "Choke", "Throw", "Escape"] },
    ];
    if (isFnff2Enabled()) {
        base[0].choices.unshift("AllOutParry", "AllOutDodge");
        base[1].choices.splice(1, 0, "Punch");
        base[1].choices.push("Ram", "JumpKick", "Cast");
    }
    return base;
}

/**
 * Modifier groups for a martial-arts attack dialog. The ACTION is no longer chosen here — it comes
 * from the combat-tab button the player pressed (see martialActionGroups + the .martial-action
 * handler), and is injected into the fire options. The dialog only collects the style and cyberlimb.
 */
export function martialOptions(actor, savedOptions={}) {
    const martialChoices = [
      { value: "Brawling", localKey: "SkillBrawling" },

      // trainedMartials() shape differs by platform: the installed 1.1.1 system returns STRING keys
      // (display name via getMartialDisplayName), the fork returns { value, label } objects. Handle
      // both, else the dropdown collapses to just "Brawling" on stock.
      //
      // The display text MUST ride on `label`. These rows are rendered by the base system's shared
      // select field (templates/fields/select.hbs) via its `selectOption` helper, which copies exactly
      // value / localKey / localData / label off a choice and prints `label` when present, else
      // `CPLocal localKey` — and CPLocal returns the bare string when no translation exists. Any other
      // property name is silently dropped, and the row then prints its raw VALUE: the canonical key
      // ("Martial Arts: Aikido") for a built-in style, the internal handle ("custom-martial:<itemId>")
      // for a custom one. The value itself is what the form submits and what every style lookup keys
      // off, so it stays exactly as trainedMartials() reported it.
      ...(actor.trainedMartials().map(m => {
        if (typeof m === "string") return { value: m, label: actor.getMartialDisplayName?.(m) ?? m };
        return { value: m.value, label: m.label ?? m.value };
      }))
    ];
    // The base's trainedMartials() drops the thirteen Friday Night Fistfight 2 styles while the optional rule
    // is off. A trained style is offered whatever the rule says — the rule selects the math the base applies,
    // never which style a player may declare — so the ones the base omitted are appended here, each resolved
    // by its stable id through the base's own (repaired) lookup and kept only when it carries a level or chip.
    const offered = new Set(martialChoices.map(c => c.value));
    const trained = (skill) => (typeof actor.constructor?._hasAnyPositiveSkillValue === "function")
      ? actor.constructor._hasAnyPositiveSkillValue(skill)
      : ((Number(skill?.system?.level) || 0) > 0 || (Number(skill?.system?.chipLevel) || 0) > 0);
    for (const key of FNFF2_ONLY_MARTIAL_ART_KEYS) {
      if (offered.has(key)) continue;
      const skill = actor._getSkillByStableId?.(MARTIAL_ART_ID_BY_KEY[key]) ?? null;
      if (!skill || !trained(skill)) continue;
      martialChoices.push({ value: key, label: actor.getMartialDisplayName?.(key) ?? key });
    }
    // Saved attack options: pre-fill the weapon's last-used martial art, if still a valid choice.
    const savedMartialArt = savedOptions?.martialArt;
    const martialArtDefault = martialChoices.map(c => c.value).includes(savedMartialArt) ? savedMartialArt : "Brawling";

    const cyberTerminusChoices = [
        { value: "NoCyberlimb", localKey: "NoCyberlimb" },
        { value: "CyberTerminusX2", localKey: "CyberTerminusX2" },
        { value: "CyberTerminusX3", localKey: "CyberTerminusX3" }
    ];
    const savedCyberTerminus = savedOptions?.cyberTerminus;
    const cyberTerminusDefault = cyberTerminusChoices.map(c => c.value).includes(savedCyberTerminus) ? savedCyberTerminus : "NoCyberlimb";

    return [
        [{
            localKey: "MartialArt",
            dataPath: "martialArt",
            defaultValue: martialArtDefault,
            choices: martialChoices
        },
        // The called-shot row. This is the BASE SYSTEM'S row, kept at his dataPath, because his engine
        // is the one that reads it: `CyberpunkItem.__martialBonk`
        // (systems/cyberpunk2020/module/item/item.js) computes `targetAreaMod = attackMods.targetArea
        // ? -4 : 0` and folds it into the attack formula, then hands the same value to
        // `rollLocation(targetActor, targetArea)` so a declared area is the location that takes the
        // damage instead of a rolled one. Blank means "no called shot": no penalty, location rolled.
        //
        // Our combat-tab button panel replaced his Action dropdown, and the row went out with it —
        // from then until 2026-08-13 a martial called shot was unreachable, `targetAreaMod` was
        // permanently 0, and every strike rolled its location. Ranged (above) and melee
        // (meleeBonkOptions, below) kept theirs; martial alone lost it. Restored as HIS row —
        // same dataPath, same choices source, same allowBlank/default — so one field feeds all three.
        {
            localKey: "TargetArea",
            dataPath: "targetArea",
            defaultValue: "",
            choices: defaultTargetLocations,
            allowBlank: true
        },
        {
            localKey: "CyberTerminus",
            dataPath: "cyberTerminus",
            defaultValue: cyberTerminusDefault,
            choices: cyberTerminusChoices
        }
    ]]
}

// Needs to be a function, or every time the modifiers dialog is launched, it'll add "extra mods" on
export function meleeBonkOptions(savedOptions={}) {
    const cyberTerminusChoices = [
        { value: "NoCyberlimb", localKey: "NoCyberlimb" },
        { value: "CyberTerminusX2", localKey: "CyberTerminusX2" },
        { value: "CyberTerminusX3", localKey: "CyberTerminusX3" }
    ];
    const savedCyberTerminus = savedOptions?.cyberTerminus;
    const cyberTerminusDefault = cyberTerminusChoices.map(c => c.value).includes(savedCyberTerminus) ? savedCyberTerminus : "NoCyberlimb";

    return [[
        {
            localKey: "TargetArea",
            dataPath: "targetArea",
            defaultValue: "",
            choices: defaultTargetLocations,
            allowBlank: true
        },
        {
            localKey: "CyberTerminus",
            dataPath: "cyberTerminus",
            defaultValue: cyberTerminusDefault,
            choices: cyberTerminusChoices
        }
    ]]
}

/**
 * Get a body type modifier from the body type stat (body)
 * I couldn't figure out a single formula that'd work for it (cos of the weird widths of BT values)
 */
export function btmFromBT(body) {
    if(body <= 2) {
        return 0;
      }
      switch(body) {
        // Very weak
        case 2: return 0
        // Weak
        case 3: 
        case 4: return 1
        // Average
        case 5:
        case 6:
        case 7: return 2;
        // Strong
        case 8:
        case 9: return 3;
        // Very strong
        case 10: return 4;
        default: return 5;
      }
}

function _strengthDamageBonus(bt) {
    let btm = btmFromBT(bt);
    if(btm < 5)
        return btm - 2;

    switch(bt) {
        case 11:
        case 12: return 4 
        case 13:
        case 14: return 6
        default: return 8
    }
}
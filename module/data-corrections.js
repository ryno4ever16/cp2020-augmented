/**
 * Data corrections for BASE-SYSTEM compendium items (eyes-verified against the books).
 *
 * The base system's packs can't be edited in place (they're re-installed on every system update), so
 * book-verified corrections live here and are applied at the two places the module touches that data:
 *   1. `preCreateItem` — a copy created FROM a corrected compendium item (drag-out, shop purchase)
 *      gets the corrected name/cost/flavor plus the correction notes appended, so owned copies carry
 *      the book values. Matching is by the copy's `_stats.compendiumSource` uuid (v12+; never by name).
 *   2. The shop (catalog.js / purchase.js) — reads `correctedCost`/`correctionFor` so browsing,
 *      purchase charging and the request flow all price with the corrected values.
 *
 * `priceRange` marks a VARIABLE-PRICE item (the book prints a range, e.g. "200-1000eb by style"): the
 * catalog shows the range as a suggestion and, for these items only, a GM price override takes
 * precedence over the compendium cost (see resolveCatalogPrice's preferOverride) so the GM can set the
 * final price without editing the compendium.
 *
 * PURE DATA + pure lookups here; the only impure piece is registerDataCorrections() (the hook), called
 * from the module's init hook. Notes text is item DATA (like pack content), not UI — it stays English.
 * Sourced from the user's book audit 2026-07-05 (import-staging/item-audit/USER-AUDIT-2026-07-05.md),
 * the three upstream data PRs (#41 typos+HC, #42 weapon accuracy, #43 Avante/Llama/Blitzkrieg —
 * submitted 2026-06-26, still unmerged upstream, so module users get them here), and the special-
 * mechanics survey's base-data fixes (import-staging/special-mechanics/): embedded-weapon
 * attackSkill values that were authored in Russian, and CyberWorkType.Skill maps keyed by the
 * RU skill pack's _ids — both of which resolve to nothing on an English world. Skill maps KEEP the
 * original _id key and gain the English skill-NAME key (the engine's documented fallback), so
 * RU worlds keep working and EN worlds start working.
 *
 * A correction may carry `patch: { "<dot.path>": value }` — paths are relative to `system` and are
 * applied last (after name/cost/flavor/notesAppend).
 *
 * A correction may also carry `armorType: "hard" | "soft"`. That one is READ-TIME ONLY: it is NOT in
 * `applyCorrectionToItemData`, so it never touches a created copy's stored data. It is resolved live by
 * `correctedArmorType()` below, which `combat/armor-layers.js` consults when an entry declares no
 * hardness of its own. Read-time is what this correction needs to be: an armor piece already sitting on
 * a character was created long before the entry existed, and the layer law has to type it correctly now.
 *
 * A correction may also carry `serviceMode: "recurring" | "oneoff"` (user ruling 2026-09-27: a service is
 * DECLARED, never inferred from a name). READ-TIME ONLY, exactly like `armorType`: resolved live by
 * `correctedServiceMode()` for the shop and the character sheet's Services tab, never written into a
 * copy. The base Rentals & Services list is declared here row by row; our own packs declare in their
 * sources (`flags.cp2020-augmented.serviceMode`). A row of a service-list pack with no entry is a
 * one-off - the pack IS the book's services list, so membership is a declaration - never gear.
 */

const CYBERWARE_OLD = "cyberpunk2020.cyberware-old";
const SCOPE = "cp2020-augmented";

// Embedded-weapon skill fixes: the payload stores the skill NAME (matching what real weapon items
// store: "Handgun", "Melee", "Brawling", "Heavy Weapons"); the shipped values are Russian.
const ATTACK_SKILL_RU_EN = {
  "Ближний бой": "Melee",
  "Драка": "Brawling",
  "Стрельба из пистолета": "Handgun",
  "Тяжёлое оружие": "Heavy Weapons",
};
/** Correction entry fixing an embedded cyberweapon's attack skill (CyberWorkType.Weapon). */
function cwAttackSkill(ru) { return { patch: { "CyberWorkType.Weapon.attackSkill": ATTACK_SKILL_RU_EN[ru] } }; }
/** Correction entry fixing a plain weapon item's attack skill. */
function weaponAttackSkill(ru) { return { patch: { attackSkill: ATTACK_SKILL_RU_EN[ru] } }; }
/** Correction entry re-keying a CyberWorkType.Skill map: keep the RU-pack _id key, add the EN name. */
function skillAlias(id, enName, mod) { return { patch: { "CyberWorkType.Skill": { [id]: mod, [enName]: mod } } }; }
/** Correction entry making a base-pack item a P3 light emitter (ranges from the item's own printed text). */
function mechLight({ shape = "cone", bright = 10, dim = 20, angle = 45, color = "" } = {}) {
  return { patch: { mechLight: { enabled: true, on: false, shape, bright, dim, angle, color } } };
}
/** P4 vision-device patch (mode per the item's own printed text; range = playable default).
 *  `requiresItem` = pipe-separated exact illuminator item names (the UV class: the device only
 *  works while one of them is carried, equipped and lit — see mech/vision.js). */
function mechVision(mode, range = 20, requiresItem = "") {
  return { mechVision: { enabled: true, on: false, mode, range, requiresItem } };
}
/** P6 protection-tag patch: e.g. mechProtection({ gas: { immune: true } }) or, for the Q8 kinds,
 *  mechProtection({ gas: { percent: 70 } }) / mechProtection({ sonic: { damageMult: 0.75 } }). */
function mechProtection(hazards) {
  const entry = (h) => ({ immune: false, mod: 0, percent: 0, damageMult: 0, ...(hazards[h] ?? {}) });
  return { mechProtection: { enabled: true, gas: entry("gas"), flash: entry("flash"), sonic: entry("sonic") } };
}
/** P5 roll-mod-provider patch (numbers straight from the item's own printed text; `auto:false` =
 *  suggested UNTICKED, for gear whose bonus only applies in a narrow situation). */
function mechRollMods({ attackMod = 0, skillName = "", skillMod = 0, auto = true } = {}) {
  return { mechRollMods: { enabled: true, attackMod, skillName, skillMod, auto } };
}
/** P7 timed-consumable patch (doses/duration from the item's own printed text; duration may be a
 *  roll formula, rolled at use time). */
function mechConsumable({ doses = 1, durationTurns = "", note = "" } = {}) {
  // `dosesMax` = the printed count, so the referee's "Reset uses" (a new day) knows what full is.
  return { mechConsumable: { enabled: true, doses, dosesMax: doses, durationTurns, note } };
}

/** Correction entry for a damage string that glued an " AP" marker onto the roll formula (e.g.
 *  "3D6 AP"): `Roll.validate` rejects the whole string, so the formula alone goes back into
 *  `damage`, and the marker moves to the `ap` boolean the SP math actually reads
 *  (combat/DamageApplicator.js resolveHitMath halves SP when it is set). The pack shipped these
 *  items with `ap: false`, so the property was lost as well as breaking the roll. */
function apDamage(formula) { return { patch: { damage: formula, ap: true } }; }

/** One `<p>` block appended to a corrected item's notes. */
function note(text) { return `<p>${text}</p>`; }

const FINGER_NOTE = "Dynalar cyberfinger option (Chromebook 3 p.22). Requires an installed cyberhand or cyberarm — compatible with any model. A hand fits up to 5 cyberfinger options.";

/** packId → itemId → correction: { name?, cost?, flavor?, priceRange?{min,max}, notesAppend? } */
export const DATA_CORRECTIONS = {
  [CYBERWARE_OLD]: {
    // Advanced Muscle and Bone Lace II is the Core item at its own tier: Chromebook 4 p.17 prints it as
    // "identical in all other respects to the item found in CP2020" with the same +2 BODY, 1500eb, N surgery and
    // HC 1D6/2 as Muscle and Bone Lace (Core p.85), so the shop lists the Core record only (user ruling, 2026-10-11).
    // Tiers I (+1) and III (+3) stay; they are the book's additions.
    Xf9N8yswXWLkh9v3: { duplicateOf: "cyberpunk2020.cyberware-old.W9lGAar8fYg3SYZh" },
    // BigRipp (Chromebook 4 p.11: "BIGRIPP 1200eb/body weapon, 850eb/cyberlimb weapon … 14 in. triangular blade of
    // carboglas"): the base records carry only the schema's placeholder Weapon block (Pistol 2d6+1, no Weapon
    // work-type) so the blade never appeared as an attack, never halved soft armour, never parried (table report
    // 2026-11-04) — and their two prices are swapped against the book. The blade: Melee / Melee skill, 2D6, edged.
    "3wug2tCfWopQrd2N": { cost: 1200, patch: { "CyberWorkType.Types": ["Weapon"], "CyberWorkType.Weapon.weaponType": "Melee",
      "CyberWorkType.Weapon.attackType": "Melee", "CyberWorkType.Weapon.attackSkill": "Melee", "CyberWorkType.Weapon.damage": "2D6",
      "CyberWorkType.Weapon.edged": true, "CyberWorkType.Weapon.mono": false } },   // BigRipp (body weapon)
    n0T2xtljc5rQMOH5: { cost: 850, patch: { "CyberWorkType.Types": ["Weapon"], "CyberWorkType.Weapon.weaponType": "Melee",
      "CyberWorkType.Weapon.attackType": "Melee", "CyberWorkType.Weapon.attackSkill": "Melee", "CyberWorkType.Weapon.damage": "2D6",
      "CyberWorkType.Weapon.edged": true, "CyberWorkType.Weapon.mono": false } },   // BigRipp (cyberlimb weapon)
    // Super Compact Braindance → the book's full product name (Chromebook 3 p.23).
    tsY2j88C5WxOTbDG: { name: "Super Compact Braindance Recorder" },
    // LiveWires: 400eb is the NON-implant wearable's price; the body implant costs 200eb (CB3 p.24).
    s4D3tB3dwEsVs3AE: {
      cost: 200,
      flavor: "Prehensile interface cables (body-implant version)",
      notesAppend: note("Body-implant version: 200eb. A non-implant wearable version exists for 400eb (sold as gear). (Chromebook 3 p.24)"),
    },
    // Bonespike (CB3 p.25): surgery code, breakage roll, concealment.
    lNqrIKwpKnbbkZKi: {
      notesAppend: note("Surgery: MA. Damage 1d6+4. Roll 3 or less on 1d10 to avoid breakage. Noticing the bonespike slit requires a Very Difficult Awareness check; X-rays and scanners see only forearm reinforcement. (Chromebook 3 p.25)"),
    },
    // Enable cyberlimbs (CB3 p.34): the pack carried the USED prices; the book's new prices are
    // 4000/arm and 6000/leg. Used prices kept in the description.
    ksNQKhJLA69OyVZi: {
      cost: 4000,
      flavor: "23/33 SDP; REF -1. New price; used examples ~500eb",
      notesAppend: note("New: 4,000eb per arm (used examples ~500eb). 23 SDP to disable, 33 SDP to destroy. Reduces the user's REF by 1. Humanity Cost 2d6+2. (Chromebook 3 p.34)"),
    },
    "58jU3dLX2vobSely": {
      cost: 6000,
      flavor: "28/35 SDP; REF -1; MA -1 per leg. New price; used examples ~700eb",
      notesAppend: note("New: 6,000eb per leg (used examples ~700eb). 28 SDP to disable, 35 SDP to destroy. Reduces the user's REF by 1; MA reduced by 1 per leg. Humanity Cost 3d6+3 each. (Chromebook 3 p.34)"),
    },
    // General Products exoskeletons (CB3 p.34): the book's movement caveat.
    NpOACgBGfKqubbbU: { notesAppend: note("The wearer moves like a vehicle instead of a person while the exoskeleton is worn. (Chromebook 3 p.34)") },
    ZCcxYK3Hd9yJC9wy: { notesAppend: note("The wearer moves like a vehicle instead of a person while the exoskeleton is worn. (Chromebook 3 p.34)") },
    // Spectrum outer-ear attachments (CB3 p.35): variable price by style.
    hqp1XekLTwvDxuIC: {
      priceRange: { min: 200, max: 1000 },
      notesAppend: note("Outer-ear attachments, 200–1000eb by style: Elven, pointed, batwing, scooping. The GM sets the final price for the chosen style. (Chromebook 3 p.35)"),
    },
    // Gene-Tek See-It transparent skin (CB3 p.35): per-square-meter pricing + HC.
    qBZuO58sBE7zvcyu: {
      notesAppend: note("Cost is per square meter of skin covered. Humanity Cost 3d6 per square meter — 6d6 if the entire body is covered. Arms are ½ square meter each; legs are 1 square meter each. (Chromebook 3 p.35)"),
    },
    // Dermatech Mood Skin (CB3 p.35): per-m² HC + the legacy-stock BODY degradation.
    OLnmO8cNfiDhd6cW: {
      notesAppend: note("Cost is per square meter of skin covered. Humanity Cost 1d6 per square meter (a single entire limb ≈1d6; the torso ≈2d6). Old stock is still floating around and being used anew: a character implanted with it loses 1 BODY every 2 months for a year. (Chromebook 3 p.35)"),
    },
    // Lead's nails (CB3 p.36): set vs per-nail pricing; Show-Off extras.
    POMGj69ON3zmGXoQ: { notesAppend: note("200eb for a set of 10 nails, or 25eb per single nail. (Chromebook 3 p.36)") },
    "9e7tY4x9hcXqY64r": {
      notesAppend: note("425eb for a set of 10 nails, or 45eb per single nail. A 90eb coloring nail pen is sold separately. The nails may be permanently implanted as cyberware for 2 Humanity Cost per pair of hands or feet. (Chromebook 3 p.36)"),
    },
    // The Chromebook 3 p.22 Dynalar cyberfinger options (7 products): option requirement + limit.
    // Probe Link prints "-1 to all actions with vehicles" (spans Drive/Pilot rolls — nothing to
    // auto-wire onto one skill, so the penalty stays a note for the modifiers window).
    oC2Znx4VqJKXvTYD: { notesAppend: note(FINGER_NOTE) + note("Book note: −1 to all actions with vehicles. Apply the −1 in the modifiers window when operating a vehicle through the plug. Cannot be used with the Quick-Change option.") },
    JRjY6m94O54GmMas: { notesAppend: note(FINGER_NOTE) },   // Parabolic Microphone
    vIS7tLKn2knqwZYJ: { notesAppend: note(FINGER_NOTE) },   // Flasher
    atR26dOPGVwYD9nv: { notesAppend: note(FINGER_NOTE) },   // IR/UV Flashlight
    SIUDnA5V2TsKt8iE: { notesAppend: note(FINGER_NOTE) },   // Flare
    // Storage Compartment prints no capacity ("a small storage space inside the finger") →
    // default 1 stowed-item slot, GM-editable on the item.
    "6nlw0wJmhdg1z9wu": {
      patch: { "CyberWorkType.OptionsAvailable": 1 },
      notesAppend: note(FINGER_NOTE) + note("Container: 1 stowed-item slot — the book prints no capacity; the count is editable on this item (Options Available). What fits inside a finger is the GM's call."),
    },
    Go9manEx2jk02j8i: { notesAppend: note(FINGER_NOTE) },   // Laser Pointer

    // ── PR #41 (upstream, unmerged): typo + malformed Humanity Cost ──
    "6YZWh3c73DRynHoi": { patch: { humanityCost: "3d6" } },          // Kiroshi: "3d6+" is not a rollable formula
    "2iPdzr4QzklAsWDn": { name: "Air Hypo" },                        // was "Aip Hypo"
    sx1PGl6gzLSZ18sn: { name: "Dynalar Endo-Frame (Basic)" },        // was "Dynala"
    // ── PR #43 (upstream, unmerged): Blitzkrieg (Chromebook 4 text: 1050eb; surgery M; HC 2d6) ──
    Vg33kDXF2VZlqX1K: { cost: 1050, patch: { surgCode: "M", humanityCost: "2d6" } },
    // ── P3 light emitters (beam ranges from each item's own printed text) ──
    "4wxdvs3c63eQKino": mechLight({ shape: "cone", bright: 1, dim: 3 }),            // Cyberlimb Flashlight — "3m range"
    D5uZmayiXzXXLTRM: mechLight({ shape: "circle", bright: 0, dim: 1 }),            // Flashlite Implant — "semi-focused glow; 1m"
    z3unj4w9y7CpJgOq: mechLight({ shape: "cone", bright: 1, dim: 3 }),              // Flashlight Implant — "3m range"
    wAGWZRb3afAZDYhj: mechLight({ shape: "cone", bright: 10, dim: 25 }),            // Mini Light — "25m beam"
  },

  // ── PR #41 (upstream, unmerged): name typos across gear packs ──
  "cyberpunk2020.medical": {
    fA02aOWaC6JRuWg8: { name: "First Aid Kit" },                     // was "Fist Aid Kit"
    // P5: "+2 on DiagnoseSkill" (Medical p.71) — suggested on Diagnose Illness rolls.
    oTl9WjtAxnwI2wly: { patch: mechRollMods({ skillName: "Diagnose Illness", skillMod: 2 }) },  // Medscanner
    // P7: an adhesive drug patch is one application; the drug it carries is the GM's call
    // ("Price differs per used Drug" — the book prices the drug, not the patch).
    I2c4U3FtntrJCIEl: { patch: mechConsumable({ doses: 1 }) },       // Slap Patch
  },
  "cyberpunk2020.rentalandservices": {
    /* ── SERVICE CLASS (read-time; see `correctedServiceMode`) — Core p.63's list, all 40 rows ──────
     * recurring = billed per period: housing, phone/utility/cable lines, plans and accounts, and the food
     * budgets (the book prices Kibble/Prepak/Fresh Food per month). oneoff = paid per use: rides, calls,
     * a night's lodging, a clinic visit, a day in hospital, fuel. The period is the default month. */
    oN5HJZeZ4Ef4MMTY: { name: "Apartment/Condo – Combat Zone",    serviceMode: "recurring" },
    Odj2rS5kKKejVWVr: { name: "Apartment/Condo – Corporate Zone", serviceMode: "recurring" },
    a1PfGEaWAmwhvKIg: { name: "Apartment/Condo – Executive Zone", serviceMode: "recurring" },
    fe2JHml3p3rOS9M3: { name: "Apartment/Condo – Moderate Zone",  serviceMode: "recurring" },
    LJ2N1CRa9q5UJjor: { serviceMode: "recurring" },   // House – Combat Zone
    JiAMrymDUuqzXH2G: { serviceMode: "recurring" },   // House – Corporate Zone
    "8kMNCMooW7gID3Ki": { serviceMode: "recurring" }, // House – Executive Zone
    L9oN4cVPnGTf58fc: { serviceMode: "recurring" },   // House – Moderate Zone
    "3xXDt7msEp0rodwB": { serviceMode: "recurring" }, // Cell Phone Service
    LdrNwR79wlxSid09: { serviceMode: "recurring" },   // Standard Phone Service
    BUCT1O4inYF7AtU5: { serviceMode: "recurring" },   // Utilities
    g1HLhgxSH0kjlv19: { serviceMode: "recurring" },   // Cable TV
    "1wSczzdjOpEZHUG4": { serviceMode: "recurring" }, // Health Plan
    nnzTwmtbnwsuT5LH: { serviceMode: "recurring" },   // Trauma Team Acct
    "1MUFsLYenBNcW0VV": { serviceMode: "recurring" }, // CredChip Account
    nEYfvmgrG2BneL9F: { serviceMode: "recurring" },   // Kibble
    "3DKBHvIJRMQ7nz7O": { serviceMode: "recurring" }, // Generic Prepak
    kby6H8nselTicIdq: { serviceMode: "recurring" },   // Good Prepak
    sJhbh46gnrrx9NL0: { serviceMode: "recurring" },   // Fresh Food
    "97xCt0Z74g613nHN": { serviceMode: "oneoff" },    // Taxi
    HDJMDrJwwyd7W4HF: { serviceMode: "oneoff" },      // AV-Taxi
    "2O2PlXxgAJTYbHcr": { serviceMode: "oneoff" },    // PayPhone Call
    asfDWfOJkdyTckyw: { serviceMode: "oneoff" },      // Data Term Use
    utDVxkOftG5ei4iA: { serviceMode: "oneoff" },      // Clinic Visit
    RfWVJIgFgoGgZzeo: { serviceMode: "oneoff" },      // Day in Hospital
    KdUSPc9jKlxZBYTz: { serviceMode: "oneoff" },      // Day in Intensive Care
    qyyD4zTJnXrmsIqF: { serviceMode: "oneoff" },      // Clone Limb Replacement
    ww5M1GUNlFxGQ4Ki: { serviceMode: "oneoff" },      // Mag Lev Chit
    TcE1Dce0LumTnmMt: { serviceMode: "oneoff" },      // Fastcharge
    RjIQ1XyKF8rjAF6R: { serviceMode: "oneoff" },      // Cab Hailer Activationfee
    UTQE3c98erdd4Z4z: { serviceMode: "oneoff" },      // CHOOH² (fuel, per fill)
    z2f2TvELHm3t1YCs: { serviceMode: "oneoff" },      // Air
    ayf8BevRGNfVDW43: { serviceMode: "oneoff" },      // Hotel Room – Combat Zone (per night)
    UMgA64Ze5RUNqVkC: { serviceMode: "oneoff" },      // Hotel Room – Corporate Zone
    ox0PovQuEYpxgXnj: { serviceMode: "oneoff" },      // Hotel Room – Executive Zone
    kzxa75xkXUJtfvnJ: { serviceMode: "oneoff" },      // Hotel Room – Moderate Zone
    MV0opo466kDttaku: { serviceMode: "oneoff" },      // Coffin – Combat Zone (per night)
    "7ynv1iRjCVS6tKqT": { serviceMode: "oneoff" },    // Coffin – Corporate Zone
    c2NLex4kqxhj5c88: { serviceMode: "oneoff" },      // Coffin – Executive Zone
    YEsC8bdEgXNZsvYc: { serviceMode: "oneoff" },      // Coffin – Moderate Zone
  },
  "cyberpunk2020.surveillance": {
    // PR #41 name fixes + P4 vision profiles (their own text: IR / light amplification).
    j8D1o1qngrZDsmaB: { name: "IR Goggles", patch: mechVision("infrared") },       // was "Googles"
    cok1ozJSd3VniVAt: { name: "Light Booster Goggles", patch: mechVision("lowlight") },
    // Invisible illumination can't be a token light (everyone would see it); the engine instead
    // recognizes this item BY NAME as an equipped illuminator for requiresItem-gated viewers.
    "79Nyt0GU3pYGu7BF": { notesAppend: note("Invisible infrared illuminator — lights a scene only for IR/UV viewers (Core). Carrying it equipped satisfies devices that require an IR source (e.g. UV optics list it by name); it never paints a visible token light.") },  // IR Flash
  },
  "cyberpunk2020.tools": {
    gkjBAKUHKs4pd9uE: { name: "Protective Goggles" },
    // ── P3 light emitters (Tools p.69; glow durations stay in the flavor text) ──
    KjN5Qr3r8vPjiD9i: mechLight({ shape: "cone", bright: 10, dim: 20 }),                  // Flashtube
    LRy3GrRtMME1asRE: mechLight({ shape: "circle", bright: 0, dim: 2 }),                  // Flash Paint (painted surfaces, 4h)
    OLlP8EaVlXIqzCVE: mechLight({ shape: "circle", bright: 1, dim: 4, color: "#66ff66" }), // Glowstick (6h chem-glow)
    yqmogdOnO4BpGlHl: mechLight({ shape: "circle", bright: 0, dim: 2 }),                  // Flash Tape (6h)
    // ── P6 protection: a filter mask seals breathing while worn ("Contains 2 Filters") ──
    iQcJpq8LofSYbPJO: { patch: mechProtection({ gas: { immune: true } }) },               // Breathing Mask
    // Core p.69 prints prose only (diagnostic microcomp) — no game number to wire.
    mIH2I6fOI5iwj7wa: { notesAppend: note("Handheld diagnostic microcomp with I/O connectors and probes: runs diagnostics, identifies malfunctioning components, displays internal schematics (Core p.69). The book prints no roll bonus — any repair help is the GM's call.") },  // Techscanner
  },
  "cyberpunk2020.furnishing": {
    nlf3SoNWrlRZLwEM: mechLight({ shape: "circle", bright: 5, dim: 10 }),                 // Lamp
  },

  // ── PR #42 (upstream, unmerged): weapon-accuracy corrections (book WA values) ──
  // Thrown/area/emplaced heavy weapons print WA 0, the pack shipped 1.
  "cyberpunk2020.heavy": {
    // ⭐ THE F-253'S OWN BURN LADDER AND WIDTH (combat/flame.js; user rulings 2026-10-31). Core p.110: "Damage is
    // 2D10 the 1st turn, 1D10 and 1D6 the following two turns" — the item's own damage is the first turn, this row
    // is the two that follow; p.99 Area Effect Table: "Flamethrower 2m".
    t2CCJlFUiZx6Qumd: { patch: { overTime: [{ type: "fire", turns: 2, formula: "1d10", flat: false, ladder: ["1d10", "1d6"] }], flameWidthM: 2 } },  // Kenshiri Adachi F-253 Flamethrower
    WJMz0EzGuDgv3KXu: { patch: { accuracy: 0 } },  // Barrett-Arasaka Light 20mm
    B5brbHA8AfLERMNH: { patch: { accuracy: 0 } },  // C-6 "Flatfire" Plastic Explosive
    // Dazzle / Sonic / Stun: WA 0 plus their word-warhead payloads (the same gas-payload schema
    // family, data/weapon-item-data.js) — the thrown item is its own warhead, so the effect word,
    // the save penalty and the timed-effect duration ride the weapon's system for the seam's
    // weapon-fallback to carry. Values are Core p.64 verbatim: "Stun (-5 to Stun), Dazzle (Blind
    // for 4 turns), Sonic (deafened 4 turns)"; durations ride dotTurns, the Gas entry's own carrier.
    kzs0XczTAwo1pgfb: { patch: { accuracy: 0, effectTypes: ["Blind"], dotTurns: 4 } },  // Dazzle Grenade
    // Gas Grenade: WA 0 like its shelf-mates, PLUS the gas payload itself — the thrown item is its
    // own warhead (no loaded round), so the cloud's fields ride the weapon's system through the
    // module's schema extension (data/weapon-item-data.js, gas-payload family). Values mirror the
    // module's Gas Grenade Round (supplement-heavy): 3 m cloud, 3 turns, plain save (Core p.64 "Gas
    // (see FNFF Gas Table)" — per-gas penalties are the GM's edit on the copy).
    CG2nNDkUA2eroMti: { patch: { accuracy: 0, effectTypes: ["Gas"], blastRadius: 3, dotTurns: 3 } },  // Gas Grenade
    P1fY9ea1Et8yT2Zd: { patch: { accuracy: 0 } },  // Incendiary Grenade
    u9R4ZnzKOlIFva0o: { patch: { accuracy: 0 } },  // Grenade Launcher (conventional)
    iN1wBc0bMIf1m7kG: { patch: { accuracy: 0, effectTypes: ["Deaf"], dotTurns: 4 } },  // Sonic Grenade
    ggK24JleGw0yaQBt: { patch: { accuracy: 0, effectTypes: ["Stun"], stunSaveMod: -5 } },  // Stun Grenade
    IpfEt6QiPxF1Jhfl: { patch: { accuracy: 0 } },  // Fragmentation Grenade
    MKMz4FoO3R3tOqoB: { patch: { accuracy: 0 } },  // Mine (all types)
  },
  "cyberpunk2020.exotics": {
    wOxrlZlz79WpiWqI: { patch: { accuracy: 0 } },  // EagleTech "Tomcat" Compound Bow
    "4AdEzzSAr2oUZPYn": { patch: { accuracy: 0 } },  // Militech Electronics LaserCannon
    "5v3kRF7MZ8t702Aa": { patch: { accuracy: 0 } },  // Techtronica 15 Microwaver
    // PR #43: Avante is the P-1135 (core p.62-63 + Data Screen), WA 0.
    "5d4juFywt9NMCYTw": { name: "Avante P-1135 Needlegun", patch: { accuracy: 0 } },
  },
  "cyberpunk2020.melee": {
    // Mono-edged blades (CP2020 p.112: ⅓ SP against soft armour, ⅔ against hard, the edge breaks on a
    // fumble). The pack ships them with the Mono box off, so the rule never engaged (reported from the
    // table 2026-10-21). A copy already in a world keeps its own box — tick it on the item's Settings.
    ivXNaxljSs1Ik4eM: { patch: { mono: true } },  // Kendachi MonoKatana
    uiZdq4z1HksHbNkr: { patch: { mono: true } },  // Kendachi Monoknife Tanto
    CfQQEwck7VZNQzC6: { patch: { accuracy: 1, mono: true } },  // Kendachi Monoknife Naginata (blank; Tanto form is WA 1)
    // Unarmed strikes rolled with the Brawling skill; the pack shipped the RU skill name.
    TF0nBrjofPX2RiuG: weaponAttackSkill("Драка"),  // Kick
    TZoiQuE8fUzJ8Jta: weaponAttackSkill("Драка"),  // Strike
  },
  "cyberpunk2020.rifles-add": {
    qzZ9KgXMqlWkfZ8B: { patch: { accuracy: 4 } },  // FR-F6 (book WA 4)
    // Arasaka Rapid Assault 12 (community report 2026-12-14): a second record of the core autoshotgun the base's
    // own `shotguns` pack carries as "Arasaka Rapid Assault Shot 12" (Tq1XUDo1GXYdCvHv). Core p.61 prints
    // `SHT -1 N C 4D6 (00) 20 10 ST`; this copy shipped as a Rifle with ROF 2, a "CAL12" ammunition type, no
    // magazine and blank concealability/availability. The shop offers the core record only (`duplicateOf`); a
    // copy made from this one gets the book's figures. Blackhand's prints the rate as 2/10, hence rofSemi 2 —
    // the same reading the core record carries below.
    vLW1fJoQXjzprj1N: { duplicateOf: "cyberpunk2020.shotguns.Tq1XUDo1GXYdCvHv", rofSemi: 2, patch: { weaponType: "Shotgun", concealability: "ConcealNoHide", availability: "Common", ammoType: "00", shots: 20, shotsLeft: 20, rof: 10, rofSemi: 2 } },
    // Federated Arms Tech-Assault (Solo of Fortune: "SMG +1 J E 1D6 (.22) 30 10/30 UR 100m",
    // community-reported 2026-08-06, verified against the printed line). Pack shipped it as a
    // 6mm rifle: type/skill/caliber/damage all diverge, concealability was blank, and
    // availability was the literal string "undefined". attackSkill is a STORED field, so it
    // must move together with weaponType or the item keeps an out-of-list skill. The old
    // "6 mm" (with space) matched no registry caliber at all; ".22" is the exact registry id.
    i5fKapFKJhgx3ia2: { patch: {
      weaponType: "SMG",
      attackSkill: "Submachinegun",
      ammoType: ".22",
      damage: "1D6",
      concealability: "ConcealJacket",
      availability: "Excellent",
    } },
    // ── " AP"-suffixed damage strings (sweep class E1) ──
    Ff2yM36UEUKEgC5b: { patch: { damage: "4D6", ap: true, range: 600 } },  // Arasaka WSSA Sniper System — was "4D6 AP"; range 800 → 600 (Solo of Fortune 2)
    EqupdgO5LXciazY8: apDamage("4D6"),  // OTs-14 Groza — was "4D6 AP"
    xoAhnFlX6ejjClzs: apDamage("4D6"),  // Tsunami Arms King-Snip — was "4D6 AP"
    // ── 2026-12-24 sweep of this pack against the printed stat lines: each value below was read in the book the
    //    record cites (Blackhand's Street Weapons reprints most lines and names the source); a figure the books
    //    disagree on is left alone. The pack stores ONE rate of fire, so a printed a/b is the full rate, a as rofSemi.
    "3kKndTb2QUa6xHFz": { rofSemi: 2, patch: { rof: 20, rofSemi: 2 } },  // Tsunami Arms Ragnarok CAWS — rof 1 → 20 (2/20) (Pacific Rim, Blackhand's)
    "4z8JNyzfIWKwgfeR": { rofSemi: 2, patch: { rof: 10, rofSemi: 2 } },  // Luigi Franchi P.16 — rof 4 → 10 (2/10) (Blackhand's, Eurosource)
    DlwjNQXara9CWWg2: { rofSemi: 3, patch: { rof: 10, rofSemi: 3 } },  // Militech Bulldog Compact Assault Shotgun — rof 2 → 10 (3/10) (Corpbook 2, Blackhand's)
    E5b5coBAjb3PWaqY: { cost: 150, patch: { reliability: "Standard" } },  // CCMMC QI-15 — reliability VeryReliable → Standard; cost 1000 → 150 (Blackhand's, Pacific Rim)
    HXgVQdjMfk0MrzKb: { rofSemi: 3, patch: { rof: 30, rofSemi: 3, range: 400 } },  // Sternmeyer M-95 A (CG-13 — rof 50 → 30 (3/30); range 500 → 400 (Blackhand's)
    IRgTnPCD8XP4ErUu: { patch: { accuracy: 0, rof: 20, range: 400 } },  // Kalashnikov AK47 — accuracy -1 → 0; rof 30 → 20; range 300 → 400 (Core)
    RbqJ3dr7CE6RPphF: { patch: { reliability: "VeryReliable", range: 400 } },  // Fabrica de Armas M-2012 — reliability Standard → VeryReliable; range 350 → 400 (Blackhand's, Interface 1.1)
    Sstc0cssOZBk1w1u: { rofSemi: 3, patch: { rof: 10, rofSemi: 3 } },  // StreetTech M-12 CAW — rof 2 → 10 (3/10) (Blackhand's)
    VD41xvbaBthVkQbP: { patch: { reliability: "VeryReliable" } },  // Royal Enfield Ordnance 7.5 mm LPA1 — reliability Standard → VeryReliable (Blackhand's)
    YRil1Xf1XGHVuLwv: { patch: { damage: "2D6+3", range: 100 } },  // Nomad .357 Magnum Automatic Carbine — damage 3D6+2 → 2D6+3; range 250 → 100 (Blackhand's)
    YcZl8mI3OnbZGONC: { patch: { range: 400 } },  // Federated Arms Light Assault 15 — range 300 → 400 (Blackhand's)
    ZnS9UGFFPcEI9sSs: { patch: { rof: 2 } },  // Mustang Arms Raider — rof 1 → 2 (Blackhand's)
    celZ8wGTomCWK7yl: { patch: { accuracy: 1, damage: "4D6+2", rof: 2, range: 200 } },  // Nomad .44 Magnum Lever-Action Rifle — accuracy 0 → 1; damage 4D6 → 4D6+2; rof 1 → 2; range 150 → 200 (Blackhand's)
    eaLUkgFnFIg3NyRk: { patch: { accuracy: 0, damage: "6D6+2" } },  // FN FAL — accuracy 1 → 0; damage 5D6+2 → 6D6+2 (Core)
    edgc6TGPbO4KzoHy: { patch: { range: 400 } },  // Militech Dragon — range 300 → 400 (Blackhand's)
    k2Wo9K5tN8WnaHze: { patch: { rof: 2 } },  // Militech M12 Shotgun — rof 1 → 2 (Chromebook 1/2, Blackhand's)
    kPjPqzoB6HePkRTU: { patch: { damage: "1D6", ammoType: "5mm" } },  // Militech Ninja — damage 1D6+1 → 1D6; ammoType 6 mm → 5 mm (Blackhand's)
    ruuUjM4he3JeetPF: { rofSemi: 1, patch: { rof: 3, rofSemi: 1 } },  // Metacorp Warhammer Assault Shotgun — rof 1 → 3 (1/3) (Blackhand's)
    uw1wXiIiSZbR1c7U: { cost: 125 },  // CCMMC Jinhua M-7 — cost 320 → 125 (Pacific Rim, Blackhand's)
    uyhsY80dfiiQwV4N: { patch: { range: 200 } },  // Darra-Polytechnic M-9 — range 400 → 200 (Blackhand's)
    ydN5kbN6z94I6ppD: { cost: 800, patch: { range: 400 } },  // Militech MK IV — range 350 → 400; cost 600 → 800 (Blackhand's, Corpbook 2)
  },
  "cyberpunk2020.pistols-add": {
    // ── " AP"-suffixed damage strings (sweep class E1) ──
    jHCXRRomdgY4mdgY: apDamage("3D6+1"),  // Armalite Poly .41 — was "3D6+1 AP"
    yXpTaNDwOdjkCC8d: apDamage("3D6"),    // Beretta DI-57 Ferro — was "3D6 AP"
    "8b4SZbjbsBtnBjL5": apDamage("3D6"),  // FN Five-seveN — was "3D6 AP"
    HxBwgUlehNY9i6dH: apDamage("3D6"),    // FN M8 Ghosthawk — was "3D6 AP"
    Juv0gu2yUtSPxCUt: apDamage("3D6"),    // KBP Udar — was "3D6 AP"
    "3WHvBR8eQl29lABE": apDamage("5D6"),  // Militech Boomer Buster .477 — was "5D6 AP"
    "0plHCzWiYgjpWuZj": apDamage("3D6"),  // OTs-20 Gnome — was "3D6 AP"
    // ── 2026-12-24 sweep of this pack against the printed stat lines: each value below was read in the book the
    //    record cites (Blackhand's Street Weapons reprints most lines and names the source); a figure the books
    //    disagree on is left alone. The pack stores ONE rate of fire, so a printed a/b is the full rate, a as rofSemi.
    D3yoBbsOkBYjqG6Y: { patch: { rof: 1 } },  // Colt Model AMT 2000 — rof 2 → 1 (Core)
    DIMcYd1WU9KQLDb1: { cost: 150 },  // Leroi Maxi 10 — cost 225 → 150 (Blackhand's)
    FRWhzXdr0my2bkpM: { cost: 35, patch: { damage: "2D6", ammoType: ".38" } },  // Federated Arms X-38 — damage 1D6+2 → 2D6; ammoType 7 mm → .38; cost 60 → 35 (Blackhand's)
    JcKQ0m4cSvYQdxaD: { patch: { ammoType: ".338", rof: 3 } },  // Nova Arms Citygun — ammoType 11 mm → .338; rof 1 → 3 (Chromebook 1/2, Blackhand's)
    Ou5HIHVrz2idyMTY: { patch: { damage: "1D6+2" } },  // Colt .38 Detective — damage 2D6 → 1D6+2 (Core)
    Q9j4ahQrldsK7cLZ: { patch: { accuracy: 1, shots: 10, shotsLeft: 10 } },  // Kang Tao Type 97 — accuracy -1 → 1; shots 12 → 10 (Blackhand's)
    QPrqAojL7MEtP8y9: { patch: { reliability: "Standard" } },  // Llama Comanche V.44 Magnum — reliability very reliable → standard (Core)
    YJjjMum9R54fSQEJ: { cost: 480, patch: { accuracy: 2, reliability: "VeryReliable" } },  // Beretta 97P — accuracy 1 → 2; reliability standard → very reliable; cost 400 → 480 (Blackhand's)
    YWyTvXI3MrrIYzdA: { patch: { availability: "Rare" } },  // 454 Magnum Disposable — availability Excellent → Rare (Blackhand's, Interface 1.1)
    g5v4las3HyaUxd2q: { patch: { range: 50 } },  // Espinoza One Shot — range 30 → 50 (Blackhand's)
    ifSYgVrInw4aBpJI: { patch: { range: 50 } },  // Federated Arms 454 DA Super Chief — range 60 → 50 (Blackhand's)
    jND0VV79RY0YPUGS: { patch: { rof: 3 } },  // Tsunami Arms Express Racegun — rof 2 → 3 (Solo of Fortune 2, Blackhand's)
    joWTqFllWu5233op: { patch: { damage: "2D6+3" } },  // Nomad .357 Magnum Revolver — damage 3D6+2 → 2D6+3 (Blackhand's)
    oPGyEwV0YrirrBgA: { cost: 999 },  // Nova Arms Stallone — cost 1000 → 999 (Solo of Fortune 2, Blackhand's)
    q8KA6AFmvTCcljVy: { patch: { range: 50 } },  // Stein & Wasserman Tri-Star — range 25 → 50 (Chromebook 1/2, Blackhand's)
    uq5GjmvcHlbbjDf6: { patch: { reliability: "VeryReliable" } },  // Mustang Arms Mark II — reliability unreliable → very reliable (Solo of Fortune 2, Blackhand's)
    wOonXxgkSlsSwJT7: { patch: { ammoType: ".41" } },  // Budget Arms C-41 — ammoType 9 mm → .41 C (Blackhand's)
    xHUEiyinV1REkJz7: { patch: { damage: "2D6+3" } },  // Nomad .357 Magnum Autoloader — damage 3D6+2 → 2D6+3 (Blackhand's)
    z145Z1C7zCYKQTzV: { cost: 60, patch: { range: 50 } },  // SCI Starrior 4 — range 30 → 50; cost 35 → 60 (Blackhand's)
    zg290YWKz5w15HoH: { patch: { shots: 18, shotsLeft: 18 } },  // Nova Arms Model 757 Cityhunter — shots 12 → 18 (Blackhand's)
    zuoC1YuDuZ0yMgqh: { patch: { ammoType: ".22", range: 50 } },  // Federated Arms Impact — ammoType 5 mm → .22; range 30 → 50 (Blackhand's)
  },
  "cyberpunk2020.smgs-add": {
    // Concealability was authored as free text; these are the enum values (lookups.js
    // `concealability`) the sheet's select and every other pack use.
    // `duplicateOf` (2026-10-03): this pack's three weapons are second records of core SMGs the base's own
    // `submachineguns` pack carries under "H&K ..." - same damage, cost, attack type and source. The shop
    // catalog offers the named record only (catalog.js `browsable`); the document itself is untouched and
    // an item a shop already stocks from here still resolves.
    Ubxx6nrlV5OVOrDS: { duplicateOf: "cyberpunk2020.submachineguns.5PIcgtNXDW6FgPEo", patch: { concealability: "ConcealJacket" } },     // H&K MP-2013 — was "jacket"
    VCNhTdWnVoPTYYzi: { duplicateOf: "cyberpunk2020.submachineguns.x0X4jTAKqegwNUPk", patch: { concealability: "ConcealJacket", range: 150 } },     // H&K MPK-9 — was "jacket"; range 200 → 150 (Core, Blackhand's)
    tUw3deoRLKzUbQEI: { duplicateOf: "cyberpunk2020.submachineguns.Y5Y4fkvE0YWeS5M8", patch: { concealability: "ConcealLongcoat" } },   // H&K MPK-11 — was "long coat"
  },
  "cyberpunk2020.pistols": {
    ghAVVP4pbH2zOIx6: { name: "Llama Comanche" },  // PR #43: was "Commanche"
    // Tagged automatic in the pack. Core p.62 lists it under Medium Autopistols with a lone ROF 2, and p.60
    // defines a pistol as "any type of single shot (or semiautomatic) weapon" (user ruling R10, 2026-10-03).
    miHuq7WJQLR1g3gB: { attackType: "SemiAuto", patch: { attackType: "SemiAuto" } },   // Federated Arms X-9mm
  },

  // ── Embedded cyberweapons: attackSkill authored in Russian → the English skill name ──
  "cyberpunk2020.cyberlimbs": {
    // ── Same name, different product (2026-10-04) ──────────────────────────────────────────────────
    // The base data files several distinct products under one name: a recorder built into a cyberlimb,
    // the same recorder as a body implant, and a handheld one are three rows called "Digital Recorder"
    // at three prices. Each gets a label saying which it is. The label shows in the shop and on a copy
    // bought or dragged from the pack; the pack's own list keeps the base name.
    "5UnuXWjcxoWOSm4x": { name: "Digital Recorder (cyberlimb built-in)" },
    xYJeiaIBNYPhT4wU: { name: "Audio/Video Recorder (cyberlimb built-in)" },
    INUE0r0BNFPuj2k4: { name: "Cybermodem (cyberlimb built-in)" },
    JJQxF1pH3sixjEeH: cwAttackSkill("Ближний бой"),  // BuzzHand → Melee
    WdE0SLOXaCxzF2fD: cwAttackSkill("Ближний бой"),  // Spike Hand → Melee
    ZPYXXzR9Uchj3sR5: cwAttackSkill("Ближний бой"),  // Hammer Hand → Melee
    eXLpplQloedXOMqO: cwAttackSkill("Ближний бой"),  // Spike Heel Foot → Melee
    sEi6YjMyjBBfCBwo: cwAttackSkill("Ближний бой"),  // Talon Foot → Melee
    tyrJCuKZ85jdTU4q: cwAttackSkill("Драка"),        // Ripper Hand → Brawling
    // Web Foot: Swimming +3 was keyed by the RU skill pack's _id → add the EN name key.
    rLCoPPiA8FLcLLdm: skillAlias("VP45FA534hCM3PdM", "Swimming", 3),
    // Cyberarm compartments: the pack ships them as inert Descriptive options (OptionsAvailable 0),
    // so they can't actually HOLD anything. Giving them slots makes them containers in the Q6
    // engine: install into a cyberarm as usual, then stow gear inside (drag onto the option, or the
    // gear item's "installed into" picker). WHAT fits is deliberately not type-gated — size is the
    // GM's call (the slot count is a soft default, editable on the item as Options Available).
    "84GMoHFhEThjcYTi": {   // Hidden Holster — holds the one holstered weapon
      patch: { "CyberWorkType.OptionsAvailable": 1 },
      notesAppend: "Container: 1 stowed-item slot for the holstered weapon (drag it onto this option once the holster is installed). Weapon size based on Body Type — what fits is the GM's call.",
    },
    I5jT46ciWO4jF1pQ: {     // Storage Space — a small lockable 2"x6" compartment
      patch: { "CyberWorkType.OptionsAvailable": 2 },
      notesAppend: "Container: 2 stowed-item slots (2\"x6\" lockable space). What fits is the GM's call; the slot count is editable on this item (Options Available).",
    },
  },
  "cyberpunk2020.cyberweapons": {
    "32q2BsXIyO3zzNP2": cwAttackSkill("Драка"),        // Scratchers → Brawling
    "39em8YDfUbk6I1tb": cwAttackSkill("Стрельба из пистолета"),  // Popup Gun → Handgun
    EFjaaxAWk4CjyI5H: cwAttackSkill("Стрельба из пистолета"),    // 2 shot Capacitor Laser → Handgun
    Ec5j4rEoTSDUkvbY: cwAttackSkill("Драка"),          // Rippers → Brawling
    PGSQ5CXATS4wruv5: cwAttackSkill("Ближний бой"),    // Cybersnake → Melee
    REpTpQ8k1fUiUOzD: cwAttackSkill("Драка"),          // Wolvers → Brawling
    V0EqKSFZ1qL6eEKR: cwAttackSkill("Ближний бой"),    // Slice N' Dice → Melee
    // Flame thrower → Handgun (p.110: "cyberweapon flamers use Handgun Skill"), plus the cyberweapon's own flame
    // figures (combat/flame.js; user rulings 2026-10-31): it ships with no ammo type, so its fuel is named here
    // (the registry's Napalm caliber); its burn ladder is Core p.91's "2D6 the 1st rnd., 1D6/2 for 2 rnds."
    // (the item's own 2d6 is the first round); its width is p.99's "Cyberlimb flamethrower 1m".
    WPWyNQZmHHX9PjI9: { patch: {
      ...cwAttackSkill("Стрельба из пистолета").patch,
      "CyberWorkType.Weapon.ammoType": "Napalm",
      overTime: [{ type: "fire", turns: 2, formula: "1d6/2", flat: false, ladder: ["1d6/2", "1d6/2"] }],
      flameWidthM: 1,
    } },
    bgCK2vGTXzSfIXRN: cwAttackSkill("Драка"),          // Vampires - Canines → Brawling
    rtmqdwfsRopUS9wP: cwAttackSkill("Тяжёлое оружие"), // Micro-missile Launcher → Heavy Weapons
    tDX55k41mQRLkCjA: cwAttackSkill("Тяжёлое оружие"), // Grenade Launcher → Heavy Weapons
    txTtZM5zEibnsRTn: cwAttackSkill("Драка"),          // Big Knucks → Brawling
  },

  // ── CyberWorkType.Skill maps keyed by RU-pack skill _ids → add the EN skill-name key ──
  "cyberpunk2020.bioware": {
    sLFvdD9v8CZcBZHx: skillAlias("svx86NhUYhqVlLNw", "Resist Torture/Drugs", 4),  // Toxin Binders
  },
  "cyberpunk2020.cyberaudio": {
    HAFF2PM96a1WkrFF: skillAlias("jBfPdSDGwvIEq66p", "Awareness/Notice", 2),  // Sound Editing
    JNhdO6o73hylJLga: skillAlias("jBfPdSDGwvIEq66p", "Awareness/Notice", 1),  // Amplified Hearing
    jgAQuEGsaj8fykCJ: skillAlias("4ylTN4krm7fhMYJv", "Human Perception", 2),  // Voice Stress Analyzer
    // P6/Q8: "Automatic noise compensation. −25% from SW" → a sonic damage multiplier of 0.75.
    // Data-ready: no sonic damage path consumes it yet (flash/sonic effect engines come later),
    // so this stores the book's number without an invented save-mod mapping.
    fkF5mng29EpC7nvE: { patch: mechProtection({ sonic: { damageMult: 0.75 } }) },  // Level Damper
  },
  "cyberpunk2020.cyberoptic": {
    C868gK04Emnui8Dm: skillAlias("jBfPdSDGwvIEq66p", "Awareness/Notice", 2),  // Image Enhancement
    // P4 vision devices — modes straight from each option's printed text.
    qiTXkPooklv9UHsI: { patch: mechVision("infrared") },     // Infrared — "see in total darkness, using heat emissions"
    YBS9vFZX14R6bwk0: { patch: mechVision("lowlight") },     // Low Lite — "see in dim light, almost total darkness"
    yOFBoZ9tV3czAW2B: { patch: mechVision("thermograph") },  // Thermograph sensor — "see heat patterns"
    // Ultra Violet — "see in darkness; using UV flash": only works while an illuminator is carried
    // (Q1c — the cyberfinger IR/UV Flashlight or the surveillance IR Flash), equipped and lit.
    XG6ffmsWnkUWNkcW: { patch: mechVision("uv", 20, "IR/UV Flashlight|IR Flash") },
    // P6: "Immune to flash; laser blinding" — data-ready for the future flash effect engine.
    H7PSx0gcnKET6usp: { patch: mechProtection({ flash: { immune: true } }) },  // Anti-Dazzle
    // P5: "+1 on all Smartgun attacks" — pre-ticked; untick when firing a non-smart weapon.
    wO5L7J2iuRHjXI7d: { patch: mechRollMods({ attackMod: 1 }) },  // Targeting Scope
  },
  "cyberpunk2020.fashonware": {
    T7uGBTZgaeB7NKIm: skillAlias("svx86NhUYhqVlLNw", "Resist Torture/Drugs", 2),  // Biomonitor
  },
  "cyberpunk2020.implants": {
    // Same name, different product: see the note in the cyberlimbs group above.
    "5UnuXWjcxoWOSm4x": { name: "Digital Recorder (implant)" },
    xYJeiaIBNYPhT4wU: { name: "Audio/Video Recorder (implant)" },
    i264oefxjekvVgnN: skillAlias("WotYfaW9pqhl7S6N", "Seduction", 1),  // Mr Studd Sexual Implant
    // P6: sealed internal air ("good for 10 to 25 minutes" — duration stays in the flavor).
    zOzfWnALVczrmjkZ: { patch: mechProtection({ gas: { immune: true } }) },  // Independent Air Supply
    // P6/Q8: "Stops gases; fumes. 70% effective" — the book's own percentage, kept as a per-exposure
    // d10 gate (roll ≤ 7 → the filter held this turn), NOT an invented save mod. The gas-cloud
    // per-turn block rolls it and shows the roll on the card.
    "1DFttayJLRcOeS94": { patch: mechProtection({ gas: { percent: 70 } }) },  // Nasal Filters
    // P7: "Boosts REF by +1 for 1d6+2 turns 3x per day" — the pack already carries Stat {ref:+1}
    // + Activatable, so the BASE engine owns the +1 while active; this adds the uses counter
    // (3; the per-day reset is the GM's) + the rolled duration whose expiry switches it back off.
    EHOfG6zqqaFTHIV8: { patch: mechConsumable({ doses: 3, durationTurns: "1d6+2", note: "+1 REF" }) },  // Adrenal Booster
  },
  "cyberpunk2020.neuralware": {
    "4gYluthCnbT7zVQQ": skillAlias("jBfPdSDGwvIEq66p", "Awareness/Notice", 2),  // Olfactory Boost
    "9CXsUvDafTQCGmbU": skillAlias("jBfPdSDGwvIEq66p", "Awareness/Notice", 2),  // Tactile Boost
    // P5: "+2 to Smartgun attacks" — pre-ticked (its owner's loadout is smart weapons);
    // untick when firing a non-smart weapon. Its Characteristic tag ships with empty payloads,
    // so this is the item's first live mechanic, not a double-apply.
    GWnQ3KQVL6PZpedS: { patch: mechRollMods({ attackMod: 2 }) },  // Smartgun Link
    // Q6 + the book's chip capacity: "Chipware Socket … Holds 10 chips." (Core p.83). AcceptsTypes
    // admits chips by type (they carry no Module block); the count stays GM-editable on the item.
    vfctuWRZxDfVxzV1: {   // Chipware Socket
      patch: { "CyberWorkType.OptionsAvailable": 10, "CyberWorkType.AcceptsTypes": ["Chip"] },
      notesAppend: "Container: holds 10 chips (Core p.83) — drag chips onto the installed socket to slot them. The count is editable on this item (Options Available).",
    },
    // The book also lets chips sit directly in the plugs but prints no count — notes only.
    x3bHNmrZaN3ZVssf: {   // Interface Plugs
      notesAppend: "Chips can be inserted directly into the plugs (Core p.82); the book prints no count. Set Options Available on this item if you want the plugs to hold chips as a container.",
    },
  },

  // ── P5 roll-mod tools (Security p.70): each prints a flat check bonus against ONE lock type,
  //    so the suggestion renders UNTICKED — the player claims it only when it actually applies. ──
  "cyberpunk2020.security": {
    oVGBBUXDnAph5s72: { patch: mechRollMods({ skillName: "Electronic Security", skillMod: 5, auto: false }) },  // Voc Decryptor — "+5 on Check against VocaLock"
    ycLktwLxqVMsxr7K: { patch: mechRollMods({ skillName: "Electronic Security", skillMod: 5, auto: false }) },  // Code Decryptor — "+5 on Check against CardLock"
  },

  /* ── HARDNESS (read-time; see `correctedArmorType`) ───────────────────────────────────────────
   * The armor chapter prints its OWN hard/soft table, and these base entries carry no `armorType`
   * of their own, so `combat/armor-layers.js` fell back to a name/encumbrance guess and typed all
   * of them SOFT. Hardness is load-bearing now that the layer law limits a stack to ONE hard layer,
   * so the book's printed row is recorded here per entry, by id.
   *
   * The book's HARD row: Metal Gear · police riot armor · Door Gunner's vest · steel helmet ·
   * flak vest/pants · ballistic nylon helmet. (Metal Gear already resolved hard by name and needs
   * no entry.) Its SOFT row — kevlars, the M-78, heavy leather, SkinTight padding, the armor
   * jackets — matches what the fallback already returns, so no soft entries are needed either. */
  /* Autoshotguns tagged as plain shotguns (2026-09-30, source-checked review `import-staging/
     ATTACKTYPE-SOURCE-REVIEW.md`). Core p.109 names the CAWS in its own autoshotgun example ("Ripperjack
     opens up with a CAWS, firing 5 shots"), and Home of the Brave p.83 calls it "the first combat
     automatic shotgun". The tag decides which fire modes the dialog offers: `patch` writes it onto a copy
     at create time; `correctedAttackType` (below) reads it for a compendium document or an older copy. */
  "cyberpunk2020.shotguns": {
    vWOoylh5RXN5GC5c: { attackType: "Autoshotgun", patch: { attackType: "Autoshotgun" } },   // CAWS — Core p.66 entry, p.109 rule
    // The other direction: tagged an autoshotgun in the pack. Core p.63 prints a lone ROF 2 and calls it a
    // "light duty stakeout shotgun"; only the Rapid Assault Shot 12 is an auto-shotgun there (R10, 2026-10-03).
    nqd8bUXwHf1NV1ek: { attackType: "Shotgun", patch: { attackType: "Shotgun" } },           // Sternmeyer Stakeout 10
    Tq1XUDo1GXYdCvHv: { rofSemi: 2, patch: { rofSemi: 2 } },                                 // Arasaka Rapid Assault Shot 12 — Blackhand's 2/10
  },

  /* Semi-auto ROF for core automatics (user ruling R1, 2026-10-03). The Core book prints one figure for each
     of these, the automatic rate the pack already holds. Blackhand's Street Weapons reprints them with a
     second, single-shot figure in front of the same automatic rate (AKR-20 1/30, Ronin 3/30, A-80 3/25,
     FN-RAL 3/30, SMG 21 3/15); the ruling adopts that figure as a supplement, since nothing in the Core
     contradicts it. A base pack cannot carry the module's `rofSemi` field, so the figure lives here:
     `correctedRofSemi` reads it for a compendium document or an older copy, `patch` writes it onto a new copy. */
  "cyberpunk2020.rifles": {
    TzBQU8QE29sMdWko: { rofSemi: 1, patch: { rofSemi: 1 } },   // AKR-20 Medium Assault
    oIIcr5mXDberOjPD: { rofSemi: 3, patch: { rofSemi: 3 } },   // Militech Ronin Light Assault
    udyCQW4Qz1W1kQ1w: { rofSemi: 3, patch: { rofSemi: 3 } },   // Kalashnikov A-80 Hvy. Assault Rifle
    wgcoPBqDeqMCPKQX: { rofSemi: 3, patch: { rofSemi: 3 } },   // FN-RAL Heavy Assault Rifle
  },
  "cyberpunk2020.submachineguns": {
    "1e2iCQ9nvy2Xmput": { rofSemi: 3, patch: { rofSemi: 3 } }, // Sternmeyer SMG 21
  },

  "cyberpunk2020.armor": {
    aiehEkbdjqqYZD9j: { armorType: "hard" },   // Flack Vest — the book's "flak vest" HARD row
    IBWsFBQDEZveDNJP: { armorType: "hard" },   // Flack Pants — the book's "flak pants" HARD row
    IU87ySLjve8eHgGf: { armorType: "hard" },   // Nylon Helmet — the book's "ballistic nylon helmet" HARD row
    jK6hLgReS5Wsf2Hv: { armorType: "hard" },   // Steel Helmet — the book's "steel helmet" HARD row
    "34GtfgYULaZEe3C7": { armorType: "hard" }, // Doorgunner's Vest — the book's "Door Gunner's vest" HARD row
  },

  /* Body plating (cyberware chapter, p.92–93): externally anchored rigid plate — "conspicuous by
   * design". Torso Plate and Faceplate already resolve hard on the /plate/ name test; the Cowl does
   * not, and it is the same rigid-plate family, so it is recorded here. */
  "cyberpunk2020.other-cyberware": {
    nIxqf9f5cA5j7L1E: { armorType: "hard" },   // Cowl — body plating (p.92–93)
  },
  // Same name, different product: see the note in the cyberlimbs group above.
  "cyberpunk2020.electronics": {
    Xio3gBvNHJYxUmTy: { name: "Digital Recorder (handheld)" },
  },
  "cyberpunk2020.netrunningEquipment": {
    HUJQJcMw98KRF44R: { name: "Cybermodem (basic deck, used)" },
    WGUZO1PBwu8k1KKB: { name: "Cybermodem (basic deck, new)" },
    KUfUIWFQNe2lzcHk: { name: "Cyberlimbed Deck (basic)" },
    uvCzoIqA3CtV1T4i: { name: "Cyberlimbed Deck (cellular)" },
  },
};

/* ── Pack-scoped normalization RULES ────────────────────────────────────────────────────────────
 * Two base packs were authored with placeholder or free text where an enum value belongs. 717 of
 * their items store the literal string "undefined" in `availability`, and 192 store
 * `reliability: "very reliable"` — the spaced spelling, which the system's jam-threshold lookup
 * (utils.js reliabilityThreshold) does not recognise, so weapons the pack advertises as very
 * reliable jam on 1–5 instead of 1–3. (Both counts from import-staging/PACK-DATA-ROT-SWEEP.md,
 * classes B and F.)
 *
 * 717 per-item entries would not be a readable artifact, so these two fields are normalized BY
 * RULE. The rule is deliberately narrow — only the two packs the sweep flagged, only the exact
 * values it flagged — so it can never reach data it was not written for.
 *
 * Availability normalizes to a BLANK, not to a value: what these weapons' availability actually is
 * is a book question nobody has answered, and a blank is honest where an invented "Common" is not.
 * Reliability normalizes to the enum spelling the legal items already use (lookups.js
 * `reliability`), which is what the threshold lookup matches on.
 */
const RULE_PACKS = new Set(["cyberpunk2020.pistols-add", "cyberpunk2020.rifles-add"]);

/** Placeholder text meaning "no value was authored here" → a clean blank. */
const AVAILABILITY_PLACEHOLDERS = new Set(["undefined", "null"]);

/** Non-canonical reliability spellings → the enum value legal items store. Keyed lower-case. */
export const RELIABILITY_CANONICAL = {
  "very reliable": "VeryReliable",
  "standard":      "Standard",
  "unreliable":    "Unreliable",
};

/**
 * Apply the pack-scoped normalization rules to an item's `system` block (mutates it; returns true
 * when something changed). Pure given (packId, system) — exported for the rig test.
 */
export function applyPackRulesToItemSystem(packId, system) {
  if (!RULE_PACKS.has(packId) || !system) return false;
  let changed = false;
  if (AVAILABILITY_PLACEHOLDERS.has(String(system.availability ?? "").toLowerCase())) {
    system.availability = "";
    changed = true;
  }
  const rel = RELIABILITY_CANONICAL[String(system.reliability ?? "").toLowerCase()];
  if (rel !== undefined && system.reliability !== rel) {
    system.reliability = rel;
    changed = true;
  }
  return changed;
}

/** The correction entry for a compendium item, or null. */
export function correctionFor(packId, itemId) {
  return DATA_CORRECTIONS[packId]?.[itemId] ?? null;
}

/** The book-corrected cost for a compendium item (falls back to the raw cost when uncorrected). */
export function correctedCost(packId, itemId, rawCost) {
  const c = correctionFor(packId, itemId);
  return c && c.cost !== undefined ? c.cost : rawCost;
}

/**
 * The book-corrected hardness for an armor-bearing item, or "" when the registry says nothing.
 *
 * READ-TIME: nothing is written anywhere. An owned copy is matched by its `_stats.compendiumSource`
 * (the same id-based match the create-time corrections use — never by name); a compendium document
 * read straight out of a pack has no `compendiumSource`, so its own uuid is the fallback, which is
 * the same "Compendium.<pack>.Item.<id>" shape. An item from any other origin returns "".
 */
export function correctedArmorType(item) {
  const src = parseCompendiumSource(item?._stats?.compendiumSource ?? item?.uuid);
  if (!src) return "";
  const t = String(correctionFor(src.packId, src.itemId)?.armorType ?? "").toLowerCase();
  return (t === "hard" || t === "soft") ? t : "";
}

/**
 * The book-corrected attack type for a weapon, or "" when the registry says nothing. READ-TIME, same
 * match as `correctedArmorType`: an owned copy by its `_stats.compendiumSource`, a compendium document by
 * its own uuid. The module's fire-mode list reads it (lookups.js) so a mis-tagged base weapon gets the
 * modes the book gives it even on a copy made before the entry existed.
 */
export function correctedAttackType(item) {
  const src = parseCompendiumSource(item?._stats?.compendiumSource ?? item?._source?._stats?.compendiumSource ?? item?.uuid);
  if (!src) return "";
  return String(correctionFor(src.packId, src.itemId)?.attackType ?? "");
}

/**
 * The book-printed single-shot rate for an automatic weapon in a BASE pack (Tilt's core weapons cannot carry the
 * module's `rofSemi` field in their pack data), or 0 when the registry says nothing. READ-TIME, same match as
 * `correctedAttackType`. The action counter reads it before the item's own field.
 */
export function correctedRofSemi(item) {
  const src = parseCompendiumSource(item?._stats?.compendiumSource ?? item?._source?._stats?.compendiumSource ?? item?.uuid);
  if (!src) return 0;
  const n = Math.floor(Number(correctionFor(src.packId, src.itemId)?.rofSemi));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The base packs that ARE the book's services list: a row with no entry is a one-off, never gear. */
const SERVICE_LIST_PACKS = new Set(["cyberpunk2020.rentalandservices"]);

/**
 * The declared service class for a base-pack item, or "" when the registry says nothing.
 * READ-TIME, same match as `correctedArmorType`: an owned copy by its `_stats.compendiumSource`, a
 * compendium document by its own uuid. Returns "recurring" | "oneoff" from the entry; "oneoff" for an
 * entry-less row of a service-list pack; "" for anything else (the caller treats "" as gear).
 */
export function correctedServiceMode(item) {
  const src = parseCompendiumSource(item?._stats?.compendiumSource ?? item?._source?._stats?.compendiumSource ?? item?.uuid);
  if (!src) return "";
  const m = String(correctionFor(src.packId, src.itemId)?.serviceMode ?? "").toLowerCase();
  if (m === "recurring" || m === "oneoff") return m;
  return SERVICE_LIST_PACKS.has(src.packId) ? "oneoff" : "";
}

/** Parse "Compendium.<pack.id>.Item.<docId>" → {packId, itemId}, else null. Exported so any other
 *  reader of an owned copy's pack origin uses THIS parser rather than a second regex of its own. */
export function parseCompendiumSource(uuid) {
  const m = /^Compendium\.(.+)\.Item\.([A-Za-z0-9]{16})$/.exec(String(uuid ?? ""));
  return m ? { packId: m[1], itemId: m[2] } : null;
}

/** Pure dotted-path setter into plain objects (creates missing intermediates; no array paths needed). */
function setPath(obj, path, value) {
  const parts = path.split(".");
  let o = obj;
  for (const p of parts.slice(0, -1)) o = (o[p] ??= {});
  o[parts[parts.length - 1]] = value;
}

/**
 * Apply a correction to a to-be-created item copy (mutates `data`, returns true if changed).
 * Pure given (data, correction) — exported for the corrections rig test.
 */
export function applyCorrectionToItemData(data, c) {
  if (!c) return false;
  // Reports whether a CREATE-TIME field was applied (2026-09-27): an entry that carries only a read-time
  // field (`armorType`, `serviceMode`) touches nothing here and must not stamp the copy as corrected.
  let changed = false;
  if (c.name) { data.name = c.name; changed = true; }
  data.system ??= {};
  if (c.cost !== undefined) { data.system.cost = c.cost; changed = true; }
  if (c.flavor !== undefined) { data.system.flavor = c.flavor; changed = true; }
  if (c.notesAppend && !String(data.system.notes ?? "").includes(c.notesAppend)) {
    data.system.notes = `${data.system.notes ?? ""}${c.notesAppend}`; changed = true;
  }
  // Generic field patches (paths relative to `system`) — applied last so they win.
  if (c.patch) for (const [path, value] of Object.entries(c.patch)) { setPath(data.system, path, value); changed = true; }
  return changed;
}

/**
 * Stamp already-corrected item data so re-creations skip re-applying (the preCreate hook AND the
 * buy-and-install path both check/set it). Flag name kept exactly as `correctionApplied`.
 */
export function markCorrectionApplied(data) {
  data.flags ??= {};
  data.flags[SCOPE] = { ...(data.flags[SCOPE] ?? {}), correctionApplied: true };
}
/** True when item data already carries the applied-correction stamp. */
export function isCorrectionApplied(data) {
  return data?.flags?.[SCOPE]?.correctionApplied === true;
}

/** Hook: a copy created from a corrected compendium item carries the corrected data — applied ONCE. */
export function registerDataCorrections() {
  Hooks.on("preCreateItem", (doc, data) => {
    // Stamp-once: the FIRST create from a corrected compendium item applies the book values and stamps the
    // copy; every later re-creation (copy, import, re-buy of an owned copy) is skipped so notesAppend can't
    // double-append. (The buy-and-install path stamps up front — see cyberware/install.js.)
    if (isCorrectionApplied(doc) || isCorrectionApplied(data)) return;
    const src = parseCompendiumSource(doc?._stats?.compendiumSource ?? data?._stats?.compendiumSource);
    if (!src) return;
    const c = correctionFor(src.packId, src.itemId);
    const patch = { name: data.name, system: foundry.utils.deepClone(data.system ?? {}), flags: foundry.utils.deepClone(data.flags ?? {}) };
    // Pack RULES and per-item ENTRIES share ONE pass and ONE stamp. The rule normalizes first and
    // the entry patches over it, so a book-verified entry always wins on a field both touch (e.g.
    // the Tech-Assault's "Excellent" beats the rule's blank). The copy is stamped when EITHER
    // changed something, so a rule-only item is corrected exactly once, same as an entry-only one;
    // an item with neither is left byte-identical and unstamped.
    let changed = applyPackRulesToItemSystem(src.packId, patch.system);
    if (c) changed = applyCorrectionToItemData(patch, c) || changed;
    if (!changed) return;
    markCorrectionApplied(patch);
    doc.updateSource({ name: patch.name, system: patch.system, flags: patch.flags });
  });
}

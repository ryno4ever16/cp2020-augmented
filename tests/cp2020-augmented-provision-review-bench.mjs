/**
 * PROVISIONING (not a keeper): the MORNING REVIEW BENCH on Review · Shooter.
 *
 * Spec: modules/cp2020-augmented/import-staging/REVIEW-BENCH-SPEC.md (user-ruled 2026-08-09) —
 *   "preload my guns with the right ammo and give me multiple guns of the same type with different
 *    ammo so I can just go down the list and shoot each of them."
 *
 * WHAT IT BUILDS. One weapon per (FX class × distinct-visual load), each PRELOADED, named with a
 * numbered prefix so the sheet reads as an ordered walk-down list. Firing takes zero loading steps:
 * every gun's `system.ammoItemId` points at its OWN dedicated ammo item and `shotsLeft` is the
 * magazine's capacity. `ammoItemId` is the field the seam actually reads (seam-shim.js
 * `ammoEffectFields`), so that link IS "loaded" on the ship-target system.
 *
 * ⚠ `loadedAmmoId` / `loadedAmmo` — the snapshot pair the spec also names — exist ONLY on the FORK's
 * weapon schema (module/data/item-data.js there); the shipped system (cyberpunk2020 1.1.1) has
 * neither field and a write to one is dropped by the DataModel. This script therefore writes them
 * when the running system's schema carries them and reports when it does not, rather than writing
 * dead keys and claiming a link that is not there.
 *
 * SUPERSEDES the 8-weapon unloaded bench and `cp2020-augmented-provision-fx-ammo.mjs`'s ammo rows.
 * The old plain-named guns and the old "· FX bench" ammo are deleted deliberately — that design is
 * superseded by the ruling above. Melee (Kick / Strike) is left alone; other specs use it.
 *
 * IDEMPOTENT BY REBUILD. Every run deletes what it owns (its own flagged items + the superseded
 * bench) and recreates the same 16 rows, in order, one at a time — so the Combat tab, which lists
 * `actor.itemTypes.weapon` in COLLECTION order and not by name, reads 01 → 16 top to bottom on the
 * first run and on the fiftieth. Re-running is also the reset: magazines full, loads re-linked.
 *
 * IT ALSO SETS THE RANGE UP, because a bench you cannot hit with is not a bench:
 *  - the three targets are moved to ~11 m (inside every bench weapon's CLOSE band, DC 15), fanned
 *    one square apart, with name labels forced visible;
 *  - the shooter's four combat skills are raised to 10 (REF 5 + 10 beats DC 15 on any die) — the
 *    WEAPONS are untouched and stay at their shipped accuracy, per the spec;
 *  - damage is zeroed on all three targets.
 *
 * IT DOES NOT TOUCH: any other scene, the showcase encounter, the three cover regions, any other
 * actor, or any world setting except that it turns the gore switch ON if it is off (the spec asks
 * without fiddling).
 *
 * ⭐ THE SELF-SHOT NEEDS NO FIXTURE, and that is why none was added for it (2026-08-13). Firing at
 * one's own token is a TARGETING choice, not a load or an asset: target the shooter itself and pull
 * the trigger with any gun on the list. The rail classifies the discharge and draws its point half
 * only (fx/effects.js SELF_SHOT_SQUARES), so the case a reviewer would want to see — flash and impact
 * on the shooter's own square, no streak crossing nothing — is reachable from this bench as it stands.
 *
 * Run: FVTT_URL=http://localhost:30004 FVTT_RIG_PASSWORD=<pw> node cp2020-augmented-provision-review-bench.mjs
 */
import { chromium } from "@playwright/test";

const URL = process.env.FVTT_URL ?? "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";   // the battery-wide inline rig default; an empty fallback silently hangs the join
const SHOOTER = process.env.BENCH_ACTOR ?? "Review · Shooter";
const STOCK = 60;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(String(e.message)));

await page.goto(`${URL}/join`);
await page.waitForSelector('select[name="userid"]');
await page.evaluate(() => {
  const sel = document.querySelector('select[name="userid"]');
  sel.value = [...sel.options].find(o => /gamemaster/i.test(o.textContent)).value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.fill('input[name="password"]', PW);
await page.click('button[name="join"]');
await page.waitForFunction(() => window.game?.ready === true, null, { timeout: 90000 });
await page.waitForTimeout(2500);

const result = await page.evaluate(async ({ SHOOTER, STOCK }) => {
  const SCOPE = "cp2020-augmented";
  const { ammoModifierSystemFields } = await import(`/modules/${SCOPE}/module/dialog/buy-ammo.js`);
  const { AMMO_MODIFIERS, modifierAppliesToCaliber, spreadModeForAmmo, normalizeCaliber } = await import(`/modules/${SCOPE}/module/lookups.js`);
  const fx = await import(`/modules/${SCOPE}/module/fx/effects.js`);

  const actor = game.actors.getName(SHOOTER);
  if (!actor) return { error: `no actor named "${SHOOTER}"` };

  /* ── THE BENCH ────────────────────────────────────────────────────────────────────────────────
   * One row per (class × distinct-visual load), in walk-down order: pistol → smg → rifle → shell →
   * heavy. `load` is an AMMO_MODIFIERS id; `label` overrides the modifier's own label only where the
   * plain label would not say what the reviewer is looking at (the shell's Standard IS buckshot).
   * Every pairing is checked against modifiersForCaliber below — no 9mm load lands in a 10mm gun,
   * and no firearm-only load lands on a shell — except a row marked `legacy`: a box a referee bought
   * BEFORE the shelf changed (2026-12-23 the shotgun row lists only the printed shells, so API shot is
   * no longer sold), which the engine still fires exactly as it did. Row 12 keeps that path on the bench.
   */
  const BENCH = [
    { n: 1,  base: "Stolbovoy St-2 Pistol",          load: "standard"    },
    { n: 2,  base: "Stolbovoy St-2 Pistol",          load: "hollowPoint" },
    { n: 3,  base: "Stolbovoy St-2 Pistol",          load: "safety"      },
    { n: 4,  base: "H&K MPK-9",                      load: "standard"    },
    { n: 5,  base: "H&K MPK-9",                      load: "rubber"      },
    { n: 6,  base: "Militech Ronin Light Assault",   load: "standard"    },
    { n: 7,  base: "Militech Ronin Light Assault",   load: "api"         },
    { n: 8,  base: "Militech Ronin Light Assault",   load: "ap"          },
    { n: 9,  base: "Militech Ronin Light Assault",   load: "flechette"   },
    { n: 10, base: "Arasaka Rapid Assault Shot 12",  load: "standard",   label: "Buckshot" },
    { n: 11, base: "Arasaka Rapid Assault Shot 12",  load: "slug"        },
    { n: 12, base: "Arasaka Rapid Assault Shot 12",  load: "api",        legacy: true, label: "API (legacy box)" },
    { n: 13, base: "Arasaka Rapid Assault Shot 12",  load: "stundart"    },
    { n: 14, base: "Arasaka Rapid Assault Shot 12",  load: "flechette"   },
    { n: 15, base: "Barrett-Arasaka Light 20mm",     load: "standard"    },
    { n: 16, base: "Barrett-Arasaka Light 20mm",     load: "dualPurpose" },
    // ⭐ 2026-10-31, the flamethrower unit (combat/flame.js): the one load a flame weapon's shot ever carries. Rows
    // 17–20 below are the delivery rows, so the fuel takes 21. Targeted, it is the single-target splash (the window
    // opens as a fire hit); fired at nobody, it is the two-point sweep.
    { n: 21, base: "Kenshiri Adachi F-253 Flamethrower", load: "napalm" },
    // The hand-held flamer (the module's own supplement-exotics pack): 2D6 over TWO body areas, a 1 m strip, a 4 m reach
    // — so the targets two squares out are beyond it; drag the shooter next to one. Its pack record spells the fuel
    // "fuel (4 shots)", which lookups.js aliases to Napalm; the fuel item carries the record's spelling like every row's.
    // 22 is the cyberlimb flamer, a CYBERWARE item built in its own section (4c).
    { n: 23, base: "Kendachi Dragon", load: "napalm" },
  ];
  const BASE_NAMES = [...new Set(BENCH.map(r => r.base))];
  // The one extra plain gun the superseded bench carried that no numbered row needs. Named so the
  // deletion is a decision in this file rather than a side effect of a name pattern.
  const RETIRED_PLAIN = ["Militech Arms Avenger"];
  const pad = (n) => String(n).padStart(2, "0");
  const loadLabel = (r) => r.label ?? (AMMO_MODIFIERS[r.load]?.label ?? r.load);

  /* ── 1. SOURCES, resolved BEFORE anything is deleted ─────────────────────────────────────────
   * Three places, in order of least IO: a plain item still on the sheet (first run), a bench item
   * this script made earlier (every later run — it carries the same base stats), then the packs.
   */
  const sources = {}, sourceFrom = {};
  const benchFlagged = actor.items.filter(i => i.getFlag(SCOPE, "reviewBench"));
  for (const b of BASE_NAMES) {
    const plain = actor.itemTypes.weapon.find(w => w.name === b && !w.getFlag(SCOPE, "reviewBench"));
    if (plain) { sources[b] = plain.toObject(); sourceFrom[b] = "sheet (plain)"; continue; }
    const prior = benchFlagged.find(i => i.type === "weapon" && i.getFlag(SCOPE, "reviewBench")?.base === b);
    if (prior) { sources[b] = prior.toObject(); sourceFrom[b] = "sheet (previous bench)"; continue; }
  }
  const missing = BASE_NAMES.filter(b => !sources[b]);
  if (missing.length) {
    for (const p of game.packs) {
      if (p.documentName !== "Item" || !missing.length) continue;
      const idx = await p.getIndex();
      for (const b of [...missing]) {
        const e = idx.find(i => i.name === b && (i.type === undefined || i.type === "weapon"));
        if (!e) continue;
        const doc = await p.getDocument(e._id);
        if (doc?.type !== "weapon") continue;
        sources[b] = doc.toObject(); sourceFrom[b] = p.collection;
        // ⭐ THE PACK PROVENANCE (2026-10-31): a document read straight out of a pack carries no `compendiumSource`
        // of its own, and the module's data corrections fire at create off exactly that field (data-corrections.js —
        // by uuid, never by name). Recorded here so a bench gun carries what a referee's own import of it carries:
        // the flamethrower's burn ladder and width live in those corrections. Section 4 keeps it through the copy.
        sources[b]._stats = { compendiumSource: doc.uuid };
        missing.splice(missing.indexOf(b), 1);
      }
    }
  }
  if (missing.length) return { error: `no source item found for: ${missing.join(", ")}` };

  // Legality gate: refuse to build a row whose (caliber, modifier) pair the registry forbids, and
  // report the derived spread mode so "buck vs slug vs flechette" is the product's answer, not ours.
  const illegal = [];
  for (const r of BENCH) {
    // The record's OWN spelling, deliberately (the Barrett's "20/9mm", the Dragon's "fuel (4 shots)"): the registry
    // resolves aliases wherever it matters (caliberFamily, caliberMatches), and the seam keeper pins the loaded
    // cartridge's spelling by value — a canonical rewrite here read as a changed cartridge (2026-11-01).
    const caliber = String(sources[r.base].system?.ammoType ?? "").trim();
    if (!caliber || caliber === "NA") { illegal.push(`${pad(r.n)} ${r.base}: no ammoType on the source item`); continue; }
    // A `legacy` row is built as the box it describes, legal or not — see the bench comment above.
    if (!r.legacy && !modifierAppliesToCaliber(r.load, caliber)) illegal.push(`${pad(r.n)} ${r.base}: ${r.load} is not legal on ${caliber}`);
  }
  if (illegal.length) return { error: `illegal (caliber, load) pairing(s): ${illegal.join(" | ")}` };

  /* ── 2. DELETE what this script owns + the superseded bench ─────────────────────────────────── */
  const doomed = actor.items.filter(i =>
    i.getFlag(SCOPE, "reviewBench")                                        // ours, from a previous run
    || (i.type === "weapon" && BASE_NAMES.includes(i.name))                // the plain guns it replaces
    || (i.type === "weapon" && RETIRED_PLAIN.includes(i.name))             // the plain gun no row needs
    || (i.type === "ammo" && / · FX bench$/.test(i.name)));                // the superseded ammo bench
  const deleted = doomed.map(i => `${i.type}:${i.name}`);
  if (doomed.length) await actor.deleteEmbeddedDocuments("Item", doomed.map(i => i.id));

  /* ── 3. AMMO, one dedicated item per row ─────────────────────────────────────────────────────
   * Created before the guns because each gun's `ammoItemId` has to name one. Every item's caliber IS
   * its gun's own `ammoType` string, which is what keeps the calibers honest by construction.
   */
  const ammoByRow = {};
  for (const r of BENCH) {
    const caliber = String(sources[r.base].system.ammoType).trim();
    const system = foundry.utils.mergeObject(
      { caliber, ammoType: caliber, quantity: STOCK, boxSize: 1, boxCost: 0 },
      ammoModifierSystemFields(r.load), { inplace: false });
    const [made] = await actor.createEmbeddedDocuments("Item", [{
      name: `${pad(r.n)} · ${caliber} ${loadLabel(r)}`,
      type: "ammo", sort: 100000 + r.n * 100, system,
      flags: { [SCOPE]: { reviewBench: { n: r.n, base: r.base, load: r.load, kind: "ammo" } } },
    }]);
    ammoByRow[r.n] = made;
  }

  /* ── 4. WEAPONS, one at a time so the collection order IS the walk-down order ────────────────── */
  const weaponSchema = CONFIG.Item.dataModels?.weapon?.schema?.fields ?? {};
  const hasLoadedPair = ("loadedAmmoId" in weaponSchema) && ("loadedAmmo" in weaponSchema);
  const built = [];
  for (const r of BENCH) {
    const src = foundry.utils.deepClone(sources[r.base]);
    // The source's own history is dropped as before; its PACK PROVENANCE is kept (see section 1), so the module's
    // corrections fire on the bench copy exactly as on a referee's import.
    const provenance = src._stats?.compendiumSource ?? null;
    delete src._id; delete src._stats; delete src.folder; delete src.ownership; delete src.effects;
    if (provenance) src._stats = { compendiumSource: provenance };
    const ammo = ammoByRow[r.n];
    const capacity = Math.max(1, Math.floor(Number(src.system?.shots) || 1));
    src.name = `${pad(r.n)} · ${r.base} · ${loadLabel(r)}`;
    src.sort = 100000 + r.n * 100;
    src.flags = { [SCOPE]: { reviewBench: { n: r.n, base: r.base, load: r.load, kind: "weapon" } } };
    src.system.ammoItemId = ammo.id;      // ⭐ the link the seam reads — this IS "loaded" on stock
    src.system.shotsLeft = capacity;
    if (hasLoadedPair) {                  // fork-only snapshot pair; skipped (not faked) on stock
      src.system.loadedAmmoId = ammo.id;
      src.system.loadedAmmo = { name: ammo.name, img: ammo.img, system: ammo.toObject().system };
    }
    const [made] = await actor.createEmbeddedDocuments("Item", [src]);
    built.push({ n: r.n, name: made.name, ammo: ammo.name, caliber: ammo.system.caliber, load: r.load,
      cls: fx.weaponFxClass(made), attackType: made.system.attackType || "(semi)",
      rof: made.system.rof, shots: `${made.system.shotsLeft}/${made.system.shots}`,
      accuracy: made.system.accuracy ?? 0,
      linked: made.system.ammoItemId === ammo.id,
      spread: spreadModeForAmmo({ spreadMode: ammo.system.spreadMode, caliber: ammo.system.caliber, modifier: ammo.system.modifier }),
      qty: ammo.system.quantity });
  }

  /* ── 4b. THE DELIVERY ROWS — bench parity for the thrown/launched pictures ────────────────────
   * ⭐ ADDED 2026-08-27 with the grenade/launcher unit. Two shipped FX classes (`thrown`, `rocket`)
   * and the whole p.108 blast entry were unreachable from this bench, which fails the review-shooter
   * parity rule the same way the arrival choke's long figure did.
   *
   * ⛔ THE THROWN ROWS TAKE NO AMMO ITEM, AND THAT IS LOAD-BEARING RATHER THAN AN OMISSION. "Is there
   * a round in the tube" is what separates the two delivery pictures (combat/area-delivery.js
   * `areaDeliveryIsLaunched`), so linking ammo to a hand grenade would draw it as a launched rocket.
   * A grenade IS its own warhead; the launcher is the only row that gets a round.
   *
   * The launcher's round carries its damage in `bonusDamageFormula` because that is the only
   * damage-bearing ammo field the shipped 1.1.1 schema HAS and the only one the ammo sheet renders —
   * which is what makes "set the loaded round's damage" an instruction a referee can actually carry
   * out on this build (the guard's message says exactly that). Its `blastRadius` is stated too, so the
   * bench exercises the referee-supplied radius rather than only the book fallback.
   */
  const DELIVERY = [
    { n: 17, base: "Fragmentation Grenade",         round: null },
    { n: 18, base: "Incendiary Grenade",            round: null },
    { n: 19, base: "Grenade Launcher",              round: { label: "40mm HE", damage: "7d6", blastRadius: 5 } },
    { n: 20, base: "Scorpion 16 Missile Launcher",  round: null },
  ];
  const deliveryReport = [];
  const deliverySources = {};
  {
    const wanted = DELIVERY.map(r => r.base);
    // A plain copy already on the sheet wins (it is what a hand-added bench item is), then the packs.
    for (const b of wanted) {
      const plain = actor.itemTypes.weapon.find(w => w.name === b && !w.getFlag(SCOPE, "reviewBench"));
      if (plain) { deliverySources[b] = plain.toObject(); continue; }
    }
    const stillMissing = wanted.filter(b => !deliverySources[b]);
    if (stillMissing.length) {
      for (const pk of game.packs) {
        if (pk.documentName !== "Item" || !stillMissing.length) continue;
        const idx = await pk.getIndex();
        for (const b of [...stillMissing]) {
          const e = idx.find(i => i.name === b && (i.type === undefined || i.type === "weapon"));
          if (!e) continue;
          const doc = await pk.getDocument(e._id);
          if (doc?.type !== "weapon") continue;
          deliverySources[b] = doc.toObject();
          deliverySources[b]._stats = { compendiumSource: doc.uuid };   // the same provenance rule as section 1
          stillMissing.splice(stillMissing.indexOf(b), 1);
        }
      }
    }
    // Delete the plain copies we are about to replace, exactly as section 2 does for the gun rows.
    const plainDoomed = actor.itemTypes.weapon.filter(w => wanted.includes(w.name) && !w.getFlag(SCOPE, "reviewBench"));
    if (plainDoomed.length) await actor.deleteEmbeddedDocuments("Item", plainDoomed.map(i => i.id));

    for (const r of DELIVERY) {
      const src = deliverySources[r.base] ? foundry.utils.deepClone(deliverySources[r.base]) : null;
      if (!src) { deliveryReport.push(`${pad(r.n)} ${r.base}: NO SOURCE`); continue; }
      const provenance = src._stats?.compendiumSource ?? null;
      delete src._id; delete src._stats; delete src.folder; delete src.ownership; delete src.effects;
      if (provenance) src._stats = { compendiumSource: provenance };
      src.name = `${pad(r.n)} · ${r.base}`;
      src.sort = 100000 + r.n * 100;
      src.flags = { [SCOPE]: { reviewBench: { n: r.n, base: r.base, kind: "delivery" } } };
      src.system.shotsLeft = Math.max(1, Math.floor(Number(src.system?.shots) || 1));
      let roundItem = null;
      if (r.round) {
        const caliber = String(src.system?.ammoType ?? "").trim() || "Grenade";
        const [made] = await actor.createEmbeddedDocuments("Item", [{
          name: `${pad(r.n)} · ${r.round.label}`,
          type: "ammo", sort: 100000 + r.n * 100 - 1,
          system: { caliber, ammoType: caliber, quantity: STOCK, boxSize: 1, boxCost: 0,
                    bonusDamageFormula: r.round.damage, blastRadius: r.round.blastRadius },
          flags: { [SCOPE]: { reviewBench: { n: r.n, base: r.base, kind: "delivery-ammo" } } },
        }]);
        roundItem = made;
        src.system.ammoItemId = made.id;
      } else {
        src.system.ammoItemId = "";
      }
      const [made] = await actor.createEmbeddedDocuments("Item", [src]);
      deliveryReport.push(`${pad(r.n)} ${made.name} · attackType=${made.system.attackType} · fx=${fx.weaponFxClass(made)}`
        + ` · damage="${made.system.damage}" · round=${roundItem ? `${roundItem.name} (${roundItem.system.bonusDamageFormula}, r=${roundItem.system.blastRadius}m)` : "none"}`);
    }
  }

  /* ── 4c. THE CYBERWEAPON ROW — the cyberlimb flamethrower (2026-11-01, the flamethrower unit) ─────
   * The base cyberweapons pack's "Flame thrower" is a CYBERWARE item whose gun lives in its Weapon work-block
   * (`_getWeaponSystem()` returns it); it fires from the combat tab like a held gun, so the bench carries one — the
   * one flame weapon no keeper had fired live. Pack provenance is kept so the module's corrections fire on the bench
   * copy (fuel Napalm, the Handgun skill, the 1d6/2 ladder, 1 m width — data-corrections.js). The fuel item is made
   * from the CORRECTED caliber, read off the created item because the pack record names none, and is linked into the
   * work-block's own `ammoItemId` — the field the fire dialog reads through `_getWeaponSystem()`.
   */
  const CYBERWEAPONS = [{ n: 22, base: "Flame thrower", load: "napalm", pack: "cyberpunk2020.cyberweapons" }];
  for (const r of CYBERWEAPONS) {
    const plainDoomed = actor.items.filter(i => i.type === "cyberware" && i.name === r.base && !i.getFlag(SCOPE, "reviewBench"));
    if (plainDoomed.length) await actor.deleteEmbeddedDocuments("Item", plainDoomed.map(i => i.id));
    const pk = game.packs.get(r.pack);
    const idx = pk ? await pk.getIndex() : null;
    const e = idx?.find(i => i.name === r.base && i.type === "cyberware");
    const doc = e ? await pk.getDocument(e._id) : null;
    if (!doc) { deliveryReport.push(`${pad(r.n)} ${r.base}: NO SOURCE in ${r.pack}`); continue; }
    const src = doc.toObject();
    delete src._id; delete src._stats; delete src.folder; delete src.ownership; delete src.effects;
    src._stats = { compendiumSource: doc.uuid };
    src.name = `${pad(r.n)} · ${r.base} · ${loadLabel(r)}`;
    src.sort = 100000 + r.n * 100;
    src.flags = { [SCOPE]: { reviewBench: { n: r.n, base: r.base, load: r.load, kind: "cyberweapon" } } };
    foundry.utils.setProperty(src, "system.equipped", true);
    const [made] = await actor.createEmbeddedDocuments("Item", [src]);
    const wsys = made._getWeaponSystem?.() ?? made.system?.CyberWorkType?.Weapon ?? {};
    const caliber = normalizeCaliber(String(wsys.ammoType ?? "").trim());
    if (!caliber || !modifierAppliesToCaliber(r.load, caliber)) { deliveryReport.push(`${pad(r.n)} ${made.name}: ${r.load} is not legal on "${caliber}" — no fuel item made`); continue; }
    const system = foundry.utils.mergeObject(
      { caliber, ammoType: caliber, quantity: STOCK, boxSize: 1, boxCost: 0 },
      ammoModifierSystemFields(r.load), { inplace: false });
    const [ammo] = await actor.createEmbeddedDocuments("Item", [{
      name: `${pad(r.n)} · ${caliber} ${loadLabel(r)}`, type: "ammo", sort: 100000 + r.n * 100 - 1, system,
      flags: { [SCOPE]: { reviewBench: { n: r.n, base: r.base, load: r.load, kind: "ammo" } } },
    }]);
    const capacity = Math.max(1, Math.floor(Number(wsys.shots) || 1));
    await made.update({ "system.CyberWorkType.Weapon.ammoItemId": ammo.id, "system.CyberWorkType.Weapon.shotsLeft": capacity });
    const fresh = actor.items.get(made.id);
    const after = fresh?._getWeaponSystem?.() ?? {};
    deliveryReport.push(`${pad(r.n)} ${fresh?.name} · CYBERWEAPON · attackType=${after.attackType} · fuel=${after.ammoType} · skill=${after.attackSkill}`
      + ` · ladder=${JSON.stringify(fresh?.system?.overTime?.[0]?.ladder ?? null)} · width=${fresh?.system?.flameWidthM}m · linked=${after.ammoItemId === ammo.id} · shots=${after.shotsLeft}/${after.shots}`);
  }

  /* ── 5. SKILLS: the shooter must be able to HIT, or the whole walk-down draws misses ─────────── */
  const SKILLS = { Handgun: 10, Rifle: 10, Submachinegun: 10, "Heavy Weapons": 10 };
  const skillReport = [];
  for (const [name, level] of Object.entries(SKILLS)) {
    const s = actor.itemTypes.skill.find(x => x.name === name);
    if (!s) { skillReport.push(`${name}: MISSING`); continue; }
    if (Number(s.system?.level) !== level) await s.update({ "system.level": level });
    skillReport.push(`${name}=${actor.itemTypes.skill.find(x => x.name === name).system.level}`);
  }

  /* ── 6. THE RANGE ────────────────────────────────────────────────────────────────────────────
   * Three targets two squares out and one square apart: 10.0–11.2 m on a 5 m grid, which is inside
   * the CLOSE band of every gun on the bench (the pistol's is the tightest at 50/4 = 12.5 m) and
   * outside the shot pattern's Short band (≤ 6 m), so buckshot throws its Medium 2 m / 3d6 pattern.
   */
  // The flesh target sits dead ahead — it is the one most shots want, and putting the SHORTEST name on
  // the shooter's own row is what keeps the two nameplates from running into each other at this spacing.
  const LAYOUT = {
    "Review · Target (Cyberlimb)":  { x: 1400, y:  900 },
    "Review · Target":              { x: 1400, y: 1000 },
    "Review · Target (Vehicle)":    { x: 1400, y: 1100 },
    "Review · Shooter":             { x: 1200, y: 1000 },
  };
  // ⭐ THE BENCH HAS ITS OWN SCENE, and this block assumed the world's active one. The four figures
  // stand on "Review · Dark Range"; the rig's active scene is the default map. Reading
  // `game.scenes.active` therefore found NO token at all, so the layout below moved nothing and the
  // damage zeroing under it — the half the standing reset-test-actors rule depends on — silently did
  // nothing, while the report printed "NO TOKEN" ×4 and an empty "damage zeroed on:" line. Same
  // mechanism as the one recorded for the b1-seam-payload restore (VACUOUS-LEG-AUDIT F4).
  //
  // Resolving by "the scene the shooter stands on" is NOT enough here: the shooter also has a figure
  // on "Review · Cover System", which carries only two of the four names, and `find` would take
  // whichever scene comes first in the collection. Score every scene by how many of the four LAYOUT
  // figures it actually holds and take the best — that is the bench by definition, whatever it is
  // called and whatever order the collection is in.
  const benchRanking = game.scenes.contents
    .map(sc => ({ sc, n: Object.keys(LAYOUT).filter(nm => sc.tokens.some(t => t.name === nm)).length }))
    .sort((a, b) => b.n - a.n);
  const scene = (benchRanking[0]?.n > 0 ? benchRanking[0].sc : null) ?? game.scenes.active;
  const ALWAYS = CONST.TOKEN_DISPLAY_MODES.ALWAYS;
  const tokenUpdates = [], rangeReport = [];
  for (const [name, pos] of Object.entries(LAYOUT)) {
    const t = scene.tokens.find(x => x.name === name);
    if (!t) { rangeReport.push(`${name}: NO TOKEN`); continue; }
    tokenUpdates.push({ _id: t.id, x: pos.x, y: pos.y, displayName: ALWAYS, displayBars: ALWAYS });
  }
  if (tokenUpdates.length) await scene.updateEmbeddedDocuments("Token", tokenUpdates);

  // Damage zeroed on every target, on the TOKEN's actor (two of the three are unlinked, so that is
  // where their state really lives) and on the world actor behind it.
  const zeroed = [];
  for (const name of ["Review · Target", "Review · Target (Cyberlimb)", "Review · Target (Vehicle)"]) {
    const t = scene.tokens.find(x => x.name === name);
    if (!t) continue;
    for (const a of new Set([t.actor, game.actors.get(t.actorId)].filter(Boolean))) {
      const sys = a.system ?? {};
      const upd = {};
      if (sys.damage !== undefined) upd["system.damage"] = 0;
      if (sys.sdp?.sum) {
        upd["system.sdp.current"] = foundry.utils.deepClone(sys.sdp.sum);
        upd["system.sdp.touched"] = Object.fromEntries(Object.keys(sys.sdp.sum).map(k => [k, false]));
      }
      if (sys.sdp?.max !== undefined) upd["system.sdp.value"] = sys.sdp.max;
      if (Object.keys(upd).length) await a.update(upd);
      zeroed.push(`${a.name}${a.isToken ? " (token)" : ""}`);
    }
  }

  // Distances, measured after the move, so the CLOSE-band claim above is a reading and not a plan.
  // The settle is not decoration: on the FIRST run of a session this read raced the move and printed
  // the tokens' old separation, which is exactly the kind of number a reader would have trusted.
  await new Promise(r => setTimeout(r, 500));
  const gridSize = scene.grid?.size ?? 100, gridDist = scene.grid?.distance ?? 1;
  const sh = scene.tokens.find(x => x.name === "Review · Shooter");
  for (const name of ["Review · Target", "Review · Target (Cyberlimb)", "Review · Target (Vehicle)"]) {
    const t = scene.tokens.find(x => x.name === name);
    if (!t || !sh) continue;
    const d = Math.hypot((t.x - sh.x), (t.y - sh.y)) / gridSize * gridDist;
    rangeReport.push(`${name}: ${d.toFixed(1)} m · spread band ${d <= 6 ? "Short" : d <= 25 ? "Medium" : "Long"} · label ${t.displayName === ALWAYS ? "ALWAYS" : t.displayName}`);
  }

  /* ── 6b. THE LONG FIGURE — ⭐ ADDED 2026-08-25 for the ARRIVAL CHOKE's bench parity ───────────
   * The three figures above stand at ~10 m, which is deliberate (inside every bench gun's Close band)
   * and is exactly where the fan's arrival clamp does NOT bind: at two squares the class cone's own
   * offset is under the cap, so the bench could fire buckshot all morning and never show the choked
   * group (SHELL_CHOKE, docs/FX-RAIL.md §3.2c). A shipped look the bench cannot reach fails the
   * review-shooter parity rule, so ONE more figure stands out at range where the clamp is what
   * answers. It is a SECOND TOKEN of the flesh target's own actor — no new actor, no new state to
   * reset, and the damage zeroing above already reaches it through that actor.
   *
   * The distance is FITTED to the scene rather than stated: the largest whole number of squares from
   * eight down to four whose x still leaves a square of margin inside the scene's own rectangle. The
   * achieved distance and band are reported, so the claim is a reading.
   */
  let longReport = "Review · Target (Long): NOT PLACED";
  try {
    const flesh = scene.tokens.find(x => x.name === "Review · Target");
    const shooterTok = scene.tokens.find(x => x.name === "Review · Shooter");
    if (flesh && shooterTok) {
      const gsz = scene.grid?.size ?? 100;
      const rect = scene.dimensions?.sceneRect ?? { x: 0, y: 0, width: Number.MAX_SAFE_INTEGER, height: 0 };
      const maxX = (rect.x ?? 0) + (rect.width ?? Number.MAX_SAFE_INTEGER) - 2 * gsz;
      let squares = 0;
      for (let s = 8; s >= 4; s--) { if (shooterTok.x + s * gsz <= maxX) { squares = s; break; } }
      if (squares > 0) {
        const at = { x: shooterTok.x + squares * gsz, y: shooterTok.y };
        const existing = scene.tokens.find(x => x.name === "Review · Target (Long)");
        if (existing) await existing.update({ x: at.x, y: at.y, displayName: ALWAYS, displayBars: ALWAYS });
        else {
          const src = flesh.toObject();
          delete src._id;
          await scene.createEmbeddedDocuments("Token", [{ ...src, name: "Review · Target (Long)",
            x: at.x, y: at.y, displayName: ALWAYS, displayBars: ALWAYS }]);
        }
        const gd = scene.grid?.distance ?? 1;
        const dM = squares * gd;
        longReport = `Review · Target (Long): ${dM.toFixed(1)} m · spread band ${dM <= 6 ? "Short" : dM <= 25 ? "Medium" : "Long"} · the arrival choke BINDS here (it does not at ~10 m)`;
      } else longReport = "Review · Target (Long): NOT PLACED — the scene is too narrow for a four-square shot";
    }
  } catch (e) { longReport = `Review · Target (Long): ERR ${e.message}`; }
  rangeReport.push(longReport);

  /* ── 7. ⏪ THE HIT-SPRAY SWITCH IS GONE (element and setting both removed 2026-08-28). The bench
   * used to arm it here so the element showed without the reviewer touching settings; there is
   * nothing left to arm. ───────────────────────────────────────────────────────────────────────── */
  const gore = null;
  // ⏪ the pattern switch retired 2026-08-29 (settings-trim): the lane is unconditional, so the
  //    bench reports the fixed answer rather than reading a key that no longer exists.
  const spreadOn = true;

  /* ── 7b. THE ACTIVATED INITIATIVE BOOST (Review·Shooter parity for the movement echo trail) ─────
   * The trail element (module/fx/afterimage.js) is reachable only from a figure carrying an
   * Activatable Characteristic-initiative implant, so the bench carries one. IMPORTED FROM THE BASE
   * PACK rather than hand-built: the read-time timer overlay (mech/speedware.js) keys on the pack
   * entry's own EffectMode + Checks.Initiative, and a hand-built stand-in would prove the wrong
   * thing. Idempotent: present-and-switched-off is the resting state, so a re-run neither stacks a
   * second copy nor leaves the previous run's activation running. */
  let speedware = null;
  try {
    const pack = game.packs.get("cyberpunk2020.neuralware");
    const idx = pack ? await pack.getIndex() : null;
    const entry = idx?.find(e => /sandevistan/i.test(e.name)) ?? null;
    const existing = actor.itemTypes.cyberware.filter(i => entry && i.name === entry.name);
    if (existing.length > 1) await actor.deleteEmbeddedDocuments("Item", existing.slice(1).map(i => i.id));
    let own = existing[0] ?? null;
    if (!own && entry) {
      const src = (await pack.getDocument(entry._id)).toObject();
      delete src._id;
      [own] = await actor.createEmbeddedDocuments("Item", [src]);
    }
    if (own?.system?.EffectActive === true) await own.update({ "system.EffectActive": false });
    speedware = own
      ? `${own.name} · mode ${own.system?.EffectMode} · +${own.system?.CyberWorkType?.Checks?.Initiative} init · switched ${own.system?.EffectActive ? "ON" : "off"}`
      : "NOT FOUND in cyberpunk2020.neuralware";
  } catch (e) { speedware = `ERR ${e.message}`; }

  /* ── 8. VERIFY, by reading the documents back ────────────────────────────────────────────────── */
  const order = actor.itemTypes.weapon.map(w => w.name);
  const unloaded = actor.itemTypes.weapon
    .filter(w => w.getFlag(SCOPE, "reviewBench"))
    .filter(w => !w.system.ammoItemId || !actor.items.get(w.system.ammoItemId)
             || Number(w.system.shotsLeft) !== Number(w.system.shots))
    .map(w => w.name);

  return {
    actor: actor.name, built, deleted, sourceFrom, skillReport, rangeReport, zeroed, deliveryReport,
    gore, spreadOn, hasLoadedPair, order, unloaded, speedware,
    counts: { weapons: actor.itemTypes.weapon.length, ammo: actor.itemTypes.ammo.length },
    sceneName: scene.name,
  };
}, { SHOOTER, STOCK });

if (result.error) {
  console.log(`FAILED: ${result.error}`);
} else {
  const cell = (v, n) => String(v).padEnd(n).slice(0, n);
  console.log(`\n=== Morning review bench on "${result.actor}" · scene "${result.sceneName}" ===`);
  console.log(`deleted ${result.deleted.length} superseded item(s) · built ${result.built.length} gun(s) + ${result.built.length} magazine(s)`);
  console.log(`sources: ${Object.entries(result.sourceFrom).map(([k, v]) => `${k} ← ${v}`).join(" · ")}`);
  console.log(`\n ##  weapon                                          load          caliber  class     mag     rof  mode          spread     rounds`);
  for (const b of result.built) {
    console.log(` ${cell(String(b.n).padStart(2, "0"), 3)} ${cell(b.name, 46)} ${cell(b.load, 13)} ${cell(b.caliber, 8)} ${cell(b.cls, 9)} ${cell(b.shots, 7)} ${cell(b.rof, 4)} ${cell(b.attackType, 13)} ${cell(b.spread, 10)} ${b.qty}${b.linked ? "" : "  ⛔ NOT LINKED"}`);
  }
  console.log(`\n every gun loaded + full: ${result.unloaded.length === 0 ? "YES" : `NO — ${result.unloaded.join(", ")}`}`);
  console.log(` fork-only loadedAmmoId/loadedAmmo pair present in this system's weapon schema: ${result.hasLoadedPair ? "yes (written)" : "NO (skipped — ammoItemId is the loaded link here)"}`);
  console.log(` sheet order (Combat tab reads this top-to-bottom):`);
  for (const n of result.order) console.log(`   ${n}`);
  console.log(`
 delivery rows (thrown / launched — the p.108 blast entry):`);
  for (const d of result.deliveryReport) console.log(`   ${d}`);
  console.log(`\n skills: ${result.skillReport.join(" · ")}`);
  console.log(` range:`);
  for (const r of result.rangeReport) console.log(`   ${r}`);
  console.log(` damage zeroed on: ${[...new Set(result.zeroed)].join(", ")}`);
  console.log(` gore setting: ${result.gore} · shotgun spread pattern: ${result.spreadOn}`);
  console.log(` activated initiative boost: ${result.speedware}`);
  console.log(` items on sheet now: ${result.counts.weapons} weapon(s) / ${result.counts.ammo} ammo`);
}
console.log(`\npage errors: ${errors.length}${errors.length ? ` — ${errors.slice(0, 3).join(" | ")}` : ""}`);
await browser.close();
process.exit(result.error ? 1 : 0);

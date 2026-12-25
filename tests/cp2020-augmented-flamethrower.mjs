/** The flamethrower's own rules, Phase 1 (combat/flame.js; user rulings 2026-10-31):
 *  §0 the data — the base F-253 and cyberlimb flamer arrive with their printed ladders and widths through the
 *     corrections layer (imported from the REAL packs); the registry's fuel family is closed to bullet loads and
 *     the box is a reload.
 *  §1 the seam — a flame weapon's shot carries the flame profile whatever its fuel item says (an AP-flagged fuel
 *     item changes nothing); a pistol's AP load still reaches its payload (negative).
 *  §2 the splash's armour rule — soft ≤15 counts for nothing (named in the breakdown), soft 16+ and hard protect,
 *     no armour means none; the same hit without the flame flag keeps the soft 14 (negative).
 *  §3 the splash's wear — every soft layer loses 2, hard layers none, twice is 4.
 *  §4 the live shot — the window opens as a fire hit with the flame flag; Apply seeds the weapon's ladder as a
 *     burning marker; the tick burns the rungs in order and expires.
 *  §5 ignition — a flame row ignites a figure whose armour stopped the splash; an incendiary round does not.
 *  §6 the setting — "through armour": a burning turn a hard layer holds entirely burns nothing; "bypass" burns.
 *  §7 the Dragon's two areas — one die to each, the base's own faces; no split for one area.
 *  Red-first; wording names mechanisms. Run: node tests/cp2020-augmented-flamethrower.mjs */
import { chromium } from "@playwright/test";
const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";
async function joinAs(p, match, passwords) {
  await p.goto(BASE + "/join", { waitUntil: "domcontentloaded" });
  const s = p.locator('select[name="userid"]'); await s.waitFor({ state: "visible", timeout: 30000 });
  const us = await s.locator("option").evaluateAll(o => o.map(x => ({ v: x.value, l: (x.textContent || "").trim() })).filter(x => x.v));
  const u = us.find(x => match.test(x.l)); if (!u) throw new Error("no user " + match);
  for (const pw of passwords) {
    await s.selectOption(u.v); await p.locator('input[name="password"]').fill(pw);
    await Promise.all([p.waitForNavigation({ url: /\/game/, timeout: 20000 }).catch(() => {}), p.locator('button[name="join"]').click()]);
    try { await p.waitForFunction(() => window.game?.ready === true, undefined, { timeout: 20000 }); return u.l; }
    catch { await p.goto(BASE + "/join", { waitUntil: "domcontentloaded" }).catch(() => {}); await s.waitFor({ state: "visible" }).catch(() => {}); }
  }
  throw new Error("could not join " + u.l);
}

const b = await chromium.launch({ headless: true });
const gm = await (await b.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
const errors = [];
gm.on("pageerror", e => errors.push("pageerror: " + e.message));
gm.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
await joinAs(gm, /gamemaster/i, [PW]);

const r = await gm.evaluate(async () => {
  const out = { checks: [], notes: {} };
  const add = (name, ok, detail = "") => out.checks.push({ name, ok: !!ok, detail: String(detail) });
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));
  const SCOPE = "cp2020-augmented";
  const waitFor = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch (_e) { /* retry */ } await sleep(120); } return null; };
  const windows = () => [...foundry.applications.instances.values()].filter(a => a.constructor.name === "DamageDialog");
  const closeWindows = async () => { for (const a of windows()) { try { await a.close({ animate: false }); } catch (_e) { /* gone */ } } };
  const M = "/modules/cp2020-augmented/module";
  let F, S, D, L, SR;
  try {
    F = await import(`${M}/combat/flame.js`);
    S = await import(`${M}/seam-shim.js`);
    D = await import(`${M}/combat/DamageApplicator.js`);
    L = await import(`${M}/lookups.js`);
    SR = await import(`${M}/combat/save-rolls.js`);
  } catch (e) { add("§0 modules are served", false, e.message); return out; }
  add("§0 modules are served", true);

  // ── fixtures ──────────────────────────────────────────────────────────────────────────────────
  const settingWas = game.settings.get(SCOPE, "flameBurnArmor");
  await game.settings.set(SCOPE, "flameBurnArmor", "bypass");
  // The base rules a natural 1 a miss while its fumble table is on (`_maybeApplyRangedFumble`, base item.js): one live
  // shot in ten then opens no window, and §4/§8 read as a product failure. Stood down for the run, restored in finally.
  const fumbleTableWas = game.settings.get("cyberpunk2020", "fumbleTableEnabled");
  await game.settings.set("cyberpunk2020", "fumbleTableEnabled", false);
  out.notes.fumbleTableWas = fumbleTableWas;
  for (const c of game.combats.filter(c => c.combatants.some(x => x.name?.startsWith("__PW__FL")))) await c.delete().catch(() => {});
  const scene = canvas.scene;
  for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__FL"))) await t.delete().catch(() => {});
  for (const a of game.actors.filter(a => a.name.startsWith("__PW__FL"))) await a.delete().catch(() => {});
  await closeWindows();
  const shooter = await Actor.create({ name: "__PW__FL Shooter", type: "character" });
  await shooter.update({ "system.stats.ref.base": 8, "system.stats.bt.base": 5 });
  const armored = async (name, sp, type) => {
    const a = await Actor.create({ name, type: "npc" });
    await a.update({ "system.stats.bt.base": 5 });
    if (sp > 0) await a.createEmbeddedDocuments("Item", [{ name: `${name} layer`, type: "armor", system: { equipped: true, armorType: type, coverage: { Torso: { stoppingPower: sp }, Head: { stoppingPower: sp }, lArm: { stoppingPower: sp }, rArm: { stoppingPower: sp }, lLeg: { stoppingPower: sp }, rLeg: { stoppingPower: sp } } } }]);
    return a;
  };
  const tSoft14 = await armored("__PW__FL Soft14", 14, "soft");
  const tSoft18 = await armored("__PW__FL Soft18", 18, "soft");
  const tHard20 = await armored("__PW__FL Hard20", 20, "hard");
  const tBare   = await armored("__PW__FL Bare", 0, "");
  const actors = [shooter, tSoft14, tSoft18, tHard20, tBare];
  const gs = scene.grid.size, sx = scene.dimensions.sceneX, sy = scene.dimensions.sceneY;
  const toks = await scene.createEmbeddedDocuments("Token", actors.map((a, i) => ({ name: a.name, actorId: a.id, actorLink: true, x: sx + (6 + i) * gs, y: sy + 10 * gs })));
  const tokOf = (a) => toks.find(t => t.actorId === a.id);
  await sleep(400);

  // the two base flamethrowers from the REAL packs (so the corrections chain fires) + a hand-made Dragon
  const importOn = async (actor, uuid, extra = {}) => {
    const doc = await fromUuid(uuid);
    if (!doc) return null;
    const data = game.items.fromCompendium(doc, { clearFolder: true });
    foundry.utils.mergeObject(data, extra);
    const [made] = await actor.createEmbeddedDocuments("Item", [data]);
    return made;
  };
  const f253 = await importOn(shooter, "Compendium.cyberpunk2020.heavy.Item.t2CCJlFUiZx6Qumd", { system: { equipped: true } });
  const cyber = await importOn(shooter, "Compendium.cyberpunk2020.cyberweapons.Item.WPWyNQZmHHX9PjI9", { system: { equipped: true } });
  const [pistol] = await shooter.createEmbeddedDocuments("Item", [{ name: "__PW__FL Pistol", type: "weapon", system: { weaponType: "Pistol", attackType: "SemiAuto", damage: "2d6", range: 50, shots: 10, shotsLeft: 10, rof: 1, ammoType: "9mm", attackSkill: "Handgun" } }]);
  out.notes.f253 = f253 ? { attackType: f253.system.attackType, ammoType: f253.system.ammoType, overTime: f253.system.overTime, width: f253.system.flameWidthM } : null;
  out.notes.cyber = cyber ? { attackType: cyber.system?.CyberWorkType?.Weapon?.attackType, ammoType: cyber.system?.CyberWorkType?.Weapon?.ammoType, overTime: cyber.system?.overTime, width: cyber.system?.flameWidthM } : null;

  const tickFor = async (actor) => {
    const combat = await Combat.create({ scene: scene.id, active: true });
    await combat.createEmbeddedDocuments("Combatant", [
      { tokenId: tokOf(actor).id, actorId: actor.id, sceneId: scene.id, initiative: 20 },
      { tokenId: tokOf(shooter).id, actorId: shooter.id, sceneId: scene.id, initiative: 10 },
    ]);
    await combat.startCombat(); await sleep(300);
    await combat.nextTurn(); await sleep(300);
    await combat.nextTurn(); await sleep(900);   // round 2, the figure's turn → the over-time pass runs for it
    await combat.delete().catch(() => {});
    await sleep(300);
  };
  const marker = (a) => { const raw = a.getFlag(SCOPE, "fireDotState"); return Array.isArray(raw) ? raw : (raw ? [raw] : []); };
  const torsoSP = (a) => Number(a.items.find(i => i.type === "armor")?.system?.coverage?.Torso?.stoppingPower) || 0;

  try {
    // ── §0 data + registry ────────────────────────────────────────────────────────────────────────
    {
      add("§0 F-253 from the base pack: attack type Flamethrow, fuel Napalm, ladder 1d10 → 1d6, width 2 (corrections fired)",
        !!f253 && f253.system.attackType === "Flamethrow" && f253.system.ammoType === "Napalm" && JSON.stringify(f253.system.overTime?.[0]?.ladder) === JSON.stringify(["1d10", "1d6"]) && f253.system.overTime?.[0]?.type === "fire" && Number(f253.system.flameWidthM) === 2, JSON.stringify(out.notes.f253));
      add("§0 cyberlimb flamer from the base pack: fuel Napalm, ladder 1d6/2 × 2, width 1 (its weapon block is nested; the rows are not)",
        !!cyber && cyber.system?.CyberWorkType?.Weapon?.ammoType === "Napalm" && JSON.stringify(cyber.system?.overTime?.[0]?.ladder) === JSON.stringify(["1d6/2", "1d6/2"]) && Number(cyber.system?.flameWidthM) === 1 && F.isFlameWeapon(cyber), JSON.stringify(out.notes.cyber));
      const loads = L.modifiersForCaliber("Napalm").map(([id]) => id);
      add("§0 registry: the fuel family offers exactly one load, napalm — Standard and the bullet loads never reach it", JSON.stringify(loads) === JSON.stringify(["napalm"]) && !L.modifierAppliesToCaliber("ap", "Napalm") && !L.modifierAppliesToCaliber("standard", "Napalm") && L.caliberFamily("Napalm") === "flamethrower", JSON.stringify({ loads, fam: L.caliberFamily("Napalm") }));
      add("§0 registry (negative): a cartridge caliber keeps its loads", L.modifierAppliesToCaliber("ap", "9mm") && L.modifierAppliesToCaliber("standard", "9mm"), "");
      const box = L.getCaliberBox("Napalm");
      add("§0 registry: a fuel box is one F-253 reload — 10 shots for 50 eb (Core p.68 / Blackhand's p.45)", box.box === 10 && box.price === 50 && L.getAmmoBoxPrice("Napalm", "napalm") === 50, JSON.stringify(box));
    }
    // ── §1 the seam's profile ─────────────────────────────────────────────────────────────────────
    {
      const [fuel] = await shooter.createEmbeddedDocuments("Item", [{ name: "__PW__FL Fuel (old, AP-flagged)", type: "ammo", system: { caliber: "Napalm", modifier: "ap", quantity: 10, armorMultSoft: 0.5, armorMultHard: 0.5, penDamageMult: 0.5, dotEnabled: true, dotType: "acid", dotTurns: 3, dotDamageFormula: "1d6" } }]);
      const [ap9] = await shooter.createEmbeddedDocuments("Item", [{ name: "__PW__FL 9mm AP", type: "ammo", system: { caliber: "9mm", modifier: "ap", quantity: 10, armorMultSoft: 0.5, armorMultHard: 0.5, penDamageMult: 0.5 } }]);
      await f253.update({ "system.ammoItemId": fuel.id });
      await pistol.update({ "system.ammoItemId": ap9.id });
      const p = S.ammoEffectFields(shooter.items.get(f253.id));
      add("§1 seam: the F-253's payload is the flame profile — flame, napalm, width 2, one area, the weapon's ladder row", p.flame === true && p.modifier === "napalm" && p.flameWidthM === 2 && p.flameHitAreas === 1 && p.overTime?.[0]?.ladder?.[1] === "1d6" && p.caliber === "Napalm", JSON.stringify(p));
      add("§1 seam: the fuel item's AP and acid statements are dropped (an old AP-flagged fuel item changes nothing)", p.armorMultSoft === undefined && p.penDamageMult === undefined && p.dotEnabled === undefined && p.dotType === undefined, JSON.stringify(Object.keys(p)));
      const q = S.ammoEffectFields(shooter.items.get(pistol.id));
      add("§1 seam (negative): a pistol's AP load still reaches its payload, and it is no flame", q.armorMultSoft === 0.5 && q.flame === undefined && q.modifier === "ap", JSON.stringify({ s: q.armorMultSoft, f: q.flame, m: q.modifier }));
      const c = S.ammoEffectFields(shooter.items.get(cyber.id));
      add("§1 seam: the cyberlimb flamer's payload carries its own ladder, width 1 and its nested fuel name", c.flame === true && c.flameWidthM === 1 && c.overTime?.[0]?.ladder?.[0] === "1d6/2" && c.caliber === "Napalm", JSON.stringify(c));
      await f253.update({ "system.ammoItemId": "" });
    }
    // ── §2 the splash's armour rule (the pure resolver the window and the apply share) ─────────────
    {
      const hit = (target, flame) => D.resolveAreaDamagesSync({ target, areaDamages: { Torso: [{ damage: 10 }] }, ap: false, armorMode: "full", ablate: false, damageType: flame ? "fire" : "", flame })[0];
      const s14 = hit(tSoft14, true), s18 = hit(tSoft18, true), h20 = hit(tHard20, true), bare = hit(tBare, true), s14plain = hit(tSoft14, false);
      add("§2 soft 14 counts for nothing against flame: SP used 0, the hit penetrates, the layer named as set aside", s14.spUsed === 0 && s14.penetrates === true && s14.breakdown?.layers?.[0]?.ignored === true && s14.breakdown?.layers?.[0]?.sp === 14, JSON.stringify({ sp: s14.spUsed, pen: s14.penetrates, layers: s14.breakdown?.layers }));
      add("§2 soft 18 protects: SP used 18, the 10 is stopped", s18.spUsed === 18 && s18.penetrates === false && !s18.breakdown?.layers?.[0]?.ignored, JSON.stringify({ sp: s18.spUsed, pen: s18.penetrates }));
      add("§2 hard 20 protects normally", h20.spUsed === 20 && h20.penetrates === false, JSON.stringify({ sp: h20.spUsed, pen: h20.penetrates }));
      add("§2 no armour: nothing to set aside", bare.spUsed === 0 && bare.penetrates === true, JSON.stringify({ sp: bare.spUsed }));
      add("§2 (negative) the same hit without the flame flag keeps the soft 14", s14plain.spUsed === 14 && s14plain.penetrates === false, JSON.stringify({ sp: s14plain.spUsed }));
      add("§2 the combined SP a flame meets at a location: 0 for soft 14, 18 for soft 18, 20 for hard", D.flameArmorSP(tSoft14, "Torso") === 0 && D.flameArmorSP(tSoft18, "Torso") === 18 && D.flameArmorSP(tHard20, "Torso") === 20, "");
    }
    // ── §3 the splash's wear ───────────────────────────────────────────────────────────────────────
    {
      const n1 = await D.ablateFlameSoftLayers(tSoft14, "Torso");
      add("§3 wear: the soft layer loses 2 on the splash (14 → 12)", n1 === 1 && torsoSP(tSoft14) === 12, JSON.stringify({ n1, sp: torsoSP(tSoft14) }));
      const n2 = await D.ablateFlameSoftLayers(tHard20, "Torso");
      add("§3 wear (negative): a hard layer is left alone", n2 === 0 && torsoSP(tHard20) === 20, JSON.stringify({ n2, sp: torsoSP(tHard20) }));
      await D.ablateFlameSoftLayers(tSoft14, "Torso");
      add("§3 wear: a second splash takes 2 more (12 → 10)", torsoSP(tSoft14) === 10, torsoSP(tSoft14));
    }
    // ── §4 the live shot: window, apply, marker, tick ──────────────────────────────────────────────
    {
      canvas.tokens.get(tokOf(tBare).id).setTarget(true, { releaseOthers: true }); await sleep(150);
      const before = game.messages.size;
      await f253.__weaponRoll({ fireMode: "SemiAuto", range: "RangeClose", extraMod: 40, targetArea: "", cyberTerminus: "NoCyberlimb" }, [{ name: tokOf(tBare).name, id: tokOf(tBare).id }]);
      const win = await waitFor(() => windows()[0], 10000);
      await sleep(400);
      add("§4 the shot opens the apply window as a fire hit carrying the flame flag", !!win && win.payload?.flame === true && win._damageType === "fire" && (win.payload?.overTime?.[0]?.ladder?.length === 2), JSON.stringify({ w: !!win, flame: win?.payload?.flame, type: win?._damageType, ladder: win?.payload?.overTime?.[0]?.ladder }));
      const dmg0 = Number(tBare.system.damage) || 0;
      win?.element?.querySelector('button[data-action="applyDamage"]')?.click();
      // The marker, its status mirror and the receipt land one after another (three awaits in the apply): poll
      // for the last of them, the receipt, before reading the set.
      const receipt = await waitFor(() => game.messages.contents.slice(before).find(m => m.getFlag(SCOPE, "damageReceipt")), 10000);
      await waitFor(() => tBare.statuses.has("burning"), 4000);
      const seeded = marker(tBare);
      add("§4 Apply: the figure takes the splash and carries the weapon's ladder as a burning marker (1d10 then 1d6, flame)", (Number(tBare.system.damage) || 0) > dmg0 && seeded.length === 1 && seeded[0].flame === true && JSON.stringify(seeded[0].ladder) === JSON.stringify(["1d10", "1d6"]) && seeded[0].turnsLeft === 2 && tBare.statuses.has("burning"), JSON.stringify({ dmg: tBare.system.damage, m: seeded, burning: tBare.statuses.has("burning") }));
      add("§4 Apply: a receipt posts for the splash", !!receipt, !!receipt);
      const dmg1 = Number(tBare.system.damage) || 0;
      await tickFor(tBare);
      const m1 = marker(tBare);
      add("§4 tick 1: the first rung (1d10) burns and the marker carries the second (1d6)", (Number(tBare.system.damage) || 0) > dmg1 && m1.length === 1 && JSON.stringify(m1[0].ladder) === JSON.stringify(["1d6"]) && m1[0].turnsLeft === 1 && m1[0].formula === "1d6", JSON.stringify({ dmg: tBare.system.damage, m: m1 }));
      const dmg2 = Number(tBare.system.damage) || 0;
      const expiredBefore = game.messages.contents.filter(m => m.speaker?.actor === tBare.id && /burn.*(out|expired|over)|no longer burning/i.test(m.content ?? "")).length;
      await tickFor(tBare);
      add("§4 tick 2: the last rung burns, the marker expires, the burning status comes off", (Number(tBare.system.damage) || 0) > dmg2 && marker(tBare).length === 0 && !tBare.statuses.has("burning"), JSON.stringify({ dmg: tBare.system.damage, m: marker(tBare), burning: tBare.statuses.has("burning") }));
      void expiredBefore;
      await closeWindows();
    }
    // ── §5 ignition regardless of the splash's armour ─────────────────────────────────────────────
    {
      await SR.applyDotFromPayload(tHard20, "Torso", { flame: true, overTime: [{ type: "fire", turns: 2, formula: "1d10", flat: false, ladder: ["1d10", "1d6"] }] }, false, 5);
      const m = marker(tHard20);
      add("§5 a flame row ignites a figure whose armour stopped the splash (penetrated = false)", m.length === 1 && m[0].flame === true && m[0].ladder?.length === 2, JSON.stringify(m));
      await SR.applyDotFromPayload(tSoft18, "Torso", { dotEnabled: true, dotTurns: 2, dotType: "fire", dotDamageFormula: "1d6" }, false, 5);
      add("§5 (negative) an incendiary round that did not penetrate ignites nothing", marker(tSoft18).length === 0, JSON.stringify(marker(tSoft18)));
      await tHard20.unsetFlag(SCOPE, "fireDotState"); await tHard20.toggleStatusEffect("burning", { active: false }).catch(() => {});
    }
    // ── §6 the burning turns vs armour: the referee's setting ─────────────────────────────────────
    {
      await game.settings.set(SCOPE, "flameBurnArmor", "armor");
      await SR.applyFireDotState(tHard20, "Torso", 1, "1d6", false, { ladder: ["1d6"], flame: true });
      const dmgH = Number(tHard20.system.damage) || 0;
      const heldBefore = game.messages.contents.filter(m => /holds the whole/.test(m.flavor ?? "")).length;
      await tickFor(tHard20);
      add("§6 through armour: a burning turn the hard 20 holds entirely burns nothing, says so, and the marker still runs out", (Number(tHard20.system.damage) || 0) === dmgH && game.messages.contents.filter(m => /holds the whole/.test(m.flavor ?? "")).length === heldBefore + 1 && marker(tHard20).length === 0, JSON.stringify({ dmg: tHard20.system.damage, held: game.messages.contents.filter(m => /holds the whole/.test(m.flavor ?? "")).length - heldBefore, m: marker(tHard20) }));
      await game.settings.set(SCOPE, "flameBurnArmor", "bypass");
      await SR.applyFireDotState(tHard20, "Torso", 1, "1d6", false, { ladder: ["1d6"], flame: true });
      await tickFor(tHard20);
      add("§6 bypass (default): the same burning turn burns through the hard 20", (Number(tHard20.system.damage) || 0) > dmgH && marker(tHard20).length === 0, JSON.stringify({ dmg: tHard20.system.damage }));
    }
    // ── §7 the Dragon's two areas ─────────────────────────────────────────────────────────────────
    {
      const anchor = (faces, total) => `<a class="inline-roll damage" data-roll="${encodeURIComponent(JSON.stringify({ formula: "2d6", terms: [{ results: faces.map(f => ({ result: f })) }] }))}">${total}</a>`;
      const two = await F.splitFlameHitAreas({ Torso: [{ damage: 7, damageHtml: anchor([3, 4], 7) }] }, 2, tBare);
      const rows = Object.entries(two).flatMap(([loc, hs]) => hs.map(h => ({ loc, d: h.damage })));
      add("§7 two areas: the base's two faces go one to each location, the first keeping the base's location", rows.length === 2 && rows[0].loc === "Torso" && rows[0].d === 3 && rows[1].d === 4, JSON.stringify(rows));
      const blind = await F.splitFlameHitAreas({ Torso: [{ damage: 7 }] }, 2, tBare);
      const rowsB = Object.entries(blind).flatMap(([loc, hs]) => hs.map(h => h.damage)).sort();
      add("§7 two areas with no faces to read: split evenly, larger share first", JSON.stringify(rowsB) === JSON.stringify([3, 4]), JSON.stringify(blind));
      const one = await F.splitFlameHitAreas({ Torso: [{ damage: 7 }] }, 1, tBare);
      add("§7 (negative) one area: the map comes back untouched", one?.Torso?.[0]?.damage === 7 && Object.keys(one).length === 1, JSON.stringify(one));
    }
    // ── §8 the cyberlimb flamer fires LIVE (2026-11-01): the Weapon work-block down the base's own fire path ───
    {
      if (!cyber) add("§8 the cyberlimb flamer imported from the base pack", false, "no item");
      else {
        const target = tSoft18;   // soft 18 protects against flame (>15): the splash is reduced, the burn still seeds
        canvas.tokens.get(tokOf(target).id).setTarget(true, { releaseOthers: true }); await sleep(150);
        const shots0 = Number(shooter.items.get(cyber.id)?._getWeaponSystem?.()?.shotsLeft);
        const before = game.messages.size;
        await cyber.__weaponRoll({ fireMode: "SemiAuto", range: "RangeClose", extraMod: 40, targetArea: "", cyberTerminus: "NoCyberlimb" }, [{ name: tokOf(target).name, id: tokOf(target).id }]);
        const win = await waitFor(() => windows()[0], 10000);
        await sleep(400);
        const p = win?.payload;
        add("§8 a cyberlimb flamer's shot opens the apply window as a fire hit: flame flag, 1 m width, the 1d6/2 × 2 ladder, the corrected fuel caliber — the work-block's own weapon through the seam",
          !!win && p?.flame === true && win._damageType === "fire" && Number(p?.flameWidthM) === 1 && JSON.stringify(p?.overTime?.[0]?.ladder) === JSON.stringify(["1d6/2", "1d6/2"]) && p?.caliber === "Napalm",
          JSON.stringify({ w: !!win, flame: p?.flame, type: win?._damageType, width: p?.flameWidthM, ladder: p?.overTime?.[0]?.ladder, caliber: p?.caliber }));
        const shots1 = Number(shooter.items.get(cyber.id)?._getWeaponSystem?.()?.shotsLeft);
        add("§8 the shot spends one round from the work-block's own magazine", shots0 - shots1 === 1, `${shots0} → ${shots1}`);
        win?.element?.querySelector('button[data-action="applyDamage"]')?.click();
        await waitFor(() => game.messages.contents.slice(before).find(m => m.getFlag(SCOPE, "damageReceipt")), 10000);
        await waitFor(() => target.statuses.has("burning"), 4000);
        const seeded = marker(target);
        add("§8 Apply seeds the cyber flamer's own ladder as the burning marker (two turns of 1d6/2)",
          seeded.length === 1 && seeded[0].flame === true && JSON.stringify(seeded[0].ladder) === JSON.stringify(["1d6/2", "1d6/2"]) && seeded[0].turnsLeft === 2 && target.statuses.has("burning"),
          JSON.stringify({ m: seeded, burning: target.statuses.has("burning") }));
        await closeWindows();
      }
    }
  } catch (e) {
    add("§x run completed without a thrown error", false, e?.stack ?? e?.message ?? String(e));
  } finally {
    await closeWindows();
    await game.settings.set(SCOPE, "flameBurnArmor", settingWas ?? "bypass").catch(() => {});
    await game.settings.set("cyberpunk2020", "fumbleTableEnabled", fumbleTableWas).catch(() => {});
    for (const c of game.combats.filter(c => c.combatants.some(x => x.name?.startsWith("__PW__FL")))) await c.delete().catch(() => {});
    await sleep(400);
    for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__FL"))) await t.delete().catch(() => {});
    await sleep(300);
    const ids = new Set(actors.map(a => a.id));
    for (const m of game.messages.contents.filter(m => ids.has(m.speaker?.actor))) await m.delete().catch(() => {});
    for (const a of actors) await a.delete().catch(() => {});
  }
  return out;
});

let fail = 0;
for (const c of r.checks) { if (!c.ok) fail++; console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : "   -> " + c.detail}`); }
console.log("  notes:", JSON.stringify(r.notes ?? {}).slice(0, 600));
const errOk = errors.length === 0;
console.log(`  ${errOk ? "PASS" : "FAIL"}  z: 0 console errors${errOk ? "" : "   -> " + errors.slice(0, 4).join(" | ")}`);
if (!errOk) fail++;
console.log(`\nRESULT: ${fail ? "FAIL" : "ALL GREEN"}  ${r.checks.length + 1 - fail}/${r.checks.length + 1}`);
await b.close();
process.exit(fail ? 1 : 0);

/** The flamethrower's SWEEP, Phase 2 (combat/flame.js, spread-placement.js armFlameSweep, the pattern flow's plant and
 *  confirm; Core p.110; user rulings 2026-10-31):
 *  §1 the gesture — the sheet's fire control on an UNTARGETED flamethrower arms the two-click sweep (no window yet,
 *     nothing spent); the readout names the start, then quotes the strip; the second click opens the modifiers window
 *     with the range row pre-filled from the strip's centre; Esc cancels a shot that never happened.
 *  §2 the roll — the payload carries the sweep record, the flame profile and the weapon's own damage; the single-target
 *     window does NOT open; one region is planted FROM THE FIRST POINT, 2 m wide, 5 m long, the weapon's formula, the
 *     fuel's key, no rail fires; the resolution card names the three figures in the strip and not the bystander; one
 *     shot of fuel is spent.
 *  §3 the confirm — the bare figure takes the splash and carries the ladder as a burning marker; the soft-14 figure takes
 *     it too (soft ≤15 protects nothing) and its hit location's layer wears; the hard-20 figure is untouched by the
 *     splash (2d10 cannot beat SP 20) and STILL ignited; the bystander is untouched; the result card is the sweep's.
 *  §4 the miss — a forced miss moves BOTH points by the one drift the payload's own faces give (the grenade chart as
 *     printed, no clamping), keeping the strip's length and width; the card carries the scatter line; voided clean.
 *  §5 the Dragon — two body areas per figure caught: two numbered blocks under the figure's math line.
 *  §6 negatives — a TARGETED flamethrower keeps the single-target window (no gesture); an untargeted pistol arms nothing.
 *  §7 pure + geometry — the record parser, the miss test, the fuel key; the reach wall, the length cap, the min length,
 *     Esc — through the gesture itself, by value.
 *  Red-first; wording names mechanisms. Run: node tests/cp2020-augmented-flame-sweep.mjs */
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
  const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch (_e) { /* retry */ } await sleep(120); } return null; };
  const windows = () => [...foundry.applications.instances.values()].filter(a => a.constructor.name === "DamageDialog");
  const closeWindows = async () => { for (const a of windows()) { try { await a.close({ animate: false }); } catch (_e) { /* gone */ } } };
  const dialogs = () => [...Object.values(ui.windows ?? {}), ...foundry.applications.instances.values()].filter(w => w?.constructor?.name === "ModifiersDialog");
  const closeDialogs = async () => { for (const w of dialogs()) { try { await w.close({ animate: false }); } catch (_e) { /* gone */ } } };
  const rootOf = (dlg) => dlg?.element?.jquery ? dlg.element[0] : dlg?.element;
  const submit = (dlg) => { const root = rootOf(dlg); const form = root?.tagName === "FORM" ? root : root?.querySelector?.("form"); if (form?.requestSubmit) form.requestSubmit(); else form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); };
  const M = "/modules/cp2020-augmented/module";
  let F, P, H, G, SG, ST, FX;
  try {
    F = await import(`${M}/combat/flame.js`);
    P = await import(`${M}/combat/spread-placement.js`);
    H = await import(`${M}/combat/damage-hooks.js`);
    G = await import(`${M}/vehicle/vehicle-grid.js`);
    SG = await import(`${M}/combat/spread-geometry.js`);
    ST = await import(`${M}/combat/scatter-table.js`);
    FX = await import(`${M}/fx/effects.js`);
  } catch (e) { add("§0 modules are served", false, e.message); return out; }
  add("§0 modules are served", true);

  // ⭐ A RANGE OF ITS OWN (2026-12-24). The shared bench is the referee's scene — walls, and standing figures that moved
  // in with later units — and the 15 m × 8 m footprint §0 needs stopped existing on it (the 1.3.0-prep battery read
  // `11 token(s)` and returned at the guard). The sweep gets a bare 30 m × 15 m range at the bench's 0.5 m squares,
  // VIEWED never activated (the active scene stays the rig's), and deleted in the finally below.
  const scene = await Scene.create({ name: "__PW__FS Range", width: 3000, height: 1500, padding: 0.25, grid: { type: 1, size: 50, distance: 0.5, units: "m" }, tokenVision: false });
  await scene.view(); await sleep(1500);
  const gs = scene.grid.size, half = gs / 2;
  const mpx = (m) => G.metersToPixels(scene, m);
  const pxm = (px) => G.pixelsToMeters(scene, px);
  const zones = () => scene.regions.filter(rg => rg.flags?.[SCOPE]?.isSpreadZone);
  const origRU = CONFIG.Dice.randomUniform;
  // `face` is the FIRST d10 (the attack die); `rest` is the uniform every later die reads (0.5 → a 6). §4 hands it a
  // uniform that rolls a DRIFTING grenade-chart face, so the missed sweep actually moves (a 6 is "on target", 0 m).
  const pin = (face, rest = 0.5) => { const Q = [1 - (face - 0.5) / 10]; CONFIG.Dice.randomUniform = () => (Q.length ? Q.shift() : rest); };
  const driftFace = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find(f => ST.scatterDriftM(f, 5).distanceM > 0);
  const driftUniform = 1 - (driftFace - 0.5) / 10;
  const settingWas = game.settings.get(SCOPE, "flameBurnArmor");
  let hookId = null;
  const actors = [];
  // Targeting through the placeables (the keeper idiom): `User#updateTokenTargets` is gone on this core.
  const untargetAll = () => { for (const t of [...(game.user?.targets ?? [])]) t.setTarget(false, { releaseOthers: false }); };
  const targetOnly = (tokenId) => { untargetAll(); canvas.tokens.get(tokenId)?.setTarget(true, { releaseOthers: true }); };

  // ── fixtures ──────────────────────────────────────────────────────────────────────────────────
  for (const rg of zones()) await rg.delete().catch(() => {});
  for (const c of game.combats.filter(c => c.combatants.some(x => x.name?.startsWith("__PW__FS")))) await c.delete().catch(() => {});
  for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__FS"))) await t.delete().catch(() => {});
  for (const a of game.actors.filter(a => a.name.startsWith("__PW__FS"))) await a.delete().catch(() => {});
  await closeWindows(); await closeDialogs();
  await game.settings.set(SCOPE, "flameBurnArmor", "bypass");
  untargetAll();

  // ⚠ THE ANCHOR IS FOUND, NOT TYPED (2026-10-31): the plant pushes a strip's end out by half the width of WHATEVER
  // stands on it — any token on the shared bench scene, actor or not — so a typed anchor that happened to put a strip
  // end on some other suite's token read as a 6.5 m strip. The fixtures go where nothing else is: the footprint covers
  // the shooter, the line 6 m east of it (±3.5 m), the Dragon spot beside the shooter and the bystander 6 m WEST of it.
  const sr = canvas.dimensions.sceneRect;
  const footprintClear = (cx, cy) => {
    const fx0 = cx - mpx(7), fx1 = cx + mpx(8), fy0 = cy - mpx(4), fy1 = cy + mpx(4);
    if (fx0 < sr.x || fy0 < sr.y || fx1 > sr.x + sr.width || fy1 > sr.y + sr.height) return false;
    return !canvas.tokens.placeables.some(t => { const b = t.bounds; return b.x < fx1 && b.x + b.width > fx0 && b.y < fy1 && b.y + b.height > fy0; });
  };
  let shooterC = null;
  outer: for (let gy = 4; gy < 300 && !shooterC; gy += 2) for (let gx = 7; gx < 300; gx += 2) {
    const c = { x: sr.x + gx * gs + half, y: sr.y + gy * gs + half };
    if (c.x > sr.x + sr.width) break;
    if (footprintClear(c.x, c.y)) { shooterC = c; break outer; }
  }
  const sceneNote = `scene ${Math.round(sr.width / gs)}×${Math.round(sr.height / gs)} squares, ${canvas.tokens.placeables.length} token(s), ${pxm(gs)} m/square`;
  if (!shooterC) { add("§0 harness: a clear fixture footprint exists on the scene", false, `no clear 15 m × 8 m footprint — ${sceneNote}`); await scene.delete().catch(() => {}); return out; }
  add("§0 harness: a clear fixture footprint exists on the scene", true, `${JSON.stringify(shooterC)} — ${sceneNote}`);

  const shooter = await Actor.create({ name: "__PW__FS Shooter", type: "character" }); actors.push(shooter);
  await shooter.update({ "system.stats.ref.base": 8, "system.stats.bt.base": 5 });
  const armored = async (name, sp, type) => {
    const a = await Actor.create({ name, type: "npc" }); actors.push(a);
    await a.update({ "system.stats.bt.base": 5 });
    if (sp > 0) await a.createEmbeddedDocuments("Item", [{ name: `${name} layer`, type: "armor", system: { equipped: true, armorType: type, coverage: { Torso: { stoppingPower: sp }, Head: { stoppingPower: sp }, lArm: { stoppingPower: sp }, rArm: { stoppingPower: sp }, lLeg: { stoppingPower: sp }, rLeg: { stoppingPower: sp } } } }]);
    return a;
  };
  const tSoft14 = await armored("__PW__FS Soft14", 14, "soft");
  const tBare   = await armored("__PW__FS Bare", 0, "");
  const tHard20 = await armored("__PW__FS Hard20", 20, "hard");
  const tBy     = await armored("__PW__FS Bystander", 0, "");
  // The shooter; three figures in a north–south line 6 m east of it, 2 m apart; a bystander well clear of the strip.
  const lineX = shooterC.x + mpx(6);
  const place = (a, cx, cy) => ({ name: a.name, actorId: a.id, actorLink: true, x: cx - half, y: cy - half, width: 1, height: 1 });
  const toks = await scene.createEmbeddedDocuments("Token", [
    place(shooter, shooterC.x, shooterC.y),
    place(tSoft14, lineX, shooterC.y - mpx(2)),
    place(tBare, lineX, shooterC.y),
    place(tHard20, lineX, shooterC.y + mpx(2)),
    place(tBy, shooterC.x - mpx(6), shooterC.y),   // behind the shooter, well clear of the strip 6 m in front of it
  ]);
  const tokOf = (a) => toks.find(t => t.actorId === a.id);
  await sleep(700);
  const placeable = (a) => canvas.tokens.get(tokOf(a)?.id);
  add("§0 harness: every fixture figure is on the viewed scene", canvas.scene?.id === scene.id && [shooter, tSoft14, tBare, tHard20, tBy].every(a => !!placeable(a)));
  const shooterTok = placeable(shooter);
  const oC = { x: shooterTok.center.x, y: shooterTok.center.y };
  // The strip: a metre beyond the end figures' centres — clear of their squares, so the plant's overshoot rule adds
  // nothing here and the planted length is exactly the drawn 6 m (§4b is where the ends are clicked ON the figures).
  const A = { x: lineX, y: shooterC.y - mpx(3) }, B = { x: lineX, y: shooterC.y + mpx(3) };

  const importOn = async (actor, uuid, extra = {}) => {
    const doc = await fromUuid(uuid);
    if (!doc) return null;
    const data = game.items.fromCompendium(doc, { clearFolder: true });
    foundry.utils.mergeObject(data, extra);
    const [made] = await actor.createEmbeddedDocuments("Item", [data]);
    return made;
  };
  const f253 = await importOn(shooter, "Compendium.cyberpunk2020.heavy.Item.t2CCJlFUiZx6Qumd", { system: { equipped: true, shotsLeft: 10 } });
  if (!f253) { add("§0 the F-253 imports from the base pack", false, "fromUuid returned null"); await scene.delete().catch(() => {}); return out; }
  const [dragon] = await shooter.createEmbeddedDocuments("Item", [{ name: "__PW__FS Dragon", type: "weapon", system: {
    weaponType: "Heavy", attackType: "Flamethrow", damage: "2d6", range: 4, rof: 1, shots: 10, shotsLeft: 10, ammoType: "Napalm",
    flameWidthM: 1, flameHitAreas: 2, overTime: [{ type: "fire", turns: 1, formula: "1d6", flat: false, ladder: ["1d6"] }], attackSkill: "Heavy Weapons", equipped: true } }]);
  const [pistol] = await shooter.createEmbeddedDocuments("Item", [{ name: "__PW__FS Pistol", type: "weapon", system: { weaponType: "Pistol", attackType: "SemiAuto", damage: "2d6", range: 50, shots: 10, shotsLeft: 10, rof: 1, ammoType: "9mm", attackSkill: "Handgun" } }]);
  const f253Item = () => shooter.items.get(f253.id);
  const mag = () => Number(shooter.items.get(f253.id)?.system?.shotsLeft);
  const marker = (a) => { const raw = a.getFlag(SCOPE, "fireDotState"); return Array.isArray(raw) ? raw : (raw ? [raw] : []); };
  const sps = (a) => Object.values(a.items.find(i => i.type === "armor")?.system?.coverage ?? {}).map(c => Number(c.stoppingPower) || 0);
  const dmgOf = (a) => Number(a.system.damage) || 0;
  const resetFigures = async () => {
    for (const a of [tBare, tSoft14, tHard20, tBy]) {
      await a.update({ "system.damage": 0 });
      await a.unsetFlag(SCOPE, "fireDotState").catch(() => {});
      for (const e of a.effects.filter(e => e.statuses?.has("burning"))) await e.delete().catch(() => {});
    }
  };

  // world → client through the stage's own transform, so a synthetic pointer event lands on the world point meant
  const toClient = (wx, wy) => { const p = canvas.stage.worldTransform.apply(new PIXI.Point(wx, wy)); return { x: p.x, y: p.y }; };
  const moveTo = async (wx, wy) => { const c = toClient(wx, wy); window.dispatchEvent(new PointerEvent("pointermove", { clientX: c.x, clientY: c.y, bubbles: true })); await sleep(150); return c; };
  // dispatched ON THE BOARD: the aim listeners gate on the event's target being the game canvas (_isCanvasEvent)
  const clickAt = async (wx, wy) => { const c = await moveTo(wx, wy); canvas.app.view.dispatchEvent(new PointerEvent("pointerdown", { clientX: c.x, clientY: c.y, button: 0, bubbles: true })); await sleep(250); };
  const readout = () => document.querySelector(".cp-spread-preview-readout")?.textContent ?? "";
  const sheet = shooter.sheet;
  await sheet.render(true);
  await sleep(900);

  let fired = null;
  hookId = Hooks.on("cyberpunk2020.weaponFired", (p) => { if (p?.flameSweep && !fired) fired = p; });
  const refWas = shooter.system.stats?.ref?.base;

  try {
    // ── §1 the gesture, through the sheet's own fire control ───────────────────────────────────────
    let dlg = null, magBefore = mag();
    {
      const dlgBefore = dialogs().length;
      const gesture = sheet._cpOpenWeaponAttackDialog(f253Item());
      await sleep(400);
      add("§1 the fire control on an UNTARGETED flamethrower arms the sweep gesture and opens no window yet",
        P.spreadPreviewActive() === true && dialogs().length === dlgBefore && typeof gesture?.then === "function", JSON.stringify({ active: P.spreadPreviewActive(), dialogs: dialogs().length }));
      await moveTo(A.x, A.y);
      const r1 = readout();
      add("§1 before the first click the readout names the sweep's START and the weapon's width (2 m)", /start/i.test(r1) && /2m wide/.test(r1), r1);
      await clickAt(A.x, A.y);
      add("§1 the first click keeps the gesture live (the end is still to be placed) — still no window", P.spreadPreviewActive() === true && dialogs().length === dlgBefore);
      await moveTo(B.x, B.y);
      const r2 = readout();
      add("§1 after the first click the readout quotes the strip: 6 m long, 2 m wide, by value",
        r2 === game.i18n.format("CYBERPUNK.FlameSweepReadout", { length: 6, width: 2 }), r2);
      await clickAt(B.x, B.y);
      dlg = await gesture;
      await sleep(700);
      add("§1 the second click opens the ordinary modifiers window and the ghost is gone",
        dlg?.constructor?.name === "ModifiersDialog" && !!rootOf(dlg) && P.spreadPreviewActive() === false && !document.querySelector(".cp-spread-preview-readout"), dlg?.constructor?.name ?? String(dlg));
      const rangeSel = rootOf(dlg)?.querySelector?.('select[name="range"], [name="range"]');
      add("§1 the window's range row is pre-filled from the strip's CENTRE (6 m of a 50 m weapon → Close)", rangeSel?.value === "RangeClose", String(rangeSel?.value));
      add("§1 nothing is spent and nothing is planted at the moment of declaration", mag() === magBefore && zones().length === 0, `mag ${magBefore}→${mag()} zones ${zones().length}`);

      // Esc on a fresh gesture cancels a shot that never happened
      const g2 = sheet._cpOpenWeaponAttackDialog(f253Item());
      await sleep(300);
      await clickAt(A.x, A.y);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const cancelled = await g2;
      await sleep(200);
      add("§1 Esc after the first click cancels the shot: null, no window, nothing spent", cancelled === null && P.spreadPreviewActive() === false && dialogs().length === dlgBefore + 1 && mag() === magBefore, String(cancelled));
    }

    // ── §2 the roll commits, the strip is planted from the first point ────────────────────────────
    let zone = null, card = null;
    {
      await shooter.update({ "system.stats.ref.base": 10 });   // 9 + 10 clears the Close DC of 15 with the WA −2
      const winBefore = windows().length;
      const msgsBefore = new Set(game.messages.map(m => m.id));
      pin(9);
      submit(dlg);
      zone = await waitFor(() => zones()[0], 10000);
      CONFIG.Dice.randomUniform = origRU;
      card = await waitFor(() => game.messages.find(m => !msgsBefore.has(m.id) && /cp-confirm-spread-zone/.test(m.content)), 20000);
      await sleep(400);
      add("§2 the pinned shot LANDED, so what follows is the declared strip and not a scattered one",
        !!fired && fired.baseHit === true && fired.attackTotal >= fired.toHitDC, JSON.stringify({ total: fired?.attackTotal, dc: fired?.toHitDC, hit: fired?.baseHit }));
      add("§2 the payload carries the sweep record (both points, width 2), the flame profile and the weapon's own damage",
        !!fired && fired.flame === true && fired.weaponDamage === "2d10" && Math.abs(Number(fired.flameSweep?.ax) - A.x) < 0.5 && Math.abs(Number(fired.flameSweep?.ay) - A.y) < 0.5
          && Math.abs(Number(fired.flameSweep?.bx) - B.x) < 0.5 && Math.abs(Number(fired.flameSweep?.by) - B.y) < 0.5 && Number(fired.flameSweep?.widthM) === 2,
        JSON.stringify({ flame: fired?.flame, dmg: fired?.weaponDamage, rec: fired?.flameSweep }));
      add("§2 the picture is aimed at the strip's centre (the payload's point), not along the facing", Math.abs(Number(fired?.aimPoint?.x) - (A.x + B.x) / 2) < 0.5 && Math.abs(Number(fired?.aimPoint?.y) - (A.y + B.y) / 2) < 0.5, JSON.stringify(fired?.aimPoint));
      add("§2 the single-target window does NOT open for a sweep (negative)", windows().length === winBefore, `${winBefore}→${windows().length}`);
      const f = zone?.flags?.[SCOPE] ?? {};
      add("§2 ONE strip is planted: axis from the FIRST point, 2 m wide, 6 m long, the weapon's formula, the fuel's key, flame flags, no rail fires, not scattered",
        !!zone && zones().length === 1 && f.flameSweep === true && f.flame === true && f.flameHitAreas === 1 && Math.abs(f.axisX - A.x) < 0.5 && Math.abs(f.axisY - A.y) < 0.5
          && f.widthM === 2 && Math.abs(f.lengthM - 6) < 0.05 && f.dmgFormula === "2d10" && f.ammoKey === "napalm" && f.railFires === false && f.scattered === false && f.declaredAim === false,
        JSON.stringify({ n: zones().length, flameSweep: f.flameSweep, flame: f.flame, areas: f.flameHitAreas, axis: [f.axisX, f.axisY], A, w: f.widthM, l: f.lengthM, dmg: f.dmgFormula, key: f.ammoKey, rail: f.railFires, sc: f.scattered }));
      add("§2 the cover origin stays the SHOOTER (the jet comes from there), distinct from the strip's axis",
        Math.abs(f.originX - oC.x) < 0.5 && Math.abs(f.originY - oC.y) < 0.5 && Math.abs(f.originX - f.axisX) > mpx(5), JSON.stringify({ origin: [f.originX, f.originY], shooter: oC }));
      add("§2 the resolution card is the sweep's and names the three figures in the strip, not the bystander",
        !!card && /Flame Sweep/.test(card.content) && [tSoft14, tBare, tHard20].every(a => card.content.includes(a.name)) && !card.content.includes(tBy.name) && /6m/.test(card.content),
        card ? card.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300) : "no card");
      add("§2 one shot of fuel is spent by the roll", mag() === magBefore - 1, `${magBefore}→${mag()}`);
    }

    // ── §3 the confirm resolves the strip ──────────────────────────────────────────────────────────
    {
      const d0 = { bare: dmgOf(tBare), soft: dmgOf(tSoft14), hard: dmgOf(tHard20), by: dmgOf(tBy) };
      const msgsBefore = new Set(game.messages.map(m => m.id));
      await H._confirmSpreadZone(zone.id);
      await waitFor(() => zones().length === 0, 10000);
      const result = await waitFor(() => game.messages.find(m => !msgsBefore.has(m.id) && /Flame Sweep Resolved/.test(m.content)), 8000);
      await sleep(600);
      add("§3 the bare figure takes the splash and carries the weapon's ladder as a burning marker (1d10 → 1d6, flame)",
        dmgOf(tBare) > d0.bare && marker(tBare).length === 1 && marker(tBare)[0].flame === true && JSON.stringify(marker(tBare)[0].ladder) === JSON.stringify(["1d10", "1d6"]) && tBare.statuses.has("burning"),
        JSON.stringify({ dmg: dmgOf(tBare), m: marker(tBare), burning: tBare.statuses.has("burning") }));
      const softSP = sps(tSoft14), dropped = softSP.filter(v => v < 14);
      add("§3 the soft-14 figure: soft ≤15 protects nothing — the splash lands, and the hit location's layer wears (≥2) while the other five hold 14",
        dmgOf(tSoft14) > d0.soft && dropped.length === 1 && dropped[0] <= 12 && softSP.filter(v => v === 14).length === 5 && marker(tSoft14).length === 1,
        JSON.stringify({ dmg: dmgOf(tSoft14), sp: softSP, m: marker(tSoft14).length }));
      add("§3 the hard-20 figure: the splash is held (2d10 cannot beat SP 20), the armour untouched — and it is STILL ignited (p.110)",
        dmgOf(tHard20) === d0.hard && sps(tHard20).every(v => v === 20) && marker(tHard20).length === 1 && marker(tHard20)[0].flame === true && tHard20.statuses.has("burning"),
        JSON.stringify({ dmg: dmgOf(tHard20), sp: sps(tHard20), m: marker(tHard20), burning: tHard20.statuses.has("burning") }));
      add("§3 the bystander outside the strip is untouched (negative)", dmgOf(tBy) === d0.by && marker(tBy).length === 0 && !tBy.statuses.has("burning"));
      add("§3 the result card is the sweep's, with the three figures' rows", !!result && [tSoft14, tBare, tHard20].every(a => result.content.includes(a.name)) && !result.content.includes(tBy.name), result ? "" : "no result card");
      add("§3 the strip is gone once resolved", zones().length === 0, String(zones().length));
    }

    // ── §4 a miss scatters both points by one drift ────────────────────────────────────────────────
    {
      await resetFigures();
      await shooter.update({ "system.stats.ref.base": 8 });   // 2 + 8 − 2 against the Close DC of 15: a miss, not a fumble
      fired = null;
      const magB = mag();
      const gesture = sheet._cpOpenWeaponAttackDialog(f253Item());
      await sleep(400);
      await clickAt(A.x, A.y);
      await clickAt(B.x, B.y);
      const dlg4 = await gesture;
      await sleep(700);
      const msgsBefore = new Set(game.messages.map(m => m.id));
      pin(2, driftUniform);   // a miss, and every die after it — the chart's two faces included — a drifting face
      submit(dlg4);
      const zone4 = await waitFor(() => zones()[0], 10000);
      CONFIG.Dice.randomUniform = origRU;
      const card4 = await waitFor(() => game.messages.find(m => !msgsBefore.has(m.id) && /cp-confirm-spread-zone/.test(m.content)), 20000);
      await sleep(400);
      const sc = fired?.spreadScatter ?? null;
      add("§4 the pinned shot MISSED and the seam rolled the chart's two faces once, on the payload",
        !!fired && fired.baseHit === false && Number.isFinite(Number(sc?.dirFace)) && Number.isFinite(Number(sc?.distFace)), JSON.stringify({ hit: fired?.baseHit, total: fired?.attackTotal, dc: fired?.toHitDC, sc }));
      const f4 = zone4?.flags?.[SCOPE] ?? {};
      const cx = (A.x + B.x) / 2, cy = (A.y + B.y) / 2;
      const landed = ST.scatterLandedPoint({ aimedX: cx, aimedY: cy, pixelsPerMeter: mpx(1), dirFace: Number(sc?.dirFace), distFace: Number(sc?.distFace), sceneRect: null });
      // ⚠ A scattered end may land ON a figure's square (whole-metre drifts on a metre grid), and the plant then pushes that
      // end outward by half the figure's width (the overshoot rule, §4b): the start is checked within that allowance along
      // the axis, and the length may exceed 6 m by up to two half-widths — never less.
      const halfSqM = pxm(gs) / 2;
      const expA = { x: A.x + landed.x - cx, y: A.y + landed.y - cy };
      const startOff = Math.hypot(f4.axisX - expA.x, f4.axisY - expA.y);
      add("§4 BOTH points moved by the one drift the payload's faces give: the strip starts at A + drift (an end on a figure may be pushed out by half its width), keeps its 6 m × 2 m, is marked scattered, never clamped",
        !!zone4 && f4.scattered === true && startOff <= mpx(halfSqM) + 0.6 && f4.axisX <= expA.x + 0.6
          && f4.lengthM >= 6 - 0.05 && f4.lengthM <= 6 + 2 * halfSqM + 0.05 && f4.widthM === 2 && f4.scatterDriftM === landed.driftM && f4.scatterClamped === false,
        JSON.stringify({ axis: [f4.axisX, f4.axisY], expect: [A.x + landed.x - cx, A.y + landed.y - cy], drift: f4.scatterDriftM, landed: landed.driftM, l: f4.lengthM, w: f4.widthM, sc: f4.scattered }));
      add("§4 the card carries the roll line and the scatter line", !!card4 && /Attack/.test(card4.content) && /Scatter/.test(card4.content), card4 ? card4.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 200) : "no card");
      // The PICTURE follows the strip: the rail resolves its aim for this payload to the scattered centre — the same
      // landed point the plant moved the strip by (fx/effects.js declaredAimPointOf reads the sweep's faces, unclamped).
      const railAim = FX.declaredAimPointOf(fired, shooterTok);
      add("§4 the rail's aim for the missed sweep is the SCATTERED centre, not the aimed one (the picture follows the strip)",
        !!railAim && landed.driftM > 0 && Math.abs(railAim.x - landed.x) < 0.6 && Math.abs(railAim.y - landed.y) < 0.6,
        JSON.stringify({ railAim, landed: { x: landed.x, y: landed.y, driftM: landed.driftM }, aimed: { x: cx, y: cy } }));
      await H._clearSpreadZone(zone4.id, card4?.id ?? "");
      await waitFor(() => zones().length === 0, 8000);
      await sleep(300);
      add("§4 voiding the sweep removes the strip and damages nobody", zones().length === 0 && [tBare, tSoft14, tHard20, tBy].every(a => dmgOf(a) === 0 && marker(a).length === 0), String(zones().length));
      add("§4 a missed sweep still spent its shot of fuel", mag() === magB - 1, `${magB}→${mag()}`);
    }

    // ── §4b the ends clicked ON the figures: the overshoot rule at both ends ──────────────────────
    {
      await resetFigures();
      await shooter.update({ "system.stats.ref.base": 10 });
      fired = null;
      const topC = canvas.tokens.get(tokOf(tSoft14).id).center, botC = canvas.tokens.get(tokOf(tHard20).id).center;
      const halfSqM = pxm(gs) / 2;
      const gesture = sheet._cpOpenWeaponAttackDialog(f253Item());
      await sleep(400);
      await clickAt(topC.x, topC.y);     // the start ON the top figure's centre
      await clickAt(botC.x, botC.y);     // the end ON the bottom figure's centre: 4 m drawn
      const dlgB = await gesture;
      await sleep(700);
      const msgsBefore = new Set(game.messages.map(m => m.id));
      pin(9);
      submit(dlgB);
      const zoneB = await waitFor(() => zones()[0], 10000);
      CONFIG.Dice.randomUniform = origRU;
      const cardB = await waitFor(() => game.messages.find(m => !msgsBefore.has(m.id) && /cp-confirm-spread-zone/.test(m.content)), 20000);
      const fB = zoneB?.flags?.[SCOPE] ?? {};
      add("§4b a sweep clicked from one figure's centre to another's is planted half a square longer at EACH end (4 m drawn → 4 m + two half-squares), its axis starting half a square before the first figure",
        !!zoneB && fired?.baseHit === true && Math.abs(fB.lengthM - (4 + 2 * halfSqM)) < 0.05 && Math.abs(fB.axisY - (topC.y - mpx(halfSqM))) < 0.6 && Math.abs(fB.axisX - topC.x) < 0.6,
        JSON.stringify({ l: fB.lengthM, want: 4 + 2 * halfSqM, axisY: fB.axisY, wantY: topC.y - mpx(halfSqM), hit: fired?.baseHit }));
      add("§4b …so both end figures are unambiguously IN the strip: the card names all three, not the bystander",
        !!cardB && [tSoft14, tBare, tHard20].every(a => cardB.content.includes(a.name)) && !cardB.content.includes(tBy.name), cardB ? cardB.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 240) : "no card");
      await H._clearSpreadZone(zoneB.id, cardB?.id ?? "");
      await waitFor(() => zones().length === 0, 8000);
      await sleep(300);
    }

    // ── §5 the Dragon's two areas ──────────────────────────────────────────────────────────────────
    {
      await resetFigures();
      await closeDialogs();
      // the bare figure moves to 1 m east of the shooter (point blank — the Dragon reaches 4 m); the strip runs through it
      await tokOf(tBare).update({ x: oC.x + mpx(1) - half, y: oC.y - half }, { animate: false });
      await sleep(900);
      const bC = canvas.tokens.get(tokOf(tBare).id).center;
      const A5 = { x: bC.x, y: bC.y - mpx(1) }, B5 = { x: bC.x, y: bC.y + mpx(1) };
      await shooter.update({ "system.stats.ref.base": 10 });
      fired = null;
      const gesture = sheet._cpOpenWeaponAttackDialog(shooter.items.get(dragon.id));
      await sleep(400);
      await clickAt(A5.x, A5.y);
      await clickAt(B5.x, B5.y);
      const dlg5 = await gesture;
      await sleep(700);
      const msgsBefore = new Set(game.messages.map(m => m.id));
      pin(9);
      submit(dlg5);
      const zone5 = await waitFor(() => zones()[0], 10000);
      CONFIG.Dice.randomUniform = origRU;
      await waitFor(() => game.messages.find(m => !msgsBefore.has(m.id) && /cp-confirm-spread-zone/.test(m.content)), 20000);
      const f5 = zone5?.flags?.[SCOPE] ?? {};
      add("§5 the Dragon's strip is 1 m wide, 2 m long, records two areas and its own 2d6", !!zone5 && fired?.baseHit === true && f5.widthM === 1 && Math.abs(f5.lengthM - 2) < 0.05 && f5.flameHitAreas === 2 && f5.dmgFormula === "2d6",
        JSON.stringify({ hit: fired?.baseHit, total: fired?.attackTotal, dc: fired?.toHitDC, w: f5.widthM, l: f5.lengthM, areas: f5.flameHitAreas, dmg: f5.dmgFormula }));
      await H._confirmSpreadZone(zone5.id);
      await waitFor(() => zones().length === 0, 10000);
      const result5 = await waitFor(() => game.messages.find(m => !msgsBefore.has(m.id) && /Flame Sweep Resolved/.test(m.content)), 8000);
      await sleep(600);
      const holder = document.createElement("div"); holder.innerHTML = result5?.content ?? "";
      const blocks = holder.querySelectorAll(".cp-area-breakdown-index").length;
      add("§5 the figure's math line shows TWO numbered blocks — one per body area — and the Dragon's one-rung ladder is seeded",
        blocks === 2 && dmgOf(tBare) > 0 && marker(tBare).length === 1 && JSON.stringify(marker(tBare)[0].ladder) === JSON.stringify(["1d6"]) && marker(tBare)[0].flame === true,
        JSON.stringify({ blocks, dmg: dmgOf(tBare), m: marker(tBare) }));
    }

    // ── §6 negatives ───────────────────────────────────────────────────────────────────────────────
    {
      await closeDialogs();
      targetOnly(tokOf(tHard20).id);
      await sleep(250);
      const dlgT = sheet._cpOpenWeaponAttackDialog(f253Item());
      await sleep(400);
      add("§6 a TARGETED flamethrower keeps the single-target window: a dialog returned synchronously, no gesture armed (negative)",
        dlgT?.constructor?.name === "ModifiersDialog" && P.spreadPreviewActive() === false, dlgT?.constructor?.name ?? String(dlgT));
      await closeDialogs();
      untargetAll();
      await sleep(250);
      const dlgP = sheet._cpOpenWeaponAttackDialog(shooter.items.get(pistol.id));
      await sleep(400);
      add("§6 an untargeted PISTOL arms no sweep: a dialog, synchronously (negative)", dlgP?.constructor?.name === "ModifiersDialog" && P.spreadPreviewActive() === false, dlgP?.constructor?.name ?? String(dlgP));
      await closeDialogs();
    }

    // ── §7 pure + the gesture's own geometry ───────────────────────────────────────────────────────
    {
      const rec = { ax: 1, ay: 2, bx: 3, by: 4, widthM: 2 };
      add("§7 declaredFlameSweep: two finite points and a width parse; a NaN point, a zero width or no record is absent",
        !!F.declaredFlameSweep({ flameSweep: rec }) && F.declaredFlameSweep({ flameSweep: { ...rec, ax: "x" } }) === null && F.declaredFlameSweep({ flameSweep: { ...rec, widthM: 0 } }) === null && F.declaredFlameSweep({}) === null);
      add("§7 payloadIsFlameSweep needs BOTH the flame profile and the record",
        F.payloadIsFlameSweep({ flame: true, flameSweep: rec }) === true && F.payloadIsFlameSweep({ flameSweep: rec }) === false && F.payloadIsFlameSweep({ flame: true }) === false);
      add("§7 the miss test accepts a sweep: a ruled miss scatters, a ruled hit does not",
        SG.payloadScattersOnMiss({ flameSweep: rec, attackTotal: 5, toHitDC: 15, baseHit: false }) === true && SG.payloadScattersOnMiss({ flameSweep: rec, attackTotal: 25, toHitDC: 15, baseHit: true }) === false);
      add("§7 the fuel's key leaves ground fire like the incendiary round; a standard round does not", FX.ammoLeavesGroundFire("napalm") === true && FX.ammoLeavesGroundFire("standard") === false);

      // the reach wall and the length cap, through the gesture itself
      const g = P.armFlameSweep({ shooterToken: shooterTok, widthM: 2, rangeM: 10 });
      await sleep(250);
      await moveTo(oC.x + mpx(30), oC.y);
      const rr = readout();
      await clickAt(oC.x + mpx(30), oC.y);    // 30 m asked of a 10 m weapon → the start is held at 10 m
      await clickAt(oC.x - mpx(30), oC.y);    // the end: held to 10 m west of the shooter, then to 10 m from the start
      const r7 = await g;
      const dA = pxm(Math.hypot(r7.ax - oC.x, r7.ay - oC.y));
      add("§7 a start clicked past the reach is held to it (30 m asked → 10 m), and the readout said so",
        Math.abs(dA - 10) < 0.05 && /held to/.test(rr), JSON.stringify({ dA, rr }));
      add("§7 the strip is capped at the weapon's reach (20 m drawn → 10 m)",
        Math.abs(r7.lengthM - 10) < 0.05 && Math.abs(pxm(Math.hypot(r7.bx - r7.ax, r7.by - r7.ay)) - 10) < 0.05, JSON.stringify({ l: r7.lengthM, ab: pxm(Math.hypot(r7.bx - r7.ax, r7.by - r7.ay)) }));
      const g2 = P.armFlameSweep({ shooterToken: shooterTok, widthM: 2, rangeM: 50 });
      await sleep(250);
      await clickAt(oC.x + mpx(5), oC.y);
      await clickAt(oC.x + mpx(5), oC.y);
      const r72 = await g2;
      add("§7 two clicks on one spot: a strip as long as it is wide (2 m), facing away from the shooter",
        Math.abs(r72.lengthM - 2) < 0.05 && r72.bx > r72.ax + mpx(1.9) && Math.abs(r72.by - r72.ay) < 0.5, JSON.stringify(r72));
      const g3 = P.armFlameSweep({ shooterToken: shooterTok, widthM: 2, rangeM: 50 });
      await sleep(250);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const r73 = await g3;
      add("§7 Esc resolves the gesture as a cancel and clears the ghost and the readout", r73 === null && P.spreadPreviewActive() === false && !document.querySelector(".cp-spread-preview-readout"));
    }
    add("no fixture/probe error", true);
  } catch (e) {
    add("no fixture/probe error", false, String(e?.stack ?? e));
  } finally {
    CONFIG.Dice.randomUniform = origRU;
    if (hookId) Hooks.off("cyberpunk2020.weaponFired", hookId);
    try { P.cancelSpreadPreview(); } catch (_e) { /* none live */ }
    await closeWindows(); await closeDialogs();
    try { await sheet.close({ animate: false }); } catch (_e) { /* gone */ }
    untargetAll();
    if (Number.isFinite(refWas)) await shooter.update({ "system.stats.ref.base": refWas }).catch(() => {});
    for (const rg of zones()) await rg.delete().catch(() => {});
    for (const c of game.combats.filter(c => c.combatants.some(x => x.name?.startsWith("__PW__FS")))) await c.delete().catch(() => {});
    for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__FS"))) await t.delete().catch(() => {});
    for (const a of actors) await a?.delete().catch(() => {});
    await game.settings.set(SCOPE, "flameBurnArmor", settingWas).catch(() => {});
    // the range goes last, with its regions and tokens; the canvas falls back to the rig's active scene
    try { if (game.scenes.active && game.scenes.active.id !== scene.id) await game.scenes.active.view(); } catch (_e) { /* no active scene */ }
    await scene.delete().catch(() => {});
  }
  return out;
});

let fail = 0;
for (const c of r.checks) { console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : "  — " + c.detail}`); if (!c.ok) fail++; }
const consoleOk = errors.length === 0;
console.log(`  ${consoleOk ? "PASS" : "FAIL"}  0 console errors${consoleOk ? "" : "  — " + errors.slice(0, 6).join(" | ")}`);
if (!consoleOk) fail++;
const total = r.checks.length + 1;
console.log(`RESULT: ${fail ? "FAIL" : "ALL GREEN"}  ${total - fail}/${total}`);
await b.close();
process.exit(fail ? 1 : 0);

/**
 * MELEE / MARTIAL DAMAGE LINE — what a hand-to-hand swing rolls, and whether the card SAYS so.
 *
 * Table report 2026-11-08: the damage formula is not shown for melee / martial / brawling hits, so the figure cannot
 * be checked; a community report the same day showed every unarmed maneuver rolling `2d6+1` (the weapon template's
 * default) on an older base + module pair. This keeper proves, by VALUE on the ship target (:30004, base 1.1.1 + module):
 *
 *   §1  what the base composes for each maneuver (`<item damage> + strength bonus + martial-art bonus`, floored, min 1)
 *       across the rulings that move the terms: Brawling vs a trained art, FNFF2 off vs on (key attacks only), BODY
 *       bands, a cyberlimb multiplier, and a weapon melee swing (`<damage> + strength bonus`);
 *   §2  WHICH item each panel row resolves to on a character as the base creates it (default Kick + Strike owned) —
 *       the maneuvers with no catalog entry must roll the printed table, not the first owned item's damage;
 *   §3  the stand-in path once the default items are gone (the printed table for every maneuver);
 *   §4  every captured roll reconciles: terms → raw total → the base's floor/min-1 rule → the stored total;
 *   §5  a swing card that KEEPS its damage tally (a swing at several figures — a swing at one figure or at nobody
 *       withholds it for the contest, the 2026-10-30 reveal ruling) carries the formula terms beside the figure,
 *       and the terms carry the reconciled breakdown hover (the attack line's idiom, applied to damage);
 *   §6  a contested swing's REVEAL card carries the same line and hover.
 * Red-first; wording names mechanisms. Run: node tests/cp2020-augmented-melee-damage-line.mjs (default :30004).
 */
import { chromium } from "@playwright/test";
const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";
async function joinGM(p){await p.goto(BASE+"/join",{waitUntil:"domcontentloaded"});const s=p.locator('select[name="userid"]');await s.waitFor({state:"visible",timeout:30000});const us=await s.locator("option").evaluateAll(o=>o.map(x=>({v:x.value,l:(x.textContent||"").trim()})).filter(x=>x.v));const g=us.find(u=>/gamemaster/i.test(u.l));await s.selectOption(g.v);await p.locator('input[name="password"]').fill(PW);await Promise.all([p.waitForNavigation({url:/\/game/,timeout:45000}).catch(()=>{}),p.locator('button[name="join"]').click()]);await p.waitForFunction(()=>window.game?.ready===true,undefined,{timeout:60000});}

const b = await chromium.launch({ headless: true });
const page = await (await b.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
const errors = [];
page.on("pageerror", e => errors.push("pageerror: " + e.message));
page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 240)); });
await joinGM(page);
await page.waitForFunction(() => window.canvas?.ready === true, undefined, { timeout: 60000 });

const r = await page.evaluate(async () => {
  const out = { checks: [], notes: {}, swings: [] };
  const add = (name, ok, detail = "") => out.checks.push({ name, ok: !!ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));
  const SCOPE = "cp2020-augmented";
  const norm = (s) => String(s ?? "").replace(/\s+/g, "").toLowerCase();
  const waitFor = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch (_e) { /* retry */ } await sleep(150); } return null; };
  const flagged = (flag) => game.messages.contents.filter(m => m.getFlag?.(SCOPE, flag));
  const windows = () => [...foundry.applications.instances.values()].filter(a => a.constructor.name === "DamageDialog");
  const defenseWindows = () => [...foundry.applications.instances.values()].filter(a => (a.options?.classes ?? []).includes("cp-melee-defense-dialog"));
  const closeWindows = async () => { for (const a of [...windows(), ...defenseWindows()]) { try { await a.close({ animate: false }); } catch (_e) { /* gone */ } } };

  const BL = await import("/systems/cyberpunk2020/module/lookups.js");          // the base's own strengthDamageBonus
  const M = await import(`/modules/${SCOPE}/module/martial/melee-contest.js`);

  // settings this keeper moves: FNFF2 (the base's own world key on 1.1.1) and the fumble table (a natural 1 reshapes the card)
  const fnffKey = "fnff2Enabled";
  const fnffWas = game.settings.get("cyberpunk2020", fnffKey);
  const fumbleWas = game.settings.get("cyberpunk2020", "fumbleTableEnabled");
  const setFnff = async (on) => { await game.settings.set("cyberpunk2020", fnffKey, on); await sleep(200); };

  const scene = canvas.scene;
  const wipe = async () => {
    for (const c of game.combats.filter(c => c.combatants.some(x => /__PW__MDL/.test(x.name ?? "")))) await c.delete().catch(() => {});
    for (const t of scene.tokens.filter(t => /__PW__MDL/.test(t.name ?? ""))) await t.delete().catch(() => {});
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__MDL"))) await a.delete().catch(() => {});
  };
  await wipe();
  let actor = null, target = null, combat = null;
  try {
    await game.settings.set("cyberpunk2020", "fumbleTableEnabled", false);
    await setFnff(false);
    actor = await Actor.create({ name: "__PW__MDL Puncher", type: "character", system: { stats: { bt: { base: 5 } } } });
    target = await Actor.create({ name: "__PW__MDL Target", type: "npc" });
    await sleep(300);
    // §0 harness: the base gives a new character its default unarmed items, Kick before Strike (the order its list names them)
    const martialOwned = () => actor.itemTypes.weapon.filter(w => w.system?.attackType === "Martial").map(w => ({ name: w.name, src: w._stats?.compendiumSource ?? null, dmg: w.system?.damage }));
    out.notes.defaults = martialOwned();
    add("§0 harness: a new character carries the base's default Kick and Strike, Kick first", martialOwned().length === 2 && martialOwned()[0].name === "Kick" && martialOwned()[1].name === "Strike", out.notes.defaults);
    add("§0 harness: BODY 5 → strength damage bonus 0 by the base's own table", BL.strengthDamageBonus(Number(actor.system.stats.bt.total)) === 0, String(actor.system.stats.bt.total));
    const karate = actor.items.find(i => i.type === "skill" && /Karate/.test(i.name));
    if (karate) await karate.update({ "system.level": 3 });
    add("§0 harness: the fixture trains Karate at 3", !!karate && karate.system.level === 3, karate?.name);
    const [knife] = await actor.createEmbeddedDocuments("Item", [{ name: "__PW__MDL Knife", type: "weapon", system: { weaponType: "Melee", attackType: "Melee", damage: "1d6", attackSkill: "Melee", equipped: true } }]);
    const gs = scene.grid.size;
    const toks = await scene.createEmbeddedDocuments("Token", [
      { name: actor.name, actorId: actor.id, actorLink: true, x: scene.dimensions.sceneX + 6 * gs, y: scene.dimensions.sceneY + 10 * gs },
      { name: target.name, actorId: target.id, actorLink: true, x: scene.dimensions.sceneX + 7 * gs, y: scene.dimensions.sceneY + 10 * gs },
    ]);
    const atkTok = toks.find(t => t.actorId === actor.id), defTok = toks.find(t => t.actorId === target.id);
    combat = await Combat.create({ scene: scene.id, active: true });
    await combat.createEmbeddedDocuments("Combatant", [
      { tokenId: atkTok.id, actorId: actor.id, sceneId: scene.id, initiative: 20 },
      { tokenId: defTok.id, actorId: target.id, sceneId: scene.id, initiative: 10 }]);
    await combat.startCombat(); await sleep(500);
    const sheet = actor.sheet; await sheet.render(true); await sleep(1200);
    const stampedId = () => actor.itemTypes.weapon.find(w => w.system?.attackType === "Martial")?.id ?? "";
    const untarget = async () => { for (const t of [...game.user.targets]) t.setTarget(false, { releaseOthers: false }); await sleep(100); };
    const setTargetTo = async (tokDoc) => { canvas.tokens.get(tokDoc.id).setTarget(true, { releaseOthers: false }); await sleep(150); };   // additive: a two-figure swing keeps both

    // The payload every swing emits carries the base's inline damage anchor; the card is read too.
    const fired = [];
    Hooks.on("cyberpunk2020.weaponFired", (p) => fired.push(p));
    const rollJsonOf = (html) => { const m = /<a class="[^"]*\bdamage\b[^"]*"\s+data-roll="([^"]+)"/.exec(html ?? ""); if (!m) return null; try { return JSON.parse(decodeURIComponent(m[1])); } catch (_e) { return null; } };
    const headOf = (formula) => formula ? norm(formula).replace(/^\(/, "").split(/[+*]/)[0] : null;

    /** One swing through the sheet's own martial row: the panel's stamped id, the dialog's style/cyberlimb set by hand. */
    const swing = async (action, { martialArt = "Brawling", cyberTerminus = "NoCyberlimb", itemId = null, targets = [], extraMod = 0 } = {}) => {
      await untarget(); for (const t of targets) await setTargetTo(t);
      const before = new Set(game.messages.map(m => m.id)); const sinceN = fired.length;
      const useId = itemId ?? stampedId();
      sheet._cpOpenMartialActionDialog({ dataset: { action, itemId: useId } });
      const dlg = await waitFor(() => [...foundry.applications.instances.values()].find(a => a.element?.querySelector?.(".weapon-modifiers")), 5000);
      await sleep(300);
      const root = dlg?.element;
      const setSel = (name, value) => { const el = root?.querySelector(`select[name="fields.${name}"], select[name="${name}"]`); if (!el) return false; el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); return el.value === value; };
      const artSet = setSel("martialArt", martialArt);
      const ctSet = cyberTerminus === "NoCyberlimb" ? true : setSel("cyberTerminus", cyberTerminus);
      // the dialog's own extra-modifier field: a contested swing in §6 is made to land with it
      const exEl = root?.querySelector('input[name="fields.extraMod"], input[name="extraMod"]');
      if (exEl && extraMod) { exEl.value = String(extraMod); exEl.dispatchEvent(new Event("change", { bubbles: true })); }
      const exSet = !extraMod || (!!exEl && Number(exEl.value) === extraMod);
      root?.querySelector('button.fire, button[type="submit"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      let card = null;
      for (let i = 0; i < 60 && !card; i++) { await sleep(100); card = [...game.messages].reverse().find(m => !before.has(m.id) && (m.rolls?.length ?? 0) > 0 && !Object.keys(m.flags?.[SCOPE] ?? {}).length) ?? null; }
      await sleep(400);
      try { await dlg?.close?.(); } catch (_e) { /* closed */ }
      const payloads = fired.slice(sinceN);
      const hit = payloads.flatMap(p => Object.values(p?.areaDamages ?? {}).flat())[0] ?? null;
      const json = rollJsonOf(hit?.damageHtml) ?? rollJsonOf(card?.content);
      const rec = { action, martialArt, cyberTerminus, opened: !!dlg, artSet, ctSet, exSet, cardId: card?.id ?? null, formula: json?.formula ?? null, total: json?.total ?? null, terms: json?.terms ?? null, damage: hit?.damage ?? null, payloadN: payloads.length, resolved: sheet._cpResolveMartialActionItem(action, useId)?.name ?? "(stand-in)" };
      rec.head = headOf(rec.formula);
      out.swings.push(rec);
      return rec;
    };
    /** A weapon melee swing (the base's __meleeBonk) through the fire road the sheet's weapon row takes. */
    const weaponSwing = async (item, { cyberTerminus = "NoCyberlimb" } = {}) => {
      await untarget();
      const before = new Set(game.messages.map(m => m.id)); const sinceN = fired.length;
      await item.__weaponRoll({ extraMod: 0, targetArea: "", cyberTerminus }, []);
      let card = null;
      for (let i = 0; i < 60 && !card; i++) { await sleep(100); card = [...game.messages].reverse().find(m => !before.has(m.id) && (m.rolls?.length ?? 0) > 0) ?? null; }
      await sleep(400);
      const hit = fired.slice(sinceN).flatMap(p => Object.values(p?.areaDamages ?? {}).flat())[0] ?? null;
      const json = rollJsonOf(hit?.damageHtml) ?? rollJsonOf(card?.content);
      const rec = { action: "weapon:" + item.name, cyberTerminus, cardId: card?.id ?? null, formula: json?.formula ?? null, total: json?.total ?? null, terms: json?.terms ?? null, damage: hit?.damage ?? null };
      rec.head = headOf(rec.formula);
      out.swings.push(rec);
      return rec;
    };
    const nf = (rec) => norm(rec.formula);
    const brief = (rec) => ({ f: rec.formula, via: rec.resolved, art: rec.artSet, ct: rec.ctSet, opened: rec.opened });

    // ── §1 what the base composes, FNFF2 OFF ──────────────────────────────────────────────────────────────────────
    let s = await swing("Strike");
    add("§1 Brawling Strike (owned catalog item): 1d6/2 + strength 0 + martial 0", nf(s) === "1d6/2+0+0", brief(s));
    s = await swing("Kick");
    add("§1 Brawling Kick (owned catalog item): 1d6 + 0 + 0", nf(s) === "1d6+0+0", brief(s));
    s = await swing("Strike", { martialArt: "Martial Arts: Karate" });
    add("§1 Karate 3 Strike, FNFF2 off: the level is the martial bonus on every maneuver (1d6/2 + 0 + 3)", s.artSet && nf(s) === "1d6/2+0+3", brief(s));
    s = await swing("Throw", { martialArt: "Martial Arts: Karate" });
    add("§1 Karate 3 Throw, FNFF2 off: + 3 as well (core: level on any maneuver)", s.artSet && /\+0\+3$/.test(nf(s)), brief(s));
    await actor.update({ "system.stats.bt.base": 10 }); await sleep(200);
    s = await swing("Strike");
    add("§1 BODY 10: the strength term is +2 (Very Strong)", nf(s) === "1d6/2+2+0" && BL.strengthDamageBonus(10) === 2, brief(s));
    await actor.update({ "system.stats.bt.base": 3 }); await sleep(200);
    s = await swing("Strike");
    add("§1 BODY 3: the strength term is −1 (Weak)", nf(s) === "1d6/2+-1+0" || nf(s) === "1d6/2-1+0", brief(s));
    await actor.update({ "system.stats.bt.base": 5 }); await sleep(200);
    s = await swing("Strike", { cyberTerminus: "CyberTerminusX2" });
    add("§1 a ×2 cyberlimb wraps the whole sum: (1d6/2 + 0 + 0) * 2", s.ctSet && nf(s) === "(1d6/2+0+0)*2", brief(s));
    const w = await weaponSwing(knife);
    add("§1 a weapon melee swing composes <damage> + strength bonus only (1d6 + 0)", nf(w) === "1d6+0", { f: w.formula });

    // ── §2 which item each row resolves to on the character AS CREATED (default Kick + Strike owned) ──────────────
    //    The book prices every damaging maneuver (Core p.111: Strike 1D6/2, Kick 1D6, Throw 1D6, Choke 1D6; FNFF2:
    //    Punch 1D6/2, Jump Kick 1D6+5, Ram by BODY, Cast 1D6). A row without a catalog entry of its own must still
    //    roll ITS price — not whatever the panel's first martial weapon happens to be.
    s = await swing("Throw");
    add("§2 Throw on a default character rolls the printed 1d6 (and names what it resolved to)", s.head === "1d6", brief(s));
    add("§2 Throw on a default character fires through the stand-in, not the owned Kick (rung 3 retired for a priced maneuver)", s.resolved === "(stand-in)", brief(s));
    s = await swing("Choke");
    add("§2 Choke on a default character rolls the printed 1d6", s.head === "1d6", brief(s));
    s = await swing("Strike");
    add("§2 NEGATIVE: Strike on a default character still fires the OWNED catalog Strike (rung 1 outranks the stand-in)", s.resolved === "Strike" && s.head === "1d6/2", brief(s));
    await setFnff(true);
    await sheet.render(true); await sleep(600);
    s = await swing("Punch");
    add("§2 FNFF2 Punch on a default character rolls the printed 1d6/2 — not the first owned item's damage", s.head === "1d6/2", brief(s));
    add("§2 FNFF2 Punch on a default character fires through the stand-in, not the owned Kick", s.resolved === "(stand-in)", brief(s));
    s = await swing("JumpKick");
    add("§2 FNFF2 Jump Kick on a default character rolls the printed 1d6+5", nf(s).startsWith("1d6+5+"), brief(s));
    s = await swing("Ram");
    add("§2 FNFF2 Ram at BODY 5 rolls the chart's 1d6 (its +0 column is the strength term)", nf(s) === "1d6+0+0", brief(s));
    s = await swing("Cast");
    add("§2 FNFF2 Cast on a default character rolls the printed 1d6", s.head === "1d6", brief(s));
    // FNFF2 bonus rule (Pacific Rim p.138): the art's level is added only on the style's KEY attacks
    s = await swing("Kick", { martialArt: "Martial Arts: Karate" });
    add("§2 FNFF2 Karate 3 Kick (a Karate key attack): martial term +3", s.artSet && /\+0\+3$/.test(nf(s)), brief(s));
    s = await swing("Throw", { martialArt: "Martial Arts: Karate" });
    add("§2 FNFF2 Karate 3 Throw (not a Karate key attack): martial term +0", s.artSet && /\+0\+0$/.test(nf(s)), brief(s));
    s = await swing("Punch", { martialArt: "Martial Arts: Karate" });
    add("§2 FNFF2 Karate 3 Punch (key): 1d6/2 + 0 + 3", s.artSet && nf(s) === "1d6/2+0+3", brief(s));

    // ── §3 the stand-in path: no martial item owned → the printed table for every maneuver ───────────────────────
    const defaults = actor.itemTypes.weapon.filter(w => w.system?.attackType === "Martial").map(w => w.id);
    await actor.deleteEmbeddedDocuments("Item", defaults); await sleep(300);
    await sheet.render(true); await sleep(600);
    add("§3 harness: the default items are gone", actor.itemTypes.weapon.filter(w => w.system?.attackType === "Martial").length === 0);
    for (const [action, want] of [["Punch", "1d6/2+0+0"], ["JumpKick", "1d6+5+0+0"], ["Ram", "1d6+0+0"], ["Cast", "1d6+0+0"], ["Throw", "1d6+0+0"], ["Strike", "1d6/2+0+0"], ["Kick", "1d6+0+0"]]) {
      s = await swing(action, { itemId: "" });
      add(`§3 empty-handed ${action} rolls the table's ${want.split("+")[0]}`, nf(s) === want, brief(s));
    }
    await setFnff(false);
    await sheet.render(true); await sleep(600);

    // ── §4 every captured roll reconciles with the base's floor/min-1 rule ───────────────────────────────────────
    const exprOf = (terms) => terms.map(t => {
      const cls = t.class ?? "";
      if (cls === "Die") return String((t.results ?? []).filter(x => x.active !== false).reduce((a, x) => a + (Number(x.result) || 0), 0));
      if (cls === "NumericTerm") return String(t.number);
      if (cls === "OperatorTerm") return t.operator;
      if (cls === "ParentheticalTerm") return "(" + (t.roll?.terms ? exprOf(t.roll.terms) : String(t.term ?? "0")) + ")";
      return "0";
    }).join("");
    const floorRule = (n) => (!Number.isFinite(n) || n <= 0) ? 0 : Math.max(1, Math.floor(n));
    const recon = out.swings.filter(x => Array.isArray(x.terms)).map(x => { let raw = NaN; try { raw = Function(`"use strict"; return (${exprOf(x.terms)});`)(); } catch (_e) { raw = NaN; } return { action: x.action, formula: x.formula, expr: exprOf(x.terms), raw, expect: floorRule(raw), total: x.total, damage: x.damage, ok: floorRule(raw) === Number(x.total) && Number(x.total) === Number(x.damage ?? x.total) }; });
    out.notes.recon = recon;
    add("§4 every swing's terms reconcile: raw sum → floored (min 1) = the stored total = the payload's damage", recon.length >= 20 && recon.every(x => x.ok), recon.filter(x => !x.ok));

    // ── §5 the swing card says what it rolled: the damage line carries the terms, the terms carry the hover ──
    // A swing at ONE figure (or at nobody) withholds its tally for the contest (melee-contest.js, the reveal ruling);
    // a swing at several figures keeps the card-and-button road and its tally — that is the swing card with a damage line.
    const [fists] = await actor.createEmbeddedDocuments("Item", [{ name: "__PW__MDL Fists", type: "weapon", system: { weaponType: "Melee", attackType: "Martial", damage: "1d6/2", equipped: true } }]);
    await sheet.render(true); await sleep(600);
    s = await swing("Strike", { martialArt: "Martial Arts: Karate", itemId: fists.id, targets: [defTok, atkTok] });
    const cardOf = (id) => game.messages.get(id);
    const el5 = await waitFor(() => document.querySelector(`.message[data-message-id="${s.cardId}"]`), 5000);
    const line5 = el5?.querySelector(".damage-tally li");
    const anchor5 = line5?.querySelector("a.cp-inline-roll.damage");
    const terms5 = line5?.querySelector(".cp-damage-terms .roll-results");
    const hover5 = line5?.querySelector("a.cp-damage-terms[data-cp-breakdown]");
    let bd5 = null; try { bd5 = hover5 ? JSON.parse(hover5.getAttribute("data-cp-breakdown")) : null; } catch (_e) { bd5 = null; }
    out.notes.card5 = { html: line5?.outerHTML?.slice(0, 600) ?? null, el: !!el5, where: el5?.closest("#chat-log, #chat-notifications, .chat-popout")?.id ?? el5?.parentElement?.className ?? null, stored: (cardOf(s.cardId)?.content ?? "").includes("cp-damage-terms"), storedHover: (cardOf(s.cardId)?.content ?? "").includes("data-cp-breakdown") };
    add("§5 a swing at two figures keeps its tally, and the damage line carries the formula terms beside the figure (the attack line's idiom)", !!terms5 && (terms5.querySelectorAll(".roll-result.die").length >= 1), out.notes.card5);
    add("§5 the terms carry the reconciled breakdown hover (die · maneuver · strength · martial-art · rounding = total)", !!bd5 && Array.isArray(bd5.rows) && bd5.rows.length >= 3 && Math.abs(bd5.rows.reduce((a, r) => a + (Number(r.value) || 0), 0) - Number(bd5.total)) < 1e-9 && Number(bd5.total) === Number(s.total), bd5 ?? out.notes.card5);
    add("§5 the hover names the martial-art bonus with the art and its level (Karate 3 → +3)", !!bd5 && bd5.rows.some(r => /Karate/.test(r.label) && Number(r.value) === 3), bd5?.rows);
    // the base's own hover on the figure (its deprecated renderChatMessage binding still fires on this core) — informational
    out.notes.baseHoverBound = anchor5?.dataset?.cpInlineBound ?? null;
    out.notes.baseFormulaSetting = game.settings.get("cyberpunk2020", "showInlineRollFormula");

    // ── §6 a contested swing: the reveal card carries the same line and hover ───────────────────────────────────
    const freshContest = () => flagged("meleeContest").filter(m => { const f = m.getFlag(SCOPE, "meleeContest"); return f?.defenderTokenId === defTok.id && !f?.resolved; }).pop() ?? null;
    await closeWindows();
    const s6 = await swing("Strike", { martialArt: "Martial Arts: Karate", itemId: fists.id, targets: [defTok], extraMod: 40 });
    const contest = await waitFor(() => freshContest(), 6000);
    add("§6 harness: the targeted swing opened a contest and its card withheld the tally", !!contest && !!s6.cardId && !/damage-tally/.test(cardOf(s6.cardId)?.content ?? "") && /cp-damage-withheld/.test(cardOf(s6.cardId)?.content ?? ""), { contest: !!contest, card: !!s6.cardId });
    let reveal = null, dlg6 = null, ex6 = null, result6 = null;
    if (contest) {
      M.openDefenseWindow(contest.id).catch(() => {});
      dlg6 = await waitFor(() => defenseWindows().find(a => a.rendered && a.element?.isConnected), 5000);
      await sleep(400);
      ex6 = dlg6?.element?.querySelector('input[name="extraMod"]'); if (ex6) ex6.value = "-40";   // the defender fails: a HIT
      dlg6?.element?.querySelector('button[data-action="roll"]')?.click();
      result6 = await waitFor(() => flagged("meleeResult").find(m => m.getFlag(SCOPE, "meleeResult")?.contestMessageId === contest.id), 8000);
      reveal = await waitFor(() => flagged("meleeHitReveal").find(m => m.getFlag(SCOPE, "meleeHitReveal")?.contestMessageId === contest.id), 8000);
    }
    const el6 = reveal ? await waitFor(() => document.querySelector(`.message[data-message-id="${reveal.id}"]`), 5000) : null;
    const line6 = el6?.querySelector(".damage-tally li");
    const hover6 = line6?.querySelector("a.cp-damage-terms[data-cp-breakdown]");
    let bd6 = null; try { bd6 = hover6 ? JSON.parse(hover6.getAttribute("data-cp-breakdown")) : null; } catch (_e) { bd6 = null; }
    const r6 = result6?.getFlag(SCOPE, "meleeResult") ?? null;
    out.notes.contest6 = { attackTotal: contest?.getFlag(SCOPE, "meleeContest")?.attackTotal ?? null, swingExtraSet: s6.exSet, window: !!dlg6, extraField: !!ex6, verdict: r6?.verdict ?? null, defenseTotal: r6?.defenseTotal ?? null };
    add("§6 the defense rolled against the swing and the verdict is a hit (attacker +40, defender −40)", r6?.verdict === "hit", out.notes.contest6);
    add("§6 the reveal card posted for the hit", !!reveal, { reveal: !!reveal, ...out.notes.contest6 });
    add("§6 the reveal's damage line carries the formula terms beside the figure", !!line6?.querySelector(".cp-damage-terms .roll-results .roll-result.die"), line6?.outerHTML?.slice(0, 500) ?? null);
    add("§6 the reveal's terms carry the reconciled breakdown hover, totalling the payload's damage", !!bd6 && Math.abs(bd6.rows.reduce((a, r) => a + (Number(r.value) || 0), 0) - Number(bd6.total)) < 1e-9 && Number(bd6.total) === Number(s6.total), bd6 ?? null);
    await closeWindows();
  } catch (e) {
    add("§x run completed without a thrown error", false, e?.stack ?? e?.message ?? String(e));
  } finally {
    await closeWindows();
    try { await game.settings.set("cyberpunk2020", fnffKey, fnffWas); } catch (_e) { /* ignore */ }
    try { await game.settings.set("cyberpunk2020", "fumbleTableEnabled", fumbleWas); } catch (_e) { /* ignore */ }
    for (const t of [...game.user.targets]) t.setTarget(false, { releaseOthers: false });
    if (combat) await combat.delete().catch(() => {});
    const ids = new Set([actor?.id, target?.id].filter(Boolean));
    for (const m of game.messages.contents.filter(m => ids.has(m.speaker?.actor) || out.swings.some(x => x.cardId === m.id))) await m.delete().catch(() => {});
    await wipe();
  }
  return out;
});

r.checks.push({ name: "0 console errors", ok: errors.length === 0, detail: JSON.stringify(errors.slice(0, 5)) });
let fail = 0;
for (const c of r.checks) { console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : "  got=" + String(c.detail).slice(0, 420)}`); if (!c.ok) fail++; }
console.log("notes:", JSON.stringify({ defaults: r.notes.defaults, baseHoverBound: r.notes.baseHoverBound, baseFormulaSetting: r.notes.baseFormulaSetting }));
console.log("swings:", JSON.stringify(r.swings.map(s => ({ a: s.action, art: s.martialArt, ct: s.cyberTerminus, f: s.formula, t: s.total, d: s.damage, via: s.resolved }))));
console.log(`\nRESULT: ${fail === 0 ? "ALL GREEN" : "FAIL"}  ${r.checks.length - fail}/${r.checks.length}`);
await b.close();
process.exit(fail ? 1 : 0);

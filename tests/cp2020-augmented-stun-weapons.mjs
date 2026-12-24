/**
 * STUN WEAPONS — a weapon whose printed damage is the word Stun asks for a save instead of dealing damage.
 *
 * Community report (2026-12-17): "automation for stun guns". Rig-verified 12-23: "Stun -3" and its kin were
 * declined by the fire guard as not a dice formula; a bare "Stun" fired as a zero-damage shot that asked nothing.
 * The rules pinned here are the printed ones (module/combat/stun-weapons.js header; memory reference-stun-weapons-raw).
 *   §1 pure: the printed word and its modifier; the armor rule for a capped weapon
 *   §2 data: the module's own stun weapons carry the book's figures (damage word, modifiers, caps, the check)
 *   §3 the attack gesture's guard lets a Stun weapon fire (it rolls a zero) instead of declining it
 *   §4 a ranged stun hit through the fired-weapon hook: no apply window, no hit points lost, the stun prompt at the
 *      weapon's modifier, the taser state written; a second hit within three turns prints the cumulative −2
 *   §5 armor: soft armor above the cap stops the darts; hard armor stops them; soft armor under the cap lets them through
 *   §6 a melee stun hit through the contest's hit path: the same prompt, no window; a contact weapon prints its note
 *   §7 the beanbag: an armored location takes no effect; an unarmored one asks a Body check at 25 with Endurance added
 *   §8 a machine body takes no shock
 *   §9 0 module console errors
 */
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";
const HERE = path.dirname(fileURLToPath(import.meta.url));

async function joinGM(p) {
  await p.goto(BASE + "/join", { waitUntil: "domcontentloaded" });
  const s = p.locator('select[name="userid"]');
  await s.waitFor({ state: "visible", timeout: 30000 });
  const us = await s.locator("option").evaluateAll(o => o.map(x => ({ v: x.value, l: (x.textContent || "").trim() })).filter(x => x.v));
  const g = us.find(u => /gamemaster/i.test(u.l));
  await s.selectOption(g.v);
  await p.locator('input[name="password"]').fill(PW);
  await Promise.all([p.waitForNavigation({ url: /\/game/, timeout: 45000 }).catch(() => {}), p.locator('button[name="join"]').click()]);
  await p.waitForFunction(() => window.game?.ready === true, undefined, { timeout: 60000 });
}

let fail = 0;
const check = (ok, label, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  — " + detail : ""}`); if (!ok) fail++; };

// ── §2 data: the pack sources, read on this side (the keeper runs where the repo is) ──────────────────────────
{
  const dir = path.join(HERE, "..", "src", "packs", "supplement-exotics");
  const read = (prefix) => { const f = fs.readdirSync(dir).find(n => n.startsWith(prefix)); return f ? JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8")) : null; };
  const stunOf = (d) => d?.flags?.["cp2020-augmented"]?.stun ?? null;
  const t2 = read("Militech_Taser_2_");
  check(t2?.system?.damage === "Stun -1" && t2?.system?.shots === 4 && stunOf(t2)?.fail?.length > 0, "§2 Taser II: damage \"Stun -1\" (Chromebook 2 p.45: an additional −1), 4 charges, its consequences declared", JSON.stringify({ damage: t2?.system?.damage, shots: t2?.system?.shots, stun: stunOf(t2) }));
  const ht = read("Dynatech_Industries_Hand_Taser_");
  check(ht?.system?.damage === "Stun -2" && stunOf(ht)?.contact === true && /1D10/.test(stunOf(ht)?.fail ?? "") && /REF/.test(stunOf(ht)?.made ?? ""), "§2 Hand Taser: \"Stun -2\", bare-skin contact, unconscious 1D10 min / REF & COOL halved (Deep Space p.59)", JSON.stringify({ damage: ht?.system?.damage, stun: stunOf(ht) }));
  const mt = read("Mitsubishi_Taser_");
  check(mt?.system?.damage === "Stun -1" && stunOf(mt)?.softSpCap === 5 && /2D6/.test(stunOf(mt)?.fail ?? ""), "§2 Mitsubishi Taser: \"Stun -1\", darts through soft armor up to 5 SP, stunned 2D6 min (Deep Space p.59)", JSON.stringify({ damage: mt?.system?.damage, stun: stunOf(mt) }));
  const sd = read("Pursuit_Security_Incorporated_Stundart_Pistol_");
  check(/^Stun -1\b/.test(sd?.system?.damage ?? "") && stunOf(sd)?.softSpCap === 5, "§2 Stundart Pistol: \"Stun -1 …\", soft armor up to 5 SP (Chromebook 1 p.49)", JSON.stringify({ damage: sd?.system?.damage, stun: stunOf(sd) }));
  const bb = read("Pursuit_Security_Incorporated_Beanbag_Gun_");
  check(stunOf(bb)?.check?.stat === "bt" && stunOf(bb)?.check?.dc === 25 && stunOf(bb)?.check?.skill === "Endurance" && stunOf(bb)?.check?.unarmoredOnly !== false, "§2 Beanbag Gun: a Very Difficult (25) Body check with Endurance, unarmored locations only (Solo of Fortune 2 p.36)", JSON.stringify({ damage: bb?.system?.damage, stun: stunOf(bb) }));
  for (const [prefix, label] of [["Techtronica_Black_Zap_Glove_", "Black-Zap Glove"], ["Shock_Touch_Gloves_", "Shock Touch Gloves"], ["Militech_Stun_Knuks_", "Stun Knuks"]]) {
    const d = read(prefix);
    check(d?.system?.damage === "Stun" && (stunOf(d) === null || Number(stunOf(d)?.saveMod ?? 0) === 0), `§2 ${label}: \"Stun\" with no modifier — the Core rule as printed`, JSON.stringify({ damage: d?.system?.damage, stun: stunOf(d) }));
  }
}

const b = await chromium.launch({ headless: true });
const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
p.on("pageerror", e => errors.push("pageerror: " + e.message));
p.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
await joinGM(p);

const api = await p.evaluate(async () => {
  try {
    const M = await import("/modules/cp2020-augmented/module/combat/stun-weapons.js");
    window.__STUN = M;
    return { served: true, fns: ["stunWordOf", "chargeStoppedBy", "stunRuleOf", "resolveStunHit", "registerStunWeapons"].filter(f => typeof M[f] === "function") };
  } catch (e) { return { served: false, err: String(e) }; }
});
check(api.served && api.fns.length === 5, "§0 the stun module is served with its surface", JSON.stringify(api));

try {
  // ── §1 pure ──
  if (api.served) {
    const s1 = await p.evaluate(() => {
      const M = window.__STUN;
      return {
        bare: M.stunWordOf("Stun"), m3: M.stunWordOf("Stun -3"), note: M.stunWordOf("Stun (.45 LVD)"), dice: M.stunWordOf("4D6"), prefix: M.stunWordOf("Stunning Blow"), empty: M.stunWordOf(""),
        soft10: M.chargeStoppedBy({ softSpCap: 5 }, { soft: 10, hard: 0 }), soft4: M.chargeStoppedBy({ softSpCap: 5 }, { soft: 4, hard: 0 }), hard: M.chargeStoppedBy({ softSpCap: 5 }, { soft: 0, hard: 20 }), nocap: M.chargeStoppedBy({ softSpCap: null }, { soft: 40, hard: 40 }),
      };
    });
    check(s1.bare?.saveMod === 0 && s1.m3?.saveMod === -3 && s1.note?.saveMod === 0, "§1 the word: \"Stun\" → 0, \"Stun -3\" → −3, a parenthetical note → 0", JSON.stringify([s1.bare, s1.m3, s1.note]));
    check(s1.dice === null && s1.prefix === null && s1.empty === null, "§1 NEGATIVE: a dice formula, a word that merely starts with Stun, and an empty line are not the word", JSON.stringify([s1.dice, s1.prefix, s1.empty]));
    check(s1.soft10?.by === "soft" && s1.soft4 === null && s1.hard?.by === "hard" && s1.nocap === null, "§1 armor rule: soft above the cap stops, under it passes, any hard stops, no cap → armor is no bar", JSON.stringify(s1));
  }

  // ── fixtures: a target with a token, an attacker with the three weapons ──
  const fx = await p.evaluate(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const scene = canvas.scene;
    for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__"))) await t.delete().catch(() => {});
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    const target = await Actor.create({ name: "__PW__ Zap Target", type: "character", system: { stats: { bt: { base: 7 } } } });
    const attacker = await Actor.create({ name: "__PW__ Zapper", type: "character" });
    const SCOPE = "cp2020-augmented";
    const [darts, glove, beanbag] = await attacker.createEmbeddedDocuments("Item", [
      { name: "__PW__ Taser Darts", type: "weapon", system: { weaponType: "Pistol", attackType: "Taser", damage: "Stun -1", rof: 1, range: 5, shots: 12, shotsLeft: 12 }, flags: { [SCOPE]: { stun: { softSpCap: 5, fail: "stunned for 2D6 minutes", made: "REF & COOL halved for 1D6+1 minutes" } } } },
      { name: "__PW__ Shock Glove", type: "weapon", system: { weaponType: "Exotic", attackType: "Melee", damage: "Stun" }, flags: { [SCOPE]: { stun: { contact: true } } } },
      { name: "__PW__ Beanbag", type: "weapon", system: { weaponType: "Pistol", attackType: "SemiAuto", damage: "Stun (beanbag)", rof: 1, range: 3, shots: 1, shotsLeft: 1 }, flags: { [SCOPE]: { stun: { check: { stat: "bt", dc: 25, skill: "Endurance", unarmoredOnly: true } } } } },
    ]);
    // The character carries the base skill set already (Endurance = the EN/RU packs' ffkUpbGCBuGFr75q at 0): raise
    // THAT one, as a player would — a second item of the same name would be the lookup's fallback, not its answer.
    const endurance = target.items.find(i => i.type === "skill" && /^endurance$/i.test(i.name));
    if (endurance) await endurance.update({ "system.level": 3 }); else await target.createEmbeddedDocuments("Item", [{ name: "Endurance", type: "skill", system: { level: 3 } }]);
    const gs = scene.grid.size, x0 = scene.dimensions.sceneX + 4 * gs, y0 = scene.dimensions.sceneY + 4 * gs;
    const [tTok, aTok] = await scene.createEmbeddedDocuments("Token", [
      { name: target.name, actorId: target.id, actorLink: true, x: x0, y: y0 },
      { name: attacker.name, actorId: attacker.id, actorLink: true, x: x0 + 2 * gs, y: y0 },
    ]);
    await sleep(700);
    const byName = (n) => scene.tokens.find(t => t.name === n)?.id;
    return { targetId: target.id, attackerId: attacker.id, targetTokId: byName(target.name), attackerTokId: byName(attacker.name), dartsId: darts.id, gloveId: glove.id, beanbagId: beanbag.id, bt: Number(target.system?.stats?.bt?.total) || 0, hp: Number(target.system?.damage) || 0, drawn: !!canvas.tokens.get(byName(target.name)) };
  });
  console.log("fixtures:", JSON.stringify(fx));
  check(fx.drawn && fx.bt === 7, "fixture: the target is drawn on the viewed scene with Body 7", JSON.stringify({ drawn: fx.drawn, bt: fx.bt }));

  // Helpers installed in-page: a fired payload the seam would carry, message diffing, window counting.
  await p.evaluate((fx) => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    window.__PWS = {
      sleep, fx,
      payloadFor(itemId, extra = {}) {
        const attacker = game.actors.get(fx.attackerId); const item = attacker.items.get(itemId);
        const M = window.__STUN;
        return {
          weaponName: item.name, weaponDamage: String(item.system.damage), attackType: item.system.attackType,
          stun: M?.stunRuleOf ? M.stunRuleOf(item) : null,
          attackerId: fx.attackerId, actorId: fx.attackerId, attackerTokenId: fx.attackerTokId, targetTokenId: fx.targetTokId,
          firedByUserId: game.user.id, areaDamages: { Torso: [{ damage: 0 }] }, ...extra,
        };
      },
      snap() { return { msgs: new Set(game.messages.contents.map(m => m.id)), windows: [...foundry.applications.instances.values()].filter(a => a.constructor?.name === "DamageDialog").length, hp: Number(game.actors.get(fx.targetId).system?.damage) || 0 }; },
      async newMessages(before, ms = 3500) {
        const t0 = Date.now(); let fresh = [];
        // Wait for the PROMPT (the hit notice posts first and shares the save-prompt class); a hit that posts no
        // prompt — armor stopped it, a machine — runs the window out, then settles a beat for the taser flag write.
        while (Date.now() - t0 < ms) { fresh = game.messages.contents.filter(m => !before.msgs.has(m.id)); if (fresh.some(m => /stun-save-prompt|stat-check-prompt/.test(m.content))) break; await sleep(250); }
        await sleep(400);
        fresh = game.messages.contents.filter(m => !before.msgs.has(m.id));
        return fresh.map(m => ({ id: m.id, content: m.content }));
      },
      async fireRanged(itemId, extra) {
        const before = this.snap();
        Hooks.callAll("cyberpunk2020.weaponFired", this.payloadFor(itemId, extra));
        const fresh = await this.newMessages(before);
        const after = this.snap();
        const prompt = fresh.find(m => /stun-save-prompt/.test(m.content));
        const mod = prompt ? Number((prompt.content.match(/data-save-mod="(-?\d+)"/) || [])[1]) : null;
        return { fresh: fresh.map(m => m.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 220)), promptCount: fresh.filter(m => /stun-save-prompt/.test(m.content)).length, checkCount: fresh.filter(m => /stat-check-prompt/.test(m.content)).length, promptMod: mod, taserWarn: !!prompt && /taser-warning/.test(prompt.content), windowsOpened: after.windows - before.windows, hpDelta: after.hp - before.hp, taser: game.actors.get(fx.targetId).getFlag("cp2020-augmented", "taserState") ?? null };
      },
      async hitMelee(itemId) {
        const before = this.snap();
        const DH = await import("/modules/cp2020-augmented/module/combat/damage-hooks.js");
        await DH.applyResolvedMeleeHit(this.payloadFor(itemId), game.actors.get(fx.targetId));
        const fresh = await this.newMessages(before);
        const after = this.snap();
        return { fresh: fresh.map(m => m.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 220)), promptCount: fresh.filter(m => /stun-save-prompt/.test(m.content)).length, windowsOpened: after.windows - before.windows, hpDelta: after.hp - before.hp };
      },
      async dress(items) {
        const t = game.actors.get(fx.targetId);
        for (const it of t.items.filter(i => i.type === "armor")) await it.delete();
        if (items.length) await t.createEmbeddedDocuments("Item", items);
        await sleep(300);
      },
      async resetTaser() { await game.actors.get(fx.targetId).unsetFlag("cp2020-augmented", "taserState").catch(() => {}); },
    };
  }, fx);

  // ── §3 the guard lets the weapon fire ──
  const s3 = await p.evaluate(async (fx) => {
    const attacker = game.actors.get(fx.attackerId); const item = attacker.items.get(fx.dartsId);
    const sheet = attacker.sheet; if (typeof sheet._cpFireThroughDamageGuard !== "function") return { noGuard: true };
    const warns = []; const orig = ui.notifications.warn.bind(ui.notifications); ui.notifications.warn = (m, ...a) => { warns.push(String(m)); return orig(m, ...a); };
    let seenDamage = null;
    try {
      const r = await sheet._cpFireThroughDamageGuard(item, async () => { seenDamage = String((item._getWeaponSystem?.() ?? item.system).damage); return "rolled"; });
      return { result: r, seenDamage, warns };
    } finally { ui.notifications.warn = orig; }
  }, fx);
  check(!s3.noGuard && s3.result === "rolled" && s3.warns.length === 0, "§3 the guard lets a \"Stun -1\" weapon fire instead of declining it", JSON.stringify(s3));
  check(s3.seenDamage === "0", "§3 the base roll is handed a rollable zero for the word", `saw ${JSON.stringify(s3.seenDamage)}`);

  // ── §4 a ranged stun hit ──
  await p.evaluate(() => window.__PWS.resetTaser());
  const s4 = await p.evaluate(() => window.__PWS.fireRanged(window.__PWS.fx.dartsId));
  check(s4.promptCount === 1 && s4.promptMod === -1, "§4 a ranged hit posts one stun prompt at the weapon's −1", JSON.stringify({ promptCount: s4.promptCount, mod: s4.promptMod, fresh: s4.fresh }));
  check(s4.windowsOpened === 0 && s4.hpDelta === 0, "§4 no apply window opens and no hit points move", JSON.stringify({ windows: s4.windowsOpened, hp: s4.hpDelta }));
  check(s4.taser?.count === 1 && s4.taser?.mod === -2, "§4 the taser state records the first shock with the Core p.107 step of −2", JSON.stringify(s4.taser));
  check(!s4.taserWarn, "§4 the first shock prints no cumulative penalty");
  const s4b = await p.evaluate(() => window.__PWS.fireRanged(window.__PWS.fx.dartsId));
  check(s4b.promptCount === 1 && s4b.taser?.count === 2 && s4b.taserWarn === true, "§4 a second hit within three turns: taser count 2 and the prompt prints the cumulative −2", JSON.stringify({ taser: s4b.taser, warn: s4b.taserWarn }));
  check(s4b.fresh.some(t => /2D6/.test(t)) && s4b.fresh.some(t => /REF/.test(t)), "§4 the prompt carries the weapon's printed consequences (fail: 2D6 minutes; made: REF & COOL halved)", JSON.stringify(s4b.fresh));

  // ── §5 armor ──
  await p.evaluate(() => window.__PWS.resetTaser());
  await p.evaluate(() => window.__PWS.dress([{ name: "__PW__ Heavy Vest", type: "armor", system: { coverage: { Torso: { stoppingPower: 10 } }, equipped: true } }]));
  const s5a = await p.evaluate(() => window.__PWS.fireRanged(window.__PWS.fx.dartsId));
  check(s5a.promptCount === 0 && s5a.fresh.some(t => /10/.test(t) && /__PW__ Taser Darts/.test(t)) && !s5a.taser, "§5 soft armor of 10 SP at the location stops the darts (cap 5): a card says so, no prompt, no taser state", JSON.stringify({ fresh: s5a.fresh, taser: s5a.taser }));
  await p.evaluate(() => window.__PWS.dress([{ name: "__PW__ Plate", type: "armor", system: { armorType: "hard", coverage: { Torso: { stoppingPower: 4 } }, equipped: true } }]));
  const s5b = await p.evaluate(() => window.__PWS.fireRanged(window.__PWS.fx.dartsId));
  check(s5b.promptCount === 0 && !s5b.taser, "§5 hard armor at the location stops the darts whatever its SP", JSON.stringify({ fresh: s5b.fresh }));
  await p.evaluate(() => window.__PWS.dress([{ name: "__PW__ Light Shirt", type: "armor", system: { coverage: { Torso: { stoppingPower: 4 } }, equipped: true } }]));
  const s5c = await p.evaluate(() => window.__PWS.fireRanged(window.__PWS.fx.dartsId));
  check(s5c.promptCount === 1 && s5c.promptMod === -1 && s5c.fresh.some(t => /\b4\b/.test(t)), "§5 soft armor of 4 SP (under the cap) lets the darts through: the prompt posts and the card names the 4 SP", JSON.stringify({ promptCount: s5c.promptCount, fresh: s5c.fresh }));
  await p.evaluate(() => window.__PWS.dress([]));

  // ── §6 melee ──
  await p.evaluate(() => window.__PWS.resetTaser());
  const s6 = await p.evaluate(() => window.__PWS.hitMelee(window.__PWS.fx.gloveId));
  check(s6.promptCount === 1 && s6.windowsOpened === 0 && s6.hpDelta === 0, "§6 a melee stun hit through the contest's hit path posts the prompt, opens no window, moves no hit points", JSON.stringify(s6));
  check(s6.fresh.some(t => /skin|contact/i.test(t)), "§6 a contact weapon prints its bare-skin note for the referee", JSON.stringify(s6.fresh));

  // ── §7 the beanbag ──
  await p.evaluate(() => window.__PWS.dress([{ name: "__PW__ Light Shirt", type: "armor", system: { coverage: { Torso: { stoppingPower: 2 } }, equipped: true } }]));
  const s7a = await p.evaluate(() => window.__PWS.fireRanged(window.__PWS.fx.beanbagId));
  check(s7a.promptCount === 0 && s7a.checkCount === 0 && s7a.fresh.length >= 1, "§7 an armored location takes no effect from the beanbag: a card, no check", JSON.stringify(s7a.fresh));
  await p.evaluate(() => window.__PWS.dress([]));
  const s7b = await p.evaluate(async () => {
    const r = await window.__PWS.fireRanged(window.__PWS.fx.beanbagId);
    const msg = game.messages.contents.slice().reverse().find(m => /stat-check-prompt/.test(m.content));
    const btn = msg ? new DOMParser().parseFromString(msg.content, "text/html").querySelector(".cp-stat-check-roll") : null;
    return { ...r, btn: btn ? { stat: btn.dataset.stat, dc: btn.dataset.dc, skill: btn.dataset.skill ?? null, status: btn.dataset.status } : null, msgId: msg?.id ?? null };
  });
  check(s7b.checkCount === 1 && s7b.promptCount === 0 && s7b.btn?.stat === "bt" && Number(s7b.btn?.dc) === 25 && s7b.btn?.skill === "Endurance" && s7b.btn?.status === "cp-numbed", "§7 an unarmored location asks a Body check at 25 with Endurance, a failure marking Numbed", JSON.stringify(s7b.btn));
  const s7c = await p.evaluate(async (msgId) => {
    const SR = await import("/modules/cp2020-augmented/module/combat/save-rolls.js");
    const msg = msgId ? game.messages.get(msgId) : null; if (!msg) return { text: "(no check prompt to roll)", numbed: null, bt: 0, fail: false };
    const btn = new DOMParser().parseFromString(msg.content, "text/html").querySelector(".cp-stat-check-roll");
    const before = new Set(game.messages.contents.map(m => m.id));
    await SR.executeStatCheck({ actorId: btn.dataset.actorId, tokenId: btn.dataset.tokenId, sceneId: btn.dataset.sceneId, stat: btn.dataset.stat, dc: Number(btn.dataset.dc), statusId: btn.dataset.status, failKey: btn.dataset.failKey, skill: btn.dataset.skill });
    await new Promise(r => setTimeout(r, 800));
    const res = game.messages.contents.find(m => !before.has(m.id) && /stat-check-result/.test(m.content));
    const text = res ? res.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") : "";
    const m = text.match(/(\d+)\s*\+\s*(\d+)\s*=\s*(\d+)/);
    const target = game.actors.get(window.__PWS.fx.targetId);
    return { text: text.slice(0, 260), val: m ? Number(m[1]) : null, die: m ? Number(m[2]) : null, total: m ? Number(m[3]) : null, numbed: target.statuses?.has?.("cp-numbed") ?? [...(target.effects ?? [])].some(e => e.statuses?.has?.("cp-numbed")), bt: Number(target.system.stats.bt.total), fail: /fail|lose|Numbed/i.test(text) && !/succeed|passes/i.test(text) };
  }, s7b.msgId);
  check(s7c.val === s7c.bt + 3 && s7c.total === s7c.val + s7c.die && /Endurance/.test(s7c.text), "§7 the check's result card folds the skill into the value (Body 7 + Endurance 3 = 10, then the die)", `val=${s7c.val} bt=${s7c.bt} die=${s7c.die} total=${s7c.total} :: ${s7c.text}`);
  check(s7c.fail ? s7c.numbed === true : s7c.numbed === false, "§7 Numbed is marked exactly when the check fails", JSON.stringify({ fail: s7c.fail, numbed: s7c.numbed }));

  // ── §8 a machine body ──
  const s8 = await p.evaluate(async () => {
    const t = game.actors.get(window.__PWS.fx.targetId);
    const pack = game.packs.get("cp2020-augmented.body-plans"); if (!pack) return { noPack: true };
    const docs = await pack.getDocuments(); const plan = docs.find(d => /Walking Attack Drone/i.test(d.name)) ?? docs[0];
    const [planItem] = await t.createEmbeddedDocuments("Item", [plan.toObject()]);
    await window.__PWS.sleep(400); await window.__PWS.resetTaser();
    const r = await window.__PWS.fireRanged(window.__PWS.fx.dartsId);
    await planItem.delete(); await window.__PWS.sleep(300);
    return r;
  });
  check(s8.noPack || (s8.promptCount === 0 && !s8.taser && s8.fresh.length >= 1), "§8 a machine body takes no shock: a card, no prompt, no taser state", JSON.stringify({ fresh: s8.fresh, taser: s8.taser }));
} finally {
  const cl = await p.evaluate(async () => {
    const scene = canvas.scene;
    for (const app of [...foundry.applications.instances.values()]) if (app.constructor?.name === "DamageDialog") { try { await app.close({ animate: false }); } catch {} }
    for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__"))) await t.delete().catch(() => {});
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    return { actors: game.actors.filter(a => a.name.startsWith("__PW__")).length };
  }).catch(e => ({ err: String(e) }));
  console.log("cleanup:", JSON.stringify(cl));
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e) && !/Failed to initialize Item/.test(e));
check(moduleErrors.length === 0, "§9 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

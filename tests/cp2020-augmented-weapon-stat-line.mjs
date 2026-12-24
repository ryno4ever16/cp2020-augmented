/**
 * THE BOOK'S WEAPON LINE, WHERE THE WEAPON IS — the sheet's header strip and the Combat tab's fire row.
 *
 * Table report (2026-12-14): the numbers a player needs when firing were two clicks and a scroll away — the strip
 * printed only the type, the row only the name and the attack type. Core p.61 prints every weapon as one line
 * (`SHT -1 N C 4D6 (00) 20 10 ST 50m`); the strip and the row now carry it, in that order, whole words on hover.
 *   §1 pure: the parts, the sign, the dual rate, the reliability codes, the melee omission
 *   §2 the weapon sheet strip of an imported Rapid Assault Shot 12 prints the book's line (the corrections' 2/10 included)
 *   §3 the Combat tab row of a character carrying it prints the same line, with the hover's whole words
 *   §4 a melee weapon's row prints no ammunition, shots or rate; a cyberweapon's row prints its own block's line
 *   §5 0 module console errors
 */
import { chromium } from "@playwright/test";

const BASE = process.env.FVTT_URL || "http://localhost:30004";
const PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";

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

const b = await chromium.launch({ headless: true });
const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
p.on("pageerror", e => errors.push("pageerror: " + e.message));
p.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
await joinGM(p);

try {
  // §1 pure
  const s1 = await p.evaluate(async () => {
    try {
      const M = await import("/modules/cp2020-augmented/module/weapon-stat-line.js");
      const raa = { accuracy: -1, damage: "4D6", ammoType: "00", shots: 20, shotsLeft: 20, rof: 10, reliability: "Standard", range: 50, attackType: "Autoshotgun" };
      return {
        served: true,
        raa: M.weaponStatLine(raa, { rofSemi: 2 }),
        raaNoSemi: M.weaponStatLine(raa),
        melee: M.weaponStatLine({ accuracy: 0, damage: "1D6", reliability: "VeryReliable", attackType: "Melee", range: 50 }, { melee: true }),
        signs: [M.signedAccuracy(1), M.signedAccuracy(0), M.signedAccuracy(-2), M.signedAccuracy("x")],
        rel: [M.reliabilityCode("VeryReliable"), M.reliabilityCode("Standard"), M.reliabilityCode("Unreliable"), M.reliabilityCode("ST"), M.reliabilityCode("")],
        rof: [M.rofText(10, 2), M.rofText(2, 0), M.rofText(2, 2), M.rofText(0, 0)],
        title: M.weaponStatTitle(raa, { rofSemi: 2, ammoLabel: "00 Buck / Slug" }),
      };
    } catch (e) { return { served: false, err: String(e) }; }
  });
  check(s1.served, "§0 the stat-line module is served", s1.err ?? "");
  check(s1.raa === "WA −1 · 4D6 · (00) · 20/20 · ROF 2/10 · ST · 50 m", "§1 the Rapid Assault line reads WA −1 · 4D6 · (00) · 20/20 · ROF 2/10 · ST · 50 m", JSON.stringify(s1.raa));
  check(s1.raaNoSemi === "WA −1 · 4D6 · (00) · 20/20 · ROF 10 · ST · 50 m", "§1 without a single-shot rate the ROF prints alone", JSON.stringify(s1.raaNoSemi));
  check(s1.melee === "WA 0 · 1D6 · VR", "§1 a melee weapon prints no ammunition, shots, rate or range", JSON.stringify(s1.melee));
  check(JSON.stringify(s1.signs) === JSON.stringify(["+1", "0", "−2", ""]) && JSON.stringify(s1.rel) === JSON.stringify(["VR", "ST", "UR", "ST", ""]) && JSON.stringify(s1.rof) === JSON.stringify(["2/10", "2", "2", ""]), "§1 sign, reliability code and dual-rate rules", JSON.stringify([s1.signs, s1.rel, s1.rof]));
  check(/Weapon Accuracy −1/.test(s1.title ?? "") && /00 Buck \/ Slug/.test(s1.title ?? "") && /single shots \/ full/.test(s1.title ?? ""), "§1 the hover spells the words and names the ammunition's registry label", JSON.stringify(s1.title));

  // fixtures: a character with the core Rapid Assault copy, a melee weapon, a cyberweapon
  const fx = await p.evaluate(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    const actor = await Actor.create({ name: "__PW__ Shooter", type: "character" });
    const raaDoc = await game.packs.get("cyberpunk2020.shotguns").getDocument("Tq1XUDo1GXYdCvHv");
    const [raa, knife] = await actor.createEmbeddedDocuments("Item", [
      game.items.fromCompendium(raaDoc),
      { name: "__PW__ Knife", type: "weapon", system: { weaponType: "Melee", attackType: "Melee", accuracy: 0, damage: "1D6", reliability: "VeryReliable" } },
    ]);
    const cwPack = game.packs.get("cyberpunk2020.cyberweapons"); const cwEntry = cwPack.index.contents.find(e => /ripper|wolver|rippers/i.test(e.name)) ?? cwPack.index.contents[0];
    const cwDoc = await cwPack.getDocument(cwEntry._id);
    const [cw] = await actor.createEmbeddedDocuments("Item", [game.items.fromCompendium(cwDoc)]);
    await sleep(300);
    return { actorId: actor.id, raaId: raa.id, raaName: raa.name, knifeId: knife.id, cwId: cw.id, cwName: cw.name, cwBlock: cw.system?.CyberWorkType?.Weapon ?? null, raaSys: { accuracy: raa.system.accuracy, damage: raa.system.damage, ammoType: raa.system.ammoType, shots: raa.system.shots, shotsLeft: raa.system.shotsLeft, rof: raa.system.rof, rofSemi: raa.system.rofSemi, reliability: raa.system.reliability, range: raa.system.range } };
  });
  console.log("fixtures:", JSON.stringify(fx));

  // §2 the weapon sheet strip
  const s2 = await p.evaluate(async (fx) => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const item = game.actors.get(fx.actorId).items.get(fx.raaId);
    const sheet = item.sheet; await sheet.render(true); await sleep(1200);
    const root = sheet.element; const strip = root.querySelector(".summary"); const line = root.querySelector(".cp-weapon-statline");
    const r = { strip: (strip?.textContent || "").replace(/\s+/g, " ").trim(), line: (line?.textContent || "").replace(/\s+/g, " ").trim(), title: line?.getAttribute("title") ?? null };
    await sheet.close(); return r;
  }, fx);
  check(/^Shotgun \(Autoshotgun\)/.test(s2.strip), "§2 the strip still opens with the type and attack type", JSON.stringify(s2.strip));
  check(s2.line === `WA −1 · 4D6 · (00) · ${fx.raaSys.shotsLeft}/20 · ROF 2/10 · ST · 50 m`, "§2 the strip carries the book's line, the corrections' 2/10 included", JSON.stringify(s2.line));
  check(/Weapon Accuracy −1/.test(s2.title ?? "") && /Reliability standard/.test(s2.title ?? ""), "§2 the strip's hover spells the words", JSON.stringify(s2.title));

  // §3 + §4 the Combat tab rows
  const s3 = await p.evaluate(async (fx) => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const actor = game.actors.get(fx.actorId); const sheet = actor.sheet; await sheet.render(true); await sleep(1500);
    const root = sheet.element;
    const tab = root.querySelector('nav a[data-tab="combat"], .sheet-tabs a[data-tab="combat"]'); if (tab) { tab.click(); await sleep(600); }
    const row = (id) => { const r = root.querySelector(`.fire-weapon[data-item-id="${id}"]`); const l = r?.querySelector(".cp-weapon-statline"); return { present: !!r, line: (l?.textContent || "").replace(/\s+/g, " ").trim(), title: l?.getAttribute("title") ?? null, clipped: l ? l.scrollWidth > l.clientWidth + 1 : null, rowWidth: r ? Math.round(r.getBoundingClientRect().width) : 0 }; };
    const out = { raa: row(fx.raaId), knife: row(fx.knifeId), cw: row(fx.cwId), sheetWidth: Math.round(root.getBoundingClientRect().width) };
    await sheet.close(); return out;
  }, fx);
  check(s3.raa.present && s3.raa.line === `Autoshotgun · WA −1 · 4D6 · (00) · ${fx.raaSys.shotsLeft}/20 · ROF 2/10 · ST · 50 m`, "§3 the Combat tab row prints the attack type and the book's line", JSON.stringify(s3.raa));
  check(/Weapon Accuracy −1/.test(s3.raa.title ?? "") && /20 of 20 shots loaded|of 20 shots loaded/.test(s3.raa.title ?? ""), "§3 the row's hover spells the words", JSON.stringify(s3.raa.title));
  check(s3.knife.present && s3.knife.line === "Melee · WA 0 · 1D6 · VR", "§4 a melee weapon's row prints no ammunition, shots, rate or range", JSON.stringify(s3.knife));
  const cwExpectedParts = fx.cwBlock ? [fx.cwBlock.damage].filter(Boolean) : [];
  check(s3.cw.present && cwExpectedParts.every(part => s3.cw.line.includes(String(part).trim())), "§4 a cyberweapon's row prints its own work-block's line", JSON.stringify({ line: s3.cw.line, block: fx.cwBlock }));
  check(s3.raa.clipped === false, "§3 at the sheet's default width the line is not clipped", JSON.stringify({ clipped: s3.raa.clipped, rowWidth: s3.raa.rowWidth, sheetWidth: s3.sheetWidth }));
} finally {
  const cl = await p.evaluate(async () => {
    for (const app of [...foundry.applications.instances.values()]) { try { if (/__PW__/.test(app.title ?? "")) await app.close({ animate: false }); } catch {} }
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    return { actors: game.actors.filter(a => a.name.startsWith("__PW__")).length };
  }).catch(e => ({ err: String(e) }));
  console.log("cleanup:", JSON.stringify(cl));
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e) && !/Failed to initialize Item/.test(e));
check(moduleErrors.length === 0, "§5 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

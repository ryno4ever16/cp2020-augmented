/** Combat-tracker ACTION COUNT: who sees it, who may clear it (table reports 2026-11-04: players saw only their own
 *  figures' actions spent; no control cleared a count). Two seats on :30004 — the GM builds an encounter with an NPC
 *  (count 2) and a figure OWNED by Test User 1 (count 1); the player's tracker must show BOTH badges, a clear control
 *  only on the owned row, and the Manual Action ➕ only on the owned row while it acts; clicking the clear control
 *  empties the count in one write. The GM clears the NPC's. Red-first; wording names mechanisms.
 *  Run: node tests/cp2020-augmented-tracker-actions-visibility.mjs */
import { chromium } from "@playwright/test";
const BASE = process.env.FVTT_URL || "http://localhost:30004";
const GM_PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";
async function joinAs(page, match, passwords) {
  await page.goto(BASE + "/join", { waitUntil: "domcontentloaded" });
  const sel = page.locator('select[name="userid"]'); await sel.waitFor({ state: "visible", timeout: 30_000 });
  const users = await sel.locator("option").evaluateAll(o => o.map(x => ({ v: x.value, l: (x.textContent || "").trim() })).filter(x => x.v));
  const u = users.find(x => match.test(x.l)); if (!u) throw new Error("no user matching " + match);
  for (const pw of passwords) {
    await sel.selectOption(u.v); await page.locator('input[name="password"]').fill(pw);
    await Promise.all([page.waitForNavigation({ url: /\/game/, timeout: 15_000 }).catch(() => {}), page.locator('button[name="join"]').click()]);
    try { await page.waitForFunction(() => window.game?.ready === true, undefined, { timeout: 15_000 }); return u.l; }
    catch { await page.goto(BASE + "/join", { waitUntil: "domcontentloaded" }).catch(() => {}); await sel.waitFor({ state: "visible" }).catch(() => {}); }
  }
  throw new Error("could not join as " + u.l);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const checks = [];
const eq = (name, got, want) => checks.push({ name, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
const browser = await chromium.launch({ headless: true });
const errors = [];
const gm = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
const pl = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
for (const [n, p] of [["gm", gm], ["pl", pl]]) { p.on("pageerror", e => errors.push(n + " pageerror: " + e.message)); p.on("console", m => { if (m.type() === "error") errors.push(n + " console: " + m.text().slice(0, 200)); }); }
let S = {};
// Read the tracker rows as a client sees them: badge text + which module controls each row carries.
const readRows = (page) => page.evaluate(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const scan = () => {
    const rows = {}; const seen = [];
    for (const li of document.querySelectorAll("#combat li.combatant, .combat-sidebar li.combatant, .combat-tracker li.combatant")) {
      // The NAME element only — a grouped selector hands back the `.token-name` container (document order), whose
      // text carries the badges and controls too, and the key then never matches.
      const nameEl = li.querySelector(".token-name h4") ?? li.querySelector(".token-name .name") ?? li.querySelector(".token-name strong");
      const name = (nameEl?.textContent ?? "").trim();
      seen.push(name);
      if (!/__PW__TAV/.test(name)) continue;
      rows[name.replace(/^__PW__TAV\s*/, "").trim()] = {
        badge: li.querySelector(".cp-action-count-badge")?.textContent?.trim() ?? null,
        clear: !!li.querySelector(".cp-clear-action-btn"),
        add: !!li.querySelector(".cp-add-action-btn"),
        active: li.classList.contains("active"),
      };
    }
    return { rows, seen };
  };
  // The sidebar renders its tabs lazily: open the tab, force a render, then poll for the fixture rows.
  try { ui.sidebar?.changeTab?.("combat", "primary"); } catch (_e) { /* older sidebar API */ }
  try { ui.sidebar?.tabs?.combat?.activate?.(); } catch (_e) { /* ignore */ }
  let last = null;
  for (let i = 0; i < 16; i++) {
    await ui.combat?.render(true);
    await sleep(500);
    last = scan();
    if (Object.keys(last.rows).length >= 2) break;
  }
  return { ...last.rows, _seen: last.seen, _penaltyOn: game.settings.get("cp2020-augmented", "multiActionPenaltyEnabled") };
});
try {
  await joinAs(gm, /gamemaster/i, [GM_PW]);
  await gm.waitForFunction(() => window.canvas?.ready === true, undefined, { timeout: 60_000 });
  S = await gm.evaluate(async () => {
    const SCOPE = "cp2020-augmented";
    const player = game.users.find(u => /Test User 1/i.test(u.name));
    if (!player) return { error: "no Test User 1" };
    // The badge renders only while the penalty rule is on (its world switch): force it for the run, restore after.
    const penaltyWas = game.settings.get(SCOPE, "multiActionPenaltyEnabled");
    if (penaltyWas !== true) await game.settings.set(SCOPE, "multiActionPenaltyEnabled", true);
    const scene = canvas.scene;
    for (const c of game.combats.filter(c => c.combatants.some(x => /__PW__TAV/.test(x.name ?? "")))) await c.delete().catch(() => {});
    for (const t of scene.tokens.filter(t => /__PW__TAV/.test(t.name ?? ""))) await t.delete().catch(() => {});
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__TAV"))) await a.delete().catch(() => {});
    const npc = await Actor.create({ name: "__PW__TAV Npc", type: "npc" });
    const pc = await Actor.create({ name: "__PW__TAV Owned", type: "character", ownership: { default: 0, [player.id]: 3 } });
    const gs = scene.grid.size, sx = scene.dimensions.sceneX, sy = scene.dimensions.sceneY;
    const [tN, tP] = await scene.createEmbeddedDocuments("Token", [
      { name: npc.name, actorId: npc.id, actorLink: true, x: sx + 5 * gs, y: sy + 9 * gs },
      { name: pc.name, actorId: pc.id, actorLink: true, x: sx + 7 * gs, y: sy + 9 * gs }]);
    const combat = await Combat.create({ scene: scene.id, active: true });
    await combat.createEmbeddedDocuments("Combatant", [
      { tokenId: tN.id, actorId: npc.id, sceneId: scene.id, initiative: 20 },
      { tokenId: tP.id, actorId: pc.id, sceneId: scene.id, initiative: 10 }]);
    await combat.startCombat();
    const nIdx = combat.turns.findIndex(c => c.actorId === npc.id); if (nIdx >= 0 && combat.turn !== nIdx) await combat.update({ turn: nIdx });
    await npc.update({ [`flags.${SCOPE}.actionCount`]: 2, [`flags.${SCOPE}.actionCountRound`]: combat.round });
    await pc.update({ [`flags.${SCOPE}.actionCount`]: 1, [`flags.${SCOPE}.actionCountRound`]: combat.round });
    return { combatId: combat.id, npcId: npc.id, pcId: pc.id, round: combat.round, npcActs: combat.combatant?.actorId === npc.id, penaltyWas };
  });
  if (S.error) throw new Error(S.error);
  eq("§0 fixture: the encounter is started on the NPC's turn with both counts stamped for this round", [S.round >= 1, S.npcActs], [true, true]);
  // Harness guard: the fixture rows must be on the GM's tracker before anything is asserted about them.
  const gmRows0 = await readRows(gm);
  eq("§0 harness: both fixture rows render on the GM's tracker (penalty rule on)", [!!gmRows0.Npc, !!gmRows0.Owned, gmRows0._penaltyOn], [true, true, true]);

  // ── the GM's own tracker: both badges, both clear controls, ➕ on the acting row only ─────────────────────────
  const gmRows = await readRows(gm);
  eq("§1 GM sees the NPC's count badge (×2) and the owned figure's (×1)", [gmRows.Npc?.badge?.startsWith("×2"), gmRows.Owned?.badge?.startsWith("×1")], [true, true]);
  eq("§1 GM has a clear control on both rows and ➕ on the acting (NPC) row only", [gmRows.Npc?.clear, gmRows.Owned?.clear, gmRows.Npc?.add, gmRows.Owned?.add], [true, true, true, false]);

  // ── the player's tracker: the COUNT is everyone's, the CONTROLS are the owner's ──────────────────────────────
  await joinAs(pl, /Test User 1/i, ["", GM_PW]);
  await pl.waitForFunction(() => window.game?.ready === true && window.game.combat?.started === true, undefined, { timeout: 30_000 });
  const plRows = await readRows(pl);
  eq("§2 the player sees the NPC's actions spent (a figure they do not own) — the badge is not behind the control gate", plRows.Npc?.badge?.startsWith("×2"), true);
  eq("§2 the player sees their own figure's badge", plRows.Owned?.badge?.startsWith("×1"), true);
  eq("§2 the player has NO clear control and NO ➕ on the NPC's row (not theirs)", [plRows.Npc?.clear, plRows.Npc?.add], [false, false]);
  eq("§2 the player has the clear control on their own row, and no ➕ while it is not acting", [plRows.Owned?.clear, plRows.Owned?.add], [true, false]);

  // ── the player clears their own count: one write empties count + stamp; the badge is gone on re-render ─────
  // The real DOM click event on the control (dispatched on the element, so a collapsed sidebar cannot swallow it).
  const clickClear = (page, rowName) => page.evaluate((rowName) => {
    // The same name-element chain the row reader uses (the tracker's name element differs by core build).
    const nameOf = (li) => (li.querySelector(".token-name h4") ?? li.querySelector(".token-name .name") ?? li.querySelector(".token-name strong"))?.textContent ?? "";
    const li = [...document.querySelectorAll("#combat li.combatant, .combat-sidebar li.combatant, .combat-tracker li.combatant")]
      .find(li => nameOf(li).includes(rowName));
    const btn = li?.querySelector(".cp-clear-action-btn");
    if (!btn) return { found: false };
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    return { found: true, actorId: btn.dataset.actorId ?? null, combatantId: btn.dataset.combatantId ?? null };
  }, rowName);
  const plClick = await clickClear(pl, "__PW__TAV Owned");
  const plClickable = plClick.found === true;
  await sleep(1200);
  const afterPlClear = await gm.evaluate(({ pcId }) => { const a = game.actors.get(pcId); return { count: a.getFlag("cp2020-augmented", "actionCount") ?? null, stamp: a.getFlag("cp2020-augmented", "actionCountRound") ?? null }; }, S);
  eq("§3 the owner's clear control removed the count AND its round stamp", { clicked: plClickable, ...afterPlClear }, { clicked: true, count: null, stamp: null });
  const plRows2 = await readRows(pl);
  eq("§3 the owned row shows no badge afterwards; the NPC's count is untouched", [plRows2.Owned?.badge ?? null, plRows2.Npc?.badge?.startsWith("×2")], [null, true]);

  // ── the GM clears the NPC's ───────────────────────────────────────────────────────────────────────────────
  const gmClick = await clickClear(gm, "__PW__TAV Npc");
  const gmClickable = gmClick.found === true;
  await sleep(1200);
  const afterGmClear = await gm.evaluate(({ npcId }) => { const a = game.actors.get(npcId); return a.getFlag("cp2020-augmented", "actionCount") ?? null; }, S);
  eq("§4 the GM's clear control empties the NPC's count", { clicked: gmClickable, count: afterGmClear }, { clicked: true, count: null });

  // ── the owned figure's turn: the player now gets ➕ on their row (the acting-row rule, kept by ruling 11-05) ──
  await gm.evaluate(async ({ combatId, pcId }) => { const c = game.combats.get(combatId); const i = c.turns.findIndex(t => t.actorId === pcId); if (i >= 0) await c.update({ turn: i }); }, S);
  await sleep(800);
  const plRows3 = await readRows(pl);
  eq("§5 on their own figure's turn the player has ➕ on that row and still none on the NPC's", [plRows3.Owned?.add, plRows3.Npc?.add], [true, false]);
} catch (e) { checks.push({ name: "no throw", ok: false, got: String(e?.stack || e) }); }
finally {
  await gm.evaluate(async (s) => {
    const c = game.combats.get(s?.combatId); await c?.delete().catch(() => {});
    for (const t of canvas.scene.tokens.filter(t => /__PW__TAV/.test(t.name ?? ""))) await t.delete().catch(() => {});
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__TAV"))) await a.delete().catch(() => {});
    if (s?.penaltyWas !== undefined && s.penaltyWas !== true) await game.settings.set("cp2020-augmented", "multiActionPenaltyEnabled", s.penaltyWas).catch(() => {});
  }, S).catch(() => {});
  checks.push({ name: "0 console errors", ok: errors.length === 0, got: errors.slice(0, 5) });
  const pass = checks.filter(c => c.ok).length, fail = checks.length - pass;
  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : "  got=" + JSON.stringify(c.got) + (c.want !== undefined ? " want=" + JSON.stringify(c.want) : "")}`);
  console.log(`\nRESULT: ${fail === 0 ? "ALL GREEN" : "FAIL"}  ${pass}/${checks.length}`);
  await browser.close();
  process.exit(fail ? 1 : 0);
}

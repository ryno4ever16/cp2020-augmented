/**
 * THE PATTERN PREVIEW NAMES ITS VICTIMS — who is inside the corridor, live, before the click.
 *
 * Table report (2026-12-14): the shotgun pattern is the book's (1/2/3 m by range band, any part of a figure's
 * square inside counts), and at close range two adjacent figures are both hit only when the 1 m strip straddles the
 * line between them — book-true, unintuitive, and the preview never said who was inside. The rule is unchanged;
 * the preview now answers the question on screen, with the SAME overlap test the planted pattern resolves by.
 * The fixture reads the viewed scene's grid distance (the 1 m strip is 1/distance squares wide) and seats the bystander
 * half a square clear of the row strip on any grid — a 0.5 m-square assumption missed the bench's 1 m squares by a pixel.
 *   §1 aiming the strip onto a figure: the victims line names it and counts one; the module reports its id
 *   §2 a figure beside the strip is not named; the shooter is never named
 *   §3 the strip swung across both figures names both and counts two
 *   §4 aimed at nobody: the line says so and the count is zero
 *   §5 cancelling the aim removes the victims line with the readout
 *   §6 0 module console errors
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

let fx = null;
try {
  fx = await p.evaluate(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const scene = canvas.scene; const gs = scene.grid.size;
    // The 1 m CLOSE strip is 1/distance squares wide: one square on the bench scene's 1 m grid, two on the gym's 0.5 m grid.
    // Beside sits half a square clear of the row strip whatever the grid: 1.5 squares down on 1 m squares, 2 on 0.5 m.
    const mPerSq = Number(scene.grid.distance) || 1;
    const dySq = 0.5 / mPerSq + 1;
    for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__"))) await t.delete().catch(() => {});
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    const mk = async (name) => (await Actor.create({ name, type: "character" })).id;
    const x0 = scene.dimensions.sceneX + 6 * gs, y0 = scene.dimensions.sceneY + 6 * gs;
    // The shooter at (0,0); Downrange 4 squares to the right on the same row (in a 1 m strip aimed along the row);
    // Beside 4 squares right and dySq down: half a square clear of that strip, and inside a strip swung onto the midpoint
    // between the two by a quarter-square or more on either grid (a bystander a full square further down sat 1 px outside
    // the swung strip on 1 m squares — a rounding call that read as a product red in the 2026-12-25 battery).
    const madeToks = await scene.createEmbeddedDocuments("Token", [
      { name: "__PW__ Shooter", actorId: await mk("__PW__ Shooter"), actorLink: true, x: x0, y: y0 },
      { name: "__PW__ Downrange", actorId: await mk("__PW__ Downrange"), actorLink: true, x: x0 + 4 * gs, y: y0 },
      { name: "__PW__ Beside", actorId: await mk("__PW__ Beside"), actorLink: true, x: x0 + 4 * gs, y: y0 + dySq * gs },
    ]);
    // Resolved by NAME: createEmbeddedDocuments does not return the documents in input order, and a destructure
    // here handed the preview the wrong figure as its shooter (the line then named the shooter and missed the aim).
    const tokNamed = (n) => madeToks.find(t => t.name === n);
    const shooter = tokNamed("__PW__ Shooter"), down = tokNamed("__PW__ Downrange"), beside = tokNamed("__PW__ Beside");
    await sleep(700);
    const placement = await import("/modules/cp2020-augmented/module/combat/spread-placement.js");
    window.__PWV = {
      placement, sleep, gs, dySq, mPerSq,
      ids: { shooter: shooter.id, down: down.id, beside: beside.id },
      toClient(wx, wy) { const q = canvas.stage.worldTransform.apply(new PIXI.Point(wx, wy)); return { x: q.x, y: q.y }; },
      async aimAt(wx, wy) { const c = this.toClient(wx, wy); window.dispatchEvent(new PointerEvent("pointermove", { clientX: c.x, clientY: c.y, bubbles: true })); await sleep(200); },
      victims() { return document.querySelector(".cp-spread-preview-victims")?.textContent?.replace(/\s+/g, " ").trim() ?? null; },
      caught() { return typeof placement.spreadPreviewCaughtIds === "function" ? placement.spreadPreviewCaughtIds() : null; },
      center(id) { const t = canvas.tokens.get(id); return { x: t.center.x, y: t.center.y }; },
    };
    return { drawn: ["shooter", "down", "beside"].every(k => !!canvas.tokens.get(window.__PWV.ids[k])), api: typeof placement.spreadPreviewCaughtIds === "function", sceneName: scene.name, mPerSq, dySq };
  });
  check(fx.drawn, "fixture: three figures drawn on the viewed scene", JSON.stringify({ scene: fx.sceneName, mPerSq: fx.mPerSq, besideDownSq: fx.dySq }));
  check(fx.api, "§0 the preview exposes who it has caught", `spreadPreviewCaughtIds: ${fx.api}`);

  const r = await p.evaluate(async () => {
    const V = window.__PWV; const out = {};
    const shooterTok = canvas.tokens.get(V.ids.shooter);
    // Arm straight from the module, as the fire control does: medium band 2 m wide is the Core default; the weapon
    // range keeps every aim here in the CLOSE band (1 m strip) so a single row is one strip.
    const gesture = V.placement.armSpreadPreview({ shooterToken: shooterTok, weaponName: "__PW__ Scattergun", widths: {}, rangeM: 50 });
    await V.sleep(400);
    out.armed = V.placement.spreadPreviewActive();
    // §1 onto Downrange
    const d = V.center(V.ids.down); await V.aimAt(d.x, d.y);
    out.s1 = { text: V.victims(), caught: V.caught() };
    // §3 swing the strip down onto both: aim at the midpoint between Downrange's centre and Beside's (4 right, dySq/2
    // down from the shooter's centre) — each figure's square then overlaps the 1 m strip on either grid.
    const s = V.center(V.ids.shooter);
    await V.aimAt(s.x + 4 * V.gs, s.y + (V.dySq / 2) * V.gs);
    out.s3 = { text: V.victims(), caught: V.caught() };
    // §4 nobody: aim the other way
    await V.aimAt(s.x - 4 * V.gs, s.y - 4 * V.gs);
    out.s4 = { text: V.victims(), caught: V.caught() };
    // §5 cancel
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const settled = await gesture; await V.sleep(300);
    out.s5 = { settled, active: V.placement.spreadPreviewActive(), victimsGone: V.victims() === null, readoutGone: !document.querySelector(".cp-spread-preview-readout") };
    return out;
  });
  check(r.armed === true, "fixture: the preview is armed");
  // The strip runs to the band's reach across the shared bench scene, so a standing figure far downrange may be named
  // too: the legs read the FIXTURE subset of the names, and check the count against everything the line names.
  const pw = (t) => (String(t ?? "").match(/__PW__ \w+/g) || []).sort();
  const countOf = (t) => Number((String(t ?? "").match(/^(\d+) in the pattern/) || [])[1]);
  const named = (t) => t && /:/.test(t) ? t.split(":")[1].split(",").map(x => x.trim()).filter(Boolean).length : 0;
  check(Array.isArray(r.s1.caught) && r.s1.caught.length >= 1 && countOf(r.s1.text) === r.s1.caught.length && named(r.s1.text) === r.s1.caught.length, "§1 aimed onto a figure: the count equals the figures caught and named", JSON.stringify(r.s1));
  check(pw(r.s1.text).join() === "__PW__ Downrange", "§1 the victims line names Downrange and no other fixture", JSON.stringify(r.s1.text));
  check(!/__PW__ Beside/.test(r.s1.text ?? "") && !/__PW__ Shooter/.test(r.s1.text ?? ""), "§2 a figure beside the strip is not named, and the shooter never is", JSON.stringify(r.s1.text));
  check(Array.isArray(r.s3.caught) && r.s3.caught.length >= 2 && pw(r.s3.text).join() === "__PW__ Beside,__PW__ Downrange" && countOf(r.s3.text) === r.s3.caught.length, "§3 the strip swung across both figures names both (and never the shooter), counting what it names", JSON.stringify(r.s3));
  check(Array.isArray(r.s4.caught) && typeof r.s4.text === "string" && pw(r.s4.text).length === 0 && (r.s4.caught.length === 0 ? /nobody in the pattern/.test(r.s4.text) : countOf(r.s4.text) === r.s4.caught.length), "§4 aimed away from every fixture: none named; an empty strip says nobody", JSON.stringify(r.s4));
  check(r.s5.settled === null && r.s5.active === false && r.s5.victimsGone && r.s5.readoutGone, "§5 cancelling removes the victims line with the readout", JSON.stringify(r.s5));
} finally {
  const cl = await p.evaluate(async () => {
    try { (await import("/modules/cp2020-augmented/module/combat/spread-placement.js")).cancelSpreadPreview(); } catch {}
    const scene = canvas.scene;
    for (const t of scene.tokens.filter(t => t.name?.startsWith("__PW__"))) await t.delete().catch(() => {});
    for (const a of game.actors.filter(a => a.name.startsWith("__PW__"))) await a.delete().catch(() => {});
    return { actors: game.actors.filter(a => a.name.startsWith("__PW__")).length };
  }).catch(e => ({ err: String(e) }));
  console.log("cleanup:", JSON.stringify(cl));
}

const moduleErrors = errors.filter(e => /cp2020-augmented/.test(e) && !/Failed to initialize Item/.test(e));
check(moduleErrors.length === 0, "§6 0 module console errors", moduleErrors.slice(0, 3).join(" | "));
await b.close();
console.log(fail ? `RESULT: ${fail} FAIL` : "RESULT: ALL PASS");
process.exit(fail ? 1 : 0);

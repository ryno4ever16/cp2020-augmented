/**
 * IP TRACKER — the redesigned pipeline (queue → pending → banked).
 *
 * One spec for the whole tracker rework, in the order a GM meets it:
 *   1. Apply ONLY applies. It banks pending and starts a new throttle cycle; it never touches the
 *      queue, so a row nobody ruled on is still there afterwards (and a roll that lands mid-Apply
 *      cannot be eaten). Discarding rows is its own control, with a count in the confirmation.
 *   2. Repeat rolls of the same skill by the same character COALESCE into one row with a count; the
 *      row opens to the individual rolls, each of which can be pruned; the award stays at group level.
 *   3. Layout: the pipeline strip's live counts, the queue's pre-filled amount + Enter-to-award, the
 *      balances accordion and its filter box, and the Simple-mode shape (no queue section).
 *   4. The footer states the connected-GM condition for queueing.
 *
 * Run from the module's tests/:
 *   FVTT_URL=http://localhost:30004 FVTT_RIG_PASSWORD=cp2020-v14-rig node cp2020-augmented-ip-tracker.mjs
 */
import { chromium } from "@playwright/test";

const BASE = process.env.FVTT_URL || "http://localhost:30004";
const GM_PW = process.env.FVTT_RIG_PASSWORD || "cp2020-v14-rig";

async function joinAs(page, match, passwords) {
  await page.goto(BASE + "/join", { waitUntil: "domcontentloaded" });
  const sel = page.locator('select[name="userid"]');
  await sel.waitFor({ state: "visible", timeout: 60_000 });
  const users = await sel.locator("option").evaluateAll((o) => o.map((x) => ({ v: x.value, l: (x.textContent || "").trim() })).filter((x) => x.v));
  const u = users.find((x) => match.test(x.l));
  if (!u) throw new Error("no matching user");
  for (const pw of passwords) {
    await sel.selectOption(u.v);
    await page.locator('input[name="password"]').fill(pw);
    await Promise.all([
      page.waitForNavigation({ url: /\/game/, timeout: 20_000 }).catch(() => {}),
      page.locator('button[name="join"]').click(),
    ]);
    try { await page.waitForFunction(() => window.game?.ready === true, undefined, { timeout: 60_000 }); return; } catch {}
  }
  throw new Error("could not join");
}

function report(title, checks) {
  console.log(`\n${title}\n` + checks.map(c => `  [${c.pass ? "PASS" : "FAIL"}] ${String(c.name).padEnd(62)} got=${c.got}`).join("\n"));
  return checks.filter(c => !c.pass).length;
}

const browser = await chromium.launch({ headless: true });
let failures = 0;
try {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e?.message || e)));
  page.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text()); });
  await joinAs(page, /^gamemaster$/i, [GM_PW]);

  /* ------------------------------------------------------------------ */
  /*  Section 1 — Apply banks pending and leaves the queue alone         */
  /* ------------------------------------------------------------------ */
  const S1 = await page.evaluate(async () => {
    const M = "/modules/cp2020-augmented/module";
    const SCOPE = "cp2020-augmented";
    const out = { checks: [] };
    const ok = (name, cond, got) => out.checks.push({ name, pass: !!cond, got });
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const waitFor = async (fn, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch {} await sleep(40); } return null; };
    const queue = () => game.settings.get(SCOPE, "ipQueue") || [];
    const seededRow = (actor, skill, total, ip) => ({
      id: foundry.utils.randomID(), actorId: actor.id, skillId: skill.id, actorName: actor.name,
      skillName: skill.name, total, ip, success: false, ts: Date.now(),
    });

    let actor = null, app = null, prev = {};
    try {
      const IP = await import(`${M}/ip/ip.js`);
      const T = await import(`${M}/ip/tracker.js`);
      for (const k of ["ipQueue", "ipRawTracking", "ipAwardModel", "ipThrottle", "ipThrottleCounts"]) prev[k] = game.settings.get(SCOPE, k);
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await game.settings.set(SCOPE, "ipAwardModel", "manual");
      await game.settings.set(SCOPE, "ipThrottle", "off");
      await IP.resetThrottle();
      await game.settings.set(SCOPE, "ipQueue", []);

      for (const x of game.actors.filter(x => x.name === "__PW__ IP Pipeline")) await x.delete().catch(() => {});
      // A PLAYER character: the tracker follows actors a player owns (ip.js isTrackedActor) — an unowned
      // fixture reports nothing, which is the rule, not a harness fault.
      const playerId = game.users.find(u => !u.isGM)?.id ?? null;
      actor = await Actor.create({ name: "__PW__ IP Pipeline", type: "character", ownership: playerId ? { default: 0, [playerId]: 3 } : { default: 0 } });
      ok("fixture is owned by a player (the tracked set)", actor.hasPlayerOwner === true, actor.hasPlayerOwner);
      const skills = actor.items.filter(i => i.type === "skill");
      const [sA, sB, sC] = skills;
      ok("fixture carries three distinct skills", !!(sA && sB && sC), skills.length);

      // Three un-ruled rows + one skill already holding pending IP.
      await game.settings.set(SCOPE, "ipQueue", [seededRow(actor, sA, 11, 0), seededRow(actor, sB, 12, 0), seededRow(actor, sC, 13, 0)]);
      await sA.setFlag(SCOPE, "ipPending", 7);
      await sA.setFlag(SCOPE, "ip", 3);

      app = new T.IpTracker();
      await app.render(true);
      await sleep(600);
      const before = queue().length;
      ok("tracker opens with the three seeded rows", before === 3, before);

      const applyBtn = app.element?.querySelector('[data-action="ipApply"]');
      ok("tracker paints an Apply control", !!applyBtn, !!applyBtn);
      applyBtn?.click();
      await sleep(900);

      const after = queue();
      ok("Apply leaves every queued row in place", after.length === 3, `${before}→${after.length}`);
      const skillA = actor.items.get(sA.id);
      ok("Apply moves pending into banked", IP.bankForSkill(skillA) === 10, IP.bankForSkill(skillA));
      ok("Apply zeroes the pending bucket", IP.pendingForSkill(skillA) === 0, IP.pendingForSkill(skillA));

      // Throttle cycle: the counter resets on Apply even though the queue is untouched.
      await game.settings.set(SCOPE, "ipThrottle", "hardcap");
      await IP.resetThrottle();
      const g1 = await IP.awardPending(actor, actor.items.get(sB.id), 5);
      const g2 = await IP.awardPending(actor, actor.items.get(sB.id), 5);
      ok("first award of a cycle is granted", g1 === true, g1);
      ok("second award of the same cycle is refused", g2 === false, g2);
      app.element?.querySelector('[data-action="ipApply"]')?.click();
      await sleep(900);
      const g3 = await IP.awardPending(actor, actor.items.get(sB.id), 5);
      ok("Apply starts a fresh throttle cycle (award granted again)", g3 === true, g3);
      ok("queue still intact after the second Apply", queue().length === 3, queue().length);
      await game.settings.set(SCOPE, "ipThrottle", "off");
      await IP.resetThrottle();

      // A roll that lands between the award pass and Apply must survive.
      const rows = queue();
      await IP.resolveQueueRow(rows[0].id);
      await sleep(400);
      await IP.recordSkillRoll({ actorId: actor.id, skillId: sC.id, actorName: actor.name, skillName: sC.name, total: 19 });
      const fresh = await waitFor(() => queue().find(r => r.total === 19 || (r.rolls || []).some(x => x.total === 19)));
      ok("a roll recorded after the award pass is queued", !!fresh, fresh?.id);
      app.element?.querySelector('[data-action="ipApply"]')?.click();
      await sleep(900);
      const survivor = queue().find(r => r.id === fresh?.id);
      ok("the late roll survives Apply (no silent discard)", !!survivor, !!survivor);

      // The Clear control: names the count, and only then empties.
      const q = queue();
      const clearBtn = app.element?.querySelector('[data-action="ipClear"]');
      ok("tracker paints a Clear-queue control", !!clearBtn, !!clearBtn);
      clearBtn?.click();
      const dlg1 = await waitFor(() => [...document.querySelectorAll(".application")].find(el => el.querySelector('button[data-action="no"], button[data-action="yes"]')));
      const text1 = dlg1?.textContent || "";
      ok("the confirmation states the exact row count", new RegExp(`\\b${q.length}\\b`).test(text1), `${q.length} in "${text1.replace(/\s+/g, " ").trim().slice(0, 90)}"`);
      ok("the confirmation resolves (no raw key leakage)", !text1.includes("CYBERPUNK."), !text1.includes("CYBERPUNK."));
      dlg1?.querySelector('button[data-action="no"]')?.click();
      await sleep(600);
      ok("declining the confirmation keeps every row", queue().length === q.length, queue().length);

      app.element?.querySelector('[data-action="ipClear"]')?.click();
      const dlg2 = await waitFor(() => [...document.querySelectorAll(".application")].find(el => el.querySelector('button[data-action="yes"]')));
      dlg2?.querySelector('button[data-action="yes"]')?.click();
      await sleep(900);
      ok("confirming Clear empties the queue", queue().length === 0, queue().length);
    } catch (e) { out.error = e?.stack || e?.message || String(e); }
    finally {
      try { if (app) await app.close(); } catch {}
      try { if (actor) await actor.delete(); } catch {}
      try { const IP = await import("/modules/cp2020-augmented/module/ip/ip.js"); await IP.resetThrottle(); } catch {}
      for (const [k, v] of Object.entries(prev)) { try { if (v !== undefined) await game.settings.set("cp2020-augmented", k, v); } catch {} }
    }
    return out;
  });
  if (S1.error) { console.error("IN-PAGE ERROR (section 1):", S1.error); failures++; }
  failures += report("1 — Apply banks pending, the queue is left alone, Clear is its own control", S1.checks);

  /* ------------------------------------------------------------------ */
  /*  Section 2 — repeat rolls coalesce; the row opens; rolls prune       */
  /* ------------------------------------------------------------------ */
  const S2 = await page.evaluate(async () => {
    const M = "/modules/cp2020-augmented/module";
    const SCOPE = "cp2020-augmented";
    const out = { checks: [] };
    const ok = (name, cond, got) => out.checks.push({ name, pass: !!cond, got });
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const queue = () => game.settings.get(SCOPE, "ipQueue") || [];

    let actor = null, app = null, prev = {};
    try {
      const IP = await import(`${M}/ip/ip.js`);
      const T = await import(`${M}/ip/tracker.js`);
      for (const k of ["ipQueue", "ipRawTracking", "ipAwardModel", "ipThrottle", "ipThrottleCounts", "ipNeglectMuted"]) prev[k] = game.settings.get(SCOPE, k);
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await game.settings.set(SCOPE, "ipAwardModel", "manual");
      await game.settings.set(SCOPE, "ipThrottle", "diminishing");
      await game.settings.set(SCOPE, "ipNeglectMuted", true);      // the pile-up prompt is not under test here
      await IP.resetThrottle();
      await game.settings.set(SCOPE, "ipQueue", []);

      for (const x of game.actors.filter(x => x.name === "__PW__ IP Coalesce")) await x.delete().catch(() => {});
      const playerId = game.users.find(u => !u.isGM)?.id ?? null;
      actor = await Actor.create({ name: "__PW__ IP Coalesce", type: "character", ownership: playerId ? { default: 0, [playerId]: 3 } : { default: 0 } });
      const [sA, sB] = actor.items.filter(i => i.type === "skill");

      const record = async (skill, total) => {
        await IP.recordSkillRoll({ actorId: actor.id, skillId: skill.id, actorName: actor.name, skillName: skill.name, total });
        await sleep(30);
      };

      // Three rolls of ONE skill, one roll of another.
      await record(sA, 14); await record(sA, 21); await record(sA, 9);
      await record(sB, 17);

      const q = queue();
      ok("three repeats of one skill make ONE row", q.filter(r => r.skillId === sA.id).length === 1, q.filter(r => r.skillId === sA.id).length);
      ok("a different skill keeps its own row", q.length === 2, q.length);
      const grouped = q.find(r => r.skillId === sA.id);
      ok("the row carries all three rolls", (grouped?.rolls || []).length === 3, (grouped?.rolls || []).length);
      ok("each stored roll carries its own total", (grouped?.rolls || []).map(r => r.total).sort((a, b) => a - b).join(",") === "9,14,21", (grouped?.rolls || []).map(r => r.total).join(","));

      app = new T.IpTracker();
      await app.render(true);
      await sleep(600);
      // The tracked set is PLAYER characters (ip.js isTrackedActor): an actor no player owns never queues, and
      // the manual-add pick-list offers the same set — the referee's NPC rolls used to fill both.
      {
        const npc = await Actor.create({ name: "__PW__ IP Coalesce NPC", type: "npc" });
        try {
          const [nSkill] = npc.items.filter(i => i.type === "skill");
          await IP.recordSkillRoll({ actorId: npc.id, skillId: nSkill.id, actorName: npc.name, skillName: nSkill.name, total: 15 });
          await sleep(300);
          ok("an actor no player owns never queues (the tracked set is player characters)", !queue().some(r => r.actorId === npc.id), queue().filter(r => r.actorId === npc.id).length);
          ok("isTrackedActor: a player-owned actor is tracked, an unowned one is not", IP.isTrackedActor(actor) === true && IP.isTrackedActor(npc) === false, `${IP.isTrackedActor(actor)}/${IP.isTrackedActor(npc)}`);
          const manual = await app._manualAdd();
          await sleep(500);
          const options = [...(manual?.element?.querySelectorAll('select[name="actor"] option') ?? [])].map(o => o.value);
          ok("the manual-add list offers the player character and not the unowned NPC", options.includes(actor.id) && !options.includes(npc.id), JSON.stringify({ n: options.length, pc: options.includes(actor.id), npc: options.includes(npc.id) }));
          // The destination offers the GENERAL POOL beside the actor's skills in every mode (table request 2026-11-05:
          // pooled and per-skill awards were never available together); an award sent there lands on the pool.
          const mroot = manual?.element;
          const actorSel = mroot?.querySelector('select[name="actor"]');
          if (actorSel) { actorSel.value = actor.id; actorSel.dispatchEvent(new Event("change")); await sleep(250); }
          const destSel = mroot?.querySelector('select[name="skill"]');
          const hasPool = !!destSel?.querySelector('option[value="__pool__"]');
          const skillOpts = destSel ? destSel.querySelectorAll("option").length - 1 : 0;
          const poolBefore = IP.poolForActor(actor);
          if (destSel) {
            destSel.value = "__pool__";
            const amt = mroot.querySelector('input[name="amount"]'); if (amt) amt.value = "2";
            mroot.querySelector('button[data-action="add"]')?.click();
            await sleep(700);
          }
          ok("manual add: the destination select offers the general pool AND the actor's skills", hasPool && skillOpts > 0, JSON.stringify({ hasPool, skillOpts }));
          ok("manual add to the pool: the actor's pool grows by the amount", IP.poolForActor(actor) === poolBefore + 2, `${poolBefore} → ${IP.poolForActor(actor)}`);
          try { await manual?.close({ animate: false }); } catch {}
        } finally { await npc.delete().catch(() => {}); }
      }
      const root = app.element;
      const rowEl = root?.querySelector(`.cp-ip-row[data-row-id="${grouped.id}"]`);
      const label = rowEl?.querySelector(".cp-ip-row-label")?.textContent?.replace(/\s+/g, " ").trim();
      ok("the collapsed row shows a count", /×\s*3/.test(label || ""), label);
      ok("the collapsed row shows no aggregate figure", !/\(\d+\)/.test(label || ""), label);
      ok("the collapsed row prints its totals inline, newest first", /\(9 · 21 · 14\)/.test(label || ""), label);

      const single = root?.querySelector(`.cp-ip-row[data-row-id="${q.find(r => r.skillId === sB.id).id}"] .cp-ip-row-label`)?.textContent?.replace(/\s+/g, " ").trim();
      ok("a one-roll row still shows its total inline", /\(17\)/.test(single || ""), single);
      ok("a one-roll row shows no count", !/×/.test(single || ""), single);

      // Newest activity first: the single roll of skill B landed last, so it heads the list.
      const order = [...(root?.querySelectorAll(".cp-ip-row") || [])].map(el => el.dataset.rowId);
      ok("rows are ordered newest activity first", order[0] === q.find(r => r.skillId === sB.id).id, order.join(","));

      // The row opens to its individual rolls, newest first.
      const rollsBox = rowEl?.querySelector(".cp-ip-row-rolls");
      ok("the rolls list starts collapsed", rollsBox?.classList.contains("cp-hidden") === true, rollsBox?.className);
      rowEl?.querySelector(".cp-ip-row-label")?.click();
      await sleep(400);
      const openBox = app.element?.querySelector(`.cp-ip-row[data-row-id="${grouped.id}"] .cp-ip-row-rolls`);
      ok("clicking the row opens the rolls list", openBox?.classList.contains("cp-hidden") === false, openBox?.className);
      const totals = [...(openBox?.querySelectorAll(".cp-ip-roll-total") || [])].map(el => el.textContent.trim());
      ok("the open row lists every individual roll", totals.length === 3, totals.join(","));
      ok("the rolls are listed newest first", totals.join(",") === "9,21,14", totals.join(","));
      const ages = [...(openBox?.querySelectorAll(".cp-ip-roll-age") || [])].map(el => el.textContent.trim());
      ok("each roll carries a time reading", ages.length === 3 && ages.every(a => a.length > 0), ages.join(" | "));

      // Pruning one roll out of the group.
      const pruneTarget = [...(openBox?.querySelectorAll(".cp-ip-roll") || [])].find(el => el.querySelector(".cp-ip-roll-total")?.textContent.trim() === "21");
      pruneTarget?.querySelector(".cp-ip-roll-prune")?.click();
      await sleep(700);
      const after = queue().find(r => r.id === grouped.id);
      ok("pruning drops that one roll", (after?.rolls || []).length === 2, (after?.rolls || []).length);
      ok("the pruned total is the one that left", !(after?.rolls || []).some(r => r.total === 21), (after?.rolls || []).map(r => r.total).join(","));
      const label2 = app.element?.querySelector(`.cp-ip-row[data-row-id="${grouped.id}"] .cp-ip-row-label`)?.textContent?.replace(/\s+/g, " ").trim();
      ok("the count follows the prune", /×\s*2/.test(label2 || ""), label2);

      // One award for the whole group: one typed amount, one throttle count.
      await IP.resetThrottle();
      const amountField = app.element?.querySelector(`.cp-ip-row[data-row-id="${grouped.id}"] .cp-ip-amount`);
      ok("the group carries exactly one amount field", app.element?.querySelectorAll(`.cp-ip-row[data-row-id="${grouped.id}"] .cp-ip-amount`).length === 1, app.element?.querySelectorAll(`.cp-ip-row[data-row-id="${grouped.id}"] .cp-ip-amount`).length);
      ok("no per-roll award control exists", !app.element?.querySelector(`.cp-ip-row[data-row-id="${grouped.id}"] .cp-ip-roll [data-action="ipAward"]`), !!app.element?.querySelector(`.cp-ip-row[data-row-id="${grouped.id}"] .cp-ip-roll [data-action="ipAward"]`));
      if (amountField) { amountField.value = "6"; amountField.dispatchEvent(new Event("change", { bubbles: true })); }
      await sleep(300);
      app.element?.querySelector(`.cp-ip-row[data-row-id="${grouped.id}"] [data-action="ipAward"]`)?.click();
      await sleep(900);
      const skillA = actor.items.get(sA.id);
      ok("the group awards the typed amount once", IP.pendingForSkill(skillA) === 6, IP.pendingForSkill(skillA));
      const counts = game.settings.get(SCOPE, "ipThrottleCounts") || {};
      ok("the group consumes exactly one throttle count", Number(counts[sA.id]) === 1, counts[sA.id]);
      ok("awarding removes the whole group row", !queue().some(r => r.id === grouped.id), queue().length);

      // Pruning the last roll of a group removes the row entirely.
      await record(sA, 5); await record(sA, 8);
      await sleep(200);
      await app.render(false);
      await sleep(400);
      const g2 = queue().find(r => r.skillId === sA.id);
      for (const roll of [...(g2?.rolls || [])]) await IP.pruneQueueRoll(g2.id, roll.id);
      await sleep(600);
      ok("pruning the last roll removes the row", !queue().some(r => r.id === g2?.id), queue().length);

      // The cap counts ROWS, so repeat rolls of one skill can no longer evict anybody.
      await game.settings.set(SCOPE, "ipQueue", []);
      const others = actor.items.filter(i => i.type === "skill").slice(2, 5);
      for (const s of others) await record(s, 11);
      const before = queue().length;
      for (let i = 0; i < 105; i++) await IP.recordSkillRoll({ actorId: actor.id, skillId: sA.id, actorName: actor.name, skillName: sA.name, total: 10 + i });
      await sleep(500);
      const spam = queue();
      ok("105 repeats of one skill occupy a single row", spam.filter(r => r.skillId === sA.id).length === 1, spam.filter(r => r.skillId === sA.id).length);
      // The history behind a row is CAPPED at the newest fifty (server-impact audit 2026-09-19: the queue is a
      // world setting rewritten and broadcast on every roll; the row cap bounded rows, never rolls).
      const spreeRolls = spam.find(r => r.skillId === sA.id)?.rolls || [];
      ok("that row holds the newest fifty of the 105, not all of them", spreeRolls.length === IP.ROLLS_PER_ROW_MAX && IP.ROLLS_PER_ROW_MAX === 50, spreeRolls.length);
      ok("…oldest dropped, newest kept, the row's total is the newest", spreeRolls[0]?.total === 65 && spreeRolls[49]?.total === 114 && spam.find(r => r.skillId === sA.id)?.total === 114, JSON.stringify([spreeRolls[0]?.total, spreeRolls[49]?.total]));
      ok("no other row was evicted by the repeats", spam.length === before + 1, `${before}→${spam.length}`);
    } catch (e) { out.error = e?.stack || e?.message || String(e); }
    finally {
      try { if (app) await app.close(); } catch {}
      try { if (actor) await actor.delete(); } catch {}
      try { const IP = await import("/modules/cp2020-augmented/module/ip/ip.js"); await IP.resetThrottle(); } catch {}
      for (const [k, v] of Object.entries(prev)) { try { if (v !== undefined) await game.settings.set("cp2020-augmented", k, v); } catch {} }
    }
    return out;
  });
  if (S2.error) { console.error("IN-PAGE ERROR (section 2):", S2.error); failures++; }
  failures += report("2 — Repeat rolls coalesce, the row opens to them, rolls prune", S2.checks);

  /* ------------------------------------------------------------------ */
  /*  Section 3 — the window: pipeline strip, queue first, balances       */
  /* ------------------------------------------------------------------ */
  const S3 = await page.evaluate(async () => {
    const M = "/modules/cp2020-augmented/module";
    const SCOPE = "cp2020-augmented";
    const out = { checks: [] };
    const ok = (name, cond, got) => out.checks.push({ name, pass: !!cond, got });
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const queue = () => game.settings.get(SCOPE, "ipQueue") || [];
    const num = (el) => Number(el?.textContent?.replace(/[^\d-]/g, ""));

    let actor = null, other = null, app = null, prev = {};
    try {
      const IP = await import(`${M}/ip/ip.js`);
      const T = await import(`${M}/ip/tracker.js`);
      for (const k of ["ipQueue", "ipRawTracking", "ipAwardModel", "ipThrottle", "ipThrottleCounts", "ipAutoBaselineAmount", "ipNeglectMuted"]) prev[k] = game.settings.get(SCOPE, k);
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await game.settings.set(SCOPE, "ipAwardModel", "manual");
      await game.settings.set(SCOPE, "ipThrottle", "off");
      await game.settings.set(SCOPE, "ipNeglectMuted", true);
      await IP.resetThrottle();
      await game.settings.set(SCOPE, "ipQueue", []);

      for (const nm of ["__PW__ IP Layout", "__PW__ IP Layout Two"]) for (const x of game.actors.filter(x => x.name === nm)) await x.delete().catch(() => {});
      const playerId = game.users.find(u => !u.isGM)?.id ?? null;
      const owned = playerId ? { default: 0, [playerId]: 3 } : { default: 0 };
      actor = await Actor.create({ name: "__PW__ IP Layout", type: "character", ownership: owned });
      other = await Actor.create({ name: "__PW__ IP Layout Two", type: "character", ownership: owned });
      const skills = actor.items.filter(i => i.type === "skill");
      const [sA, sB, sC] = skills;
      const oSkill = other.items.filter(i => i.type === "skill")[0];

      // Balances state: banked + pending on one character, a pool on the other.
      await sA.setFlag(SCOPE, "ip", 25);
      await sB.setFlag(SCOPE, "ip", 5);
      await sB.setFlag(SCOPE, "ipPending", 3);
      await oSkill.setFlag(SCOPE, "ip", 8);
      await other.setFlag(SCOPE, "ipPool", 4);

      for (const s of [sA, sB, sC]) await IP.recordSkillRoll({ actorId: actor.id, skillId: s.id, actorName: actor.name, skillName: s.name, total: 15 });
      await sleep(300);

      app = new T.IpTracker();
      await app.render(true);
      await sleep(700);
      const root = () => app.element;

      // (c) the pipeline strip.
      const strip = root()?.querySelector(".cp-ip-pipeline");
      ok("the window carries a pipeline strip", !!strip, !!strip);
      ok("the strip counts the queued rows", num(strip?.querySelector(".cp-ip-pipe-queued")) === queue().length, `${num(strip?.querySelector(".cp-ip-pipe-queued"))} vs ${queue().length}`);
      ok("the strip counts pending IP", num(strip?.querySelector(".cp-ip-pipe-pending")) === 3, num(strip?.querySelector(".cp-ip-pipe-pending")));
      ok("the strip counts banked IP", num(strip?.querySelector(".cp-ip-pipe-banked")) === 38, num(strip?.querySelector(".cp-ip-pipe-banked")));
      ok("the strip reads left to right through the pipeline", strip?.querySelectorAll(".cp-ip-pipe-arrow").length === 2, strip?.querySelectorAll(".cp-ip-pipe-arrow").length);
      ok("the pool joins the strip after the banks with a plus, not an arrow", strip?.querySelectorAll(".cp-ip-pipe-join").length === 1 && !!strip?.querySelector(".cp-ip-pipe-join + .cp-ip-pipe-pool"), strip?.querySelectorAll(".cp-ip-pipe-join").length);

      // (a) the queue is the section that grows, and it scrolls rather than pushing the footer out.
      const queueBox = root()?.querySelector(".cp-ip-queue");
      const balBox = root()?.querySelector(".cp-ip-balances");
      const footer = root()?.querySelector(".cp-ip-footer");
      ok("the queue section is present in RAW mode", !!queueBox, !!queueBox);
      const contentRect = root()?.querySelector(".window-content")?.getBoundingClientRect();
      const footRect = footer?.getBoundingClientRect();
      ok("the footer sits inside the window", !!footRect && !!contentRect && footRect.bottom <= contentRect.bottom + 1, `${Math.round(footRect?.bottom)} vs ${Math.round(contentRect?.bottom)}`);
      ok("the queue is the taller of the two lists", queueBox?.clientHeight > balBox?.clientHeight, `${queueBox?.clientHeight} vs ${balBox?.clientHeight}`);

      // Pre-filled amount + Enter awards the row (manual model).
      const firstRow = root()?.querySelector(".cp-ip-row");
      const firstAmt = firstRow?.querySelector(".cp-ip-amount");
      firstAmt.value = "4";
      firstAmt.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(200);
      firstAmt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await sleep(900);
      const rowSkillId = firstRow.dataset.rowId;
      ok("Enter awards the row it was typed into", !queue().some(r => r.id === rowSkillId), queue().length);
      const awarded = [sA, sB, sC].map(s => IP.pendingForSkill(actor.items.get(s.id))).reduce((a, b) => a + b, 0);
      ok("the awarded figure reached pending", awarded === 4 + 3, awarded);          // +3 was already pending on sB
      await sleep(200);
      const nextRow = root()?.querySelector(".cp-ip-row");
      const nextAmt = nextRow?.querySelector(".cp-ip-amount");
      ok("the next row arrives pre-filled with the last figure typed",
        nextAmt?.value === "4" && nextRow?.dataset?.rowId !== rowSkillId, `${nextAmt?.value} on ${nextRow?.dataset?.rowId === rowSkillId ? "the SAME row" : "a fresh row"}`);

      // (b) the balances accordion: collapsed, then opened, with the header carrying the totals.
      const block = root()?.querySelector(`.cp-ip-bal-block[data-actor-id="${actor.id}"]`);
      const skillsBox = block?.querySelector(".cp-ip-bal-skills");
      ok("each character is one collapsed line", skillsBox?.classList.contains("cp-hidden") === true, skillsBox?.className);
      ok("the header names the character", block?.querySelector(".cp-ip-bal-toggle")?.textContent?.includes(actor.name), block?.querySelector(".cp-ip-bal-toggle")?.textContent?.trim());
      ok("the header totals what the character has banked", num(block?.querySelector(".cp-ip-bal-sum")) === 30, num(block?.querySelector(".cp-ip-bal-sum")));
      ok("the header carries the pool field", !!block?.querySelector(".cp-ip-pool"), block?.querySelector(".cp-ip-pool")?.value);
      block?.querySelector(".cp-ip-bal-toggle")?.click();
      await sleep(300);
      ok("clicking the header opens the skill rows", skillsBox?.classList.contains("cp-hidden") === false, skillsBox?.className);
      const carrying = actor.items.filter(i => i.type === "skill" && (IP.bankForSkill(i) > 0 || IP.pendingForSkill(i) > 0)).length;
      ok("the opened character lists exactly its skills carrying IP", block?.querySelectorAll(".cp-ip-bal-skill").length === carrying, `${block?.querySelectorAll(".cp-ip-bal-skill").length} vs ${carrying}`);

      // The filter box, over characters and over skills.
      const filter = root()?.querySelector(".cp-ip-filter");
      ok("the balances carry a filter box", !!filter, !!filter);
      filter.value = "Layout Two";
      filter.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(200);
      const otherBlock = root()?.querySelector(`.cp-ip-bal-block[data-actor-id="${other.id}"]`);
      ok("filtering by character hides the others", block?.classList.contains("cp-hidden") === true, block?.className);
      ok("filtering by character keeps the match", otherBlock?.classList.contains("cp-hidden") === false, otherBlock?.className);

      const skillName = actor.items.get(sA.id).name;
      filter.value = skillName;
      filter.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(200);
      ok("filtering by skill keeps the character holding it", root()?.querySelector(`.cp-ip-bal-block[data-actor-id="${actor.id}"]`)?.classList.contains("cp-hidden") === false, "shown");
      const shownSkills = [...(root()?.querySelectorAll(`.cp-ip-bal-block[data-actor-id="${actor.id}"] .cp-ip-bal-skill`) || [])].filter(el => !el.classList.contains("cp-hidden"));
      ok("filtering by skill shows only that skill", shownSkills.length === 1 && shownSkills[0].dataset.skillName === skillName, shownSkills.map(el => el.dataset.skillName).join(","));
      ok("a skill match opens the character it belongs to", root()?.querySelector(`.cp-ip-bal-block[data-actor-id="${actor.id}"] .cp-ip-bal-skills`)?.classList.contains("cp-hidden") === false, "open");
      filter.value = "";
      filter.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(200);
      ok("clearing the filter restores every character", ![...root().querySelectorAll(".cp-ip-bal-block")].some(el => el.classList.contains("cp-hidden")), "all shown");

      // The window survives a width change with its strip on one line and its footer in view.
      // Re-query: several re-renders have replaced the nodes captured at the top of this section.
      const stripH = root()?.querySelector(".cp-ip-pipeline")?.getBoundingClientRect().height;
      await app.setPosition({ width: 900 });
      await sleep(400);
      const wide = app.element?.querySelector(".cp-ip-pipeline")?.getBoundingClientRect().height;
      const wideFoot = app.element?.querySelector(".cp-ip-footer")?.getBoundingClientRect();
      const wideContent = app.element?.querySelector(".window-content")?.getBoundingClientRect();
      ok("the pipeline strip stays one line when the window widens", Math.abs(wide - stripH) < 4, `${Math.round(stripH)}→${Math.round(wide)}`);
      ok("the footer stays in view when the window widens", wideFoot.bottom <= wideContent.bottom + 1, `${Math.round(wideFoot.bottom)} vs ${Math.round(wideContent.bottom)}`);
      await app.setPosition({ width: 560 });
      await sleep(300);

      // The auto-baseline model: a row arrives already worth the baseline.
      await game.settings.set(SCOPE, "ipAwardModel", "autoBaseline");
      await game.settings.set(SCOPE, "ipAutoBaselineAmount", 2);
      await game.settings.set(SCOPE, "ipQueue", []);
      await IP.recordSkillRoll({ actorId: actor.id, skillId: sC.id, actorName: actor.name, skillName: sC.name, total: 16 });
      await sleep(400);
      await app.render(false);
      await sleep(500);
      const autoRow = app.element?.querySelector(".cp-ip-row");
      ok("an auto-baseline row arrives ticked as a success", autoRow?.querySelector(".cp-ip-success")?.checked === true, autoRow?.querySelector(".cp-ip-success")?.checked);
      ok("its bonus field stays a bonus, at zero", autoRow?.querySelector(".cp-ip-amount")?.value === "0", autoRow?.querySelector(".cp-ip-amount")?.value);
      const beforeC = IP.pendingForSkill(actor.items.get(sC.id));
      autoRow?.querySelector('[data-action="ipAward"]')?.click();
      await sleep(900);
      ok("awarding it grants exactly the baseline", IP.pendingForSkill(actor.items.get(sC.id)) - beforeC === 2, IP.pendingForSkill(actor.items.get(sC.id)) - beforeC);

      // (d) Simple mode: no queue section at all.
      await game.settings.set(SCOPE, "ipRawTracking", false);
      await app.render(false);
      await sleep(600);
      ok("Simple mode drops the whole queue section", !app.element?.querySelector(".cp-ip-queue"), !!app.element?.querySelector(".cp-ip-queue"));
      ok("Simple mode paints no queue rows", !app.element?.querySelector(".cp-ip-row"), !!app.element?.querySelector(".cp-ip-row"));
      ok("Simple mode drops the queued step from the strip", !app.element?.querySelector(".cp-ip-pipe-queued"), !!app.element?.querySelector(".cp-ip-pipe-queued"));
      ok("Simple mode keeps the balances ledger", !!app.element?.querySelector(".cp-ip-balances"), !!app.element?.querySelector(".cp-ip-balances"));

      // (4) The connected-GM condition is stated permanently, in both modes.
      const offlineSimple = app.element?.querySelector(".cp-ip-footer-offline")?.textContent?.trim();
      ok("Simple mode still states the connected-GM condition", /\bGM\b/.test(offlineSimple || "") && /connect/i.test(offlineSimple || ""), offlineSimple);
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await app.render(false);
      await sleep(500);
      const offlineRaw = app.element?.querySelector(".cp-ip-footer-offline")?.textContent?.trim();
      ok("RAW mode states the connected-GM condition in the footer", offlineRaw === offlineSimple && !!offlineRaw, offlineRaw);
      ok("the footer line resolves (no raw key leakage)", !(offlineRaw || "CYBERPUNK.").includes("CYBERPUNK."), offlineRaw);
      const foot = app.element?.querySelector(".cp-ip-footer")?.textContent || "";
      ok("the footer describes Apply as releasing pending IP", /Apply/.test(foot) && /pending/i.test(foot), foot.slice(0, 80));
    } catch (e) { out.error = e?.stack || e?.message || String(e); }
    finally {
      try { if (app) await app.close(); } catch {}
      try { if (actor) await actor.delete(); } catch {}
      try { if (other) await other.delete(); } catch {}
      try { const IP = await import("/modules/cp2020-augmented/module/ip/ip.js"); await IP.resetThrottle(); } catch {}
      for (const [k, v] of Object.entries(prev)) { try { if (v !== undefined) await game.settings.set("cp2020-augmented", k, v); } catch {} }
    }
    return out;
  });
  if (S3.error) { console.error("IN-PAGE ERROR (section 3):", S3.error); failures++; }
  failures += report("3 — Pipeline strip, queue-first layout, balances accordion and filter", S3.checks);

  /* ------------------------------------------------------------------ */
  /*  Section 4 — a second GM's window drives coalesced rows by relay     */
  /* ------------------------------------------------------------------ */
  // Every queue write funnels through the ACTIVE GM so two clients can't clobber the world setting.
  // The rework added two mutations to that path (prune a roll, clear the queue) and changed the shape
  // of the rows the old ones act on, so the relay is re-proven from a second GM's window.
  const S4 = { checks: [] };
  let pageB = null;
  try {
    await page.evaluate(async () => {
      for (const u of game.users.filter(u => u.name === "__PW__GM2")) await u.delete().catch(() => {});
      await User.create({ name: "__PW__GM2", role: 4 });
    });
    pageB = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    pageB.on("pageerror", (e) => pageErrors.push("B: " + String(e?.message || e)));
    pageB.on("console", (m) => { if (m.type() === "error") pageErrors.push("B: " + m.text()); });
    await joinAs(pageB, /^__PW__GM2$/, [""]);

    const roles = {
      a: await page.evaluate(() => ({ id: game.user.id, active: game.users.activeGM?.id === game.user.id })),
      b: await pageB.evaluate(() => ({ id: game.user.id, active: game.users.activeGM?.id === game.user.id })),
    };
    S4.checks.push({ name: "exactly one of the two GM clients is the active GM", pass: roles.a.active !== roles.b.active, got: `A=${roles.a.active} B=${roles.b.active}` });
    const host = roles.a.active ? page : pageB;      // owns the world-setting writes
    const guest = roles.a.active ? pageB : page;     // must reach them by relay

    // Fixture + three coalesced rolls, built on the active GM's client.
    const ids = await host.evaluate(async () => {
      const SCOPE = "cp2020-augmented";
      const IP = await import("/modules/cp2020-augmented/module/ip/ip.js");
      for (const x of game.actors.filter(x => x.name === "__PW__ IP Relay")) await x.delete().catch(() => {});
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await game.settings.set(SCOPE, "ipAwardModel", "manual");
      await game.settings.set(SCOPE, "ipThrottle", "off");
      await game.settings.set(SCOPE, "ipNeglectMuted", true);
      await game.settings.set(SCOPE, "ipQueue", []);
      const playerId = game.users.find(u => !u.isGM)?.id ?? null;
      const actor = await Actor.create({ name: "__PW__ IP Relay", type: "character", ownership: playerId ? { default: 0, [playerId]: 3 } : { default: 0 } });
      const [sA, sB] = actor.items.filter(i => i.type === "skill");
      for (const t of [12, 18, 7]) await IP.recordSkillRoll({ actorId: actor.id, skillId: sA.id, actorName: actor.name, skillName: sA.name, total: t });
      await IP.recordSkillRoll({ actorId: actor.id, skillId: sB.id, actorName: actor.name, skillName: sB.name, total: 20 });
      await new Promise(r => setTimeout(r, 400));
      return { actorId: actor.id, skillA: sA.id, skillB: sB.id };
    });

    // The guest's window drives: prune a roll, award the group, dismiss the other row.
    const guestOut = await guest.evaluate(async ({ actorId, skillA }) => {
      const SCOPE = "cp2020-augmented";
      const out = {};
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const waitFor = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch {} await sleep(60); } return null; };
      const T = await import("/modules/cp2020-augmented/module/ip/tracker.js");
      const app = new T.IpTracker();
      await app.render(true);
      await sleep(700);
      const q = () => game.settings.get(SCOPE, "ipQueue") || [];
      const group = q().find(r => r.skillId === skillA);
      out.groupSeen = (group?.rolls || []).length;
      const rowEl = app.element?.querySelector(`.cp-ip-row[data-row-id="${group.id}"]`);
      out.countPainted = rowEl?.querySelector(".cp-ip-row-count")?.textContent?.trim();

      rowEl?.querySelector(".cp-ip-row-label")?.click();
      await sleep(200);
      rowEl?.querySelector(".cp-ip-roll .cp-ip-roll-prune")?.click();
      out.afterPrune = (await waitFor(() => { const g = q().find(r => r.id === group.id); return (g?.rolls || []).length === 2 ? g : null; })) ? 2 : (q().find(r => r.id === group.id)?.rolls || []).length;

      const live = app.element?.querySelector(`.cp-ip-row[data-row-id="${group.id}"]`);
      const amt = live?.querySelector(".cp-ip-amount");
      if (amt) { amt.value = "9"; amt.dispatchEvent(new Event("change", { bubbles: true })); }
      await sleep(300);
      app.element?.querySelector(`.cp-ip-row[data-row-id="${group.id}"] [data-action="ipAward"]`)?.click();
      out.groupGone = !!(await waitFor(() => !q().some(r => r.id === group.id)));

      const otherId = q()[0]?.id;
      app.element?.querySelector(`.cp-ip-row[data-row-id="${otherId}"] [data-action="ipSkip"]`)?.click();
      out.dismissed = !!(await waitFor(() => !q().some(r => r.id === otherId)));
      out.remaining = q().length;
      await app.close();
      return out;
    }, ids);

    const hostOut = await host.evaluate(async ({ actorId, skillA }) => {
      const IP = await import("/modules/cp2020-augmented/module/ip/ip.js");
      const actor = game.actors.get(actorId);
      return { pending: IP.pendingForSkill(actor.items.get(skillA)), queue: (game.settings.get("cp2020-augmented", "ipQueue") || []).length };
    }, ids);

    const push = (name, pass, got) => S4.checks.push({ name, pass, got });
    push("the second window sees the coalesced group", guestOut.groupSeen === 3, guestOut.groupSeen);
    push("the second window paints the count", guestOut.countPainted === "×3", guestOut.countPainted);
    push("pruning a roll from the second window lands", guestOut.afterPrune === 2, guestOut.afterPrune);
    push("awarding the group from the second window lands", guestOut.groupGone === true, guestOut.groupGone);
    push("the award reached pending on the active GM's client", hostOut.pending === 9, hostOut.pending);
    push("dismissing a row from the second window lands", guestOut.dismissed === true, guestOut.dismissed);
    push("both clients agree the queue is empty", guestOut.remaining === 0 && hostOut.queue === 0, `guest=${guestOut.remaining} host=${hostOut.queue}`);
  } catch (e) {
    console.error("IN-PAGE ERROR (section 4):", e?.stack || e?.message || e);
    failures++;
  } finally {
    try {
      await page.evaluate(async () => {
        for (const x of game.actors.filter(x => x.name === "__PW__ IP Relay")) await x.delete().catch(() => {});
        for (const u of game.users.filter(u => u.name === "__PW__GM2")) await u.delete().catch(() => {});
      });
    } catch {}
    try { if (pageB) await pageB.context().close(); } catch {}
  }
  failures += report("4 — A second GM's window drives coalesced rows through the relay", S4.checks);

  /* ------------------------------------------------------------------ */
  /*  Section 5 — the pile-up prompt actually loads and opens            */
  /*  It is reached only by a LAZY import from ip.js (the ip.js↔tracker.js */
  /*  cycle), so nothing in the battery had ever executed the file. This   */
  /*  drives it through that same specifier: render, read the off-ramps    */
  /*  it exists to offer, and dismiss without taking any of them.          */
  /* ------------------------------------------------------------------ */
  const S5 = await page.evaluate(async () => {
    const checks = [];
    const push = (name, pass, got) => checks.push({ name, pass, got });
    const SCOPE = "cp2020-augmented";
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const prev = {};
    for (const k of ["ipRawTracking", "ipNeglectMuted"]) prev[k] = game.settings.get(SCOPE, k);
    try {
      // The specifier ip.js itself uses (module/ip/ip.js: `await import("../dialog/ip-neglect.js")`).
      const N = await import("/modules/cp2020-augmented/module/dialog/ip-neglect.js");
      push("the prompt module loads through the same lazy path its caller uses",
        typeof N.showIpNeglectNudge === "function", typeof N.showIpNeglectNudge);

      // It blocks on the dialog, so it is started and then read — never awaited before the dismiss.
      const opened = N.showIpNeglectNudge(7);
      let dlg = null;
      for (let i = 0; i < 60 && !dlg; i++) {
        await sleep(100);
        dlg = Object.values(ui.windows ?? {}).find(w => w?.element?.querySelector?.(".cp-ip-neglect-mute"))
           ?? [...(foundry.applications.instances?.values?.() ?? [])].find(w => w?.element?.querySelector?.(".cp-ip-neglect-mute"));
      }
      push("driving it once renders the prompt", !!dlg, !!dlg);
      const root = dlg?.element ?? null;
      const text = root?.textContent ?? "";
      push("the prompt names the size of the backlog it is nudging about", /\b7\b/.test(text), text.slice(0, 90));
      // The window FRAME contributes its own controls (close, toggleControls) — the off-ramps under
      // test are the dialog's own footer buttons, so the header is excluded.
      const actions = [...(root?.querySelectorAll("button[data-action]") ?? [])]
        .filter(b => !b.closest(".window-header")).map(b => b.dataset.action).sort();
      push("all three off-ramps are on the prompt itself",
        JSON.stringify(actions) === JSON.stringify(["clear", "off", "open"]), JSON.stringify(actions));
      push("no raw localization key leaked into the prompt", !/CYBERPUNK\./.test(text), /CYBERPUNK\./.test(text));
      push("it opens modal, so it cannot be left sitting behind the tracker", dlg?.options?.modal === true, dlg?.options?.modal);
      const muteBox = root?.querySelector(".cp-ip-neglect-mute");
      push("the do-not-ask control is present and starts unticked",
        !!muteBox && muteBox.checked === false, `${!!muteBox}/${muteBox?.checked}`);

      // Dismissed, not answered: closing takes none of the three off-ramps, so no setting moves.
      await dlg.close();
      await opened;
      await sleep(300);
      push("dismissing resolves the call rather than leaving it hanging", true, "resolved");
      push("NEGATIVE: a dismissal takes none of the off-ramps — raw tracking and the mute are unmoved",
        game.settings.get(SCOPE, "ipRawTracking") === prev.ipRawTracking
        && game.settings.get(SCOPE, "ipNeglectMuted") === prev.ipNeglectMuted,
        `${game.settings.get(SCOPE, "ipRawTracking")}/${game.settings.get(SCOPE, "ipNeglectMuted")}`);
      push("NEGATIVE: and nothing was left on screen",
        !document.querySelector(".cp-ip-neglect-mute"), !!document.querySelector(".cp-ip-neglect-mute"));
    } catch (e) {
      push("section 5 ran to completion", false, String(e?.message ?? e));
    } finally {
      for (const [k, v] of Object.entries(prev)) { try { await game.settings.set(SCOPE, k, v); } catch {} }
    }
    return { checks };
  });
  failures += report("5 — The IP pile-up prompt loads through its lazy path and opens", S5.checks);

  /* ── 6 — ⏪ THE PRESENCE SWITCH IS RETIRED (user order 2026-08-28) ────────────────────────────────
   * `ipHideUI` was the one setting whose whole job was to make this feature invisible. It is gone:
   * "on by default with no way to turn them off … users opt out by ignoring it and opt in by using
   * it. Hiding them behind settings just makes them easy to lose." The reader functions survive for
   * their callers — every call site is untouched — but they now answer unconditionally. These legs
   * pin the ABSENCE by value, the unconditional answers, and the outcome that used to hang on it. */
  const S6 = await page.evaluate(async () => {
    const SCOPE = "cp2020-augmented";
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const checks = [];
    const push = (name, pass, got) => checks.push({ name, pass: !!pass, got });
    try {
      const SET = game.settings.settings;
      push("the presence switch is gone from the settings registry, by key",
        !SET.has(`${SCOPE}.ipHideUI`), [...SET.keys()].filter(k => k.toLowerCase().includes("iphide")));
      push("reading it throws, which is what 'unregistered' means here", (() => {
        try { game.settings.get(SCOPE, "ip" + "HideUI"); return false; } catch { return true; }
      })(), null);
      const G = await import("/modules/cp2020-augmented/module/settings.js");
      push("the hide gate survives for its callers and answers false unconditionally",
        G.ipHideUI() === false, G.ipHideUI());
      push("so the presence gate answers true unconditionally", G.ipEnabled() === true, G.ipEnabled());
      push("the behaviour switch beside it is untouched — this retired presence, not tracking",
        SET.has(`${SCOPE}.ipRawTracking`), null);
      // Comments stripped first: the retirement's own ⏪ note names the dead key on purpose, and a raw
      // substring search would red against the record of the change rather than against the change.
      const src = await (await fetch("/modules/cp2020-augmented/module/settings-sections.js")).text();
      const liveRows = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
      push("it is gone from the settings page's own section rows", !liveRows.includes("ipHideUI"), null);
      // The outcome that used to hang on it: the GM's directory control for the tracker.
      await ui.actors.render(true);
      await sleep(500);
      const btn = document.querySelector(".cp2020ae-ip-tracker-btn");
      push("the GM's IP tracker control is in the Actors directory, with no switch to ask", !!btn, null);
      push("and its label is localized (no raw key leaked)",
        !!btn && !(btn.textContent || "").includes("CYBERPUNK."), btn?.textContent);
    } catch (e) {
      push("section 6 ran to completion", false, String(e?.message ?? e));
    }
    return { checks };
  });
  failures += report("6 — The IP presence switch is retired; the feature is simply present", S6.checks);

  /* ------------------------------------------------------------------ */
  /*  Section 7 — the restored item-sheet IP field + resize geometry     */
  /*  (1.2.3: the vanilla sheet's Improvement Points box returns, wired  */
  /*  to the module's flag bank; owner-editable, mirroring vanilla.)     */
  /* ------------------------------------------------------------------ */
  const S7 = await page.evaluate(async () => {
    const M = "/modules/cp2020-augmented/module";
    const SCOPE = "cp2020-augmented";
    const checks = [];
    const push = (name, cond, got) => checks.push({ name, pass: !!cond, got });
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const waitFor = async (fn, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch {} await sleep(40); } return null; };

    let actor = null, prev = {};
    try {
      const T = await import(`${M}/ip/tracker.js`);
      const IP = await import(`${M}/ip/ip.js`);
      for (const k of ["ipRawTracking", "ipThrottle"]) prev[k] = game.settings.get(SCOPE, k);
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await game.settings.set(SCOPE, "ipThrottle", "off");

      // A window opened from config that asks for resize handles must actually grow them.
      const tracker = T.openIpTracker();
      await waitFor(() => tracker.rendered && tracker.element);
      push("tracker config asks the frame for resize handles", tracker.options.window?.resizable === true, JSON.stringify(tracker.options.window?.resizable));
      const tHandle = tracker.element.querySelector(".window-resize-handle, .window-resizable-handle, [data-action='resize']");
      push("tracker frame carries a resize handle element", !!tHandle, tHandle?.className);
      const tCS = getComputedStyle(tracker.element);
      push("tracker resize floor holds (min-width 420px)", tCS.minWidth === "420px", tCS.minWidth);
      push("tracker resize floor holds (min-height 340px)", tCS.minHeight === "340px", tCS.minHeight);

      // The manual-award dialog, opened the way the GM opens it (the toolbar control).
      tracker.element.querySelector('button[data-action="ipManual"]')?.click();
      const dlg = await waitFor(() => {
        for (const app of foundry.applications.instances.values()) {
          if (app?.options?.classes?.includes?.("cp-ip-manual-add") && app.rendered) return app;
        }
        return null;
      });
      push("the toolbar control opens the award dialog", !!dlg, dlg?.constructor?.name);
      push("dialog config asks for resize handles", dlg?.options?.window?.resizable === true, JSON.stringify(dlg?.options?.window?.resizable));
      push("dialog opens at a workable width (420px asked)", Number(dlg?.position?.width) === 420, dlg?.position?.width);
      const dCS = dlg ? getComputedStyle(dlg.element) : null;
      push("dialog resize floor holds (min-width 320px)", dCS?.minWidth === "320px", dCS?.minWidth);
      await dlg?.close();
      await tracker.close();

      // The skill's own sheet carries the restored Improvement Points box, wired to the flag bank.
      actor = await Actor.create({ name: "IP Field Probe", type: "character" });
      const [skill] = await actor.createEmbeddedDocuments("Item", [{ name: "Probe Craft", type: "skill", system: { level: 2, stat: "ref" } }]);
      await skill.setFlag(SCOPE, "ip", 3);
      await skill.sheet.render(true);
      await waitFor(() => skill.sheet.rendered && skill.sheet.element);
      const box = await waitFor(() => skill.sheet.element.querySelector('input[name="flags.cp2020-augmented.ip"]'));
      push("the skill sheet paints the Improvement Points box", !!box, box?.name);
      push("it shows the current bank", box?.value === "3", box?.value);
      const lbl = box?.closest(".field")?.querySelector("label");
      push("its label is localized (no raw key leaked)", !!lbl && !(lbl.textContent || "").includes("CYBERPUNK."), lbl?.textContent?.trim());
      push("it is owner-editable, mirroring vanilla (no readonly)", !!box && !box.hasAttribute("readonly"), box?.hasAttribute("readonly"));
      push("the base schema's own ip field stays unsurfaced", !skill.sheet.element.querySelector('input[name="system.ip"]'), null);

      // Typing lands on the flag bank through the sheet's own submit machinery, exactly.
      box.value = "12";
      box.dispatchEvent(new Event("change", { bubbles: true }));
      const bank = await waitFor(() => Number(skill.getFlag(SCOPE, "ip")) === 12 ? 12 : null);
      push("the typed figure lands as the skill's bank, exactly", bank === 12, skill.getFlag(SCOPE, "ip"));
      // The actor sheet's display payload reads the same store back.
      const disp = IP.ipDisplayForActor(actor);
      push("the display payload reads the new bank back", disp.bySkill[skill.id]?.banked === 12, disp.bySkill[skill.id]?.banked);
      await skill.sheet.close();
    } catch (e) {
      push("section 7 ran to completion", false, String(e?.message ?? e));
    } finally {
      try { await actor?.delete(); } catch {}
      for (const [k, v] of Object.entries(prev)) { try { await game.settings.set(SCOPE, k, v); } catch {} }
    }
    return { checks };
  });
  failures += report("7 — the restored item-sheet IP field + resize geometry", S7.checks);

  /*  Section 8 — the skill-level row's write path enforces the lock     */
  /* ------------------------------------------------------------------ */
  // The lock used to exist ONLY as a `readonly` attribute in skill.hbs; `canEditSkillLevels` had zero
  // callers, and the sheet's change handler wrote with no check at all. So any entry path that reached
  // the handler without the attribute — a macro, a paste/autofill, a re-render race — wrote straight
  // through a locked row. These legs drive exactly that: strip the attribute, dispatch a real change,
  // and read the DOCUMENT.
  const S8 = await page.evaluate(async () => {
    const SCOPE = "cp2020-augmented";
    const checks = [];
    const push = (name, pass, got) => checks.push({ name, pass: !!pass, got });
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    let actor = null, modeBefore = null;
    const warned = [];
    const origWarn = ui.notifications?.warn;
    try {
      const IP = await import("/modules/cp2020-augmented/module/ip/ip.js");
      modeBefore = game.settings.get(SCOPE, "ipSkillLockMode");
      await game.settings.set(SCOPE, "ipSkillLockMode", "owner");

      for (const x of game.actors.filter(x => x.name === "__PW__ IP RowGate")) await x.delete().catch(() => {});
      actor = await Actor.create({ name: "__PW__ IP RowGate", type: "character" });
      const skill = actor.items.filter(i => i.type === "skill" && !i.system?.isChipped)[0];
      push("fixture carries an editable skill row", !!skill, skill?.name);
      await skill.update({ "system.level": 0 });

      // Engage the lock through the module's own control, not by writing the flag by hand.
      if (!IP.ipLockState(actor).locked) await IP.toggleSkillLock(actor);
      await sleep(200);
      push("the lock is engaged under the owner tier", IP.ipLockState(actor).locked === true, IP.ipLockState(actor));
      push("the gate answers no", IP.canEditSkillLevels(actor) === false, IP.canEditSkillLevels(actor));

      await actor.sheet.render(true);
      await sleep(700);
      const rowOf = () => actor.sheet.element?.querySelector(`input.skill-level[data-skill-id="${skill.id}"]`);
      push("the row renders with the presentation hint intact (readonly)",
        rowOf()?.hasAttribute("readonly") === true, rowOf()?.outerHTML?.slice(0, 140));

      // THE REPRO: remove the attribute, type a number, dispatch the real change event.
      ui.notifications.warn = (m, ...rest) => { warned.push(String(m)); return origWarn?.call?.(ui.notifications, m, ...rest); };
      const row = rowOf();
      row.removeAttribute("readonly");
      row.value = "9";
      row.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(900);
      push("REFUSED: the stored level is unchanged after the dispatched change",
        Number(actor.items.get(skill.id)?.system?.level) === 0, actor.items.get(skill.id)?.system?.level);
      push("REFUSED: the refusal is announced", warned.length === 1, warned);
      push("REFUSED: the notice is localized and names the figure",
        warned.length === 1 && !warned[0].includes("CYBERPUNK.") && warned[0].includes(actor.name), warned[0]);
      push("REFUSED: the row is put back to the stored value, not left showing the refused number",
        rowOf()?.value === "0", rowOf()?.value);

      // POSITIVE: release the lock and the same gesture writes.
      await IP.toggleSkillLock(actor);
      await sleep(300);
      push("the gate answers yes once the lock is released", IP.canEditSkillLevels(actor) === true, IP.ipLockState(actor));
      await actor.sheet.render(true);
      await sleep(700);
      const openRow = rowOf();
      push("the row renders without the hint once unlocked", openRow?.hasAttribute("readonly") === false, openRow?.outerHTML?.slice(0, 140));
      const warnedBefore = warned.length;
      openRow.value = "7";
      openRow.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(900);
      push("ALLOWED: the same gesture writes the value under a permitting lock state",
        Number(actor.items.get(skill.id)?.system?.level) === 7, actor.items.get(skill.id)?.system?.level);
      push("ALLOWED: nothing is announced on a permitted write", warned.length === warnedBefore, warned.slice(warnedBefore));
    } catch (e) {
      push("section 8 ran to completion", false, String(e?.message ?? e));
    } finally {
      if (origWarn) ui.notifications.warn = origWarn;
      try { await actor?.sheet?.close(); } catch (e) { /* not open */ }
      try { if (modeBefore !== null) await game.settings.set(SCOPE, "ipSkillLockMode", modeBefore); } catch (e) { /* not set */ }
      try { await actor?.delete(); } catch (e) { /* gone */ }
    }
    return { checks };
  });
  failures += report("8 — The skill-level row's write path enforces the lock", S8.checks);


  // ── 9 — THE SKILL ROWS' COLUMNS HOLD STILL ACROSS IP STATES (table report 2026-11-18). The IP cluster at the
  //    end of a row used to be content-sized ("3/20" 48 px, "35/40 +5 pool ↑" 129 px) and the name label absorbed the
  //    difference, so the stat, chip, icons and level box slid by up to 80 px from row to row (the before-probe,
  //    import-staging/battery-logs/ip-rows/before.log: level box 717..797 within one grid column). The cluster is
  //    now a fixed-track grid (css .cp2020ae-ip-cluster). Rows are grouped by the grid column they sit in, and
  //    within a column every cell edge must agree — at the default width and at a wider one. ──
  const S9 = await page.evaluate(async () => {
    const SCOPE = "cp2020-augmented";
    const checks = [];
    const push = (name, pass, got) => checks.push({ name, pass: !!pass, got });
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    let actor = null; const prev = {};
    try {
      for (const k of ["ipRawTracking", "ipAwardModel", "ipShowPending"]) { try { prev[k] = game.settings.get(SCOPE, k); } catch (e) { prev[k] = undefined; } }
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await game.settings.set(SCOPE, "ipAwardModel", "manual");
      try { await game.settings.set(SCOPE, "ipShowPending", true); } catch (e) { /* key absent on this build */ }
      for (const x of game.actors.filter(x => x.name === "__PW__ IP RowGeom")) await x.delete().catch(() => {});
      actor = await Actor.create({ name: "__PW__ IP RowGeom", type: "character" });
      const byName = (n) => actor.items.find(i => i.type === "skill" && i.name === n);
      // [skill, level, banked, pending]: none · partial bank · affordable from the bank · bank + pool share · pending pip
      const plan = [["Handgun", 1, 0, 0], ["Rifle", 2, 3, 0], ["Stealth", 1, 10, 0], ["Athletics", 4, 35, 0], ["Brawling", 9, 12, 3]];
      for (const [n, lv, bank, pend] of plan) {
        const sk = byName(n); push(`fixture skill ${n} present`, !!sk, sk?.name); if (!sk) continue;
        await sk.update({ "system.level": lv });
        if (bank) await sk.setFlag(SCOPE, "ip", bank);
        if (pend) await sk.setFlag(SCOPE, "ipPending", pend);
      }
      await actor.setFlag(SCOPE, "ipPool", 10);
      await actor.sheet.render(true); await sleep(1200);
      const root = actor.sheet.element;
      const texts = () => Object.fromEntries(plan.map(([n]) => [n, root.querySelector(`.field.skill[data-item-id="${byName(n)?.id}"] .cp2020ae-ip-cluster`)?.textContent.replace(/\s+/g, " ").trim()]));
      const t = texts();
      push("the five rows show five different IP states", new Set(Object.values(t)).size === 5, JSON.stringify(t));
      push("the pending pip renders for the referee", /^\+3 /.test(t.Brawling ?? ""), t.Brawling);
      push("the pool share renders on the row the bank cannot cover alone", /\+5 pool/i.test(t.Athletics ?? ""), t.Athletics);
      const measure = (label) => {
        const rows = [...root.querySelectorAll(".field.skill")].filter(r => r.offsetParent !== null && !r.classList.contains("cp-hidden") && r.getBoundingClientRect().height > 0);
        const L = (el) => Math.round(el?.getBoundingClientRect().left ?? NaN), W = (el) => Math.round(el?.getBoundingClientRect().width ?? NaN);
        // group by the grid column the row sits in (its own left edge)
        const cols = new Map();
        for (const r of rows) { const k = L(r); if (!cols.has(k)) cols.set(k, []); cols.get(k).push(r); }
        push(`${label}: the list lays rows out in two grid columns`, cols.size === 2, [...cols.keys()].join(","));
        const spread = (els, pick) => { const v = els.map(pick).filter(Number.isFinite); return Math.max(...v) - Math.min(...v); };
        for (const [x, els] of cols) {
          push(`${label}: column @${x} — the level box sits at one x in every row (${els.length} rows)`, spread(els, r => L(r.querySelector("input.skill-level"))) <= 1, spread(els, r => L(r.querySelector("input.skill-level"))));
          push(`${label}: column @${x} — the edit/delete controls sit at one x in every row`, spread(els, r => L(r.querySelector(".item-controls"))) <= 1, spread(els, r => L(r.querySelector(".item-controls"))));
          push(`${label}: column @${x} — the IP cluster is one width in every row`, spread(els, r => W(r.querySelector(".cp2020ae-ip-cluster"))) <= 1, spread(els, r => W(r.querySelector(".cp2020ae-ip-cluster"))));
        }
        const clipped = rows.flatMap(r => [...(r.querySelector(".cp2020ae-ip-cluster")?.children ?? [])].filter(c => c.scrollWidth > c.clientWidth + 1).map(c => r.dataset.itemId + ":" + c.className));
        push(`${label}: no IP cell is clipped inside its track`, clipped.length === 0, clipped.slice(0, 4).join(" ") || "none");
      };
      measure("default width");
      await actor.sheet.setPosition({ width: 1000 }); await sleep(600);
      measure("1000px");
    } catch (e) {
      push("section 9 ran to completion", false, String(e?.message ?? e));
    } finally {
      try { await actor?.sheet?.close(); } catch (e) { /* not open */ }
      for (const [k, v] of Object.entries(prev)) { try { if (v !== undefined) await game.settings.set(SCOPE, k, v); } catch (e) { /* key absent */ } }
      try { await actor?.delete(); } catch (e) { /* gone */ }
    }
    return { checks };
  });
  failures += report("9 — The skill rows' columns hold still across IP states", S9.checks);


  // ── 10 — THE POOL: the Balances boxes write on a fresh window, the strip counts the pool, and a PLAYER sees it on
  //    the sheet under RAW tracking (table report 2026-11-19: "as I tried to add more points to that pool, the number
  //    wouldn't update"; "if there's currently a pool, they have no way of seeing it"). Rig-proven before the fix:
  //    the pool/bank change listeners were bound inside _applyBalanceFilter (filter keystrokes only); the sheet header
  //    printed the pool only with RAW off; the pipeline strip had no pool figure. ──
  const S10 = { checks: [] };
  let pagePlayer = null;
  let s10Prev = null;
  try {
    const fx = await page.evaluate(async () => {
      const SCOPE = "cp2020-augmented";
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const checks = [];
      const push = (name, pass, got) => checks.push({ name, pass: !!pass, got });
      const prev = {}; for (const k of ["ipRawTracking", "ipAwardModel"]) prev[k] = game.settings.get(SCOPE, k);
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await game.settings.set(SCOPE, "ipAwardModel", "manual");
      for (const u of game.users.filter(u => u.name === "__PW__IpPlayer")) await u.delete().catch(() => {});
      const user = await User.create({ name: "__PW__IpPlayer", role: 1 });
      for (const x of game.actors.filter(x => x.name === "__PW__ IP Pool")) await x.delete().catch(() => {});
      const actor = await Actor.create({ name: "__PW__ IP Pool", type: "character", ownership: { default: 0, [user.id]: 3 } });
      const IP = await import("/modules/cp2020-augmented/module/ip/ip.js");
      const T = await import("/modules/cp2020-augmented/module/ip/tracker.js");
      push("fixture is a tracked (player-owned) character", IP.isTrackedActor(actor), actor.hasPlayerOwner);
      const sk = actor.items.find(i => i.type === "skill" && i.name === "Handgun");
      await sk.setFlag(SCOPE, "ip", 3);
      await actor.setFlag(SCOPE, "ipPool", 5);
      const app = new T.IpTracker(); await app.render(true); await sleep(900);
      const root = app.element;
      const poolEl = () => root.querySelector(`.cp-ip-pool[data-actor-id="${actor.id}"]`);
      push("the fresh window shows the pool box at 5", poolEl()?.value === "5", poolEl()?.value);
      // 1. fresh window, no filter typed: the pool box must WRITE
      poolEl().value = "25"; poolEl().dispatchEvent(new Event("change", { bubbles: true })); await sleep(700);
      push("fresh window: a changed pool box writes the actor's pool (25)", actor.getFlag(SCOPE, "ipPool") === 25, actor.getFlag(SCOPE, "ipPool"));
      // 2. the bank box, inside the opened character block, writes too
      root.querySelector(`.cp-ip-bal-block[data-actor-id="${actor.id}"] [data-action="ipOpenActor"]`)?.click(); await sleep(200);
      const bankEl = root.querySelector(`.cp-ip-bal-skill[data-skill-id="${sk.id}"] .cp-ip-bank`);
      push("the opened block shows the skill's bank box at 3", bankEl?.value === "3", bankEl?.value);
      if (bankEl) { bankEl.value = "8"; bankEl.dispatchEvent(new Event("change", { bubbles: true })); await sleep(700); }
      push("fresh window: a changed bank box writes the skill's bank (8)", actor.items.get(sk.id).getFlag(SCOPE, "ip") === 8, actor.items.get(sk.id).getFlag(SCOPE, "ip"));
      // 3. the mechanism: the filter routine no longer owns the edit listeners (it ran per keystroke)
      const filterSrc = String(app._applyBalanceFilter);
      push("the balance filter routine binds no pool/bank listener", !filterSrc.includes("cp-ip-pool") && !filterSrc.includes("cp-ip-bank"), filterSrc.includes("cp-ip-pool"));
      // 4. the strip counts the pool as a store beside the banks
      await app.render(false); await sleep(600);
      const strip = app.element.querySelector(".cp-ip-pipeline")?.textContent.replace(/\s+/g, " ").trim() ?? "";
      push("the pipeline strip carries a Pool figure", /Pool\s*25/.test(strip) && !!app.element.querySelector(".cp-ip-pipe-pool"), strip);
      push("the strip's banked figure is labelled as the skills' banks", /Banked \(skills\)\s*8/.test(strip), strip);
      // 5. the GM's own sheet view under RAW ON prints the pool in the skills-tab header
      await actor.sheet.render(true); await sleep(1000);
      const poolSpan = actor.sheet.element?.querySelector(".cp2020ae-ip-skills-header .cp2020ae-ip-pool");
      const hdr = poolSpan?.textContent.replace(/\s+/g, " ").trim() ?? "";
      push("RAW ON: the skills-tab header prints the pool", /IP Pool:\s*25/.test(hdr), hdr || "(absent)");
      push("the header's pool hint is localized", !!poolSpan && !(poolSpan.getAttribute("title") ?? "").includes("CYBERPUNK."), poolSpan?.getAttribute("title") ?? "(absent)");
      try { await app.close(); } catch (e) {}
      try { await actor.sheet.close(); } catch (e) {}
      return { checks, actorId: actor.id, prev };
    });
    s10Prev = fx.prev;
    S10.checks.push(...fx.checks);
    // 6. THE PLAYER's view: a second session as the owner, RAW still on
    pagePlayer = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    pagePlayer.on("pageerror", (e) => pageErrors.push("P: " + String(e?.message || e)));
    pagePlayer.on("console", (m) => { if (m.type() === "error") pageErrors.push("P: " + m.text()); });
    await joinAs(pagePlayer, /^__PW__IpPlayer$/, [""]);
    const seen = await pagePlayer.evaluate(async (actorId) => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const actor = game.actors.get(actorId);
      await actor.sheet.render(true); await sleep(1200);
      const el = actor.sheet.element?.querySelector(".cp2020ae-ip-skills-header .cp2020ae-ip-pool");
      const out = { isGM: game.user.isGM, owner: actor.isOwner, header: el?.textContent.replace(/\s+/g, " ").trim() ?? "(absent)", raw: game.settings.get("cp2020-augmented", "ipRawTracking") };
      try { await actor.sheet.close(); } catch (e) {}
      return out;
    }, fx.actorId);
    S10.checks.push({ name: "player session: not a GM, owns the figure", pass: !seen.isGM && seen.owner, got: JSON.stringify(seen) });
    S10.checks.push({ name: "player session, RAW ON: the player sees the pool in the skills-tab header", pass: /IP Pool:\s*25/.test(seen.header), got: seen.header });
  } catch (e) {
    S10.checks.push({ name: "section 10 ran to completion", pass: false, got: String(e?.message ?? e) });
  } finally {
    try { await pagePlayer?.context()?.close(); } catch (e) {}
    await page.evaluate(async (prev) => {
      const SCOPE = "cp2020-augmented";
      for (const x of game.actors.filter(x => x.name === "__PW__ IP Pool")) await x.delete().catch(() => {});
      for (const u of game.users.filter(u => u.name === "__PW__IpPlayer")) await u.delete().catch(() => {});
      for (const [k, v] of Object.entries(prev ?? {})) { try { await game.settings.set(SCOPE, k, v); } catch (e) {} }
    }, s10Prev).catch(() => {});
  }
  failures += report("10 — The pool: Balances boxes write on a fresh window, the strip counts it, a player sees it", S10.checks);


  // ── 11 — THE TRACKED SET IS THE REFEREE'S (table request 2026-11-25: "a way to add or remove players tracked by the IP
  //    tracker window"; "I added some IP to my debug actor in live and I can't remove it now"). Before: the set was
  //    ownership alone, and a figure outside it was absent from the ledger with its IP still on it. Now: a per-figure pin in
  //    either direction, a dialog to set it, a ledger that keeps any IP-carrying figure visible and editable, and a per-figure
  //    Clear IP. ──
  const S11 = await page.evaluate(async () => {
    const SCOPE = "cp2020-augmented";
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const checks = [];
    const push = (name, pass, got) => checks.push({ name, pass: !!pass, got });
    const D2 = foundry.applications.api.DialogV2;
    const confirmWas = D2.confirm;
    let npc = null, pc = null, user = null, app = null; const prev = {};
    try {
      for (const k of ["ipRawTracking", "ipAwardModel", "ipQueue", "ipNeglectMuted"]) prev[k] = game.settings.get(SCOPE, k);
      await game.settings.set(SCOPE, "ipRawTracking", true);
      await game.settings.set(SCOPE, "ipAwardModel", "manual");
      await game.settings.set(SCOPE, "ipNeglectMuted", true);
      await game.settings.set(SCOPE, "ipQueue", []);
      const IP = await import("/modules/cp2020-augmented/module/ip/ip.js");
      const T = await import("/modules/cp2020-augmented/module/ip/tracker.js");
      for (const u of game.users.filter(u => u.name === "__PW__IpPinUser")) await u.delete().catch(() => {});
      user = await User.create({ name: "__PW__IpPinUser", role: 1 });
      for (const x of game.actors.filter(x => /^__PW__ IP Pin/.test(x.name))) await x.delete().catch(() => {});
      npc = await Actor.create({ name: "__PW__ IP Pin NPC", type: "npc" });
      pc = await Actor.create({ name: "__PW__ IP Pin PC", type: "character", ownership: { default: 0, [user.id]: 3 } });
      push("by ownership: the player's figure is tracked, the unowned npc is not", IP.isTrackedActor(pc) && !IP.isTrackedActor(npc), `pc=${IP.isTrackedActor(pc)} npc=${IP.isTrackedActor(npc)}`);
      push("neither carries a pin by default", IP.ipTrackedPin(pc) === null && IP.ipTrackedPin(npc) === null, `${IP.ipTrackedPin(pc)} ${IP.ipTrackedPin(npc)}`);

      // 1. stranded IP on an UNTRACKED figure: the ledger lists it, marks it, and its boxes write
      const npcSkill = npc.items.find(i => i.type === "skill") ?? null;
      await npc.setFlag(SCOPE, "ipPool", 4);
      if (npcSkill) await npcSkill.setFlag(SCOPE, "ip", 2);
      app = new T.IpTracker(); await app.render(true); await sleep(900);
      const block = () => app.element?.querySelector(`.cp-ip-bal-block[data-actor-id="${npc.id}"]`);
      push("the ledger lists an untracked figure that carries IP", !!block(), !!block());
      push("the ledger marks it as not tracked", !!block()?.querySelector(".cp-ip-bal-untracked"), block()?.querySelector(".cp-ip-bal-untracked")?.textContent);
      const poolBox = block()?.querySelector(".cp-ip-pool");
      if (poolBox) { poolBox.value = "0"; poolBox.dispatchEvent(new Event("change", { bubbles: true })); await sleep(700); }
      push("its pool box writes (4 → 0) though it is not tracked", npc.getFlag(SCOPE, "ipPool") === 0, npc.getFlag(SCOPE, "ipPool"));

      // 2. Clear IP: confirmed → pool, bank and pending all 0; the cleared, untracked figure leaves the ledger
      await npc.setFlag(SCOPE, "ipPool", 9);
      if (npcSkill) await npcSkill.setFlag(SCOPE, "ipPending", 3);
      await app.render(false); await sleep(600);
      D2.confirm = async () => true;
      block()?.querySelector('[data-action="ipClearActor"]')?.click(); await sleep(1000);
      D2.confirm = confirmWas;
      const bankAfter = npcSkill ? (npc.items.get(npcSkill.id)?.getFlag(SCOPE, "ip") ?? 0) : 0;
      const pendAfter = npcSkill ? (npc.items.get(npcSkill.id)?.getFlag(SCOPE, "ipPending") ?? 0) : 0;
      push("Clear IP zeroes the pool and every bank and pending after the confirm", npc.getFlag(SCOPE, "ipPool") === 0 && bankAfter === 0 && pendAfter === 0, `pool=${npc.getFlag(SCOPE, "ipPool")} bank=${bankAfter} pending=${pendAfter}`);
      await app.render(false); await sleep(600);
      push("a cleared, untracked figure leaves the ledger", !block(), !!block());

      // 3. pin the npc IN: tracked, its roll queues, the manual add offers it
      await IP.setIpTracked(npc, true);
      push("pinned in: the unowned npc is tracked", IP.isTrackedActor(npc) === true, IP.isTrackedActor(npc));
      const qBefore = IP.getQueue().length;
      await IP.recordSkillRoll({ actorId: npc.id, skillId: npcSkill?.id ?? "", actorName: npc.name, skillName: npcSkill?.name ?? "", total: 15, userId: game.user.id });
      await sleep(600);
      push("pinned in: its skill roll queues", IP.getQueue().length === qBefore + 1 && IP.getQueue().some(r => r.actorId === npc.id), `${qBefore} → ${IP.getQueue().length}`);
      const dlg = await app._manualAdd(); await sleep(500);
      const offered = [...(dlg?.element?.querySelectorAll('[name="actor"] option') ?? [])].map(o => o.value);
      push("pinned in: the manual add offers it", offered.includes(npc.id), offered.length);
      try { await dlg?.close(); } catch (e) {}

      // 4. pin the player's figure OUT: not tracked, its roll does not queue, the manual add omits it
      await IP.setIpTracked(pc, false);
      push("pinned out: the player's figure is not tracked", IP.isTrackedActor(pc) === false, IP.isTrackedActor(pc));
      const q2 = IP.getQueue().length;
      const pcSkill = pc.items.find(i => i.type === "skill");
      await IP.recordSkillRoll({ actorId: pc.id, skillId: pcSkill?.id ?? "", actorName: pc.name, skillName: pcSkill?.name ?? "", total: 12, userId: game.user.id });
      await sleep(600);
      push("pinned out: its roll does not queue", IP.getQueue().length === q2, `${q2} → ${IP.getQueue().length}`);
      const dlg2 = await app._manualAdd(); await sleep(500);
      const offered2 = [...(dlg2?.element?.querySelectorAll('[name="actor"] option') ?? [])].map(o => o.value);
      push("pinned out: the manual add omits it", !offered2.includes(pc.id), offered2.includes(pc.id));
      try { await dlg2?.close(); } catch (e) {}

      // 5. the Tracked… dialog: pre-ticked by the effective rule; a save that matches ownership clears the pins
      const tdlg = await app._trackedDialog(); await sleep(700);
      const box = (d, id) => d?.element?.querySelector(`input[name="tracked"][value="${id}"]`);
      push("the dialog pre-ticks the effective rule (npc in, pc out)", box(tdlg, npc.id)?.checked === true && box(tdlg, pc.id)?.checked === false, `npc=${box(tdlg, npc.id)?.checked} pc=${box(tdlg, pc.id)?.checked}`);
      push("the dialog names why each figure stands where it does, localized", !!tdlg?.element && !tdlg.element.textContent.includes("CYBERPUNK.") && tdlg.element.querySelectorAll(".cp-ip-tracked-note").length >= 2, tdlg?.element?.querySelector(".cp-ip-tracked-note")?.textContent);
      box(tdlg, npc.id).checked = false; box(tdlg, pc.id).checked = true;
      tdlg.element.querySelector('button[data-action="save"]')?.click(); await sleep(1000);
      push("a save that matches ownership leaves no pin on either figure", IP.ipTrackedPin(npc) === null && IP.ipTrackedPin(pc) === null, `${IP.ipTrackedPin(npc)} ${IP.ipTrackedPin(pc)}`);
      push("the set follows ownership again", !IP.isTrackedActor(npc) && IP.isTrackedActor(pc), `npc=${IP.isTrackedActor(npc)} pc=${IP.isTrackedActor(pc)}`);
      // 6. ticking against ownership writes a pin
      const tdlg2 = await app._trackedDialog(); await sleep(700);
      box(tdlg2, npc.id).checked = true;
      tdlg2.element.querySelector('button[data-action="save"]')?.click(); await sleep(1000);
      push("ticking an unowned npc in the dialog pins it in", IP.ipTrackedPin(npc) === true && IP.isTrackedActor(npc), IP.ipTrackedPin(npc));
      // 7. the window's new strings are localized
      await app.render(false); await sleep(500);
      const tb = app.element?.querySelector('[data-action="ipTracked"]');
      push("the Tracked… control renders localized", !!tb && !tb.textContent.includes("CYBERPUNK.") && !(tb.getAttribute("title") ?? "").includes("CYBERPUNK."), tb?.textContent?.trim());
    } catch (e) {
      push("section 11 ran to completion", false, String(e?.stack ?? e).slice(0, 300));
    } finally {
      D2.confirm = confirmWas;
      try { await app?.close(); } catch (e) {}
      try { await npc?.delete(); } catch (e) {}
      try { await pc?.delete(); } catch (e) {}
      try { await user?.delete(); } catch (e) {}
      for (const [k, v] of Object.entries(prev)) { try { await game.settings.set(SCOPE, k, v); } catch (e) {} }
    }
    return { checks };
  });
  failures += report("11 — The tracked set is the referee's: pins both ways, stranded IP stays visible, Clear IP", S11.checks);

  const clean = pageErrors.length === 0;
  console.log(`\n  [${clean ? "PASS" : "FAIL"}] ${"0 console errors".padEnd(62)} got=${pageErrors.length}`);
  if (!clean) { console.log("    " + pageErrors.slice(0, 8).join("\n    ")); failures++; }

  console.log(`\n${failures === 0 ? "ALL GREEN" : failures + " FAILURE(S)"}`);
  process.exitCode = failures === 0 ? 0 : 1;
} catch (e) {
  console.error("TEST ERROR:", e?.stack || e?.message || e);
  process.exitCode = 2;
} finally {
  await browser.close();
}

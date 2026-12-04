/**
 * melee-damage-line.js  —  module/combat/melee-damage-line.js
 *
 * The DAMAGE figure of a hand-to-hand swing says how it was built — the attack line's own idiom, applied to damage.
 *
 * Reported from the table 2026-11-08: a melee / martial / brawling hit prints only its damage figure, so nothing on the
 * card says what was rolled, what the strength bonus added, or whether the martial art's level counted — the number
 * cannot be checked against the book. The base composes that figure out of three pieces (item.js `__martialBonk` /
 * `__meleeBonk`): `<item damage> + @strengthBonus [+ @martialDamageBonus]`, wrapped in `( … ) * 2|3` for a cyberlimb
 * terminus, then floored to a whole number with a minimum of 1 (`_floorDamageTotal`). It prints the result as an
 * inline-roll anchor whose `data-roll` carries the whole evaluated Roll; this file reads that record back.
 *
 * Two things ride the card from here:
 *   · the TERMS beside the figure — the base's attack line prints its dice and modifiers as `.roll-results` chips
 *     (templates/chat/multi-hit.hbs); the damage line gets the same chips from the same roll record
 *     (templates/chat/damage-terms.hbs);
 *   · the HOVER on those terms — the labelled rows the attack total already carries (combat/attack-breakdown.js:
 *     `cp-formula-total` + `data-cp-breakdown`), built here from the facts captured at the trigger pull
 *     (`buildDamageContext`) and RECONCILED against the roll's own terms and total. A roll whose terms do not add up
 *     to its total under the base's rule, or whose bonus terms are not the ones the context predicts, gets the chips
 *     and no hover — the card never explains a number with a story that does not match it.
 *
 * Both halves are read from the seam's render wrap (seam-shim.js, where the attack breakdown is written) and from the
 * melee contest's reveal card (martial/melee-contest.js), which carries the same anchor on the payload.
 */

import { localize, localizeParam, tryLocalize } from "../utils.js";
import { strengthDamageBonus, getMartialActionBonus, getFnff2DamageBonusSymbol, isFnff2Enabled } from "../lookups.js";
import { getSkillVal } from "../martial/martial.js";

const SCOPE = "cp2020-augmented";
const TERMS_TEMPLATE = `modules/${SCOPE}/templates/chat/damage-terms.hbs`;
/** The class on the terms element the damage line gains (a second pass over the same card adds nothing). */
export const DAMAGE_TERMS_CLASS = "cp-damage-terms";
/** The base's hand-to-hand fire methods — the only two whose damage this file explains. */
const HAND_TO_HAND = new Set(["__meleeBonk", "__martialBonk"]);
const BRAWLING = "Brawling";
const PANZERFAUST = "Martial Arts: PanzerFaust";

/** The multiplier a cyberlimb terminus applies to the whole sum (item.js: `CyberTerminusX2` / `X3`). Pure. */
export function cyberTerminusMultiplier(cyberTerminus) {
  const v = String(cyberTerminus ?? "");
  if (v === "CyberTerminusX2") return 2;
  if (v === "CyberTerminusX3") return 3;
  return 1;
}

/** The base's own rounding of a damage total (item.js `_floorDamageTotal`): never below 0; a positive fraction rounds
 *  down to a whole number of at least 1. Pure. */
export function floorDamageTotal(total) {
  const n = Number(total);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(1, Math.floor(n));
}

/* ───────────────────────── the context, captured at the trigger pull ───────────────────────── */

/**
 * The facts the damage rows need, read NOW, at the trigger pull, the way the base reads them (item.js `__martialBonk`
 * / `__meleeBonk`): the item's own damage string, the strength bonus from BODY, and — for a martial swing — the
 * style's level and whether it counts (the core rule adds the level on every maneuver; the FNFF2 rule only on the
 * style's key attacks, Pacific Rim p.138). Null for any other fire method, or when the item cannot answer.
 *
 * @param {Item} item          the item fired
 * @param {object} attackMods  the dialog's modifiers (`martialArt`, `action`, `cyberTerminus`)
 * @param {string} method      the base fire method this pull went through
 * @returns {object|null} a plain object (it travels on the seam's fire context and on the payload)
 */
export function buildDamageContext(item, attackMods = {}, method = "") {
  try {
    if (!HAND_TO_HAND.has(method)) return null;
    const actor = item?.actor;
    if (!actor) return null;
    const sys = item?._getWeaponSystem?.() ?? item?.system ?? {};
    const bod = Number(actor.system?.stats?.bt?.total) || 0;
    const ctx = {
      method, martial: method === "__martialBonk",
      baseDamage: String(sys?.damage ?? "").trim(),
      bod, strengthBonus: Number(strengthDamageBonus(bod)) || 0,
      cyberTerminus: String(attackMods?.cyberTerminus ?? ""), mult: cyberTerminusMultiplier(attackMods?.cyberTerminus),
      martialArt: "", action: "", isMartialArt: false, martialLevel: 0, effectiveLevel: 0, martialDamageBonus: 0, fnff2: false, keyAttack: null,
    };
    if (ctx.martial) {
      // The base's own tests, in its own order: Brawling is the one style with no level to add; under FNFF2 the level
      // counts only when the maneuver is a key attack of the style (its to-hit bonus is positive) and the maneuver's
      // symbol admits a bonus; PanzerFaust adds one and a half times its level.
      const art = String(attackMods?.martialArt ?? "");
      const action = String(attackMods?.action ?? "");
      const isMartialArt = art !== BRAWLING;
      const level = Number(getSkillVal(actor, art)) || 0;
      const fnff2 = isFnff2Enabled() === true;
      let bonus = 0, keyAttack = null, effective = level;
      if (isMartialArt) {
        if (!fnff2) bonus = level;
        else {
          const symbol = getFnff2DamageBonusSymbol(action);
          keyAttack = (Number(getMartialActionBonus(art, action)) || 0) > 0;
          effective = art === PANZERFAUST ? Math.floor(level * 1.5) : level;
          bonus = ((symbol === "*" || symbol === "$") && keyAttack) ? effective : 0;
        }
      }
      Object.assign(ctx, { martialArt: art, action, isMartialArt, martialLevel: level, effectiveLevel: effective, martialDamageBonus: bonus, fnff2, keyAttack });
    }
    return ctx;
  } catch (_e) {
    return null;
  }
}

/* ───────────────────────── the roll record, read back ───────────────────────── */

/**
 * The roll's serialised terms as a flat token list: dice (with their kept results), numbers, operators, and the
 * brackets of a parenthetical term (its inner roll flattened between them). Null when a term of a kind this reader
 * does not know is met — then nothing is drawn and nothing is explained. Pure.
 */
export function tokensOf(terms) {
  const out = [];
  for (const t of Array.isArray(terms) ? terms : []) {
    switch (t?.class) {
      case "Die": {
        const results = (t.results ?? []).filter(x => x?.active !== false).map(x => Number(x?.result) || 0);
        out.push({ kind: "die", faces: Number(t.faces) || 0, number: Number(t.number) || 1, results, value: results.reduce((a, b) => a + b, 0) });
        break;
      }
      case "NumericTerm": out.push({ kind: "num", value: Number(t.number) || 0 }); break;
      case "OperatorTerm": out.push({ kind: "op", op: String(t.operator ?? "+") }); break;
      case "ParentheticalTerm": {
        const inner = t.roll?.terms ? tokensOf(t.roll.terms) : null;
        if (!inner) return null;
        out.push({ kind: "open" }, ...inner, { kind: "close" });
        break;
      }
      default: return null;
    }
  }
  return out;
}

/** Evaluate a token list with the four operators and brackets, left to right within a precedence level. Pure;
 *  NaN when the list is not a well-formed expression. */
export function evaluateTokens(tokens) {
  let i = 0;
  const peek = () => tokens[i];
  const value = (tok) => tok.kind === "die" || tok.kind === "num" ? tok.value : NaN;
  const primary = () => {
    const tok = peek();
    if (!tok) return NaN;
    if (tok.kind === "open") { i++; const v = sum(); if (peek()?.kind !== "close") return NaN; i++; return v; }
    if (tok.kind === "op" && (tok.op === "-" || tok.op === "+")) { i++; const v = primary(); return tok.op === "-" ? -v : v; }
    i++;
    return value(tok);
  };
  const product = () => {
    let v = primary();
    while (peek()?.kind === "op" && (peek().op === "*" || peek().op === "/")) {
      const op = peek().op; i++;
      const rhs = primary();
      v = op === "*" ? v * rhs : v / rhs;
    }
    return v;
  };
  const sum = () => {
    let v = product();
    while (peek()?.kind === "op" && (peek().op === "+" || peek().op === "-")) {
      const op = peek().op; i++;
      const rhs = product();
      v = op === "+" ? v + rhs : v - rhs;
    }
    return v;
  };
  const v = sum();
  return i === tokens.length ? v : NaN;
}

/** The text a token prints in the formula line (an operator, a number, a bracket). Dice print their faces one by one. */
function tokenText(tok) {
  if (tok.kind === "num") return String(tok.value);
  if (tok.kind === "op") return tok.op === "*" ? "×" : tok.op;
  if (tok.kind === "open") return "(";
  if (tok.kind === "close") return ")";
  return "";
}

/** A formula fragment for a label (`1d6/2`, `1d6+5`), rebuilt from tokens. Pure. */
function formulaOf(tokens) {
  return tokens.map(tok => tok.kind === "die" ? `${tok.number}d${tok.faces}` : tokenText(tok)).join("");
}

/**
 * Split the base's hand-to-hand shape into its pieces: `( base + sb [+ mb] ) * mult` or `base + sb [+ mb]`. The
 * trailing bonus slots are read as `+ n` or `- n` (a negative strength bonus is substituted as its own sign).
 * Returns null when the shape is not the base's. Pure.
 */
function splitHandToHand(tokens, bonusSlots) {
  let body = tokens, mult = 1;
  const last = tokens[tokens.length - 1], prev = tokens[tokens.length - 2];
  if (tokens[0]?.kind === "open" && last?.kind === "num" && prev?.kind === "op" && prev.op === "*") {
    const closeAt = tokens.length - 3;
    if (tokens[closeAt]?.kind !== "close") return null;
    body = tokens.slice(1, closeAt);
    mult = last.value;
  }
  const bonuses = [];
  for (let n = 0; n < bonusSlots; n++) {
    const num = body[body.length - 1], op = body[body.length - 2];
    if (num?.kind !== "num" || op?.kind !== "op" || (op.op !== "+" && op.op !== "-")) return null;
    bonuses.unshift(op.op === "-" ? -num.value : num.value);
    body = body.slice(0, -2);
  }
  if (!body.length) return null;
  return { head: body, bonuses, mult };
}

/**
 * The labelled rows for a damage figure, reconciled: every row's value adds to the stored total, the bonus terms are
 * the ones the context predicts, and the rounding is the base's own. `{ rows, total }` or null.
 *
 * @param {object} rollJson  the anchor's `data-roll` record
 * @param {object} ctx       `buildDamageContext`'s answer
 * @param {Array} [tokens]   `tokensOf(rollJson.terms)` when the caller already has it
 */
export function damageLineRows(rollJson, ctx, tokens = null) {
  if (!rollJson || !ctx) return null;
  const toks = tokens ?? tokensOf(rollJson.terms);
  if (!toks?.length) return null;
  const total = Number(rollJson.total);
  if (!Number.isFinite(total)) return null;
  const split = splitHandToHand(toks, ctx.martial ? 2 : 1);
  if (!split) return null;
  const [sb, mb = 0] = split.bonuses;
  if (sb !== ctx.strengthBonus || split.mult !== ctx.mult) return null;
  if (ctx.martial && mb !== ctx.martialDamageBonus) return null;
  const base = evaluateTokens(split.head);
  if (!Number.isFinite(base)) return null;
  const inner = base + sb + mb;
  const raw = inner * split.mult;
  if (floorDamageTotal(raw) !== total) return null;

  const dice = split.head.filter(t => t.kind === "die");
  const results = dice.flatMap(d => d.results).join(", ");
  const formula = ctx.baseDamage || formulaOf(split.head);
  const rows = [];
  rows.push({ key: "base", die: true, value: base,
    label: ctx.martial
      ? localizeParam("DamageBreakdownManeuver", { action: tryLocalize(ctx.action, ctx.action), formula, results })
      : localizeParam("DamageBreakdownWeapon", { formula, results }) });
  rows.push({ key: "strength", value: sb, label: localizeParam("DamageBreakdownStrength", { bod: ctx.bod }) });
  if (ctx.martial) {
    const art = tryLocalize("Skill" + ctx.martialArt, ctx.martialArt);
    if (!ctx.isMartialArt) rows.push({ key: "martial", value: mb, label: localize("DamageBreakdownBrawling") });
    else if (ctx.fnff2 && ctx.keyAttack === false) rows.push({ key: "martial", value: mb, label: localizeParam("DamageBreakdownMartialNotKey", { art, level: ctx.effectiveLevel }) });
    else rows.push({ key: "martial", value: mb, label: localizeParam("DamageBreakdownMartial", { art, level: ctx.effectiveLevel }) });
  }
  if (split.mult > 1) rows.push({ key: "cyberlimb", value: inner * (split.mult - 1), label: localizeParam("DamageBreakdownCyberlimb", { mult: split.mult }) });
  if (total !== raw) rows.push({ key: "rounding", value: total - raw, label: localize("DamageBreakdownRounding") });
  return { rows, total };
}

/* ───────────────────────── into the card's stored markup ───────────────────────── */

/** The chips the terms template draws: one per die face, one per number or operator; a zero bonus and the operator
 *  before it are marked so the line hides them the way the attack line does (the hover still lists them). */
function chipsOf(tokens) {
  const chips = [];
  for (const tok of tokens) {
    if (tok.kind === "die") { for (const r of tok.results) chips.push({ die: true, faces: tok.faces, text: String(r) }); continue; }
    const chip = { text: tokenText(tok), zero: false };
    if (tok.kind === "num" && tok.value === 0) {
      chip.zero = true;
      const before = chips[chips.length - 1];
      if (before && !before.die && (before.text === "+" || before.text === "-")) before.zero = true;
    }
    chips.push(chip);
  }
  return chips;
}

/**
 * Write the formula terms beside every damage figure in a rendered card, and the reconciled hover on them. String →
 * string over a detached <template>; a card with no damage anchor, or one already carrying its terms, comes back as
 * it came. The hover is bound by the attack breakdown's render pass (it reads `cp-formula-total`).
 *
 * @param {string} html       the card (or any fragment holding the base's inline damage anchors)
 * @param {object|null} ctx   `buildDamageContext`'s answer; null draws the terms with no hover
 */
export async function injectDamageBreakdown(html, ctx) {
  if (typeof html !== "string" || !html.includes("cp-inline-roll")) return html;
  const t = document.createElement("template");
  t.innerHTML = html;
  const anchors = [...t.content.querySelectorAll("a.cp-inline-roll.damage[data-roll]")]
    .filter(a => !(a.nextElementSibling?.classList?.contains(DAMAGE_TERMS_CLASS)));
  if (!anchors.length) return html;
  const render = foundry?.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate;
  for (const a of anchors) {
    let json = null;
    try { json = JSON.parse(decodeURIComponent(a.getAttribute("data-roll"))); } catch (_e) { continue; }
    const tokens = tokensOf(json?.terms);
    if (!tokens?.length) continue;
    const breakdown = damageLineRows(json, ctx, tokens);
    const markup = await render(TERMS_TEMPLATE, {
      terms: chipsOf(tokens),
      hint: localize("DamageBreakdownHint"),
      breakdown: breakdown ? JSON.stringify(breakdown) : "",
    });
    a.insertAdjacentHTML("afterend", markup);
  }
  return t.innerHTML;
}

/**
 * weapon-stat-line.js — the book's one-line weapon statement, where the weapon is.
 *
 * Table report (2026-12-14): the numbers a player needs at the moment of firing — accuracy, damage, ammunition,
 * shots, rate of fire, reliability, range — were two clicks and a scroll away: the weapon sheet's header strip
 * printed only "Rifle (Autoshotgun)" and the Combat tab's fire row only the name and the attack type. The core
 * weapon table (Core p.61) prints every weapon as one line — `SHT -1 N C 4D6 (00) 20 10 ST 50m` — and that line
 * is what the strip and the row now carry, in the book's order, with the whole words on hover.
 *
 * PURE: plain values in, strings out, no documents, no i18n (the abbreviations ARE the book's: WA, ROF, ST/VR/UR;
 * the hover's long words are the one localized piece and are built by the caller through `statLineTitle`).
 */

/** The book's reliability codes for the data's spellings (both the base enum's words and the codes themselves). */
const RELIABILITY_CODE = Object.freeze({
  veryreliable: "VR", vr: "VR", very: "VR",
  standard: "ST", st: "ST",
  unreliable: "UR", ur: "UR",
});
export function reliabilityCode(value) {
  const k = String(value ?? "").trim().toLowerCase().replace(/\s+/g, "");
  return RELIABILITY_CODE[k] ?? (k ? String(value).trim() : "");
}

/** A signed accuracy: +1, 0, −1 (the book prints the sign; a missing or non-numeric value prints nothing). */
export function signedAccuracy(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0";
}

/** The rate of fire as the books print a dual-rate weapon: "2/10" when a single-shot rate is known, else "10". */
export function rofText(rof, rofSemi) {
  const full = Number(rof), semi = Number(rofSemi);
  if (!Number.isFinite(full) || full <= 0) return "";
  if (Number.isFinite(semi) && semi > 0 && semi !== full) return `${semi}/${full}`;
  return String(full);
}

/**
 * The parts of the line, in the book's order, each with its short form (printed) and long form (hover).
 * A part the record cannot fill is left out rather than printed empty: a melee weapon has no ammunition,
 * shots, rate or range (the melee table prints none — the record's 50 is the template's default, not a figure);
 * a ranged weapon with no range prints none.
 *
 * @param {object} sys  a weapon's system data (or a cyberweapon's `CyberWorkType.Weapon` block)
 * @param {object} [o]
 * @param {number} [o.rofSemi]       the single-shot rate from the corrections registry, when the record has none
 * @param {boolean} [o.melee]        a melee weapon: ammunition, shots and rate are not printed
 * @param {string}  [o.ammoLabel]    the registry's label for the ammunition, for the hover
 * @returns {Array<{key:string, short:string, long:string}>}
 */
export function weaponStatParts(sys = {}, { rofSemi = 0, melee = false, ammoLabel = "" } = {}) {
  const parts = [];
  const wa = signedAccuracy(sys.accuracy);
  if (wa) parts.push({ key: "wa", short: `WA ${wa}`, long: `Weapon Accuracy ${wa}` });
  const dmg = String(sys.damage ?? "").trim();
  if (dmg) parts.push({ key: "damage", short: dmg, long: `Damage ${dmg}` });
  if (!melee) {
    const ammo = String(sys.ammoType ?? "").trim();
    if (ammo) parts.push({ key: "ammo", short: `(${ammo})`, long: ammoLabel && ammoLabel !== ammo ? `Ammunition ${ammo} — ${ammoLabel}` : `Ammunition ${ammo}` });
    const shots = Number(sys.shots), left = Number(sys.shotsLeft);
    if (Number.isFinite(shots) && shots > 0) {
      const loaded = Number.isFinite(left) ? `${left}/${shots}` : String(shots);
      parts.push({ key: "shots", short: loaded, long: Number.isFinite(left) ? `${left} of ${shots} shots loaded` : `${shots} shots` });
    }
    const rof = rofText(sys.rof, Number(rofSemi) || Number(sys.rofSemi) || 0);
    if (rof) parts.push({ key: "rof", short: `ROF ${rof}`, long: rof.includes("/") ? `Rate of fire ${rof} (single shots / full)` : `Rate of fire ${rof}` });
  }
  const rel = reliabilityCode(sys.reliability);
  if (rel) parts.push({ key: "rel", short: rel, long: `Reliability ${{ VR: "very reliable", ST: "standard", UR: "unreliable" }[rel] ?? rel}` });
  const range = Number(sys.range);
  if (!melee && Number.isFinite(range) && range > 0) parts.push({ key: "range", short: `${range} m`, long: `Range ${range} m` });
  return parts;
}

/** The printed line: the parts' short forms, separated the way the module separates figures elsewhere. */
export function weaponStatLine(sys, o) { return weaponStatParts(sys, o).map(p => p.short).join(" · "); }

/** The hover: the parts' long forms, one per line. */
export function weaponStatTitle(sys, o) { return weaponStatParts(sys, o).map(p => p.long).join("\n"); }

/** Is this attack type a melee one (no ammunition, shots or rate on the line)? Mirrors the base's attack-type enum. */
export function isMeleeAttackType(attackType) {
  const t = String(attackType ?? "").trim().toLowerCase();
  return t === "melee" || t === "martial";
}

/**
 * Cyberpunk 2020: Augmented Edition — vendored Handlebars localization helpers.
 *
 * The module's templates use {{CPLocal}} / {{CPLocalParam}} (the base system's localization
 * helpers, which prepend the shared "CYBERPUNK." namespace). On the fork the system registers
 * these, but the module must not DEPEND on that for a vanilla install — so vendor them here,
 * byte-identical to the system's handlebars-helpers.js. Re-registering on the fork is a harmless
 * identical overwrite (Handlebars.registerHelper replaces by name; same impl = no behaviour change).
 */
import { weaponStatLine, weaponStatTitle, isMeleeAttackType } from "./weapon-stat-line.js";
import { correctedRofSemi } from "./data-corrections.js";
import { getCalibers, normalizeCaliber } from "./lookups.js";

/** The weapon block a stat line reads: the weapon's own system, or a cyberweapon's work-block. */
function _weaponBlockOf(item) {
  if (!item) return null;
  if (item.type === "cyberware") return item.system?.CyberWorkType?.Weapon ?? null;
  return item.system ?? null;
}
/** The options the line is built with: the corrections' single-shot rate, the melee flag, the ammunition's registry label. */
function _statLineOptions(item, sys) {
  let ammoLabel = "";
  try { const id = normalizeCaliber(sys?.ammoType); ammoLabel = id ? (getCalibers()[id]?.label ?? "") : ""; } catch (_e) { ammoLabel = ""; }
  let rofSemi = 0;
  try { rofSemi = Number(sys?.rofSemi) || correctedRofSemi(item) || 0; } catch (_e) { rofSemi = Number(sys?.rofSemi) || 0; }
  return { rofSemi, melee: isMeleeAttackType(sys?.attackType), ammoLabel };
}

export function registerAugmentedHandlebarsHelpers() {
  // The book's one-line weapon statement (weapon-stat-line.js) for an item — a weapon or a cyberweapon — printed
  // where the weapon is: the sheet's header strip and the Combat tab's fire row. The title helper is its hover.
  Handlebars.registerHelper("cpWeaponStatLine", function (item) {
    const sys = _weaponBlockOf(item); if (!sys) return "";
    return weaponStatLine(sys, _statLineOptions(item, sys));
  });
  Handlebars.registerHelper("cpWeaponStatTitle", function (item) {
    const sys = _weaponBlockOf(item); if (!sys) return "";
    return weaponStatTitle(sys, _statLineOptions(item, sys));
  });

  // Short for cyberpunk localize: looks up "CYBERPUNK.<str>", falling back to the raw key if absent.
  Handlebars.registerHelper("CPLocal", function (str, options) {
    const localizeKey = "CYBERPUNK." + str;
    if (!game.i18n.has(localizeKey)) return str;
    if (!options || Object.keys(options.hash).length === 0) return game.i18n.localize(localizeKey);
    return game.i18n.format(localizeKey, options.hash);
  });
  Handlebars.registerHelper("CPLocalParam", function (str, options) {
    return game.i18n.format("CYBERPUNK." + str, options);
  });

  // Resolve a per-type item-sheet partial to the MODULE's templates dir. The base system's
  // varTemplate helper prepends "systems/cyberpunk2020/templates/" (→ HIS parts); our vendored item
  // sheet needs OUR parts, so this mirror prepends the module dir instead.
  // Usage: {{> (augVarTemplate "item/parts/[VAR]/summary.hbs" item.type)}}
  Handlebars.registerHelper("augVarTemplate", function (path, replaceWith) {
    return "modules/cp2020-augmented/templates/" + String(path).replace("[VAR]", replaceWith);
  });

  // Display floor for a stat total. CP2020's global rule floors a modified value <=0 to 1; EMP is the
  // one exception — it can legitimately reach 0 (full cyberpsychosis, from cumulative Humanity loss), so
  // EMP floors at 0 and every other stat at 1. Display-ONLY: the roll (data-stat-name -> @stats) and the
  // tooltip read the true derived value, so the underlying math is unchanged — only the readout is capped.
  Handlebars.registerHelper("cpStatDisplay", function (key, total) {
    const n = Number(total);
    if (!Number.isFinite(n)) return total;
    const floor = key === "emp" ? 0 : 1;
    return n < floor ? floor : n;
  });
}

/**
 * fire-card-shape.js  —  module/combat/fire-card-shape.js
 *
 * Reshaping the base system's rendered FIRE CARD (multi-hit.hbs) before it is stored as the message's content.
 * Both functions are string → string over a detached <template>, so they are indifferent to the template's
 * whitespace and leave a card they do not recognise untouched. Called from the seam's render wrap (seam-shim.js,
 * the same place the attack breakdown is written into the markup) and from the melee contest's card listener
 * (melee-contest.js). No live DOM is involved and nothing here reads game state.
 */

const parse = (html) => { const t = document.createElement("template"); t.innerHTML = html; return t; };

/**
 * The base prints the fumble block LAST — under the damage block, or the "No Hits" it explains (user report
 * 2026-10-30: "fumbles are confusingly placed"). Move the rule and the block directly under the Attack line, so
 * the roll and its ruling read as one statement and the tally follows.
 */
export function liftFumbleBlock(html) {
  if (typeof html !== "string" || !html.includes("fumble-block")) return html;
  const t = parse(html);
  const block = t.content.querySelector(".fumble-block");
  const attackList = [...t.content.querySelectorAll(".field-list")].find(fl => fl.querySelector(".roll-results"));
  if (!block || !attackList) return html;
  const hr = block.previousElementSibling?.tagName === "HR" ? block.previousElementSibling : null;
  attackList.after(block);
  if (hr) attackList.after(hr);
  return t.innerHTML;
}

/**
 * A swing the contest will decide (user ruling 2026-10-30, "reveal"): the Damage heading and the tally come off
 * the stored card and a note says why. The pre-rolled location and damage ride the shot's payload and are shown
 * on their own card when the verdict is a hit (melee-contest.js _postHitReveal). A card with no tally is returned
 * as it came.
 */
export function withholdDamageTally(html, noteText) {
  if (typeof html !== "string" || !html.includes("damage-tally")) return html;
  const t = parse(html);
  const tally = t.content.querySelector(".damage-tally");
  if (!tally) return html;
  const heading = tally.previousElementSibling?.tagName === "H3" ? tally.previousElementSibling : null;
  const note = document.createElement("p");
  note.className = "cp-field-note cp-damage-withheld";
  note.textContent = String(noteText ?? "");
  tally.replaceWith(note);
  heading?.remove();
  return t.innerHTML;
}

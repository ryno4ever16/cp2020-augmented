/**
 * One-shot chat-card lock (module ruling).
 *
 * A module PROMPT card that carries action buttons stamps itself "resolved" on its FIRST successful
 * resolution. Once stamped, the render pass disables every button on the card and adds the
 * `.cp-card-resolved` class — for players the buttons never come back (that is the point: a resolved
 * prompt can never be re-fired). A GM-only re-arm control (↺) clears the stamp so a misclick / mis-
 * adjudication can be redone. The re-arm control is a SEVERABLE add-on: flip ENABLE_REARM to false
 * (or delete the two blocks it guards) to remove it entirely.
 *
 * The stamp lives as a message flag under the module scope. A PLAYER who resolves a card they are
 * allowed to act on (e.g. rolling their own actor's stun save) cannot write a flag onto a GM-authored
 * message — Foundry rejects a non-author, non-GM document update. So markCardResolved() routes the
 * write through the module socket to the ACTIVE GM, mirroring the damage / gas-cloud / suppressive-fire
 * relays in combat/damage-hooks.js. The active GM stamps the message; the resulting updateChatMessage
 * broadcast re-renders the card on every client, where the render pass locks the buttons for everyone.
 *
 * Public API (call from a card's resolution path AFTER the action has succeeded — never on click, so a
 * refused / failed action does not burn the card):
 *   isCardResolved(message)            → boolean
 *   markCardResolved(messageOrId, note?) → Promise<boolean>  (true if it stamped or relayed this call)
 */

import { onGlobalClick } from "./popout-compat.js";
import { onChatCardRender } from "./chat-render-compat.js";
import { getHtmlElement } from "./compat.js";
import { localize } from "./utils.js";
import { isPrimaryGMSession } from "./gm-session-primary.js";

const SCOPE = "cp2020-augmented";
const FLAG = "cardResolved";
const RELAY_TYPE = "cardResolveStamp";

// Severable: the GM ↺ re-arm control. Set to false to ship without it (no other change needed).
const ENABLE_REARM = true;

/** True when the message has been stamped resolved. */
export function isCardResolved(message) {
  return !!message?.getFlag?.(SCOPE, FLAG)?.resolved;
}

/** This client may write the message directly when it is the author or a GM. */
function _canWriteMessage(message) {
  return !!game.user?.isGM || message?.isAuthor === true;
}

/**
 * Stamp a card resolved. Writes directly when we own the message (author/GM); otherwise relays the
 * write to the active GM over the module socket. Idempotent: a no-op (returns false) if already stamped.
 * @param {ChatMessage|string} messageOrId
 * @param {string} [note]  optional short note recorded in the flag (e.g. which outcome resolved it)
 * @returns {Promise<boolean>}
 */
export async function markCardResolved(messageOrId, note) {
  const message = typeof messageOrId === "string" ? game.messages?.get(messageOrId) : messageOrId;
  if (!message || isCardResolved(message)) return false;
  const data = { resolved: true, at: Date.now(), by: game.user?.id ?? null };
  if (note) data.note = String(note);

  // Synchronous in-DOM lock FIRST (run-4 audit): the flag write / relay is an async round-trip, and
  // until the updateChatMessage re-render lands the buttons stay clickable — a rapid second click in
  // that window re-fires the action. Locking every rendered instance of this card right now closes
  // the local window; the flag stamp below remains the authoritative cross-client lock.
  _lockRenderedInstances(message.id);

  if (_canWriteMessage(message)) {
    try {
      await message.setFlag(SCOPE, FLAG, data);
    } catch (e) {
      console.warn(`${SCOPE} | markCardResolved setFlag failed`, e);
      return false;
    }
  } else {
    // Player resolving a GM-authored card: relay the stamp to the active GM (the damage-relay idiom).
    // ⚠ With NO active GM connected this relay is lost and the OTHER clients' buttons stay live (the
    // local DOM lock above still holds here) — a known gap, reported in run-4; an offline-GM stamp
    // queue is the follow-up design.
    game.socket.emit(`module.${SCOPE}`, { type: RELAY_TYPE, messageId: message.id, data });
  }
  return true;
}

/** Lock every currently-rendered instance of a message's card (main log + any popped-out chat). */
function _lockRenderedInstances(messageId) {
  try {
    document.querySelectorAll(`[data-message-id="${messageId}"]`).forEach((li) => {
      const card = li.querySelector?.(".cyberpunk-card, .cyberpunk");
      if (card) _lockCardDom(card);
    });
  } catch (e) { /* display-only — the flag stamp is authoritative */ }
}

/** The DOM half of the lock: the resolved class + every button disabled (except the re-arm control). */
function _lockCardDom(card) {
  card.classList.add("cp-card-resolved");
  card.querySelectorAll("button").forEach((b) => {
    if (b.classList.contains("cp-card-rearm")) return;   // never disable the re-arm control itself
    b.disabled = true;
  });
}

/**
 * Render pass: lock a stamped card's buttons + (GM) inject the re-arm control.
 * Idempotent by construction — the class add and the `disabled` writes are no-ops when already
 * applied, and _injectRearm guards on its own control — so it is safe under the per-message render
 * hook and the scrollback catch-up both reaching the same card.
 */
function _lockRenderedCard(message, html) {
  if (!isCardResolved(message)) return;
  // v13 hands this hook a jQuery wrapper, v14 a plain HTMLElement — getHtmlElement is the module's one
  // normalizer for that split. Reading a bare `jQuery` global here would THROW on a core that no longer
  // exposes one, rather than fall through to the element it was already given.
  const root = getHtmlElement(html);
  const card = root?.querySelector?.(".cyberpunk-card, .cyberpunk");
  if (!card) return;

  _lockCardDom(card);

  if (ENABLE_REARM && game.user?.isGM) _injectRearm(card, message);
}

/** Severable: append the GM-only ↺ re-arm button to a locked card. Guarded against re-render dupes. */
function _injectRearm(card, message) {
  if (card.querySelector(".cp-card-rearm")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "cp-card-rearm";
  btn.title = localize("CardRearmTitle");
  btn.setAttribute("aria-label", localize("CardRearmTitle"));
  btn.dataset.messageId = message.id;
  btn.textContent = "↺";   // ↺
  card.appendChild(btn);
}

/** One-time setup: the render pass, the GM stamp-relay listener, and (severable) the re-arm handler. */
export function registerCardLock() {
  // Registered through onChatCardRender, not Hooks.on directly: the log's first scrollback batch
  // fires the render hook for every message in it BEFORE `ready`, so a plain registration would miss
  // every card already in the log and a reload would leave stamped cards looking unresolved (buttons
  // live again, no re-arm control). See module/chat-render-compat.js.
  onChatCardRender(_lockRenderedCard);

  // Primary-GM-session listener: write the stamp on behalf of a player who resolved a GM-authored
  // card. Exactly one session writes (mirrors the other relays) so neither a second GM nor a second
  // TAB of the same GM double-writes the flag. Idempotent either way — both writes carry the same
  // value — which is why this row was never a visible fault, only a redundant document update.
  game.socket.on(`module.${SCOPE}`, async (data) => {
    if (data?.type !== RELAY_TYPE) return;
    if (!isPrimaryGMSession()) return;
    const message = game.messages?.get(data.messageId);
    if (!message || isCardResolved(message)) return;
    try {
      await message.setFlag(SCOPE, FLAG, data.data);
    } catch (e) {
      console.warn(`${SCOPE} | cardResolveStamp relay write failed`, e);
    }
  });

  // ── CARD RE-ARM (severable add-on) ──────────────────────────────────────────────────────────────
  // Clears the stamp on a GM's ↺ click; the message re-renders fresh (buttons enabled, no lock class).
  // Delete this block + set ENABLE_REARM = false to remove the re-arm feature.
  if (ENABLE_REARM) {
    onGlobalClick(async (ev) => {
      const btn = ev.target?.closest?.(".cp-card-rearm");
      if (!btn) return;
      ev.preventDefault();
      if (!game.user?.isGM) return;   // players never re-arm
      const messageId = btn.dataset.messageId || btn.closest?.("[data-message-id]")?.dataset?.messageId;
      const message = messageId ? game.messages?.get(messageId) : null;
      if (!message) return;
      try {
        await message.unsetFlag(SCOPE, FLAG);   // GM is always allowed to write
      } catch (e) {
        console.warn(`${SCOPE} | card re-arm unsetFlag failed`, e);
        return;
      }
      // The stamp is not always the only lock on a card. A card whose OWN flag records its resolution (the
      // melee contest's `resolved`) kept refusing its re-armed buttons — the "undo button doesn't work, claims
      // defense already resolved" report of 2026-10-29. The owner of that state listens for this and re-opens
      // itself (melee-contest.js reopenContest); a card with no state of its own has nothing to do.
      Hooks.callAll(`${SCOPE}.cardRearmed`, message);
    });
  }
}

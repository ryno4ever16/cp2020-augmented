# CP2020 Augmented — User Guide

> The GM & player manual for the module's features: what each one does at the table, the exact
> gestures, and the settings that shape it. The technical companion is
> [ARCHITECTURE.md](ARCHITECTURE.md); the visual-effects reference is [FX-RAIL.md](FX-RAIL.md).

Status: LIVING DOCUMENT — spine 2026-08-11; sections marked `(stub)` fill in as features settle
after the current rework wave. Feature behavior described here matches the post-rework shape.

---

## 1. First-time setup

- Install alongside the `cyberpunk2020` system (v1.1.1+), Foundry v13–v14.
- ⚠ **Updating across versions that add map-region types requires a full SERVER restart** — a
  page reload is not enough. Hosted users: use the host's Stop/Start control.
- Optional, recommended for visuals: the free **Sequencer** and **JB2A** modules. Detected
  automatically; nothing to configure. Without them you still get the muzzle-flash light and
  sounds — with them, tracers, muzzle sprites, and impact marks.
- A **Setup & What's New** dialog appears at first load and after updates; it re-surfaces when a
  new version changes things worth knowing.

### A one-time notice about older weapons (added 2026-09-19)

Weapons dragged from the system's 2025 compendia carried a few values the sheets did not recognise,
and an older sheet could quietly replace such a value with the first choice in its list the next time
the item was edited: Very Reliable, Auto, Pocket. The system's own defaults for a brand-new weapon
(ST, P, common) are spellings of that kind too. The module now reads every spelling it recognises as
the proper value, repairs them in the world once on load, and posts one GM-only chat card naming any
weapon written by an older system build whose reliability, attack type or concealability no longer
matches the compendium entry of the same name. Nothing on that card has been changed. Each row has an
**Apply** button that writes the compendium value to that one field on that one weapon, so a weapon
you customised on purpose is left alone by not pressing it; **Apply all remaining** presses the rest.
Re-post the card any time from the console with `game.cpAugmented.migrations.weaponReview()`.

## 2. Combat automation (stub — expand after wave)

**Movement.** During a started encounter the token ruler's label reads the distance a figure has moved
this turn against its Run (MA × 3 m) as *used / Run*. That is all the module says about movement:
nothing is refused, coloured or warned about — the referee adjudicates, and Core p.99 lists the move
itself among a round's actions.

Fire from a weapon's sheet or macro → the shot resolves, draws, and sounds → the **Apply Damage**
window opens after the on-screen action. Per-hit rows show location, SP, and damage; each row
expands to a full math breakdown naming every SP source (armor layers, cover, AP effects, BTM).

### Melee is opposed (added 1.2.12)

A melee attack — a weapon swing or a martial action — rolls as before, but the damage is not applied until
the defender has rolled against it (CP2020 p.111: attacker REF + skill + 1D10 vs defender REF + skill + 1D10;
a tie goes to the defender, p.39). After the attack card a **Defense** card appears for the target:

- **Choose defense** opens a window for the defender's player (or the GM; for an NPC, the GM only) listing
  every skill the book allows — Melee, Fencing, Brawling, Dodge & Escape, Athletics, and each trained
  martial art as a Block row and a Dodge row with the style's key bonus — with the total each would roll on.
  The best is preselected; the Referee says which one applies ("roll fencing"), the player rolls it. An
  extra-modifier box takes whatever the table agrees.
- The result card shows both totals and the verdict. A **hit** opens the Apply Damage window as a shot
  would; a **miss** ends there. Hold, Grapple, Choke, Throw and Sweep land their effect on a hit; a Throw's
  stun save is at −2.
- **Hit (GM)** / **Miss (GM)** on the Defense card rule without a roll. A stunned (out-of-combat, p.104)
  defender cannot defend and the card resolves itself as a hit; a fumbled attack resolves as a miss.

**Dodge and Parry are declarations, not rolls** (p.112). The combat tracker's 🛡 and ⛨ sit on every
combatant's row, and the combat tab's Dodge and Block/Parry buttons make the same declaration. Each costs an
action (so the next action that round is at −3); a dodge puts −2 on every melee attack against the declarer
(pre-filled into the attacker's dialog); a parry names what parries — an arm takes the hit on that arm, a
bladed weapon takes no damage but rolls to avoid breaking (9 or lower on 1D10). The book places declarations
at the start of the round; a later one is accepted with a warning. Both clear when the round ends.

**Stun weapons.** A weapon whose damage reads *Stun* (tasers, shock gloves, the stundart pistol, the
beanbag gun) deals no hit points. A hit asks the target for a Stun Save at the weapon's printed modifier,
and every further taser hit on the same figure within three turns adds −2 (Core p.107). Darts that print a
soft-armor limit fail against hard armor or soft armor above it, and the card says so; a contact weapon
notes that it needs bare skin. The beanbag gun asks a Very Difficult Body check with Endurance on an
unarmored location and marks a failure *Numbed*. The prompt carries the weapon's printed consequences.

## 3. Cover (post-rework shape)

- **Place cover:** scene tools → **Regions** group → Place Cover → pick a preset ("Brick Wall
  [25]"…) or type your own SP; structure defaults to 3×SP. Confirming arms the next region you
  draw: the Region tools open, you draw the barrier's real shape with any of them (rectangle,
  ellipse, polygon…), and the cover values are written onto what you drew. Draw nothing to
  cancel. **Walls and doors** can carry cover too, straight from the stock wall config.
- **It just works:** there is no enable setting — placing cover IS turning it on. When a shot's
  line crosses cover, the Apply window pre-fills it (editable; typed SP always wins).
- **Cover wears down per bullet.** Every round chews the cover's structure; a long burst can
  destroy a door MID-burst, and the rounds after the break hit at full force. The chat summary
  shows what the cover absorbed and what's left. A destroyed door stands open.
- Repair = restore structure / untick Destroyed on the object.

## 4. Vehicles (post-rework shape)

- **Deploy:** press Deploy on a vehicle item → (players) the GM approves → **the vehicle appears
  on the map next to you**, and its actor files into the Vehicles folder. The item and the
  deployed vehicle stay linked both ways.
- **Board:** stand within a square of the vehicle, right-click YOUR token, click the van icon.
  You take a seat inside the vehicle's footprint — shrunk to ride, still fully clickable and
  targetable (drive-by firefights with real tokens are the point). Drag onto another SEAT square of
  the footprint to change seats; the new seat is yours from then on, through resizes and turns. The
  walking-figure icon steps you out beside the car.
- **Aboard, the only drag that goes anywhere is onto a seat.** A drag that ends off the bodywork is
  refused outright — the token does not go and come back, it simply does not go, and a message says
  who is aboard what. A drag that ends ON the car but on a square that is not a seat (the engine
  block, bare bodywork) is refused the same way, for the same reason: there is nothing there to sit
  in. This holds for the GM too; to move somebody off a vehicle, step them out with the
  walking-figure icon first.
  Dropping onto a seat somebody else already holds is not refused — that seat is a real place to
  aim for — but it does not take: the rider goes back to their own seat rather than sharing a
  square. Which squares are seats is shown on the vehicle sheet's paint grid, where seats and the
  engine block each carry their own colour.
- **Dragging a box round a vehicle selects the vehicle, not its crew.** Riders sit inside the car's
  square, so a selection box drawn over a vehicle used to pick up everybody aboard as well — and the
  next drag then refused each of them in turn. The crew are now dropped back out of any box
  selection that caught their vehicle: you grabbed the car, and they ride with it anyway. Clicking a
  rider still selects that rider (sheets, targeting, everything else), and shift-clicking still
  builds whatever selection you want by hand. However many riders one drag refuses, it says so once
  — and if the vehicle is in the selection too it says nothing at all, because the car is taking
  them with it.
- **Riding:** the crew stay glued to the vehicle while it drives and turns — no throwing anyone
  off on a hard stop. A vehicle is drawn deeper than it is wide because its long axis is the way
  it travels, so it leads with a short face; Foundry turns it to face where you drag it, and the
  seats, the engine block and the armour facings all turn with it.
- **The outline round a vehicle IS the vehicle.** Foundry's own selection box cannot tilt, so a car
  parked at an angle would otherwise sit inside an upright rectangle full of pavement it is nowhere
  near. Vehicles are given a square token big enough to hold the car at any angle, that square's
  border is hidden, and the module draws the car's true outline instead — turned to its heading, with
  a short spur off the nose. Clicking, hovering and targeting follow that outline, so a click on the
  empty ground beside a car selects the ground, not the car. When you select or hover a vehicle the
  outline changes colour exactly as any other token's border would.
- **Footprint** on the vehicle sheet is the CAR's size in squares, across × deep — not the token's.
  Type the shape you want and the token resizes itself to suit; the seats, the engine block, the
  paint grid and the cover geometry all follow it.
- **First load after this update:** every vehicle already in your world is measured once. Cars that
  were built broader than they were deep — everything the module shipped before the facing fix — are
  turned to run nose-first, which is what stops them driving sideways. They do not move on the map.
  If you genuinely wanted a broad, shallow vehicle, type its figures back into the Footprint field
  and nothing will change them again.
- **Occupancy:** the vehicle shows an aboard count; its sheet lists riders with per-person
  step-out buttons; your own sheet shows an "Aboard" strip while riding. A control on the
  vehicle's HUD fades occupants (only on your screen) when you want to admire the car.
- Vehicle damage, SDP, and Maximum Metal combat: (stub).

## 5. Shopping (stub)

GM opens the shop, players buy from the compendium-backed catalog with live pricing and GM
curation (supplement visibility, price overrides). First open of a session stocks the shelves
(brief loading panel).

**Which compendiums stock the catalog** is the GM's choice. The **Compendiums** section at the bottom
of the shop's filter drawer lists every Item compendium in the installation, your world's own included,
each with a checkbox and the number of rows it puts on the shelves. Everything is on except the base
system's four add-on packs (bulk imports that repeat core weapons), which stay off until you tick them.
A compendium you create later, and anything you add to or change in one, reaches the shelves on its
own — no reload; **Refresh** rebuilds the catalog on demand. The separate *Hide the Pistols-Add /
Rifles-Add compendiums from players* setting only governs the Compendium sidebar.

**Your own items on a shelf.** In a shop's builder, drag an item onto the **Vendor** tray from the Items
sidebar or from any compendium. A compendium item is stocked as that record. A world item that was
imported from a compendium is stocked as the record it came from. Any other world item — your homebrew —
is stocked as itself: it is marked as a catalog source, keyed by its own id, and the shelf follows the
item live, so editing it in the sidebar changes the shelf and deleting it empties the row. Such items
also appear in the full catalog, under *World items* in the Compendiums section. Items on a character
sheet cannot be dragged in; drag from the sidebar or a compendium instead.

**The shotgun shelf.** A shotgun's ammunition row offers the shells the books print — shot, AP, flechette, slug,
stundart, APFSDS, flare, flash-bang, gas, HE, smoke, stingers and thermite — at the printed prices (a shell priced per
round is that price times the box of twelve). A shell whose special effect is not yet automated fires as the pattern
the shotgun already fires, and the box you buy carries the book's own line in its notes so you can rule it by hand.

**Clothing is priced as printed.** The base fashion pack lists each garment at each style — Generic
Chic, Leisurewear/Urban Flash, Businesswear, High Fashion — at the book's price for that style, so the
shop applies no separate style multiplier.

## 6. Weapon & ammo effects (stub — see FX-RAIL for the full visual reference)

**Aiming a shotgun pattern.** While the pattern is being aimed, a second line under the readout names every
figure the corridor overlaps and counts them, and each one's square is outlined. It uses the same test the
placed pattern is resolved by: any part of a figure's square inside the strip counts (Core p.108: 1 m wide at
close range, 2 m at medium, 3 m at long). Nothing about the rule changed; the question is answered before the click.

**The weapon line.** A weapon's sheet strip and its Combat tab row print the book's one-line statement in the
book's order — WA · damage · (ammunition) · loaded/shots · ROF (single/full where both are printed) · ST/VR/UR ·
range — with the whole words and the ammunition's registry name on hover.

On by default; one master switch (*Display: Weapon-Fire Effects*). Sounds ride each player's own
interface-volume slider. Ammo loads that would visibly differ, do; blood is a separate opt-in
world setting, off by default.

## 7. Radiation & hazard zones (stub)

## 8. Improvement Points

Two modes, one setting. **Simple** (the default) gives every character a fungible IP pool the GM
tops up by hand — ignorable if your table doesn't track advancement. **RAW auto-tracking**
(*Improvement Points: RAW auto-tracking*) turns on the full per-skill system described here: skill
rolls collect themselves for the GM to rule on, IP banks per skill, and players level a skill from
its own bank (then the pool).

**The pipeline.** IP moves through three stages, named across the top of the tracker:

`roll → QUEUED → PENDING → BANKED`

- **Queued** — a player rolls a skill; the roll lands in the GM's queue. Nothing is awarded yet.
- **Pending** — the GM awards a queued row an amount. Pending IP is the GM's working figure and is
  **hidden from the player**, so you can revise it, or hand out a session's worth at once.
- **Banked** — **Apply** releases all pending IP to the players. Banked IP is what a player spends.

**Apply applies, and nothing else.** It banks pending IP and starts a new throttle cycle. It does
not award, skip or discard anything in the queue: rows you haven't ruled on are still there
afterwards, and awarding one later simply puts it in the next cycle's pending. To throw queued rolls
away, use **Clear queue** — it asks first and tells you how many rolls are about to go.

**Working the queue.** Each row is one character + one skill. Type the IP and press **Enter** (or
click ✓) to award it; ✕ discards that row. Under the manual model a row arrives carrying the last
figure you typed, so a run of equal awards is Enter, Enter, Enter. Under the *Auto baseline + GM
bonus* model a row arrives already ticked as a success — worth the baseline as it stands — and the
number field beside it adds a bonus on top; untick the tick if the use taught nothing.

**Repeat rolls group.** Rolling the same skill five times makes ONE row reading `Name · Skill ×5`,
not five rows. The count is all the row says — no average, no best-of, because a summary invites
ruling on the summary and hides the roll that mattered. Click the row to open it: every roll is
listed newest first with its total and how long ago it happened, and each carries a small ✕ that
**drops that roll out of the group** (junk and spam come out; the count follows). The award stays at
group level — one amount, one ✓, one throttle count for the row. Want to pay for exactly one roll?
Prune the group down to it.

**Balances.** Below the queue, one collapsed line per character shows their pool and everything they
have banked; open it for the per-skill rows. Pool and banked are editable — type an absolute value
to correct a mis-award. The filter box matches characters and skills as you type.

**While no GM is connected, skill rolls are not queued.** They are not held and delivered later,
by design: a login should not detonate a backlog. Weapon fire never queues in any case — only skill
rolls do. The tracker states this in its footer.

**Two safety rails.** The queue holds 100 rows; beyond that the oldest age out, announced once.
(Repeat rolls are cap-neutral — a spree of one skill is one row.) And if 20 rows sit un-awarded, a
one-time prompt offers to open the tracker, clear the backlog, or turn RAW tracking off.

Other settings worth knowing: **award model** (manual vs auto baseline + amount), the **anti-grind
throttle** (off / diminishing returns / one award per skill per cycle), **skill lock** (who may
hand-edit skill levels), and **hide the IP UI entirely** for tables that don't use it at all.

## 9. Chipware & skill chips (stub)

## 10. Calling in an AV (Trauma Team, police, military, anyone)

GM only — players never see the control. With the free **Sequencer** and **JB2A** modules installed, a
button on the token tool group (**Call In An AV**) flies an aircraft onto the map: a marked landing
area, a descent, downdraft and dust, the figures stepping off one after another. Pressing the control
again sends the aircraft away.

- **The window.** The button opens one window before you place anything.
  - **Aircraft image.** Click the picture, the same way you click a character's portrait, and choose any
    image in your world's files (a top-down vehicle token works best — the heavy AV in a vehicle-token
    pack, say). It is fitted to the aircraft's long side with its proportions kept. Leave it alone for
    the built-in shape. The window remembers your last picture and squad until you reload; a picture
    chosen after the window has closed applies to the next call.
  - **Place crew tokens.** Off by default: the arrival alone, nothing created. On: tokens for the
    actors in the squad list are placed as each figure leaves the aircraft. Hover the words for the
    short version.
  - **The squad list.** Drag actors straight from the sidebar's Actors tab onto the window: each
    becomes a row at count 1, and dropping the same actor again adds one more of it. Or use **+ Add
    actor** and pick from the list. Each row is one actor and how many of it step off; rows step off in
    order, so put the medtech first if you want the medtech first. Only this world's own actors can step
    off (not compendium entries) — the module ships no NPCs.
  - **How many.** As many as you like. Figures step off five wide in a rank just past the aircraft,
    and every fifth starts a new rank directly behind the first. A mark is drawn only where someone
    actually steps off: no crew, no marks; three crew, three marks. Nobody is ever placed off the map —
    a landing area marked at the edge still puts every figure on the scene.
- **Then place.** Confirm, move the ghost rectangle to where the aircraft lands, click. Every figure
  is placed **unlinked** (its own copy, the way five mooks dragged from the sidebar would be), whatever
  the actor's own prototype says. The tokens stay when the aircraft leaves; they are yours to move.
- **Other players' screens.** Everyone sees the same arrival and the same aircraft image; only your
  client writes the tokens, so one call is one squad.

## 11. Over-time effects on weapons (acid, fire)

Any weapon can carry effects that keep working after the hit: an acid-tipped monokatana, a squirtgun
of acid, an incendiary blade. On the weapon sheet, under **Over-time effects**, press **+ Add
effect** for a row. Each row is one effect: its type, how many rounds it lasts, and its roll. A weapon
carries **at most one acid row and one fire row**; the button adds whichever is missing and disappears
once both exist. A loaded round's own effect still applies on top of the weapon's. Hover a row's type
for the full explanation of that effect.

- **Acid** works the way Core p.107 prints it. The acid is rolled **once**, when the hit lands, and
  that number comes off the armor at the hit location **every round** for the rounds stated. The
  round the armor runs out, whatever is left of that round's acid sears into the body as damage and
  the effect is spent. A new acid row starts at 3 rounds of 1d6, the book's figure per pellet. Clear
  the roll and the weapon's own damage at the location is the acid, which is the book's squirtgun
  (two pellets, 2D6, that number per round for 3 rounds). A hit that got through the armor on its own
  already did its damage; its acid eats the armor and does not sear again.
- **Fire** burns hit points at the location each round, halving every round unless the row is marked
  **flat** (the flat box is drawn on fire rows only; acid never halves). A blank roll burns for 1d6, the
  incendiary load's own figure. Fire lights only when the hit penetrated, as the book has it.
- Choosing a type resets the row's numbers to that effect's figures, so you never need to know
  them: acid is 3 rounds of 1d6, fire 2 rounds of 1d6. Edit either afterwards. The roll box takes a dice
  formula (1d6, 2d6+1); anything else is refused and the saved roll kept.
- Both conditions show on the token as before, and the round-by-round narration lands in chat.

## 11. Settings reference (stub — regenerate at release; every setting, its default, and who it's for)

> **2026-08-29 settings trim:** ~23 world switches were retired or merged in one pass. The
> governing principle is action-as-consent: a rule you engage by *doing something* (loading a
> round, placing a zone or a wall, pressing a tracker button) needs no world switch — using it is
> opting in, ignoring it is opting out. What remains in the menu is genuine rule/book choices
> (armor mode, limb model, the supplement layers), permission scoping, and per-user display
> preferences. Regenerate this section from `module/settings.js` at the next release.

### Cyberlimb option slots, hands and feet

A cyberlimb holds up to four options, and a hand or foot counts as one of them (Core p.89). The two
limbs start differently, and the sheet shows the difference rather than hiding it:

- **A cyberarm ships bare.** Its badge reads 0/4. A hand is bought separately and takes one slot
  (Core p.90), so an arm with a Standard Hand reads 1/4.
- **A cyberleg ships with a basic foot module** (Core p.89, "cyberlimbs automatically come with basic
  foot modules"). That foot already occupies one of the four slots, so an empty leg reads 1/4 and lists
  a greyed *Basic foot module (included)* row. A purchased foot **replaces** it: install a Standard
  Foot and the row disappears, the foot takes its place, and the badge still reads 1/4. A second foot,
  or a foot forced into an arm, pays a slot like any other option.

Hands and feet are recognised by their item type (the base compendium marks them CYBERHAND and
CYBERFOOT); a homebrew foot joins the rule by carrying that type. Hover the small note beside a hand
or foot row on the body map to see which case applies.

### Hit locations and the limb-damage model (moved here from the old setting hint)

The **Combat: Limb-Damage Model** setting changes what a wound *does* to an arm or leg, not
*where* hits land. Every hit — including the module's suppressive, area-effect, and
vehicle-occupant hits — rolls on the core rulebook's hit-location table, because that is where
the base Cyberpunk 2020 system rolls every regular attack; one fight should not run two
different anatomies. W4RST4R's own chart (which adds the groin) waits on hit-location support in
the base system, expected in its 1.2.

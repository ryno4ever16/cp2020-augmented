# The FX rail

*First edition — 2026-08-09. Covers `module/fx/effects.js` and the seam that feeds it, plus the one
thing a shot puts on the canvas that is not a sprite: the shotgun's shot pattern
(`module/combat/spread-zone-look.js`, and the flow that places it in `module/combat/damage-hooks.js`).*

This is the maintainer's document for everything the module draws when a gun goes off. It is written
for someone who has never read a development report: every number here is either measured on a real
install or ruled by the module's user, and where the two disagree the document says which is which.

**The one rule to read first.** `module/fx/` is the *only* place that knows about outside effect
engines. Every asset key, every colour, every duration and every geometry constant lives there — in
`effects.js` for everything a trigger pull draws, and in `status-fx.js` for the marks a figure wears
while a condition is on it (§2a). If an animation looks wrong, one of those two files is where it is
wrong; nothing else needs opening. *(The rule named `effects.js` alone until 2026-08-12; it was always
about containment, and containment is now the folder. `status-fx.js` asks every capability question
through `effects.js`'s own answers, so there is still exactly one adapter to the engine.)*

---

## 1. Architecture

### 1.1 The seam

```
   base system fires a weapon
        │
        │  (the base emits no hook of its own — module/seam-shim.js wraps its fire
        │   methods and its card render, and raises one instead)
        ▼
   Hooks: "cyberpunk2020.weaponFired"  ── payload ──┐
        │                                           │
        ├─→ module/combat/damage-hooks.js           │  (damage: what happened)
        └─→ module/fx/effects.js  fxWeaponFired()   │  (presentation: what it looked like)
                                                    │
                            both read the SAME payload object
```

The payload is one resolved burst against one target. Its presentation-relevant fields:

| Field | Meaning | Set by |
|---|---|---|
| `attackerId` | **whose** shot it is — the ACTOR id, which cannot name a figure on the map | seam shim |
| `attackerTokenId` | **which figure fired** — the origin every effect is drawn out of | seam shim, captured at the trigger pull (see below) |
| `weaponId` / `weaponName` | which weapon (id is exact — two same-named weapons can carry different ammo) | seam shim |
| `shotsFired` / `shotsHit` | rounds spent and rounds that landed **for this card** | the base's own card data |
| `areaDamages` | one entry per landing round, by hit location | the base's own card data |
| `targetTokenId` | the card's own resolved target — **damage-flow routing** | the card |
| `fxTargetTokenId` | the aimed-at token — **presentation only**, set on every fire mode | seam shim |
| `firedByUserId` | the one client that resolved the shot | seam shim |
| `fumbleRuled` | the base actually *resolved* a fumble (not merely "a 1 was rolled") | seam shim |
| `fumbleClass` | **which row of the base's fumble table was ruled** — `plainMiss` \| `noDischarge` \| `harmlessDischarge` \| `ownSide`, or null when it could not be read. Only `plainMiss` is drawn (§4.1) | seam shim, derived once in `combat/fumble-outcome.js` from the base's own table die |
| `modifier` | the loaded ammo's modifier id — **the ammo overlay's input** | seam shim, from the loaded ammo item. Sits **beside** `caliber` in `AMMO_EFFECT_FIELDS`, never instead of it: the two answer different questions (which load, which cartridge) and a build that swapped one for the other cost `dualPurpose` its identity for a day — see §6, 2026-08-09 |
| `caliber` | the cartridge in the chamber — **the pattern flow's input** | seam shim, from the loaded ammo's `caliber`, falling back to the weapon's own `ammoType` |
| `armorMultSoft`, `penDamageMult`, `spreadMode`, `dotType`, … | the loaded ammo's mechanics | seam shim, from the loaded ammo item |

Two target fields exist on purpose. `targetTokenId` decides whether the damage window opens
mid-action; `fxTargetTokenId` only says which way the shot was pointed. Folding them together would
silently move every single-shot and burst card onto the mid-action damage path, which the user
explicitly did not want.

**⭐ THE ORIGIN FIELD — `attackerTokenId` (2026-08-10).** The actor id names an ACTOR, and an actor can
have several figures drawn at once; an unlinked figure's own actor even carries the base actor's id. So
resolving the origin from `attackerId` can only answer *"whichever figure was placed first"* — which is
what a shot fired from the second copy of a figure used to do: it drew its flash, its muzzle work and
its rounds out of the first one. The seam captures the firing figure at the trigger pull, where the
identity is unambiguous, in this order (`_firingTokenId`, `module/seam-shim.js`):

1. a **synthetic actor** (an unlinked figure's own actor) belongs to exactly one figure and names it;
2. else the figure the firing user has **selected** on the viewed canvas — what an ordinary turn leaves
   selected;
3. else **core's own speaker resolution** for that actor (which itself prefers a selected figure and
   otherwise takes the actor's first drawn one);
4. else `null` — nothing could be established.

The rail reads it through `shooterTokenForPayload(payload, actor)` (`fx/effects.js`), used by BOTH the
fan-out and the tail arithmetic so the window a caller waits out is measured from the same figure the
shot is drawn from. It **falls back to `shooterTokenOf(actor)`** in two cases — the field is absent (an
older or re-emitted payload) or it names a figure this client is not drawing (a payload relayed from
another scene) — so a payload without it behaves exactly as every payload did before the field existed.
`shooterTokenOf` itself is untouched; whether a shot with no figure on the *viewed* scene should draw at
all is a separate open question (§8) and is deliberately not decided here. The same field name is what
the suppressive payload has always used, and the suppressive wrapper now captures it by the same rule.

### 1.1a Two resolution flows, and the one question that chooses between them

One payload is resolved by **exactly one** of two flows, and they never overlap:

```
   cyberpunk2020.weaponFired  ── payload ──▶  spreadFlowModeOf(payload)   (module/lookups.js)
                                                        │
                    ┌───────────────────────────────────┴────────────────────────────┐
                    │ "single"                                                       │ "buck" / "flechette"
                    ▼                                                                ▼
   SINGLE-TARGET FLOW                                          PATTERN FLOW
   damage-hooks.js _hookWeaponFired                            damage-hooks.js _hookSpread
   · one target, resolved by hit location                      · a ray from the shooter, width + damage by range band
   · DamageDialog, or the card's Apply button                  · EVERYONE in the path, no evasion (CP2020 p.109)
   · waits on presentationSettled()                            · GM aims a GM-only zone, then ONE Confirm card
                                                               · confirm applies, posts one result card, scatters
                                                                 the burning load's fires down the
                                                                 path, deletes the zone
```

⭐ **What the pattern CARRIES** (2026-08-10, review finding F7). The zone the GM aims is the only record
of the shot by the time anyone clicks Confirm, so it has to carry everything the shell will do — not just
the armour half. Its flags hold the armour terms (`ap`, `edged`, `mono`, `armorMult*`, `penDamageMult`),
the banded damage and geometry, both lifecycle clocks — **and the load's per-hit riders**
(`stunSaveOnHit`, `stunSaveMod`, `dotEnabled`, `dotTurns`, `dotType`, `dotDamageFormula`, `effectTypes`).
`_confirmSpreadZone` applies those riders through `_applyAreaHitToToken`, which makes the **same two
calls the single-target flow makes** (`updateTaserState`, then `applyDotFromPayload`) in the same order,
once per landed shell per token. A load with no riders stores the inert values and neither call does
anything, so the explosion path through the same helper is unchanged.

Since 2026-08-09 there is a **third** caller of that same question and it is on the presentation side:
`patternFlowOwns(payload)` in `fx/effects.js`, which decides whether the fan-out draws the burning
ground or leaves it to the pattern's own confirm.

All three ask **one shared site**, `spreadFlowModeOf(payload)` in `module/lookups.js`, so they cannot
answer differently. That site is `spreadModeForAmmo` — what the *round* is — plus the pattern's world
switch, which is what the module will *do* with it:

```
spreadModeForAmmo(fields)   what the ROUND is        (the caliber rule above — nothing else)
        └── spreadFlowModeOf(payload)   what the MODULE DOES with it   ← the one site all three ask
                 · pattern switched ON  → the derived mode stands
                 · pattern switched OFF → "single": no flow places a pattern, so the ordinary
                                          single-target flow owns every shell, exactly as it
                                          already owns the slug
```

⏪ **The switch used to be read only by the pattern hook, and that was a defect, not a design.** With
the pattern off, the single-target gate stood down because the cartridge derived to `buck` and the
pattern hook stood down because the setting said no — so a shell payload was claimed by **neither**
flow: no apply window, no pattern, no damage. Folding the switch into the shared answer makes "off"
mean what a reader expects, and the presentation follows for free — with the pattern off, an incendiary
shell's burning ground is drawn by the fan-out again, because the confirm that would otherwise have
scattered those fires down the path never happens.

The two damage gates are literally the same call (`_spreadModeOf(payload)`, twice), which is the whole
guarantee: if they ever disagreed, a shell would be damaged **twice** — once by the dialog and once by
the pattern — or not at all. A keeper leg counts the call sites; another asserts the damage rail reads
the world setting **nowhere** of its own.

**The question is asked of the CARTRIDGE, not of a flag.** The shotgun is an area weapon in the Core
rules; buckshot patterns because of what it is. Every shotgun ammo item ever seeded carries
`spreadMode: "single"` (the ammo-modifier seeder's default), so a rule that read the stored field
would have made the book behaviour reachable only by hand-editing every ammo item in every world.
Deriving it at fire time means an untouched world's buckshot fires the pattern on its next shot, with
no migration and no re-seed. The four cases, in decision order:

| Input | Result |
|---|---|
| the `slug` load (by `spreadMode: "slug"` **or** by modifier id) | `single` — the one shotgun load that is a single projectile |
| any other explicitly declared non-single mode (`flechette`) | that mode, unchanged |
| a caliber that is not shotgun-family — **including blank or unknown** | `single` (safe default: no cartridge recorded, no pattern) |
| anything left: a shotgun-family caliber | `buck` |

**The cartridge is recorded under two different names**, and the seam resolves both: an *ammo* item
stores the round it **is** in `system.caliber`; a *weapon* stores the round it **takes** in
`system.ammoType` — the base system's own field, and the only one its weapon schema has (a `caliber`
written to a weapon is dropped). Every shell weapon in the shipped catalogue records a gauge there and
nothing anywhere else, so without the second reading a shell fired on free fire, or from a weapon never
reloaded, would report no cartridge at all and throw no pattern.

### 1.2 What runs where

`cyberpunk2020.weaponFired` is a **local** `Hooks.callAll` — it fires only on the client that resolved
the shot. ⏪⏪ **REBUILT 2026-08-15 — THE PERFORMANCE SCORE (ruled 2026-08-14, "go on 2"; §6).** The
firing client emits **one datagram per payload** (`MSG_SCORE`, carrying the payload verbatim plus the
scene id, sent *after* the face-target turn so a remote show starts when the firing client starts
drawing), and every client — the firing one from its own local call, the rest from the datagram —
runs the **identical fan-out locally** (`fxWeaponFired(payload, { remote: true })`, scene-gated on
the receiving side). Seeded determinism off the payload's own fields is what makes N independent
performances one picture; each client's drops, pacing and audio ride **its own clock**, so picture
and sound can no longer skew against each other on any client.

| Element | Transport now | Notes |
|---|---|---|
| Shot audio | **none — each client plays its own** (`AudioHelper.play(..., false)`) | interface channel, so each player's own slider still governs it. ⏪ was broadcast |
| Muzzle **light** | **none — each client builds and drives its own** from its performance | ⏪ the per-flash datagram (`MSG_FLASH`) and its `holdMs`-rides-the-socket rule are retired; each client computes the identical hold and pulse from the identical payload |
| Sprites (lance, tracer, impacts, smoke, marks) | **none — `.locally()` on every transient section** (the `_held` helper is the one site) | ⏪ was Sequencer's per-sprite socket |
| **Burning ground** | **Sequencer's socket — deliberately still shared** | the one per-shot element left on the engine's broadcast: its scene-wide census (`maxLive`, oldest-out through the engine's manager) and late-joiner replay need the engine's shared bookkeeping. `_held(effect, { shared: true })` |
| Impact audio from the **apply seams** | `AudioHelper.play(..., true)` broadcast — unchanged | an apply runs on ONE client and has no remote performance to deliver it; `fxHitSound`'s `broadcast` option defaults true so an un-updated caller doubles a sound rather than silencing one |
| **Condition overlays** (§2a) | **none — each client draws its own** | the 2026-08-13 ruling that prefigured the score: every client reconciles the same public state to the same answer. `.locally()` on the draw, `push = false` on the end |
| Trauma-team arrival (§2b) | ⏪⏪ **none — each client draws its own from the MSG_LAND relay** (`.locally()` in `section()`, end push off; fixed 2026-08-16) | this file always relayed its own placements, so Sequencer's default push made every element draw once PER CONNECTED CLIENT on top — the once-per-client class's third instance, caught by the zero-red battery on a rig with a standing second GM. Effects are never persisted, so late joiners are unchanged (the referee re-places after a reload, as §8 documents) |
| Face-target turn | an ordinary token document update, **firing client only** (`remote` gate) | **the only document write on this rail** — a remote GM performing it too would double-write the rotation |

### 1.3 Dependency policy

Sequencer and JB2A are **optional**. Sprite verbs no-op silently when they are absent; the muzzle
light and the audio are native and always work. An asset key that the *installed* JB2A tier does not
carry is skipped, never played — `fxDbEntryExists()` is the gate, and every key on the rail passes
through it. All shipped keys are chosen from the **free** tier and are pinned by a keeper leg.

---

## 2. Element reference

Everything one trigger pull can put on screen, in the order it appears.

| # | Element | Asset / mechanism | Gate | Above lighting? |
|---|---|---|---|---|
| 1 | **Face-target turn** | token document `rotation` update, 220 ms sweep | table setting **and** token not `lockRotation` **and** turn ≥ 5° | n/a |
| 2 | **Muzzle light** | native `PointLightSource`, built and driven per render frame. On a burst the source is built **once and held** (`MUZZLE_BURST_LIGHT`, 2026-08-13) — and ⭐ *since 2026-08-14* the held light **pulses**: it rests at `MUZZLE_BURST_PULSE.floor` (0.35) between rounds and pops to full for `popMs` (90 ms) as each round actually arrives, so the strobe read is back at two lighting sweeps per round instead of a build + teardown per round (§6) | always (native) | it *is* a light — clips to walls |
| 3 | **Muzzle lance** | `jb2a.muzzle_flash.single.01.yellow`, trimmed to 110 ms, dwelt by the row's `muzzleMs` | row names `muzzle` — **every class, including the shell again** | yes |
| 4 | **Spark star** | `jb2a.impact.006.yellow` | row names `spark` — **no shipped row does** | yes |
| 5 | ~~Discharge column~~ | ⏪ **DELETED 2026-08-09.** The whole mechanism — asset, 1.25 sq stretch, 55 ms trim, 220 ms dwell, its own colour field and its own tail term — is gone, not disabled. §6 | — | — |
| 6 | **Tracer / pellet fan** | `jb2a.bullet.01/02.orange`, or an ammo's own round (`rubber` → `jb2a.throwable.launch.cannon_ball.01.black`). ⭐ *2026-08-19*: a **painted** (stretched) round is planted at the **muzzle point**, not the token centre (`SPAN_ANCHOR_AT_MUZZLE`) — every cut bakes ink behind its own start anchor and `bullet.01` does so in every band, so the anchor is what keeps it off the shooter's back. A **travelled dash** keeps the centre (its crossing time is derived from the aim distance). Both shapes still take the near-band floor for the file choice. ⭐ *2026-08-25*: the FAN's half-angle is now a **ceiling**, not the answer — the group is clamped to an absolute arrival half-width (`SHELL_CHOKE`, §3.2c), so it stops widening with range | row names `tracer` | yes |
| ~~6b~~ | ~~**Buckshot volley**~~ | ⏪ **VETOED 2026-08-11** and switched off, not deleted. `VOLLEY.enabled: false` ⇒ the resolver answers null, buckshot draws #6 again and #9 comes back with it. §6, §3.2b | — | — |
| 7 | **Mote spray** | `jb2a.impact.006.yellow` at speck size | row names `motes` **and** payload is multi-round | yes |
| 8 | **Smoke puff** | `jb2a.smoke.puff.side.grey` | row names `smokeSingle` **and** payload is *single*-round | **no** (smoke does not glow) |
| 9 | **Hit confirmation** | `jb2a.impact.005.orange`, or one of three promoted keys (fire · ground crack · **dust puff**) | the round **hit** and the row has `impactSquares` — **delayed by that round's own arrival** (§4.2a), and drawn for a round the pacing rule refused as well as for one it drew | yes |
| 9b | **Pellet arrival marks** ⭐ *new 2026-08-11, re-pointed 2026-08-14* | `jb2a.explosion.01.orange` at **0.45 sq**, trimmed to **550 ms**, one at each pellet endpoint — ⏪ the dust ring (`smoke.puff.ring.01.white` / 500 ms) is the recorded revert pair; the fire look was put to the user as a conscious razor override and **ratified** (§3.2b, §6) | the round **hit**, the class draws a **fan**, and the load does **not** set its own landing points alight (§3.2b) | yes |
| 10 | **Burning ground** (aim-point shape) | `jb2a.flames.orange.03.1x1` (Flames03, a 05x05ft ground plate), 0.9 sq, ⏱ **25 s** (was 45 s), one flame per landing point, delayed by the payload's resolved arrival | overlay names `groundFire` **and** ≥ 1 round landed **and** the **single-target** flow owns the payload — **one placement event per payload** | yes |
| 10b | **Burning ground** (corridor shape) ⭐ *moved onto the arrival clock 2026-08-19* | same asset and same lifetime, `GROUND_FIRE.maxPerPattern` (5) flames scattered inside the declared corridor (`patternFirePlanFor`, seeded off the payload including the rolled damage), delayed by the same one resolved `arrivalMs` the marks and impacts take. ⏪ these used to be placed at the GM's **confirm** click; the confirm still owns the case the rail cannot know — an **undeclared** corridor — and the two are kept exclusive by the `railFires` flag the plant stamps on the region. §6 | overlay names `groundFire` **and** the **pattern** flow owns the payload **and** the shooter DECLARED a corridor **and** this is the firing client (the one element on this rail delivered by the engine's broadcast rather than `.locally()`, so one client plants for all) | yes |
| ~~11~~ | ~~**Ground mark**~~ | ⏪ **REMOVED 2026-08-10** — the dark decal that used to be drawn under #10 was withdrawn on user ruling. The flames are unchanged. Revert values in the rulings log below and in the note beside `GROUND_FIRE` in `module/fx/effects.js`. | — | — |
| 13 | **Impact audio** ⭐ *new 2026-08-12, corridor half added 2026-08-14* | `sounds/hit-flesh.ogg` (flesh) / `sounds/hit-sdp.ogg` (structure), native `AudioHelper`, **interface** channel, broadcast | the round **hit** and there is a target token — **delayed by that round's own arrival** (§4.2a), one per landing round, capped at **4**, refused rounds included. ⭐ A **declared corridor** has no target token, so its victims are swept once per payload instead (`patternAudioPlanFor`): every figure standing in the corridor's own polygon, **naked**-wall-occlusion exempt (a figure behind a cover-VALUED barrier is still sounded — the confirm damages it through that barrier's SP; `areaCoverVerdict`, ruling 2026-08-25), each sounded at **its own fraction of the crossing** — and the pattern's apply seam is quiet (`fxSilent`) so the confirm click can never sound the same bodies again (§6) | n/a (not drawn) |
| ~~12~~ | ~~**Hit spray**~~ | ⏪ **REMOVED 2026-08-28.** The element, its draw verb, its per-round issue, its result field, its preload entries and its `goreEnabled` world setting are all gone rather than switched off. It returns in a future release **inside the arrival composition, with no option of its own**. Every value a rebuild needs is in §6 under the dated entry. | — | — |

| 14 | **Delivered warhead** ⭐ *new 2026-08-27* | `jb2a.throwable.throw.bomb.01.black` (thrown) / `jb2a.throwable.launch.cannon_ball.01.black` warm-tinted through `TRACER_COLOR_ROCKET` (launched — ⭐ **the ball SHIPS; the bolt trial was REJECTED by the user 2026-08-27**, §6, and real rocket art remains the standing §8 ask; ⏪ the rejected trial is still declared as `ROCKET_PROJECTILE_BOLT`, one identifier away) — both painted/banded like a bullet family, so the object crosses on the SAME `stretchTo` shape and the SAME arrival ladder machinery, with **one object per throw** (a delivery card reports one round fired, so the fan-out loop runs once and there is no cadence, no drop rule and no queue) | the fired weapon's ATTACK TYPE is Grenade / Missile / Rocket / RPG (`combat/area-delivery.js`), thrown vs launched decided by whether there is a round in the tube | yes |
| 14b | **Detonation mark** ⭐ *new 2026-08-27* | `jb2a.explosion.shrapnel.bomb.01.black` at **2.0 sq / 700 ms** (thrown) · `jb2a.explosion.01.orange` at **2.4 sq**, trimmed to its measured **1067 ms** content end inside a 1367 ms clip (launched) — promoted through the row's own `impactKey`/`impactClipMs`, so it is the ordinary hit-mark element with a different asset | the object arrived — which for a delivery payload is **always**, hit or miss (p.108 sends a missed centre to the grenade table, not to nowhere) | yes |
| 14c | **Detonation audio** ⭐ *new 2026-08-27* | `sounds/explosion-big.ogg`, native `AudioHelper`, **interface** channel, **not** broadcast (it rides the performance score like every other rail sound) — at **0.85** thrown / **0.9** launched, above the impact element's 0.55 and at or below the report | on the payload's **one resolved arrival**, capped at **one per payload**; it REPLACES the body-impact plan for these classes (a warhead going off is not a body being hit), and `railSoundedImpacts` answers **false** so the blast's own per-body impacts still sound at the referee's confirm | n/a (not drawn) |

**The above-lighting rule.** Anything that *emits* light is routed above the lighting layer; anything
*lit by the world* stays below it. This is not cosmetic: measured on the rig at darkness 1.0, a sprite
left in the primary group crushes to a peak of 15/255 whatever the class or filter, and the same asset
reaches 232 the moment it is routed up. **The cost:** that route is above the *vision* mask too, so a
lifted sprite is drawn across ground the viewer cannot see. The engine offers no route that clears the
darkness and keeps the mask. The muzzle light is unaffected — it is a real light source and still
clips to walls, so the flash stays honest about the room even when the bolt is drawn over it.

**Where the burning ground goes (#10), which is the whole of the 2026-08-09 redesign.** A fire is put
where the *rounds* went, never on the target, and neither answer is invented:

| The class draws | Landing points are | Bound |
|---|---|---|
| a **pellet fan** (the shell, by its own class row — ⏪ and any class under a `flechette` or `stundart` load until those rows stopped naming a count, 2026-08-10 and 2026-08-11; no overlay row forces a fan any more) | a subset of the very endpoints the tracer fans to, picked evenly across the cone | `maxPerPayload` = 4 |
| **one bolt** (every other class) | one point per landed round, scattered inside a 0.8-square disc around the aim — the payload says how many rounds landed and never where, so the disc is an admission rather than a claim | `maxPerPayload` = 4 |
| a **shot pattern** (buckshot, RAW) | scattered inside the pattern polygon, beyond its first 30 %, placed when the GM **confirms** | `maxPerPattern` = 5 |

The scatter is **seeded off the payload** (`fxSeedOf` → `seededRng`), so two clients computing it agree
and a test can compute it twice. Across bursts a scene holds at most ⏱ **`maxLive` = 12** flames (was 24); a
placement that would exceed it ends the **oldest** first, through the engine's own manager, which
relays the end to every client exactly as the placement was relayed.

⏪ **The hit spray's own paragraphs stood here and are RETIRED WITH THE ELEMENT (2026-08-28).** Its
direction ruling, its per-landing-round rule, its measured cap and the above-the-lighting departure it
was the last holder of are all preserved verbatim in §6, under the removal's dated entry, so a rebuild
is a transcription rather than a re-derivation. Nothing on the rail takes the routing departure today.

**What a landed round SOUNDS like (#13), added 2026-08-12.** The rail has always played the weapon's
own report from inside the fan-out loop; this is the other half — the noise at the far end of the shot.

*Two clips, chosen by what took it.* `hitSoundKindFor` asks `bearsStructuralSdp` — the predicate the
removed hit spray also asked — so structure and flesh cannot disagree about one target: a vehicle, a
powered-armour suit or a full-conversion cyborg sounds as **structure**, everything else as **flesh**.
Assets are resolved through `_deliveredSrc` exactly as the reports are, so a build that ships without
them is silent rather than broken — the audio equivalent of the missing-key skip.

*Levels, measured off the shipped files rather than off their sources.* Both candidates arrive as
Freesound MP3 previews and are transcoded to Ogg Vorbis for delivery, and the transcode moved the flesh
clip's peak by ~0.95 dB — so a gain computed from the MP3 would have been wrong by that much.

| file | peak | loudest 100 ms | duration |
|---|---|---|---|
| `hit-flesh.ogg` | −1.23 dBFS | −18.68 dB | 0.157 s |
| `hit-sdp.ogg` | −2.58 dBFS | −12.83 dB | 0.418 s |

`HIT_SOUND.structure.gain` = **1.1677** (0.8677 / 0.7431) peak-matches the two to each other, so
choosing a clip is not also choosing a loudness. `HIT_SOUND_VOLUME` = **0.55** sets both **against the
reports**: the shot assets peak at +1.88 (pistol) / +1.45 (smg) / +0.44 (rifle) / +0.50 (heavy) dBFS and
play at `SHOT_VOLUME` 0.8, so a pistol report reaches ~0.99 of full scale and an impact reaches ~0.477 —
**6.4 dB under the report of the weapon that caused it**, which is the relationship a downrange event
should have to a muzzle event the listener already heard.
⏪ *Re-measured 2026-08-19 and the fourth figure was stale*: the list read "−0.38 dBFS" for the shell,
which predates the 2026-08-07 asset swap and was never re-taken — the clip that actually shipped sat at
**−42.05 dBFS** and was inaudible. It is now −1.53 after the level correction, and the shell is the one
class that plays at its own level (`soundVolume` 0.58) rather than at `SHOT_VOLUME`. See §6.

*Variation is by LEVEL, because this host has no rate.* The note on `sfx()` records at length why a
per-round playback-rate wobble cannot be delivered uniformly here (no `playbackRate`, no `detune`, and
the broadcast path discards extra fields). Volume **is** carried on both paths, so `HIT_SOUND_VARIANCE`
= `[1, 0.9, 0.96, 0.86]` is applied by round index — deterministic and indexed rather than rolled, so a
keeper asserts the ladder by value.

*The cap is 4, stated in its own right.* ⏪ It used to be taken **by import** from the hit spray's cap so
the two moved together; that element was removed 2026-08-28 and the number stayed. It is deliberately
**not** the mark's 30: thirty
marks are thirty sprites over thirty squares of canvas and the eye reads them as thirty confirmations,
where thirty copies of one 0.16 s clip inside a two-second burst is one continuous noise.

⚠ **The rail sounds a round that LANDED, not one that PENETRATED, and that is a documented asymmetry.**
At the arrival nothing knows whether the round beat armour — penetration is computed at apply time — so
the rail uses exactly the information its two neighbouring draws already use. The **apply-side** legs,
which do know, are penetration-gated: a hit stopped dead by armour is silent there, and a hit that
routed into a cyberlimb's own SDP sounds as *structure* even on an otherwise flesh target, because
`routesToSdp` answers per **zone** where the rail can only ask about the actor.

**The three seams, and the one flag that keeps them from doubling.**

| Seam | Where | Sounds when |
|---|---|---|
| the rail | `fxWeaponFired` → `markAndBleed` | a round LANDED — delayed by that round's arrival, capped at 4 |
| personnel apply | `applyLocationDamage` (**not** `applyAreaDamages`) | `!fxSilent` **and** the round penetrated **and** it moved something |
| structure apply | `applyVehicleDamageCore` · the ACPA frame block | `!fxSilent` **and** SDP actually moved (`res.through > 0`) |

`fxSilent` is threaded by the caller and is named for what it DOES rather than for one of the two
reasons a caller has for setting it: the flow **came off a shot the rail already sounded**
(`routeWeaponFiredToVehicle`, the pattern confirm; the retired `_autoApply` route and its `"auto"`
relay mode were the other two until 2026-08-14), or the apply **is not an impact at
all** — a burn or acid tick, accumulated damage becoming permanent, a radiation dose, an ACPA pilot's
overflow from a hit the suit already voiced. Each call site says which.

⭐ **The personnel leg sits one seam LOWER than it first looked.** The hand-applied damage dialog calls
`applyLocationDamage` directly, row by row, and never touches `applyAreaDamages` — so a leg placed on
the latter would have left the module's most-used manual path silent. `applyAreaDamages` only threads
the flag down.

**The un-indexed caller's bound.** The fan-out counts its own impacts and hands each one an `index`, so
it is exempt. An apply seam cannot: it walks its rows in one synchronous loop with no payload to count
against, and N un-indexed plays in a single tick phase into one smear rather than reading as N hits. So
an un-indexed call takes its index from a rolling counter that resets after `HIT_SOUND_BURST_WINDOW_MS`
(**700 ms**, a shade over the longest clip plus a reading pause) and is **refused** past the cap inside
one window — reported as `skipped: "burst"`.

⚠ **The capture seam is consulted BEFORE the host's audio state** (§9 I). An armed sink never reaches an
audio device, so it cannot care whether the context is unlocked; ordering it the other way makes a
headless keeper measure its own page — which genuinely IS locked, since a run never produces a user
gesture on the game document — instead of the element. Measured on the rig: `pageAudioLocked: true`.

---

## 2a. Condition overlays — what a figure wears while something is wrong with it

*Added 2026-08-12. `module/fx/status-fx.js`, and the keeper is
`tests/cp2020-augmented-status-fx.mjs`.*

> ⛔⛔ **NOT WIRED IN 1.2.0 — PARKED (user ruling 2026-08-27, the pre-ship walk).** The five rows below
> are half-baked as they stand: the death ring "doesn't glow and is almost invisible in dark scenes",
> and the rest were judged the same way in one pass. `registerStatusFx` is **no longer called** from
> `module/cp2020-augmented.js` — the import and the `wire("condition overlays", …)` line were both
> removed there, and re-wiring the feature is exactly those two lines coming back. **Nothing in the file
> changed**, and nothing in this section is stale: it documents a working feature that is not being
> shipped yet, to be reconsidered in a future release once the look is worth a table's eyes.
>
> Consequences a reader will meet: the keeper marks its live-path legs **skipped by ruling** rather than
> deleting them (its resolver and geometry legs still run, because those ask the module a question and
> need no listener); and the review bench's condition-row parity leg prints its reading instead of
> asserting it. ⭐ **No `lang/en.json` key is orphaned by the parking** — verified by search: the file
> localizes nothing at all, because every visible string the feature needed belonged to the mechanisms
> that raise the conditions, and those all still ship.

Everything above is drawn **because a trigger was pulled**. This section is the other kind: a looping
mark that rides a figure for exactly as long as a condition is on it, and goes the moment it clears.

⚠ **The rail's one rule now reads `module/fx/`, not `module/fx/effects.js`.** The rule was always about
containment — one place a reader goes when a drawing looks wrong — and effects.js had reached 5 262
lines. The condition table lives in its own file beside it and asks every capability question through
effects.js's own answers (`sequencerActive`, `fxDbEntryExists`, `tokenRadiusPx`,
`LIT_SPRITE_ABOVE_LIGHTING`), so there is still exactly **one** adapter to the outside engine.

### 2a.1 The closed inventory — every condition this system can put on a figure

Two roads reach a figure and the resolver reads both. **The base system registers no status effects of
its own** — verified by literal-string count across every `.js`, `.json`, `.hbs` and `.css` in the
installed system: `statusEffects` 0 files, `CONFIG.statusEffects` 0, `toggleStatusEffect` 0,
`ActiveEffect` 0, `.statuses` 0, `TokenDocument` 0. Its only `CONFIG` writes are document classes and
DataModels. So a token carries **exactly Foundry core's default list**, and the module's own mechanisms
speak that same vocabulary. Read on core 14.364, 34 ids:

`dead · unconscious · sleep · stun · prone · restrain · paralysis · fly · blind · deaf · silence · fear
· burning · frozen · shock · corrode · bleeding · disease · poison · curse · regen · degen · hover ·
burrow · upgrade · downgrade · invisible · target · eye · bless · fireShield · coldShield · magicShield
· holyShield`

| Marker | Detection source | Written by | Value domain | Treatment |
|---|---|---|---|---|
| **Dead** | condition id `dead` | `DamageApplicator.js:182` · `save-rolls.js:404,428` (death save) · `mech/borg.js:342` | present / absent | ✅ **ships** |
| **Unconscious** | condition id `unconscious` | `save-rolls.js:373` (failed stun check), lifted again at `:572` by the recovery check | present / absent | ✅ **ships** — as the *stunned* row, because this engine's stun outcome IS `unconscious` |
| **Stunned (hand-set)** | condition id `stun` | nothing in the module — a GM's own token-HUD toggle | present / absent | ✅ **ships**, same row |
| **On fire** | `flags.cp2020-augmented.fireDotState` | `damage-hooks.js:1436-1493` (per-turn burn, HP) | array of `{location, turnsLeft, formula, mult}`; absent or `[]` = not burning | ✅ **ships** |
| **Burning** | condition id `burning` | ⏪ **2026-08-13: the module now writes it too** — `save-rolls.js mirrorDotStatus` raises it with the fire flag and the per-turn tick lowers it with the last marker; a GM's own token-HUD toggle still sets it independently | present / absent | ✅ **ships**, same row |
| **Acid / armour degradation** | `flags.cp2020-augmented.dotState` | `damage-hooks.js:1389-1425` (per-turn SP loss) | array of `{location, turnsLeft, …}`; absent or `[]` = clear | ✅ **ships** |
| **Corroding** | condition id `corrode` | ⏪ **2026-08-13: written by the module too**, same mirror, same pair of ends | present / absent | ✅ **ships**, same row |
| **Poisoned** | condition id `poison` | **nothing** — no module mechanism produces poison today | present / absent | ✅ **ships** (the core id only) |
| **Wound state** | `actor.woundState()`, derived `Math.ceil(system.damage / 4)` — a METHOD, there is no `system.woundState` | base system `actor/actor.js:509-514`; the only write site for `system.damage` is `actor-sheet.js:532-537` | integer 0–10: 0 unhurt · 1 Light · 2 Serious · 3 Critical · 4–10 Mortal 0–6 | ⚠ **no treatment — awaiting the user's call** |
| **Taser / stun accumulation** | `flags.cp2020-augmented.taserState` | `damage-hooks.js:1712` | `{count, round, mod}` | ⚠ **awaiting call** |
| **Choking** | `flags.cp2020-augmented.chokeState` | `damage-hooks.js:1506-1512` | `{formula, …}` | ⚠ **awaiting call** |
| **Stabilized** | `flags.cp2020-augmented.stabilized` | `save-rolls.js` (successful stabilization roll) | `true` / absent | ⚠ **awaiting call** |
| **Radiation — current exposure** | `flags.cp2020-augmented.radExposure` (+ `radHistory`, `radBandCrossed`, `radExposureSeq`) | `radiation/radiation.js:388-391` | numbers (rads) | ⚠ **awaiting call** |
| **Radiation — stat loss** | `flags.cp2020-augmented.radState` | `radiation/radiation.js:288,489,582` | marker array, each tagged `{seq}` | ⚠ **awaiting call** |
| **Drugged** | `flags.cp2020-augmented.drugState` | `mech/drug.js` (`DRUG_FLAG`) | marker array | ⚠ **awaiting call** |
| **Addicted** | `flags.cp2020-augmented.addictionState` | `mech/drug.js` (`ADDICTION_FLAG`) | marker array | ⚠ **awaiting call** |
| **Consumable timer running** | `flags.cp2020-augmented.consumableState`, **plus** a real inert `ActiveEffect` carrying `flags.cp2020-augmented.consumableItemId` | `mech/consumable.js:98-133`; since 2026-08-14 also every ACTIVATED INITIATIVE BOOST, which reads a 5-turn clock onto itself at prepare time (`mech/speedware.js`) | marker array / one effect per running item | ⚠ **awaiting call** — this one already draws core's own icon on the token |
| **Flesh limb lost** | `flags.cp2020-augmented.fleshLimbStatus` | `DamageApplicator.js:200,221`, `mech/cyberlimb.js` | per-limb status map | ⚠ **awaiting call** |
| **Cyberlimb SDP damage** | `system.sdp.current.<zone>` vs `system.sdp.sum.<zone>` | base system `actor-sheet.js:327-336` | integer per zone; `0` = destroyed **by convention only — the base draws no conclusion from it** | ⚠ **awaiting call** |

**Recorded as NOT conditions**, so the list above is closed rather than merely long: the combat-posture
flags (`dodging`, `parrying`, `aimRounds`, `waitingForTurn`, `waitingAfterId`, `actionCount`,
`actionCountRound`) are one action's bookkeeping, not a lasting state; `preStunMovement` is the saved
walk speed the unconscious lock restores; and `fullBorg`, `ammoTracking`, `loadout`, `visionPick`,
`mechBaseLight`, `mechBaseSight`, `origMountZone`, `originX/Y`, `damagePayload`, `reputation` are
configuration or transport. **Cyberpsychosis has no marker of any kind** on either side — there is
nothing to detect.

⛔ **Why the awaiting-call rows have no look.** The user's instruction was that conditions which do not
read straight across from the source material get adapted **with** them. Inventing a picture for
"addicted" or "wound state" is the thing that instruction exists to prevent, so those rows sit in §8 as
calls rather than in the table as guesses. Each is **one row** in `STATUS_FX_ROWS` when a call arrives —
a table entry, not a code change.

### 2a.2 The five shipped rows — THE RING STANDARD (reworked 2026-08-12)

**User ruling 2026-08-12: "All of our effects should look like this ring effect."** The reference
setup dresses its conditions as a ring riding the figure's rim (its "On Fire" tiers are the JB2A
`shield_themed` fire rings: Mild = below-token, Strong = above-token, Deadly = both at `_03`, the
one tier that is patreon-gated). Every non-ground row is a **ring** now; the 2026-08-11 centered
flame / badge treatments are superseded, each row's old key recorded at its site as the revert.

| Row | Raised by | Database key | Placement | Size / opacity |
|---|---|---|---|---|
| `burning` | `burning` · `fireDotState` | `jb2a.shield_themed.below.fire.01.orange` | **ring**, **below tokens** | `scaleToObject` 1.18 (= 400/339 ink), opacity 0.85 |
| `poison` | `poison` | `jb2a.markers.smoke.ring.loop.bluepurple` **recoloured** | **ring**, **below tokens** | `scaleToObject` 1.0 (ink is full-frame), opacity 0.85 |
| `acid` | `corrode` · `dotState` | `jb2a.shield_themed.below.molten_earth.01.orange` **recoloured** | **ring**, **below tokens** | `scaleToObject` 1.05 (= 400/382), opacity 0.8 |
| `stunned` | `stun` · `unconscious` | `jb2a.shield_themed.below.eldritch_web.01.dark_purple` | **ring**, **below tokens** | `scaleToObject` 1.25 (= 400/320), opacity 0.9 |
| `dead` | `dead` | `jb2a.markers.simple.001.loop.001.red` | **ground**, below tokens | `scaleToObject` 1.25, opacity 0.55 — already a ring; unchanged |

**Every key was decoded before it was chosen** (§9 A/4). The ring set, read off the installed clips
(thirds = mean luminance per clip third; seam = |first − last| frame):

| Clip | Frame | Duration | Thirds | Seam | Verdict |
|---|---|---|---|---|---|
| `shield_themed.below.fire.01.orange` | 400×400, ink 339×345 | 5000 ms | 28.3 / 30.6 / 26.5 | 5.39 | ✅ **taken** — flat across its thirds; the flame flicker masks the seam |
| `shield_themed.above.fire.01.orange` | 400×400, ink 358×361 | 5000 ms | **60.2 / 49.9 / 40.9** | 7.48 | ✗ as a loop — it DECAYS across its own clip and pulses every 5 s. Kept on record as the "stronger tier" one-key swap, carrying this caveat |
| `shield_themed.below.molten_earth.01.orange` | 400×400, ink 382×384 | 5000 ms | 31.0 / 31.9 / 31.0 | **2.59** | ✅ **taken**, recoloured — the cleanest loop of the set |
| `shield_themed.below.eldritch_web.01.dark_purple` | 400×400, ink 320×317 | **10042 ms** | 47.6 / 47.6 / 47.5 | 2.87 | ✅ **taken** — dead flat, native purple, longest loop of the set |
| `markers.smoke.ring.loop.bluepurple` | 400×400, ink full-frame (30 fps) | 5067 ms | 56.9 / 56.9 / 54.5 | 5.05 | ✅ **taken**, recoloured toward green |
| `shield.01.loop.blue` | 400×400, ink 328×332 | 4033 ms | 75.8 / 75.3 / 77.7 | **0.45** | ○ the glass-dome sheen on its own — not layered in v1 (the shield_themed rings carry their own sheen); recorded as the layering option |

Superseded decodes (the 2026-08-11 table: `flames.02.orange`, `flames.01`, `flames.orange.03.1x1`,
`markers.stun.purple.02`, `dizzy_stars`, `markers.poison.dark_green.02`, `bubble.002/001`) remain in
git history at this section; their verdicts still hold for what they measured.

**Two colours are ours, not the assets'.** Acid: hue **−120**, saturate +0.15 rotates the molten
orange to green. Poison: hue **+130**, saturate +0.1 rotates the smoke ring's blue-purple to a fume
green. Reverting either is deleting one field.

**⏪ Reference-exact, and what it costs** (user ruling 2026-08-12: *"reference exact"*). The reference
draws its `Below` ring UNDER the mini. Ours briefly rode ABOVE the token so `aboveLighting` could keep
it visible on unlit squares — the rail's standing visibility ruling — and the user ruled the other way:
every row now carries `below: true` with `aboveLighting: false`, so all five draw under the figure.

**The accepted cost, stated plainly:** below the tokens is below the **lighting**, so on an unlit
square a condition ring is not there to be seen. That was the `dead` row's documented trade and it is
now every row's. The token's own core status icon is unaffected either way and still carries the fact.

**The way back is one field, per row:** drop `below` and restore
`aboveLighting: LIT_SPRITE_ABOVE_LIGHTING`, which buys darkness visibility at the price of the fidelity
that was asked for. `LIT_SPRITE_ABOVE_LIGHTING` stays imported in `status-fx.js` for exactly that
reason, unread by any row today — the import site says so.

### 2a.3 Stacking, and the rule that stops marks from sliding

Three placement families, each with its own answer, because one offset scheme for all of them would put
a badge on a figure's chest or a flame on the floor:

- **ring** (the house standard since 2026-08-12) — `scaleToObject` at the row's ink-fraction scale,
  **centred, no slot offset**, drawn **below the tokens**: rings stack CONCENTRICALLY, and their
  differing rim scales (1.0 / 1.05 / 1.18 / 1.25) are what keep simultaneous conditions apart. All
  four non-ground rows use it, and since the reference-exact ruling all four share the ground row's
  routing as well — `below: true`, `aboveLighting: false`, `sortLayer` 600 in the engine's own data.
- **body** — `scaleToObject`, nudged sideways by `bodySpread` (**0.22**) × the figure's own width.
  No shipped row uses it since the ring rework; the family and its constant stay for a future row
  that is genuinely a body treatment.
- **badge** — a fixed **0.55 sq** mark, `badgeSpacing` **0.42** apart, sitting `badgeRise` **0.30**
  above the figure's own top edge. Also unused since the rework; kept for the §8 rows whose
  eventual look may be a badge.
- **ground** — centred, no offset (the dead row).

⭐ **A slot belongs to a ROW, not to draw order.** `statusFxOffset` is a pure function of the row id, so
a figure that gains a third condition does not shuffle the two it is already wearing. Reordering
`STATUS_FX_ROWS` is what moves marks on screen, and that is the only thing that does.

**One suppression rule ships:** `dead` cancels `stunned`. These genuinely stand together — the
applicator sets `dead` while the stun check had already set `unconscious` — and stars over a body is
noise. It is one field (`suppressedBy`).

### 2a.4 Lifecycle — mutation points, never a timer

| Event | Hook | What it does |
|---|---|---|
| a core condition arrives or goes | `createActiveEffect` · `updateActiveEffect` · `deleteActiveEffect` | reconcile every figure that actor is drawn as |
| a module flag is written | `updateActor` (`setFlag` **is** an actor update) | same |
| an unlinked figure's own state changes | `updateToken` | reconcile that figure |
| a figure arrives already marked | `createToken` | reconcile that figure |
| a figure is deleted | `deleteToken` | sweep **by name** — the placeable is mid-destruction and is never read |
| a scene is drawn | ⏪⏪ `sequencerEffectManagerReady` (2026-08-15 — the engine's own after-wipe signal; `canvasReady` demoted to a generation-counted **late fallback**, §6) | reconcile every figure on it, strictly AFTER the engine's per-load persistent-effects wipe |
| a scene goes | `canvasTearDown` | end everything |
| an overlay ends by itself | `endedSequencerEffect` | re-issue if the condition is still there |

Nothing polls. **Every entry point calls one reconciler** (`syncTokenStatusFx`) which recomputes the
answer from the condition rather than tracking add/remove events, so a missed hook, a reload, a scene
change and a GM clearing a status by hand all converge on the same picture instead of each needing its
own branch. It is also what makes running it twice free.

⭐⭐ **THE CATCH-UP, AND WHY IT HANGS ON THE ENGINE'S SIGNAL** — the finding of this unit. Measured hook
order on a real load:

```
   canvasReady    @ +0 ms      ← the redraw a reload needs … before this file exists
   ready          @ +12 ms     ← where the module registers, and where a naive catch-up would run
   sequencerReady @ +677 ms    ← where the effect engine can actually draw
```

`canvasReady` fires during game setup, **before** the module's ready hook, so the listener is registered
too late to hear the load that installed it — the known register-plus-catch-up shape
(`module/chat-render-compat.js`). But a catch-up taken at `ready` is **also wrong, in the other
direction**: `sequencerActive()` is already true there (the module is active and its constructor
exists), so the sweep does not bail — it queues work against an engine that is not up, the work is
silently lost, and the screen looks exactly as it did before the fix. Hanging it on `sequencerReady`
puts it after both. Caught by the reload leg of the keeper, which failed twice for these two different
reasons before it passed.

⏪⏪ **AND THE SCENE-SWITCH HALF OF THE SAME LESSON (2026-08-15).** `sequencerReady` fires only on the
FIRST load — later scene switches were left on the raw `canvasReady` path, and that path raced the
engine's own per-load setup: `initializePersistentEffects → tearDownPersistentEffects` destroys
**every** live effect (debounce measured arming as early as canvasReady+241 ms), so a ring drawn at
`canvasReady` could be destroyed **mid-`activate`**, inside its ~860 ms asset load. Two symptoms, both
measured (import-staging/AUDIO-PAGEERROR-DIAGNOSIS.md): an uncaught pageerror out of the engine
(`Cannot set properties of null (setting 'volume')` — the engine resolves its play promise *before*
rethrowing, so no `.catch` of ours can hold it, and the async stack tag blamed an unrelated module
line), and the ring **silently lost** until the next reconciling event, because the wipe's destroy is
not reported through `endedSequencerEffect`. The sweep now rides `sequencerEffectManagerReady` — fired
at the tail of `initializePersistentEffects` on **every** load — with `canvasReady` kept only as a
generation-counted late fallback (`CANVAS_SWEEP_FALLBACK_MS` 3000) for a host where that signal never
comes, where there is also no wipe to race. The residual window is the engine's own and is stated in
§8: a scene torn down while an effect is still loading can still destroy it mid-activate.

⏪ The `sequencerReady` catch-up this section used to end on is **retired with the same change**: the
after-wipe signal also fires on the first load (~1 ms later), and with both registered every marked
figure joined wearing two copies of its ring — the engine's ~140 ms registration lag means the second
sweep's census still read "missing". Its finding (the +0/+12/+677 ordering above) stands as history
at the site, with the one-line revert recorded.

### 2a.5 Budget, and what is deliberately not spent

- **No document is written.** Sequencer's own `persist()` writes the effect into the **scene's flags**,
  which is a document write from presentation (§9 G/22). Measured on the rig: an attached, named,
  duration-bounded effect leaves `scene.flags.sequencer` with **zero** keys and is still queryable and
  endable by name. The keeper asserts that count is 0 with two overlays live and again before a reload.
- **Lifetime `lifetimeMs` = 600 000 ms**, and it is not the condition's lifetime — a condition can
  outlast any clip, so the overlay is re-issued when the engine reports it ended while the condition
  still stands. Ten minutes is rare enough to be invisible and short enough that a leak cannot outlive
  a session. It is a cap, exactly as the burning ground's 25 s is.
- **Scene cap `maxLive` = 60** (five rows × twelve figures), enforced by ending the **oldest** through
  the engine's own manager, with the **pending** tally counted against it — the same construction, and
  the same reason, as `GROUND_FIRE`. ⚠ An evicted overlay is **not a lost condition**: the next event
  touching that figure redraws it, because the reconciler always recomputes from the condition.
- **Excluded from the settle signal**, by construction: nothing here takes a `settleTag` and
  `presentationTailMs` takes no term for it. An overlay meant to outlive the action is scene dressing in
  exactly the sense the 2026-08-08 ruling names.
- **Everyone sees them, with no GM gate.** These are state visibility, not a GM's secret, and every
  condition with a shipped row is already public: core draws its own status icon for every client, and
  the module's lasting-damage cards post to chat. **There is no GM-only condition on this system to
  mirror** — the survey found none.
- **⭐⭐ Drawn AND ended LOCALLY** (`.locally()` on the effect section; `endEffects({name}, false)`),
  fixed 2026-08-13. Every client reconciles the same public state and reaches the same answer, so
  nothing needs to be sent: with the section's user list holding only the caller, Sequencer does not
  push at all. The end is local for the mirror reason — a pushed end reaches across and takes down a
  copy another client is still reconciling against, and that client, holding no intent for it, reads
  its own effect vanishing as an expiry and draws it straight back. Both halves together are what makes
  the "each client for itself" contract hold; either half alone does not. Pinned by the keeper's §11,
  which signs a second session in and counts **one** ring per canvas and **zero** after the delete.
- **Attached, not planted** (`attachTo`, `followRotation: false`), so a figure that walks carries its
  condition and a badge stays upright when the rail turns a token to face a shot.

---

## 2b. The medical-extraction arrival — a referee-placed sequence

*Added 2026-08-12. `module/fx/trauma-team.js` (the sequence) and `module/fx/trauma-team-tool.js` (the
gesture); the keeper is `tests/cp2020-augmented-trauma-team.mjs`.*

Neither of the two kinds above. §2 is drawn **because a trigger was pulled**; §2a is drawn **because a
condition is on a figure**. This one is drawn **because a referee asked for it** — a set piece, placed
by hand, that runs a ladder and then leaves something standing.

### 2b.1 What it is

The reference the user described, and its five facts are rulings rather than build-lane choices:

1. an animated **rectangular** landing area with caution marks and a holographic border, pulsing;
2. an aircraft **descends from off frame** onto it;
3. it **HOVERS — it never lands** — through roughly **four circular pulses**;
4. **five figures unload ONE AFTER ANOTHER**;
5. the sequence **ends with the aircraft still on station**.

A second use of the control sends it back up (reverse ascent). Everything else in this section is a
number, and every number is one constant listed in §8.

### 2b.2 ⛔ It draws a picture — and, only if asked, writes a crew

The five figures are **sprites, not documents**. No actor is created, no token is placed, no region is
written, and the scene's own flags are untouched from the first frame to the last — the keeper asserts
region / tile / token / drawing counts and `scene.flags.sequencer` on both sides of a full run with no
crew named. This is standard §G/22 taken with **one stated exception**, below.

⛔ **THE SCOPING CALL as it stood at v1** (build lane, flagged for the user in §8): the reference shows
five *people*, and a table that wants five figures it can move and roll for wants **documents** — a
different feature with its own questions (which actors? owned by whom? cleaned up when?). v1 shipped the
cinematic only.

### 2b.2a The optional crew — ⭐ *ruled 2026-08-28, "agreed. build it"*

Those questions now have answers, and the seam is closed rather than deferred:

- **Which actor?** Whichever one the referee names, out of **the world's own actors**. ⛔ No stat block
  ships with this. The module bundles no medical-response NPC, names none, and has no opinion about
  what one should be — the picker offers `game.actors` and nothing else. That is a content-policy line,
  not a convenience.
- **How many, of whom?** ⏪ *Reworked 2026-09-19 (user-ruled).* A LIST of rows, each an actor and a
  count, in step-off order — a mixed squad (two medtechs, three security) is one call. `crewRows`
  normalises the answer (the old single pair is still accepted, as one row); `crewSeatPlan` is the pure
  statement of the seats: one per figure, each carrying ITS OWN actor and footprint. **No ceiling.**
  `clampCrewCount` floors at one and stops there; seats are dealt FIVE WIDE (`seatSchedule`: column
  i mod 5, rank floor(i / 5), each rank `figureRowSquares` further from the aircraft — user-ruled the
  same day, "wrap back to below the number one slot… keep the units closer to the AV"). ⭐ **The marks
  follow the crew:** no crew draws no figure marks, three crew draws three, five or more draws the five
  of the first rank — a mark with nobody on it read as a missing person once tokens really stepped off.
  The rank is straight and close (`figureWalkSquares` 0.6, growth 0; ⏪ was 1.1 / 0.18). Every corner is then held inside the scene rectangle
  (`clampSeatToBounds`, "never placed out of the map bounds"), so a landing area marked at an edge
  still puts every figure on the map. The one conversion is still centre → top-left corner (half the
  seat's own footprint off both axes), which is what makes a 2 × 2 figure straddle its mark.
- **Owned by whom, configured how?** The actor's own prototype answers all of it: `getTokenDocument`
  builds the document the platform would build for a drag-and-drop of that actor — art, footprint, link
  state, bars. This file has no opinion of its own about any of them (native-API first).
- **Written by whom?** ⛔⛔ **The client that confirmed the call, and only it.** The crew never rides
  the socket announcement: the payload is the one this file has always sent (`type, id, x, y, sceneId`)
  — plus, since 2026-09-19 and only when a picture was named, `img` and its measured `imgSize` (§2b.5:
  presentation, which every client must share) — so every receiving client draws the same per-client
  cinematic it always drew and has nothing to act on. The alternative — every client acting on a relayed crew — is N copies of the same
  five people. The keeper pins the wire's key set by value.
- **When?** On the unload beats themselves, through the ladder's own timers. So a departure part-way
  through cancels the seats that had not stepped off yet; the ones already written **stay** — they are
  documents now, and the airframe leaving is not a reason to delete somebody.
- **Cleaned up when?** Never, by us. They are the table's figures from the instant they exist.

**The default is none.** The call window's crew toggle starts OFF and the squad list starts empty; a
referee who confirms without touching either gets exactly the cinematic that shipped, and the keeper's
negative leg pins the census across a full crewless run. The window remembers the last call for the
session on that client (rows, toggle, picture) — nothing is written anywhere. The crew is also **not counted against
`maxLive`**: that cap bounds sprites the engine holds, and these are documents the world holds — their
bound is the seat count, which is a harder one.

### 2b.3 The ladder

One **anchored schedule** — every phase is an absolute offset from the placement instant, so a late
timer cannot push the ones after it (standard §D/11).

| ms | Phase | What is drawn |
|---|---|---|
| 0 | marked area | the ground plate + four caution marks, on their own beat |
| 900 | descent begins | the airframe, and the descent cue |
| 1800 | downdraft | blown dust under the arrival |
| 3100 / 3600 | dust rings | two puff rings at touchdown height |
| 3500 | on station | the descent ends; station-keeping begins |
| 3700 / 4900 / 6100 / 7300 | the four rings | one expanding ring each |
| 4600 / 5300 / 6000 / 6700 / 7400 | the five figures | one mark each, stepped across the far edge and progressively further out |
| — | end state | the plate, its marks and the airframe **remain** |

`landingLadderMs()` = **10 050 ms**, which is the last *ring's* content end rather than the last
figure's — over-stating, which is the safe direction for the same reason the shot rail's tail
over-states.

### 2b.4 The composition, and why each key

Free tier only; 2 061 installed keys were enumerated before anything was chosen.

| Part | Key | Why |
|---|---|---|
| plate | `jb2a.zoning.outward.square.loop.bluegreen.01` | the tier's only asset that is both rectangular and holographic, with a border that travels outward on its own loop. Parent key → two variants, randomised per placement |
| caution marks | `jb2a.markers_scifi.001.loop.001.orangeyellow` | amber IS the caution read; the family's other eight colourways say magic |
| airframe | *engine-native shape* | **no aircraft art exists** in this module, the base system or the free tier |
| downdraft | `jb2a.smoke.plumes_loop.01.grey` | a grey billowing loop — air pushed onto the ground, seen from above |
| dust | `jb2a.smoke.puff.ring.01.white` | the shot rail's own arrival dust (`IMPACT_DUST`), reused rather than re-picked |
| rings | `jb2a.zoning.outward.circle.once.bluegreen.01` | concentric arcs travelling outward; the plate's own family, so ring and pad read as one system |
| figures | `jb2a.token_stage.round.blue.01` | purpose-built for a figure *taking its place*; parent of six variants, so the five differ for free |

⚠⚠ **TWO KEYS WERE PICKED BY NAME AND BOTH WERE WRONG.** This is standard §A/4 ("decode, don't guess")
earning its place a second time, and both were caught by *looking at a rig capture*, not by reading:

- `jb2a.template_circle.out_pulse.01.burst.bluewhite` — sounds like an outward pulse; decodes as **a
  ring of musical notes**. It is a dance effect. It went into a real capture before it was seen.
- `jb2a.wind_stream.white` — sounds like a downdraft; decodes as a full-bleed field of **horizontal**
  white streaks with no transparent ground, i.e. wind blowing *across* the map. It would have carpeted
  the scene.

**Ink fractions were measured, not assumed** (max extent over every frame, 10 % threshold):

| Clip | Frame | Duration | Ink | Fraction |
|---|---|---|---|---|
| `ZoningSquare01Out_…_Loop` | 600×600 | 3 042 ms (73 @ 24 fps) | 536×537 | **0.893 × 0.895** |
| `ZoningCircle01Out_…` | 600×600 | 2 750 ms (66 @ 24 fps) | 536×534 | 0.893 × 0.890 |
| `MarkerScifiLoop001_…OrangeYellow` | 600×600 | 3 000 ms | 600×600 | 1.000 |
| `SmokePlumesLoop01_01` | 400×400 | 2 000 ms | 241×234 | 0.603 × 0.585 |
| `SmokePuffRing01_01` | 400×400 | 1 067 ms | 390×398 | 0.975 × 0.995 |

The plate and the downdraft are therefore drawn to `size / inkFraction`, so their ink lands on the
rectangle rather than inside it. Drawn at face value the plate's border reached only **0.73** of the
marked area mid-travel — visible in the first capture, and the reason `zoneInkFraction` exists.

The rings are spaced **1 200 ms** apart against their own **2 750 ms** clip. At the first pick (900 ms)
three rings were on screen at once and it read as churn rather than as four waves.

### 2b.5 The airframe, and the engine finding that shaped it

⏪ **2026-09-19 — THE ART SLOT IS THE REFEREE'S, PER CALL.** This module still ships no aircraft art
and sources none; instead the call window carries the sheet's own portrait idiom (`data-edit="img"`,
the platform's file browser) and the referee names ANY image in the world's files — the heavy-AV token
in their vehicle folder, a screenshot, anything. `hullSpec(record)` decides once per record: a named
picture draws as one `.file(path)` sprite, `.size()`d to the fit in the record; no picture draws the
**engine-native shape** below — a dark rounded lozenge with a lit edge, which is what a top-down
camera sees of a planform. The fit is measured ONCE by the calling client (`measureImage` → the
platform's texture loader, after `srcExists` so a typo is a warning and the shape, not a red console
line); the file browser is brought forward after it renders and is closed with the window, and a pick
made after the window has gone lands in the session memory for the next call (user report, same day) and `fitImageSquares` sets the picture's LONGER side to `airframeWidthSquares` (4.6) with its
own proportions kept — a nose-up token stays nose-up and is never stretched into the lozenge's box.
The path and the fit ride the announcement (§2b.2a), so a receiving client draws without measuring.
This is the rail's one documented exception to *database keys, never file paths* (§9): the path is the
referee's own, chosen at the call. The descent, the altitude scale and the station-keeping bob animate
the sprite container exactly as before, whichever hull is under them.

⭐ **MEASURED ENGINE FINDING: shapes are drawn from their TOP-LEFT.** The installed build's
`drawRect(offset.x, offset.y, w, h)` treats the offset as the corner, so an uncorrected body sits a full
half-width right and half-length down of the point it was given — photographed on the rig with the hull
hanging off the corner of its own pad. `anchor` **is declared in the engine's typings but is not applied
to the RECT / RREC cases**; only ELLIPSE is centre-drawn. The correction is half the body, negative, in
grid units, and it lives at one site (`airframeShape()`) because two calls draw the hull.

**The flight is `animateProperty`, not the travel verb.** The engine's move takes a speed, which would
have to be back-solved from a distance; `animateProperty("spriteContainer", "position.y", …)` takes the
duration the ladder already states. Station-keeping then rides the **sprite inside that container**
(`loopProperty`, ping-pong, delayed to the descent's end), so the two never contend for one property.
Both are individually guarded — a host without one still puts the airframe on station.

### 2b.6 Sound — one beat shipped, the bed recorded as missing

The shipped library was measured, not skimmed:

| file | dur | centroid | head/mid/tail rms |
|---|---|---|---|
| `fx-scifi-whoosh.ogg` | 0.54 s | **197 Hz** | 0.858 / 0.580 / 0.104 |
| `rocket-launch.ogg` | 1.41 s | 6 827 Hz | 0.200 / 0.056 / 0.002 |
| `shockwave.ogg` | 1.41 s | 668 Hz | 0.285 / 0.438 / 0.094 |
| `fx-flamethrower.ogg` | 1.92 s | 1 317 Hz | 0.138 / 0.167 / 0.026 |

One fits one beat: `fx-scifi-whoosh` is the lowest thing in the library and decays head-to-tail — a
heavy mass passing overhead, i.e. the descent. It plays there at 0.5.

⛔ **What is NOT there and is not faked: a station-keeping bed.** Every candidate decays to silence;
there is no rotor or turbine LOOP in the library, and the sequence's longest phase is a machine hanging
in the air. The hover is silent and the ask is in §8. **No audio was sourced for this unit.**

The locked-context guard is taken here rather than deferred: a cue that fires on the viewer's next click
instead of on the arrival is worse than silence on a cinematic.

### 2b.7 The long-lived contract, and what survives what

All three of standard §G/21, and the shape is the condition overlays' exactly:

- **cap** — one placement at a time; a second replaces the first. Its part count is resolved *before*
  anything is queued (18 parts) and the cap is asked once.
- **`maxLive` 40** with oldest-out eviction **through the engine's manager**, pending counted, released
  in `finally`.
- **one stamped prefix** (`cp2020-augmented.traumateam.<placement>.<part>`) so the census is a **query
  of the engine**, never a ledger of ours.
- **`lifetimeMs` 600 000** is a leak bound, not the sequence's life. A part that reaches it ends, the
  engine reports it, and the reconciler re-issues — the intentional-end register is what stops a
  departure or an eviction from undoing itself.

**Nothing is persisted.** The record of what is on station lives in each client's memory, so a scene
change and a canvas rebuild are recovered and a **full reload is not** (§8). ⭐ The catch-up hangs on
`sequencerReady`, not `ready` — the +0 / +12 / +677 ms ordering measured for the condition overlays
applies unchanged, and a sweep at `ready` queues work against an engine that is not up yet.

⭐ **And the reconciler counts what is IN FLIGHT as present** (`_inFlight`, 2026-08-28 — see the rulings
log). Asking only the engine leaves a 269-460 ms blind window in which a queued part reads as absent;
two reconciling events inside it each drew the same airframe. Idempotence is a property of the question,
not of the timing.

**Sync**: one socket announcement, dispatched by type on the module's standing channel. The referee's
client emits and draws its own copy locally (an emit never echoes to its sender), every other client
draws from the announcement. No active-referee election, because nothing is written.

### 2b.8 The entry surface

One momentary button on the **token** scene-control group — the df-active-lights idiom the radiation
tools and the cover placement already use: augment an existing group, never invent a canvas layer.
**Referee-gated twice**: `addTraumaTeamTool` refuses to render it, and `onTraumaTeamTool` refuses to
act. The API (`game.cpAugmented.traumaTeam.land/end/active/state`) is gated the same way, because an API
is a door too.

The button is a toggle in *behaviour*, not in state: nothing on station → arm the placement ghost;
something on station → send it away.

⭐ **The call is now two steps, and the click is still the trigger** (2026-08-28). Pressing the control
first asks the optional crew question (`promptTraumaTeamCrew` → `templates/dialog/trauma-team-crew.hbs`:
an actor select defaulting to *none*, and a count), *then* arms the ghost. Asking first is what keeps the
click the moment the sequence begins rather than putting a dialog between the aim and the picture. Both
steps are cheap to abandon and cancelling either leaves the world untouched. The dialog needs **no render
wiring** — both controls are read once at the confirm, the same way the deploy-name prompt and the cover
placement dialog read theirs — which sidesteps the v14 trap where DialogV2's config `render` callback
never fires.

⭐ **Review·Shooter parity** is satisfied by construction rather than by a bench row. The standing rule
is that every shipped element must be reachable from the bench; this element is not payload-driven, so
a firing range cannot reach it — its trigger IS a one-click control that is present on every scene for
every referee, which is a lower bar to exercise than any bench gun. Nothing needs provisioning: open a
scene, press the button, click.

The ghost is `combat/spread-placement.js`'s shape — a world-space PIXI outline, window-level **capture**
listeners so the confirming click cannot be eaten by a placeable, right-click / Esc cancel, a
`canvasTearDown` safety net, and the scene's own grid snap. It draws the rectangle by **importing**
`landingRect` rather than copying it, so what the referee aims is what the module puts down. It spends
nothing and writes nothing at either end.

### 2b.9 Settle

The whole element is **excluded** from the shot rail's settle signal and carries no tail entry: it is
scene dressing in exactly the sense that ruling names (standard §E/14), no damage window waits on it,
and it is never queued from a payload.

### 2b.10 What the keeper pins — `tests/cp2020-augmented-trauma-team.mjs`, **116 legs**

**By value:** the control is added for a referee and **refused** without the flag, with nothing written
into the group, and the handler refuses again at the action layer · the rectangle, its four corners in
order, the offscreen entry point and the five stepped exit points as **numbers**, all scaling with the
grid, all computed twice and identical · the ring and figure ladders as numbers, with the five instants
asserted **strictly increasing** and the five places asserted **distinct** (the one-after-another ruling
is a value, not a comment) · every shipped key asserted **resolving on the installed tier**, so a
paid-tier or renamed key is caught here rather than by showing nothing.

**Driven live**, with the whole ladder compressed through the capture seam: the exact 18-part queue in
order · the plate and marks up *before* the airframe arrives · the plate, its marks and the airframe
still there when the ladder has finished · every part stamped under the one prefix.

**The negatives and the guards:** master switch off → `{queued: [], skipped: "disabled"}` and nothing
drawn · every key absent (through the rail's own database seam) → the asset parts skip silently and the
engine-native hull still marks the spot · **zero document writes**, asserted as region / tile / token /
drawing counts and `scene.flags.sequencer` on both sides · the re-issue (a part ended by nobody comes
back, exactly one) · the rebuild driven through the **real hooks** — `canvasTearDown` takes every sprite
away, the record survives it, and `sequencerReady` rebuilds the standing half and **only** it, one of
each, with a sweep straight after adding nothing · the departure leaving nothing under the prefix · a
clean rig · 0 console errors.

⭐ **The crew's own three sections (2026-08-28).** §8 is the pure arithmetic: the plan's instants against
`figureSchedule`'s own, the centre→corner conversion for a 1 × 1 and a 2 × 2 figure, the clamp in both
directions and on junk, and the plan computed twice. §9 drives it live: the announcement's key set
asserted **by value** (no crew on the wire — the leg that would catch a relayed crew), three seats asked
for and three token documents created **at the plan's own coordinates**, all from the chosen actor, the
departure leaving them standing, a crewless call moving the census by **zero**, and nine-asked clamping
to five both in the report and in what was written. §9b is the **wiring** leg the coverage policy
demands: the real dialog is rendered, its nodes matched against the handler's own selectors, both
controls set through real DOM events, and both buttons pressed — answered, untouched (crew `null`) and
refused (`null`), with no dialog left standing.

Siblings re-run because `effects.js` gained one export: `cp2020-augmented-fx-rail.mjs` **823/823**,
`cp2020-augmented-review-bench-smoke.mjs` **36/36**, `cp2020-augmented-b1-seam-payload.mjs` **28/28**.

---

## 2c. The movement echo trail — what an activated initiative boost looks like

⭐ **New 2026-08-28** (`module/fx/afterimage.js`, ledger #23bv → #23ce). The third element on this rail
that is not a shot: a figure whose activated initiative boost is switched on leaves copies of itself
behind as it moves, and the room goes green **with the movement**.

### 2c.1 What it is, and what it is not

Two pictures, one trigger — and the trigger is the **movement**, not the switch:

- **The trail.** On every movement of a figure whose boost is on, full-opacity copies of that figure's
  **own token art** are planted along the path it actually walked — the **whole** path, however long
  the drag, with no count cap — running a colour ramp stretched across the trail's full length. ⭐
  **Nothing fades while the figure is still moving.** When it settles, the trail **unzips**: the first
  copy laid begins its fade a beat after the settle, and each later copy follows one short stagger
  behind, so the trail unravels from its head at speed.
- **The pass.** As the trail begins to be laid, the scene's own canvas group takes a colour grade that
  removes red and blue and leaves green alone. It ramps in, **holds for as long as the figure keeps
  moving**, and lets go as the unzip runs out.

⛔ **It draws a picture and nothing else.** No document is written, no flag is set, nothing is created,
and the figure is not moved by it — all four asserted by the keeper. Nothing about the boost's
*mechanics* lives here: the +3 initiative is the base system's Characteristic payload, and the printed
five turns are `mech/consumable.js`'s timer. This element only watches.

### 2c.2 The trigger, and why there is no relay and no expiry code

The gate is **read from the mechanism, never mirrored**: `armedImplantOf(actor)` asks
`isActivatedInitiativeBoost` (`mech/speedware.js` — Activatable, Characteristic, initiative > 0) and then
reads the base system's own `EffectActive`. There is no parallel flag and no second clock, so when the
consumable tick flips the implant off at the end of its printed turns, the very next movement reads
false and draws nothing. **That is the whole of the expiry handling.**

Both triggers are already broadcast by the core — `moveToken` fires on every connected client
(`client/documents/token.mjs`, `#onUpdateOperationMovement`), and an item update reaches every client's
`updateItem` — so **no socket path was added**. Every client arms itself from the same event and draws
its own copy, and the engine's own per-sprite push is switched off (`.locally()`) for the reason
status-fx and the extraction arrival record: when a broadcast already makes every client a drawer, the
engine must not also transport the drawings.

### 2c.3 The path, and the corners

The plants come from `movement.passed.waypoints` — **the engine's own record of where the figure went**
— prepended with the movement's origin and converted from stored top-left positions to token centres.
A path that turns corners therefore plants on its legs, never on the chord between its ends (asserted:
an L-path's copies sit on the two legs, with the furthest 255 px off the chord).

**Two gates, both required.** A plant needs the measured **1 grid square** of distance *and* the
measured **200 ms** of movement since the last one. The arithmetic says which binds: Foundry's own
`CONFIG.Token.movement.defaultSpeed` is **6 grid spaces per second**, so at the engine's default pace
the cadence binds and copies land **1.2 squares** apart; a figure moving slower than 5 squares/second is
bound by the spacing instead and its copies land **one square** apart. Both measured on the rig.

⛔ **The whole path is planted.** The list runs to the end of the drag, not to one trail-length: a long
continuous movement keeps spitting copies out, and the only bound on the list is `plantSafetyCap`
(**160**), a rail on how many timers one movement may queue rather than a look number. Asserted: a
40-square drag at the engine's default pace plants **34** copies, and a pathological 1000-square drag
stops at exactly 160.

The whole trail is resolved into one **anchored schedule** before a single copy is queued (standard
§D/11) — every plant carries an absolute offset from the movement's start, so a late timer cannot push
the ones after it — and `unzipScheduleFor` then decorates each plant with its **whole life**: the
fade-start (`max(atMs, duration + settleDelay + index × stagger)`, floored at the plant's own landing so
a short duration estimate can never fade a copy before it exists), its own lerped fade length, and the
death that follows. That life is baked into the copy's **duration at creation**, so the choreography
needs no second timer and there is nothing to cancel but the plant timers themselves.

### 2c.4 The colour — and the chained-multiply alias, measured

⚠⚠ **This is the element the pixicm lesson was waiting for, and the lesson is now a measurement.**

Sequencer hands each ColorMatrix option to PIXI as `super[key](value, true)` — `multiply` — and PIXI's
`_loadMatrix` then calls `_multiply(newMatrix, this.uniforms.m, matrix)` **with `newMatrix === matrix`**.
Output and second operand are the same array, so every term after the fifth reads columns its own
earlier terms have already overwritten. Two consequences, both pinned by the keeper against the **live**
engine:

1. **The alias is real and it corrupts.** Composing `{greyscale, tint}` returns three *different* rows
   from the live filter — `[0.16732, 0.33333, 0]`, `[0.05577, 0.44444, 0]`, `[0.07436, 0.25926, 0]` —
   where honest matrix algebra says all three must be identical. Painted through, that matrix gives
   **59.8°** on a grey pixel and **41.1°** on a warm one, against a requested **90°**: neither the
   asked-for hue nor a stable one.
2. **The alias cancels exactly when the left operand is diagonal**, because every clobbered cross-term
   was being multiplied by zero. The shipped order — `{tint, greyscale}`, so the tint's diagonal is on
   the left — is therefore **aliasing-immune**, and the keeper asserts that by holding the engine's
   answer against an honest non-aliasing multiply computed in the spec.

Key order is also the operation order **backwards**: the later key is applied to the pixel first. So
`{tint, greyscale}` means *grey the pixel, then paint it* — a duotone.

⭐ **And the reason it is a duotone at all.** A hue ROTATION cannot colour a neutral pixel: PIXI's
`hue()` turns the RGB cube about its own neutral axis, so it moves chroma that is already there and
creates none. Measured on the live filter: a mid-grey pixel through `hue(90) + saturate(1)` comes back
`(0.5, 0.5, 0.5)` — **unchanged**. A ramp built as "rotate the figure's art to lime" therefore draws
nothing on a desaturated portrait and something different on every other one. Greyscale-then-tint makes
the output hue a property of the ramp instead of a property of whose portrait is moving: the keeper
puts three unlike source pixels (mid grey, a warm skin tone, a dark coat) through every one of the
thirteen wrap slots and gets **one** hue out of each, on target to within 0.2°.

**The greyscale scale is 1/3, not 1.** PIXI's `greyscale(scale)` matrix is all-`scale` rows, i.e. it
SUMS the three channels; at 1 a white pixel maps to 3× white and clips. One third is the average.

⭐ **THE RAMP SPANS THE TRAIL** (measured on the 52.5 s showcase frame: eleven copies walk lime→violet
across the *whole* line) **AND IS CONTINUOUS** (⏪ 2026-08-28-4, §6): `ghostHueFor(index, total)`
maps each copy's trail fraction to a hue **angle** walked uniformly from lime (90°) to magenta
(312°), and blends the two named stops bracketing that angle — every stop is passed through, no two
adjacent ghosts jump a band, and the oldest/newest copies are exactly lime/magenta. The discrete
two-per-colour banding this replaces put blue at the trail's halfway point as a hard jump. A caller
that has no total (an index-only question) falls back to **wrapping at `ghostCap` (13)**, the
reference count; that is the only thing `ghostCap` is still for. Asserted both ways, including the
tell: index 13 with no total wraps back to lime, while index 13 of a 26-long trail is cyan.

The six ANCHORS (each row one hex; the drawn colours interpolate between adjacent rows):

| anchor | hex | angle | matrix diagonal at the anchor (R, G, B) |
|---|---|---|---|
| lime | `0x80FF00` | 90° | 0.1673 · 0.3333 · 0 |
| teal | `0x00FFCC` | 168° | 0 · 0.3333 · 0.2667 |
| cyan | `0x00D4FF` | 190° | 0 · 0.2771 · 0.3333 |
| blue | `0x0033FF` | 228° | 0 · 0.0667 · 0.3333 |
| violet | `0x9900FF` | 276° | 0.2 · 0 · 0.3333 |
| magenta | `0xFF00CC` | 312° | 0.3333 · 0 · 0.2667 |

⚠ The six ANGLES are a build-lane derivation, not a measurement — the frame study records the ramp as
*names* and nothing finer; each angle is the standard one for the colour it is named after, chosen so
the walk is strictly monotone. ✅ Signed off 2026-08-28 with the element as a whole, and **re-signed
2026-08-28-4 as the continuous ramp** (*"Sandevistan is working beautifully"*); each anchor is still
one number if taste ever moves.

### 2c.5 The art, and the one documented exemption

The copies are drawn from the figure's **own** `texture.src` — a file path, which is the standard's one
prohibited thing (§A/2). The exemption is stated rather than taken quietly: that rule exists so a draw
resolves on whichever asset tier is installed and so nothing is vendored, and a token's texture is
neither — it is a path the scene already owns and is already drawing this frame. Guarded all the same
(`ghostSourceOf` returns null and the trail refuses with `skipped: "art"`). Size and mirroring come from
the token document, so a large figure leaves large copies and a mirrored one leaves mirrored copies.

⭐ **Rotation is taken from how the figure is DRAWN, not from how its document is posed** (user report
2026-08-28, ledger #23cb). With **Lock Rotation** on, core keeps the art upright whatever `rotation`
says — and this module's own facing automation writes that angle regardless — so a locked figure was
leaving copies tipped over at an angle nothing on screen was wearing. `ghostSourceOf` now returns
rotation **0** when `tokenDoc.lockRotation === true` and the document's real angle otherwise. The lock
is read strictly `true`: a truthy non-boolean does not lock. Both branches asserted by value.

### 2c.6 The scene pass

| number | value | basis |
|---|---|---|
| red scale | **0.58** | measured (R −42%) |
| green scale | **1.00** | measured (G held) |
| blue scale | **0.77** | measured (B −23%) |
| ramp | **1600 ms** | measured (channel ratios ramp 49.1 → 50.7 s) |
| hold | — | **held by state**, for as long as the movement lasts. The **2400 ms** `gradeHoldMs` survives only as the fixed-hold arithmetic of the explicit `sustained: false` burst ladder |
| release | **800 ms** | measured (ratios depart ~53.3 s, neutral ~54.0). ⏪ supersedes the 1600 ms ramp-mirrored pick |

Not a Sequencer element: Sequencer's filter machinery paints one sprite, and this grades the whole
picture. It is one `PIXI.ColorMatrixFilter` **appended** to `canvas.environment` (falling back to
`canvas.stage`), driven by the canvas ticker, with the matrix **set outright** rather than multiplied —
so none of §2c.4's arithmetic applies to it; it is a plain per-channel diagonal and the ramp moves the
three numbers on it. It owns only what it added: the group's existing filters are preserved and removal
is by object identity (asserted with a foreign filter parked on the group across the whole test).

⭐⭐ **The pass RIDES THE MOVEMENT — measured twice, corrected once (2026-08-28, ledger #23ce).** The
channel-ratio series (sandy_grade.py) shows the scene NEUTRAL before the move, the grade snapping in
at 49.1 s exactly as the movement starts, ramping 1.6 s, holding through the move, and releasing as
the unzip runs out (~53.3 → neutral ~54.0). It is neither a fixed burst at an activation instant nor
sustained for the implant's five turns — both earlier readings are dead (the "whole clip is green"
claim was the map's own art fooling a baseline subtraction). Shipped: `layTrail` starts the pass
held as a trail begins (a chained move pushes the release out rather than restarting the ramp),
`gradeReleaseAtMsFor` schedules the let-go, deactivation mid-pass releases early, and the release
eases from CURRENT progress so a one-square move's pass never flashes to full on its way out.

Concretely: `startSceneGrade()` defaults to **held**, and the only way to the fixed 4.8 s ramp-hold-
release ladder is to ask for it — `startSceneGrade({ sustained: false })`, which a macro may want and
the keeper pins through the capture seam. `gradeReleaseAtMsFor(plan)` is `durationMs + settleDelayMs +
plants.length × unzipStaggerMs` (3900 + 200 + 13×20 = **4360**, against the reference move's observed
~53.3 s let-go from a 49.0 s start). A **chained** movement while the pass is already up does not
restart the ramp: the pass record survives untouched and only the pending release timer is replaced.
`releaseSceneGrade` re-bases the clock to the point in the release phase that matches the progress the
ramp had actually reached, so the picture eases out from wherever it got to; at full progress that
reduces exactly to the old arithmetic. Verified as a **picture**, not only as state: the keeper reads
the live `ColorMatrixFilter`'s `uniforms.m` off `canvas.environment` mid-hold and finds the measured
diagonal (0.58 · 1 · 0.77), and a 32×32 `renderer.extract` readback of the graded frame measures R/G at
**0.566** against **1.00** ungraded — the pass is on the pixels, not just on the object.

### 2c.7 The long-lived contract, and settle

All three parts of standard §G/21 are wired, but ⛔ **under settle-then-unzip the cap is a safety rail
and not the look.** The reference shows no live cap at all — a whole trail stands until the figure
settles — so the two numbers are set equal and set high: a **per-movement plant rail**
(`plantSafetyCap`, **160**) resolved before anything is queued, and a scene-wide **`maxLive` of 160**
with oldest-out eviction **through the engine's own manager**. 160 plants is about 13 seconds of
continuous movement at the measured cadence, so eviction can only fire on a pathological pile-up; the
**unzip is the real bound**, and it is the unzip that decides how long a copy stands. Room is made
**per plant, at its own draw moment**, so a genuinely enormous drag rolls its window rather than having
its plant list cut short. Each copy carries a stamped `name` under one prefix
(`cp2020-augmented.afterimage.<moveId>.<index>`) so the census is a query of the engine and never a
ledger of ours, and pending (queued-not-yet-created) copies count against the cap and are released in
`finally`. For this element eviction and teardown are the same gesture: the trail is *meant* to
unravel from its head.

**Settle: EXCLUDED, structurally.** This is scene dressing on the *movement* clock, not on a shot's. It
is never queued from `fxWeaponFired`, contributes no field any resolved entry carries, and therefore
cannot appear in `presentationTailMs` — the damage-apply window can no more wait on a movement echo
than it can on the weather. The keeper asserts it both ways: the shot rail's tail arithmetic is
identical with the element loaded, and the element exports nothing named `tail`/`settle`/`arrival` for
that arithmetic to read.

### 2c.8 What the keeper pins — `tests/cp2020-augmented-afterimage.mjs`, 191 legs

⭐ **Realigned 2026-08-28** to the shipped models, and again **2026-08-28-4** to the continuous ramp,
the 1200/600 grade clock, and the two-mover pass (latest-wins release + regrip, proven by value:
resumed at 0.539 == drained to 0.539). The suite's expectations are hand-derived from the frozen
spec block's constants, never read back out of the module, and the three superseded models are now
pinned **dead** rather than asserted.

**The colour engine:** the emulator held against the **live** PIXI filter for all thirteen wrap slots
*and* for slots taken from a 26-long spanning trail · the per-slot matrix diagonals · three unlike
source pixels through every slot giving one on-target hue · both traps of §2c.4, driven on the live
engine · the shipped order proved aliasing-immune against an honest multiply computed in the spec.

**The spanning ramp:** the full slot walk for a 13-, 26- and 7-copy trail by nearest-anchor name · the
wrap fallback at `ghostCap` when no total is given · the tell that separates the two (index 13 → lime
wrapped, cyan spanned) · clamps at both ends.

**The unzip schedule:** a 20-square drag's 21 copies, with **every** fade-start at or past
duration + settleDelay — nothing fades before the settle · the fade-start ladder's values (4200, 4220,
… 4600) · the per-copy fade lerped 150 → 200 across the trail · each copy's death baked into one
duration at creation · the **floor** case, where a short duration estimate still cannot fade a copy
before it has landed.

**The planner:** the **whole path** planted — 34 copies on a 40-square drag, not the reference 13 · the
`plantSafetyCap` rail stopping a 1000-square drag at exactly 160, and the rail proved a parameter rather
than a folded-in constant · the corner case · the first copy still planted on a path shorter than one
gate · a repeated waypoint not counted as a corner · both gates' arithmetic against Foundry's own
default speed · determinism by computing twice.

**The source description:** ⭐ a **Lock Rotation** figure leaving upright copies against an unlocked one
leaving them at its real angle, both by value · the lock read strictly `true` · size and mirroring from
the figure's own footprint · the two null guards.

**Driven live on the bench figure's own implant** (the base pack's Sandevistan, imported by the bench
provisioner): switched off → the gate reads unarmed and the trail refuses **by name** with nothing drawn
and nothing graded · switched on with a real item update → the gate arms, **and the flip alone starts no
pass** · the walk queues its whole planned trail (past the reference count), reaches the engine, every
copy stamped under the prefix, and **starts the pass held on its ramp** · the release scheduled at
duration + settle beat + one stagger per copy · ⭐ a **chained** second walk that draws its own trail
without restarting the ramp (the pass's own elapsed clock keeps running across the gap) · Foundry's own
`moveToken` hook reaching the element and drawing · eviction ending exactly the copies that were
standing when it was asked, polled to gone through the engine's census · the **expiry** the consumable
tick performs → unarmed again and the next walk draws nothing · master switch off → trail and pass both
refuse by name.

**The pass as a PICTURE, not only as state:** the live filter's `uniforms.m` read off
`canvas.environment` mid-hold and found to be the measured diagonal · a 32×32 rendered-pixel readback
measuring the graded frame's R/G at 0.566 against 1.00 ungraded · the ramp/hold/release arithmetic by
value at every boundary against the 800 ms release · ⭐ released mid-ramp, progress **never exceeding**
what the ramp had reached and easing on from exactly there — no flash to full · at full progress the
release reducing to the old arithmetic · ⭐ deactivation through the real `updateItem` hook releasing
early · one filter appended to the scene group and only ours removed · a foreign filter untouched · the
explicit `sustained: false` burst taking **itself** down at the ladder's end through the capture seam.

**The dead models, pinned dead:** `gradeSustained` and `catchUpSceneGrade` appear nowhere in the source
and on no export · the per-copy `ghostLifetimeMs` is no longer declared (while the spec block still
records that it was deleted, and why) — all three read off the file the client actually loaded, behind
a positive control so an empty fetch cannot pass them vacuously.

**And:** zero document writes · the figure unmoved by the drawing · settle exclusion both ways · a clean
rig with no pass left running · 0 console errors.

Siblings re-run (`module/cp2020-augmented.js` gained one wiring line): `cp2020-augmented-fx-rail.mjs`,
`cp2020-augmented-b1-seam-payload.mjs`, `cp2020-augmented-review-bench-smoke.mjs`,
`cp2020-augmented-trauma-team.mjs`.

---

## 3. The tables

### 3.1 Weapon classes — `FX_CLASSES`

Resolution is by weapon **type**, never by item name. Shotgun-ness is read from the *attack* type
(`Shotgun` / `Autoshotgun`) **before** the type map, because base data types shell weapons as `Rifle`
so they take the Rifle skill. ⭐ *Since 2026-08-27 a second attack-type branch sits beside it and for the
same reason*: every grenade and launcher in the catalogue is typed `Heavy`, so the type map drew all of
them as a 20 mm cannon. `Grenade` / `Missile` / `Rocket` / `RPG` resolve to the two DELIVERY classes
instead, split by whether the item has a round in the tube (`combat/area-delivery.js`).

| Class | Tracer | Muzzle | Impact (sq) | Cadence | Distinctive |
|---|---|---|---|---|---|
| `pistol` | bullet.01 | 1.1 sq lance | 0.70 | 80 ms | 8 motes |
| `smg` | bullet.01 | 1.2 sq lance | 0.75 | 80 ms | 12 motes |
| `rifle` | bullet.02 | 1.6 sq lance | 0.95 | 80 ms | 13 motes |
| `shotgun` | bullet.01, `tracerColor: null` | **1.9 sq lance, 220 ms dwell** | 1.15 | **180 ms** | 6 pellets @ 0.07 rad, **0.7 sq** dashes crossing in 150 ms, per-pellet jitter (§3.2b), single-shot smoke |
| `heavy` | bullet.02 | 2.1 sq lance | 1.30 | 80 ms | 16 motes |
| `thrown` ⭐ | `throwable.throw.bomb.01.black` (banded, arc + wind-up baked in) | ⛔ **none — a hand has no muzzle** (`noMuzzleFlash` also stands the native flash light down) | 2.00 (`explosion.shrapnel.bomb`, 700 ms) | n/a — **one object per throw** | `grenade-pin` → `explosion-big` at the arrival; the object always arrives |
| `rocket` ⭐ | `throwable.launch.cannon_ball.01.black` warm-tinted with `TRACER_COLOR_ROCKET` (⭐ **shipped** — the `bolt.physical.orange` trial was rejected 2026-08-27, §6; real rocket art = §8) | 1.8 sq lance — a launch tube DOES flash | 2.40 (`explosion.01.orange`, trimmed to its 1067 ms content end) | n/a — one object | `rocket-launch` → `explosion-big`; 10 motes |

Sizes are in **grid units**, not scale factors — the same fraction of a square on any scene.

Optional row fields: `pellets`, `spreadRad`, `dashSquares`, `dashMs`, `cadenceMs`, `soundBurst`,
`spark`, `tracerColor`, `motes`, `smokeSquares`, `smokeSingle`, `muzzleMs`, `impactKey`,
`impactClipMs`. A row that omits one simply does not get that treatment; **no branch anywhere in the
file names a specific class.** ⏪ `column` and `columnColor` were removed from this vocabulary on
2026-08-09 with the element they described.

**The shell's lance, restored (2026-08-09).** FR#22 had taken it off this row because it sat as a second
flame under the discharge column's bloom; with the column deleted that reason went with it, and the
shell draws its discharge exactly the way the other four do. Two numbers are worth stating:
- **`muzzleSquares: 1.9`** — a drawn width in grid units, so the ladder across the table *is* the read:
  pistol 1.1 → smg 1.2 → rifle 1.6 → **shell 1.9** → heavy 2.1. Measured on the rig at grid 100 px, the
  five lances draw at 110 / 120 / 160 / **190** / 210 px, i.e. the number is the spec and not an
  approximation of one. A 12-gauge bore is roughly three times a 5.56's and the load leaves as an
  expanding blast rather than a jet, so the shell has to read heavier than the rifle; it sits one notch
  under the 20 mm because that weapon is a cannon and this one is not. Capture **67d**.
- **`muzzleMs: 220`** — the single-discharge dwell FR#21 ruled, delivered as a playback **rate** of 0.5
  over the same 110 ms trim. It is the only row that names one; the other four play at rate 1.

**The 01/02 randomisation is the database's, not ours.** `jb2a.muzzle_flash.single.01.yellow` resolves
to **two** files on the installed free tier — `MuzzleFlashSingle01_01_…` and `…_02_…`, both 833 ms,
differing in shape rather than in clock (the front edge reaches 0.68 of frame on 01 and 0.55 on 02) — so
naming one key delivers the user's *"randomize between 01 and 02 on each shot"* with no alternation
machinery of our own. Verified against the install rather than assumed, and pinned by a keeper leg that
counts the files under the key.

**Omitted is not the same as `null`.** For the recolour field the difference is load-bearing: omitting it
means "this class has no such element, and no overlay may give it one"; `null` means "the element exists
and is repaintable, and the class paints it with nothing". The shell row uses `tracerColor: null` so that
ordinary buckshot carries no colour shift while an ammo overlay reaches the pellets. That ruling
**outlived the column it was reported against** — it was always about the mask, never about which two
elements the mask happened to reach. See §3.2.

### 3.2 Ammo overlays — `AMMO_FX`

Keyed by the loaded ammo's `system.modifier` (lookups.js `AMMO_MODIFIERS`). The overlay is merged over
the class row; ammo that names no row draws exactly what the class drew before this table existed.

The **Tracer** column below means every element the class *declares* as repaintable. On the four
single-bolt classes that is the bolt; on the shell it is the pellet fan.

⭐ **THE REALISM RAZOR (user ruling, 2026-08-09): a load gets a visual only if you could plausibly see
the difference.** Two rows were **deleted** under it rather than retuned, and one was rebuilt:

| Row | Was | Now |
|---|---|---|
| `hollowPoint` | `impactScale` × 1.60 | ⏪ **deleted.** Nobody reads a hollow-point off the width of a mark |
| `safety` | `impactScale` × 0.55 | ⏪ **deleted.** Same reason |
| `stundart` | byte-identical to `rubber` | ⏪ **rebuilt as a grey dart.** A baton round is a fat blunt slug and a stun dart is a needle — drawing them alike was the visible error. (It was rebuilt as a *fan* and stopped being one on 2026-08-11 — §6, the single-file ruling; the look is what that pass bought and the look is what stayed) |
| `slug` | *(no row — it inherited the shell's six-pellet fan)* | ⭐ **new: one painted `bullet.02` bolt.** A slug was being drawn as buckshot |

The mechanics of every one of these are **untouched** — nothing in any damage path has ever read this
table — so only the pictures changed. Bench guns 02 and 03 now draw identically to 01, which is the point
of those rows rather than a regression in them, and `impactScale` remains a live field (`flechette` uses
it), so restoring either deleted row is one line.

| Modifier | Tracer | Impact | Impact width | Fan | Light | Ground |
|---|---|---|---|---|---|---|
| `standard`, `brassCased` | — | — | — | — | — | — |
| `api` | red-shifted (hue **−14**, sat +0.30, bright 1.20) | class default | class | — | **tinted `#ff6a1a`** (dark only) | fire (⏪ the mark under it was removed 2026-08-10) |
| `napalm` (2026-10-31) | — (a jet of fuel is not a round in flight) | class default | class | — | **tinted `#ff6a1a`** (dark only) | fire — along the swept strip at the referee's confirm (`combat/flame.js`; the seam writes this key on every flame weapon's shot whatever fuel item is loaded) |
| `ap` | ⏪ **none — it flies exactly like standard** (2026-08-11, the razor; the withdrawn matrix was hue 8, sat −0.85, bright 1.45) | ground crack | class | — | — | — |
| `dualPurpose` | *identical to `ap`* | ground crack | class | — | — | — |
| `slug` ⭐ | **the round is a different asset** — `bullet.02`, **painted** (`dashSquares: 0`), in the standard shift | class default | class | **`pellets: 1`** — no fan at all | — | — |
| `flechette` | **grey dart** (hue 0, sat **−0.90**, bright 1.15) | class default | × 0.70 | ⏪ **none of its own** — 1.1 sq / 170 ms per round, **one per cadence slot** on a single-round class, the class's own count on a class that draws a group (2026-08-10) | — | — |
| `stundart` ⭐ | *identical to `flechette`* | class default | × 0.70 | ⏪ **none of its own** — same removal, same reason, 2026-08-11: one dart per cadence slot on a single-round class, the shell's own six at 0.07 rad on a shell. (Was **8 @ 0.10 rad**, mirrored from `flechette` until 2026-08-10 and stated here until 2026-08-11) | — | — |
| `rubber` | **the round is a different asset** — `cannon_ball` slug, travelled 2.4 sq / 240 ms; repainted colourless-but-brighter (hue 0, sat −0.85, **bright 1.30**) | **dust puff** | class | count/spread unchanged, size and speed replaced | — | — |
| ~~`hollowPoint`~~ / ~~`safety`~~ | ⏪ **rows deleted** — both resolve to the class row itself, by identity | | | | | |

Arrow loads (`broadhead`, `spinner`, `target`) have no rows: there is no bow FX class yet.

### The dart language — grey is darts, orange is balls and bullets

A **rule**, not one row's tuning, and it is the whole of what the `stundart`/`flechette` pass bought.

The free tier ships exactly one projectile family and it is orange. So a group of darts and a group of
shot were the same picture with a different count — and at the 150–170 ms these things cross in, a count
is not a difference a viewer can take. Colour is the one axis on this rail that separates them inside a
single frame, and it is also the load's own true statement: a flechette or a needle-dart is a bare metal
spike, where shot and bullets leave a barrel glowing.

⭐ **The rule carries the whole load since 2026-08-11.** With the single-file ruling (§6) the `flechette`
row stopped naming a count on 2026-08-10 and the `stundart` row followed on 2026-08-11, so **neither dart
row names one** — on a class that fires one round per slot the colour, the length and the smaller mark
are the *entire* difference between a dart and a bullet, and on a shell the two dart loads and buckshot
all draw the same six marks, separated by nothing but this colour. The count used to do part of that work
and now does none of it, which is why the grey is a rule rather than a preference.

`TRACER_COLOR_DART` = **hue 0, saturate −0.90, brightness 1.15**, and every number in it is doing
something:

- **saturate −0.90** is the strongest desaturation on the rail (against the class shift's −0.35, the
  baton's −0.85 and the hardened load's −0.85). It is what takes the fire out of an orange bullet sprite.
- **brightness 1.15 sits ABOVE 1**, and that is deliberate rather than incidental. The rejected rubber
  treatment pulled a round to 0.60 and the ruling was that a dimmed sprite on a dark scene is not a
  quieter round, it is a round the eye has to hunt for. What is taken out here is the colour; the light
  is left in and lifted a little, so a needle reads as cold bright metal.
- **its own constant**, not a reuse of `TRACER_COLOR_BATON` (0 / −0.85 / 1.30), which is numerically
  close. The two say different things and are allowed to drift apart: the baton matrix repaints a solid
  greyscale slug and is tuned to lift *that* asset off a black floor, while this one repaints an orange
  bullet and is tuned to take the fire out of it. One shared constant would make a later change to
  either silently change the other.

What stays orange: buckshot (unpainted), the slug (standard shift), and every bullet class. Captures
**67f** (stun dart), **67g** (flechette), **67x** (buckshot control) and the **67fgh** triptych.

### 3.2b The buckshot fan, and the volley that was vetoed

⏪⏪ **THE TRIAL IS OVER — VETOED 2026-08-11** at the bench. The verdict, in the user's terms: *"the
visible bullets and long trails are a problem"* — buckshot is small balls thrown in an irregular grouped
spread, and `jb2a.volley_of_projectiles_Line.bullet.001.001.orangeyellow` draws **aligned side-by-side
lanes of long-trailed rounds**, which reads as a rank of rifle fire rather than as a shot pattern. The
instruction was *"choose a new asset for buckshot or go back to what we had"*, and the half that was
praised was kept: *"the arrival fireballs were GREAT"* — scaled down by at least half and moved onto the
fan's own pellet endpoints.

**The whole mechanism is SHELVED, not deleted.** `VOLLEY.enabled: false` ⇒ `volleySpecFor` answers null
at every distance, `volleyOwns` answers false for every cartridge, and every downstream site falls
**through** to the pellet fan it was always written to fall through to — including the hit mark `fxShot`
suppressed while the trial ran. Restoring the trial is that one field and nothing else: the key, the
band mirror, the crossing/tail tables, the jitter and the mirror flip all stand, and a keeper leg drives
the shelved branch with a hand-built spec so the revert is proved rather than promised.

**Two review findings die with it.** F9 (a branch that replaces the round must still honour the resolved
entry's treatments) was fixed on 2026-08-10 and is moot with the branch off — the treatments now reach
the fan, which is where the *"update one shotgun load's animation, update them all"* ruling always
pointed. F4 (an untrimmed long asset needs an engine-wait cap at its content end) belongs to an element
nothing draws.

#### What buckshot draws now — the fan, irregularised

The six travelled dashes the shell row has always described, with the four things the volley was
reaching for built into the fan itself rather than baked into one clip. All four are **seeded** off the
shot's own seed (`fxSeedOf` → `pelletChaosFor`), so two clients draw the identical cluster while two
consecutive identical trigger pulls do not — the seed folds the round index *and the rolled damage*, the
same entropy rule the burning ground follows and the one the volley failed.

| Knob | Ships as | Scaled by | What it buys |
|---|---|---|---|
| `slotFraction` | **0.9** | half the pellet's own **slot** in the even ladder | the slots stop being a ladder — at 0.9 a pellet can almost reach its neighbour's place |
| `reachFraction` | **0.35** | the cone's own **lateral** half-spread at that distance | mixed depths: a near side and a far side, instead of six marks on one arc |
| `sizeFraction` | **0.15** ⏪ *(was 0.25, tightened 2026-08-14 with the dash restore)* | the row's `dashSquares` | no two balls in one shot are the same ball — at ±15 % on the restored 1.0 base the six draw between **0.85 and 1.15**, every one above the original fan's own size; at the old ±25 % on a 0.7 base the smallest drew at 0.53, right on the "reads as dirt" floor |
| `staggerMs` | **45** | — | pellets leave a few milliseconds apart, so they are many objects and not one |

⛔⛔ **BOTH GEOMETRY KNOBS ARE SCALED BY THE CLASS'S OWN CONE, AND THAT IS LOAD-BEARING.** The first
build scaled the angle by the *whole* cone and the depth by the *whole shot*: the outer pellets were
pushed to 1.45 × the declared spread and the arrival moved by a fifth of the shot's length, and a **HIT
stopped landing on the body it was aimed at** — measured on the rig at **113 px** from the target's
centre against a 50 px half-width. Converging on the target is what makes a hit a hit; the irregularity
has to live *inside* the cone rather than on top of it. The resolved offset is additionally **clamped**
to ±`spreadRad`, because a symmetric nudge on an outermost slot would otherwise still cross the edge.
Swept over 400 seeds at 6 squares: worst pellet **45.0 px** from centre (vs a 50 px half-width), nearest
stop **0.9755** of the shot line. A keeper leg runs that sweep.

**The dash length: `dashSquares` 1 → 0.7 → ⏪⏪ back to 1.0 (2026-08-14).** The eyes the 0.7 step was
waiting for arrived from the LIVE table and ruled against it: *"the pellets are too small, you can only
really see them once they've reached a certain distance from the weapon"* — and, of the whole look,
*"previous shotgun designs were better and more powerful looking"*. So the shrink is re-reverted to the
original fan's own **1.0**, not to a new guess. The near-muzzle invisibility half of the report is this
same number: at 0.7 with the chaos floor at 0.53, a pellet's lit streak (~a fifth of the frame) drew
under the 1.9-square muzzle flash for its first squares of travel; at 1.0 with the tightened ±15 % size
jitter it clears the flash a full step sooner. ⏪ The revert value is now `dashSquares: 0.7`. The
superseded record stands for what it still binds: the number is the sprite's drawn **width** and the
asset lights roughly a fifth of it; **0.5 was the first value ever tried on this row** and was rejected
by eye as "a few pixels, reads as dirt on the screen" — that floor measurement is why the size jitter
was tightened alongside the restore rather than left at ±25 %.

### 3.2c The arrival choke — ⭐ the fan stops widening with range (`SHELL_CHOKE`, ruled 2026-08-25)

⭐ **USER RULING 2026-08-25, release-gating, from the live table:** the drawn pellet spread is too wide
to read as powerful — *"it looks like the bullets have lost their energy and spread out"*. The
instruction: choke the arrival group so it reads tight and brutal. **The sound is signed off and was
not touched.**

⛔ **The defect was the UNIT, not the value.** `spreadRad` is an ANGLE, so the group it draws is
`dist · sin(spreadRad)` wide *at the far end* — the fan **widens with range**, which is the opposite of
what a choked bore does. On the shipped 0.07 rad, against a one-square token whose own half-width is
0.5 squares:

| shot length | 1 sq | 2 sq | 4 sq | 6 sq | 8 sq | 12 sq | 16 sq | 20 sq |
|---|---|---|---|---|---|---|---|---|
| **outermost pellet, un-clamped** | 0.070 | 0.140 | 0.280 | 0.420 | 0.560 | 0.839 | 1.119 | 1.399 |
| **whole group, un-clamped** | 0.140 | 0.280 | 0.560 | 0.839 | 1.119 | 1.679 | 2.238 | 2.798 |
| **whole group, CHOKED** | 0.140 | 0.280 | **0.500** | **0.500** | **1.000** | **1.000** | **1.000** | **1.000** |

*(squares, 2 m grid, 1×1 target, weapon Long range 50 m. The un-clamped group is 2.8 squares wide at
20 — nearly three bodies. Shrinking `spreadRad` would have kept that shape and bought a narrower
version of it; capping the ARRIVAL width fixes the shape.)*

⚠ **THE ANSWER IS GRID-DEPENDENT, and that is the book being in metres rather than a bug.** The bench
scene *Review · Dark Range* measures **5 m per square** (`gridPx` 100, `pxPerMeter` 20, read live by
the keeper), where the p.109 rows are 0.2 / 0.4 / 0.6 squares TOTAL — tighter than a one-square body at
every band, so on that scene the **book always binds and the token never does**. Measured there at
15.7 squares: the group goes from **2.2 squares wide to 0.6**. On a 2 m grid the same rows are 0.5 /
1.0 / 1.5 squares and the token takes over past ~7 squares. Both are correct; the cap is a distance in
metres and a square is worth whatever the scene says.

⚠ **AND IT DOES NOTHING AT CLOSE RANGE, WHICH IS THE POINT OF A CLAMP** — worth stating so nobody
re-reads a report against a shot the clamp never touched. The cone is only narrowed where it is
already wider than the cap: below **~2.5 squares on a 5 m grid** and below **~4 squares on a 2 m grid**
the class cone answers and the fan is byte-for-byte what it was. On a 2 m grid at those ranges the cone
is in fact already *tighter* than the book's own Short row; on a 5 m grid it sits under the floor. If a
close shot ever needs tightening, the lever is `FX_CLASSES.shotgun.spreadRad` itself (**0.0488 rad /
2.80°** would put a 2-square shot on a 5 m grid exactly on the book's 1 m Short row), with
`floorSquares` coming down to ~0.10 beside it — that is a second look call and is **not** taken here.

**The cap is a `min` of two live answers, each with a reason, floored so it cannot draw a line:**

| Answer | Source | Why |
|---|---|---|
| the **book's** pattern half-width for this shot's band | `spreadBandSpec(distM, widths, rangeM).widthM / 2` — Core **p.109**, text-verified: **1 m Close/PB · 2 m Medium · 3 m Long**, with the band edges fractions of the firing weapon's own Range (p.99: Close ¼, Medium ½, Long full) | ⛔ **borrowed, never re-derived** — the aim preview, the plant and the banded damage all read this one function, and the per-load `spreadWidth*` overrides ride it. A rail with its own ladder draws one width while the region plants another |
| the aimed-at **token's** own drawn half-width | `tokenRadiusPx × SHELL_CHOKE.tokenFraction` | the half that makes the ruling true on screen: the book's Long row is 1.5 m = 0.75 squares on a 2 m grid, still **wider than the one-square body it is landing on**. A group that overhangs the target reads as spray whatever the book says about open air. A vehicle or an ACPA is a bigger body and gets the book's answer instead — which is why this is a `min` of two live numbers and not a table |
| the **floor**, `floorSquares` 0.15 | a guard, not a look | six pellets in a group narrower than 0.3 squares are drawn one behind another, and at `dashSquares: 1.0` the sprites overlap outright — the opposite failure. It can never *widen* anything (the resolved cone is `min(classCone, capAngle)`) |

⛔ **The body only caps the group when the shot is actually pointed at it**, and the test is the aim
point rather than a list of exceptions: the token half stands down whenever the aim falls outside the
token's own drawn radius. That covers every case at once — a declared corridor aimed short of a figure,
past it or at open ground (§4.4); a missed corridor moved to the grenade table's answer; an untargeted
shot drawn along the shooter's own facing. In all of them the aimed-at token is not where the rounds
land, and the p.109 row alone caps the group, which is what the pattern's own rules say about open
ground.

⛔ **The depth jitter is paid for inside the cap, or the cap is not a bound.** `pelletEndpoints` clamps
the *angle*, but `pelletJitterFor` then scales a pellet's **reach** by `1 + reachFraction × cone` — so
an outermost pellet sent further along its own line lands that fraction *past* a cap derived from the
aim distance alone. **Measured on the rig before the term existed: 30.2 px against a 30 px cap.** Small,
but an absolute cap that is not absolute is not worth having, so the allowance is subtracted up front
(computed off the CLASS cone, which keeps it non-circular and conservative; worst case it costs 2.4 %).
The un-jittered ladder therefore sits one allowance *inside* the cap and the jittered worst case sits
*on* it — both numbers are reported (`capPx`, `reachAllowance`) rather than one being rounded away.

The cap is a lateral distance and the fan is built from an angle, so it is converted back:
`asin(capPx / (distancePx × reachAllowance))` is the half-angle whose worst-case arrival offset is
exactly the cap, and the fan takes `min(classCone, thatAngle)`. ⭐ **That makes it a CLAMP and not a replacement** — inside the cap every
short shot returns the class's cone byte for byte, and the choke only ever narrows. On a 2 m grid
against a 1×1 body the crossover is at **≈7.15 squares**. ⚠ The group does still *step* at a band edge
(0.50 sq wide at 6 squares, 0.98 at 7, then flat at 1.00) — that step is the book's own 1 m → 2 m row
change, not the angle coming back.

⭐⭐ **It is applied as the RESOLVED CONE, once per payload — not as a filter on the endpoints.**
`pelletEndpoints` and `pelletJitterFor` are handed the choked half-angle in place of the row's, so every
property those two already guarantee survives by construction: the offsets stay evenly spaced across the
narrower cone, an even count still leaves no pellet on the aim line, the per-pellet nudge is still
scaled by half of its OWN slot and still clamped to the cone it belongs to (§9 B — an unclamped
symmetric nudge walks the outermost pellet off the target, measured at 113 px against a 50 px
half-width). Everything **derived** inherits it for free because it reads the same array or the same
resolved cone: the pellet arrival marks, the chaos record, the incendiary ground fire
(`groundFirePoints`, handed the same cone *and* the same jitter) and any overlay repaint, which never
sees geometry at all. **One new number on the rail, and it is the cone.**

⚠ **One consequence, stated rather than discovered:** `PELLET_CHAOS.reachFraction` scales the DEPTH
jitter by the cone's own lateral half-spread, so a choked cone tightens the near/far scatter in the same
proportion — at 12 squares the depth spread goes from ±0.294 squares to ±0.175. Intended direction, and
it preserves the load-bearing invariant that the irregularity lives *inside* the declared cone. It is a
look call, so it is in §8.

⏱ **The tail arithmetic is unchanged, re-checked rather than assumed.** `presentationTailMs` reads the
resolved entry's `dashMs`, `impactSquares`/`impactClipMs`, `spark` and the muzzle envelope — no term of
it is a function of `spreadRad`. The only duration the cone touches is a pellet's own crossing,
`dashMs × reachScale`, worst case `1 + reachFraction × cone` = **153.7 ms** at the class cone and
strictly less under any choke. Every arrival moves earlier or not at all, so the floor keeps
**over-stating**, the only safe direction (§9 E).

⛔ **A MISS is untouched, deliberately and pending a ruling.** A missed round still takes `missEndpoint`
**per pellet** (MISS_SPREAD_RAD ≈12°, reach 0.6–1.15 of the shot), which at 8 squares splays the group
across ~3.8 squares of width and ~4.4 squares of depth — see §8 for the choked-miss proposal with its
numbers.

⏪ **The revert is one field:** `SHELL_CHOKE.enabled: false` returns the resolver to the class cone at
every distance and every element above is byte-identical to the pre-choke build. No other value moves;
`FX_CLASSES.shotgun.spreadRad` is still **0.07**.

#### The arrival marks — ⏪⏪ dust re-pointed to fire (2026-08-14, ratified), and what survives of the razor split

`PELLET_ARRIVAL` — now **`jb2a.explosion.01.orange`** at **0.45 squares**, trimmed to **550 ms**, one at
each pellet's own endpoint, delayed by that round's arrival plus that pellet's own stagger. The LIVE
table rejected the dust rings (*"large dust clouds on hit that don't look good"*), and the fire look was
put to the user **as a question** — small fireballs at the pellet endpoints, a conscious override of the
razor split below — and **ratified**. This is what the 2026-08-11 veto actually kept (*"the arrival
fireballs were GREAT"* — scaled down); the dust ring was the stand-in that honoured the old razor
instead. Size unchanged at 0.45 sq: against the class's aim-point mark at 1.15 squares that is under
40 %, comfortably inside the "at least half down" the ruling asks for. Never named for the settle
signal: trimmed well under the aim mark's 833 ms, they can never be the last thing on screen, so the
tail takes no term for them.

*The key was chosen by decode, not by name* (cv2 over the installed files, the standard recipe):
`explosion.01.orange` = 41 frames / 1367 ms, blooming to 98 % peak ink at **400 ms** — an arrival that
peaks when the round lands. `explosion.05.orange` was rejected on the clock (blooms at 1333 ms, a second
after its round), `fireball.explosion` on scale (a 4-second spell centrepiece). Radial, so the
no-rotation property the dust was chosen for is kept. The trim keeps the 400 ms bloom plus a beat of
decay and drops the smoulder. ⏪ The revert is the **pair** `key: "jb2a.smoke.puff.ring.01.white",
clipMs: 500` — the dust look, whose selection survey lives at `IMPACT_DUST` (that element is untouched
by this re-point and still owns the blunt-load arrival at the aim point).

⛔ **What survives of the razor split, whole:** the ruling that reserved fire arrivals for the
incendiary load is superseded as a *look*, but its **mechanism and its concern stand** — the incendiary
shell still draws **nothing** here, because the gate is `entry.groundFire` and its landing points
already get real, lingering flames from the burning ground. So the incendiary signature stays distinct
(persistent flames vs a 550 ms bloom), **no load gets two arrivals on one square**, and the 2026-08-09
ruling that removed the api row's fire impact (*"get rid of the blast circle that lands on the
target"*) is still honoured: the api shell's red treatment is untouched, and its aim point takes no
extra mark from this element.

#### The burning ground takes the same jitter

Once the fan became irregular, `groundFirePoints` had to take the irregularity with it or the flames
would sit on the even ladder while the pellets that lit them flew a square either side. It is handed the
**first round's** own jitter record — the same helper, off the same seed the draw uses — because the
fires are one placement event for the whole payload and that is the round whose landing they depict.
The standard's "never invent a position you could have asked for" is the rule being kept here.

#### The shelf, for the record

`jb2a.volley_of_projectiles_Line.bullet.001.001.orangeyellow` is one ranged asset that draws a
**five-round fan** crossing to the aim point and blooming into **arrival fireballs**, all baked into its
own clip. It is served in four distance bands, and the two numbers per band answer two different
questions — `crossMs` (the arrival) is when the rounds get there; `tailMs` (the content end) is when the
element stops being worth waiting for.

| Band | `crossMs` | `tailMs` |
|---|---|---|
| 15ft | 240 | 600 |
| 30ft | 480 | 800 |
| 60ft | 840 | 1200 |
| 90ft | 1200 | 1600 |

Its own chaos (a seeded mirror flip and ±5° of aim jitter, rotated **about the shooter** so the band
cannot move) is intact, as is `ammoRedefinesProjectile` — the rule, written on the **table** rather than
on a list of load names, that keeps a load which draws its own projectile (`stundart`, `rubber`,
`flechette`, `slug`) out of any branch that would replace the round wholesale. That rule outlives the
volley: it is the general statement of "a load that has been given a picture keeps it".

**Known limits of the shelved element, if it is ever revived:** a **miss still lights fireballs in the
dirt** (the asset bakes its arrival, so a missed volley blooms wherever it lands — capture **67c**); it
draws **five** rounds where our fan draws six; and its arrival bloom reaches up to ~0.7 of a square past
the aim point, which is why our own mark was suppressed rather than merely moved.

#### ⭐ A CANDIDATE THE VETO TURNED UP — **variant 002**, not adopted, wants eyes

The free tier's delivered ranged/projectile/throwable families were enumerated off the install at the
veto (54 families; the shipped bullets are single bolts, the throwables are single objects, and the
arrow volleys come in `Circle` / `Cone5e` / `ConePF2e` formations that are shape-right for a pattern but
draw **arrows**). One row of that list is worth the user's eyes:

`jb2a.volley_of_projectiles_Line.bullet.001.**002**.orangeyellow` — the **second** bullet-volley variant,
which this arc has never drawn. Decoded against the vetoed 001 on the same 30ft band:

| | `001.001` (vetoed) | `001.002` (candidate) |
|---|---|---|
| mid-frame blobs | **7** | **32** |
| their columns | 446 / 1278×2 / 1380 / 1387×2 / 1496 — two aligned ranks | 489 … 1414, spread across the whole frame |
| their rows | 117–285, wide | 174–240, a narrow band |
| clip | 79f / 2633 ms | 146f / **4867 ms** |

That is a **stream of many small projectiles at mixed depths** rather than side-by-side lanes — which is
the read the ruling asked for, out of one asset. Two reasons it was **not** switched to: the ruling says
the user sees captures before any asset change, and the clip is nearly five seconds, so adopting it
would need a trim plus the engine-wait cap rule (§9 rule 16) before it could carry a settle tag. Recorded
here, with the key, so the choice is one the user can make rather than one they have to discover.

Anything beyond this row is a paid-tier or third-party question.

**Two rules govern the merge** (`ammoFxEntry`):

1. **Repaint, never add** — and **re-picture, never add** with it. Two masked lists, one rule:
   `AMMO_FX_RECOLOR_FIELDS` (`tracerColor`) is *what colour an element is*, and `AMMO_FX_REPLACE_FIELDS`
   (`tracer`) is *which picture it is*. Both are applied *only where the class row already **carries the
   key***. The test is key presence (`=== undefined`), not truthiness, so a row may carry `null` and mean
   "repaintable, painted with nothing". Four outcomes, one rule, no class named anywhere:

   | Case | Row says | Result |
   |---|---|---|
   | ordinary shell | `tracerColor: null` | no shift on the fan — the settled buckshot look |
   | incendiary shell | overlay supplies the shift | the pellet fan goes red |
   | incendiary rifle | row carries `tracerColor` | the single bolt it actually draws is red |
   | any class, a field its row omits | key absent | the overlay's value is dropped, never added |

   ⏪ The earlier form of this rule left `tracerColor` *off* the shell row, which kept the fan untinted
   under every load. The user superseded that for ammo overlays (§6); the base look is unchanged.

   ⏪ **Both masks were one entry shorter on 2026-08-09.** `columnColor` and `column` left them with the
   discharge column: each had been added for exactly one reason — so that an overlay could never hand a
   pistol a shotgun's discharge blast — and with no such element in the file there is nothing left to
   guard. The rule itself is unchanged and is now proved on the fields that remain.
2. **`impactScale` is a multiplier, never a width.** An absolute value would flatten the classes into
   one size; the table steps the impact from 0.70 (pistol) to 1.30 (heavy) precisely because a heavy
   round lands harder. The multiplier is spent during resolution and removed from the result, so the draw
   path only ever sees an ordinary row.

Resolved widths, for reference:

| | pistol | smg | rifle | shotgun | heavy |
|---|---|---|---|---|---|
| base | 0.70 | 0.75 | 0.95 | 1.15 | 1.30 |
| `flechette` / `stundart` | 0.49 | 0.525 | 0.665 | 0.805 | 0.91 |

`rubber`, `slug`, `api`, `ap` and `dualPurpose` carry no `impactScale` and land at the class's own width.
⏪ `rubber` used to sit at × 0.60 — a blunt round does not make a *smaller* mark than a bullet, it makes
a *different* one. ⏪ The `hollowPoint` (1.12 / 1.20 / 1.52 / 1.84 / 2.08) and `safety` (0.385 / 0.4125 /
0.5225 / 0.6325 / 0.715) rows that used to sit in this table are gone with their overlays.

### 3.2a The shot pattern's own look — `SPREAD_ZONE_LOOK`

`module/combat/spread-zone-look.js`. The pattern zone is a canvas object rather than a sprite, so its
appearance is not the effect engine's business — but it is the same kind of fact and it lives in the
same kind of block: one frozen object, no branch anywhere else.

| Value | Ships as | What it is |
|---|---|---|
| `fillColor` | `#ffaa00` | the wash, and the region document's own `color` |
| `outlineColor` | `#cc6600` | the drawn edge |
| `fillAlpha` | **0.10** | against core's own **0.5** — the user's "near-transparent … you can read tokens and shots through it" |
| `hatch` | **false** | core's diagonal bars are opaque, so they are the half that actually occludes |
| `outlineWidth` / `outlineAlpha` | 2 px × ui scale / 0.85 | thin and nearly solid: the inverse of the fill, and what carries the shape |

⚠ **Core gives the document no way to say any of this.** A v14 Region carries `color` and `visibility`
and no opacity of any kind: its highlight is a `RegionMesh` whose alpha is assigned the literal `0.5`
inside the placeable's own `_draw`, and whose hatch is switched back **on** by `_refreshState` on every
refresh. So the treatment is applied to the drawn object, on both `drawRegion` and `refreshRegion`,
for regions carrying our `isSpreadZone` flag and no others. The outline is ours for the same reason:
core's own region border is bound to interaction (`controlled || hover || layer.highlightObjects`), so
an unhovered region on a non-active layer has no edge at all, and a 0.10 fill with no edge is not
"ghost", it is "gone". A keeper leg asserts **core's** 0.5-and-hatched values on an untouched region
first, so a core release that changes them fails by name rather than leaving us tuning against
something that already moved. Captures **60a** (ours) and **60a-control** (core's, same region).

### 3.3 How the load is identified

`ammoFxKeyOf(payload)`:

1. **The id, if the payload has one** (`payload.modifier`). This is the design. It also settles a case
   nothing else can: `ap` and `dualPurpose` carry *byte-identical* mechanics, so no amount of looking
   at the consequences distinguishes them.
2. **A fingerprint of the mechanics, only when there is no id** — a compatibility path for payloads
   emitted before the field existed.
3. **The weapon's own AP flag, last** (added 2026-09-14): a payload that resolved to `standard` by
   id or fingerprint but carries `ap: true` answers `ap`. This mirrors the damage math's
   `resolveApProfile` — the flag with a standard load *is* one AP round — so the checkbox alone
   draws the AP tracer and impact. A named load keeps its own key; the flag never overrides it.

| Load | Fingerprint |
|---|---|
| `api` | `dotEnabled && dotType === "fire"` — the only fire damage-over-time in the registry |
| `flechette` | `spreadMode === "flechette"` |
| `slug` | `spreadMode === "slug"` — the one mechanical field that separates the shotgun loads |
| `safety` | `armorMultSoft === 2 && penDamageMult === 3` |
| `hollowPoint` | `armorMultSoft === 2 && penDamageMult === 1.5` |
| `stundart` | `stunSaveOnHit && stunSaveMod === -2` |
| `rubber` | `stunSaveOnHit && stunSaveMod === 0 && penDamageMult === 0.5` |
| `ap` | `armorMultSoft === 0.5 && penDamageMult === 0.5` |

Order matters where loads overlap: `api` is tested before `ap` (api's armour multipliers *are* ap's);
`stundart` before `rubber`. The `penDamageMult` term on `rubber` is not decoration — a warhead's own
fields include `stunSaveOnHit: true, stunSaveMod: 0`, so the pair alone would paint every grenade with
the baton-round treatment. **Known limit:** without an id, `dualPurpose` collapses onto `ap`.

---

## 4. The sequencing contract

### 4.1 One payload

```
faceTarget()                       ← awaited; the rounds start from a token already pointed
fxBurstAmbience()                  ← once, multi-round payloads only (mote spray)
fxGroundFire(points)               ← ONE placement, N flames, incendiary + at least one hit +
                                     the single-target flow owns the payload; NOT awaited
for each round i of shots:
    sleep until t0 + i×cadence      ← the ONE wait, and it is ANCHORED (§4.1a)
    if this round is too late:     ← DROP it entirely and go to the next
        continue
    sfx()                          ← audio
    fxSmokePuff()                  ← single-discharge classes only; NOT awaited
    fxShot()                       ← light + sprites + tracer + impact; NOT awaited
_watchSettleTag(settleTag, presentationTailMs(class, ammo))
```

Everything a round draws starts in the **same tick** as that round's audio. Nothing in this path waits
on a server. Rounds are capped at `MAX_FX_SHOTS` (30).

Hits are assigned to the **leading** rounds of the burst: the payload knows how many rounds landed,
not which, and inventing an order would be inventing a fact.

**A ruled fumble draws nothing at all** — no light, no sprite, no tracer, no impact, no audio. The gate
is `payload.fumbleRuled` (the base actually resolved a fumble), *not* a natural 1: with the fumble
table switched off a natural 1 is an ordinary bad roll and the weapon really did fire.

⭐ **…EXCEPT THE ROWS THE TABLE CALLS "NO FUMBLE" (2026-08-26, user ruling decided by Core p.43's REFLEX
Combat column, text-verified).** `fumbleRuled` says a fumble was resolved; it does not say *what* the
table ruled, and the table does not rule one thing. The base rolls a second d10 (p.105: *"roll an
additional 1D10 and check the result against the Fumble Table"*) and the payload now carries the row's
outcome class beside the boolean. The gate at every one of the rail's four fumble sites is
`fumbleStandsRailsDown(payload)` (`combat/fumble-outcome.js`), which is the same predicate the damage
rail's plant asks — **presentation and resolution answer this identically by construction**:

| Table row | `fumbleClass` | This rail |
|---|---|---|
| 1–4 *"No fumble. You just screw up."* | `plainMiss` | **Drawn in full** — an ordinary miss. The base zeroed the card's hits, so every round draws with `hit: false` and no impact family is issued. `payloadPresentationMs` returns a real span; `railSoundedImpacts` answers true; `patternCorridorFor` describes the scattered corridor the plant plants (p.108). |
| 5 *"You drop your weapon."* | `noDischarge` | Silent — nothing left the barrel. |
| 7 *"Weapon jams…"* | `noDischarge` | Silent — same reason. Also the whole **auto-only-jam** branch, which prints no table row at all (a lane call; see the file header). |
| 6 *"Weapon discharges or strikes something harmless."* | `harmlessDischarge` | **Silent today, by choice** — see §8. |
| 8–10 *"You wound yourself / a party member."* | `ownSide` | Silent — the base's own fumble card is the whole account. |
| *(no class on the payload)* | `null` | Silent — the uniform bail exactly as it shipped, which is what a relayed payload from an older client honestly is. |

The class is derived **once**, at the seam, from the base's own table die — nothing on this rail
re-rolls or re-derives it. The sub-roll is not on a field the base exposes (`outcome` carries only
`discharge`/`jam`), so it is read out of the fumble block's own html, anchored on the main die being a
1; an html that fails the anchor classifies as `null` and takes the uniform bail.

### 4.1a Pacing: an anchored schedule, and a late round dropped rather than queued

**The report.** Animations ran in slow motion, queued behind the audio, and went on arriving after the
shooting had stopped — worst on the heavy multi-sprite payloads (flechette's 8 darts a round, the
shell's column plus fan).

⏪ **This section fixed the LOOP; it did not fix every report.** The same complaint came back on
2026-08-10 for the dart load specifically, and the residual was the one thing a pacing rule cannot
reach: the backlog queued by the rounds it *chose to keep*. That was answered by removing the count
rather than by re-tuning anything here — §6, the single-file ruling, extended to `stundart` on
2026-08-11 by the same reasoning. Reproducing the table below now needs a class whose **own** row draws
a group, because no overlay row does.

**The mechanism, measured on the rig 2026-08-09 rather than reasoned about.** The loop paces by the
wall clock while everything it queues is drawn by the render loop. The old loop waited a **fixed**
`cadenceMs` each iteration, so every millisecond a round's timer fired late was *added* to the next
round's start instead of being absorbed — the error compounded, without bound:

| Rounds (shell, 180 ms cadence, flechette) | Intended | Measured before | Ratio |
|---|---|---|---|
| 5 | 720 ms | 1 534 ms | 2.13× |
| 10 | 1 620 ms | 3 630 ms | 2.24× |
| 20 | 3 420 ms | 7 617 ms | 2.23× |
| 30 | 5 220 ms | **11 681 ms** | **2.24×** |

The obvious suspect is wrong, and it changes the fix: **building a round's Sequence is cheap** —
`fxShot`'s synchronous cost measured at a median of **1 ms**. The lateness is the loop's own
`setTimeout` being starved while the engine draws what earlier rounds already queued (the same run
measured the canvas at 5 FPS with 421 effects live). No amount of making the round body cheaper touches
it; the loop has to stop trusting that its sleep slept for the time it asked for.

**Half one — the schedule is anchored.** Round *i* is due at `t0 + i × cadence` (`roundDueAtMs`), and the
loop sleeps only the **remainder** to that instant. A round that ran late no longer pushes its
successors: lateness is measured fresh each round against a fixed origin instead of accumulating.

**Half two — a round that still cannot start on time is DROPPED, not queued.** User ruling 2026-08-09,
verbatim reason: *"the audio already told the ear the story."* The round goes **entirely** — its audio
with its picture. The first build of the rule kept the audio and refused only the sprites; the rig
refused that reading by measurement, because a starved loop reaches several slots at once and keeping
the audio put two and three reports in a single tick (measured gaps of **231, 0, 235, 0 ms** across one
five-round burst). Dropping the round outright leaves the rounds that *do* play sitting on their own
slots — the burst keeps its rhythm at the cost of a round, rather than losing the rhythm to keep one.

**The threshold is half a slot** (`FX_DROP_LAG_FRACTION` = 0.5 → 40 ms at the default 80 ms cadence,
90 ms at the shell's 180 ms), and it is a **fraction rather than a flat figure** for a reason the
arithmetic settles. The gap between two rounds that both get drawn is `cadence − (how late the earlier
one was)`. A flat 150 ms shipped first — and the rig refused it on the second run, at the default
cadence, with gaps of **256, 1, 256 ms**: a round drawn 150 ms behind its slot is already past the next
round's slot, so the two are drawn together. At half a cadence no round is ever drawn more than half a
slot late, and therefore **no two drawn rounds are ever closer together than half a cadence**. That is a
property of the arithmetic, not of the host, and a keeper leg pins it at every cadence the table ships.

**⛔ The last round is never dropped**, however late. It carries the settle tag, so the completion signal
is always named on an element that is certain to be drawn — which is what makes retagging machinery
unnecessary and what stops the apply window ever waiting on a refusal.

**What it costs a healthy client: nothing.** Timer lateness on a client that is keeping up is a frame or
two, well inside 40 ms, and a keeper leg drives a ten-round burst with the threshold held out of reach
and asserts `dropped === 0`. The rule is also self-correcting, which is what actually retires the
report: dropping late rounds removes exactly the queued work that was starving the timer.

**Measured after, same host, same payloads:**

| Rounds | Intended | After | Drift |
|---|---|---|---|
| 5 | 720 ms | 785 ms | +65 ms |
| 10 | 1 620 ms | 1 797 ms | +177 ms |
| 20 | 3 420 ms | 3 639 ms | +219 ms |
| 30 | 5 220 ms | **5 309 ms** | **+89 ms** (was +6 461 ms) |

The fan-out reports `dropped`, `maxLagMs` and `loopMs` on its result, so the pacing is readable rather
than inferred. `_setDropLagMs(ms)` is a test seam for an absolute threshold; nothing ships with it armed.

⭐⭐ **THE IMPACT FAMILY IS NOT ON THE TRACER'S BUDGET (2026-08-11).** Bench report: *"hits late in a
long burst get NO [arrival element] at all"*. The drop rule above takes a late round **whole** — audio with picture —
and it is right about what it was written for: a report landing on top of another report is worse than a
missing report, and a backlog of tracers is what put the picture a second behind the sound. But it was
also taking the round's **arrival** with it, and an arrival is not a pacing cost. A tracer is a sprite
per pellet, issued from the muzzle every cadence slot; a hit mark is **one sprite**, at the far end of
the shot, and it is the only thing on screen that says the round landed on
somebody. A ten-round burst that hit six times was marking three, which reads as a burst that mostly
missed.

So the two budgets are separate:

| Budget | Owned by | Bound |
|---|---|---|
| **tracer / audio / flash / lance** | the pacing rule — may refuse a late round outright | the last round is never refused |
| **hit mark** | the payload's own hit count | `HIT_MARK_MAX_PER_PAYLOAD` = `MAX_FX_SHOTS` (30) |
| **impact audio** | the same, capped much tighter | `HIT_SOUND_MAX_PER_PAYLOAD` = 4 |

A round that **hit** gets its impact family whether or not its tracer was drawn. A refused round's mark
is issued on its own (`fxHitMark`) with the lateness that caused the drop **subtracted** from the
arrival, so a mark for a round already 200 ms behind its slot lands 200 ms sooner and arrives on the
canvas alongside the rounds that were drawn on time. It is never named for the settle signal — the last
round is never refused, so the tag always rides an ordinary `fxShot`.

The hit-mark bound is deliberately the fan-out's own round cap rather than something smaller: the mark
is one transient sprite (833 ms) on the aimed square, so N of them is N confirmations of N landed
rounds — which is the thing the ruling asks to stop losing. The element that genuinely does not survive
repetition is the spray, and it keeps its own much tighter cap. Both paths resolve the mark through one
function (`hitMarkFor`), so a promoted asset cannot reach one path and not the other. Measured on the
rig, a 20-round burst with 20 hits: **13 rounds refused by the pacing rule, 20 arrivals marked, 13 of
them issued on their own**, 4 sprays.

**One knock-on, and it was a real bounding defect.** The faster hand-over exposed a race in the burning
ground's scene cap: the cap read `liveGroundFires()`, but the engine does not create an effect until its
own play resolves, so two placements issued inside that beat both read the same number and both
under-evicted — eight bursts left **28 flames alive against a cap of 24**. Flames now queued but not yet
created are counted too (`pendingGroundFires`), which makes the cap hold rather than approximately hold.

### 4.1b The drawn-round cap — ⏪ **EMPTIED BY RULING 2026-08-28; the mechanism stays wired**

*Ruled 2026-08-27 (walk-findings ⑥), **table emptied 2026-08-28 at the release gate**.
`FX_DRAWN_ROUND_CAP` / `drawnRoundCapFor` in `module/fx/effects.js`; pinned by
`tests/cp2020-augmented-fx-rail.mjs` §j-3, on a **loaded** bench.*

⛔ **READ THIS FIRST.** Everything below describes a mechanism that is **still in the code and still
works**, but whose table is **empty**, so it withholds nothing. The user's ruling, verbatim: *"Not
playing the animation to stop the lag seems nonsensical."* The cap was the emergency fallback from the
era when pictures trailed their reports by seconds; the real fix — the per-client self-measured audio
phase (§4.1a / `FX_AUDIO_PHASE`) — shipped and measured **zero** trailing rounds, so the cap had become
belt-and-braces that visibly ate animations. **Every round draws again.** The pacing rule (`roundDropped`,
a fraction of the cadence, load-measured) is now the only thing that may withhold a picture, and only
under real renderer distress. The supersession is the point: the **audio phase carries this load alone**.

**The residual.** After the anchored schedule (4.1a) and the audio phase both landed, the shell class
still put roughly three rounds' pictures on screen after its last report — but **only on a loaded
scene**, one that had already planted burning ground and was still firing. The mechanism is arithmetic
rather than a fault: the audio phase resolves **once per volley at round 0**, deliberately, because a
phase that moved per round would stretch the cadence — while the engine's create latency **grows** as
elements accumulate. The measurement is therefore always one step behind the accumulation, and ~550 ms
of load latency over a 180 ms cadence is exactly the three trailing rounds that were reported.

**The candidate that was measured and refused.** A pre-issue **pipeline**: issue round *i*'s draw two
ticks early carrying an engine-side delay, so the expensive creation is paid ahead of the tick it must
appear on. That works only if the engine **front-loads** creation at issue time. It does not. Measured
on :30004 against a loaded canvas (the burning ground at `GROUND_FIRE.maxLive` plus a main-thread stall
injector), a bare one-effect `Sequence`:

| section | engine report | first frame | residual after the nominal delay |
|---|---|---|---|
| `.delay(0)` | ~231 ms | ~275 ms | — |
| `.delay(400)` | ~689 ms | ~702 ms | **~300 ms** |

The residual after the timer fires is the **same latency** as with no delay at all, so `.delay()` is a
plain pre-creation wait: pipelining buys a longer queue and nothing else. Verdict: **DEFERRED**, and the
ruled fallback ships instead.

**What ships.** A per-class budget on **drawn** rounds. The report is not on the budget and never was —
the ear gets every round of every volley. The budget sits in the loop *after* `sfx()` and *before* the
picture, which is the ruling written as code, and a withheld round keeps its **arrival family** (mark,
spray, impact audio) for the same reason a dropped round does: those are one sprite each at the far end
of the shot, they are what says the round landed, and they are not what creates the backlog.

⛔ **The last round is never withheld**, for both of `roundDropped`'s reasons: it is the picture a viewer
is actually watching, and it carries the **settle tag** the apply window waits on. A capped volley draws
its first `cap` rounds and its last one.

| knob | value | meaning |
|---|---|---|
| `FX_DRAWN_ROUND_CAP` | **`{}` — EMPTY** | ⏪ *ruled 2026-08-28.* No class carries a budget, so nothing is withheld by one. Pinned by value in §j-3 (`Object.keys(...).length === 0`) so a silent re-cap goes red. |
| `FX_DRAWN_ROUND_CAP.shotgun` | ⏪ **`4` — the retired row** | The measured fallback the cap shipped with, kept in the source comment so a restore is one line. Its reasoning, for whoever restores it: a pump or a burst (1–3 shells) was untouched; a long automatic volley stopped adding create work after four rounds, which is where the queue stopped growing faster than the 180 ms cadence drained it. |
| *(any other class)* | absent | **uncapped.** None was ever reported, and none plants ground fire the way the shell class does. |
| `_setDrawnRoundCap(n\|null)` | test seam | forces a budget for every class (`0` = uncapped). Ships armed by nothing. Still exercised by §j-3's forced-low pair, which is what says the emptying is a **ruling about the table** rather than a broken feature — and by §j-2, which the cap would otherwise **mask** (the pacing rule and the audio phase both express themselves in rounds a budget would withhold). |

⏪ **Restore is the table**: put `shotgun: 4` back into `FX_DRAWN_ROUND_CAP` and the eye is bounded
again. Nothing else moves — the loop, the last-round exemption and the reported counters are all live.

The volley's result reports `drawnRoundCap`, `drawnRounds` and `drawCapped` by value, so both the capped
claim ("a long shell volley draws at most N pictures and still sounds every round") and the **uncapped**
one that now ships ("every round the pacing rule kept drew its picture, and the budget withheld nothing")
are claims a test can settle. §j-3 asserts the second and reports the trailing-picture count as a
measurement rather than a bound — that bound was the cap's own effect and went with it.

### 4.2 The tail, and when the damage window may open

The damage window waits for the rail. Three routes, and each reports which one it took:

| Route | When | Value |
|---|---|---|
| `signal` | normal — the engine reported the last round's terminal elements gone | measured |
| `arithmetic` | no fan-out registered (rail off, unmapped weapon, nothing drawn) | `payloadPresentationMs()` |
| `cap` | the signal never arrived | `PRESENTATION_CAP_MS` (8 s) |

The **terminal elements** are the last round's tracer and impact; only they are named for the engine to
report on. The scheduled tail is the *floor* (never open early) and the fallback.

**A watch now always ends.** Both of the watch's original exits require a count to be right — the
scheduled fallback fires only when *nothing* was created, and the engine exit only when `ended` catches
`created` — so a watch whose elements were created but never all reported gone satisfied neither and sat
in the maps for the rest of the session. Measured: five overlapping 30-round fan-outs left **2 of 5**
watches unresolved and still holding their payloads fifteen seconds after everything had left the
screen. The apply window was never at risk (`presentationSettled` always races the cap), but the
bookkeeping grew without bound. A hard stop on the **same** `PRESENTATION_CAP_MS` the window already
honours now drops the entry; because any waiter has already taken the capped answer by then, it cannot
change what a caller observes. Note that a 30-round shell burst legitimately runs past that cap on a
slow client — 5.2 s of firing plus its tail — and opens the window at the ceiling; it did so far harder
before this unit, when the same burst ran 11.7 s.

`presentationTailMs(class, ammoKey, volley, arrivalMs)` — the longest of: light envelope · lance dwell ·
spark clip · tracer end (travelled: `dashMs + 260`; painted: 933) · **impact end (`arrivalMs +
impactClipMs`)**. ⏪ The **column dwell** term left this list on 2026-08-09 with the element it
described; the shell's own lance dwell (220 ms) is now an ordinary `muzzleDwellMs` term like every other
class's, which is one of the things the deletion bought.

⭐ **The ARRIVAL is a fourth input as of 2026-08-11**, and it is *passed* rather than derived: a painted
round's arrival is a property of the shot's **length**, and this function is pure and has no way to ask
how long the shot was. Both shipping callers resolve it — the fan-out off the canvas it is drawing on,
`payloadPresentationMs` off the same two tokens — and hand it in, so the floor the apply window rests on
covers a mark that is now drawn most of a second later than it used to be. Called **without** one it
falls back to the row's own crossing time, which is exactly what it computed before the arrival existed;
that is the answer a caller holding only a class and a load gets, rather than an invented one. By value
on the rifle: **933 ms** with no arrival, **1200 ms** at the 30ft band, **1533 ms** at 90ft. A travelled
class does not move at all — its crossing was always the term.

⚠ **A volley is its own whole answer** and returns early rather than joining that maximum. (Shelved
since the 2026-08-11 veto — nothing hands one in today; the branch stands so the revert is one field.) That is not a
shortcut: when the volley is drawn, the pellet fan is *not* (it replaces it) and the hit mark is *not*
(`fxShot` suppresses it), so folding in a `tracerEnd` and an `impactEnd` for elements the shot does not
draw would over-state the wait on exactly the loads that are already slowest. The term is the band's
**content end** — 600 / 800 / 1200 / 1600 ms — see §3.2b.

Shipped values:

| Class | tail (standard) | tail (`flechette` / `stundart`) | tail (`api` / `ap`) | tail (`slug`) | tail (`rubber`) |
|---|---|---|---|---|---|
| pistol / smg / rifle / heavy | 933 ms | 1003 ms | 933 ms | n/a | **1073 ms** |
| shotgun | 983 ms | 1003 ms | 983 ms | **933 ms** | **1073 ms** |

| Buckshot **with the volley** (shotgun) | < 5 sq | 5–9 sq | 9–15 sq | ≥ 15 sq |
|---|---|---|---|---|
| tail | **600 ms** | **800 ms** | **1200 ms** | **1600 ms** |

`rubber` is the one *ammo* overlay that genuinely moves the window, and it must: it hands every class a
240 ms crossing time (`240 + 833`), against the flechette's 170 and buckshot's own 150. A keeper leg pins
1073 by the arithmetic on all five classes. Its **impact** promotion is free in the usual way — the dust
puff's own 1067 ms clip is trimmed to the ordinary 833 ms, so the whole move is the crossing.

⭐ **`slug` moves the shell's tail DOWN, and that is a correction rather than a saving.** The row sets
`dashMs: 0` alongside `dashSquares: 0`, and the zero is not cosmetic: `dashSquares: 0` switches the draw
path from a travelled dash to a *painted* bolt, and a painted bolt lives `TRACER_CLIP_MS` (933) rather
than `dashMs + 260`. Leave `dashMs` at the shell's 150 and the arithmetic reads the travelled branch for
a round that is painted — 410 ms against a real 933 — and the apply window opens half a second early on
every slug. Zeroing it is what puts the tail on the branch the round is actually on, and the shell's slug
consequently reads **933 ms, identical to a rifle's standard round**, which is what it now looks like.

**Deliberately *not* in the tail:** burst smoke, mote spray, burning ground. (The hit spray was on this
list too until it was removed, 2026-08-28 — §6.)
They are scene dressing that lingers on purpose; waiting for them would hold the damage window shut for
seconds after a viewer has already called the action over. The exclusion is structural rather than a
flag — none of them is given a settle name, and `presentationTailMs` takes no term for any of them, so
no setting and no ammo can pull one into the wait. A keeper leg pins the tail across every class with
the gore switch both ways.

**An impact promotion changes the mark, not the clock.** The two promoted assets are 2267 ms (fire) and
5033 ms (crack) against the ordinary impact's 833 ms. Every impact is played through
`timeRange(0, impactClipMs)`, defaulting to the ordinary impact's own length — so a promotion is free
in the dimension the user is sensitive to. What is given up is each asset's trailing fade; on
incendiary that loss is covered by the burning ground, which goes on burning where the rounds fell
for three quarters of a minute.

**Any overlay that moves a tail input must be threaded into the tail.** `flechette` gives a class a
crossing time it did not have; `impactClipMs` changes how long the mark is drawn. Both are read
through the same resolver the draw path uses, so they cannot drift. The failure mode if they ever do
is silent and one-directional: the window opens while the last round is still on screen.

### 4.2a The arrival clock — when a round *gets there*

⏪ **THE DEFECT THIS ANSWERS (bench report, 2026-08-11):** *"blood splashes and dust/impact marks play
when the round DEPARTS"*, worst on the rifle and the heavy. The mechanism was one expression — the
impact was held back by `dashSquares > 0 ? dashMs : 0`, and **four of the five shipped classes carry no
dash**, so a PAINTED round confirmed its hit in the same tick the muzzle lit. The bug was the ordinary
case, not an edge of it. The same zero reached the blood splash and the burning ground through
`arrivalMs`, which is why the two were reported together.

⚠ **A painted round *has* an arrival — it just was not being computed.** `stretchTo` scales the asset
across the whole shooter→aim line in one go, but the asset is not a static streak: it animates a head
travelling from one end of its own frame to the other, and the engine hands back a **different file per
distance band**, each animating that crossing over its own span. So the arrival is a property of the
band, exactly as the shelved volley's was — and it is read off the file rather than guessed.

**Decoded off the installed free tier**, not picked. Per frame, the rightmost lit column of the frame is
the head's position; the arrival is the first frame at which that leading edge stops advancing (98 % of
the clip's own maximum, which normalises away each file's different trailing padding). All ten files are
30 fps.

| Band | `bullet.01` (pistol · smg · shotgun) | `bullet.02` (rifle · heavy · slug) |
|---|---|---|
| 05ft | 100 ms *(16f, 533 ms clip)* | 267 ms *(28f, 933 ms)* |
| 15ft | 333 ms *(16f, 533 ms)* | 200 ms *(28f, 933 ms)* |
| 30ft | 467 ms *(19f, 633 ms)* | 367 ms *(28f, 933 ms)* |
| 60ft | 567 ms *(25f, 833 ms)* | 533 ms *(28f, 933 ms)* |
| 90ft | 733 ms *(29f, 967 ms)* | 700 ms *(28f, 933 ms)* |

⚠ **Two anomalies in the decode, recorded rather than smoothed.** `bullet.01`'s 05ft file opens with its
head already halfway across its own frame and never reaches the frame edge (max lead 0.83), so its
100 ms is "this shot is over before it starts" and not a crossing; and `bullet.02`'s 05ft reads *longer*
than its 15ft (267 vs 200) because the two files pad differently (max lead 1.00 vs 0.94). Both are short
shots inside the two nearest bands, and neither is worth a special case — but the inversion is not a
typing error.

**The band boundaries** (`TRACER_ARRIVAL_BANDS`) are the mirror of the engine's own picker for the
five-file families: 90ft ≥ 15 · 60ft ≥ 9 · 30ft ≥ 5 · 15ft ≥ 2 · 05ft ≥ 0 squares. The engine serves
the **nearest** band, so each boundary sits at the midpoint of two neighbours (3 / 6 / 12 / 18 squares
are 15 / 30 / 60 / 90 ft on a 5 ft grid). Asserted against `getFileForDistance` on the installed engine
rather than trusted — the same leg shape the shelved volley's mirror carries.

**One resolver, three shapes** (`arrivalSpecFor`), and it reports which one answered:

| `source` | When | Value |
|---|---|---|
| `volley` | a volley spec was handed in (shelved) | that band's baked `crossMs` |
| `dash` | the resolved row names a `dashMs` — the travelled shapes | `dashMs`, unbanded, the same at every range |
| `stretch` | everything else — the painted shapes | the band table above, keyed by the **tracer key** |

The table is keyed by the tracer key rather than by the class, which is what makes an overlay that
**replaces** the picture get the right answer with no branch: the `slug` row hands the shotgun a
`bullet.02`, and the slug is banded off the picture it was replaced with. A key the table does not carry
falls to `TRACER_ARRIVAL_FALLBACK_MS` (400).

⛔ **It is ONE derivation per payload.** The hit mark, the pellet arrival marks, the impact audio, the
burning ground and the tail floor all hang on this number; a second derivation anywhere is a way for the
mark and the sound on one shot to disagree about when the round got there. `fxWeaponFired` resolves it
once, before the loop, and threads it into every verb — exactly as it threads the load key. `fxShot`
derives its own only when called on its own (the keeper does, and a caller with no measured shot must
still get an arrival rather than the zero that was the defect).

**A miss is untouched.** A missed round draws no mark at all, so nothing waits for an arrival it never
has; the miss splay still sends each pellet to its own reach and lands wide or short exactly as the
divergence design intends.

### 4.3 The darkness gate

The muzzle light's **colour** is chosen from the viewed scene's darkness, read fresh per flash:

| Scene darkness | Colour |
|---|---|
| ≥ 0.25 | the loaded round's `flashColor` if it has one, else `#943400` |
| < 0.25 | **null** — core removes the coloration layer from the render entirely |

This is not an opacity. `hasColor` is set from `data.color !== null`, so a null colour takes the layer
out of the render (`layers.coloration.active === false`). The gate is inviolable and the ammo tint is
passed *through* it, never around it: below the threshold `flashColorFor()` has already returned null
before the ammo is consulted. The reason is measured — a coloured source moves **44.8%** of a lit
frame's pixels on this core, where the uncoloured one moves 0.2%.

### 4.4 The declared corridor — where a shot-pattern payload is pointed

**Aim, then declare, then bang** (user ruling 2026-08-11). A spread weapon fired from the sheet does not
open its modifiers window first: the fire control arms an aim preview, the shooter drags the corridor
against the map and confirms it with a click, and only that confirmed corridor opens the window. So by
the time the rail sees the payload, where the shot is pointed is a **statement by the shooter** rather
than an inference from whoever happened to be targeted.

The gesture lives in `module/combat/spread-placement.js` and draws nothing on this rail — it is one PIXI
corridor and a DOM readout on the aiming client, built from the same pure geometry (`rayPolygonShape`)
and the same pure band ladder (`lookups.js spreadBandSpec`) that the planted region uses, so the ghost
and the region are the same shape. It spends nothing: the magazine is decremented inside the base
system's own fire methods, which are two steps further down, so Esc cancels a shot that never happened.

**One wheel** (⏪⏪ 2026-08-16, §6 — the width wheel is retired). **Shift+wheel** is the **reach**
fine-tune, ±1 m a notch on top of the cursor's own distance, floored at `SPREAD_MIN_LENGTH_M` = 2 m; the
bias lives on the aim's own state object, so it does not outlive the gesture. A **plain** wheel is left
alone and reaches core's canvas zoom, as it does when nothing is being aimed. Band, width and banded
damage are all pure functions of the **reach**, which is why the reach is the only thing there is to
nudge. `SPREAD_MIN_WIDTH_M` = **1 m** survives as the floor on any width this flow draws or plants (the
book's own narrowest band — a zero-width corridor is a line nobody can stand in), and a load's own
printed `spreadWidth*` numbers still win over the band's defaults.

⭐ **THE BAND EDGES ARE THE FIRING WEAPON'S, NOT FIXED METRES** (2026-08-16, §6). `spreadBandSpec` now
takes the weapon's own Long range and measures the aim against fractions of it — Close·PB to
`max(1 m, range/4)`, Medium to `range/2`, Long to the full range and onward. The range rides the payload
as `spreadRangeM`, stamped at the seam from the same resolver the aim gesture reads
(`rangefinding.js getWeaponLongRange`), so the ghost, the plant and this rail's corridor sweep all
measure one aim point against one ladder.

What reaches this file is one field on the payload — `spreadAim` — carrying an **angle and two reaches**
rather than a point:

| Field | Read by | Meaning |
|---|---|---|
| `angleDeg` | rail + plant | the axis, in canvas degrees |
| `reachM` | **rail** | where the shooter clicked — what the rounds are drawn to |
| `lengthM` | **plant** | that plus the overshoot into the aimed-at figure's own square, so containment is unambiguous |
| `widthM` / `band` | plant + card | the corridor's width and its Core range band |

and one field beside it:

| Field | Read by | Meaning |
|---|---|---|
| `spreadRangeM` | rail + plant + preview | the firing weapon's own Long range — what the band edges are fractions of (Core p.99). Absent → the ladder's compat edges (6 m / 25 m), i.e. the corridor this module drew before the edges became per-weapon |

⭐ **AND THE CORRIDOR CAN MOVE — THE ROUNDS GO WITH IT** (⭐ 2026-08-13, the scatter-on-miss unit;
✅ **the seam gap it opened was closed the same day** — see below).
A declared corridor is still a shot that can miss: the plant reads the base system's own attack total
and DC off the payload (`attackTotal` / `toHitDC`), and on a **miss** it sends the pattern's true centre
to the grenade table (CP2020 p.108 — 1d10 direction, 1d10 metres) and rebuilds the corridor from the
unmoved muzzle to wherever the shell landed.

**The gap, and what it looked like.** The scatter was first rolled on the **active GM's** client inside
`_placeSpreadZone` — while this file's fan-out had already resolved its axis on the **firing** client and
started drawing. Two clients, two rolls, two answers: on every miss the rounds crossed one line while the
pattern was planted on another. Both readings were defensible in isolation (the rounds *did* leave the
muzzle on that heading) but they were visibly two different places on the table.

**The fix is one roll, at the seam, carried on the payload.**

| Where | What it does now |
|---|---|
| `module/seam-shim.js` (payload assembly, **firing** client) | asks `payloadScattersOnMiss` — a corridor was declared **and** the base ruled a miss — and if so rolls the two d10s **once**, stamping `spreadScatter: {dirFace, distFace}` |
| `module/combat/scatter-table.js` (**pure**, no imports) | owns `SCATTER_ROSE`, `scatterDriftM`, and `scatterLandedPoint` — the single site that turns two faces into a landed point, clamp included |
| `module/fx/effects.js` `declaredAimPointOf` | applies the carried faces through `scatterLandedPoint`, so the aim resolved once per payload **is** the landed centre |
| `module/combat/damage-hooks.js` `_placeSpreadZone` | **uses the carried faces, never re-rolls** |

⚠ **Results travel, not a seed.** The payload is relayed to the GM as JSON and there is no shared
generator across clients to re-run a seed against; two faces of data are the whole answer and they
survive the trip unchanged. ⏪ **The plant keeps a roll for payloads that carry no faces** — a client
still on an older build mid-update, a macro or keeper calling the plant directly, and the **fork**, where
the seam shim is dormant because the base emits the hook natively. Those shots scatter exactly as they
did before: correctly placed, merely un-followed by the rounds.

⚠ **The table lives in its own file because of an import edge, not for tidiness.** `damage-hooks`
imports `fx/effects`, so effects cannot import back; a second copy of the rose in the presentation rail
is precisely how the two sides would start disagreeing about which way a 3 goes — and here that
disagreement is the visible defect. `damage-hooks` re-exports the rose and the drift, so every existing
reader and every keeper keeps the name it already had.

⭐ **It is a description, not a position, and that is the point.** Every consumer rebuilds the corridor
off the shooter's figure **as it stands** (`declaredAimPointOf`), so a token nudged between the aim and
the roll still fires along the line that was drawn, out of the barrel it is actually holding. A stored
pair of world coordinates would have quietly disagreed with the muzzle.

The aim is resolved **once per payload** in the fan-out (`payloadAimPoint`) and threaded into every verb
— the turn, the burst ambience, the smoke, the burning ground, each round's `fxShot`, and the hit marks
issued for refused rounds. It was read four separate times from the same two tokens before, which was
harmless only while there was one possible answer. The fan-out now **reports** what it used (`aim`,
`aimSquares`, `aimDeclared`) for the same reason it reports its pacing: an axis that can only be checked
by looking at the canvas is an axis nothing can assert.

**The card arrives when the shot is over.** The chat card's button used to do two jobs — aiming *and*
resolving — and the gesture ruling took the aiming half to the front of the shot. What is left is the
**apply**, and it is still a press somebody takes (⏪ 2026-08-13; the earlier build ran it unattended, see
§6 and §8). So the plant waits for the rail to say the shot is over (`presentationSettled`, the same
signal the single-target apply window waits out) and then posts the **resolution card**
(`spread-resolution.hbs`) rather than resolving on the spot. On a client that did not draw the shot (a
player's shell relayed to the GM) that call takes its arithmetic route, which is the honest floor. This
is what retires review finding F4's late-window complaint for this flow: the reader is asked once, at
the end of the action rather than over the top of it, about a corridor still drawn on the canvas.

⏪ **A shell nobody aimed still gets the card, and gets it at once.** A payload with no `spreadAim` — a
macro, a keeper driving the roll directly — is planted on a corridor the module *guessed* from the target
axis, exactly as every shell was before this unit, and its card (`spread-confirm.hbs`) is posted
immediately: there is no presentation to wait out and the corridor itself is the thing being shown. Both
cards carry the same `.cp-confirm-spread-zone` control, so the two differ only in *what they ask* and
*when they arrive*, never in what resolves them.

---

## 5. Tune-knob index

Everything worth changing, and what it does. All in `module/fx/effects.js`.

| Knob | Ships as | Changes |
|---|---|---|
| `SPAN_ANCHOR_AT_MUZZLE` | **true** | where a PAINTED (stretched) round's span is planted — the token's forward edge (`muzzlePoint`) instead of its centre, so each cut's baked backwash falls inside the shooter's own square. Answers what the band floor structurally cannot: `bullet.01` carries 39 px of bright ink (luminance 107/255) behind the start anchor in **every** band, so there is no clean cut to fall back to. Arrival timing untouched; the travelled dash deliberately keeps the centre (its crossing time is derived from the aim distance). **Revert false** = the span returns to the token's centre, backwash included |
| `FX_CLASSES.shotgun.soundVolume` | **0.58** | the shell class's report level — the one per-class departure from `SHOT_VOLUME`. −27.5 % / **−2.8 dB**, on the 2026-08-19 ruling ("turn it down just a touch"). **Revert = delete the field**, which returns the class to `SHOT_VOLUME` (0.8) with nothing else moved |
| `SHOT_VOLUME` | 0.8 | the default report level for every class that names none of its own |
| `FX_CLASSES.thrown.detonationVolume` ⭐ | **0.85** | what a thrown warhead's boom plays at (`explosion-big.ogg`). Above the impact element's 0.55 and at or below the report, which is the ordering a listener expects. ⚠ unsigned by ear (§8) |
| `FX_CLASSES.rocket.detonationVolume` ⭐ | **0.9** | the launched warhead's boom — one notch over the thrown one, because the round is bigger. ⚠ unsigned by ear (§8) |
| `DETONATION_VOLUME` ⭐ | **0.85** | the default under both rows, for a delivery class that names none of its own |
| `FX_CLASSES.thrown.soundVolume` / `.rocket.soundVolume` ⭐ | **0.7 / 0.75** | the FIRE half of the two-part audio grammar — `grenade-pin.ogg` at the throw, `rocket-launch.ogg` at the launch. Under `SHOT_VOLUME` because neither is a gun report |
| `FX_CLASSES.thrown.impactSquares` / `.rocket.impactSquares` ⭐ | **2.0 / 2.4** | the drawn width of the detonation MARK. ⛔ deliberately NOT scaled to the resolved blast radius — the radius is drawn by the damage rail's own blast area on the same clock, and scaling the sprite to it would draw one fact twice. ⚠ unsigned look call (§8) |
| `TRACER_COLOR_ROCKET` ⭐ | `{hue 12, saturate 0.45, brightness 1.55}` | what warms the launched warhead off a black cannon-ball asset (this library ships no rocket-with-exhaust cut). ⭐ **APPLIED** — the ball is back on the row after the 2026-08-27 bolt rejection (§6), so this matrix is live again; the rejected trial asset was natively orange and carried `tracerColor: null`. ⚠ unsigned look call (§8) |
| `ROCKET_PROJECTILE` | `= ROCKET_PROJECTILE_BALL` → `{key: "jb2a.throwable.launch.cannon_ball.01.black", tracerColor: TRACER_COLOR_ROCKET}` | ⛔ **THE ONE KNOB for the launched warhead's picture.** Carries the key AND the tint together, so the two cannot drift. ⭐ **RULED 2026-08-27:** the `ROCKET_PROJECTILE_BOLT` trial (`jb2a.bolt.physical.orange`) was **rejected by the user** — *"very small and kind of still looks like a bullet"* — because a `stretchTo` draw takes its width from the asset's own frame and thin ink reads as a streak; growing it would be scale tricks on the wrong asset (§9 A3). The bolt row is left declared, one identifier away, the way this file leaves every superseded mechanism wired. Both arrival ladders stay in `TRACER_ARRIVAL_MS` so neither choice drops to the fallback. **Real rocket art is the standing §8 ask; with art this is one `.file()` swap** |
| `TRACER_NEAR_BAND_FLOOR` | **"15ft"** | the nearest distance band's DRAWN tracer file — the 05ft cut carries a decoded 114/136 px muzzle backwash behind its start anchor (the reported backward tail); the floor serves the clean 15ft cut there instead, arrival timing untouched. **Revert null** = the engine's own band pick, backwash included |
| `SEQ_PRESTART_COMP_MS` | **175** | the engine's measured pre-timer floor, subtracted from the arrival delay at the standalone arrival site (hit mark) so the picture lands on the audio instant. Measured 2026-08-17 (bare-sequence control, 171–181 ms over five reps); **revert 0** = arrival elements trail their audio by the floor again |
| `FX_DRAWN_ROUND_CAP` ⏪ | **`{}` — EMPTY** | the per-class budget on **drawn** rounds (the ear was never on it). **Emptied by ruling 2026-08-28** — *"Not playing the animation to stop the lag seems nonsensical"* — so every round draws again and the drop rule is the only remaining withholder. The mechanism is untouched and still exercised by its test seam. ⏪ **Restore = `{ shotgun: 4 }`**, the measured row it shipped with; full reasoning at §4.1b |
| `SHOT_CADENCE_MS` | 80 | default spacing between rounds |
| `MAX_FX_SHOTS` | 30 | per-payload fan-out cap |
| `FX_PRESENTATION_FEEDBACK` | **true** | whether the drop rule judges the **presentation** clock as well as its own schedule (§4.1b). **Revert false** = the pre-2026-08-26 build: the loop watches only when it reached each slot, and a client whose renderer is three slots behind drops nothing because its timers are fine |
| `FX_PRESENTATION_LAG_MARGIN_MS` | **60** | the measured spread of the engine's start-up floor under a real burst, added on top of `SEQ_PRESTART_COMP_MS` to make the grace. Raising it weakens the feedback smoothly; **revert 0** = the feedback judges anything past the bare idle floor as backlog |
| `FX_PRESENTATION_LAG_GRACE_MS` | **235** (derived) | `SEQ_PRESTART_COMP_MS + FX_PRESENTATION_LAG_MARGIN_MS`. Observed presentation lateness under this figure is the engine working normally and costs nothing. ⛔ Declared beside `SEQ_PRESTART_COMP_MS`, not beside the drop rule — a `const` reading a later `const` is a temporal-dead-zone throw at module load |
| `FX_PAYLOAD_PRELOAD_WAIT_MS` | **400** | how long a volley may wait for its OWN assets to warm before the first round (§4.1b). Once per key per session; a timeout proceeds into first-play decode, which is the pre-ruling behaviour. **Revert 0** = never wait |
| `FX_AUDIO_PHASE` | **false** ⛔ *shipped off — an open user call, §8* | whether the rail's AUDIO waits for the picture instead of the picture chasing the audio (§4.1c). **`true`** turns on the phase AND zeroes `fxArrivalCompMs` together — the only pairing the arithmetic permits. Built, measured and keeper-pinned in **both** states; off because the trade is a FEEL change (the report lands one engine-latency after the trigger) and the only rig that can measure it over-corrects. Seam `_setAudioPhase(on)` drives the other state for tests |
| `FX_AUDIO_PHASE_MAX_MS` | **400** | the ceiling on the phase, and it is a **responsiveness** bound rather than a rendering one — past it a gun feels unresponsive, which is worse than a visible trail. **Revert:** a large number lifts the bound |
| `FX_ENGINE_LATENCY_ALPHA` | **0.3** | how much one round-0 observation moves the running latency estimate. Deliberately slow: the figure is a property of the hardware, and a single volley's reading can be perturbed by anything else drawing in that instant. **Revert 1** = the last observation outright (jittery); **0** freezes the estimate at its seed |
| `SEQ_PRESTART_COMP_MS` *(as a seed)* | **175** | ⚠ since 2026-08-26 this is the **seed** for the per-client estimate, not the shipped answer — see §4.1c. It is still the literal compensation whenever `FX_AUDIO_PHASE` is false |
| `FX_DROP_LAG_FRACTION` | **0.5** | how late a round may be before it is dropped, as a share of its own slot (§4.1a). 0 drops nothing — anchoring alone, which measurably bunches. ⏪ the earlier flat figure was **150 ms**, which does not hold the separation guarantee at any cadence we ship |
| `MUZZLE_MODE` | `"cone"` | flash shape: `cone` / `omni` / `hybrid` |
| `MUZZLE_LIGHT.coneDegrees` | 270 | wedge width (a 90° notch behind the shooter) |
| `MUZZLE_LIGHT.luminosity` | 0.65 | flash strength — **raised from the reference's 0.5 on request** |
| `MUZZLE_LIGHT.referenceColor` | `#943400` | dark-regime colour (`#ffae42` is the earlier warm option) |
| `MUZZLE_LIGHT.darknessColorThreshold` | 0.25 | where the colour regime switches |
| `MUZZLE_LIGHT.brightSquares` / `dimSquares` | 12.5 / 12.5 | equal on purpose — attenuation does *all* the falloff |
| `MUZZLE_BURST_LIGHT.enabled` ⭐ | **true** — *ruled 2026-08-13* | one light **held** for a whole burst instead of one per round. **False restores the per-round strobe** with no other edit (§6) |
| `MUZZLE_BURST_LIGHT.minRounds` ⭐ | **2** | below this a discharge keeps the per-round envelope — a single shot is byte-for-byte what it always was |
| `MUZZLE_BURST_LIGHT.maxHoldMs` ⭐ | **8000** | leak bound on a held light, not a look call. The fan-out's own worst case is 30 rounds × the shell's 180 ms = 5.22 s |
| `MUZZLE_BURST_PULSE.enabled` ⭐ | **true** — *ruled 2026-08-14* | the strobe on the held light: it rests at the floor between rounds and pops to full as each round arrives (the pop is stamped by the re-point, so it tracks the loop's REAL cadence, not a metronome). **False restores the 2026-08-13 flat held glow** with no other edit (§6) |
| `MUZZLE_BURST_PULSE.floor` ⭐ | **0.35** | where the held light rests between pops — above zero on purpose, so the dip reads as a strobe rather than the room's lights failing |
| `MUZZLE_BURST_PULSE.popMs` ⭐ | **90** | how long one pop holds full — one envelope's length, so a pop and a lone shot's flash are the same event to the eye. At the rifle's 80 ms cadence consecutive pops overlap into a near-continuous blaze, which is the fast-cadence behaviour, not a defect |
| `MUZZLE_SPRITE.endMs` | 110 | lance trim — beyond this the clip's smoke-and-fire plume returns |
| `MUZZLE_SPRITE.edgeFraction` | 0.5 | how far along the aim the sprite is planted, as a fraction of token width |
| `FACING_AIM_SQUARES` | 3 | how far the synthesized aim point sits for an untargeted shot |
| `SELF_SHOT_SQUARES` | 0.25 | how short a shot counts as fired at oneself — under it, every span element is skipped and only the point elements play (§6, 2026-08-13) |
| `SPREAD_PREVIEW_FILL_ALPHA` ⭐ | **0.18** | how solid the aim ghost is while it is being dragged (`module/combat/spread-placement.js` — the one knob in this index that is not in `effects.js`, listed here because it is the shot's own look). Revert to `SPREAD_ZONE_LOOK.fillAlpha` (0.10) to make the dragged ghost identical to the planted one |
| `SPREAD_MIN_LENGTH_M` ⭐ | **2** | the shortest corridor an aim may confirm, in metres — mirrors the plant's own floor |
| `FX_CLASSES.shotgun.muzzleSquares` | **1.9** | the shell's lance width in grid units — between the rifle's 1.6 and the heavy's 2.1; measured 190 px on a 100 px grid |
| `FX_CLASSES.shotgun.muzzleMs` | **220** | the shell's lance dwell, the only row that names one; delivered as `muzzleRateFor("shotgun")` = 0.5 |
| ~~`COLUMN_SQUARES` / `COLUMN_TRIM_MS` / `COLUMN_DWELL_MS` / `columnRateFor()`~~ | ⏪ **deleted 2026-08-09** | the discharge column's four constants went with the mechanism (§6). A keeper leg asserts all four are `undefined` |
| `VOLLEY.enabled` | ⏪ **false** — *vetoed 2026-08-11* | the buckshot volley master switch, and the whole of the shelf. **True restores the trial**: the resolver answers a band spec again, the volley replaces the fan and the hit mark is suppressed once more. Nothing else is edited either way |
| `SHELL_CHOKE.enabled` ⭐⭐ | **true** — *ruled 2026-08-25* | the arrival choke's master switch: the drawn fan is clamped to an absolute arrival half-width instead of a fixed angle, so the group stops widening with range (§3.2c). **False restores the pre-choke build** with no other edit — `FX_CLASSES.shotgun.spreadRad` is still 0.07 either way |
| `SHELL_CHOKE.tokenFraction` ⭐ | **1.0** | what share of the aimed-at token's own drawn half-width the group may span. 1.0 = the outermost pellet lands ON the body and not past it. **This is the knob a "still too wide" report moves** — 0.7 pulls the group to 70 % of the body's half-width and nothing else changes |
| `SHELL_CHOKE.floorSquares` ⭐ | **0.15** | a floor on the cap, in squares, so the clamp cannot draw a LINE — six pellets in a group under 0.3 squares are drawn one behind another and at `dashSquares: 1.0` overlap outright. A guard, not a look: it can never widen anything, because the resolved cone is `min(classCone, capAngle)` |
| `PELLET_CHAOS.slotFraction` ⭐ | **0.9** | how far a pellet's angle may wander, as a share of **half its own slot** in the even ladder. At 0.9 a pellet almost reaches its neighbour's place; the result is clamped to the class's declared cone, so this can never widen a spread |
| `PELLET_CHAOS.reachFraction` ⭐ | **0.35** | how much nearer or further a pellet stops, as a share of the cone's own **lateral** half-spread. The depth half of the irregular cluster. ⚠ Raising it past ~0.5 walks a pellet of a HIT off a one-square token — measured, §6 |
| `PELLET_CHAOS.sizeFraction` ⭐ | ⏪ **0.15** (was **0.25**, tightened 2026-08-14) | per-pellet drawn-width variance about the row's `dashSquares`. Tightened with the dash restore so the smallest pellet (1.0 × 0.85 = 0.85 sq) stays clear of the 0.5 "reads as dirt" floor the old pairing grazed (0.7 × 0.75 = 0.53). Revert **0.25** |
| `PELLET_CHAOS.staggerMs` ⭐ | **45** | how late a pellet may leave, per pellet |
| `FX_CLASSES.shotgun.dashSquares` | ⏪⏪ **1.0** (was 0.7; re-reverted 2026-08-14) | the drawn width of one pellet — the LIVE table ruled the 0.7 shrink out (*"pellets are too small"*), so the original fan's own 1.0 is restored. Revert **0.7**; 0.5 remains the value rejected by eye as "a few pixels, reads as dirt on the screen" (§3.2b, §6) |
| `PELLET_ARRIVAL` ⭐ | ⏪⏪ `jb2a.explosion.01.orange`, **0.45 sq**, trimmed to **550 ms** (re-pointed 2026-08-14, ratified) | the small fire bloom at each pellet's landing point — the half of the volley trial the 2026-08-11 ruling kept, finally wearing the look it named. Decoded: blooms at 400 ms of a 1367 ms clip; the trim keeps the bloom and drops the smoulder. Revert is the **pair** `key: "jb2a.smoke.puff.ring.01.white", clipMs: 500` (the dust stand-in). The incendiary shell draws nothing here either way (`entry.groundFire` gate, §3.2b) |
| `TRACER_ARRIVAL_MS` ⭐ | bullet.01 100/333/467/567/733 · bullet.02 267/200/367/533/700, by band | **decoded off the installed files** — when a PAINTED round arrives. ⚠ not a tuning knob: re-measure if the asset changes |
| `TRACER_ARRIVAL_BANDS` ⭐ | 90ft ≥ 15 · 60ft ≥ 9 · 30ft ≥ 5 · 15ft ≥ 2 · 05ft ≥ 0 | the mirror of the engine's own band picker for the five-file bullet families — **do not tune, it must match `SequencerFileRangeFind`** |
| `TRACER_ARRIVAL_FALLBACK_MS` ⭐ | 400 | the arrival for a tracer family this file has not decoded |
| `HIT_MARK_MAX_PER_PAYLOAD` ⭐ | `MAX_FX_SHOTS` (30) | the bound on arrival marks per payload, refused rounds included. Deliberately the fan-out's own round cap: the mark is one transient sprite on the aimed square, and N of them is N confirmations of N landed rounds |
| `VOLLEY.key` | `volley_of_projectiles_Line.bullet.001.001.orangeyellow` | which picture the volley is (variant `001` is the 5-round fan) |
| `VOLLEY.crossMs` | 240 / 480 / 840 / 1200 by band | when the rounds ARRIVE — what the arrival marks and the burning ground are delayed by |
| `VOLLEY.tailMs` | 600 / 800 / 1200 / 1600 by band | when the element stops being worth waiting for — the tail term (§3.2b) |
| `VOLLEY.jitterDeg` | **5** | how far the aim may be rotated per discharge, about the shooter. Mean \|jitter\| measures 2.45° over 300 seeds |
| `VOLLEY.mirrorFlip` | `true` | mirror the sprite across its own long axis on ~half of discharges |
| `VOLLEY_BANDS` | 90ft ≥ 15 · 60ft ≥ 9 · 30ft ≥ 5 · 15ft ≥ 0 | the mirror of the engine's own band picker — **do not tune, it must match `SequencerFileRangeFind`** |
| `DASH_ARRIVAL_HOLD_MS` | 260 | how long a travelled pellet lives after arriving |
| `TRACER_CLIP_MS` | 933 | painted tracer's on-screen life (upper bound of the mapped families) |
| `TRACER_COLOR` | hue 18, sat −0.35, bright 1.15 | the class colour shift |
| `TRACER_COLOR_INCENDIARY` / `_BATON` | see §3.2 | the ammo colour shifts. ⏱ incendiary eased 2026-08-09, hue −20 → **−14**; ⏪ the revert value **−20** is recorded at the site, saturation and brightness unchanged |
| `TRACER_COLOR_HARDENED` | hue 8, sat −0.85, bright 1.45 | ⏪ **retired from use 2026-08-11** — the hardened rounds' flight tint; declared, on no shipped row. Restoring it is one field on each of two rows |
| `TRACER_COLOR_INERT` | hue 0, sat −0.55, bright 0.60 | ⏪ **retired from use** — the rejected darkening; declared, on no shipped row |
| `TRACER_COLOR_DART` | hue 0, sat **−0.90**, bright 1.15 | the dart language's grey — the most desaturated matrix on the rail, and above 1 in brightness on purpose (§3.2) |
| `BATON_ROUND` | `throwable.launch.cannon_ball.01.black`, 2.4 sq frame, 240 ms crossing | the whole less-lethal representation, in one block |
| `IMPACT_FIRE` / `IMPACT_CRACK` / `IMPACT_DUST` | keys + measured clip lengths | the promoted impacts |
| `AMMO_FX_RECOLOR_FIELDS` / `AMMO_FX_REPLACE_FIELDS` | colour pair / asset pair | which overlay fields may only repaint an element the class already declares |
| `GROUND_FIRE.key` | `flames.orange.03.1x1` | **which picture the fire is** — the whole of the rejected/shipped decision |
| `GROUND_FIRE.squares` | 0.9 | one flame's drawn width in grid units (0.5 reads as a spark, 1.6 as a bonfire) |
| `GROUND_FIRE.lifetimeMs` | ⏱ **25000** (was **45000**) | how long a flame burns — the "stayed burning" call, still met at 25 s. Trimmed 2026-08-13 (§6); ⚠ the number is the build lane's proposal, re-tune by eye |
| `GROUND_FIRE.fadeOutMs` | 2500 | the burn-**down** at the very end (10 % of the trimmed life; the rejected build spent 28 % fading) |
| `GROUND_FIRE.scatterSquares` | 0.8 | radius of the landing scatter when the class gives no per-round geometry |
| `GROUND_FIRE.maxPerPayload` | 4 | the most flames one payload may place |
| `GROUND_FIRE.maxPerPattern` | 5 | the most flames one confirmed shot pattern may scatter |
| `GROUND_FIRE.maxLive` | ⏱ **12** (was **24**) | the most flames alive on a scene at once — oldest evicted first. Trimmed 2026-08-13 (§6); ⚠ the number is the build lane's proposal, re-tune by eye |
| ~~`shotgunSpreadEnabled`~~ (⏪ retired 2026-08-29, settings-trim) | always on | `shotgunPatternEnabled()` now hard-returns true (loading a spread-configured round is the consent); `spreadFlowModeOf` (§1.1a) unchanged as the one flow-ownership site |
| `MUZZLE_SMOKE.*` | see the block | one puff's size, phase, drift and cap |
| `MUZZLE_MOTES.*` | see the block | speck geometry, all off the reference frame |
| `PRESENTATION_CAP_MS` | 8000 | hard ceiling on how long the damage window may be held |
| `APPLY_LEAD_MS` | 150 | how far ahead of the engine's report the window may open |
| `SETTLE_CONFIRM_MS` | 60 | how long "all ended" must hold before it is believed |
| `FACE_TARGET.durationMs` / `minDegrees` | 220 / 5 | the turn sweep and its dead zone |
| `HIT_SOUND_VOLUME` ⭐ | **0.55** | interface level for a landed round's impact, before the per-asset gain and the index wobble. Set against the reports: 6.4 dB under a pistol's peak at `SHOT_VOLUME` 0.8 |
| `HIT_SOUND.<kind>.gain` ⭐ | flesh **1.0** / structure **1.1677** | peak-matches the two impact clips to each other (0.8677 / 0.7431, measured off the shipped `.ogg`s). Raise the structure figure to let a vehicle hit sit above a body hit |
| `HIT_SOUND_MAX_PER_PAYLOAD` ⭐ | **4** | how many impacts one payload may sound. ⏪ was imported from the hit spray's cap; that element was removed 2026-08-28 and the number stayed |
| `HIT_SOUND_VARIANCE` ⭐ | `[1, 0.9, 0.96, 0.86]` | the per-round level wobble, by round index — the only variation this host's audio layer can deliver uniformly |
| `HIT_SOUND_BURST_WINDOW_MS` ⭐ | **700** | how long the rolling tally an UN-indexed caller draws on stays open. Past the cap inside one window a play is refused (`skipped: "burst"`); quiet reopens it. The fan-out supplies its own index and is exempt |

Test/capture seams (**nothing ships with one armed**): `_setFlashLevels`, `_setDashMs`,
`_setSpriteRate`, `_setDbProbe`, `_setSoundManifest`, `_setDropLagMs`, `_setHitSoundSink`,
`_setStatusFxRate` (`module/fx/status-fx.js`).

**The condition overlays' knobs** ⭐ *new 2026-08-12* — `module/fx/status-fx.js`, and the whole feature
is the table, so a sixth condition is a row rather than a change:

| Knob | Ships as | Changes |
|---|---|---|
| `STATUS_FX_ROWS[].key` | see §2a.2 | which clip a condition wears. Every key is guarded by `fxDbEntryExists`, so a tier without it skips silently |
| `STATUS_FX_ROWS[].placement` | `ring` / `body` / `badge` / `ground` | where the mark sits, and therefore which sizing rule it takes. `ring` (the 2026-08-12 standard) is centred and concentric; moving the `dead` row to `badge` lifts it above the lighting |
| `STATUS_FX_ROWS[].colour` | acid: hue **−120**, sat **+0.15** · poison: hue **+130**, sat **+0.1** | the two ring recolours (molten orange → acid green; smoke blue-purple → fume green). Deleting the field restores the asset's own colour |
| `STATUS_FX_ROWS[].scale` / `.opacity` | burning 1.18/0.85 · poison 1.0/0.85 · acid 1.05/0.8 · stunned 1.25/0.9 · dead 1.25/0.55 | ring scales are the decode's ink-fraction compensation (frame ÷ ink), measured not chosen; the opacities are build-lane picks |
| `STATUS_FX.badgeSquares` | **0.55** | a badge's drawn frame in grid units (the marker clips carry ink across ~0.7 of it) |
| `STATUS_FX.badgeRise` / `.badgeSpacing` | **0.30** / **0.42** | how far above the figure's own top edge badges sit, and how far apart |
| `STATUS_FX.bodySpread` | **0.22** | how far two body treatments are pushed apart, as a fraction of the figure's width |
| `STATUS_FX.lifetimeMs` | **600000** | how long one issue of an overlay runs before it is re-issued. Not the condition's lifetime |
| `STATUS_FX.maxLive` | **60** | how many overlays may be alive on a scene at once; oldest out, through the engine's manager |
| `STATUS_FX.fadeInMs` / `.fadeOutMs` | 300 / 400 | how a mark arrives and leaves |
| `CANVAS_SWEEP_FALLBACK_MS` ⭐ | **3000** | how long the demoted `canvasReady` fallback waits for the engine's own `sequencerEffectManagerReady` signal before sweeping anyway (2026-08-15, the wipe race — §2a.4, §6). It only ever fires on a host where that signal never comes, where there is also no wipe to race, so generosity costs nothing |
| `combatFxEnabled` (world setting) | default `true` | **shared with the shot rail** — the overlays ride the same master switch, read per event, and a switch-off sweeps what is already drawn |
| `STATUS_FX_REISSUE.rapidWindowMs` ⭐ *new 2026-08-18* | **15000** (revert n/a — the window only classifies) | how young an unintended end must be to count as RAPID rather than aged-out. 40× under the 600 s lifetime; generously above the engine's ~140 ms registration blindness and the 3 s canvas-fallback race |
| `STATUS_FX_REISSUE.rapidLimit` ⭐ | **3** (revert `Infinity` = pre-guard behavior) | how many rapid ends of one name the end-reconciler answers with a redraw before pausing. Two tolerates a documented double-draw race pair; the third is mechanical failure |
| `STATUS_FX_REISSUE.cooldownMs` ⭐ | **300000** (revert `0` = no pause) | how long the ended-hook's redraw stays paused for a tripped name. Gates ONLY the ended-hook echo — condition mutations and sweeps still redraw through the sync path, so a recovered engine heals at the next real event |

**The shot pattern's knobs**, which are not in `effects.js` because the pattern is not a sprite:

| Knob | Ships as | Changes | Where |
|---|---|---|---|
| `SPREAD_ZONE_LOOK.*` | see §3.2a | the whole ghost treatment | `module/combat/spread-zone-look.js` |
| `SPREAD_ZONE_TTL_MS` | 60000 | how long an **unconfirmed** pattern lives outside an encounter | `module/combat/damage-hooks.js` |
| `SPREAD_ZONE_SWEEP_MS` | 15000 | how often the out-of-combat sweep looks | `module/combat/damage-hooks.js` |
| the band table | 1 m / 2 m / 3 m, 4d6/3d6/2d6 | width and damage by Close·PB / Medium / Long (**Core p.109**), overridden per ammo item. The band EDGES are not metres but fractions of the firing weapon's own Range (p.99): Close·PB out to `max(1 m, range/4)`, Medium to `range/2`, Long to the full range and — an interpretation, since the table prints no Extreme row — onward past it | `lookups.js spreadBandSpec`, planted by `_placeSpreadZone` |

**The arrival sequence's knobs** — all in one frozen block, `TRAUMA_TEAM` in
`module/fx/trauma-team.js`, except the last row. Every one is a single constant.

| Knob | Ships as | Changes |
|---|---|---|
| `zoneWidthSquares` / `zoneLengthSquares` | 4 / 6 | the marked rectangle, in grid squares |
| `zoneInkFraction` | **0.893** | measured; the plate is drawn to `size / this` so its border reaches the corner marks. **Revert = 1** |
| `downdraftInkFraction` | 0.603 | same correction for the dust loop |
| `cornerSquares` | 0.9 | each caution mark's drawn frame |
| `airframeWidthSquares` / `airframeLengthSquares` / `airframeCornerSquares` | 2.4 / 4.6 / 0.8 | the hull's planform |
| `airframeFill` / `airframeFillAlpha` / `airframeLine` | `0x0a0d12` / 0.72 / `0x37e0c0` | how heavy and how lit the hull reads |
| `entryRiseSquares` / `entryScale` | 8 / 0.55 | how far off frame it starts, and how small it is while high |
| `descentAtMs` / `descentMs` | 900 / 2600 | when it enters and how long it takes to come down |
| `bobSquares` / `bobMs` | 0.16 / 2400 | station-keeping sway. **0 stops it dead** |
| `pulseCount` / `pulseFirstAtMs` / `pulseGapMs` | 4 / 3700 / **1200** | the rings. The gap is set against their own 2 750 ms clip |
| `pulseSquares` | 7.2 | ring frame, sized so its ink clears the rectangle |
| `figureCount` / `unloadAtMs` / `unloadGapMs` | 5 / 5600 / 700 | the file of figures. **The count and the one-after-another are rulings** |
| `figureStepSquares` / `figureWalkSquares` / `figureWalkGrowthSquares` / `figureRowSquares` | 0.9 / 0.6 / 0 / 1 | the rank: column spacing, distance from the near edge, per-column walk (⏪ 2026-09-19: was 1.1 / 0.18 — "straighter and closer"), and the gap between ranks of five |
| `downdraft*` / `dust*` | see the block | the air under it |
| `ascentMs` | 2200 | the departure |
| `lifetimeMs` / `maxLive` | 600000 / 40 | the leak bound and the scene cap |
| `TRAUMA_TEAM_SOUND.descent` / `.volume` | `fx-scifi-whoosh` / 0.5 | the one shipped cue. **`null` ships it silent** |
| `LANDING_GHOST.*` | amber, alpha 0.12 | the placement ghost — `module/fx/trauma-team-tool.js` |
| the crew's seat count | **none** (⏪ was `figureCount`) | ⏪ *2026-09-19, user-ruled "unlimited placements"* — `clampCrewCount` floors at 1 and has no ceiling; the marks stay 5 and seat six onward continues the line (`seatSchedule`), every corner clamped inside the scene. **Revert** = `Math.min(TRAUMA_TEAM.figureCount, …)` in `clampCrewCount`. ⏪ *2026-08-28 (superseded):* the clamp read `figureCount`, because **the marks are the seats**. Moving the figure count moves the ceiling with it |
| the aircraft image fit | `airframeWidthSquares` (**4.6**) = the picture's longer side | ⭐ *2026-09-19* — `fitImageSquares`; proportions kept. No rotation knob yet: the image is drawn as it is (a nose-up token stays nose-up). **Revert to the shape** = clear the portrait in the window. |
| the crew's default count | ⏪ retired — rows start empty | ⏪ *2026-09-19*: the window opens with the crew toggle OFF and no rows; a dropped actor arrives at count 1. *(2026-08-28 pick, superseded:* the single row pre-filled `figureCount` and the referee dialled down.) **Revert = 1** (one line in `promptTraumaTeamCrew`'s template context) |

### The movement echo trail — `AFTERIMAGE` in `module/fx/afterimage.js` ⭐ *new 2026-08-28*

| Knob | Ships as | Changes |
|---|---|---|
| `ghostCap` | **13** | the reference count, kept only as the hue ramp's wrap period for a caller with no trail total (the ramp normally SPANS the whole trail). ⛔ NOT a live cap and NOT a plant bound — the settle-then-unzip model (§6, 2026-08-28) has neither |
| `ghostCadenceMs` | **200** | the time gate. **Measured** — and video-confirmed: the showcase's ~3.5 squares/s drag was spacing-bound, one copy per square |
| `ghostSpacingSquares` | **1** | the distance gate — one copy per grid square, edges touching. **Measured**, video-confirmed (slot centres ~87 px on an ~87 px grid) |
| `requireBothGates` | **true** | whether a plant needs BOTH gates or only the spacing. **Revert false** = distance alone, which carpets the floor on a slow crawl |
| `ghostOpacity` | **1** | full opacity. **Measured** — the reference's copies are not faint |
| `settleDelayMs` | **200** | the beat between the figure settling and the first copy's fade. **Video-measured** (settle ~52.9 s, first fade ~53.12 s) |
| `unzipStaggerMs` | **20** | the unzip wave's speed — one copy's fade begins this long after the previous copy's, front of the trail to the back. **Video-measured** (slots 0→5 begin 53.117/53.150/53.167/53.183/53.200/53.217; a 13-copy trail is clean ~450 ms after the wave starts) |
| `ghostTeardownMinMs` / `ghostTeardownMaxMs` | **150 / 200** | each copy's own fade during the unzip, lerped front-to-back. **Video-measured** (~150-200 ms per copy; the old frame study's 250/400 was this same phenomenon timed coarsely) |
| `ghostFadeInMs` | **0** | build-lane: a copy appears at once. Anything above 0 makes the newest copy the faintest, which inverts the reference |
| `ghostGreyscale` | **1/3** | the equal-weight greyscale applied before the colour. ⛔ **1/3 and not 1** — PIXI's `greyscale` SUMS the channels. ⏪ **Revert `null`** drops the op entirely, leaving a plain multiply of the token's own colours by the ramp colour: murkier, more literally "the token art", far weaker hue read |
| `AFTERIMAGE_HUES` | 6 entries, `0x80FF00` → `0xFF00CC` | the ramp's ANCHORS. ⏪ **Continuous since 2026-08-28-4** (§6): `ghostHueFor` blends BETWEEN the six stops at a constant rate in hue angle — the discrete two-per-colour banding is retired. Each row is still one hex; the walk passes through every one |
| `gradeRedScale` / `gradeGreenScale` / `gradeBlueScale` | **0.58 / 1.00 / 0.77** | the scene pass. **Measured** (R −42%, B −23%, G held) |
| `gradeRampMs` | **1200** | ⏪ user ruling 2026-08-28-4: the measured 1600 read slow in play — shortened, deliberately less than a halving. ⏪ Revert **1600** (video-measured, ratios ramp 49.1→50.7 s) |
| `gradeHoldMs` | **2400** | kept for the pure fixed-hold (burst) ladder the keeper pins and a macro may ask for (`startSceneGrade({sustained:false})`); the shipped movement-tied pass holds by state, not by this number |
| `gradeReleaseMs` | **600** | ⏪ user ruling 2026-08-28-4: at the video-measured 800 the let-go trailed the unzip by a touch. ⏪ Revert **800** (video-measured: ratios depart ~53.3 s, neutral ~54.0); the ramp-mirrored pick before that was 1600 |
| `gradeReleaseAtMsFor(plan)` | settle + beat + copies × stagger | when the movement's pass lets go, from the movement's start — predicted 53.36 s vs the observed ~53.3 on the reference move. Not a knob; the three terms above are |
| `maxLive` | **160** | safety-only under settle-then-unzip (the reference shows NO live cap — the whole trail stands until the settle): equal to the plant rail so eviction can only fire on a pathological pile-up. §G's cap+eviction machinery stays wired for exactly that |
| `plantSafetyCap` | **160** | the only bound on one movement's plant list — a safety rail on queued timers, **not a look number**. The visible trail is bounded by the unzip itself |
| `_setAfterimageTimeScale(s)` | seam, `null` | the capture seam — compresses the plant ladder and the pass. Armed by nothing that ships |
| quiet drag ruler | prototype patch, no knob | ⭐ 2026-08-28-4 (user-ordered): core TokenRuler's `_getGridHighlightStyle` is wrapped on the PROTOTYPE (a class swap at ready misses already-drawn tokens' instances) and answers the engine's own `{alpha: 0}` hide idiom for a mover whose trail gates are armed (`movementHighlightSuppressedFor` = FX switch + armed boost) — the blue grid fill was obscuring the trail. Segment line + distance labels untouched. Revert = delete `registerQuietMovementHighlight` and its call |

---

## 6. Rulings log

Dated decisions, mined from the supersession chains in the code. Values and *why*, never change
history. ⏪ marks a decision that reversed an earlier one.

⏪ **2026-08-28-4 — THE GRADE QUICKENS AND THE GHOST RAMP GOES CONTINUOUS** (post-sign-off retune,
user-ruled after watching the shipped pass in play; look re-signed *"Sandevistan is working
beautifully"*). Three rulings in one sitting: **(1)** `gradeRampMs` 1600 → **1200** — the
video-measured ramp read slow at the table; the user asked for shorter "but maybe not as drastically"
as the halving on offer. **(2)** `gradeReleaseMs` 800 → **600** — the measured let-go trailed the
unzip by a touch; the colour now drains *with* the last ghosts. **(3)** the ghost hue ramp is
**CONTINUOUS**: the discrete two-to-three-ghosts-per-band walk put blue (which reads purple) at band
4 of 6 — a hard jump at the trail's halfway point — and the user's read of the reference killed the
banding's justification: *"you can see it gradually shift from green to blue to purple."* The six
named stops stay as anchors; `ghostHueFor` now blends between them at a constant rate in **hue
angle** (uniform-in-stop-index would still sprint the 78° lime→teal span and crawl the 22° teal→cyan
one). Video-measured values kept as reverts at each site.

⭐ **2026-08-28-4 — THE DRAG RULER GOES QUIET UNDER A TRAIL.** User-ordered on the same day: core's
blue grid-highlight fill (the token drag ruler) partially obscured the afterimage trail. The ruler's
own style method already returns `{alpha: 0}` to hide squares, so the patch is the engine's idiom
applied at the engine's seam — prototype-wrapped so tokens drawn before ready are reached — and it
answers quiet exactly when the mover's trail gates are armed, on every viewer's client. The distance
labels and segment line stay (the readout is information; the fill was the obscurer).

⭐ **2026-08-28-4 — MANY MOVERS SHARE ONE PASS.** Flushed out by the user asking what two Sandevistan
users moving at once — then slightly apart — would do to the tint. Depth was already safe (one
module-level record, one filter, held-guarded start: tint saturates, never stacks), but the release
timer was last-writer-wins and a trail landing mid-drain restarted the pass from neutral. Ruled into
the pre-ship batch: **(1)** the release schedule is **latest-wins by absolute due time** — the pass
lets go when the LAST trail runs out, so a short second hop can no longer pull the green out from
under a longer sprint (this also makes one token's chained moves strictly correct instead of
incidentally so); **(2)** a trail landing inside the drain **re-grips** the pass at its current
strength (`regripSceneGrade`, the mirror of the release's ease-from-progress) — no snap to neutral;
**(3)** a detached pass clears its pending schedule so a stale due time cannot out-vote the next
pass's first trail. Keeper: latest-wins held between the two schedules (relA 7547 vs relB 1133 under
the capture seam) and the regrip resumed at exactly the drained strength (0.539 → 0.539), 191/191.

⏪ **2026-08-28 — THE DRAWN-ROUND CAP IS EMPTIED; THE AUDIO PHASE CARRIES THE LOAD ALONE.** Field report
at the release gate: an automatic buckshot volley drew nothing but impact marks for roughly the first
three or four of ten rounds. Diagnosis: `FX_DRAWN_ROUND_CAP.shotgun: 4` — the design withholds the
**middle** rounds and the viewer perceived the **first**, most likely create-latency clustering; moot
either way, because the ruling settles it. User, verbatim: ***"Not playing the animation to stop the lag
seems nonsensical."*** ⇒ the table is **emptied**: every round draws, and the drop rule (`roundDropped`,
a fraction of the cadence, load-measured) is the only remaining withholder, biting only under real
renderer distress.

**The supersession, stated plainly.** The cap (ruled 2026-08-27, walk-findings ⑥) was the emergency
fallback from the era when pictures trailed their reports by seconds. The **real** fix is §4.1a's
per-client self-measured `FX_AUDIO_PHASE`, which shipped and measured **zero** trailing rounds; the cap
was belt-and-braces on top of it, and it cost visible animation. So the audio phase now carries this load
alone, which is what it was built to do. The mechanism stays wired and the seam stays exercised —
⏪ **restore is `{ shotgun: 4 }`**, one row, reasoning preserved at §4.1b and in the source comment.
Signed off the same day (*"The shotgun animations are now acceptable"*), which also closed the standing
"cap-of-4 feel" verification item — by **removal** rather than by tuning. §j-3 re-valued to the uncapped
contract, with a source leg pinning the empty table so a silent re-cap reddens.

🐞 **2026-08-28 — THE RECONCILER'S CENSUS WAS INCOMPLETE, AND IT DREW THREE AIRFRAMES.** Caught by the
arrival suite's own re-issue leg on a certification run (`got 3 want 1`). Mechanism:
`redrawTraumaTeam` decided what was missing by asking the **engine** what was alive, and a part that has
been *queued* is invisible to that question until the engine's own create resolves — measured on this rig
at **269-460 ms**. A canvas rebuild produces two reconciling events inside that window as a matter of
course (an `endedSequencerEffect` re-issue landing beside the `sequencerReady` sweep), so both saw the
airframe as absent and both drew it. The census was honest; the **question** was half of one.
Fix: `_inFlight`, a Set of part names added when a section is played and removed in its `finally` — the
name-carrying sibling of the `_pending` counter, which could only ever serve the cap. `redrawTraumaTeam`
now treats alive-**or**-in-flight as present, so the reconciler is idempotent at any speed instead of only
when it is slow. Keeper: the pairing is now driven **deliberately** (three passes inside one create
window) rather than waited for — at most one may draw, exactly one may stand, and the in-flight set is
asserted non-empty during the window. ⏪ Revert = drop the `_inFlight` half of the `drawn` set.

⭐ **2026-08-28 — THE ARRIVAL MAY NOW CARRY A CREW, AND THE CREW IS THE WORLD'S.** User, on the
usability design put to them: *"agreed. build it."* At call time the referee may name **any world actor**
and a count; the unload beats then write that many token documents at the marks (`crewSpawnPlan`,
clamped `1 … figureCount` — *the marks are the seats*). Four things this ruling fixes in place:
**① no stat block ships** — the picker offers `game.actors` and nothing else, which is the content-policy
line, not a convenience; **② the default is none**, so an untouched confirm is the pure cinematic that
shipped and the keeper's census leg pins it; **③ the write is the calling client's alone** — the crew
never rides the socket announcement, whose payload is unchanged (`type, id, x, y, sceneId`), so the
presentation stays per-client and N clients cannot write N crews; **④ the actor's own prototype decides
everything else** (`getTokenDocument` — art, footprint, link state), so this rail keeps no opinion of its
own. This closes the §8 open item that read "five figures a table can move is a document-creating feature
and belongs elsewhere": it belongs here after all, because the only thing that made it not belong was the
content question, and *the referee supplies the actor* answers it. Keeper: **69 → 113 legs** — `+24`
value legs in §8/§9 plus `+20` real-gesture legs in §9b (the dialog is rendered, both controls set
through real DOM events, both buttons pressed, all three acts driven in sequence).

⏪⏪ **2026-08-28 — THE HIT SPRAY IS REMOVED ENTIRELY, ELEMENT AND OPTION BOTH.** User, verbatim:
*"Remove the note on blood splatter, and additionally remove the option. In addition we'll remove the
splatter itself in this release and focus on adding it for the next one. It never looked right. When it
does come out, it will just be added into the stack with no option."* So three separate things went, in
one pass: the **element** (spec block, draw verb, per-payload gates, per-round issue in the fan-out loop,
the `blood` field on the fan-out's result, both preload-manifest entries), the **world setting**
(`goreEnabled` — its registration, its reader, its settings-section row and its two `en.json` strings),
and the **release-notes bullet**. Deleted, not disabled, on the same principle the incendiary ground mark
was retired under: a mechanism that is always inert is a mechanism a later reader has to disprove. Two
things deliberately survive it — `bearsStructuralSdp`, because the impact AUDIO asks the same predicate
for which clip a landed round takes, and `HIT_SOUND_MAX_PER_PAYLOAD`, which used to be **imported** from
the element's own cap and is now stated in its own right at the same value (**4**).

⭐ **THE RETURN IS ALREADY RULED: no option.** When it comes back it comes back as part of the arrival
composition, gated by nothing but the rail itself — so there is no setting to keep registered for it, now
or later. A world that has the retired key stored keeps a value nothing reads; core leaves such orphans
alone and so does this module (no migration; the read path is simply gone).

⭐ **THE FULL REBUILD RECORD — every value, so a restore is a transcription and not a re-derivation:**

| What | Value | Why it was that |
|---|---|---|
| asset key | `jb2a.liquid.splash_side02.red` | the free tier ships no family *named* for it, but `jb2a.liquid.*` ships red variants; decoded off the installed file it is R91 G1 B1 at 113 ms, R95 G1 B2 at 283 ms, R157 G3 B4 at 453 ms — a deep near-black red with the other two channels at zero, so a ColorMatrix over it would repaint red with red. ⏪ the radial `splash02.red` is the superseded pick and is still on the tier |
| drawn frame | **1.5 squares** | it is the FRAME, not the ink: the ink reaches 0.50 of the frame at 170 ms and peaks at 0.87 at 510 ms, so it opened at ~0.75 sq and peaked a little over 1 sq — the size of the body it sat on |
| trim | **900 ms** of a **1033 ms** file | chosen where the CONTENT ends: coverage falls from 17.1 % of the frame at 283 ms to 0.07 % at 680 ms, peak alpha 5/255 by 963 ms |
| per-payload cap | **4** | measured, not picked: the clip lives 900 ms and hits are the leading rounds, so at the 80 ms cadence ten hits put ten inside one clip's life — a fountain. Four are still four distinguishable arrivals, each still on screen when the next lands |
| issue policy | one per **landing round**, `per-round-capped` | ⏪ supersedes the original once-per-payload rule (user, 2026-08-09, on the MPK-9 burst: a ten-round burst marked its target exactly as hard as a single shot) |
| refused rounds | **included** | ⏪ 2026-08-11 reversal: the drop rule owns the TRACER budget only, so a round the pacing rule refused still got its arrival elements, with the lateness subtracted |
| direction | `rotateTowards` a point **one grid unit beyond the target** on the shooter→target ray | user, 2026-08-09, verbatim: *"It's angled. The blood pushes out in a direction. It should move in the same direction as the bullet that strikes the target."* The side cut's ink traverses its own frame 0.29 → 0.65, so pointing that travel past the body makes it leave on the far side. No shooter ⇒ random rotation, because a wrong direction is a worse lie than none |
| routing | **above** the lighting | the one departure from the rail's own routing rule. It is not a light source, so the rule put it below — and measured on the dark range at darkness 1.0 that is not a dimmer effect, it is no effect (captures 58a vs 58d). The trade was accepted only because the element lived under a second |
| settle | **excluded**, by construction | never given a settle tag and no term in `presentationTailMs`, so the damage window never waited on it |
| gates | world setting · ≥ 1 round landed · a TARGET TOKEN (not an aim point) · target not structure (`bearsStructuralSdp`) · not a wall-clipped shot (2026-08-26) · not a delivered warhead (2026-08-27) | the last two are the later additions: a round stopped at a wall reached masonry, and a lobbed object arrives at a PLACE — what it does to the bodies there is the blast's business |
| the switch | `goreEnabled`, world-scoped, config-visible, default **false**, fail-closed reader | it was the one thing the rail drew that a table might find objectionable rather than merely noisy, so it was a GM decision for the whole table rather than a per-player preference |


**2026-08-28 — THE MOVEMENT ECHO TRAIL IS BUILT CLEAN-ROOM FROM THE FRAME STUDY (ledger #23bv).** The
user's order was "build it using the reference". No macro was ever sourced for it (the reference's own
was Discord-only and recon-confirmed absent), and its historical dependency list — Foundry v11, FXMaster,
the JB2A Patreon tier, socketlib — is four things this module must not need. So the element was built
from the 60 fps frame-measured spec alone, which is also the clean-room answer: **zero new dependencies,
zero JB2A keys** (the copies are the figure's own texture; the pass is an engine filter).

**2026-08-28 — THE ACTIVATION MECHANISM IS READ, NEVER MIRRORED.** The trail's gate asks
`isActivatedInitiativeBoost` (`mech/speedware.js`) and then reads the base system's own `EffectActive`.
No parallel flag, no second clock — so the printed five turns need no handling here at all: when
`mech/consumable.js`'s tick flips the implant off, the next movement reads false. Asserted by driving
the tick's own off-flip (`{cp2020TimerExpiry: true}`) and getting `skipped: "unarmed"`.

**2026-08-28 — NO NEW SOCKET PATH, AND THAT IS A FINDING.** Both triggers are already broadcast by the
core — `moveToken` fires on every connected client, and an item update reaches every `updateItem` — so
every client arms itself and draws its own copy. The engine's own per-sprite push is switched off
(`.locally()`), the third instance of that class on this rail after status-fx (2026-08-13) and the
extraction arrival (2026-08-16). The existing score relay was **considered and not needed**.

**2026-08-28 — ⚠⚠ THE PIXI CHAINED-MULTIPLY ALIAS, MEASURED AT LAST.** The lesson was on record as a
warning; it is now a number. PIXI's `_loadMatrix` calls `_multiply(newMatrix, this.uniforms.m, matrix)`
with `newMatrix === matrix` — **output and second operand are the same array** — so terms written early
corrupt columns read late. Held against the live engine: composing `{greyscale, tint}` returns three
DIFFERENT rows (`[0.16732, 0.33333, 0]`, `[0.05577, 0.44444, 0]`, `[0.07436, 0.25926, 0]`) where honest
algebra demands three identical ones, and painting through it gives **59.8°** on a grey pixel and
**41.1°** on a warm one against a requested **90°**. **The alias cancels exactly when the left operand
is diagonal**, so the shipped order `{tint, greyscale}` is immune — proved by holding the engine's answer
against a non-aliasing multiply computed in the spec. The module carries an emulator of the engine's
arithmetic *including the alias*, and the keeper fails if PIXI, Sequencer or Foundry moves under it.
⛔ The general rule this leaves: **on this rail a multi-op ColorMatrix is only safe when every op but
the last-applied is diagonal.** Anything else must be measured against the live filter before it ships.

**2026-08-28 — THE RAMP IS A DUOTONE, NOT A HUE ROTATION, AND THE MEASUREMENT IS WHY.** A hue rotation
turns the RGB cube about its neutral axis: it moves chroma that is there and creates none. Measured on
the live filter — a mid-grey pixel through `hue(90) + saturate(1)` comes back `(0.5, 0.5, 0.5)`,
**unchanged**. A ramp built as "rotate the art to lime" therefore draws nothing on a desaturated
portrait and something different on every other one. Greyscale-then-tint makes the output hue a property
of the ramp: three unlike source pixels through each of the twelve slots give one hue each, on target to
within 0.2°.

**2026-08-28 — BOTH MOVEMENT GATES ARE REQUIRED, and the arithmetic names which binds.** The frame study
gives two numbers for one thing — "~1 ghost per 200 ms" and "edge-to-edge ~1/grid". Foundry's own
`CONFIG.Token.movement.defaultSpeed` is 6 spaces/second, so at the engine's default pace 200 ms is 1.2
squares and the cadence binds; below 5 squares/second the spacing binds. Requiring both is the reading
that neither carpets the floor on a crawl nor draws a solid line on a sprint.

**2026-08-28 — THE FIGURE'S OWN TEXTURE IS THE ONE DOCUMENTED EXEMPTION from "database keys, never file
paths" (standard §A/2).** That rule exists so a draw resolves on whichever tier is installed and so
nothing is vendored. A token's `texture.src` is neither: it is a path the scene already owns and is
already drawing this frame. Guarded per draw all the same.

**2026-08-28 — ⭐ RULED ON FIRST VIEWING: FASTER DECAY, AND THE TRAIL FOLLOWS THE WHOLE DRAG (ledger
#23ca).** The user's verdict on the built look, two rounds, verbatim: *"solid, but they stick around
for too long… this is trying to simulate someone moving really fast — they should start to decay
sooner"*, then *"they should fade from one to the next faster as well. They disappear too slowly
overall."* And: *"if the player moves far enough, the afterimages stop being produced. It should keep
spitting them out for as long as the token keeps moving as long as it's one continuous movement."*
Three changes follow. ① `ghostLifetimeMs` 2400 → **1000** and ② the teardown band 250/400 → **150/250**
— both were lane picks or measured-band readings, and the user's eyes outrank the frame study on a look
call (reverts in §5). ③ The plant list now runs the WHOLE path: the per-movement `ghostCap` cut in
`ghostPlantsFor` was the defect (the pure ramp half already wrapped `% ghostCap` in anticipation), the
list is bounded only by the `plantSafetyCap` timer rail, and the live bound is enforced **per plant at
draw time** (`evictForRoom(1)` in each plant's own timer) — one in, oldest out, so the twelve-wide
window rolls behind the mover instead of the trail going silent at one trail-length. The up-front
whole-list eviction is gone with it: sized to a long drag it would have swept every live copy at the
drag's first frame. ⚠ Keeper realignment owed (the 90-leg suite still asserts the cap-12 plant list
and the 2400/250/400 numbers) — queued for the rig, with the §2c prose that restates them.

**2026-08-28 — ⭐ THE COUNT IS THIRTEEN, AND IT COMES FROM DENSITY, NOT LINGER (ledger #23cb).**
⏪ **SUPERSEDED the same hour by the video measurement below** — kept as the record of a wrong turn:
the density arithmetic (cadence 80 / spacing 0.5 / lifetime 1100 / rolling cap 13) was the only way
to hold 13 alive under a per-copy-lifetime model, and the user's next refinement dissolved the model
itself.

**2026-08-28 — ⭐⭐ THE SETTLE-THEN-UNZIP MODEL, MEASURED OFF THE SHOWCASE VIDEO ITSELF (ledger
#23cb).** The user: copies are laid as the token moves, none disappears until it settles, there is no
count cap, and the disappearance runs first-laid → newest, very rapidly — then pointed at the source:
*"You have access to the video on drive… movement starts at 49 seconds and ends at 53."* Frame study
run in-session (60 fps, `sandy_study.py` + `sandy_unzip.py`, keyframes in the session scratchpad) on
`Downloads/Foundry VTT and Cyberpunk RED Module Examples-E0ZgYN8onk4.mp4`:
- **Laying:** copies appear under the mover as it goes (4 behind it at 51.0 s, 11 by 52.5 s), one per
  grid square, edges touching, none fading during the move. The path was an L — corners ghost too.
- **The ramp SPANS the trail** (lime at the oldest end walking to violet/magenta at the newest,
  across however many copies the drag laid) — not wrapped at any fixed count.
- **The unzip:** mover settles ~52.9 s; first copy's fade begins ~53.12 s (a ~200 ms beat); fade
  starts then walk the trail at **~20 ms per copy** (slots 0→5: 53.117 / 53.150 / 53.167 / 53.183 /
  53.200 / 53.217), each copy fading over **~150-200 ms**; a 13-copy trail is clean ~450 ms after the
  wave starts. Strictly first-laid → newest (at 53.3 s the first eight are gone, the newest five
  stand; 53.6 s is clean).
- **The grade is SUSTAINED** — the green pass is on for the entire clip around the move, so the
  "burst" reading (5.6 s) had timed the ramp alone. `gradeSustained` flips to `true`.
MECHANISM REBUILT to match: the whole death schedule is resolved pure at plan time
(`unzipScheduleFor` — fade-start = settle + delay + index × stagger, floored at the plant's own
landing) and baked into each copy's DURATION at creation, so there is no second timer and nothing to
choreograph at settle; the live cap becomes a safety rail (160, = the plant rail) that an honest drag
never touches. ⚠ Keeper realignment owed on all of it (the 90-leg suite asserts the superseded
models) — queued for the rig.

**2026-08-28 — ⭐⭐ THE GRADE RIDES THE MOVEMENT — the user's question, answered by the video (ledger
#23ce).** Asked point-blank whether the green pass is active the implant's whole five turns or only
during the movement, the channel-ratio measurement (sandy_grade.py, R/G + B/G of the map region at
10 samples/s) settled it: NEUTRAL 46-49 s (1.015/1.116), snap-in at 49.1 s with the move, 1.6 s ramp
to full (0.51/0.48), held through the move, releasing ~53.3 s — as the unzip runs out — and neutral
by ~54.0. So BOTH prior models die: the activation-instant burst AND the sustained-while-active hold
(that one built on my own bad "whole clip is green" read, which the map's greenish art had fooled;
this measurement supersedes it and the catch-up entry below). SHIPPED: `layTrail` starts the pass as
a trail begins; `gradeReleaseAtMsFor` (= settle + beat + copies × stagger; predicted 53.36 vs
observed ~53.3) schedules the let-go; a chained move pushes the release out instead of restarting
the ramp; the release eases from CURRENT progress (a short move's pass released mid-ramp never
flashes to full); release measured 800 ms; deactivation mid-pass releases early; `catchUpSceneGrade`
and the `gradeSustained` constant are REMOVED with the models that needed them.

**2026-08-28 — 🐞 THE GRADE WAS EDGE-TRIGGERED, AND A RELOAD ORPHANED IT (ledger #23cd — the
diagnosis stands; the sustained-catch-up FIX is superseded by the movement-tied entry above).** The user
never saw the green pass. Investigation cleared the mechanism (PIXI 7.4.3's `uniforms.m` is the real
plumbing on 14.365; `canvas.environment` is the container that renders the scene; the keeper drove
the real flip live and watched the pass run) and convicted the trigger model: the pass started only
on the activation FLIP, so a client reloading — which every serve sync forces — onto a scene whose
implant was ALREADY on got the state-read trail and no grade. Fixed with `catchUpSceneGrade()` on
`canvasReady`: sustained means graded-while-on, so the state is asked directly; gated to the
sustained model (the burst is an activation-moment event a reload must not replay). ⚠ The keeper gap
that let this land: the 90 legs asserted filters, phases and uniforms — never a rendered pixel; the
realignment lane owes that assertion plus the catch-up legs.

**2026-08-28 — ✅ THE ELEMENT IS SIGNED OFF, WHOLE (ledger #23cc).** After the settle-then-unzip
rebuild and one fix rider (Lock Rotation respected: a copy is drawn the way the figure is DRAWN, not
the way its document is posed — rotation 0 when `lockRotation`, since facing automation writes angles
core never shows on locked art), the user's verdict on the rig, verbatim: *"It's perfect. Sandevistan
is good to go."* That signs the trail, the spanning ramp with its derived angles, the measured unzip,
the sustained grade, and the lock-rotation behaviour as the shipped 1.2.0 look. Open on the element:
only the keeper realignment (above) — a verification debt, not a look call.

**2026-08-27 — ⏪ RULED: THE BOLT TRIAL IS REJECTED, THE BALL SHIPS (ledger #23br item (b), #23bs).**
Reported at the table: the launcher's round *reads as a ball*. The instruction was to trial an
ELONGATED directional candidate live, behind one revert. It was trialled, and the user's verdict on
seeing it was **no**: *"very small and kind of still looks like a bullet"*. The mechanism behind that
reading is `stretchTo` — a painted round takes its **width from the asset's own frame**, so the tier's
most elongated cut is also its thinnest ink, and the thing that would make it bigger is a scale trick on
the wrong asset (§9 A3, the discharge column's own lesson). ⏪ **REVERTED**: `ROCKET_PROJECTILE =
ROCKET_PROJECTILE_BALL`, byte-identical to what shipped, matrix included, and the ball's own arrival
ladder re-engages by design. ⛔ **The real answer is ART, and it is the standing §8 ask** — the user is
sourcing a license-clean rocket cut; when it arrives it vendors as a module file plus a CREDITS entry
plus **one identifier swap**, with no setting (the override-setting proposal was countermanded, #23bu).
The measurements below are kept in full because they are what a future asset is judged against.

⛔ **THE HONEST FINDING, stated before the pick, because it is not what was hoped for: no asset in the
installed free tier meets all three criteria at once** (elongated · travels nose-first · no baked
terminal bloom). The enumeration is **closed and library-wide** — all 79 files shipping a five-band
`_60ft_` ranged cut, not just the `Weapon_Attacks` folder — and it splits in two: every SLIM projectile
(bolt, arrow, ice shard, `bullet.03`) bakes an impact bloom at its own arrival, and every asset with a
clean terminal is a member of the **toss** family (cannon ball, bomb, flask, boulder, two barrels) and
is therefore a round object. So the choice is *keep the clean-ending ball* or *take an elongated body
and accept a flash at the arrival point*. The trial takes the second: the reported defect is the SHAPE,
and the flash lands on the same frame as a detonation the row already draws.

⏪ **WHAT WAS TRIALLED AND REJECTED: `jb2a.bolt.physical.orange`.** Decoded at the §9 A4 instrument, which was validated first by
reproducing the cannon ball's recorded ladder exactly (267 / 600 / 1000 / 1833 / 2233).

| metric | cannon ball (revert) | `bolt.physical.orange` (trial) |
|---|---|---|
| body height (median over travel frames, 400 px frame, leading 240 px window) | 77 → 157 px | **64 px**, flat across 15–90 ft |
| body aspect | 2.27 → 1.54 | **3.77** — the tier's most elongated |
| vertical centroid excursion over travel | 2.0 → 31.3 px (it tumbles) | **0.5 → 2.6 px** (flat, nose-first) |
| native colour | black — needs `TRACER_COLOR_ROCKET` | **orange — needs nothing** |
| frame-0 ink (mean channel) | 0.2–1.0 | 0.0 |
| terminal bloom (max lit height after arrival ÷ body height) | 0.39–0.86 (it *shrinks*) | ⚠ **4.06–4.16** |
| release wind-up (ms before the head advances 100 px) | 167–200 ms | ⚠ **733–833 ms** |
| arrival ladder 05/15/30/60/90 ft | 267 / 600 / 1000 / 1833 / 2233 | **933 / 1000 / 1167 / 1300 / 1467** |

⚠⚠ **THE TWO COSTS, so the look is judged against them rather than discovered.** (1) A **733–833 ms
wind-up at the tube**: frames 1–21 of the 60 ft cut are a 90×16 px sliver retreating (x 212 → 173) and
then flaring — the asset's own nock-and-release — and it sits at x 150–300 of 2800, i.e. inside the
shooter's own square. It can read as a motor lighting in the tube, or as a hang. ⛔ **Not trimmed away:**
trimming an asset to hide part of itself is the shotgun mistake this standard exists to prevent (§9 A3).
(2) A **terminal bloom 4.1× the shaft's height** (to 266 px of 400 ≈ 1.1 sq on a twelve-square shot),
then the shaft dropping out of frame — coincident with this row's own 2.4 sq detonation mark, but larger
than the bloom that got `bullet.03.blue` rejected (measured 3.12 there).

✅ **What it buys:** an object 0.27 sq thick against the ball's 0.33–0.55, travelling flat with a tenth
the vertical wander, in its own orange so the **colour matrix comes off** (one fewer transform, not one
more). And it is faster where a rocket should be — 1300 ms across a 60 ft shot against 1833, 1467 vs
2233 at 90 ft; only the two nearest bands are slower, and only because the wind-up is a fixed cost.

⛔ **THE CLOSED REJECTION LIST, so nobody re-derives it:** `arrow.physical.blue` — the same shape one
step thicker (96 px / 2.51) with the same two costs, *and* blue, so it would need the colour matrix back
(strictly worse); `bullet.01/.02.orange` — already the pistol/smg and rifle/heavy tracers, so a warhead
would draw the rifle's own round; `bullet.03.blue` — the standing no-starburst rejection, unchanged; the
**four** `missile` cuts (blue, two white, purple-pink) — all open ALREADY LIT (frame-0 mean 97–98 vs the
adopted cuts' 0.0–0.2) with ink filling the whole 400 px frame from frame 1, i.e. the 2026-08-27
rejection re-measured and confirmed across all four rather than the blue one alone; `packhound` and
`magic_missile` — four-variant blue/purple magic, bodies 368–392 px; `ranged_projectile` 01–04 — generic
spell projectiles, all full-frame; `fire_bolt` (398 px) and `scorching_ray` (206 px) — warm and
directional, but a flame plume the height of the shot rather than an object with a nose; `snipe.blue`
and the beam families — arrival at 100 ms or 0 ms, they do not travel, they appear, so they have no
clock-2 answer to give; `dagger`, `shield` and the four toss cuts — clean terminals, but 19–87 px of
vertical wander against the bolt's 2.5, and round or bladed rather than nose-first.

⏪ **THE REVERT WAS TAKEN, and it is one identifier**: `ROCKET_PROJECTILE = ROCKET_PROJECTILE_BALL`
restores the shipped row byte-for-byte, matrix included — which is the state in the tree today. Both arrival ladders stay in `TRACER_ARRIVAL_MS` so the revert does not
silently drop to `TRACER_ARRIVAL_FALLBACK_MS`. ⚠ The **tail moves with the picture and that is the rule,
not a retune**: it is `arrival + impactClipMs`, so the faster asset opens the apply window sooner
(60 ft: 2367 ms against 2900 ms) — the arrival clock answering honestly for what is drawn (§9 D13).
⛔ **Audio, muzzle, detonation mark, cadence, settle tag: untouched.** None of them names an asset.

**2026-08-27 — ⭐⭐ A GRENADE IS NOT A BULLET (user ruling, the grenade/launcher unit, ledger #23bo).**
Verbatim: *"make sure you use all of the techniques we picked up along the way so this doesn't become the
next shotgun."* Every grenade and launcher in the shipped catalogue is `weaponType: "Heavy"`, so
`weaponFxClass` mapped all of them onto the HEAVY class: a **thrown** grenade lit a 20 mm muzzle flash,
sent a bullet tracer down-range and made the heavy cannon's report. The class row was innocent — the
weapon was being asked the wrong question. The ATTACK type answers it, and the thrown/launched split is
asked of the item (*is there a round in the tube*), never of a name list or a range number.

⭐ **ASSET-NATIVE, AND THE ARC WAS FOUND RATHER THAN BUILT.** `jb2a.throwable.throw.bomb.01.black` bows
its ink **35 px off the shot axis and back** on a 400 px frame and retreats its horizontal centroid for
the first ~30 frames before advancing — the lob and the wind-up, baked in. `jb2a.throwable.launch.
cannon_ball.01.black` holds 199–207 across the same cut: **flat**, which is what a launched round is.
Nothing is eased, scaled or spun by this rail. Full per-band ladders are in the `DELIVERY_FX` block.

⛔ **ONE CANDIDATE WAS REJECTED BY MEASUREMENT, and it was the obvious one by name.**
`jb2a.throwable.launch.missile.01.blue` has **no readable arrival**: frame 0 is already 38 % lit (mean
channel 97.3 against the two adopted cuts' 0.2), the ink spans the whole frame from the first frame, and
the rightmost-lit reading sits on three constant plateaus that are encoder block boundaries rather than a
travelling head. A shape with no clock-2 answer is a defect, not a default (§9 H24), so it is not
adoptable and the alternative would have been to invent a number for it. `jb2a.ranged_missile.001.blue`
and `jb2a.pack_hound_missile` were rejected on idiom: four-variant blue MAGIC missiles.

⭐ **THE SHOTGUN'S LESSON, STRUCTURALLY.** A delivery card reports ONE round fired, so the fan-out loop
runs once: no cadence, no drop rule in play, no queue to fall behind. The whole class of load-dependent
trailing the shell was reported for **cannot arise here**, because there is never a second round to be
late — which is a stronger guarantee than a cap.

⭐ **THE AUDIO IS A TWO-PART GRAMMAR, WIRED NOT SOURCED.** `grenade-pin.ogg` / `rocket-launch.ogg` at the
trigger pull (the ordinary class report, so it takes the payload's audio phase), then `explosion-big.ogg`
at the **visual impact**, on the identical `arriveIn` the detonation mark takes. Every file was already
in `sounds/`, licence-clean and CREDITS-documented. ⛔ It is the RAIL that sounds the arrival, not the
apply: a blast's damage lands when the referee presses Confirm, which can be seconds after the object
came down.

⛔ **AND THE DETONATION IS NOT A BODY IMPACT.** The delivery classes stand the flesh/structure plan down
and `railSoundedImpacts` answers **false** for them, so the bodies the blast catches still sound their own
impacts at the confirm — two different events, deliberately not merged. (The hit spray was stood down for
the same reason before it was removed outright: a warhead arrives at a *place*.)

⭐ **THE OBJECT ALWAYS ARRIVES.** A missed throw is not a grenade that vanished — CP2020 p.108 sends its
true centre to the grenade table, and the damage rail's Scatter button is where that is resolved. So the
picture draws the object landing where it was thrown and the AREA moves afterwards if the referee
scatters it; splaying it to a `missEndpoint` would put the picture somewhere the resolution never looks.

**2026-08-26 — ⭐⭐ ⏪ A MISSED SHELL DRAWS THE SAME CHOKED PATTERN AS A HIT (user ruling, and it closes
the choke unit's open item #1 in the affirmative).** Verbatim: *"If you shot a shotgun in real life and
missed the target, the gun would not then malfunction as a consequence and spray the bullets everywhere
- so the animation is an animation tied to firing the weapon, not hitting with it. In other words,
misses look the same as hits except they don't hit the target."* The pattern belongs to the **barrel**,
not to the outcome.

⛔ **AND IT IS THE ROOT CAUSE OF THE LATE-VOLLEY REPORT**, which arrived the same day: *"in a ~20-round
volley, EARLY rounds draw the choked fan but LATE rounds revert to the pre-choke wide spread."* Four
mechanisms were suspected — the tracer budget cap, the drop-lag fallback, eviction, and a draw site
reading the raw class `spreadRad`. **None of them.** The fan-out assigns `hit: i < hits`, so a burst's
HITS ARE ITS LEADING ROUNDS and every round after them is a MISS; the miss branch of `pelletEndpoints`
rolled `missEndpoint` **per pellet** (±`MISS_SPREAD_RAD` ≈ 12°, reach 0.6–1.15 of the shot) and read the
choked cone not at all. A twenty-round volley with six hits therefore drew the clamped group six times
and birdshot fourteen times — on the clock, every time, on a perfectly healthy client. Nothing had to
degrade; it is the shape of a burst. A source leg had confirmed no draw site reads the raw `spreadRad`,
which is true and was never the point: the miss branch reads **no** cone.

**What it does now.** One `missEndpoint` roll per ROUND for where the group came down, then the pellets
fan about the shooter→landing ray through the same resolver a hit uses — even ladder, per-pellet jitter,
clamp. The landing scatter is **untouched** (same angle range, same reach range, same rng draw order),
so a missed shell still visibly goes somewhere else; it simply arrives as a pattern instead of a cloud.

⭐ **And the group is the same width it would have been on a hit, in pixels.** The threaded cone is a
half-ANGLE resolved for the AIM distance, and a miss lands at 0.6–1.15 of it — so re-using the angle
unchanged would draw a group up to 15 % wider than the cap at long reach and 40 % narrower at short,
which is the ruling only half-kept. The angle is re-solved for the landing distance
(`asin(aimDist · sin(cone) / landDist)`) so the absolute p.109 band width is preserved exactly.
**Measured on the rig:** at a 1000 px aim with a 0.05 cone, a miss landing at 600 px draws a **49.98 px**
half-width against the hit fan's **49.98 px** cap. The BAND is not re-looked-up — it is resolved once per
payload against the shot the shooter took, which is this rail's standing one-derivation rule. The jitter
travels by the same ratio so each nudge stays a fraction of its own slot and the clamp bites evenly.

⚠ **Only the pellet classes are in scope, by construction rather than by a flag** — `pelletEndpoints`
fans for `pellets > 1` and returns `[]` otherwise, so a rifle/SMG/pistol miss still takes the single wide
`missEndpoint` in `fxShot` and is byte-identical. That is the ruling's own stated boundary.
⏪ **REVERT:** one line at `pelletEndpoints` (`return Array.from({length:n}, () => missEndpoint(from, to,
rng))`). The keeper leg that pinned the branch untouched was **re-pointed** at the ruled shape rather
than deleted, and a late-volley leg walks a 20-round volley and asserts round 20's outermost pellet is
inside the same cap round 1's was — the case the bench never exercised.
**Signed off the same day:** the choked HIT look (*"So far it looks fine, it's properly choked"*) and
point-blank (*"point blank looks fine"*), so `FX_CLASSES.shotgun.spreadRad` stays **0.07** and the choke
unit's open item #3 is closed with no change.

**2026-08-26 — ⭐⭐ A SHOT THE RESOLUTION RULED REACHED NOBODY IS NO LONGER DRAWN REACHING THEM: the
EXEMPT wall clip (user ruling).** When the area verdict is `AREA_COVER_EXEMPT` — a naked, unpriced,
move-blocking wall between the origin and the figure — the resolution gives that figure no damage and
`patternAudioPlanFor` already silences it, while the rail drew every tracer sailing **through** the wall
and planted its arrival mark on the far side, on the body. The picture contradicted the card.
Each ray is now cut at **its own** closest wall intersection
(`CONFIG.Canvas.polygonBackends.move.testCollision`, `mode: "closest"`, via the new
`area-shapes.js wallImpactPoint`) — ⛔ per RAY, not per shot, because six pellets meet a wall at six
points and at an oblique angle can meet different walls. The arrival mark is planted at the wall, the
impact is sounded as **structure** rather than as the body's own flesh, because the round reached
masonry. (The hit spray took the same gate for the same reason, until its removal — §6.)
⛔ **SOAKED shots keep drawing THROUGH, deliberately** — that is the shoot-through-the-door fiction and
the damage card is about to say the figure was hit through the barrier's SP. Breached/destroyed passes
with no branch of its own: such a row is no longer valued and no longer blocks movement, so it answers
`IN`.
⛔ **AND THE GATE THAT KEEPS THIS FROM BECOMING THE SAME DEFECT REVERSED**: a **single-target aimed**
shot is *not* ruled by this verdict — a wall nobody has priced is nothing whatsoever to aimed fire, the
base rolls the attack and the figure takes the hit — so an aimed shot that LANDED is never clipped,
however solid the wall looks. The one aimed case that does clip is a shot that landed **nothing**, where
there is no damage card for the picture to contradict. Corridor payloads clip on the corridor's own axis,
asked with the same backend the exemption is decided on, and only when nothing VALUED is on that axis.
⏱ **Tail arithmetic restated, not assumed:** the clip moves an arrival strictly EARLIER (the mark and the
impact ride `arrivalMs × clipFrac`), and `presentationTailMs` deliberately keeps reading the **unclipped**
arrival — over-stating the tail is the only safe direction (§9), so a clipped shot's damage window opens
strictly later than its last element ends.
⚠ **Cover ZONES are not clipped, and the reason is stated rather than skipped:** a Region exposes
containment but no ray-vs-edge query, so an edge would have to be bisected along the ray — neither cheap
nor exact. It also never arises under the rule above, because a valued zone answers SOAKED and SOAKED
draws through. Recorded as a named follow-up (§8).

**2026-08-26 — ⭐⭐ THE DROP RULE GAINS A SECOND CLOCK: measured PRESENTATION lateness (user ruling,
pre-release — long volleys drift between what is heard and what is seen).** Sound rides the browser's
audio engine and pays essentially nothing; sprites ride the single-threaded renderer. ⛔ The drop rule
was **blind in exactly the case it exists for**: a loop whose timers are healthy measures `lagMs ≈ 0`,
drops nothing, and keeps queueing rounds into a renderer falling further behind every slot — while the
reports keep arriving on time. That is the drift. The sound is not early; the picture is late, and the
loop could not tell because it was watching its own schedule.
**(a) Texture preload.** `fxPreloadAssets` already warms the whole manifest at `ready`, but it is
fire-and-forget (so the session's first volley can start while its own tracer is still being fetched and
a video asset's first draw pays that cost **on screen**), a client that joined mid-session or reloaded
never ran it, and an ammo overlay can re-point a key afterwards. The payload's OWN keys are now warmed
immediately before its first round via Sequencer's preloader, awaited for at most
`FX_PAYLOAD_PRELOAD_WAIT_MS` and **once per key per session** — every later volley of that class is a
no-op that awaits nothing. Awaited ABOVE the loop anchor so the wait cannot be charged to round 0 as
lateness, and after the score emit so a remote client warms in parallel.
**(b) Measured-lateness feedback.** The engine reports when an effect actually begins
(`createSequencerEffect`, which this file already listens to for the presentation canary). The loop
timestamps each round as it is issued and the next iteration reads how long the engine took to report
anything for it; that observed lateness is folded into the drop budget through the pure
`effectiveRoundLagMs`. So the loop drops rounds when **pictures** lag, not only when scheduling slips.
⛔ **Drop-not-queue semantics are untouched** — `roundDropped` is unchanged, a dropped round still goes
whole with its audio, and the LAST ROUND IS STILL NEVER DROPPED. Only the lateness handed in changed.
The grace is the engine's **own** measured idle cost (`SEQ_PRESTART_COMP_MS`, 171–181 ms) plus its
measured spread under load, not an invented cushion — without it the feedback would declare a healthy
burst backlogged and drop half of it. The two clocks are **MAXed, never summed**: they are two views of
the same lateness. ⏪ **REVERT:** `FX_PRESENTATION_FEEDBACK = false`.

**2026-08-26 (later) — ⭐⭐ THE AUDIO IS PHASED TO THE PICTURE, because compensating the picture could
never finish the job (user report, the shell class: *"2 shots still came out at the end after the last
sound"* — "most of the time", and on buckshot as well as the dart load, i.e. the WHOLE class).**

⛔ **Three candidate mechanisms were named and two were killed by measurement, not by argument.**
*Treatment-path blindness* — that the dart load takes some private draw path the sync machinery cannot
see — is **false**: `VOLLEY.enabled` has been false since 2026-08-11, so buckshot and stun-dart both take
the ordinary pellet fan, and their resolved warm lists are **byte-identical** (6 keys, same assets); the
dart row differs only by `dashMs` 170 vs 150, a colour matrix and a mark scale. *A stale
`SEQ_PRESTART_COMP_MS`* is real but is **not the mechanism** — it is now only a seed (below).

⭐ **THE ACTUAL MECHANISM IS ARITHMETIC, AND IT IS STRUCTURAL.** `SEQ_PRESTART_COMP_MS` is subtracted
from an element's DELAY so its sprite lands on its own audio instant — which works for an element that
HAS a delay. A round's own muzzle flash and tracer are issued by the fan-out with **no delay at all**,
so the subtraction is `max(0, 0 − 175)` and **clamps to zero**. There is nothing to borrow from, and a
sprite cannot be drawn in the past. So the picture trails its own report by the engine's whole create
latency `L` on **every round of every volley**, and the last `ceil(L / cadence)` rounds necessarily draw
after the last report is heard. MEASURED on :30004 (8-round shell volleys,
`tests/_probe-shell-report-phase.mjs`): a round-0 report→picture phase of **234 ms median with no
backlog under it**, against the shell's **180 ms** cadence — two rounds trail before the renderer has
fallen behind by a single frame. That is also the whole of the "most of the time": `L` moves with load,
so a volley whose `L` lands under one cadence shows nothing. One residual across a threshold, not an
intermittent fault. ⛔ And **the drop rule cannot reach it**: dropping takes a round's report AND its
picture together, so it cannot close a phase error, and the last round is never dropped by design.

⭐ **THE FIX — and it is the only one available.** Two things can move: the picture earlier, or the
report later. The picture cannot go earlier. So the AUDIO is phased by the same `L` the picture pays.
With `ph` the audio phase and `comp` the arrival compensation:
`report T+ph` vs `muzzle T+L`, and `hit sound T+arrive+ph` vs `arrival mark T+arrive−comp+L`. Both pairs
agree for exactly **one** choice: **`ph = L` and `comp = 0`**. The compensation is not deleted so much as
moved to the other side of the equation, where it also reaches the elements that had no delay.
The phase is resolved **ONCE per payload** and threaded, so every round of a volley shifts by the same
number and the **cadence is untouched by construction** — only the volley's onset moves.

⭐⭐ **`L` IS MEASURED ON THE CLIENT, NEVER BAKED**, and this is the half that retires the stale-constant
problem rather than re-opening it. The shipped 175 was taken on one machine on one day (171–181 ms on
2026-08-17; **269–275 ms** re-measured on the same rig 2026-08-26; 234 ms in the volley probe) — no
static number can be right for both a software rasteriser and a GPU. Each volley's **round 0** runs
against an empty renderer, so the time from issuing it to the engine's first reported creation IS that
client's idle create latency; it is folded into a running estimate (`FX_ENGINE_LATENCY_ALPHA`) that the
next volley phases by, clamped to `FX_AUDIO_PHASE_MAX_MS`. A table converges on its own hardware within
a volley or two. ⚠ **The reading must be the engine's FIRST element after the round, not its last** — a
defect this build made and measured on itself: `_drawObserved.atMs` is overwritten by every creation, so
reading it measured how long the engine took to draw the round's *whole* six-pellet fan, over-stating by
~130 ms; the phase then OVERSHOT and the picture began LEADING its own report by up to 350 ms (measured:
round-0 phase −119/−232/−353 ms with the estimate climbing 175→324). Hence `_markDrawObservation` and
`firstAfterMarkMs`, separate from the pending reading the drop rule wants.

**MEASURED, same rig, same instrument, 12 volleys each of buckshot and stun-dart:** trailing round
elements after the last report went from a **median of 10 (worst offset 1374 ms)** to **0 in every
volley, both loads**. ⚠ **Honest limit:** :30004 is a headless software rasteriser that drops 4 of 8
rounds on these volleys, and on it the phase's own `setTimeout` is starved ~120 ms late, so the picture
now *leads* the report by about that much there. On a client whose timers are not starved the pair
coincides. The reporter's GPU rig is the real number. ⏪ **REVERT:** `FX_AUDIO_PHASE = false`.

**2026-08-26 (later) — ⭐ THE PER-PAYLOAD WARM WAS BLIND TO EVERY ELEMENT GATED BY A NUMBER OR A
BOOLEAN** (found by sweeping all eight ammo rows rather than the one reported). `fxPayloadPreloadKeys`
builds its list by **scraping the resolved entry for strings that look like database keys** — which
finds `tracer`, `muzzle` and `impactKey`, and finds nothing for an element whose row turns it on with a
gate. So the incendiary load's burning ground (`groundFire: true`), the muzzle motes (`motes`) and the
shell's smoke puff (`smokeSquares`) were named **nowhere** in the per-payload warm and rode only the
session-wide manifest — which is fire-and-forget and which a client that joined mid-session, reloaded or
switched the rail on afterwards never ran at all. Each is now added **only when this payload's resolved
entry actually asks for it**, so a class that draws no motes still queues nothing. ⚠ `PELLET_CHAOS` is
deliberately absent and the keeper pins that it stays absent: it is a GEOMETRY record (slot, reach,
size, stagger), not an asset with a key. Not the reported defect — the dart and buckshot lists were
already identical — but a real gap on the same mechanism, and cheap.

**2026-08-26 — ⭐⭐ ⏪ A RULED FUMBLE IS NOT ONE OUTCOME: the rail's blanket silence is split by table row
(user ruling, decided by the book — Core p.43 Fumble Table, REFLEX Combat column, text-verified;
p.105 for the additional 1D10).** The rail had bailed on `payload.fumbleRuled` since the shipped ruling
*"if the shotgun didn't fire, it shouldn't blast visibly"*, and the damage rail was brought into step
with it the day before (the plant stopped planting for a ruled fumble at all). Both were right about
three of the table's outcomes and **wrong about the biggest one**: rows **1–4** read *"No fumble. You
just screw up."* — forty per cent of the table, and in the book's own words not a fumble at all. A round
left the barrel and missed. Suppressing it made four fumbled shells in ten vanish from the table with
no picture, no sound and no pattern, when what they owed was the ordinary miss presentation and a
scattered true centre (p.108).

**What changed.** The seam now derives an outcome CLASS once, from the base's own table die, and puts
it on the payload as `fumbleClass` (`combat/fumble-outcome.js`; the sub-roll is not on any field the
base exposes — its `outcome` object carries only `discharge`/`jam` — so it is read out of the fumble
block's html, anchored on the main die being a 1). Four classes: `plainMiss` (rows 1–4) is **drawn and
planted in full, as an ordinary miss**; `noDischarge` (5, 7), `harmlessDischarge` (6) and `ownSide`
(8–10) keep the silence, and so does a payload that carries no class at all. Every one of the rail's
four fumble sites — the fan-out bail, `payloadPresentationMs`, `railSoundedImpacts`,
`patternCorridorFor` — now asks the single predicate `fumbleStandsRailsDown`, which is the same
predicate the damage rail's plant asks inverted, so **presentation and resolution cannot answer
differently about one shell**. ⛔ Nothing re-rolls the table die: one roll, the base's, is the truth.
Two calls made under it are open items in §8 (the muzzle-only question for row 6, and the auto-only-jam
branch). See §4.1 for the row-by-row table.

**2026-08-25 — ⭐⭐ THE FAN'S ARRIVAL IS CHOKED: an absolute cap replaces a fixed angle (user ruling,
release-gating).** From the live table: the drawn pellet spread *"is too wide to read as powerful — it
looks like the bullets have lost their energy and spread out."* The instruction was to choke the
arrival group so it reads tight and brutal. **The audio was signed off in the same breath and is
untouched.**

**The defect was a unit.** `spreadRad` is an angle, so the drawn group is `dist · sin(spreadRad)` wide
where it lands — 0.28 squares at 4, **0.84 at 12**, 1.4 at 20, against a body whose own half-width is
0.5. The fan got broader the further the shot went. Core **p.109** does the opposite: the pattern is
**1 m / 2 m / 3 m TOTAL** by range band, an absolute figure. So the fix is a clamp on the ARRIVAL
half-width — `min(` the book's band half-width, the aimed-at token's own drawn half-width `)`, floored
at 0.15 squares so it cannot draw a line — converted back to a half-angle with `asin(cap / dist)` and
taken as `min(classCone, that)`. **A clamp, not a replacement:** every shot inside the cap returns the
class's cone byte for byte, and the crossover on a 2 m grid against a 1×1 body is ≈7.15 squares.

**The band is BORROWED, not re-derived** — `lookups.js spreadBandSpec`, the same call the aim preview,
the plant and the banded damage make, with the firing weapon's own Range off the payload
(`spreadRangeM`) and the load's own `spreadWidth*` overrides riding along. A presentation rail with its
own band ladder is how a drawn group starts disagreeing with the pattern the rules threw.

**And it is applied as the resolved CONE, once per payload, so everything derived inherits it for
free** — the endpoint ladder, the per-pellet nudge and its clamp, the arrival marks, the incendiary
ground fire. One new number on the rail. `FX_CLASSES.shotgun.spreadRad` was NOT moved; the revert is
`SHELL_CHOKE.enabled: false` and nothing else. **The MISS branch is untouched pending its own ruling**
(§8). Tail arithmetic re-checked: no term of `presentationTailMs` is a function of the cone, and the
worst pellet crossing moves earlier under the choke, so the floor keeps over-stating. §3.2c has the
tables; the fx-rail keeper's §26 pins the values.

**2026-08-25 — the corridor's impact sweep stops asking the bare wall test and asks the area↔cover
VERDICT instead (user ruling: cover SOAKS, it does not exempt; `reference-cover-rules-raw`, Core
p.103).** `patternAudioPlanFor` skipped any figure with a move-blocking wall between the muzzle point
and it (`area-shapes.js areaOcclusionTest`), which was correct only for as long as the confirm made
the same call. The confirm now splits that question in two: a barrier carrying cover VALUES (a
`coverZone` region, a wall with `flags.cp2020-augmented.coverSp`) leaves the figure IN the pattern and
folds its SP as the outermost armour layer, while a wall nobody has priced still exempts outright. So
the sweep imports `combat/cover.js areaCoverVerdict` and silences a figure only on `AREA_COVER_EXEMPT`.

**The rule this enforces is the parity rule, not a new look.** A figure the resolution damages must
not be presented as untouched, and a figure the resolution exempts must stay silent — the two answers
come from one function so they cannot drift. The rail's own limit is unchanged and worth restating:
it sounds what the rounds CROSSING the corridor reached, and whether the SP stopped the round is still
the apply's late answer, exactly as armour always has been (§4.2a).

**Import direction, checked:** `cover.js` reaches `utils.js`, `cover-zone-behavior.js`,
`area-shapes.js` and the vehicle geometry files, none of which reach `fx/effects.js` — so the new edge
adds no cycle. `areaOcclusionTest` stays exported from `area-shapes.js` (the fx-rail keeper pins it)
and is now documented there as the NAKED half of the split.

**2026-08-20 — ⏪⏪ PERSISTENT GROUND FIRE IS REVERTED, one day after it was approved (user ruling,
verbatim: "yea, revert it. without true persistence, it's kind of dumb").** The 2026-08-19 entry that
stood here recorded the approval of a `groundFirePersistent` world switch (25 s → 24 h placement
expiry), an `fxClearGroundFires()` verb and a `cp-fire-clear` referee control. All three are **gone,
not disabled**: the switch with its section row and its pairwise entry, the
`GROUND_FIRE.persistentLifetimeMs` field, `module/fx/ground-fire-tool.js` with its scene-control
registration and its `game.cpAugmented.fx.clearGroundFires()` API door, five i18n keys, and the 15
fx-rail legs plus the clear-control bench parity leg that pinned them. `fxGroundFire` takes
`GROUND_FIRE.lifetimeMs` unconditionally again, and both the element block and the placement function
are byte-identical to the versions that preceded the feature.

**The reason is the boundary, not the code.** What shipped was SESSION persistence, because the only
mechanism that carries an effect across a browser reload is Sequencer's `persist()`, which writes into
`flags.sequencer.effects` — a document write issued from presentation, which standard §9 G/22 forbids,
and which the aim-point branch (run on every client under the performance score) would have made **one
write per client per shot**. So the switch bought a longer clock, not persistence, and a hazard that
goes out when someone reloads a tab is not a hazard a referee can plan around. The user's ruling is
that the feature was not worth its surface on those terms.

**Retirement is at the READ PATH, which is what the migration rule asks for.** `game.settings.get` on
an unregistered key THROWS, so the thing that has to be proved is that nothing reads the key any more,
not that no world stored a value: the reader `persistentGroundFireEnabled()` is deleted with the
registration, and a world that switched the feature on simply keeps an orphan row in its settings
collection that nothing consults. Nothing needs cleaning up, and re-registering the key is the only
thing that could make a stored value mean anything again.

**2026-08-19 — the impact sound leaves the Apply button and goes back on the arrival clock (user
report, second time of asking: "that sound should play every time a bullet lands on the target… not
when apply damage is hit").** The 2026-08-14 ruling put the corridor's impacts on the arrival clock;
the SINGLE-TARGET flow was still sounding its impacts at the click, and the mechanism turned out to
be a regression rather than an omission. `fxSilent` shipped with two shot-derived callers, `_autoApply`
and its GM-side relay. The auto-apply **route** was deleted with the world setting that selected it
(ruling 2026-08-14, commit **`0021ed6`** "auto-apply retires") — and the diff is the proof rather than
the reasoning: that commit removes both `fxSilent: true` call sites, the one in `_autoApply` carrying
the comment *"this flow is the rail's own shot, already sounded at arrival"* and the matching one in the
relay's `"auto"` mode. The flag's only shot-derived callers went with the route, leaving the damage
WINDOW, which is
now the only route a shot's damage takes, and which had never been given the flag because while
auto-apply existed the window *was* the hand-applied case the split deliberately leaves loud. The doc
comment at `applyLocationDamage` went on describing the deleted caller, which is why nothing caught it.
Both window paths (`DamageDialog._onApply` and its `applyDamage` relay) now pass it, and **neither
decides it**: the answer is one exported predicate on the rail, `railSoundedImpacts(payload)`, composed
from the same bails and the same two plan factories `fxWeaponFired` uses. The relay CARRIES the boolean
rather than re-asking it — the window's client is the one that watched the shot, and a GM looking at
another scene would answer "nothing was sounded" and put a second impact on the click. False stays the
fail-safe direction: the switch off, a shot at open ground, an undelivered asset and a hand-entered
payload all keep the sound they have always made at the apply.

**2026-08-19 — the shell class's report is turned down, and its single-round asset turns out to have
been inaudible.** Two reports, opposite in direction, one fact underneath — the class has *two* assets
and they were 43.7 dB apart.
*The level call:* the report "is good but startles the table at default volume — turn it down just a
touch". `FX_CLASSES.shotgun.soundVolume` = **0.58** against the 0.8 default: −27.5 %, −2.8 dB, the only
per-class departure in the table, **revert = delete the field**.
*The defect:* "buckshot semi-auto fires no sound" is the SINGLE-round asset, and semi-auto is the fire
mode that fires one shell. Measured off the delivered files with libsndfile: `shot-shotgun.ogg` peaked
**−42.05 dBFS** (loudest 100 ms −51.42 dB) against +0.44…+1.88 dBFS for every other report and +1.65
for its own multi-round twin — at `SHOT_VOLUME` it reached 0.0063 of full scale. Not a missing key, not
an undelivered asset, not an overlay that lost a field: the resolver returned the right path and the
file played. The clip arrived that way — chosen on 2026-08-07 for its **spectrum** ("73.6 % of energy
below 500 Hz"), with its level never measured. A playback volume is a fraction of full scale and can
only turn a clip DOWN, so the fix has to be the asset: re-encoded at **+41.05 dB**, read back off the
re-encoded file at −1.53 dBFS / loudest 100 ms −10.42 dB, which sits inside the family's own
−4.76…−10.46 spread. Same recording, same CC0 source, no trim and no pitch work; `sounds/CREDITS.md`
records the correction. The keeper now decodes the SERVED bytes in the browser and fails the leg if the
single-round report is more than 6 dB under its twin — a level is the one property a path check cannot
see, which is exactly why this survived a green suite.

**2026-08-19 — ⏪ a burning pattern load lights its corridor on the SHOT'S ARRIVAL CLOCK, not at the
confirm click (user ruling: line the fires up with the animation).** The retired reasoning is kept
because it was not wrong, it was outvoted: an unconfirmed corridor is a GM-only aiming aid and a fire
is not, so lighting the ground while the GM was still deciding would leak the aim and could leave fires
burning for a shot nobody resolved. What the table actually saw was the other side of that trade — the
shell crossed the map, the corridor sat there while somebody read a card, and the ground caught fire
seconds later with nothing on screen to connect it to. This is the **same move the corridor's impact
audio made on 2026-08-14**, on the same clock and for the same reason; the fires were simply left
behind by it. `patternFirePlanFor` resolves the corridor at fire time off the hoisted single derivation
(`patternCorridorFor`, now shared with `patternAudioPlanFor` so the sound and the fires cannot disagree
about where the shot went), and the fan-out plants the flames with the payload's one resolved
`arrivalMs` as their delay. **Every piece of the long-lived contract is unchanged**: `maxPerPattern`,
the scene-wide `maxLive` with oldest-out eviction through the engine's manager, the stamped census
name, the engine's shared delivery, and the exclusion from the settle gate — the keeper pins that the
presentation tail is byte-identical to the non-burning load's.
*Two bounds, stated rather than discovered.* (1) Only a corridor the shooter **declared** is known at
fire time; where none was declared `patternCorridorFor` answers null and the confirm still plants,
exactly as before. The plant stamps the rail's own single answer on the region as `railFires`, and the
confirm reads it back — the region is the only thing that outlives the payload, which is what makes the
two placements exclusive in both directions. (2) A corridor the GM later **voids** has already lit its
ground, and those flames burn out on their own clock rather than being withdrawn. That is the accepted
cost of the ruling.

**2026-08-19 — the span's baked backwash: the class sweep, and why the band floor could not close it.**
The 2026-08-17 floor answered the nearest band of two families and judged the rest harmless. The table
came back with "the submachine gun and militech light assault still have the tail issue as well as
shotgun slugs", so all ten installed cuts were re-decoded on the same instrument, this time reading the
ink's **luminance** as well as its extent:

| family | 05ft | 15ft | 30ft | 60ft | 90ft |
|---|---|---|---|---|---|
| `bullet.01` (pistol · smg · shell) | 114 px | **39 px** | **39 px** | **39 px** | **39 px** |
| `bullet.02` (rifle · heavy · slug) | 136 px | 4 px | 0 px | 0 px | 0 px |

`bullet.01` carries its backwash at **luminance 107 of 255 in every band** — bright ink, not a stray dim
pixel, and the earlier note's "inside the token's own footprint" is true of the footprint and false of
what a viewer sees, because span sprites are drawn `aboveLighting` and the stub is painted **on top of**
the shooter. No choice of cut can answer that: every cut has it. So the remedy is the **anchor**, which
is one mechanism for every class and every band rather than a second per-band table —
`SPAN_ANCHOR_AT_MUZZLE`, planting the painted span at the same forward-edge `muzzlePoint` the muzzle
lance and the smoke puff are already born at, half a token ahead of centre. Worst case after it:
`bullet.01`'s 90ft cut stretched to a 30-square shot is 39 px × 0.833 = 33 world px against the 50 px
the anchor moved, 17 px clear; the bound is a ~46-square shot, past any battle map. The **arrival clock
is untouched** (timing is physics, the drawing is a look call), and the **travelled dash keeps the
centre** deliberately — its crossing time is derived from the aim distance, so moving its origin would
put it ahead of the one clock everything else on the shot hangs on, and its backwash is already ~4 world
px because a dash draws the cut at a fixed grid-unit width. The near-band floor stays armed: it answers
the 114/136 px case, which is far larger than 50 px of anchor can absorb.

**2026-08-18 — the condition overlays' end-reconciler gains a rapid-end guard.** The re-issue was
built for one legitimate case — an overlay aging out at its 600 s lifetime — but answered EVERY
unintended end with a redraw, including one the engine failed to hold at all (the rail's canary case:
a long-lived tab that has exhausted media-element creation fails sprite creation inside the engine).
That failure cycled draw→instant end→redraw for the rest of the session, unbounded — found during the
2026-08-17/18 client-lag investigation (`import-staging/SHOP-LAG-INVESTIGATION.md`) as the module's
one unbounded event loop. The guard classifies an end younger than `rapidWindowMs` (15 s — nothing
legitimate ends that young without registering intent) as a strike; at `rapidLimit` (3) the
ended-hook's redraw pauses for `cooldownMs` (5 min), warning once per trip. **The pause gates only
the ended-hook echo** — mutations and sweeps redraw through the sync path, so a healthy engine heals
at the next real event and a broken one costs one draw per event instead of a continuous cycle.
Knobs + reverts in §5; keeper §14 pins tolerance (two rapid ends redraw), the trip (third stays
down, one warn), and the pause's scope (a real mutation still redraws).

**2026-08-17 — the near band's tracer cut is floored at 15ft; the point-blank backwash goes (user
ruling: "I don't want this tail").** The field report: close shots occasionally drew a backward tail
out of the shooter's back, and asked what it represented. Decoded rather than guessed (leftmost lit
column per frame vs the ranged template's 200 px start anchor, all ten installed band files): the
**05ft cut** of BOTH mapped bullet families bakes the artist's whole point-blank muzzle event, whose
backwash extends **114 px (bullet.01) / 136 px (bullet.02) BEHIND the anchor** — two-thirds of a grid
square rendered out of the actor's back, since span draws anchor at the shooter. Every 15ft-and-up
cut is clean to within 4 px. So the tail "represented" nothing the module asked for — it is baked
art, served only when the aim distance lands in the nearest band, which is why it was occasional.
The fix is one resolver (`tracerSpanKey`): within the nearest band the DRAWN file is the
band-addressed 15ft cut (the engine stretches a ranged cut down without complaint), with the plain
family key as the tier-fallback; the ARRIVAL clock stays keyed to the true distance — timing is
physics, the file choice is a look call. `TRACER_NEAR_BAND_FLOOR` = "15ft", **revert null** (the
engine's own five-band pick returns, backwash included).

**2026-08-17 — the arrival family leaves the shot's shared sequence; the engine's start-up floor is
measured and compensated.** The reported desync ("sound, then late visuals") was instrumented before
it was touched (`tests/_probe-fx-phase.mjs`: sink-inside-timer audio stamps vs `createSequencerEffect`
vs first-frame, idle and under a 65 % main-thread load injector). Three findings, in the order they
overturned the working theory: ① the engine consumes a section's `.delay()` through `setTimeout` too,
so the earlier "engine clock vs timer clock" framing was wrong — both media sit on the host timer;
② the impact AUDIO was the faithful clock all along (fires on its band-table nominals within tens of
ms in both regimes), while the drawn round's MARK — then a section inside fxShot's multi-section
sequence — reached the engine a median **+657 ms idle / +781 ms load** after its own audio, with
rounds 2–4 of a burst clustering on one instant; ③ a bare one-effect control sequence overshoots its
nominal by a tight **~175 ms** — the engine's pre-timer floor — so the embedded path was paying the
floor **plus ~450 ms of the engine's serial section walk**. Two changes follow. The hit confirmation
is issued **standalone through `fxHitMark` for every round** (the refused-round path was already this
shape and already fast; fxShot threads the settle name and the resolved travel through it, and
`impactDelayMs` keeps reporting the NOMINAL arrival the tail arithmetic reasons in). And the measured
floor is subtracted from the arrival delay at both standalone arrival sites (`SEQ_PRESTART_COMP_MS`
175, revert 0 — the mark, and the hit spray while it existed), floored at zero. Re-measured on the same instrument: first-frame
minus audio-fire **median +10 ms / p95 +14 ms idle; median +82 ms / p95 +238 ms under the injector**,
with the residual excursions picture-early — the forgiving direction. ⏪ The candidate designs this
measurement killed: co-scheduled `.sound()` sections (a sound section is just its own timer plus an
audio start — same asymmetry) and slave-audio-to-picture (it would slave the good clock to the bad
one). Pellet arrival marks still ride the shared sequence; whether they need the same treatment is a
shotgun-leg question for the re-measure, parked in §8.

**2026-08-16 — the pattern's band edges are the WEAPON's; the width wheel is retired; a scatter says so
out loud.** Three changes, one reading of the book (text-layer verified, memory
`reference-shotgun-pattern-table`). ① The shotgun table is Core **p.109**, not p.108 — every citation
that pointed at the table is corrected, and the ones that point at the grenade table or the cover rule
(genuinely p.108) are left alone. ② The table prints its pattern **against the range bands**, and the
bands are defined per weapon on p.99 — Close a quarter of the weapon's Long range, Medium a half, Long
the full range. So `spreadBandSpec` stops hard-coding 6 m / 25 m and takes a range: Close·PB to
`max(1 m, range/4)`, Medium to `range/2`, Long past the full range. A caller that names no range keeps
the old fixed edges as a **compat path**, so an in-flight payload or a rangeless weapon degrades to the
corridor it always drew rather than to nonsense. ③ **The width wheel is retired**: the book gives one
width per band, so width is a function of where the corridor is pointed and never a free knob. The
per-load `spreadWidth*` overrides and the 1 m floor stay; the revert sits in one block at the wheel site.

| Ruling | Value | Why |
|---|---|---|
| band edges = fractions of the weapon's range | `spreadBandSpec(distanceM, widths, rangeM)` | p.99 defines the bands per weapon; the table prints the pattern per band. Fixed metres were one gun's answer applied to every gun |
| the range travels as ONE field | `spreadRangeM` on the payload, stamped at the seam | four readers (preview, plant, scatter re-derivation, fx corridor sweep) must measure against one number or the ghost and the region part company |
| no range named ⇒ the OLD edges | `SPREAD_LEGACY_CLOSE_EDGE_M` 6 / `SPREAD_LEGACY_MEDIUM_EDGE_M` 25 | a compat path, not the rule: absent must not collapse every band onto Close or push every shot to Long |
| past full range the **Long row continues** | the ladder saturates | ⚠ an **interpretation**: p.99 names an Extreme band, the shotgun table prints no Extreme row, so the pattern out there is unstated. The last printed row continues rather than a fourth width being invented |
| ⏪ the plain wheel does **nothing** | `widthBiasM` deleted | no book behind it. A plain wheel now reaches core's zoom, as it does outside the gesture |
| what survives the retirement | `spreadWidth*` per load, `SPREAD_MIN_WIDTH_M` = 1 m | both are the book's: the load's printed widths, and the narrowest band it describes |
| a missed pattern **announces itself** | `ui.notifications.info` at the seam, one per pattern | user ruling: *"or just some way to let the player know it's behaving as intended"*. A scattered centre is indistinguishable from an ignored aim from the shooter's seat. Raised where the two faces are rolled — the earliest point one client knows both MISS and the drift, and it is the FIRING client. Same `{dir}, {dist}m` idiom as the card's own scatter line |

**2026-08-15 — the condition sweep moves behind the engine's own wipe (the scene-switch race).**
Found chasing a walkthrough-suite pageerror that blamed an unrelated effects.js line; the measured
truth (import-staging/AUDIO-PAGEERROR-DIAGNOSIS.md): on EVERY scene load Sequencer's debounced setup
tears down every live effect, and the overlay sweep riding raw `canvasReady` drew its rings straight
into that wipe — an overlay caught inside its asset load was destroyed mid-`activate`, throwing an
uncaught error out of the engine (its `_initialize` resolves the play promise *before* rethrowing, so
no caller-side `.catch` can hold it) and silently eating the ring until the next reconciling event.
Latent since the overlays shipped (2026-08-12); real tables MORE exposed than the rig.

| Ruling | Value | Why |
|---|---|---|
| the sweep rides the engine's signal | `sequencerEffectManagerReady` | fired at the tail of `initializePersistentEffects` on every load — strictly after the wipe that was killing the redraw |
| `canvasReady` is a fallback, not the path | generation counter + `CANVAS_SWEEP_FALLBACK_MS` (3000) | only a host where the signal never comes falls back — and such a host runs no wipe to race |
| ⏪ the `sequencerReady` catch-up is RETIRED | one line out (revert recorded at the site) | the verify pass caught both first-load sweeps drawing ~1 ms apart — the engine registers a drawn effect only after ~140 ms, so the second sweep's census read "missing" and every marked figure joined wearing TWO rings (4/4). `sequencerEffectManagerReady` fires on the first load too, after the wipe, so one drawer serves everything; a host without the signal falls to the generation-counted fallback, which races nothing |
| the residual window is named, not hidden | §8 | a canvas torn down mid-load can still destroy an effect mid-activate inside the engine; no registration order on our side closes it |

**2026-08-15 — the transport becomes a SCORE: one datagram per payload, every client performs
locally. Ruled 2026-08-14 ("go on 2"), built 2026-08-15.**
The recurring live-table desync ("the animation and sound being out of sync, and the effect appearing
laggy") was structural, not a tuning error: one shot was delivered over THREE unrelated transports —
core's `playAudio` per sound, our own datagram per flash, Sequencer's socket per sprite — each with
its own latency, so no two elements of one shot could be promised to agree on a remote client. The
fix is the model the sync talk proposed: broadcast the *payload* once and let every client perform
the whole show from it.

| Ruling | Value | Why |
|---|---|---|
| one hop, before the show | `MSG_SCORE` emitted from `fxWeaponFired`, after the bails and the turn | skew between clients becomes one constant offset of the whole performance (network latency on one datagram) instead of a per-element scramble; a payload the rail will not draw is never announced |
| everyone performs | `fxWeaponFired(payload, { remote: true })` on receipt, scene-gated | the same seeds, cadence and draws — determinism off the payload's own fields is the property the whole file already enforced (fxSeedOf) |
| sprites go local | `.locally()` inside `_held` — the ONE site | a new element cannot silently ship double-drawn (engine-broadcast AND remotely performed) |
| the burning ground opts out | `_held(effect, { shared: true })` | its `maxLive` census and late-joiner replay live in the engine's manager; per-client copies would give every client its own cap arguing over different flames |
| audio goes local | `sfx(..., false)`; `fxHitSound({ broadcast: false })` from the rail only | each client's audio rides its own clock, in phase with its own sprites — the skew is dead by construction. Apply seams keep broadcasting (one client, no remote performance) |
| the flash datagram dies | `MSG_FLASH` emit + handler retired, constant kept | each client computes the identical hold and pulse from the identical payload; the 2026-08-13 holdMs-on-the-socket rule is moot |
| the turn stays singular | `remote` gates `faceTarget` | the rail's one document write belongs to the firing client; a remote GM would double-write the rotation |
| drops stay per-client | the §4.1a rule, unchanged, per performance | each performer drops what ITS event loop cannot afford; the score defines nominal timing, each client plays it as well as it can |
| revert | re-emit MSG_FLASH + flip the audio flags + drop `.locally()` (`git log -S MSG_SCORE`) | recorded at each site; only meaningful as a set |

**2026-08-14 — the shell's look is re-ruled from the LIVE table, and two 2026-08-11 calls flip.**
The two look calls flagged "wants eyes" got their eyes, in real play, and both went the other way. The
report: *"the pellets are too small, you can only really see them once they've reached a certain
distance from the weapon"*, the dust rings *"leave large dust clouds on hit that don't look good"*, and
of the whole current look, *"previous shotgun designs were better and more powerful looking."*

| Ruling | Value | Why |
|---|---|---|
| ⏪⏪ the dash restore | `dashSquares` 0.7 → **1.0** | the original fan's own value, not a new guess; also the near-muzzle half of the report — at 0.7 a pellet's lit streak drew under the 1.9-sq muzzle flash for its first squares |
| the size jitter tightens with it | `sizeFraction` 0.25 → **0.15** | at ±25 % on 0.7 the smallest pellet (0.53) grazed the 0.5 "reads as dirt" floor; at ±15 % on 1.0 the six draw 0.85–1.15, all above the original size, variety read intact |
| ⏪⏪ the arrival goes dust → fire | `PELLET_ARRIVAL` = `explosion.01.orange`, 0.45 sq, 550 ms | put to the user as a conscious razor override — small fireballs at the pellet endpoints — and **ratified**. This is what "the arrival fireballs were GREAT, scaled down" always named; the dust ring was the stand-in |
| the razor's concern survives | the `entry.groundFire` gate is unchanged | the incendiary shell still draws no arrival mark — its persistent flames stay its distinct signature and no load gets two arrivals on one square |
| the key was decoded, not named | blooms at 400 ms of 1367 ms | `explosion.05` rejected on the clock (bloom at 1333 ms), `fireball.explosion` on scale (4 s spell centrepiece) |
| reverts | `0.7` · `0.25` · the dust pair | each one field, recorded at the sites |

**2026-08-14 — the held burst light PULSES, on the user's own design. Ruled: *yes*.**
The 2026-08-13 hold fixed the lighting-rebuild hitch but flattened the read — *"just a light that stays
on while the burst comes out."* The user's counter-proposal is the shipped mechanism verbatim: *"created
it and simply turned it on and off as many times as we needed, then deleted it."* One persistent source
per burst (the perf win stays — no source add/remove), its INTENSITY driven as a square pulse: rest at
`floor` 0.35, pop to full for `popMs` 90 as each round arrives. The pop is stamped by the re-point
branch, so it tracks the loop's real cadence rather than a metronome and can never strobe out of phase
with the lances on a slow client. Cost, stated honestly: two lighting sweeps per arriving round
(floor→full, full→floor) where the flat hold spent zero — against the retired per-round transport's ~260
sweeps and 30 source builds per 30-round burst. The applied-equality skip keeps every frame between
edges a no-write. ⏪ Revert `MUZZLE_BURST_PULSE.enabled: false` restores the flat held glow; the
2026-08-13 hold ruling is otherwise intact underneath.

**2026-08-14 — a declared corridor sounds its own victims at the rounds' arrival, not at the confirm.**
User ruling, verbatim: *"for every bullet that successfully hits the target… the flesh hit sound is
made. Not when apply damage is hit."* A corridor fires at an aim point, so the impact-audio plan's
target-token gate correctly answers null for it — and until this, corridor victims were sounded by the
APPLY seam at the confirm click, late by the whole action. `patternAudioPlanFor` now sweeps the
corridor once per payload at fire time: the geometry is the plant's own answer (the declared record, or
the same miss re-derivation the plant runs, via the relocated `spread-geometry.js` sites), the footprint
is the same ray polygon the region is built from, the occupants take the same naked-wall exemption
the confirm applies, and each victim is sounded at **its own fraction of the crossing** — the sound
rides the round, not the corridor's end. Issued from the fan-out per shell per victim, outside the drop
branch (audio budget, not tracer budget), capped by `HIT_SOUND_MAX_PER_PAYLOAD`. The pattern's apply
seam goes quiet in the same stroke (`fxSilent` when `patternFlowOwns && combatFxEnabled`), so the
confirm can never sound the same bodies twice. What the sweep cannot know at fire time — armour,
penetration, a figure that walks in before the confirm — it does not guess at: it sounds what the
rounds crossing the corridor struck, the same information the tracers already draw.

**2026-08-14 — the rail preloads everything it can draw or sound, at ready.**
From the live table: a just-swapped video asset's first draw pays its fetch+decode ON SCREEN, so the
audio lands on time while the picture arrives late (clock domain 2 of the sync taxonomy). The manifest
(`fxPreloadManifest`) is collected from the **live spec objects** — never a hand-list — so a re-pointed
key is preloaded the moment it is authored; a second copy of "which keys exist" is how a preloader
silently stops covering the thing that was just changed. Sequencer keys go through
`Sequencer.Preloader.preloadForClients` (present keys only, `fxDbEntryExists`-filtered); sounds through
`AudioHelper.preloadSound` with the `game.audio.preload` fallback. Fire-and-forget from
`registerCombatFx` — a preload that fails must never delay ready or the first shot; the worst case is
exactly the old behaviour.

**2026-08-14 — the corridor geometry moves to a pure home, and the lesson that cost an hour.**
`declaredSpreadAim`, `spreadAttackOutcome` and `scatteredSpreadCorridor` relocated verbatim from
`damage-hooks.js` to the new `module/combat/spread-geometry.js` (with `areaOcclusionTest` landing in
`area-shapes.js`), because both rails now read them and `effects.js` importing `damage-hooks.js` would
be a cycle. ⛔ **The binding lesson, permanent:** the first cut replaced the moved functions with
`export { … } from "./spread-geometry.js"` — which re-exports but creates **no local binding**, so
every in-file caller threw `ReferenceError` and every pattern placement was dead on the live tree for
about an hour. The fix is the scatter-table idiom: a real `import` line plus a **bare** `export { … }`
of the local bindings. The FX keeper now carries a permanent cross-file binding-guard leg so this
failure names itself instead of surfacing as a mystery `ReferenceError` three suites away.

**2026-08-13 — the muzzle flash's LIGHT is scoped to the burst, not to the round. Ruled: *yes*.**
The presentation profile named this the most hitch-shaped cost it measured. The flash is a real light
source, and core recomputes the scene's lighting whenever one is added, changed or removed — so the
per-round transport asked for a full sweep on every frame of every round's envelope, plus one at each
end of it, and because the envelope (five frames, ~85 ms) is shorter than most classes' cadence a burst
genuinely destroyed and rebuilt its source set once per round. Order of 30 builds and ~200 sweeps for
one trigger pull.

A burst now opens **one** source set, ramps it in on the first round, **holds** it at full for the
burst's own span, and decays it out at the end; every later round of that burst only re-points it. While
the light is held the intensity does not move, so the frame driver writes nothing and asks core for
nothing — the whole burst costs the ramp, the decay, one build and one teardown.

| Ruling | Value | Why |
|---|---|---|
| one light per burst | `MUZZLE_BURST_LIGHT.enabled = true` | ~30 lighting sweeps per burst → 1 build + 1 teardown and a handful of ramp/decay frames |
| the span | `burstLightHoldMs(shots, cadenceMs)` = `(shots − 1) × cadence` | first round's start to the last round's; the envelope's own decay then carries it past the final round |
| a single shot is untouched | `minRounds = 2` | one round is still one envelope with one light, frame for frame identical to what shipped |
| **⚠ the trade, accepted not hidden** | the strobe becomes a **held glow** | the room is lit once and stays lit until the firing stops. What still pulses is the per-round muzzle **sprite**, which is completely unchanged — every round draws its own lance |
| a held light is bounded | `maxHoldMs = 8000` | a leak bound, not a look call — a corrupt round count must not hold a source open indefinitely |
| the span rides the socket | `holdMs` on the flash datagram | every client holds its copy for the same time, or a burst strobes for watchers and glows for the shooter |
| revert | `enabled: false` | restores the per-round strobe with no other edit |

**2026-08-13 — the burning ground's budget is trimmed. Ruled: *yes*; ⚠ the numbers are the build
lane's proposal and the user may re-tune them by eye.**
A live flame is a looping sprite the profile put at roughly **0.36 % of a frame's budget at 60 Hz**, for
as long as it burns, forever, whether or not anyone is still watching that square. Two constants carry
that standing cost — how long one flame is paid for, and how many are paid for at once — and both are
look calls rather than measurements, so both are trimmed rather than re-derived.

| Ruling | Value | Why |
|---|---|---|
| a flame burns for | ⏱ **25 000 ms** (⏪ was **45 000**) | the **"stayed burning" requirement still holds at 25 s** — that is several combat rounds, and a table still sees the ground go on burning after the shot. Still a cap, still not forever |
| a scene may hold | ⏱ **12** flames (⏪ was **24**) | three full payloads' worth (`maxPerPayload` 4), so an ordinary exchange never reaches it; a scene that does drops its **oldest**, which is the right way round |
| the fade is unchanged | `fadeOutMs` 2500 | now 10 % of the life rather than 5.6 % — still a burn-**down** at the very end, nowhere near the 28 % that produced the original report |
| ⚠ the numbers are not signed off by eye | both are one field | a veto costs one edit each; the previous values are recorded at the constants themselves |
| ⭐ and the trim exposed a real leak in the cap | the cap is now applied **twice** per placement | The pass before a placement is queued can only end what already **exists**, and every placement here is delayed by the rounds' arrival time — so several bursts landing inside one delay all slipped past a cap that correctly knew it was being exceeded. Measured on the rig once the cap was 12: **13 burning against a cap of 12**. (Invisible at 24, where the leg only ever queued 20 and never reached the cap at all.) The cap is re-applied at the moment a placement's own flames exist, which makes it eventually-consistent. ⚠ It errs **low**: back-to-back bursts settle *below* the cap rather than at it, because what a pass can reach is the older flames and not the ones still arriving — the newest shot is always the one drawn, which is the ruling this cap serves. |

**2026-08-13 — a condition overlay is drawn AND ended by each client alone.**
The open call raised the same day (§8) offered two answers: play locally, or nominate one client to
draw for everyone. **Ruled (a), locally.** The reasoning is that the file is a reconciler, not a
broadcaster — every client already computes the same answer from the same public condition state, so a
push is not sharing information, it is a second client asserting the same fact a second time, and the
screen shows one ring per connected client. Option (b) halves the drawing work but makes what a table
sees depend on who happens to be logged in, which is a worse property than the cost it saves. The half
that is easy to miss: `.locally()` on the draw is **not enough on its own**. `EffectManager.endEffects`
pushes by default too, so one client's sweep would reach across and end a copy another client is still
reconciling against; that client registered no intent for it, reads its own effect vanishing as an
expiry, and draws the mark straight back — which is exactly how deleting a burning figure could leave a
ring behind with two GMs online. Both ends had to move together.

| Ruling | Value | Why |
|---|---|---|
| the draw is local | `.locally()` on the effect section | with the section's user list holding only the caller, Sequencer skips the socket entirely (`push` is computed from exactly that) |
| the end is local | `endEffects({ name }, false)` | the mirror of the above; a pushed end cancels another client's copy and triggers its re-issue |
| the stamped name is **unchanged** | `cp2020-augmented.statusfx.<tokenId>.<rowId>` | every client draws the same name for the same figure — they no longer collide because they no longer share a canvas |
| not option (b), a designated drawer | — | the picture would depend on who is connected |
| proof is two real sessions | keeper §11 | one ring per canvas, its own, zero on both after the delete — counted, not reasoned about |

**2026-08-13 — ⏪ the aim wheel sets WIDTH, and the width is the table's to set.**
⏪⏪ **SUPERSEDED 2026-08-16 — the width wheel is RETIRED** (see the entry further down). The entry
below is kept as the record of what was built and why; the plain wheel no longer moves anything, and
`widthBiasM` no longer exists. Shift+wheel = reach and the `SPREAD_MIN_WIDTH_M` floor both survive.
The user, watching the gesture: *"shotgun region placement scroll wheel lengthens instead of widening.
It should go meter by meter."* Two decisions in one sentence. **What the plain wheel does**: the
corridor's width, ±1 m a notch — which is also what the suppressive lane's wheel has always done
(`suppressive-placement.js` sets `state.widthM` on a plain wheel), so the two previews now read the same
way under the same finger. The reach fine-tune the plain wheel used to do moves to **shift+wheel**,
unchanged otherwise. **And that width is a HOUSE OVERRIDE**: the book gives one width per band (Close
1 m / Medium 2 m / Long 3 m, or the load's own) and the table may now say otherwise for one shot, so the
readout marks it (`SpreadWidthHouseMark`) rather than letting a set width pass as the source material's.

| Ruling | Value | Why |
|---|---|---|
| plain wheel = width | `widthBiasM`, ±1 m a notch | the user's own words, and the suppressive preview's existing gesture |
| shift+wheel = reach | `reachBiasM`, unchanged behaviour | the fine-tune still has to exist; it stops being the default |
| the width floor | `SPREAD_MIN_WIDTH_M` = 1 m | the book's own narrowest band. Below it a corridor is a line no figure can stand inside — a shot that silently hits nobody |
| band + damage stay **reach**-derived | untouched | the ruling is the corridor's geometry, not what a shell does to whoever is in it |
| the override is **per aim** | both biases live on the gesture's state object | a corridor widened for one shot must not widen the next |
| the suppressive lane is **not** in scope | no `widthBiasM` there | it already had the gesture; nothing was asked of it |

**2026-08-13 — ⏪ the apply moment comes back: a declared corridor ends in a card, not in damage.**
The 2026-08-11 gesture ruling moved the aiming to the front of the shot, and the build read "the
resolution opens at the animation's content end" as *the resolution runs there* — so a declared
corridor applied its own damage the moment `presentationSettled` returned and nobody was left to
press anything. §8 recorded that as a decision rather than a surprise, with the alternative branch
written down. The user ruled for the alternative: **restore the apply moment.** The wait is
unchanged; what happens after it is a card. `_placeSpreadZone` now posts
`templates/chat/spread-resolution.hbs` — the corridor's own band, width, banded formula and shell
count, one row per figure the corridor caught (in pattern / behind cover — exempt), the p.109 basis
in one line, and one `.cp-confirm-spread-zone` control. That is the SAME control the guessed-corridor
card carries, deliberately: one dispatch (`registerDamageHooks`), one relay to the active GM
(`_claimAreaConfirm`), one card-lock, and no second code path to keep in step. The region stays on
the scene until the press resolves it, so the reader is asked about a corridor they can still see;
an unpressed card does not make it immortal, because the round-advance and wall-clock expiries it
already had still collect it. Both cards are read through one occupant reader
(`_spreadPatternOccupants`), so the rows a reader pressed on and the figures the resolution damages
cannot disagree about the same corridor.

**2026-08-13 — the death save is a per-TURN cadence, not a per-hit one (CP2020 p.104, printed text).**
`_applyAreaHitToToken` posted a death prompt after *every* shell that got through on a Mortal figure,
so a three-shell burst asked the table for three death saves in one moment of the fight. The printed
rules give the two saves two different clocks: Stun/Shock is "every time a character takes damage,
he must make a save" (per damage event — kept, unchanged), while Death is "a new save required every
turn that the character remains untreated… Each turn, you must make another Death Save". So an
application BATCH — a burst of shells, or a blast's concussion plus the fragments it throws — owes at
most **one** death prompt per body, and the recurring per-turn one is left to the cadence that
already owns it (`save-rolls.js`, world setting `autoDeathSavePerTurn`, which honours `stabilized`).
The batch is keyed by TOKEN id rather than actor id: an unlinked token's synthetic actor shares the
world actor's id, and an actor-keyed set would silence a prompt a second body is owed.

⏪ **Amended 2026-08-13 — at Mortal it is BOTH saves, not the death save alone** (user ruling: *"both"*).
The batching above was right and the *pairing* was wrong: this flow posted the death prompt and stopped,
while the single-target rail has always posted the pair at Mortal (`save-rolls.js postSavePrompts`, on
p.99 — the stun save governs whether the body stays on its feet, the death save whether it survives at
all). So a figure shot to Mortal by a pattern or a blast was never asked whether it was still conscious.
`_postWoundSavePrompts` now emits both there, on the two clocks unchanged: **one** death prompt per
application batch, **one stun prompt per damage event** — so a three-shell burst on a Mortal figure owes
one death save and three stun saves. Death is asked first, in the single-target rail's own order.

**2026-08-13 — a shot fired at oneself is drawn as a point, not refused.**
User report: firing at your own token raised the engine's own
`stretchTo - You are stretching over a distance of "0"`. The constraint is the engine's: a stretched
element resolves its **file by distance**, so a zero-length ray has no clip to pick — and because the
complaint comes out of the middle of a builder chain, it took the WHOLE sequence with it. A self-shot
drew nothing at all: no streak, and no flash or impact either.

| Ruling | Value | Why |
|---|---|---|
| a self-shot is a legitimate action | classified, never refused | the mercy shot is a thing that happens at this table; a presentation rail does not reject a table's move |
| the question is asked **once, about the geometry** | `isSelfShot(from, to, gridPx)` in `fxShot`, reported as `out.selfShot` | one place a reader goes; no way for one span element to be guarded while a sibling is missed |
| **span** elements are skipped | the volley sprite, the stretched streak, the travelled dash, the pellet fan | there is nothing meaningful to draw along a ray of zero length |
| **point** elements still play | muzzle flash, impact, sounds, ground fire | the action still reads at the table; only the travel is gone |
| the threshold | `SELF_SHOT_SQUARES` = 0.25 squares | inside the shooter's own figure, and above the few pixels of span an aim REBUILT from an angle and a reach can leave |

⭐ **Survey of the other span-shaped operations on this path, since a zero ray reaches all of them**:
`muzzlePoint`, `pointAlong` and `faceTargetRotation` already return the origin (or null) at zero length;
`missEndpoint`, `pelletEndpoints` and `smokePuffPlan` already floor their divisor with `|| 1`;
`rotateAbout` returns the origin unchanged; and the hit spray (since removed) already tested
`from ≠ at`. **Nothing else needed a fix** — `stretchTo` was the only operation that
resolves an ASSET by distance, which is why it was the only one that failed rather than degrading.

**2026-08-13 — the lasting-damage flags speak core's vocabulary too.**
User report: a figure set on fire wore the ring and had **nothing** in its Active Effects. The two
lasting-damage engines kept their state in module flags (`fireDotState`, `dotState`) and nothing ever
toggled core's own `burning` / `corrode`, so no ActiveEffect document existed. Everything reading the
FLAG agreed with everything else — this rail draws off **both** roads, which is exactly why the picture
looked right — while everything reading `actor.statuses` saw an unhurt figure.

| Ruling | Value | Why |
|---|---|---|
| the apply **raises** the core condition | `save-rolls.js mirrorDotStatus(target, "burning"\|"corrode", true)` after the flag write | one mechanism should not speak two vocabularies, only one of which anything else understands |
| the **tick** lowers it, and only with the LAST marker | at the two prune sites in `_runOverTimeTick`, on the branch where the flag is unset | a body burning at a second location is still burning; clearing on any expiry would take the mark off it |
| the toggle is **guarded on current state** | `actor.statuses.has(id) === active` → no-op | a re-ignited burn re-applies every turn; without the guard each one is a document write for no change, on a path the busiest hook in the module is listening to |
| the write lands on the **actor handed in** | the token's synthetic actor for an unlinked figure | the status belongs to the body that is burning, not to the world actor whose id it shares |
| this does **not** double the ring | the resolver asks whether ANY of a row's sources is raised | one condition arriving by both roads is still one mark — asserted |

**2026-08-12 — ⏪ the rings go UNDER the mini: "reference exact", and the darkness cost is accepted.**
The open call the ring rework left behind (§8, "needs eyes") came back the same day with one answer:
**reference exact**. So the four ring rows join the ground row below the tokens — `below: true`,
`aboveLighting: false` — and the rail's standing visibility ruling gives way for these five elements.

| Ruling | Value | Why |
|---|---|---|
| every row draws **below the tokens** | `below: true`, `aboveLighting: false` on all five | the user's answer; the reference draws its `Below` ring under the mini and that is what was asked for |
| the **cost is accepted**, not fixed | a ring on an unlit square is not drawn at all | below the tokens is below the lighting. The token's own core status icon is unaffected and still carries the fact, which is what makes the trade payable |
| the way back stays **one field per row** | drop `below`, restore `aboveLighting: LIT_SPRITE_ABOVE_LIGHTING` | if a table ever wants visibility over fidelity. The constant stays imported in `status-fx.js` unread for exactly this, and its import site says so |
| the `dead` row is **untouched** | already below | it was the first row to make this trade; the comment now records that it is no longer the only one |

**2026-08-12 — ⏪ the ring standard: condition overlays wear the reference's rim ring.**
User, on seeing the centered flame on the review target: it is "not going to cut it… the reference
has a sort of glass sheen effect with a fire spinning around the circular rim of the token" — then,
on the identified `shield_themed` family: **"All of our effects should look like this ring effect."**
Reversal of the 2026-08-11 unit's centered-flame/badge looks (their decodes and keys stay recorded at
§2a.2 history + per-row in status-fx.js).

| Ruling | Value | Why |
|---|---|---|
| every non-ground row is a **ring** | new placement family `ring`, concentric, no slot offset | the user's directive; the reference's own composition (its "On Fire" tiers are `shield_themed` fire rings) |
| burning = the reference's own key | `jb2a.shield_themed.below.fire.01.orange` | free tier carries the exact file the reference names; only the `_03` "Deadly" tier is patreon-gated |
| ring diameter compensates ink | scale = frame ÷ ink extent per decode | a ring drawn at frame scale sits inside the rim by its own padding |
| rings ride OVER the token, above lighting | `aboveLighting`, no `below` | visibility on unlit squares (the rail's standing ruling); `below: true` per row = reference-exact underlay — **left open at the time; ⏪ CLOSED the same day, below** |

**2026-08-12 — a referee can call in an arrival, and it hovers.**
The docket described a recorded reference: a marked rectangular area with caution marks and a
holographic border, an aircraft descending from off frame, a hover with roughly four circular pulses,
five figures unloading one after another, and an ending with the aircraft still on station.

| Ruling | Value | Why |
|---|---|---|
| the marked area is **rectangular** | 4 × 6 squares | from the reference. The tier's square zoning plate is stretched to it, and its border ink is thicker on the short sides as a result — stated, not smoothed |
| it **hovers, never lands** | the airframe's own element persists past the ladder | from the reference, and it is what makes this a long-lived element rather than a one-shot |
| **four** rings | `pulseCount: 4` | from the reference |
| **five** figures, **one after another** | `figureCount: 5`, `unloadGapMs: 700` | from the reference. Five distinct instants and five distinct places, never five copies of one |
| the sequence ends with it **on station** | the ladder ends; nothing takes the hull down | from the reference. A second use of the control sends it back up |
| ⛔ **the figures are SPRITES, not documents** | zero document writes, asserted | build-lane scoping call. Real figures are a document feature with its own questions; a presentation rail does not half-build one. **Flagged for the user — §8** |
| the entry is **one referee button on an existing group** | `cp-tt-land` on the token group | the df-active-lights idiom the radiation and cover tools already use. Gated at render AND in the handler AND in the API |
| the button is **the opt-in** | no new setting | placement is consent; the master `combatFxEnabled` still governs |

⚠ **Two keys were picked by name and both were wrong** (§2b.4), and both were caught by looking at a
rig capture rather than by reading. `template_circle.out_pulse.*.bluewhite` is **a ring of musical
notes**; `wind_stream.white` is a full-bleed field of **horizontal** streaks. Standard §A/4 exists for
exactly this, and it had to be paid twice in one unit.

⭐ **Engine finding: shapes draw from their TOP-LEFT.** `drawRect(offset.x, offset.y, w, h)` in the
installed build, and `anchor` is declared in the engine's typings but never applied to the RECT / RREC
cases — only ELLIPSE is centre-drawn. Half the body, negative, in grid units, at one site.

⚠ **The hover is silent, and that is a recorded gap rather than an omission.** The library was measured
(§2b.6); one clip fits the descent beat and nothing in it is a station-keeping bed. No audio was sourced
for this unit, per the docket.

**2026-08-12 — a figure wears what is wrong with it, for as long as it is wrong.**
The docket asked for persistent overlays on every condition the system applies, auto-applied whenever
the condition is on the figure, with the ones that do not read across from the source material adapted
**with** the user rather than invented.

| Ruling | Value | Why |
|---|---|---|
| ⭐ **Detection reads BOTH roads, and the module's own flags are the half that actually fires** | `statusMarkersOf({statuses, flags})` — core condition ids **and** `flags.cp2020-augmented.*` marker arrays | The base system registers **no** status effects at all (§2a.1, counted), so a token carries core's default list — and the module's lasting-damage engines do not use it: burning lives in `fireDotState` and armour degradation in `dotState`, neither of which is a status. A build watching `actor.statuses` alone would have drawn nothing for the two conditions the request named first. |
| **A flag counts as raised only when it holds a live marker** | non-empty array, or a non-empty object | The engines write `[]` and unset the key at different points in their own teardown; treating "present" as "raised" leaves a mark up for a burn that finished. Asserted both ways in the keeper. |
| **Five rows ship; every other condition is a call, not a guess** | §2a.1's table — 11 markers recorded with detection source and no look | The instruction was to adapt the non-obvious ones *with* the user. A picture invented for "addicted" or "wound state" is precisely what that forbids, so those sit in §8. Each is one row when a call arrives. |
| **`unconscious` is the stunned row, not a row of its own** | `statuses: ["stun", "unconscious"]` | This engine's stun outcome IS `unconscious` — the failed stun check toggles it and the recovery check lifts it. Core's own `stun` is watched beside it so a hand-marked figure reads the same. Whether the two deserve different looks is an open call. |
| **`dead` suppresses `stunned`** | `suppressedBy: "dead"` | They genuinely stand together: the applicator sets `dead` while the stun check had already set `unconscious`. Stars over a body is noise. |
| ⏪ **Not `persist()`** | `attachTo` + `duration` + a stamped `name`, re-issued on expiry | Sequencer's own persistence writes the effect into the **scene's flags** — a document write from presentation, which this rail does not do (§9 G/22). Measured: an attached, named, duration-bounded effect leaves `scene.flags.sequencer` with **zero** keys and is still queryable and endable. The only thing given up is a redraw on reload, which `canvasReady` does anyway. |
| ⭐⭐ **The load catch-up hangs on `sequencerReady`, not on `ready`** | measured order: `canvasReady` +0 ms → `ready` +12 ms → `sequencerReady` +677 ms | Two different failures, one leg. `canvasReady` fires during setup, so the listener is registered too late to hear the load that installed it — the known register-plus-catch-up shape. But a catch-up at `ready` is too EARLY: `sequencerActive()` is already true there, so the sweep does not bail, it queues against an engine that is not up, and the work is silently lost. The reload leg failed for both reasons in turn before it passed. |
| **Slots belong to rows, not to draw order** | `statusFxOffset(id, widthSquares)`, pure | A figure that gains a third condition must not shuffle the two it is wearing. Reordering `STATUS_FX_ROWS` is the only thing that moves a mark. |
| **Badges measure from the figure, not from the grid** | `badgeRise` above `tokenRadiusPx` — y −0.80 at 1 square, **−1.30** at 2 | A fixed grid-unit rise puts a badge on a 2×2 figure's chest. |
| **The acid row is recoloured, and says so** | hue −120 / saturate +0.15 / brightness 1.0 over `bubble.002.001.loop.blue` | Asset-native first (§9 A/3) — but the free tier's only true bubbling loop is blue, and the alternative was a green clip with the wrong motion. One field reverts it. Unsigned look call, §8. |
| **Everyone sees them** | no GM gate anywhere | State visibility, not a secret: every shipped row's condition is already public (core draws its own icon for all clients, the lasting-damage cards post to chat). The survey found **no** GM-only condition on this system to mirror. |
| **The bench specs' "no live effect" restore leg now excludes this prefix** | `cp2020-augmented.statusfx.` filtered out in `review-bench-smoke` and `b1-seam-payload` | That leg exists to catch a muzzle or tracer that never ended. An overlay is *supposed* to still be there, so a legitimately burning figure would have failed it for doing its job — which is exactly how it was found. |

**2026-08-12 — a landed round makes a noise, and the rail is what makes it.**
The docket asked for impact sounds differentiated by what was hit, replacing a placeholder probe that
had been wired into the two SDP-decrement sites to prove the trigger seam.

| Ruling | Value | Why |
|---|---|---|
| ⭐ **The impact sounds on the ARRIVAL clock, from the rail — not at damage-apply wall time** | `hitSoundPlanFor` before the loop, `fxHitSound(kind, {delayMs: arriveIn, index})` inside it, beside the mark and the spray | The apply runs after `presentationSettled` by construction: for a burst that is the last round's tail, for a declared corridor it is whenever the GM confirms. An impact sounded there is not late by a frame, it is late by the whole action. The three elements that say a round landed — the mark, the spray and now the noise — hang on the ONE arrival this payload resolved (§4.2a), so nothing on one shot can disagree about when the round got there. |
| **The apply paths keep a leg, for the shots that never had an arrival** | `fxSilent` on `applyLocationDamage` / `applyVehicleDamageCore` / `applyVehicleDamageMM`, threaded through `applyAreaDamages`; set by `routeWeaponFiredToVehicle` and the pattern confirm (it was also set by the `_autoApply` route and its GM-side relay, both retired 2026-08-14 with the auto-apply feature) | A hand-resolved damage dialog, a vehicle-damage dialog and an area shell resolved on confirm have no shot behind them and nothing to be late for, so they play immediately. The flows that DID come off a shot say so and stay quiet — otherwise a five-round burst on a vehicle would sound five more impacts, all of them late. The flag is named for what it does, because its **other** user is the applies that are not impacts at all (burn/acid ticks, permanent-damage conversion, radiation doses, an ACPA pilot's overflow). |
| ⭐ **The personnel leg goes on `applyLocationDamage`, not on `applyAreaDamages`** | one call site per zone outcome, inside the shared seam | Found by reading the callers rather than by assuming: the hand-applied damage dialog calls `applyLocationDamage` **directly**, row by row, and never passes through `applyAreaDamages`. A leg one level up would have covered the automated flows — which are the ones the rail already sounds — and left the manual one, the whole reason the apply leg exists, silent. |
| **An un-indexed caller gets a tally from the element** | `HIT_SOUND_BURST_WINDOW_MS` 700 ms, refused past the cap as `skipped: "burst"` | The apply seams walk their rows in one synchronous loop and have no payload to count against, so N plays land in the SAME tick and phase into one smear. Tested on the raw argument, not on `Number(index)` — `Number(null)` is 0, which is finite, and coercing first made every un-indexed caller look like caller zero (measured: nine rows in one tick, all at one level). |
| ⭐ **The capture seam is consulted before the host's audio state** | `_setHitSoundSink` wins over the `locked` check | §9 I says the seam is applied first, and here that is load-bearing rather than tidy: a sink never reaches an audio device, and a headless keeper page is GENUINELY locked (it never produces a user gesture on the game document — the join click lands on the previous one). With the order reversed every driven leg would have been measuring the page instead of the element. |
| **A hit stopped by armour is silent on the apply seam, and audible on the rail** | apply: `penetrates && (netDamage > 0 ‖ cyberlimb structural > 0)`; rail: the round landed | Asymmetric on purpose, and the asymmetry is which seam can answer. Penetration exists only after the armour math, which is the apply; at the arrival the rail knows only what its own two draws know. Matching the picture is the point — an impact the eye is shown and the ear is not reads as a defect. |
| **The apply seam chooses its clip per ZONE, the rail per ACTOR** | apply: `routesToSdp` (via `applyLocationDamage`'s `cyberlimb`) ‖ `isFullBorg`; rail: `bearsStructuralSdp` | The same known limit the removed hit spray carried: the payload says how many rounds landed and never where, so a per-zone answer does not exist at draw time. Where it DOES exist it is used, so a round into a cyberarm sounds like the chrome it hit. |
| **The cap is the tighter one, not the mark's** | `HIT_SOUND_MAX_PER_PAYLOAD` = 4 (⏪ was imported from the hit spray's cap, removed 2026-08-28) | Thirty marks are thirty confirmations; thirty copies of one 0.16 s clip inside a two-second burst is one noise. Taken by import so the two move together rather than drifting apart. |
| ⭐ **A locked audio context is a skip, not a delay** | `fxHitSound` returns `skipped: "locked"` when `game.audio.locked` | **Measured on the rig 2026-08-12, and it is the defect the placeholder was reported for.** Until a client produces a genuine user gesture the three audio contexts do not exist (`game.audio.interface` and `.music` both read `undefined`), and core's `Sound#load` opens with `if (game.audio.locked) await game.audio.unlock;` — so `AudioHelper.play` hands back a promise that **never settles** on such a client. Two consequences, both observed: a caller that awaits it stalls outright (two probe runs parked for minutes on one play call), and a rejection arriving after the eventual unlock lands **outside** the synchronous try/catch that issued it. Skipping is also the right behaviour: a parked impact plays at the first click, not at the arrival. The play promise additionally carries a `.catch` naming the verb, the same discipline every fire-and-forget draw here follows. |
| **The delay is a timer, not a playback option** | one `setTimeout` before the `AudioHelper.play` call | Read from core rather than assumed: `AudioHelper.play` hands `game.audio.play` exactly `{volume, loop, context}` on the local path, and the receiving client's `playAudio` handler rebuilds the same three — a `delay` put on the object is dropped at both ends. One timer on the issuing client is enough **because the rail runs on one client**: it fires there and the broadcast goes out at the arrival instant, so every listener hears it then. |

**2026-08-11 (the bench walk) — a spread weapon is AIMED before it is declared.**
*"Shouldn't they have to place the pattern first, then they say how they'll attack?"* Raised against the
sequencing the walk saw: the animation played at the roll while the damage waited on a Confirm click,
and the corridor the damage used was drawn *after* the shot had already been declared.

| Ruling | Value | Why |
|---|---|---|
| ⭐ **The fire control enters placement, not the modifiers window** | one PIXI corridor + a DOM readout on the aiming client (`module/combat/spread-placement.js`); Esc or right-click cancels | A shotgun is an area weapon in the Core rules, so the corridor decides the band, the width and the banded damage — everything the modifiers window would otherwise ask about blind. Aiming *is* the declaration. Nothing is spent by it: the magazine is decremented inside the base system's fire methods, two steps further down, so a cancelled aim is a shot that never happened — asserted by value on `shotsLeft`, not by inspection. |
| **The shooter places it, and only the shooter sees it** | the ghost is client-local PIXI; the planted region keeps its GM-only visibility | The aim belongs to whoever is taking the shot, and it is theirs until they commit to it. Once planted, the pattern reverts to the existing semantics with no new rule: a client-local Graphics is invisible to the table by construction, so this cost no visibility code at all. |
| **The corridor is an angle and two reaches, not a point** | `angleDeg` · `reachM` (rail) · `lengthM` = reach + the aimed-at figure's half-width (plant) · `widthM` · `band` | One rotation basis, the rule this rail follows everywhere. Every consumer rebuilds the line off the shooter's figure as it stands, so a token nudged between the aim and the roll still fires along the line that was drawn. The two reaches are two different questions: the rounds are drawn to where the shooter clicked; the region is planted past it, because ending the polygon on a figure's centre puts that centre on its end edge and makes containment a floating-point comparison — the defect that once resolved a burst against a bystander. |
| ⭐ **The aim is resolved ONCE per payload and threaded** | `payloadAimPoint` → turn, ambience, smoke, burning ground, every `fxShot`, every refused round's hit mark | It was read four times from the same two tokens, which was harmless only while there was one possible answer. There are two now, and a declared corridor may be aimed short of a figure, past it, or at open ground — so a second reading is how the rounds cross one line while the region is planted on another. The fan-out reports what it used (`aim`, `aimSquares`, `aimDeclared`) for the same reason it reports its pacing. |
| ⭐ **Damage and animation are one event** | the plant awaits `presentationSettled(payload)` and resolves the pattern itself; no Confirm card is posted for a declared corridor | The Confirm click did two jobs — aim and resolve — and the ruling moved the aiming half to the front. What is left is "resolve now", which the roll already committed to, so it happens when the rail says the shot is over. On a client that did not draw the shot the same call takes its arithmetic route, which is the honest floor. This is what retires review finding F4's late-window complaint for this flow. |
| ⏪ **A shell nobody aimed keeps the card** | gated on `declaredAim`, recorded on the region | A payload with no corridor was planted on one the module *guessed* from the target axis. A guess is still shown to a reader before it resolves; a statement is not. Keeping the fallback is also what leaves the flow reachable from a macro or a keeper driving the roll directly. |
| **The band ladder is one pure derivation** | `lookups.js spreadBandSpec` / `spreadBandDamage`, read by the preview and by the plant | The arithmetic existed once, inside the plant, because nothing else needed it. Two readers is how a preview starts promising a width the plant does not honour. |

**2026-08-11 (the bench walk) — impact-family effects fire at ARRIVAL, and every hit keeps them.**
Reported in two halves against the MPK-9 and the Ronin: *"blood splashes and dust/impact marks play when
the round DEPARTS"* (worst on rifle and heavy, the classes whose round is visible longest), and *"hits
late in a long burst get NO blood at all"*.

| Ruling | Value | Why |
|---|---|---|
| ⭐ **A painted round has an arrival, and it is measured** | `TRACER_ARRIVAL_MS` — bullet.01 100/333/467/567/733, bullet.02 267/200/367/533/700, by band; fallback 400 | The impact was held back by `dashSquares > 0 ? dashMs : 0`, and four of the five shipped classes carry no dash — so the ordinary case confirmed its hit at the muzzle. `stretchTo` paints the whole line at once but the **asset** animates a head across its own frame, and the engine serves a different file per distance band, so the arrival is a property of the band. Decoded off the installed files at 30 fps: the first frame at which the leading lit column stops advancing (98 % of the clip's own maximum, which normalises each file's padding). Two short-band anomalies recorded rather than smoothed — §4.2a. |
| ⛔ **ONE derivation per payload, threaded** | `arrivalSpecFor(class, ammoKey, distSquares, volley)` → `{ms, source, band}` | The mark, the pellet arrivals, the spray, the burning ground and the tail floor all hang on this number. A second derivation is how the mark and the blood on one shot come to disagree. Resolved once in `fxWeaponFired` and handed down, exactly as the load key is. Keyed by the **tracer key**, so a load that replaces the picture (`slug` → `bullet.02`) is banded off the picture it was replaced with, with no branch. |
| **The tail takes it** | `presentationTailMs(class, ammoKey, volley, arrivalMs)`; rifle 933 → **1200** ms at the 30ft band, **1533** at 90ft; travelled classes unmoved | The mark is drawn most of a second later than it was, so a floor computed without that term opens the apply window over it — the silent, one-directional failure the standard's rule 15 names. Passed rather than derived because the arrival needs the shot's **length** and the function is pure. With nothing passed it returns exactly what it returned before, so a caller holding only a class and a load gets the old answer rather than an invented one. |
| ⭐⭐ **The impact family is off the tracer's budget** | `HIT_MARK_MAX_PER_PAYLOAD` = `MAX_FX_SHOTS` (30); blood keeps its own cap of 4 | The pacing rule refuses a late round **whole**, and it is right to — but a tracer is a sprite per pellet every cadence slot, while a mark and a spray are one sprite each at the far end of the shot, and they are the only thing that says the round landed on somebody. A ten-round burst that hit six was marking three. A refused round's mark is issued on its own, with the lateness that caused the drop subtracted from the arrival so it lands beside the rounds drawn on time. Measured: 20 rounds, 20 hits → 13 refused, **20 arrivals marked**, 4 sprays. §4.1a. |
| Both paths resolve the mark through one function | `hitMarkFor(class, ammoKey)` | A second copy of the promotion rule (`impactKey` where a row names one, `impactClipMs` likewise) is how a promoted asset ends up drawn on one path and not the other. |

**2026-08-11 (the bench walk) — ⏪⏪ the buckshot volley is VETOED; the fan returns, irregularised.**
Verbatim essence: *"the visible bullets and long trails are a problem"* — buckshot is small balls in an
irregular grouped spread, not a rank of side-by-side rounds — *"the arrival fireballs were GREAT but
scale them down"* (≥ 50 %) — *"choose a new asset for buckshot or go back to what we had"*.

| Ruling | Value | Why |
|---|---|---|
| ⏪⏪ **`VOLLEY.enabled` → false** | shelved, not deleted; the hit mark the trial suppressed comes back with it | Every downstream site was written as a fall-through, so one field reverts the whole thing and a keeper leg drives the shelved branch with a hand-built spec to prove it. Findings **F9** (overlay reach) and **F4** (settle cap at the content end) die with the element. |
| ⭐ **The fan is irregularised, seeded** | `PELLET_CHAOS` — `slotFraction` 0.9 · `reachFraction` 0.35 · `sizeFraction` 0.25 · `staggerMs` 45 | Per-pellet angle, depth, drawn size and start, all from the **shot's own seed** — which folds the round index *and the rolled damage*, so two clients agree while two identical trigger pulls do not. That is the F3 entropy rule the volley failed, applied to the thing that replaced it. |
| ⛔ **Both geometry knobs are scaled by the class's own cone, and the result is clamped to it** | measured: worst pellet **45.0 px** from centre over 400 seeds, against a 50 px half-width | The first build scaled the angle by the whole cone and the depth by the whole shot, and a **hit stopped landing on the body it was aimed at** — 113 px from centre, measured on the rig. Converging on the target is what makes a hit a hit. |
| ⏪ **`dashSquares` 1 → 0.7** | revert value `1`; the six draw 0.53–0.88 with the size jitter | The number is the drawn **width** and the asset lights roughly a fifth of it, so shortening the frame shortens the trail more than the ball. Deliberately not taken to **0.5**, which is the value already rejected by eye on this row as "a few pixels, reads as dirt on the screen". **A look call — it wants eyes.** |
| ⭐ **Small arrival marks at the pellet endpoints** | `PELLET_ARRIVAL` — dust ring, **0.45 sq** (under 40 % of the class's 1.15 aim mark), trimmed to **500 ms** | The half of the trial the ruling kept, moved onto the fan's own endpoints, which `pelletEndpoints` already computes. Never named for the settle signal. |
| ⛔ **The razor split: standard buck gets dust, the incendiary shell gets its fires** | one gate, `entry.groundFire` | The incendiary load's landing points are the same pellet endpoints and the burning ground already sets a real flame at each. Adding a fire mark would have re-created exactly the doubling the 2026-08-09 ruling deleted (*"get rid of the blast circle that lands on the target"*). **The api shell's red treatment is untouched.** |
| The burning ground takes the fan's jitter | the **first round's** own record, same helper, same seed | Once the fan was irregular, flames on the even ladder would sit a square off the pellets that lit them. "Never invent a position you could have asked for." |
| **No better asset exists on the free tier** | re-enumerated at the veto | The ranged families are single bolts, the volley families are the aligned-lane clips just vetoed, and the throwables are single objects. Anything better is a paid-tier or third-party question, and captures come before any switch. |

**2026-08-11 (the bench walk) — ⏪ the hardened rounds' FLIGHT tint is deleted; the impact stays.**
The question the user put was a consistency one: `hollowPoint` had already been deleted under the
realism razor for saying a difference a viewer cannot see, so why does an armour-piercing round still
**fly** differently? The answer is that it does not.

| Ruling | Value | Why |
|---|---|---|
| ⏪ **`ap` and `dualPurpose` lose `tracerColor`** | revert value `tracerColor: TRACER_COLOR_HARDENED` (hue 8, sat −0.85, bright 1.45), recorded at each row and at the constant | A hardened core changes what happens when the round **lands**, not what it looks like crossing a room — so the near-white bolt was the rail asserting something untrue about the flight. Both rows now fall through to the **class's** own tracer colour, which is to say an AP round flies exactly like a standard one. On the shell that is `null`: the fan is left in the asset's own colour. |
| ⭐ **The IMPACT stays, which is what passes the razor** | `impactKey: IMPACT_CRACK.key` on both rows | The difference is real and it is at the far end: a visibly different strike. Deleting a distinction is only right where nobody could see it; this one is exactly where a viewer *can*. |
| The matrix stays declared | on no shipped row | This file's standing habit for a superseded mechanism — restoring the tint is one field on each of two rows. |

**2026-08-10 — the dart load draws SINGLE FILE on a stream-firing class.** Reported from the bench,
gun 09 (a stream-firing 5.56 class under the `flechette` load), verbatim: *"Flechettes still keep coming
for over a second after the firing sound stops. The animation simply isn't synced up with the shots.
Since this is an assault rifle shooting flechettes, they should come out in the same bullet stream as
the regular shots do — one after the other, single file."*

| Ruling | Value | Why |
|---|---|---|
| ⏪⏪ **The `flechette` row stops naming a count and a cone** | removed: **`pellets: 8, spreadRad: 0.1`** (the revert values, recorded at the row and here). Kept: `dashSquares: 1.1` · `dashMs: 170` · `impactScale: 0.7` · `tracerColor: TRACER_COLOR_DART` | One mark per round, through the same per-round path standard ammo takes, in the round's own cadence slot. The **look is untouched** — what was rejected is the group, not the round. Written as a *removal* rather than as a branch, so a class that draws one round per slot resolves to one and a class whose own row draws a group (the shell: 6 at 0.07 rad) keeps its own; both are fall-throughs. |
| ⭐ **The count was the defect, not the clock** | measured on the rig, 20 rounds at the rifle's 80 ms spacing | The pacing unit (§4.1a) had **already** anchored the schedule and already refused rounds it could not draw on time, and the loop did finish when the reports did (1593 ms against an intended 1520 ms). The picture still did not: a count of eight on a twenty-round payload is 160 sprites handed to a renderer that draws at its own pace, and **no pacing rule can reach a backlog created by the rounds it chose to keep.** The only lever on that backlog is the count. Before: the last mark left the screen **3433 ms** after the last report. After: **2248 ms**, against a same-payload **control** with no overlay at **2278 ms** — i.e. the load is now indistinguishable from the ordinary stream, and the ~2.2 s that remains is this headless rig's own drawing delay for *any* load. ≈**1.2 s** of the report was the count, which is the "over a second" it named. |
| ⛔ **The load still declares its own projectile** | `ammoRedefinesProjectile("flechette") === true`, now off `dashSquares,dashMs` | `AMMO_FX_PROJECTILE_FIELDS` lists `pellets` among four, and the test is key presence — so dropping the count is exactly the edit that could have silently reclassified this load as "a tint only" and handed it to the branch that replaces the round wholesale (F9b, below). It still answers true off the fields that remain, so the volley escape holds and `presentationTailMs` still reads `dashMs`: the tail is **1003 ms** on the rifle, unchanged, and no apply window moved. A keeper leg pins *which* fields carry the answer. |
| The `stundart` row **keeps its group**, and the count becomes its own — ⏪ **superseded 2026-08-11, see the entry below** | `pellets: 8, spreadRad: 0.1` stated at that row rather than mirrored from `flechette` | The two rows were deliberately written as one set of numbers so a change to the dart look would move both. This ruling moved one and not the other, so the shared half (length, crossing, mark, grey) stayed shared and the count became local. Its last sentence — "a later ruling on this load is a two-field edit at that row" — is exactly what happened the next day. |

**2026-08-11 — the same ruling, on the stun dart, decided by the WEAPON CLASS.** Asked whether the
`stundart` load should draw single file the way `flechette` now does, the user ruled, verbatim: *"Is it
fired from a weapon that usually fires in a single file line? If so yes. If it's fired from a shotgun,
no."*

| Ruling | Value | Why |
|---|---|---|
| ⏪⏪ **The `stundart` row stops naming a count and a cone too** | removed: **`pellets: 8, spreadRad: 0.1`** (the revert values, recorded at the row and here). Kept: `dashSquares: 1.1` · `dashMs: 170` · `impactScale: 0.7` · `tracerColor: TRACER_COLOR_DART` | The ruling names a **class**, not a load, and the mechanism for "the class decides the shape" already exists — it is the removal the day before. A row that names no count leaves the class's own answer standing, so a stream-firing class draws one dart per cadence slot and a shotgun class fans from its own row. Both halves of the ruling are therefore one edit and **no branch**: "if so yes" is the fall-through to the per-round path, and "if it's fired from a shotgun, no" is the shell's own `pellets: 6, spreadRad: 0.07` coming through the merge untouched. |
| The **dart look is untouched**, exactly as it was for `flechette` | 1.1 sq at 170 ms, a × 0.70 mark, `TRACER_COLOR_DART` | What was rejected is the group, not the round. `dashMs` is the tail's own input and did not move, so the tail is still **1003 ms** on every class and no apply window opened early — the arithmetic is byte-identical before and after. |
| ⛔ **The load still declares its own projectile** | `ammoRedefinesProjectile("stundart") === true`, now off `dashSquares,dashMs` | Same guard as the day before and it matters more here: the stun-dart 00 shell is the *specific* load the F9b escape was written for — it was drawing orange fireballs out of the round-replacing branch until 2026-08-10 — so silently reclassifying it as "a tint only" would have reopened a fixed defect. Keeper legs pin the answer, the fields carrying it, and the escape on a buckshot cartridge. |
| The two dart rows are **one set of fields again** | `stundart` and `flechette` now resolve identically on all five classes | Which is what they were before 2026-08-10, for the reason that was always true: a stun dart and a flechette dart are the same object fired for different reasons. They stay written out separately rather than shared — one ruling has already moved one without the other. A keeper leg asserts the two are equal, so a future divergence is visible rather than silent. |

**2026-08-11 (later the same day) — ⏪ the bench row built to SHOW that ruling is withdrawn.** The
ruling above was honoured in the rail immediately, but the bench could only exercise its second half:
`stundart` is registry-locked to the shotgun caliber family, so the only guns that carry the load and
still resolve to a stream class are shell-chambering oddities whose pack entry happens to read
`attackType: "Auto"`. A row was added on one of those to make the first half visible. Shown that, the
user ruled it out, verbatim: *"The request was meant to fill out the actual ammo types with animations,
not invent a new one from scratch."*

| Ruling | Value | Why |
|---|---|---|
| ⏪ **Bench row 17 is removed, along with the smoke section that read it** | the bench is **16 rows** again; the smoke is back to **36 checks** | The bench's job is to walk down the loads the product ships and see each one drawn. A row that has to be arranged out of a caliber-family coincidence is not one of those, so it was misreporting what the bench is for. Removed at the source (the provisioner no longer builds it) rather than merely hidden, and the rig's bench actor had the weapon and its magazine deleted with it. |
| **The `stundart` family lock stays as it is** | `AMMO_MODIFIERS.stundart.families` untouched — shotgun family only | The open question in §8 asked whether to widen it so an ordinary cartridge weapon could chamber the load. It is closed the same way: leave it. This is a **rules** position and not a code one — the books give the stun dart as a shell, and the shipping Stundart Pistol carries a proprietary round rather than a load — so nothing in the registry, the gate or the ammo sheet moved. |
| **The rail itself is untouched** | `AMMO_FX.stundart` keeps `dashSquares: 1.1` · `dashMs: 170` · `impactScale: 0.7` · `tracerColor: TRACER_COLOR_DART` | The removal is a bench decision, not a reversal of the ruling above it. That row is what styles the dart on the path that **is** reachable — the shotgun class, where the class supplies the fan and the load supplies only the look. The rail keeper still pins both halves of the class-decides rule and every leg covering the shotgun path stays green. |
| 📌 **SHELVED, not deleted: how to bring the stream demonstration back** | zero new code | Recorded because the knowledge cost more than the row did. `weaponFxClass` resolves `attackType` **before** `weaponType`, so any weapon typed `Rifle` with `attackType: "Auto"` answers `rifle` no matter what it chambers; and the `stundart` overlay names no count, so a stream class already draws it one dart per cadence slot with its own length, crossing and grey. Any weapon that could legally take the load and resolved to a stream class would therefore render single file the moment it existed — **the only barrier is the family lock**, which is deliberate and ruled kept. The withdrawn row used a 10-gauge weapon (`CAL10`, a shotgun-family caliber, so the pairing passed the gate on its own terms) carrying `attackType: "Auto"`, and ⚠ that entry comes from the scraped `rifles-add` set the data-rot sweep flagged — it may be correct and it may be rot, which is a second reason not to have rested a demonstration on it. Every such weapon in every pack is RoF 1–2, so the "stream" was two darts even when it worked. |

**2026-08-10 — the origin field: the payload names WHICH FIGURE fired.** Reported from the table: a
scene held two figures of one actor, and firing from one drew the muzzle work and the rounds out of the
other. User GO to carry the firing figure's identity on the payload and have the rail prefer it.

| Ruling | Value | Why |
|---|---|---|
| ⭐ **The payload carries the firing figure — `attackerTokenId`** | captured in the fire wrapper by `_firingTokenId(actor)`: synthetic actor's own figure → the selected figure on the viewed canvas → core's speaker resolution → `null` (`module/seam-shim.js`) | The rail resolved the origin from `attackerId`, which is an ACTOR id — two figures of one actor share it, and an unlinked figure's own actor carries the base id as well — so the lookup could only answer "whichever was placed first" and a shot from the second figure was drawn from the first. The identity is unambiguous at the trigger pull and nowhere afterwards, so it is captured there and carried. The **name is deliberate parity**: the suppressive payload has always called this field `attackerTokenId`, and `DamageDialog._attackerTokenDoc` and `vehicle-targeting.resolveFacing` already read it — so the fire payload gains the field those consumers were already asking for. §1.1 |
| The rail **prefers the named figure, and keeps the old lookup as the fallback** | `shooterTokenForPayload(payload, actor)`, read by the fan-out AND by `payloadPresentationMs` | Two fallbacks, both deliberate: a payload with no such field (older or re-emitted) and a named figure this client is not drawing (relayed from another scene) both resolve exactly as before. `shooterTokenOf` itself is **unchanged** — whether a shot with no figure on the viewed scene should draw at all is a separate open question (§8) and pre-empting it here would have decided it by accident. Both call sites read the one resolver so the window a caller waits out is measured from the figure the shot is drawn from; the keeper pins that by value (a 12-square shot's 1200 ms against the same payload resolved to the far figure's 1600 ms). |
| The **suppressive capture is the same rule** | `_firingTokenId(this.actor)` replaces the first-match-by-actor-id lookup in the suppressive wrapper | It had the identical defect in the identical shape, one field along, and two rules for "which figure is this actor" in one file is the thing that lets them drift. |

**2026-08-10 — the personal-review fixes (F3 · F9 · F7 · F1).** A read-only review of the whole FX arc
raised nine findings; the user ruled four of them for fixing on the same day. All four are below, and
each one closed a blind spot in the *keeper* as well as in the product.

| Ruling | Value | Why |
|---|---|---|
| ⭐ **F3 — the volley seed folds in the ROLLED DAMAGE** | `fxSeedOf(attackerId, weaponId, shots, hits, i, JSON.stringify(areaDamages))` | User, verbatim: *"use a more dynamic seed… damage numbers."* Every term the seed had was identical across two consecutive shots from the same gun at the same target, so the chaos knobs answered "the volley is too neat" for the rounds of one burst and not for repeat trigger pulls: a bench firing the same gun saw at most two pictures. The rolled damage is the term the burning-ground seed already folds, in the same position — so the two seeds now have one shape between them. Clients still agree because the rolls ride the payload. §3.2b |
| ⭐ **F9a — the volley honours the resolved entry's colour** | `if (entry.tracerColor) shot.filter("ColorMatrix", entry.tracerColor)` on the volley sprite; reported as `out.volleyColor` | A branch that REPLACES the drawn round still owes the load its treatments (standard rule 20). The volley read no overlay field at all, so an incendiary 00 shell drew the plain orange clip, `ap`/`dualPurpose` lost their hardened tint, and the standing *"update one shotgun ammo type's animation, update them all"* ruling was true of the pellet fan and false of the thing that replaced it. Same expression as the fan's, so the declared-vs-painted semantics carry over untouched: the shell row's `tracerColor: null` paints the base volley with nothing. |
| ⭐ **F9b — a load that draws its own projectile is NOT replaced by the volley** | `ammoRedefinesProjectile(key)`; `AMMO_FX_PROJECTILE_FIELDS` = `pellets` · `dashSquares` · `dashMs` · `tracer` | `volleyOwns` asks the *cartridge*, and a stun-dart or baton 00 shell is buckshot by caliber while being a needle swarm or a blunt slug by picture — so the branch that replaces the round was replacing rounds the table had already described. The rule is written against the overlay table rather than against a list of load names, so a new row that names its own geometry is covered the day it is added. Both the fan-out and `payloadPresentationMs` ask it, so the tail matches the picture actually drawn. §3.2b |
| ⭐ **F7 — the load's per-hit riders travel with the pattern** | zone flags gain `stunSaveOnHit` · `stunSaveMod` · `dotEnabled` · `dotTurns` · `dotType` · `dotDamageFormula` · `effectTypes`; `_applyAreaHitToToken` makes the single-target flow's own two calls | The pattern carried the ARMOUR half of what a load does and nothing else. That was invisible while only flechette threw a pattern (a load with no riders); the moment RAW buckshot joined the pattern flow, every 00 shell carrying riders lost them — a stun dart's −2 and an incendiary's ignition simply stopped happening, because the pattern outlives the payload and the region recorded neither. The confirm now applies them **per landed shell per token**, mirroring the single-target apply exactly, including its ordering (the shock-state write before the prompt that reads it). Loads with no riders store the "does nothing" values, and a pattern placed before this change resolves unchanged. |
| ⭐ **F1 — the canary gains two exception classes** | `skipped: "shooter"` bail; `jb2aActive()` gate | A sheet-fire by an actor with no token, and an install with the engine but no assets, are both ordinary and both made a healthy client say the module was faulty — the second while advising a reload that could not help. §7.5 |

**2026-08-09 — the column deletion, the muzzle restoration, the volleybul trial and the identity pass.**

| Ruling | Value | Why |
|---|---|---|
| ⏪⏪⏪ The **discharge column is DELETED** — the four-report saga ends by deletion, not by another trim | `COLUMN_SQUARES`, `COLUMN_TRIM_MS`, `COLUMN_DWELL_MS`, `columnRateFor()`, the build site, the two row fields, the two mask entries, the five overlay `columnColor`s and the tail term — all gone | User, verbatim: *"just replace the control with Shotgun blast muzzle 01. Randomize between 01 and 02 on each shot."* The chain is the argument: **FR#22** added a stretched `bullet.02` to give the shell the spiky bloom the lance could not, and removed the shell's lance in the same breath; **FR#23** shortened it to 1.25 squares because stretched to the aim point it drew a rifle-like round on the pellet fan; **FR#25** trimmed it 300 → 55 ms because the frames after the bloom were a tail and a starburst; and the same report gave it a 220 ms dwell to buy back the presence the trim had spent. Four reports, each removing more of an asset chosen for one frame of itself — and it had by then grown a private copy of the lance's own trim-and-dwell machinery. Nothing is left wired: an element needing a trim, a dwell, a derived rate and a shortened stretch to show one frame is not a mechanism worth keeping one field from use. §2, §3.1 |
| The shell takes the **ordinary muzzle lance**, at 1.9 squares | `muzzle` + `muzzleSquares: 1.9` + `muzzleMs: 220` | FR#22 had taken the lance off this row *because* the column sat over it; with the column gone that reason goes too. 1.9 is measured against the ladder rather than picked: drawn width in grid units, so pistol 1.1 → smg 1.2 → rifle 1.6 → **shell 1.9** → heavy 2.1, which on this rig at grid 100 draws 110 / 120 / 160 / **190** / 210 px. A 12-gauge bore is ~3× a 5.56's and leaves as an expanding blast, so it must read heavier than the rifle; it sits under the 20 mm because that is a cannon. Capture 67d. |
| The **01/02 randomisation is the key's own** | one key, two files | Verified against the install rather than assumed: `jb2a.muzzle_flash.single.01.yellow` resolves to `MuzzleFlashSingle01_**01**_…` and `…_**02**_…`, both 833 ms, differing in shape not clock. Naming one key delivers the ruling with no alternation machinery; a second key with hand-rolled alternation would have been a mechanism where the database already has one. A keeper leg counts the files under the key. |
| ⏪ The 220 ms **single-discharge dwell returns to the lance** | `muzzleMs: 220`, rate 0.5 | The same number FR#21 ruled, now carried by the one mechanism instead of two. FR#21 added it for the class that fires one round per pull; FR#22 orphaned it; the column then reimplemented it privately. One mechanism, one row, four classes still at rate 1. |
| ⏪ The **pellet-tint ruling OUTLIVED the column** | `tracerColor: null` stays on the shell row | It was reported against the column era ("the little dorito shaped pellets didn't get the same red treatment as the spiky cone") but it was never about the column — it is about the **mask**. Deleting the column left it intact with one element to reach instead of two. |
| ⚠ **VOLLEYBUL: a live TRIAL, explicitly NOT ADOPTED** | `VOLLEY.enabled = true`, revert is that one constant | User, verbatim: *"I honestly like the whole clip, the fireballs look good… I need to see this on the test rig myself before I say adopt. Let's try full range."* Buckshot draws `volley_of_projectiles_Line.bullet.001.001.orangeyellow` — a five-round fan with baked arrival fireballs — in place of the six-dash fan, with our own hit mark **suppressed** so the square carries one arrival rather than two. Flechette and slug never enter the branch. Everything about it is built to be withdrawn: every downstream consumer is a fall-through, not a second path. §3.2b |
| The volley's tail is **band-derived**, off a mirror of the engine's own picker | 600 / 800 / 1200 / 1600 ms at < 5 / 5–9 / 9–15 / ≥ 15 squares | The asset is range-banded: the database serves a different FILE per distance and each bakes its own crossing. Boundaries read out of `SequencerFileRangeFind.ftToDistanceMap` rather than guessed (5, 9, 15 squares), and the two per-band numbers decoded off the installed files at 40 ms — arrival 240/480/840/1200, content end 600/800/1200/1600. A fixed guess opens a 15-square shot's apply window a full second before its rounds land. The tail takes the CONTENT END, not the file duration: every band spends its last 1–2 s on a residue at 40–70/255 over 0.1 % of frame, and holding the window 3.4 s for that is the cost §4.2 exists to refuse. |
| The volley's **chaos is seeded, and per SHELL** | `mirrorFlip` on, `jitterDeg` 5, seed folds in the round index | Reported: the volley is too neat. The mirror flip and the aim jitter are properties of the SHOT rather than of the client that drew it, so two clients agree and a test can compute it twice. The jitter rotates **about the shooter**, so the distance — and therefore the band and the whole tail arithmetic — is out of its reach. Folding the round index in is what makes an autoshotgun's three shells differ from each other; a per-payload seed would have made a burst three identical copies, which is the report one level up. Measured over 300 seeds: 151 mirrors, mean \|jitter\| 2.45°. |
| ⚠ A volley **miss still lights fireballs in the dirt** | accepted for the trial | The arrival is baked into the asset, so a missed volley blooms wherever it lands. The user judges this live — capture 67c is the frame. |
| ⭐⭐ **THE REALISM RAZOR:** a load gets a visual only if you could plausibly see the difference | — | The user's own framing, and it is what the next three rows are decided by. A table shown a difference that does not exist learns to distrust the ones that do. |
| ⏪ **`hollowPoint` and `safety` are DELETED** | both rows gone; `impactScale` stays a live field | Their entire content was a multiplier on the hit mark's width — × 1.60 and × 0.55. Nobody watching a firefight reads a hollow-point off the size of a mark. **Mechanics untouched:** this table has never been read by any damage path, so only the pictures died. Bench guns 02 and 03 now draw identically to 01, which is the point of those rows rather than a regression in them. Capture 67i; restoring either is one line. |
| ⭐ The **slug gets its own row** — one heavy painted bolt | `pellets: 1`, `dashSquares: 0`, `dashMs: 0`, `tracer: bullet.02`, standard shift | It had been inheriting the shell's six-pellet fan, i.e. a single projectile drawn as buckshot. Written entirely in the class row's own fields: `pellets: 1` returns no fan at all (the planner only fans above one) so the draw path falls through to the single-endpoint branch every other class takes, and `dashSquares: 0` is the path's own switch from travelled to painted. `dashMs: 0` is **not cosmetic** — it is a tail correction, see §4.2. It should read like rifle fire, and it does: same bolt family, same 933 ms tail. Capture 67e. |
| ⏪ **The stun dart stops being the baton's twin** | `stundart` = the flechette geometry in the dart grey | They had been byte-identical, on the reading that both are less-lethal and differ only by a stun modifier nobody can see. The ruling reverses that on the **object** rather than on the mechanic: a baton round is a fat blunt slug and a stun dart is a *needle* — thin, finned, fired in a group — so they do not look alike at all, and drawing them alike was the visible error. The baton asset and the dust puff stay with `rubber` alone. Capture 67f. ⏪ The "fired in a group" half of that sentence was superseded on 2026-08-11 (the single-file ruling above): the group is now the shell's to draw, and the needle is said by the colour, the length and the mark. What this ruling bought — the look — is untouched. |
| ⭐ **The dart language: grey is darts, orange is balls and bullets** | `TRACER_COLOR_DART` = hue 0, sat −0.90, bright 1.15 | A rule, not one row's tuning. The tier ships one projectile family and it is orange, so an 8-dart flechette fan and a 6-pellet buckshot fan were the same picture with a different count — and a count is not a difference the eye takes at 150–170 ms. Colour separates them in one frame and says the load's own true thing: a dart is a bare metal spike. ⚠ It is a **desaturation, not a darkening** — brightness sits above 1 for the same reason `TRACER_COLOR_BATON`'s 1.30 does, because the rejected rubber treatment proved a dimmed sprite on a dark scene is a round the eye has to hunt for. Its own constant rather than a reuse of the baton matrix, so a later change to one cannot silently change the other. Captures 67f / 67g / 67x, and the 67fgh triptych. |

**2026-08-09 — the pacing unit.**

| Ruling | Value | Why |
|---|---|---|
| A round that cannot start on its slot is **dropped, not queued** | `FX_DROP_LAG_FRACTION` 0.5 | User, verbatim: *"the audio already told the ear the story."* The fan-out paced by wall clock against a render loop, with a fixed per-round sleep, so timer lateness compounded — a 30-round shell burst measured **11 681 ms against an intended 5 220 ms (2.24×)**. Anchoring the schedule plus dropping the late rounds brings the same burst to **5 309 ms (+89 ms)**. §4.1a |
| The drop takes the round's **audio** too | — | ⏪ The first build kept the audio and refused only the picture. A starved loop reaches several slots at once, so keeping the audio put two and three reports in one tick — measured gaps of **231, 0, 235, 0 ms**. The rhythm is worth more than the round. |
| The threshold is a **fraction of the cadence**, not a flat figure | 0.5 → 40 ms / 90 ms | ⏪ A flat **150 ms** shipped first and the rig refused it at the default 80 ms cadence: gaps of **256, 1, 256 ms**. A round drawn more than half a slot late is already past the next slot, so the two draw together. Half a cadence makes "no two drawn rounds closer than half a cadence" arithmetic rather than hope. |
| The **last round is never dropped** | — | It carries the settle tag. Keeping it means the completion signal is always named on a drawn element, so the apply window can never wait on a refusal — and no retagging machinery is needed. |
| A settle watch always ends | hard stop at `PRESENTATION_CAP_MS` | Neither original exit fires for a watch whose elements were created but never all reported gone; five overlapping fan-outs left **2 of 5** in the maps indefinitely. Resolving on the cap the window already honours cannot change what a caller sees. §4.2 |
| Flames **queued but not yet created** count against the scene cap | `pendingGroundFires` | Exposed by the faster hand-over: two placements inside one beat both read the same `liveGroundFires()` and both under-evicted — **28 alive against a cap of 24**. |

**2026-08-09 — the blood rebuild and the api report.**

| Ruling | Value | Why |
|---|---|---|
| The spray is **directional**, along the shot | `jb2a.liquid.splash_side02.red`, `rotateTowards` a point one grid unit beyond the target | User, verbatim: *"It's angled. The blood pushes out in a direction. It should move in the same direction as the bullet that strikes the target."* ⏪ supersedes the radial `splash02.red`, which had been chosen **because** it was radial (centroid fixed at 0.50/0.51 of its frame) and so could never disagree with the axis — the very property that made it say the wound had no direction. The side cut's ink traverses 0.29 → 0.65 of its own frame. Capture 64a. |
| One spray per **landing round**, not per payload | cap 4 | ⏪ User, on the MPK-9 burst: a ten-round burst marked its target exactly as hard as a single shot. The cap is measured — the clip lives 900 ms and hits are the leading rounds, so ten hits at an 80 ms cadence would overlap ten sprays inside one clip's life. Four read as four arrivals. Capture 64b. |
| Each spray runs on its round's **visual-impact clock** | `delayMs` = the load's `dashMs` | The spray starts when *its* round arrives, not when the payload resolved. A round the pacing rule refuses draws no spray either — the two share one draw block. |
| The incendiary **blast ring on the target** is withdrawn | `AMMO_FX.api.impactKey` removed | User, verbatim: *"get rid of the blast circle that lands on the target. I think multiple are being placed."* Removing the field is the whole fix — the row falls through to the class's own standard hit mark, like every unpromoted load. The tail is unchanged (the promotion was already trimmed to 833 ms). The tinted rounds, tinted flash and burning ground all stay; `IMPACT_FIRE` stays declared, one field from returning. Capture 64c. |
| The incendiary red is **eased one notch** | hue −20 → **−14** | User. Saturation and brightness were never in question. ⏪ The revert value −20 is recorded at the site. |
| The out-of-combat pattern TTL **works as built** | — | Verified live end to end on a real fired pattern: placed with no owning encounter, still present at 20 s, removed by the module's own interval at **70.0 s** (TTL 60 s + one 15 s sweep tick). The lingering patterns that prompted the check belonged to the **round** rule, not the clock rule — see §8. |

| Date / ref | Ruling | Why |
|---|---|---|
| FR#1–5 | The flash is a **client-local light source**, not a token document update | The document transport delivered an 85 ms envelope in ~1.3 s of wall clock; a viewer watched the light bloom outward and fade. Nothing about the values was wrong; the transport was. |
| FR#5 | Lit sprites are routed **above the lighting**, not merely elevated | Elevation does not choose the layer — route flags do. Measured: elevation-only crushes every class to a peak of 15/255; the same asset reaches 232 above the lighting. Accepted cost: above the vision mask too. |
| — | Flash colour **dropped** in favour of illumination only | A coloured source moved 44.8% of a *lit* frame's pixels on this core; the reference's engine does not do that. The user's hard requirement was "no visible flash in a lit area". |
| ⏪ FR#23 | Flash colour **restored, darkness-gated** | Uncoloured read "too white". The stain measurement still binds — but only in a lit scene. Gating keeps both requirements instead of trading one for the other. |
| FR#23 | Luminosity raised 0.5 → **0.65** | "I'd like them to feel pretty violent." A deliberate departure upward from the reference-exact value; it cannot reintroduce the stain, which is the coloration layer's doing. |
| FR#14 | Lance **trimmed to 110 ms** and sized in grid units | Reported "too large / a plume of smoke and fire". Frame-by-frame: the clip opens as a lance and then develops two billowing clouds. Scaling cannot remove a plume; only a trim can. |
| FR#14 | The trim is a **time range**, never `endTimePerc` | Measured: the percentage form cut nothing (1752 ms vs 1634 ms untrimmed); a time range gave 861 ms. Do not swap back without re-measuring. |
| FR#16 | Tracer colour is a **ColorMatrix**, never a tint | `tint` *multiplies*, so tinting orange with pale yellow returns *more* saturated orange — the opposite of the asked-for shift. Photographed side by side. |
| FR#17 | Smoke is **many short puffs overlapping out of phase** | "A lessening amount of smoke continues to advance, rapidly disappearing." One sprite dimming cannot produce that. Structure borrowed from the reference; assets are ours. |
| FR#18 | Every puff is its **own** `.effect()` section | Sequencer's randomisers roll **once per section**, not per repetition. A section with `.repeats(n)` yields n identical copies — the reference itself falls into this. |
| FR#18 | The puff's heading is set with `spriteRotation`, not `rotateTowards` | `rotateTowards` **sets the movement destination**. Puffs built with both flew to the target instead of drifting; measured 6–9 squares out on a 9-square shot line. |
| FR#19 | Pellets are driven by a **speed**, with an arrival hold | With no speed the travel is driven by the lifetime, so a pellet was destroyed at the instant it arrived — and on a client dropping frames, before. Measured: every pellet died at 0.778 of the line. |
| FR#20 | Smoke drift is **capped against the shooter**, with a lateral component | Reported "launching out of the gun like a projectile". The distance was never the fault — every puff slid along the same axis, so the group streamed as one jet. |
| FR#20 | The shell smokes on a **single** discharge (`smokeSingle`) | Reported "I don't see it at all for shotguns". Diagnosis: the shell path drew its puffs correctly; the table simply fires **one** round, and the multi-round gate then asked for none. |
| FR#21 | `muzzleMs` dwell added (lance stretched by playback **rate**, not range) | A single discharge's 110 ms lance is over before the eye settles, where an automatic's restarts read as sustained. Extending the *range* would let the plume back in. |
| FR#22 ⏪ **DELETED 2026-08-09** | The shell gets a **discharge column** (`bullet.02`, stretched) | Decoding the assets showed `bullet.02` carries a spiky bloom, smoke curls and an impact star baked into its own clip. The "spiky piece" lives in the asset, not in our lance. |
| ⏪ FR#22 ⏪ **REVERSED 2026-08-09** — the lance and its dwell are both back | The shell draws **no lance**, and the dwell goes with it | "The newly added spiky cone looks great, but the flame lance from before still sits below it and it doesn't look good. Remove the flame lance." Mechanism left wired — it is one row field from use. |
| ⏪ FR#22 | The burst smoke **stream is retired** | The premise was wrong: `bullet.02` already carries its own smoke, so our puffs were a second smoke over a smoke. That is the reported "spammy no matter how we do it". Cost: pistol/SMG (`bullet.01`) autos are now smokeless — one row field from changing. |
| 2026-08-08 | **No spark star** on any class | Matched A/B on the rig (captures 45/46, 45b/46b): the radial star reads "magical" and "busy" for a firearm, fires rays backward across the shooter, and is a fixed size so it dominates a pistol. "The angled one is good enough." Mechanism left wired. |
| 2026-08-08 | The action is over when the **last round's impact/tracer** ends | Burst smoke and mote motes linger on purpose. Waiting for them would hold the window seconds past the point a viewer calls it done. |
| FR#22 | The settle signal asks the **engine**, not the clock | The engine keeps an effect alive past its nominal time. Measured: RIFLE 1022 ms vs a 933 ms schedule, SHELL 1045 ms vs 983 ms. That overhang is exactly the reported remainder. |
| FR#23 | `APPLY_LEAD_MS` = 150 | Reported "slightly sluggish". The final frames of an impact are nearly transparent, so the eye finishes before the engine does. The scheduled floor still overrides the lead. |
| FR#23 | The column is shortened to 1.25 sq and trimmed to 300 ms | Stretched to the aim point it drew "a rifle-like single bullet per shotgun shot". What it exists for is the bloom at its origin. |
| FR#23 | ⚠ ~~**Open:** at that short stretch the asset's arrival star is not separable~~ | ⏪ **Superseded 2026-08-09** — see the four entries at the end of this table. The star *is* separable, by trim; the "long stretch" alternative recorded here was measured and is wrong. |
| — | A **ruled fumble** draws and sounds nothing | "If the shotgun didn't fire, it shouldn't blast visibly." The round count cannot catch it — the base computes `roundsFired` before consulting the ruling — so the seam forwards the ruling itself. |
| — | An **untargeted** shot is drawn along the shooter's own facing | The previous build answered "which way" separately per element and answered "unknown", so a shot at nothing drew a plain radius and no sprites. Honest limit: it is only as good as a token's rotation. |
| **FR#24, 2026-08-09** | The ammo's **id** rides the payload | Everything else forwarded is a mechanical *consequence*; this is the modifier itself. Two of thirteen (`ap`/`dualPurpose`) carry identical mechanics and were indistinguishable at any distance. Presentation-only: no damage path reads it. |
| **FR#24, 2026-08-09** ⏱ mask narrowed to one field each on 2026-08-09 | Overlays **repaint, never add** | Standing ruling: shell pellets are never tinted, `columnColor` is the escape hatch. Expressed as a merge rule so no branch names the shell. |
| **FR#24, 2026-08-09** | `impactScale` is a multiplier | An absolute width would flatten the per-class impact ladder, which exists because a heavy round lands harder. |
| **FR#24, 2026-08-09** | An impact promotion is **trimmed to the ordinary mark's length** | Otherwise every AP hit would hold the damage window shut for five seconds — a cost nobody asked for, arriving as a side effect of choosing a different picture. |
| **FR#24, 2026-08-09** | The ammo tint goes **through** the darkness gate | The gate is inviolable; the lit-floor stain stays impossible by construction rather than by opacity. |
| **FR#24, 2026-08-09** ⏪ *the mark half was removed 2026-08-10* | Burning ground and its ground mark are **once per payload** and excluded from the settle signal | The fan-out caps at 30 rounds; a per-round lingering element would put 30 overlapping fires on one square for one trigger pull. |
| **FR#24, 2026-08-09** ⏪ **SUPERSEDED — the element was removed 2026-08-10** | The ground mark is **session-bound**, with a lifetime cap in minutes | Real persistence means a document write on the scene from whichever client resolved the shot. That is a shared question with blood decals and needs its own ruling. An uncapped Sequencer effect is a leak by another name. |
| **FR#24, 2026-08-09** | No **audio** layer for the ammo treatments | Sourcing is owed. Recorded so the omission is a decision, not a gap. |
| **FR#25, 2026-08-09** ⏪ **SUPERSEDED BY THE DELETION ABOVE** | ⏪ The column's **tail is out**: trim 300 → **55 ms** | "The shotgun's spiky cone is currently emitting a tail. Let's eliminate that tail (looks like a round or round tail)." The clip was decoded frame by frame off the installed 05 ft file: cone alone at 33–66 ms, a streak behind the muzzle from ~66, heads separating and running forward from ~96, the starburst from ~160. 55 is the largest trim under all three, with the overshoot margin below subtracted. ⏪ Supersedes the FR#23 300 ms value. |
| **FR#25, 2026-08-09** | ⏪ The "long band" alternative is **wrong**, not merely untaken | The 55c note assumed a longer distance band spreads the phases further apart in time. Decoded: all five bands are **933 ms**; they differ in width (600→4000 px), and the bloom is the same ~230 px of art in every one. Head position as a multiple of the bloom's extent at 133 ms of clip: 05 ft = 1.05×, 90 ft = 1.9×. The long band puts the round *further* from the bloom, not nearer. The short band is strictly best; the trim is the only lever. |
| **FR#25, 2026-08-09** | The **starburst and the tail were one element** | Reported separately — "shotgun also has this standard starburst in addition to the spiky cone" — and decomposed on the rig: the starburst appears in a sequence carrying *only* the column, with no pellets and no hit mark drawn. It is `bullet.02`'s own baked arrival phase, ~1.5 squares off the barrel. The trim removes it; the hit confirmation at the target is a different asset and is untouched. Capture 57c. |
| **FR#25, 2026-08-09** ⏪ **SUPERSEDED BY THE DELETION ABOVE** (the dwell moved back to the lance) | The trim gets a **dwell** (220 ms, rate 0.25) rather than being left at 55 ms of wall clock | Two reasons, and the second is why it cannot be tidied away. (1) FR#21 already ruled that a *single* discharge needs ~220 ms of presence, and this is the one class that draws no lance at all. (2) Measured: the media overshoots its range end by a slice of **wall** time, so a slow rate converts less of it into clip. Rate 1 is the **worst** case, not the safest — 139 ms of clip reached against a 70 ms range. At 55/220 the worst clip reached over 16 real discharges was **59 ms**. |
| **FR#25, 2026-08-09** | ⏪ The flechette dart's length is raised **0.8 → 1.1 sq** | User approval. 0.8 was an unmeasured guess ("smaller than buckshot's 1.0") and read faint on a painted-bolt class — capture 56e on the rifle, 57f is the same framing at 1.1. The field is the sprite's drawn *frame* width and the lit slug is roughly a fifth of it, which is the same trap the shell's pellet-size note records (0.5 read as dirt on the screen). 1.1 sits just above buckshot; what kept a dart swarm reading as needles rather than shot was the **count and the spread**, not a shorter mark. `dashMs` is unchanged at 170, and the length is not a tail term, so no apply window moved. ⏪ The count-and-spread half of that sentence was superseded on 2026-08-10 (the single-file ruling below): on a single-round class the answer is now the colour, the length and the mark. |
| **BLOOD, 2026-08-09** | Blood on flesh hits is **approved, phase 1: transient only** | "Blood splatter is approved." Floor decals are explicitly out of this phase — real persistence was the same open question the incendiary ground mark had, and it was to be answered once for both. ⏪ That mark was removed on 2026-08-10, so the question is now the blood splash's alone. |
| **BLOOD, 2026-08-09** | It is **off by default**, on a world switch | This is the one thing the rail draws that a table may object to rather than merely find noisy. World-scoped and not per-player: a table that has agreed to it should not have one player watching a different scene. |
| **BLOOD, 2026-08-09** | **No blood on a target that takes damage into structure** | Vehicles, powered armour and full-conversion bodies do not bleed. Asked at the ACTOR level (`bearsStructuralSdp`), which is the honest limit — see the next entry. |
| **BLOOD, 2026-08-09** | The target-type question is asked **of the actor, not of the zone** | `routesToSdp` is the function that really decides, and it takes a hit LOCATION the payload does not carry: the card says how many rounds landed, never where. So a cyberlimbed character reads as flesh and still bleeds when the round in fact struck the arm. The alternative — suppressing blood for anyone wearing chrome — would be wrong far more often. A keeper leg pins both halves: the arm routes to structure, the actor does not. |
| **BLOOD, 2026-08-09** | ⏪ The free tier **does** carry a blood-coloured asset; no colour filter is used | The unit's own design note said "no blood family, red-tint a liquid splash". Half right: nothing is *named* blood, but `jb2a.liquid.*` ships red variants. Decoded off the installed file, this one means R91 G1 B1 at 113 ms, R95 G1 B2 at 283 ms, R157 G3 B4 at 453 ms — a deep near-black red with the other two channels at zero. A ColorMatrix over that would repaint red with red. |
| **BLOOD, 2026-08-09** ⏪ **REVERSED the same day** | Chose the **radial** liquid; the **side** one now ships | Measured centroids: `splash02.red` holds at 0.50/0.51 of its own frame from 170 ms to 510 ms, so it is radial about its centre and needs no rotation to agree with the shot; `splash_side02.red` traverses 0.29 → 0.65 and is a directional wave. The measurement stands and the conclusion drawn from it did not: "cannot disagree with the axis" was treated as a virtue, and the user ruled that a wound with no direction is the defect. The traversal that disqualified the side cut is exactly what now qualifies it. See §6. |
| **BLOOD, 2026-08-09** | Size is the drawn **frame**, 1.5 sq; trim is where the **content** ends, 900 ms | Ink coverage falls from 17.1% of the frame at 283 ms to 0.07% at 680 ms and peak alpha is 5/255 by 963 ms, so 900 keeps every frame that has anything in it. The frame-vs-ink distinction is the same trap the flechette dart length records. |
| **BLOOD, 2026-08-09** | Drawn **above the lighting**, against this file's own routing rule | Below it, on a dark scene, the mark does not exist (capture 58d). The accepted cost is the vision mask, for under a second. Stated as a departure with a knob rather than folded in silently. |
| **BLOOD, 2026-08-09** | **Once per payload**, and never part of the settle wait | The same rule and the same reason as the burning ground: the fan-out caps at 30 rounds, and the damage window may not be held for scene dressing. |
| **BATON, 2026-08-09** | ⏪⏪ The rubber / stun-dart **darkening is rejected outright**, not re-tuned | "What you did for rubber bullets doesn't look good. Instead of darkening/muting the color, let's look for a better asset to represent rubber bullets." The old treatment was a bolt at brightness **0.60** and a mark at **× 0.60**. Its premise was not wrong about the round — a baton round does carry less energy — it was wrong about the **screen**: a dimmed sprite on a dark scene is not a quieter round, it is a round the eye has to hunt for. Capture 59-control. Both halves are gone, including the shrink: a blunt round makes a *different* mark, not a *smaller* one. |
| **BATON, 2026-08-09** | The load is now said with a **different asset**: the round is a solid travelled slug | `jb2a.throwable.launch.cannon_ball.01.black`, sized 2.4 sq of frame (≈ 0.25–0.55 sq of actual ball, measured) and crossing in **240 ms** — the slowest thing the rail fires. Chosen from a closed enumeration of the tier's ranged family, not by name: `bullet.03.blue` develops a full spiky starburst at 0.30 s (the 2026-08-08 no-starburst ruling is about the shape, not the colour); `snowball_toss` ends in snowflakes; `boulder.toss.02` is legible but its art travels *backward* across its own frame (centroid 0.46 → 0.27 → 0.65) and reads as a thrown stone. Captures 59a / 59b / 59c. |
| **BATON, 2026-08-09** | The round is **travelled**, not painted — and that is a correctness choice, not a style one | A painted tracer's on-screen life is the *asset's* clip, bounded once for the whole rail by `TRACER_CLIP_MS` = 933. This asset's five distance bands are 467 / 767 / 1167 / 2067 / 2433 ms, so painting it would put two of them past that bound and the tail would come back short with no signal — exactly the silent, one-directional failure `presentationTailMs` exists to prevent. A travelled sprite's life is `dashMs + 260` and owes the asset nothing. |
| **BATON, 2026-08-09** | The hit mark becomes a **dust puff** (`jb2a.smoke.puff.ring.01.white`) | Enumerated the same way. Every blue impact on the tier (`001`–`004`, `011`, `012`) is a spike starburst; `impact.water.02.blue` reads liquid; `side_impact.part.smoke.*` is crystalline shards at 3067 ms; `smoke.puff.centered.grey` peaks at luminance 87/255 and is too faint to read as an arrival. The one genuinely *blunt* alternative — `side_impact.part.shockwave.blue`, a concentric ring wave — is rejected on **mechanism**, not looks: its arcs face one baked direction and the impact is drawn with no rotation, so it would point the same way whichever way the shot went. The chosen puff is radial, peaks at 217/255, and takes no `impactClipMs`, so the promotion rule trims it to the ordinary mark's 833 ms unchanged. |
| **BATON, 2026-08-09** | **One matrix** repaints the slug *and* the shell's discharge column | `TRACER_COLOR_BATON` = hue 0, sat −0.85, **brightness 1.30**. The number to read is 1.30 — above 1, where the rejected value was 0.60. It says a different true thing about each element it touches: the slug's art is already greyscale (mean luminance 99/255 measured), so the *brightness* is what lifts it off a black floor; the column is `bullet.02`'s orange bloom, so the *desaturation* is what turns a fire blast into the pale gas flash of a reduced-pressure load. One matrix rather than two is what makes the shell's two elements agree — the standing uniformity ruling. |
| **BATON, 2026-08-09** | The masked-merge rule is widened from **colour** to **asset** | The baton treatment is the first overlay that swaps a *file*, and a bare overwrite would have made `column` a way to hand a pistol a shotgun's discharge blast — one field away from what `columnColor` is already forbidden to do. `AMMO_FX_REPLACE_FIELDS` puts `tracer` and `column` behind the same key-presence mask. No shipped behaviour changes; the guarantee becomes structural instead of conventional. |
| **SPREAD, 2026-08-09** | The shotgun is played **RAW**: buckshot throws the p.109 pattern, and which shot does is read from the **cartridge** at fire time | "Then do it RAW." The Core rules list the shotgun on their own Area Effect table — 1 m / 2 m / 3 m wide by Close / Medium / Long, 4d6 / 3d6 / 2d6, everyone in the path, no evasion. Deriving it from the caliber rather than from the stored `spreadMode` is not a style choice: every shotgun ammo item ever seeded carries `spreadMode: "single"`, so reading the flag would have made the book behaviour reachable only by hand-editing every ammo item in every existing world. Derived, an untouched world's buckshot patterns on its next shot with no migration. |
| **SPREAD, 2026-08-09** | ⛔ **The slug is a LOAD, because the registry has no slug cartridge to be** | The build spec asked for "the slug caliber". There is none: `CALIBERS` models **one** shotgun entry, `"00"`, labelled *"00 Buck / Slug"*, and all six gauge spellings alias onto it — so the cartridge physically cannot say which of the two is chambered. A slug is therefore expressed as a shotgun-family ammo **modifier** (`slug`, `spreadMode: "slug"`), which is also what it is: the same hull, a different projectile. Additive only — one row in a lookup table, one selector option, no schema, no migration, nothing re-seeded. **This is the build lane's call and not a ruling.** |
| **SPREAD, 2026-08-09** | An autoshotgun's N shells are **N rolls on ONE card** | No special autoshotgun rule exists in the recorded read, so RAW is that each shell throws its own pattern — and N patterns aimed identically *are* one pattern resolved N times. The mechanics stay per shell (N banded rolls per token, each through the armour pipeline, which is a different number from N × one roll the moment SP is in the way); only the aiming and the clicking collapse. Card text states the count; one result card lists the rolls. Captures 60b / 60c. |
| **SPREAD, 2026-08-09** | The pattern is **ghost orange**, at 0.10 against core's 0.5, with the hatch off | "Ghost orange … the old opacity was horrible to look at and it blocks things including the shots." Values and the reason core forces this to be done on the drawn object are in §3.2a. The hatch is the half that actually occludes, so alpha alone would not have answered the report. Captures 60a and 60a-control are the same region under both treatments. |
| **SPREAD, 2026-08-09** | The pattern is **GM-only** | It is an aiming aid the GM has not committed to yet. The table should not watch an unconfirmed blast hover over their tokens, and a player who can see it can read the GM's intent before the GM has one. Uses the shim's existing GAMEMASTER default. |
| **SPREAD, 2026-08-09** | **Confirm, then vanish** — and an ignored pattern expires on its own | The defect this replaces was pinned live: every spread shot created a region and *nothing* deleted it — no confirm path, no consumer for the round it recorded — so the count grew one per shot forever. Confirm now deletes on every exit that reached a real pattern, including the one where nobody was inside it. |
| **SPREAD, 2026-08-09** | Expiry is **two clocks**, and which one owns a pattern is decided when it is thrown | A pattern thrown during an encounter belongs to that encounter's rounds; one thrown outside any encounter has no round to wait for and belongs to a 60-second wall clock. Asking later — "is a combat running *now*?" — is wrong in both directions: a pattern thrown out of combat became immortal the moment somebody rolled initiative, and one thrown in combat was swept off the table if its own round ran long. The encounter id is stored, so it also survives that encounter being deleted. A pattern carrying **no** timestamp is litter from the build that had no expiry at all, and is read as expired rather than as immortal — which is what lets an already-littered world tidy itself on load instead of needing a migration. |
| **SPREAD, 2026-08-09** | The pattern reaches the **far edge of the target's own square**, not its centre | Found by the keeper, not by eye: ending the ray exactly at the aimed-at centre put that centre *on* the polygon's end edge, so whether the token the shooter aimed at was inside its own pattern came down to a floating-point comparison. Reproduced on the rig — a three-shell burst resolved against a bystander and missed the target entirely. Half the target's own width is the smallest overshoot that settles it, and it costs no other square. |
| **SPREAD, 2026-08-09** | An **untargeted** shell is thrown along the shooter's facing | The same answer, for the same reason, that the presentation rail already gives an untargeted shot (§6, "An untargeted shot is drawn along the shooter's own facing"). It was due east before. Honest limit, unchanged: it is only as good as a token's rotation, and the band stays Medium because an untargeted shot names no distance. Capture 60e. |
| **BURNING GROUND, 2026-08-09** | ⏪⏪ The **ground-crack asset is rejected outright**, not re-tuned | *"The 'on fire' effect that goes on the ground when incendiary hits is not what we're looking for. First off, it looks like a ground shock effect of some kind, not fire. It darkens and cools, making it not look like an active flame."* Half of "darkens and cools" was ours and half was the asset's, and the fixes differ: decoded off the installed GroundCrackLoop file its own luminance is **flat** — mean 55–57/255 and 46 % of the frame lit at every one of twelve sample points — so the cooling was our own envelope, a 900 ms fade on a 3200 ms life, i.e. 28 % of the element was a dim-down. What no envelope could fix is the picture: it draws glowing **fissures in the floor**, which is cooling magma. The family stays in the file as the armour-piercing load's *impact* mark, which is a different element and was never the thing reported. |
| **BURNING GROUND, 2026-08-09** | The fire is `jb2a.flames.orange.03.1x1` | Chosen from a closed enumeration of the installed tier — 2061 keys, every family whose name carries fire/flame/burn/ember/torch/brazier/lava/scorch/crack, then decoded frame by frame. Two facts decided it. **Top-down:** its own filename says 05x05ft, so it is a square ground plate; the tier's other genuine loops that hold their light are 400×600 (`Flames04`) and 400×1000 (`Campfire03`) portraits — a flame seen from the *side*, which laid on a floor reads as a wall sprite. **No decay:** 5000 ms, and its tail third measures **brighter** than its own middle (ratio 1.19), so it cannot cool inside its loop. Rejected with reasons: `campfire.01` / `bonfire.01` are ringed with **stones**; `braziers.*` has a bowl; `fire_trap.01` is a comet streak, not a fire; `fireball.loop_no_debris` is a whole burning field at 49 % coverage; `impact.fire` (then the incendiary hit mark, since withdrawn — §6) decays to **zero** by 1417 ms of its 2267 and is not a loop at all. |
| **BURNING GROUND, 2026-08-09** | ⏪ **N flames at the landing points**, not one at the target | *"I was picturing something more like little animated flame decals that stayed burning on the ground in the places the shots landed, not just on the target."* Neither branch invents a position: a fanning class already computes real per-pellet endpoints for its tracer, so a subset of those **is** where its shot landed; a single-bolt class puts every round on one aim point, so its rounds are scattered inside a 0.8-square disc — an admission that the exact square is not known, which is the same limit that makes the fan-out assign hits to the leading rounds. |
| **BURNING GROUND, 2026-08-09** | A pattern shot's fires belong to the **path**, and are placed on **confirm** | For buckshot the Core rules put the shot across the whole 1–3 m path and the module already asserts that by damaging everyone in it, so "where the shot landed" is not the target. The geometry is owned by the flow that drew it, and the fires go down when the **GM confirms**: an unconfirmed pattern is a GM-only aiming aid and a fire is not, so lighting the ground mid-decision would leak the aim and leave fires burning for a shot nobody resolved. The rail correspondingly draws none for a pattern payload, gated on the **same call** the two damage gates make (`spreadFlowModeOf`) so the three cannot disagree. |
| **BURNING GROUND, 2026-08-09** | The gate is now **one placement event per payload**, and two bounds replace the old one | The old rule said "one fire" and existed because the fan-out caps at 30 rounds — a per-round lingering element would be thirty fires on one square for one trigger pull. That bound is unchanged: the call still sits outside the round loop, so the loop cannot multiply it, and `maxPerPayload` (4) holds the placement itself down. A **second** bound is new because these live for 45 s rather than 3.2: `maxLive` (24) caps what may burn on a scene at once, enforced by ending the **oldest** — the shot a viewer is watching is the one that must be drawn. |
| **BURNING GROUND, 2026-08-09** | The scatter is **seeded from the payload**, not from `Math.random` | Sequencer broadcasts the resolved sequence rather than the code that built it, so today one client rolls and everyone draws the same fires — but a scatter that is only correct because of *where* it was computed is one refactor from two clients disagreeing about where a fire burns for the next 45 seconds. Seeding makes the agreement a property of the inputs. It is also the only way to pin a scatter in a test without pinning pictures: the keeper recomputes the plan from the seed the fan-out reported and compares by value. |
| **BURNING GROUND, 2026-08-09** ⏪ *the mark half is void — removed 2026-08-10* | Lifetime **45 s**, and the ground mark stays **one** per placement | 45 s is a look call, not a measurement, taken on the precedent the mark already set for a session-bound element with a cap in place of a persistence ruling; the fade is 5.6 % of it, against the 28 % that produced the report. The 45 s stands. The mark deliberately did **not** follow the flame count: it lived for three minutes, so four per burst is exactly the accumulation the payload gate exists to prevent, where four 45-second flames are not. |
| **SEAM, 2026-08-09** | The ammo's **id and its cartridge both ride the payload — beside each other, never one instead of the other** | The spread unit added `caliber` to `AMMO_EFFECT_FIELDS` and took `modifier` out with it, and **nothing failed**: `ammoFxKeyOf` falls back to a fingerprint of the mechanics when there is no id, so every load still resolved and every picture was still drawn. The one pair the fingerprint cannot split is `ap` / `dualPurpose` — byte-identical mechanics — so the entire visible cost was `dualPurpose` silently answering `ap`, which is the exact case the id was added to settle. The two fields answer different questions (which **load** is in the gun; which **cartridge** it is) and both are load-bearing. The real lesson is the keeper's, not the code's: every existing leg handed the resolver a payload it had built itself, so 610 checks could not see a field the seam never sent. The fix is one string; the guard is a leg that reads a **real** fired payload off the hook and asserts, on the same object, that the id answers `dualPurpose` while the id-stripped copy answers `ap`. |
| **SPREAD, 2026-08-09** | ⏪ The pattern's **world switch is part of the flow question**, asked at one shared site | Pre-existing gap, recorded as an open item since the spread unit and closed here. The switch was read only by the pattern hook, so with it **off** a shell was owned by nobody — the single-target gate stood down for the cartridge, the pattern hook stood down for the setting, and the shot did no damage at all. "Off" now means the module does not do patterns, so every shell takes the ordinary single-target route exactly as the slug already does. Put in `spreadFlowModeOf` (lookups.js) rather than at either gate because the guarantee that matters is that all **three** callers — both damage gates and the presentation rail's `patternFlowOwns` — cannot answer differently, and a second reader of the setting is precisely how they disagreed. ⏪ Supersedes the note at `patternFlowOwns` that the setting was deliberately not consulted "because neither damage gate does": neither did, and that was the bug. |
| **FR#25, 2026-08-09** | ⏪ An ammo recolour now reaches the **pellet fan**; the base fan stays untinted | "For incendiary on autoshotgun the little dorito shaped pellets themselves didn't get the same red treatment as the spiky cone and starburst. Make sure when you update the animation for one shotgun ammo type, it's updated for all." Expressed as `tracerColor: null` on the class row — declared repaintable, painted with nothing — so the base look is byte-identical and every recolouring overlay (`api`, `ap`, `dualPurpose`, `rubber`, `stundart`) lands on column and fan alike. ⏪ Supersedes FR#24's "shell pellets are never tinted" for overlays only. |
| **GROUND MARK, 2026-08-10** | ⏪⏪ The incendiary **ground mark is removed entirely**; the flames are unchanged | *"kill it."* The dark decal the burning ground used to leave under itself is withdrawn — the constant, the draw site and the two fields it reported on `fxGroundFire`'s return shape are all deleted rather than switched off, because a field that is always false is a mechanism a later reader has to disprove. **Revert values, so a restore is a transcription and not a rebuild:** key `jb2a.scorched_earth.black`, **1.5 squares**, opacity **0.7**, lifetime **180000 ms**, fadeIn **600**, fadeOut **3000**, `loopOptions({ loops: 1 })` (load-bearing — the asset is 6250 ms and an effect outliving its clip re-blooms by default), **below** the lighting, **one per payload** at the flames' **centroid**, delayed by the same arrival time the flames take. Two things outlive it: the fire's own 45 s lifetime, which was set on the precedent this element established and is still a cap; and the open decal-persistence question, now carried by the blood splash alone. |
| **AP FLAG, 2026-09-14** | The weapon's **AP checkbox draws the AP round** when the load is standard | RYNO: *"Fix it so that having the checkbox ticked also shows the AP ammo animation."* Same day the damage math stopped double-dipping the checkbox and the AP modifier (`resolveApProfile`: flag + standard load = one AP round; a named load wins). The picture had lagged the math: `ammoFxKeyOf` read only the payload's id and mechanics, and a flag-AP shot with standard rounds carried multipliers of 1, so it drew as standard. The resolver now applies the same rule last — `standard` + `ap:true` → `ap`; any named load keeps its key. Two keeper legs in the fx-rail suite pin both halves. |
| **FLIGHT LOOK, 2026-09-19** | No altitude scale (`entryScale` 1, ⏪ 0.55), an **overshooting descent** (`descentEase` easeOutBack over 3600 ms, ⏪ easeOutCubic / 2600) and an **off-centre station** (`hoverOffsetSquares` {0.4, −0.4}, ⏪ dead centre); the ladder after the hover shifts by +1000 ms (hover 4500, rings 4700, dust 4100, unload 5600) | User, after the first hands-on: the shrink-and-grow "doesn't quite look right… compare and propose a fix", then *yes* to the proposal. Compared against EskieMoh's reference macro (filed, import-staging): it has NO scaling — its approach is one `position.y` animation with `easeOutBack`, whose overshoot IS the "comes in low, then bobs up"; it hovers up-and-right of the zone for parallax; idle is a 2.5 s ping-pong. Our bob (0.16 squares / 2400 ms) was already close and stays. `stationPoint` is the one site for the offset (arrival and departure). |
| **AV CALL WINDOW, 2026-09-19** | The Trauma Team call is now **Call In An AV**: one window with a per-call **aircraft image** (sheet idiom, file browser), a **crew toggle** (tooltip on the label text only), a **squad list** of actor + count rows in step-off order with **no ceiling**, **drag-drop from the sidebar**, and every token **held inside the map** | User-ruled, verbatim spirit: no world setting ("a gesture that is opt-in by nature"), the sheet's own picker, generalise from medical to any AV, the checkbox with its tooltip "just over the text itself", mixed squads as a proof of concept, "allow unlimited placements… keep the philosophy of not hard limiting people", "never placed out of the map bounds", GM-only ("players shouldn't even see this button"). Built: `hullSpec`/`fitImageSquares`/`measureImage` (§2b.5), `seatSchedule`/`crewSeatPlan`/`crewRows`/`clampSeatToBounds` (§2b.2a), the window in `trauma-team-tool.js` + `trauma-team-crew.hbs` (rows cloned from a hidden prototype row — a `<template>` element does not survive DialogV2's render, rig-proven). The demo's own aircraft turned out to be `.from(tile)` in EskieMoh's macro, i.e. the GM's own tile image — which is exactly what this slot is. Keeper 174 legs; §4's plate-before-airframe leg re-pinned from a fixed 150 ms sleep to a bounded first-seen poll (engine create latency measured 212–487 ms that day). |
| **AUDIO LEGS, 2026-09-15** | The fx-rail keeper **drains the audio phase before counting**; wall-time sprite/audio sync is reported, not judged | Six legs went red the day FX_AUDIO_PHASE shipped (08-27) and were carried as a documented harness defect through three releases. Cause: the recorder on `AudioHelper.play` was read the instant a volley resolved, while every phased play is a `setTimeout` still pending. User, after the mechanism was explained: *"do it."* The keeper now waits for the recorder to reach the drawn-round count, BOUNDED by `FX_AUDIO_PHASE_MAX_MS + rounds × cadence + slack`, so a silent product still fails. The 100 ms wall-time sync leg is re-pinned to the phase's actual contract — every drawn round's audio arrives, and never leads its sprite by more than 100 ms — because on the headless software rasteriser the phase's own timer is starved and the picture leads its report by 250–385 ms (recorded in the FX_AUDIO_PHASE block); the gaps are still printed as numbers for the table listen. No product code changed. |

---

## 7. Testing story

**Audio counting (2026-09-15).** Every rail sound is phased (a timer), so a leg that counts plays must `drainAudio(expected)` first — a bounded poll on the recorder, never a fixed sleep. Wall-time sprite/audio sync is rig-dependent (timer starvation on the software rasteriser) and is reported, not asserted; the asserted contract is *arrives once drained, never leads by more than 100 ms*.

**The keeper.** `tests/cp2020-augmented-fx-rail.mjs` in the fork repo, run against a rig carrying
Foundry + this module + Sequencer + the free JB2A tier:

```
FVTT_URL=http://localhost:30004 FVTT_RIG_PASSWORD=<pw> node cp2020-augmented-fx-rail.mjs
```

What it pins, in outline: capability detection against the *installed* engine and tier · class
resolution from item type data, including the attack-type discriminator that runs ahead of the type
map · **every mapped database key resolving on the free tier** (so a paid-tier-only key is caught here
rather than by showing nothing) · the flash envelope by value, the applied write sequence, and that
**no document write reaches the shooter token** other than the face-target rotation · the fan-out's
counts and cadence · the ammo overlay resolution, every treatment's values, the tail threading, the
burning ground's placement gate, its planners and its scene cap, and the flash tint through the
darkness gate · **the pacing contract** — the anchored slot ladder and the drop decision as pure values
(including the separation guarantee at every shipped cadence and the last-round exemption), then live
both ways: the threshold held out of reach to prove a healthy client drops **nothing**, and the
threshold at the floor with a 30-round dart-load **shell** fan-out (a class whose own row draws a group,
so the load is one this host genuinely cannot keep up with and the refusals are real) to prove late rounds are dropped, the burst still ends on its own
schedule, the last round still carries the settle name, and the window still closes on the engine's
signal · **the api overlay after the report** — no promoted mark on any class, the eased hue with its
revert value, and the other promotions untouched · two real sessions, to
prove the socket relay draws a flash on a client the fire never ran on · a non-GM session driving a
write, because a rule that reads right and a write the server refuses look identical from the GM's
side · 0 console errors.

⭐ **§26, the arrival choke (2026-08-25)** — the clamp that stopped the fan widening with range
(§3.2c), pinned by value at both ends of the crossover. ⚠ **Every leg is written against the scene's
own pixels-per-metre and grid size, read live**, because which side of the cap a shot length falls on
depends on the scale (the book cap is in metres, the token cap is in squares) — a leg encoding one
rig's grid is the stale-grid class of red this suite has already paid for once, so the two probe
distances are **found by walking a ladder** rather than stated. What it pins: the three knobs and the
untouched `spreadRad` · a clamp not a replacement (inside the cap the fan is IDENTICAL point-for-point
to the pre-choke one) · the outermost pellet landing exactly ON the cap · each of the three capping
answers driven separately (**book**, **token**, **floor**), each constructed against the resolver's own
reported half-widths · the band agreeing with `lookups.spreadBandSpec` at five distances and a per-load
width override reaching it · every bail returning the class cone, and the floor never becoming the cap
on its own · the choked fan keeping the even ladder, the symmetry, the no-pellet-on-the-aim-line
property and the aim distance · a 400-seed jitter sweep never crossing the cap, and the nudge shrinking
with the cone · the incendiary ground points being pellet endpoints **of the choked fan** while the
un-choked cone puts them outside it · **the miss branch asserted untouched**, which is the tripwire that
goes red the moment anyone chokes it without the §8 ruling · two live trigger pulls at two ranges plus a
non-fanning class as the negative · a declared corridor capped by the book row alone (no body stands at
its far end) · `fxShot` deriving the choke on its own and honouring a threaded one · and the tail
arithmetic re-checked by value. ⚠ It also carries a **harness guard leg** — `canvas.scene` is this
section's own scene and both figures are drawn — because a leftover ACTIVE scene once made four
sections' tokens invisible to the canvas, at which point the fan-out synthesized an aim from the
shooter's facing and every geometry leg silently measured a three-square shot. That read as four product
failures; the guard makes it read as itself. ⏪ Making the spec **activate** its pinned scene was tried
on 2026-08-26 and **reverted the same session** — `Scene#activate` is a world write that rebuilds every
client's canvas, and from the keeper's own page it navigated the run out from under itself (39
unrelated legs red). The scene stays VIEWED; leaving the bench active is the rig cleanup's job. **Bench parity** is
`tests/cp2020-augmented-review-bench-smoke.mjs` §E2
with a fourth figure the provisioning script stands out at range — the three bench targets sit at ~10 m,
where the clamp does *not* bind, so without it the bench could never show the shipped look.

⭐ **§19, the review-fix section (2026-08-10)** — three legs' worth of blind spot the review found in
*this spec* rather than in the product, each written so that reverting its fix fails it. The chaos had
been varied across round **indexes** and never across two separate **trigger pulls**, which is exactly
the case the identity-only seed got wrong: §19 drives six pulls that differ only in their rolled damage
and requires six distinct pictures (the reverted seed gives one). The volley had been pinned as *which
loads own it* and never as *what a tinted or a dart load looks like once it owns it*: §19 reads the
matrix off the queued volley per load, and reads the dart fan on the loads that now escape it. And the
presentation canary shipped with **no leg at all**: §19b stands the asset modules down on the client and
provokes a whole discharge with every database key answering "missing", which must stay quiet — then
§19c puts the assets back and provokes the identical shot, which must speak, so the quiet half is not a
tautology. The pattern flow's half of the same review (the load's per-hit riders) is
`tests/cp2020-augmented-spread-zone.mjs` §9, which reads the state the two rider calls write — the shock
count and modifier, the threshold that modifier lowers with the rider removed as its own negative, and
the armed over-time turns — plus a plain load that arms neither and a pre-change pattern that still
resolves.

⭐ **§21, the single-file section (2026-08-10, extended to `stundart` 2026-08-11)** — the dart loads'
count, in three kinds of leg, and the third is the one that matters. **By value:** neither row names a
count or a cone; every single-round class resolves to no count for either load, and the *fan planner* is
asked with each entry and returns nothing, so the absence is asserted where it is consumed and not only
where it is declared; each load's own length, crossing, mark and colour are unchanged, and the two rows
are asserted **equal** on all five classes so a future divergence is visible rather than silent.
**Negatives:** a class whose own row draws a group keeps drawing it — the shell's 6 at 0.07 rad come
through the merge for *both* loads, which is the "if it's fired from a shotgun, no" half of the 2026-08-11
ruling read off the resolved entry and off the queue; the shell class row is unmoved; and — the leg that
guards the edit that could have gone wrong silently — `ammoRedefinesProjectile` still answers **true** for
each, off `dashSquares,dashMs` rather than off the count it used to answer off, so the escape from the
round-replacing branch holds (re-read on the stun-dart 00 shell specifically, the load that escape was
written for) and the tail arithmetic is untouched at 1003 ms. **Driven:** a recording surface counts what
is *handed over* — one mark per round drawn, exactly, for a single round and for a 20-round burst of each
load; the group form would hand over eight times that; and one shell round of the stun dart still hands
over six. **Measured:** the same 20-round payload is run twice on the real engine — once with no
overlay as a **control**, once with the dart load — with the audio stubbed to stamp the clock and the
engine's own end-of-element hook stamping it too, and the claim is the ruling itself: the dart load's
last mark leaves the screen when the ordinary stream's does. The control is what makes that honest, since
a headless rig adds seconds of its own drawing delay to *any* load; a fixed millisecond allowance would
have been pinning the host. Allowance = control + the two loads' tail difference (70 ms) + a stated
400 ms of run-to-run jitter.

⭐ **§20, two figures of one actor (2026-08-10)** — the multiplicity the spec had never varied. Every
other leg places exactly ONE figure per actor, so an origin lookup that answers "the first one placed"
could not be caught by any of them. §20 places two figures of one actor far apart, fires a payload that
NAMES the second, and asserts the rounds are hung on that figure, the muzzle work is placed at its
coordinates and nothing at the other's, the muzzle light is raised on its own key, and the resolver
answers it by value. The two fallbacks are legs of their own — a payload naming no figure, and one
naming a figure this client is not drawing, both of which must resolve exactly as before — and the last
leg puts the tail arithmetic on the same footing: the two figures stand at different distances from one
mark, so a shell's banded window reads **1200 ms** from the named figure against **1600 ms** from the
first, which is the same defect one layer along. The seam's half of the same question is
`tests/cp2020-augmented-b1-seam-payload.mjs`: it reads `attackerTokenId` **off the payload a real fired
shot carried**, once with the figure selected on the canvas and once with nothing selected, so both of
the ordinary capture paths are on the record.

**Assertion style.** Every pure helper on the rail (`muzzleSourceSpecs`, `pelletEndpoints`,
`moteEndpoints`, `smokePuffPlan`, `presentationTailMs`, `flashColorFor`, `ammoFxEntry`, …) takes an
injectable `rng` or plain arguments precisely so its output is asserted **by value**, with no canvas,
no engine and no shot. Anything that cannot be — which asset was queued, how many were emitted, what
colour a source was built with — is driven live and read back off the engine.

⚠ **And the limit of that style, which this unit exists to fix.** A leg that hands a pure helper a payload it built
itself proves the helper, and says **nothing** about whether the seam sends that field. `payload.modifier`
went missing from `AMMO_EFFECT_FIELDS` for a whole build while 610 checks stayed green, because every
one of them supplied the id in the fixture. `tests/cp2020-augmented-b1-seam-payload.mjs` is the answer
and is now the seam's own keeper: it fires bench guns **07** and **16** through the real UI path and
asserts `modifier`, `caliber` and the resolved overlay key **off the payload the hook actually carried**,
with gun 16 chosen because it is the one load a fingerprint physically cannot identify. Its sharpest leg
asks the resolver twice about the same real payload — once as fired, once with the id deleted — so the
record contains the fallback answering `ap`, which is what makes the id's presence a claim and not a
formality. The fx-rail spec carries the same question in miniature against the real bench items rather
than a fixture. **Any field the seam forwards wants one leg of this shape**; a fixture cannot fail for
the absence of something it supplies.

**Three sections are written as the inverse of the ones they replace, and one is written as an absence.**
The deletion sections are the newer shape and the more important one: when a mechanism is *deleted*
rather than retuned, the failure mode is a half-deletion — a dead constant, a mask entry, a row field an
overlay can still reach — and each of those is one line from becoming live again by accident. So the
column's nineteen legs became six that assert **nothing of it survives**: every constant and the helper
are `undefined`; no class row and no overlay carries either field; neither merge mask still names it; the
draw verb's own report has no `column`; and — driven — a live shell discharge puts exactly **one** bullet
family on the canvas, decided by file rather than by size, which is the assertion the old legs could not
make because both families were present. A seventh asserts the one thing that *did* survive: the shell's
fan is still declared repaintable-but-unpainted, because that ruling was about the mask and not about
the column. The `hollowPoint`/`safety` legs took the same shape — the rows are gone, both loads resolve
to the class row **by identity** (`===`, not a field comparison), their tails equal `standard`'s on all
five classes, the *fingerprint* still names them so the mechanics are visibly untouched, and
`impactScale` is still live on `flechette` so the deletion is two rows and not the field.

**The volley's legs pin a trial, which is a different job.** They exist so the user's ruling lands on a
known object and so the revert is provably one constant. The sharpest is the **band mirror**: our picker
is asserted against the *engine's own* `getFileForDistance` at every boundary (2, 4.9, 5, 6, 8.9, 9, 12,
14.9, 15, 20 squares), because the whole tail arithmetic is derived from which file the engine will serve
and a mirror that drifts is silent. Around it: the four band tails by value; that the 90 ft tail beats
the shell's own (so a fixed guess would open the window early); the chaos computed **twice** from one
seed and compared, with a 40-seed spread proving both knobs really move and stay inside ±5°; that
consecutive rounds of one burst differ; that the jitter rotation preserves the distance to 1e-6, which is
what keeps the band out of its reach; that buckshot claims the branch while slug and flechette do not;
that the pattern's **world switch** does not repaint the gun, driven with the setting really off and
restored in a `finally`; and then driven — the volley replaces the fan (`pellets === 0`), suppresses the
hit mark (`impact === false`), carries the settle name on itself, and the same shot without it draws six
dashes and a mark, which is the revert shape asserted rather than assumed.

**The baton pair's legs are written as the inverse of the ones they replace.** Two legs used to assert
that this pair's matrix was the only one that *darkened* and that it drew a *dull bolt and a small mark*.
Both facts are now false by design, so the replacements assert the opposite on purpose: that **no** live
matrix darkens and that the retired one appears on **no** shipped row; that the load is said with a
different asset on every class; that a class which painted its round now travels it; that the shell's
shot **count** and spread are untouched while its size and speed are replaced; that the mark is the dust
key at the class's own width with no `impactScale` anywhere; and that the tail is `240 + 833` on all five
classes. Two legs drive it live and read the file the *engine* was handed rather than the merge — an asset
swap is exactly the change a value-only assertion cannot see.

**The burning-ground section is written as the inverse of the one it replaces**, in the same way the
baton pair's was, because the rebuild made three of its facts false on purpose. Where the old legs said
the lifetime was *a few seconds*, that ONE fire was set, and that the fire was the crack family, the
replacements say the lifetime is **tens of** seconds, that a ten-round burst sets **four** fires and
(⏪ since 2026-08-10) **no** ground mark under them, and that the crack survives only as the
armour-piercing *impact* — a different element that was
never the thing reported. Around those sit the legs the redesign needs: both planners asserted **by
value** (a fanned class's fires must each be a member of the very pellet fan the tracer draws, and must
span it rather than cluster; a single-bolt class's must be N distinct points inside the scatter disc);
determinism computed **twice** and compared, with a second seed proving the seed is really the source;
the pattern's scatter checked against the **real polygon** with the module's own `pointInPolygon`, which
is deliberately a different piece of arithmetic from the ray-local construction that produced it; the
either/or by value on both sides; the scene cap **driven** — enough bursts to exceed it must leave the
cap's worth burning and not the sum — and the canvas clear leaving none; and the settle exclusion pinned
as an identity, that an incendiary payload's apply window is byte-for-byte the ordinary one on all five
classes. One leg decodes the shipped clip off the **installed file** and asserts its tail is no dimmer
than its middle, because "it darkens and cools" is a claim about frames and is answered with frames.

The gore unit added a section of its own, and it is almost entirely negatives, because four
independent gates each mean "this must NOT be drawn": the switch registered world-scoped and shipping
OFF · the reader following it both ways · the target-type answer by value for flesh, npc, vehicle,
powered armour, full conversion and the ruled cyberlimb case (which also asserts that the *zone*
routes to structure while the *actor* does not) · the asset key resolving on the free tier and the
installed file measuring the length the trim was chosen against · then live: nothing with the switch
off, exactly ONE splash from a ten-round burst, nothing on a vehicle, nothing on a full conversion,
nothing on a ruled fumble, nothing on a burst that misses, nothing when no token was aimed at, and the
scheduled tail identical with the switch on and off.

**The shot pattern has its own spec**, `tests/cp2020-augmented-spread-zone.mjs` (156 checks), because
what it tests is the damage rail and a canvas document's lifetime rather than anything the effect
engine draws. Thirteen sections: the derivation asserted by value across the whole caliber × load matrix
(including every gauge alias and both blanks) · the seam carrying the cartridge, checked against the
**shipped shell compendium** rather than a fixture, so a catalogue that stopped recording gauges would
fail here · the either/or, driven by raising the real hook and asking whether the single-target flow
**claimed** the payload — which answers "was a dialog opened?" without opening one · placement, with
core's own 0.5-and-hatched values asserted on an untouched region before ours are asserted on
ours · per-shell resolution against a **fixtured** band formula, so three shells must read `5, 5, 5`
and can never be one roll counted three times, driven by a real DOM click on the posted card's
button · both expiry rules as pure predicates by value, then driven live · cover occlusion · a source
scan for the two ways this could silently rot (the stored flag being read again, and
`region.behaviors.length`) · the whole placement-forward gesture as a real gesture, ending in the
**apply moment**: the resolution card arrives after the presentation floor with *nothing applied*
(no result card, the figure's damage still 0, the region still on the table), the press lands it, the
region goes, and a second press resolves nothing · the aim preview's **two wheels** — the plain one
widening the corridor a metre a notch (read through the readout, the confirmed corridor's `widthM` and
the planted region's own flag), shift+wheel moving the reach — with both floors, the house mark, the
per-aim reset, the board-target gate and a source scan proving the suppressive lane was left alone ·
and the two save **cadences**, counted
as cards: one death prompt for a three-shell burst on a Mortal figure, one stun prompt per damage
event below Mortal.

⛔ **The spec must not disturb the review rig**, and two of its legs exist only because of that. The
showcase encounter on :30004 is the user's, so the round rule is driven by raising `updateCombat` with
that encounter's **own unchanged round** and a backdated pattern — nothing about the combat is
written, and a leg asserts afterwards that it still stands where it did. The clock rule is reached by
clearing the pattern's recorded encounter, which is exactly the document state an out-of-combat throw
produces. Fixtures live in an empty lane far from the review targets: the first run of this spec put
its pattern across **Review · Shooter** and damaged it, which is also how the ray-overshoot defect
above was found.

**Traps a new leg will hit.** A `timeRange` end is a **budget, not a guarantee** — the media element
starts after the effect does and can run past the range end, so anything asserting "content X is never
drawn" must be measured against the video's own `currentTime`, not inferred from the constant · the
host refuses a media `playbackRate` below **0.0625** (it throws `NotSupportedError` and the clip then
plays at 1, which silently invalidates every held capture taken through it) · this rig renders at about
**12 fps**, so a `requestAnimationFrame` sampler sees a 200 ms effect three times and every duration
inferred from it is noise — sample on an interval and read the media clock ·
Sequencer randomisers roll once per section · `endTimePerc` is a no-op on
this build (use `timeRange`) · `rotateTowards` sets the movement destination · core packs colours to
**numbers** on source data, so compare in core's units · the capture seam must be applied *first* in a
chain (the engine reads the playback rate when it works out a trim point) · `endAllEffects()` between
sections can make the engine lose a race with itself, which is why the harness absorbs exactly that one
third-party signature and nothing else · **a multi-document create does not guarantee the order of what
it hands back** — this rig returned four tokens in database order, so a leg that destructured them by
position read the wrong target's result and two gates looked broken that were not. Create one at a
time, and assert the handle carries the actor its leg names.

**Capture seams.** Screenshots on a software rasteriser cannot catch a 110 ms sprite or a pellet that
crosses in under a frame. `_setSpriteRate`, `_setDashMs` and `_setFlashLevels` stretch the *clock*
without changing a single shipped value — sizes, trims, geometry and colour are untouched. Every image
taken through one says **HELD** in its filename.

**Provisioning — the review bench.** `tests/cp2020-augmented-provision-review-bench.mjs` builds the
whole review loadout: **one weapon per (class × distinct-visual load), each already loaded**, named with
a numbered prefix so the shooter's Combat tab reads as an ordered walk-down list. It is idempotent by
**rebuild** — every run deletes what it owns and recreates the same rows, one at a time, because the
Combat tab lists `actor.itemTypes.weapon` in collection order and not by name, so creation order *is*
the reading order. Re-running is therefore also the reset (magazines full, loads re-linked, damage
zeroed, targets back in position).

⚠ **"Loaded" on the ship target means `system.ammoItemId`, and only that.** That is the field the seam
reads (`ammoEffectFields`), so it is what puts a load's mechanics and its cartridge on the payload. The
`loadedAmmoId` / `loadedAmmo` snapshot pair exists on the **fork's** weapon schema and not on the
shipped system's; the provisioner writes the pair when the running schema carries it and reports when it
does not, rather than writing keys the DataModel drops.

⏪ It **supersedes** `tests/cp2020-augmented-provision-fx-ammo.mjs`, which stocked loose ammo boxes on a
shooter carrying unloaded guns and left the reviewer to load each one from the sheet. That design was
retired by the user on 2026-08-09: *"preload my guns with the right ammo and give me multiple guns of the
same type with different ammo so I can just go down the list and shoot each of them."*

The bench, as it ships (walk-down order, pistol → smg → rifle → shell → heavy):

| # | Weapon | Caliber | Load | Class | What that row exists to show |
|---|---|---|---|---|---|
| 01 | Stolbovoy St-2 Pistol | 10mm | `standard` | pistol | the class baseline — 0.70 sq mark; the control for 02/03 |
| 02 | Stolbovoy St-2 Pistol | 10mm | `hollowPoint` | pistol | ⏪ **nothing — the row was deleted.** It must draw exactly what 01 draws |
| 03 | Stolbovoy St-2 Pistol | 10mm | `safety` | pistol | ⏪ **nothing — same deletion.** Sameness across 01/02/03 is the pass condition |
| 04 | H&K MPK-9 | 9mm | `standard` | smg | the burst cadence (80 ms), mote spray, smokeless auto |
| 05 | H&K MPK-9 | 9mm | `rubber` | smg | **the baton treatment, now the only load wearing it** — `cannon_ball` slug + dust puff |
| 06 | Militech Ronin Light Assault | 5.56 | `standard` | rifle | the class baseline — 0.95 sq mark |
| 07 | Militech Ronin Light Assault | 5.56 | `api` | rifle | **burning ground on the single-target flow** — ≤ 4 flames in the scatter disc, and (⏪ 2026-08-10) no mark under them |
| 08 | Militech Ronin Light Assault | 5.56 | `ap` | rifle | near-white bolt + ground-crack impact; the control for 16 |
| 09 | Militech Ronin Light Assault | 5.56 | `flechette` | rifle | ⏪ **ONE grey dart per round, in the same stream the standard rounds come out in** (2026-08-10 ruling — was 8 darts a round from a class that draws one bolt). 1.1 sq at 170 ms with a × 0.70 mark: the dart language carried by colour, length and mark rather than by a count |
| 10 | Arasaka Rapid Assault Shot 12 | 00 | `standard` | shotgun | ⚠ **the VOLLEYBUL TRIAL — the adopt/veto ruling this bench exists for**; plus the RAW buck pattern + confirm + delete, and the shell's restored 1.9 sq lance |
| 11 | Arasaka Rapid Assault Shot 12 | 00 | `slug` | shotgun | **one heavy painted bolt** (new), and the single-target contrast — the one shell load that throws no pattern |
| 12 | Arasaka Rapid Assault Shot 12 | 00 | `api` | shotgun | **burning ground on the pattern flow** — ≤ 5 flames placed on *confirm*; the pellet fan red |
| 13 | Arasaka Rapid Assault Shot 12 | 00 | `stundart` | shotgun | ⏪ **a grey needle-dart fan** — no longer the baton's twin; ⏪ and since 2026-08-11 the fan is the SHELL's own six at its own 0.07 rad rather than the row's eight, which is the "if it's fired from a shotgun, no" half of that ruling standing up on the bench |
| 14 | Arasaka Rapid Assault Shot 12 | 00 | `flechette` | shotgun | a **grey** dart swarm — ⏪ now the SHELL's own six at its own 0.07 rad rather than the row's eight (2026-08-10), and a flechette pattern rather than a buck one |
| 15 | Barrett-Arasaka Light 20mm | 20/9mm | `standard` | heavy | the top of the impact ladder — 1.30 sq |
| 16 | Barrett-Arasaka Light 20mm | 20/9mm | `dualPurpose` | heavy | identical to `ap` by ruling — the pair the payload's ammo **id** exists for |

Every pairing is checked against `modifiersForCaliber` before the row is built, and every magazine's
caliber IS its gun's own `ammoType` string — so a load can never land in a barrel that does not take it,
and the check is the registry's answer rather than the script's. Sixteen rows, five classes, ten distinct
loads. ⏪ Since 2026-08-09 **three** of those loads deliberately draw nothing of their own —
`brassCased`, `hollowPoint` and `safety` all resolve to the class row itself — so rows 02 and 03 exist
to prove a *sameness* rather than a difference. The range is set up with it: three labelled targets (flesh · cyberlimb · vehicle) at 10–11 m,
inside every bench gun's Close band and in the pattern's Medium band, at zero damage, gore ON.

**The bench's own smoke test.** `tests/cp2020-augmented-review-bench-smoke.mjs` (39 checks) is not a
keeper — it pins no values. It answers one question: can each gun be picked up and fired with zero
loading steps, and does the thing that row exists to show actually reach the canvas? Every shot goes
through the **real UI path** (the sheet's fire button → the modifiers dialog → its submit) and every
claim is read off the **engine**: the payload the seam raised, the database keys Sequencer was handed
(`createSequencerEffect`), the region documents the pattern flow wrote. It drives blood on flesh and its
absence on the vehicle, the baton asset and its dust mark, the burning ground and (⏪ since 2026-08-10)
the absence of any mark under it, the buck pattern's whole arc — planted on the declared corridor, a
**resolution card with nothing applied and the region still on the canvas**, then the press that lands
it and clears it — the incendiary shell's fires arriving **only on that press** (with their absence
while the card waits as the negative), and the either/or by value on both sides — `payload.handled`
unset for buckshot and `"cp2020-augmented"` for the slug. It restores everything it disturbs.

⚠ **A resolution card is SPENT, not deleted**, so more than one sits in the log across a run. Both
sections that press one take the **newest** (`.at(-1)`); a first-match lookup presses an earlier
section's button, whose pattern is already gone, and the press reads as having done nothing.

⚠ **Two traps it hit, recorded because the next leg will hit them too.** `createSequencerEffect` reports
the **database key** a section was handed (sometimes with a variant suffix, `…yellow.1`), *not* a resolved
file path — a leg matching on `Sequencer.Database` filenames matches nothing. And the apply window is
**deferred until the presentation settles**, up to `PRESENTATION_CAP_MS` (8 s), so a window opened by the
*previous* shot arrives long after that shot's own read: a leg that counts windows must drain past the cap
before it fires, or it attributes one shot's dialog to the next one's payload.

### 7.4 Client-side failure shapes — what a dead-looking rail actually means

Three distinct things make the rail *look* broken, and they are told apart by where the evidence is.
Recorded 2026-08-10 after an evening spent chasing the wrong one twice.

| What the table sees | Where the evidence is | What it is | Cure |
|---|---|---|---|
| A client's OWN shots draw nothing; other clients' shots draw on it normally; rolls, magazine and damage all work | its console: many `canvas-effect.js` `Cannot set properties of null (setting 'volume')` from Sequencer's `_createSprite` | **The tab has run out of media players.** A browser caps how many media elements one document may hold, and a tab open for hours across hundreds of effects reaches it. From then on every video texture comes back null and the engine throws before anything is drawn. Nothing in the rail can see this — it queues its work and the work quietly dies downstream. | **Reload the tab.** The pool resets. Nothing to fix in the module; the canary below is what makes it self-reporting. |
| A client loading *while* effects are broadcasting logs ~6× `Cannot read properties of null (reading 'viewedScene')` at Sequencer's `shouldPlay` ← `sockets.js playEffect` | its console, during load only | **Relayed effect packets arriving before that client's canvas is ready.** Those effects skip. Cosmetic, self-limiting, not ours. | None needed. |
| Every client is fine but the module's whole combat layer is absent on ONE — attack rolls and magazine work, no damage window, no presentation | that client's console, near load: a `cp2020-augmented \| ready wiring` line | **A ready-time wiring step threw.** See §7.5. | Reload; the named step tells you what actually broke. |

⚠ **`document.querySelectorAll("video")` cannot measure the first row.** Sequencer 4.2.3 decodes into PIXI
textures from media elements that are never attached to the document, so the count reads 0 no matter how
many are live — measured on the rig across 150 effects in six batches (0 video nodes at every mark, 0
errors, `EffectManager.effects` back to 0 after each batch, so *ending* an effect does release it). The
ceiling is real but is not observable from page JS; it is reached by tab AGE and cumulative effect count,
not by concurrency, and a fresh session does not approach it.

### 7.5 The two canaries — the rail now reports its own silence

Both were built 2026-08-10 for the failure above, because every check that existed said the shot had been
presented while the screen stayed empty.

- **The presentation canary** (`_reportSilentPresentation` / `_confirmSilentPresentation`, effects.js).
  Counts what the ENGINE reports creating (`createSequencerEffect` → `_drawsSeen`) across one fan-out and
  compares it to the count taken before. It splits its message by `result.flashes`: non-zero means the rail
  reached its build sites and the engine made nothing → **this client cannot draw, reload it**; zero means
  the rail never asked → **a module fault, reloading will not help**. Silent when no Sequencer is installed
  (the light and the report are the whole presentation there, by design), **when no asset module is
  installed beside it**, when the rail deliberately bailed (`skipped`: disabled / unrecognised class /
  ruled fumble / **no shooter**), and when the count moved. Once per session.
  ⭐ **Two exception classes were added 2026-08-10** (review finding F1), because a healthy client tripped
  it in two ordinary situations.
  **(a) A sheet-fire by an actor with no token placed anywhere.** Every draw verb is shooter-gated, so the
  fan-out ran to draw nothing, reported nothing in `skipped`, and four seconds later told the table their
  module was faulty. The rail now bails with `skipped: "shooter"` — *after* the load and the counts are
  resolved, so the report still says what was fired, and *before* `_armSettlement`, so nothing is left
  waiting on a promise nobody resolves. It also silences the report from nowhere, since the shot's audio
  is played from inside the loop the bail skips.
  **(b) Sequencer installed, no JB2A.** Every key then misses and every sprite is skipped *by the
  silent-degrade rule*, so the creation count cannot move — while `flashes` is non-zero, which earns the
  "reload this tab" message for a client whose only problem is that it has no asset library, and which a
  reload will not install. Gated on `jb2aActive()`, which stays informational everywhere else
  (`fxDbEntryExists` is the real per-key gate) and is exactly the right question here, where the subject
  is not one key but whether there was ever anything to draw at all. The fx-rail keeper drives both halves
  and then **provokes the canary for real** with the assets back, so the quiet half is not a tautology.
  ⚠ **It must not read at the moment the fan-out resolves.** The creation hook for the last queued round
  routinely lands after that promise settles, and on a one-round shot it almost always does — the first
  version did read there, called a healthy client dead, and was caught by the fx-rail keeper's
  `0 console errors` leg on the same run it was written. The reading is now taken after
  `SILENT_CHECK_GRACE_MS` (4000) plus the shot's own `settleTailMs`.
- **The seam canary** (`renderEmitLive` / `assertRenderEmit`, seam-shim.js). The payload that starts all of
  this is raised from a wrap on the *global* `renderTemplate` — one shared binding, the only part of the
  shim another actor can replace, and it leaves no trace when it goes. The wrapper is now kept by identity,
  checked on every shot, re-asserted if it is not ours, and reported once. Emissions are deduplicated per
  card (`_emittedFor`) so re-asserting can never double-emit even if something wrapped ours.

---

## 8. Open items

| Item | State |
|---|---|
| ⛔ **THE THROWN AND LAUNCHED LOOKS ARE UNSIGNED — the arc, the rocket, and the three levels** | ⚠ **New 2026-08-27, build-lane calls made under the grenade unit's ruling.** The two assets are asset-native and decoded (§6), but nobody has *watched* them: the lob's readability at short range and the detonation mark's 2.0 / 2.4 sq widths. The knobs are `FX_CLASSES.thrown/rocket` (`impactSquares`, `tracerColor`) and the reverts are single fields (§5). ⭐ *Updated 2026-08-27:* the launched round's own picture was put to the user as a live A/B and **RULED** — the bolt was rejected and the ball ships (§6). What is left is not a look call but an **art ask**; see the next row. |
| ⛔ **A REAL ROCKET ASSET IS NEEDED — the user is sourcing one** | ⭐ **RULED 2026-08-27 (ledger #23br(b), #23bs, #23bu).** The `jb2a.bolt.physical.orange` trial was **rejected**: it *"still looks like a bullet"*, because a `stretchTo` draw takes its width from the asset's own frame and the tier's most elongated cut is its thinnest ink. The ball is back and shipping. The closed 79-file enumeration in §6 stands: **nothing in this tier meets all three criteria** (elongated · nose-first · no baked bloom). ⛔ **The open item is now an ART ASK, not a look call** — the user is sourcing a license-clean rocket-with-exhaust cut (a supplied Hellfire render was license-verified GPL 2.0 and therefore NOT vendorable into this MIT repo). When it arrives: vendor the file + a CREDITS entry + **one identifier swap**, and no setting. |
| ⛔ **THE THREE DELIVERY LEVELS ARE UNSIGNED BY EAR** | ⚠ **New 2026-08-27.** Report 0.7 / 0.75, detonation 0.85 / 0.9. Set by ORDERING rather than by listening — a detonation is the largest event of the shot but must not clip past the reports the rest of the table is mixed against — and the ordering is checkable against the other constants; the absolute levels are not. Knobs: `soundVolume` / `detonationVolume` on the two rows. |
| ⚠ **THIS LIBRARY SHIPS NO ROCKET-WITH-EXHAUST CUT** | ⚠ **An asset ask, recorded 2026-08-27 rather than worked around.** The only `launch.*` entry that decodes with a readable arrival is a BLACK cannon ball; `TRACER_COLOR_ROCKET` warms it through the rail's existing ColorMatrix mechanism, which is a tint on the wrong object rather than the right object. A ranged-template cut of an actual rocket motor would replace one field. |
| ⛔⛔ **SHOULD THE RAIL'S AUDIO WAIT FOR THE PICTURE? `FX_AUDIO_PHASE` IS BUILT, PROVEN AND SHIPPED OFF** | ⛔ **THE open call of the 2026-08-26 sync unit — a build-lane hand-back, not an omission.** The field report (*"2 shots still came out at the end after the last sound"*, most volleys, buckshot **and** the dart load) was root-caused to an arithmetic residual the arrival compensation **structurally cannot reach**: a round's own muzzle and tracer are issued with **no delay**, so `max(0, 0 − comp)` clamps to zero and the picture trails its own report by the engine's whole create latency on every round — measured **234 ms median against a 180 ms cadence**, i.e. two rounds trail before the renderer has fallen behind a single frame (§4.1c / §6). The only lever is to move the audio, because a sprite cannot be drawn in the past; the arithmetic admits exactly one consistent pairing, **phase = latency and arrival compensation = 0**, and that is what `FX_AUDIO_PHASE = true` turns on. **MEASURED, both states, same rig and instrument:** trailing round-elements after the last report go from a **median of 10 (worst offset 1374 ms)** to **0 in every volley**, on buckshot and stun-dart alike. ⛔ **It ships OFF for two reasons, both honest:** (1) it is a **feel change to every gun** — the report lands one engine-latency (~0.2 s) after the trigger resolves, and although the volley's *rhythm* is untouched by construction (one phase per payload, every round shifted equally), a trigger that answers late is a look call and look calls are the user's; (2) the only rig that can measure it is a headless **software rasteriser** that drops four rounds of eight, and on it the phase's own `setTimeout` is starved by the same renderer everything else is queued behind — sprite-vs-report gaps of **−256 to −385 ms** where the phase asked for 168, i.e. the picture ends up *leading* there. A client whose timers are not starved does not do that, and **the reporter's GPU is the only place the real number lives**. Enabling is one field; the seam `_setAudioPhase(on)` drives the other state so the keeper pins **both** (the defect reproduced with it off, the bound achieved with it on, and that on is strictly better by value). ⚠ The latency itself is **measured per client** (round 0 of each volley against an empty renderer, blended by `FX_ENGINE_LATENCY_ALPHA`, clamped by `FX_AUDIO_PHASE_MAX_MS`) — so `SEQ_PRESTART_COMP_MS` is now a **seed**, and the stale-constant problem is retired rather than re-tuned. |
| ⭐ **THE `harmlessDischarge` FUMBLE CLASS IS DRAWN AS NOTHING, AND THE RULING ALLOWED A MUZZLE** | ⚠ **A build-lane call made under the 2026-08-26 ruling's own escape clause, recorded so it is a decision and not an omission.** Row **6** of the base's fumble table — *"Weapon discharges or strikes something harmless"* — is the one class where a round genuinely left the weapon and yet no damage corridor is owed. The ruling asked for a **muzzle-only** presentation *"if the rail can do that cheaply within the fx skill's rules (spec block etc.), else silent; document the choice"*. It cannot be done cheaply: `fxShot` composes the flash, the muzzle sprite, the tracer/pellets and the arrival mark into **one Sequence**, so "muzzle without tracer" is a new **draw shape**, not a gate on an existing one — it needs its own frozen spec block, its own clock-2 answer, its own term in `presentationTailMs`, and its own Review·Shooter entry (§9's element contract). Silence is also the answer that stays in step with the resolution rail, which plants no corridor for this class either. ⛔ **Building it is a unit of its own**; the class already rides the payload, so the change is one branch at the `fumbleStandsRailsDown` bail in `fxWeaponFired` plus the new shape. The current answer is pinned by an fx-rail leg (`fumble class: the harmlessDischarge class draws nothing…`), so the day it changes, the keeper says so. |
| ⚠ **THE AUTO-ONLY-JAM FUMBLE BRANCH IS CLASSIFIED WHOLESALE, NOT BY ITS OWN ROLL** | ⚠ **A lane call, 2026-08-26, outside the user's ruling.** With `autoFumbleOnlyJam` on and an auto-class weapon the base **skips the printed table entirely** and rolls reliability instead (base `utils.js:617-638`), so there is no table row to map. The whole branch is classified `noDischarge` — a jam and the *"lucky you, it didn't jam - just a misfire"* pass are both rounds that never went down-range — which is the conservative direction: it never invents a shell in flight. The alternative is to read the branch's own reliability face against `reliabilityThreshold` (base `utils.js:479`) and rule the pass differently. One branch in `rangedFumbleClassFrom`. |
| ⚠ **COVER ZONES ARE NOT WALL-CLIPPED** | ⚠ **A named follow-up from the 2026-08-26 EXEMPT-clip ruling, recorded rather than guessed at.** The ruling asked for a zone-edge clip *"only if region-edge intersection is cheap"*. It is not: a Region exposes native **containment** (`testPoint`) and no ray-vs-edge query, so finding the edge along a ray means bisecting — neither cheap nor exact, and it would be a second geometry answer for a question `areaCoverVerdict` already answers. It also never arises under the shipped rule, because a valued zone answers **SOAKED** and SOAKED draws through by design. It would only matter for a GM who wants a zone read as *solid* (an exempting barrier rather than a soaking one), which is a cover-model question and not a presentation one. Nothing is reverted by a constant — there is no mechanism here yet. |
| ~~⛔⛔ **SHOULD A MISSED SHELL'S GROUP BE CHOKED TOO, AROUND ITS OWN LANDING POINT?**~~ | ✅ **CLOSED 2026-08-26 — RULED YES, and the same change closed the late-volley report.** The user ruled the pattern a property of the barrel rather than of the outcome (*"misses look the same as hits except they don't hit the target"*), and the per-pellet splay turned out to be the mechanism behind *"late rounds revert to the pre-choke wide spread"* — a burst's hits are its leading rounds, so every round after them took the splay branch. Built as proposed, with one correction the proposal did not carry: the cone is re-solved for the **landing** distance so the absolute group width is preserved exactly rather than varying with the reach roll. See §6, and the record of what was proposed follows, struck through: ⏪ **THE OPEN CALL OF THE 2026-08-25 choke unit — measured, proposed, NOT built.** The ruling covered the group that ARRIVES; a miss takes the other branch and was left exactly as it was. What that branch draws today: `missEndpoint` **per pellet** — each takes its own angle in ±`MISS_SPREAD_RAD` (0.209 rad ≈ 12°) *and* its own reach in 0.6–1.15 of the shot — so the group has no landing point at all, it has a region. Measured, in squares: at **4 sq** 1.9 wide × 2.2 deep · **8 sq** 3.8 × 4.4 · **12 sq** 5.7 × 6.6 · **16 sq** 7.6 × 8.8. Against the choked HIT group's 1.0 squares that is four to eight times the width, and it grows with range for exactly the reason the hit fan used to. **The argument for choking it:** the book's pattern is 1–3 m wide *wherever it happens to land* — a shot that went somewhere else is still a shot pattern, so it arguably should read as a tight group at the wrong address rather than as birdshot. **The proposed shape** (one line of mechanism, no new constants): roll `missEndpoint` **once per round** for the group's landing point, then fan the pellets about the shooter→landing ray with the same `shellChokeSpec` cap — with no body at the landing point only the book row binds, giving **0.5 sq of group at Close, 1.0 at Medium, 1.5 at Long**, while the landing point itself still goes up to 1.9 sq off-axis at 8 squares and 0.6–1.15 of the way out. **The argument against:** a miss reading as tight makes it harder to tell a miss from a hit at a glance, and the current splay is the only thing on the rail that says "that went wide" without a number. ⛔ **User's call.** Nothing is reverted by a constant here — the branch has no choke mechanism yet; building it is `pelletEndpoints`' `hit: false` path plus the resolver already shipped. A keeper leg (§26 i) asserts the branch is untouched today, so it goes red the moment anyone changes it without this ruling. |
| **The choke tightens the fan's DEPTH as well as its width** | ⚠ **A consequence of the 2026-08-25 clamp, stated at the site and here rather than discovered later.** `PELLET_CHAOS.reachFraction` scales the near/far jitter by the cone's *own lateral half-spread*, so a narrower cone narrows the depth in the same proportion: at 12 squares ±0.294 squares becomes ±0.175. That is the intended direction (a tight group is tight in both axes) and it keeps the load-bearing invariant that the irregularity lives inside the declared cone — but "how much near/far scatter does a tight group want" is a look call nobody has made. Restoring the old depth without the old width is one line: resolve the jitter against `entry.spreadRad` while the endpoints take the choked cone. It is deliberately NOT written that way today, because the clamp inside `pelletEndpoints` would then pile the outer pellets against the cap instead of spacing them. |
| **⚠ THE OTHER END OF THE SPAN — `bullet.02` paints past the target, and no anchor closes it** | ⚠ **Measured 2026-08-19, deliberately NOT fixed, and it is the open call of this unit.** The all-ten-cut decode was run at BOTH anchors, and the two mapped families fail at opposite ends. Behind the 200 px start anchor: `bullet.01` 39 px at luminance **107**, every band (fixed — `SPAN_ANCHOR_AT_MUZZLE`); `bullet.02` 0–4 px, clean. Beyond the end anchor: `bullet.01` 99 px at luminance **13–17**, i.e. invisible; `bullet.02` **143–145 px**, and at the **60ft** cut at luminance **226** — bright. Stretched, that is roughly **70 world px of lit streak past the aim point** on a 9–15-square shot, which is the ordinary rifle engagement, and dim at the other bands, which is why such a thing reads as "occasional". So the table's one word covers two artifacts: the SMG's tail is *behind the shooter*, the rifle's and the slug's is *beyond the target*. ⛔ **The anchor cannot answer this one, and the arithmetic says so rather than an opinion**: pulling the stretch endpoint back by the same half-token leaves 68 px (15ft), 57 px (30ft), 21 px (60ft) and 71 px (90ft) still past the target's centre against its own 50 px half-width — three of five bands unclosed. Closing it needs either a **per-band endpoint table** (which is the shape this rail's asset rule explicitly refuses — "an asset that needs a trim and a dwell and a derived rate to show one frame of itself is the wrong asset") or a **different projectile asset for the painted classes**. Both are user calls: one is a look change on four classes, the other is a replacement. **Nothing is reverted by a constant here — this item has no shipped mechanism yet.** |
| **The aim-point burning ground is broadcast AND performed on every client** | ⚠ **Observed 2026-08-19 while building the corridor shape; not changed, and not a look call.** The burning ground is the one per-shot element delivered by the *engine's* broadcast rather than `.locally()` — its scene-wide census and its late-joiner replay need the engine's shared bookkeeping (§1, `MSG_SCORE`). But under the performance score **every** client runs `fxWeaponFired`, so the aim-point branch plants one broadcast set **per connected client**: N stacked copies of the same seeded points, each eating the same `maxLive` cap. It hides itself — the points are identical, so the copies land on top of each other, and the cap evicts the excess — which is why nothing has reported it. The new **corridor** branch carries a `!remote` gate for exactly this reason (the firing client plants, the engine delivers); the aim-point branch was left alone because changing it under a look-report unit would move a shipped element's density with no ruling behind it. The fix is the same one line; it wants a deliberate unit and a re-run of the ground-fire census legs. |
| **Do the pellet arrival marks need the standalone treatment the hit mark got?** | ⚠ **Open, 2026-08-17.** The phase measurement (§6) moved the hit confirmation and the blood spray out of the shot's shared sequence and compensated the engine's start-up floor; the shot-pattern classes' per-pellet arrival marks still ride the shared sequence with their per-pellet delays, so they plausibly carry the same lateness class against the corridor's arrival-timed audio. Measure a shell class on the phase instrument (`tests/_probe-fx-phase.mjs`, swap the fixture to a spread weapon) before touching anything — the rifle's numbers do not transfer, and the instrument exists so nobody guesses twice. |
| ~~The ammo's `modifier` id is ruled onto the payload but is not on it~~ | ✅ **CLOSED 2026-08-09.** `AMMO_EFFECT_FIELDS` had had `modifier` **replaced** by `caliber` rather than joined by it, so `payload.modifier` was `undefined` on every real shot and every load resolved through `ammoFxKeyOf`'s fingerprint branch — collapsing `dualPurpose` onto `ap`, the one case the id exists to settle. Both fields now sit in the list, with the comment block saying why one may never displace the other. The guard is the point: `tests/cp2020-augmented-b1-seam-payload.mjs` now fires bench guns **07** (`api`, 5.56) and **16** (`dualPurpose`, 20/9mm) through the real UI path and asserts `payload.modifier`, `payload.caliber` and the resolved key off the payload the hook actually carried — plus, on that same object, that stripping the id makes it answer `ap`. Reverting the one string turns four of its legs red. See §6. |
| **The burning ground's size, density and lifetime are not signed off** | ⚠ **Still open, and the budget half moved 2026-08-13.** The asset was chosen by measurement and the placement was ruled, but the numbers are look calls the build lane made: one flame is **0.9 squares** (picked off a 0.5 / 0.7 / 1.0 / 1.6 comparison on the dark range), a payload places **up to 4** and a pattern **5**. The **lifetime** and the **scene cap** were trimmed on the user's ruling to ⏱ **25 s** and ⏱ **12** (⏪ 45 s / 24) against a profiled ~0.36 % of a frame per live flame — but those two numbers are the build lane's proposal too, and re-tuning either by eye is one field: `GROUND_FIRE.lifetimeMs`, `.maxLive`, `.squares`, `.maxPerPayload` / `.maxPerPattern`. Captures 61a–61d. |
| ~~A scattered shot pattern and the rounds drawn for it point at two different places~~ | ✅ **CLOSED 2026-08-13**, the same day it was raised. It was raised because the scatter was rolled inside the plant, on the **active GM's** client, after the **firing** client's fan-out had already resolved its axis toward the aimed point — two clients, two rolls, two answers, and on every miss the rounds crossed one line while the pattern was planted on another. The dice now roll **once**, at the seam where the payload is assembled (`seam-shim.js`, firing client), guarded by `payloadScattersOnMiss`, and ride the payload as `spreadScatter: {dirFace, distFace}`; both rails turn those two faces into a landed point through the one pure site they share (`combat/scatter-table.js` `scatterLandedPoint`, clamp included), and the plant **never re-rolls** when the faces are carried. Results travel, not a seed — the payload is relayed as JSON and there is no cross-client generator to re-run. A roll is kept in the plant for payloads that carry no faces (an older client mid-update, a macro or keeper calling the plant directly, and the fork, where the shim is dormant). Pinned by `tests/cp2020-augmented-spread-zone.mjs` §14g: one forced-miss payload drives both rails and the drawn endpoint and the planted centre are asserted to be the **same coordinates**, with the hit case asserted at the aim. See §4.4. |
| ~~A shell fired with the shot pattern **switched off** is claimed by neither flow~~ | ✅ **CLOSED 2026-08-09.** The world switch is now part of the flow question itself, asked at one shared site (`spreadFlowModeOf`, lookups.js) by both damage gates and by `patternFlowOwns`. With the pattern off a shell resolves to `single`, so the ordinary apply flow claims it exactly as it claims a slug, and the fan-out draws an incendiary shell's burning ground itself because no confirm will. Pinned three ways: the spread-zone spec drives a shell with the setting off and asserts the single-target flow **claimed** it (and that no pattern was placed), the fx-rail spec drives the same payload's fires on the rail, and a source leg asserts the damage rail reads the setting **nowhere** of its own. Both specs restore the setting in a `finally`. See §1.1a and §6. |
| **The baton round's final look is not signed off** | ⚠ **The open item of this unit.** The darkening was rejected and the replacement was chosen, built and shipped while the user was away, so what is in the file is the build lane's best call and not a ruling. Three candidates were composed on the rig and photographed on **both** classes the uniformity rule covers — the SMG (rubber 9mm) and the shell (stun-dart 00) — against the rejected look as a control: **59-AB-smg-all-candidates-HELD.png** and **59-AB-shell-all-candidates-HELD.png** are the two grids to open, with per-candidate files 59-control / 59a (slug) / 59b (slug + dust, **shipped**) / 59c (stone) beside them. Every frame is HELD: the crossing time is stretched to 1200 ms for the camera, which is the only value the captures do not show at its shipped setting. A veto is cheap by construction — the whole treatment is `BATON_ROUND` plus one matrix plus one impact key, and the retired matrix is still declared one row field away. |
| ~~The discharge column's on-screen presence at the new trim~~ | ⏪ **RETIRED 2026-08-09 BY DELETION.** The user replaced the element rather than ruling on it: the column is gone and the shell draws the ordinary muzzle lance at 1.9 squares with the 220 ms dwell that was always ruled for it. There is no longer an on-screen presence to call. §6. |
| ~~⚠⚠ **THE VOLLEYBUL IS NOT ADOPTED**~~ | ✅ **CLOSED 2026-08-11 — VETOED at the bench.** §6 and §3.2b carry the verdict and what replaced it. The trial's own record follows, struck through: ⏪ Buckshot draws the volley clip on trial, at the user's own instruction to try it live at full range. Three things need eyes in motion and none of them can be measured: **(a) adopt or veto** the whole-clip look with its baked arrival fireballs; **(b) the chaos** — is a random mirror plus ±5° of aim jitter enough, too much, or the wrong kind of variation (`VOLLEY.jitterDeg`, `VOLLEY.mirrorFlip`); **(c) the miss** — a missed volley still lights fireballs in the dirt, because the arrival is baked into the asset and cannot be separated from the crossing. Accepted for the trial; capture **67c** is the frame to look at. Revert is `VOLLEY.enabled = false` and nothing else. Captures 67a / 67b / 67c / 67h. |
| ~~The volley draws **five** rounds where our fan draws six~~ | ⏪ Moot with the veto — the shell row's `pellets: 6` is what draws. Recorded so it is a decision rather than a gap. The asset's round count is baked in and is not a knob; the shell row's `pellets: 6` is untouched and returns the moment the trial is switched off. Nothing in the rules ties the drawn count to the damage, which is resolved by the p.109 pattern and not by sprites. |
| ~~The volley's arrival bloom reaches ~0.7 of a square past the aim point~~ | ⏪ Moot with the veto. Measured off the installed clips (the front edge holds at 0.94–0.99 of frame after arrival). It is the asset's own composition, not a placement error, and it is why the hit mark is suppressed rather than merely moved. |
| **The dart grey is a build-lane pick** | ⚠ The *rule* is the user's (grey = darts, orange = balls and bullets, under the realism razor). The *numbers* are mine: hue 0, saturate −0.90, brightness 1.15. A veto is one constant (`TRACER_COLOR_DART`) and it reaches both dart loads at once, which is the point of it being one constant. Captures 67f / 67g / 67x and the 67fgh triptych. |
| ~~Whether the stun-dart load should be allowed on ordinary cartridges~~ | ✅ **CLOSED 2026-08-11 — leave it as it is.** Asked whether to widen `AMMO_MODIFIERS.stundart.families` past the shotgun family so the load could reach a stream-firing weapon, the user ruled the question shut along with the bench row that raised it: the bench is for the loads the product ships, not for arranging a state it cannot otherwise reach. The family lock stands, the registry gate and the ammo sheet keep refusing the pairing, and no data was changed. The revival path, if it is ever wanted, is in §6 under the same date. |
| **The shell lance at 1.9 squares is a build-lane pick** | ⚠ The *restoration* is the user's ruling; the *width* is mine, chosen against the ladder (rifle 1.6, heavy 2.1) and verified as a drawn 190 px on a 100 px grid. One constant, `FX_CLASSES.shotgun.muzzleSquares`. Capture 67d has the two shells and the rifle in one frame. |
| ⭐ **A second volley variant exists and has never been drawn** | ⚠ **Found during the 2026-08-11 veto, needs eyes before anything changes.** `jb2a.volley_of_projectiles_Line.bullet.001.002.orangeyellow` decodes as 32 small blobs at mixed depths where the vetoed variant decodes as 7 in two aligned ranks — i.e. it may be the "small balls, irregular grouped spread" the ruling asked for, in one asset. Not adopted: the ruling requires captures first, and at 4867 ms it would need a trim and an engine-wait cap before it could carry a settle tag. §3.2b has the decode. |
| ~~The pattern now resolves itself, with nobody left to press anything~~ | ✅ **CLOSED 2026-08-13 — the branch was taken.** The item offered two readings of "the resolution opens at the content end" and the user ruled for the second: **restore the apply moment.** `_placeSpreadZone` still awaits the same `presentationSettled(payload)`, and then posts a **resolution card** (`templates/chat/spread-resolution.hbs`) instead of calling `_confirmSpreadZone`. The card states the corridor's band, width, banded formula and shell count, lists **one row per figure the corridor caught** (in pattern / behind cover — exempt), says the p.109 basis in one line (`SpreadResolveBasis`), and carries **one** `.cp-confirm-spread-zone` control — the same class the guessed-corridor card uses, so one dispatch, one GM relay and one card-lock serve both. The region **stays on the scene** until that press resolves it; an unpressed one is still collected by the two expiry clocks it already had (round advance in combat, `SPREAD_ZONE_TTL_MS` outside one). Nothing about the rail moved: the wait, its floor and its cap are unchanged, and the card is posted from the damage rail rather than from the presentation. Pinned by `tests/cp2020-augmented-spread-zone.mjs` §10g (card arrives after the presentation floor, **nothing applied** — no result card and the figure's damage still 0 — then the press lands it, the region goes, and a second press resolves nothing) and §12 (an ignored card does not make the pattern immortal). |
| **The aim ghost's alpha and the readout's wording are build-lane calls** | ⚠ The gesture and its order are the user's; the ghost is drawn at **0.18** where the planted pattern sits at 0.10 (it is being dragged, against a dark map, by the person who owns it), and the readout reads `"{band} band — {width}m wide, {dmg}"`. One constant (`SPREAD_PREVIEW_FILL_ALPHA`) and one i18n key (`SpreadPreviewReadout`). |
| ~~The buckshot fan's new look is not signed off~~ | ✅ **CLOSED 2026-08-14 — the eyes arrived, from the LIVE table, and re-ruled it.** The 0.7 dash was ruled out (*"pellets are too small"*) and re-reverted to **1.0**, with `sizeFraction` tightened 0.25 → **0.15** so the smallest pellet stays clear of the 0.5 "dirt" floor. `slotFraction` 0.9 · `reachFraction` 0.35 · `staggerMs` 45 are untouched and remain build-lane numbers, but the look they serve has now been seen and redirected in play. §3.2b, §6. |
| ~~The pellet arrival marks are a build-lane call, and so is the razor split~~ | ✅ **CLOSED 2026-08-14 — re-pointed dust → fire on the user's ratification.** The dust rings were rejected from live play and the fire look was put to the user as a conscious razor override and ratified: `PELLET_ARRIVAL` = `explosion.01.orange`, 0.45 sq, 550 ms. The razor's mechanism survives — the `entry.groundFire` gate still keeps the incendiary shell's arrival to its own persistent flames, so no load gets two arrivals on one square and the 2026-08-09 blast-ring withdrawal stays honoured. Revert is the dust pair, recorded at the site. §3.2b, §6. |
| **Six pellet marks land on the same square as the restored aim-point star** | ⚠ **Raised by the build, needs eyes.** The veto restores the hit-confirmation star (1.15 sq at the aim point) *and* the ruling adds six 0.45 sq marks at the pellet endpoints — and on a hit the pellets converge within 0.28–0.84 squares of that aim point, so the seven marks overlap. The stagger spreads them over a few frames rather than stamping them at once. If it reads busy in motion, dropping **either** is one edit: the star is the class's `impactSquares`, the marks are `PELLET_ARRIVAL`. |
| **The arrival ladder lengthens the apply window on painted classes** | ⚠ **Stated so it is a decision, not a surprise.** The mark is now drawn at the round's arrival, so the settle floor grows with it — the rifle's tail goes 933 → **1200** ms at the 30ft band and **1533** ms at 90ft, and a long shot therefore holds the damage window a little longer than it did. That is the correct direction (over-stating is safe, under-stating opens the window over a mark still coming) and the engine's own end still ends the wait first in ordinary play, but it is a felt change at the table. |
| **The two impact clips are not signed off by ear** | ⚠ **The open item of this unit.** The *feature* and the two files are the user's picks (`flesh-01` = *Bullet Blood 3*, `sdp-02` = *HeavyBulletPing*, kept out of a 40-candidate audition). The *levels* are the build lane's: `HIT_SOUND_VOLUME` **0.55** and the structure clip's peak-match `gain` **1.1677**. ⚠ Peak-matching does **not** equalise them by ear — the structure clip carries **5.85 dB** more energy in its loudest 100 ms because it rings and the flesh clip does not, so it will read as the bigger event at a matched peak. That may be correct (a round into a vehicle IS the bigger event) but nobody has ruled it. Two constants revert either half. The audition manifest also records the user's own reservations about both files: `flesh-01` reads to two commenters as a *knife*, and `sdp-02` is honestly-labelled kitchenware foley described as "not loved". |
| **`sfx()` carries the same locked-context hazard the impact leg now guards** | ⚠ **Found while fixing the impact leg 2026-08-12, deliberately NOT changed.** A shot fired on a client whose audio context has never been unlocked hands back a promise that never settles, and the report then plays whenever the first click happens rather than when the shot did (§6, same date). The impact leg skips outright; `sfx()` still parks, because changing it changes SHOT audio behaviour and that is a different unit's call. One line if it is wanted: the same `game.audio.locked` guard, with a `skipped` report. |
| Audio for the ammo treatments | Sourcing owed; no runtime pitch variation is available through this host's audio API (verified against core's audio sources — no `playbackRate`, no `detune`). |
| ⭐ **The score re-opens the pitch-variation question** | ⚠ **New with the 2026-08-15 transport rebuild, deliberately not taken as a rider.** The old objection to poking `Sound#sourceNode`'s Web Audio rate was that only the FIRING client would hear the variation while the broadcast copies played straight. Under the score every client plays its own copy, so a local rate wobble would now be uniform by construction. Still a design call (it reaches into a node core does not surface), recorded here so it is chosen rather than stumbled into. One site if wanted: `sfx()` / the hit-sound `fire()`. |
| ~~Real decal persistence~~ | ✅ **MOOT 2026-08-28.** The question belonged first to the incendiary ground mark (removed 2026-08-10) and then to the hit spray alone (removed 2026-08-28). Nothing on the rail asks it today; it returns with whatever element next wants to leave a mark. |
| ~~Animations run in slow motion and trail out after the shooting stops~~ | ✅ **CLOSED 2026-08-09.** Measured, not guessed: a fixed per-round sleep against a starved timer compounded to **2.24×** on every burst size tried. Anchored schedule + drop rule brings a 30-round burst from +6 461 ms of drift to **+89 ms**. §4.1a, and the keeper drives both halves. |
| ~~The out-of-combat pattern TTL may not be deleting~~ | ✅ **CHECKED LIVE 2026-08-09, and it works.** A real fired pattern was placed out of combat, was still there at 20 s, and was removed by the module's own interval at **70.0 s** (TTL 60 s + one 15 s tick), with nothing called by hand. What had been seen lingering was a different rule — see the row below. |
| **A started encounter that never advances a round keeps its patterns forever** | ⚠ **Found during the 2026-08-09 autopsy; needs a ruling, not a fix.** 11 patterns were sitting on the rig's review scene 105 minutes after they were thrown. All of them belonged to an encounter that was **started and still on round 3**, and both clocks decline them by design: the wall-clock rule stands down whenever the owning encounter is running (`encounterRunning`), and the round rule only fires on a round **advance**. So an encounter left started and idle makes its patterns immortal. That is the rules as written — a pattern belongs to the round it was thrown on — but a table that stops advancing rounds accumulates them. Options are a wall-clock backstop for in-combat patterns, or a sweep when an encounter is deleted; both are design calls. |
| **A shooter resolved from a token on a scene nobody is looking at draws the shot from that scene's coordinates** | ⚠ **MEASURED 2026-08-10 (review finding F2), needs a ruling.** `shooterTokenOf` falls back to `tokensOf(actor)[0]`, which reaches **across scenes**. Probed on the rig: an actor whose only token sits at (2200, 2400) on an unviewed scene, fired while the GM views a 2800 × 2000 scene, queued **four sprites on the viewed canvas** — the lance at (2216.8, 2412.6), the tracer stretched from (2200, 2400) to the aim at (650, 650), the impact and the blood on the target — i.e. the shot is drawn from a point 400 px **below the viewed scene's own bottom edge**. The `skipped` bail added the same day does not cover it: that fires only when the actor has **no token anywhere**. ⭐ The second half of the finding is **REFUTED**: the off-scene token's rotation does **not** change. `faceTargetTurn` does compute a turn (138.366°, delta 138.366°, 220 ms), but the write throws — *"You must provide an `_id` for every object in the update data Array"*, the exact cross-scene `TokenDocument` hazard `mech/light.js` already documents — and `faceTarget`'s own try/catch swallows it as a warning. So the defect is a misdraw, not a stray document write. Options: prefer a token on the **viewed** scene and treat "none here" as no shooter, or keep the cross-scene fallback and skip the draw. Both are design calls. |
| **A pattern on an unviewed scene survives a round advance** | ⚠ **CONFIRMED 2026-08-10 (review finding F8), cosmetic, needs a ruling.** Probed on the rig with the probe's own encounter: a pattern placed on scene A at round 1, the GM then viewing scene B, `combat.update({round: 2})` → **the pattern is still there**, while the pure rule (`spreadZoneRoundExpired`) says `true` for exactly that pattern. Both expiry paths walk `canvas.scene` only. Returning to A and advancing to round 3 collected it. So it self-corrects the moment the GM looks back and a round passes; the fix would be to walk the pattern's **own** scene (`areasByFlag` per scene, or the combat's scene) rather than the viewed one. |
| **A missed PAINTED round is scheduled off a different band than it flies** | ⚠ **MEASURED 2026-08-10 as F5 against the volley, RE-MEASURED 2026-08-11 against the arrival ladder that replaced it (§4.2a); still no ruling.** A miss draws **no mark at all**, so nothing visible hangs on it — what moves is the scheduled floor. The old volley reading follows for the record: ⏪ A missed shell stretches to `missEndpoint`, whose reach is **0.6–1.15 ×** the true aim distance, while every timing came from the true aim's band. Swept by value over the reach range: at 6 squares the drawn file is a **shorter** band 42.3 % of the time, at 12 and 20 squares 27.4 % — all in the safe direction (the tail over-states). The unsafe direction is confined to the neighbourhood just **under** a boundary, where 1.15 × reaches the next band up: at 4.5 squares **7.5 %** of missed shells draw a longer band (tail under-stated by **200 ms**), at 8.5 squares **16.9 %** (**400 ms**), at 14.5 squares **21.4 %** (**400 ms**). It moves the **scheduled floor** only: the settle still waits on the engine's own end for the effect that was really drawn, so the exposure is the no-engine fallback rather than ordinary play. |
| ~~**The arithmetic still prices a volley for a shot the fan-out now refuses**~~ | ⏪ **Moot with the veto** — no volley term is resolved for any payload. The reading for the record: ⚠ **MEASURED 2026-08-10 (F5a), no ruling.** `payloadPresentationMs` resolves its volley spec without the `&& shooter` guard the fan-out applies, so a buckshot payload from an actor with no token computes **600 ms** (the 15ft band at a zero-square aim) for a shot the rail now reports as `skipped: "shooter"` and does not draw at all; the same payload with no volley term computes 983 ms. Harmless today — a caller waits a beat over an empty canvas — but the two answers should come from one question. |
| The structure predicate asks the ACTOR, not the hit location | A cyberlimbed character reads as flesh even when the round struck the chrome arm — so the impact AUDIO takes the flesh clip. The payload carries how many rounds landed and never where, so the per-zone answer does not exist at draw time; getting it would mean the seam forwarding hit locations to the presentation rail, which is a change to what the payload *is*. Recorded as a known limit, not a defect. (Inherited from the removed hit spray, which asked the same question.) |
| ~~The spray is routed above the lighting~~ | ✅ **MOOT 2026-08-28** — the element was removed, so the rail takes no departure from its own routing rule anywhere. The measurement and the trade are in §6 for whoever rebuilds it. |
| ~~**The rebuilt spray is not signed off**~~ | ✅ **ANSWERED 2026-08-28 — by removal.** It never got its sign-off and the user's verdict when it came was *"it never looked right"*. The element is out for this release; §6 carries every number a rebuild would start from. |
| **The incendiary load still burns the ground the target is standing on** | ⚠ **Raised by capture 64c, needs a ruling.** The blast ring the report named is gone. But on a hit the aim point *is* the target's square, so the burning ground — which was ruled to stay — still lands there and reads as fire on the target. If what was actually objected to was the fire rather than the ring, the fix is a different one (offset the landing points off the target, or suppress ground fire on a hit). One look at 64c settles which. |
| **The slug is modelled as a LOAD, and that is a build-lane call** | ⚠ **The open item of the spread unit.** The registry has one shotgun cartridge, `"00"`, labelled *"00 Buck / Slug"* — so nothing about the caliber can say which is chambered, and the build expressed the slug as a shotgun-family ammo modifier instead (see §6). The alternative is splitting the cartridge into two registry entries, which is a migration and a re-seed and would break the gauge aliases that currently all point at one id. A veto is cheap by construction: the whole thing is one row in `AMMO_MODIFIERS`, one option on the ammo sheet's spread selector, and the first branch of `spreadModeForAmmo`. |
| One shipped shell weapon records **no gauge** | 10 of the 11 shell weapons in `supplement-shotguns` carry a gauge in `ammoType`; one carries an empty string, so it reports no cartridge and throws no pattern until an ammo item is loaded. Same shape as the known blank-`vehicleType` data gap, and it belongs to the pack-data sweep rather than to this rail. |
| The pattern's look is **verified on v14 only** | `spread-zone-look.js` carries a v13 branch (a MeasuredTemplate's own alpha, and its control icon hidden) written from that core's API and never run: the ship target is v14 and the rig is v14. Structurally the same two facts; it is untested and says so at the site. |
| ⭐⭐ **ELEVEN CONDITIONS HAVE NO TREATMENT AND ARE WAITING ON THE USER** | ⚠ **The open item of this unit, and it is a batch of calls rather than a defect.** The instruction was that conditions which do not read straight across from the source material get adapted **with** the user, so the inventory (§2a.1) is closed and complete while the look for each of these is deliberately blank. Each becomes **one row** in `STATUS_FX_ROWS` — a table entry, not a code change. In the order I would ask them: ① **wound state** (`actor.woundState()`, 0–10 — the one every table would notice; a badge that changes with the tier, or nothing?) · ② **radiation** (two markers: `radExposure` the running dose, `radState` the stat loss — one look or two?) · ③ **drugged** and ④ **addicted** (`drugState` / `addictionState`) · ⑤ **taser accumulation** (`taserState`) · ⑥ **choking** (`chokeState`) · ⑦ **stabilized** (`stabilized` — arguably a *good* mark, the one row in the list that is not a problem) · ⑧ **flesh limb lost** (`fleshLimbStatus`) · ⑨ **cyberlimb SDP damage** (derived from `sdp.current` vs `sdp.sum`; note the base system draws no conclusion from a zeroed zone) · ⑩ **consumable timer running** (`consumableState` — this one **already** puts core's own icon on the token, so a second mark may be redundant; ⭐ 2026-08-14 this call got LOUDER rather than moot: the Sandevistan's activation clock now rides this same marker, so the one condition a table most wants to see at a glance — *that goon is hasted for the next five turns* — is currently wearing nothing but a small item icon) · ⑪ the ~25 core condition ids nothing in the module ever sets (`prone`, `blind`, `deaf`, `fear`, `bleeding`, `frozen`, …) — a GM can toggle any of them by hand and none has a look. |
| ~~The stunned look is the marker clip, not the circling stars~~ | ⏪ **SUPERSEDED 2026-08-12 by the ring standard** — stunned now wears the eldritch-web ring (`shield_themed.below.eldritch_web.01.dark_purple`, native purple, 10 s dead-flat loop). The stars question stands unchanged for the record: `dizzy_stars` is still not a loop (2000 ms, fades to black, strobes if looped) and remains one constant away with that pulse attached. |
| **Whether `stun` and `unconscious` deserve two different looks** | ⚠ They share one row today because this engine's stun outcome IS `unconscious` (the failed check sets it, the recovery check lifts it) and core's `stun` is only ever hand-set. If a table wants "rattled" to read differently from "out cold", that is a second row and a second key. |
| **The acid row's colour is a build-lane pick** | ⚠ Carried across the ring rework: hue **−120**, saturate **+0.15** now rotates the molten-earth ring's orange to acid green (the ring set has no green). Deleting the `colour` field restores the asset's own orange. |
| **The poison row's colour is a build-lane pick** | ⚠ New with the ring rework: hue **+130**, saturate **+0.1** rotates the smoke ring's blue-purple toward a fume green. Deleting the `colour` field restores the asset's own colour. |
| ~~Rings ride OVER the token; the reference draws its Below ring UNDER the mini~~ | ⏪ **CLOSED 2026-08-12 — the user ruled "reference exact".** All four ring rows joined the ground row under the mini (`below: true`, `aboveLighting: false`), and the darkness cost is accepted rather than fixed: on an unlit square a condition ring is not drawn. Full entry in §6; the one-field way back is recorded at each row. |
| ~~⛔ **Every connected client's rail broadcasts its own overlay**~~ | ⏪ **CLOSED 2026-08-13 — ruled (a), built, and pinned by two real sessions.** Full entry in §6. The defect: the draw went out through Sequencer's default push, so each client played its copy on *every* client and one burning figure wore one ring per connected client on every screen. The fix is **both halves local**, which is the part worth carrying forward — `.locally()` on the draw alone would have left `endEffects` pushing, and a pushed end cancels a copy the other client is still reconciling against, which that client then reads as an expiry and redraws. Option (b), a single designated drawer, was not taken: it halves the work but makes the picture depend on who is connected. Keeper §11 signs a second GM in and asserts one ring per canvas, its own, and zero on both after the figure is deleted. |
| **A stronger burning tier is one key away, and it pulses** | ⚠ The reference tiers its fire (Mild = below ring, Strong = above ring, Deadly = both at `_03`, patreon-gated). Our single `fireDotState` ships the below ring. `shield_themed.above.fire.01.orange` is installed and free — but it DECAYS across its own clip (thirds 60.2/49.9/40.9) and pulses every 5 s when looped. If a stronger look is wanted, layering below+above at `_01` is the honest free-tier approximation; the pulse rides along and is recorded here first. |
| **The dead ring is invisible on an unlit square** | ⚠ **Stated so it is a decision, not a surprise.** It is drawn **below the tokens**, which is also below the lighting, so on a dark scene it is not there to be seen. Accepted on this row alone because core's own skull icon on the token is unaffected and still carries the fact. One field (`placement: "badge"`) lifts it out. |
| **The ring opacities are build-lane picks; the scales are measured** | ⚠ Each ring's `scaleToObject` is the decode's ink-fraction compensation (burning 1.18 = 400/339 · acid 1.05 · stunned 1.25 · poison 1.0) — measured, not chosen. The OPACITIES are mine: 0.85 / 0.8 / 0.9 / 0.85, dead 0.55. Every one is a single constant and a veto costs nothing. |
| **The overlays ride the shot rail's master switch and have none of their own** | ⚠ `combatFxEnabled` governs both, which is what the docket specified. A table that wants gunfire effects but no condition marks (or the reverse) has no way to say so today; a dedicated sub-toggle is one setting plus one reader if it is wanted. |
| **An evicted overlay is silent about being evicted** | ⚠ Past `maxLive` = 60 the oldest mark is ended to make room, so on a very busy scene a figure can be wearing a condition with nothing drawn until the next event touching it redraws it. The reconciler makes this self-correcting rather than permanent, and 60 is twelve fully-marked figures, but the failure mode is worth knowing before someone reports a missing flame. |
| **A canvas torn down mid-load can still destroy an effect mid-activate — inside the engine** | ⚠ **The residual window of the 2026-08-15 wipe-race fix, the engine's own and stated honestly.** The sweep now starts strictly after Sequencer's per-load wipe, which closes the reproducible case. What remains: rapid scene flips can tear the canvas down while an overlay is still inside its asset load, and Sequencer destroys it mid-`activate` with the same unheld rethrow. Rare (needs the flip to land inside a ~860 ms load), self-corrects on the next reconciling event, and only Sequencer can close it — its `_initialize` resolves the play promise before rethrowing, so no caller can hold the rejection. Worth an upstream report to the Sequencer project. |
| ✅ ~~**THE ARRIVAL'S FIVE FIGURES ARE A CINEMATIC, NOT FIVE FIGURES**~~ — **CLOSED 2026-08-28** | ~~THE OPEN ITEM OF THIS UNIT, and the first thing to ask. The reference shows five people getting out. What ships is five SPRITES: no actor, no token, no document of any kind. Real figures are a *document* feature carrying questions a presentation rail cannot answer — which actors, owned by whom, cleaned up when, and what happens to them when the aircraft leaves.~~ **Asked, and answered** (§2b.2a): the referee names the actor at call time, so "which actors" stops being ours to answer — which was the only question that actually blocked it. The others fell out: owned and configured by the actor's own prototype; cleaned up never, they are the table's from the moment they exist; the aircraft leaving takes nothing with it. The seam was indeed `figureSchedule()`, and `crewSpawnPlan` is the ten lines that read it. **The default stays none**, so the cinematic-only sequence is still exactly what an untouched call produces. |
| **An asset ask: there is no aircraft art** | ⚠ **Recorded rather than solved, and nothing was scraped.** All 2 061 installed keys were enumerated; the free tier has no aircraft, and neither the module nor the base system ships one (module `img/` is five files; the system's is 22, all sheet furniture). So the airframe is an engine-native rounded shape — a dark planform with a lit edge, which is at least what a top-down camera would see. **With a licensed top-down aerodyne image this becomes one `.file()` call and the shape goes**, along with `airframeShape()` and the offset correction under it. That is the single highest-value asset the user could hand this rail. |
| **A sound ask: there is no station-keeping bed** | ⚠ **Measured, not assumed (§2b.6).** Every candidate in the 46-file library decays to silence and none is a rotor or turbine LOOP, so the longest phase of the sequence — a machine hanging in the air — is silent. The descent gets `fx-scifi-whoosh` (197 Hz, decaying, the lowest thing shipped) because it genuinely fits that one beat. What is wanted is a **loopable low turbine/rotor bed** and, if a second is ever sourced, a spin-up/spin-down pair for the arrival and departure. No audio was sourced for this unit, per the docket. |
| **A full reload loses a placement that is on station** | ⚠ **Stated so it is a decision, not a surprise.** Nothing is persisted (§G/22), so the record of what is standing lives in each client's memory. A scene change and a canvas rebuild are recovered by the reconciler; a browser reload is not, and the referee places it again. Persisting it would mean a document write from presentation, which this rail does not do — the alternative, if it is ever wanted, is the referee's own client answering a "what is on station?" request from a joining client, which is a socket round trip rather than a write. |
| **The arrival's heading is fixed** | ⚠ The rectangle is axis-aligned and the aircraft comes in from screen-north (`entryPointFor`). One heading means one rotation basis and nothing computing a second one (§B/6), which is why v1 has it. A referee-chosen heading is a rotation applied to the plate, the four marks, the hull and this one point — not a new mechanism — plus a way to express it in the ghost. |
| **Twelve numbers in the arrival's ladder are build-lane picks** | ⚠ **The rest of the open items for this unit, and every one is a one-edit veto** (the full list with its ships-as values is in §5). The five facts from the reference are rulings and are built; these are the numbers around them: the 4 × 6 footprint · the hull's 2.4 × 4.6 lozenge at fill alpha **0.72** (it is a heavy dark shape over somebody's map — the most likely thing to be objected to) · the 900 / 2600 ms entry and descent · the **1200 ms** ring spacing · the 0.9 / 1.1 / 0.18 figure spread · the 2200 ms departure · and the descent cue at **0.5**. |
| **The pulsed burst's decay tail starts one frame above the floor** | ⚠ **Cosmetic, called out by the 2026-08-14 cert rather than fixed.** The decay-entry guard skips decay frames brighter than what is on screen, but its `length − 1` bound always writes the envelope's **last** frame — shipped envelope `[0.6, 1, 1, 0.7, 0.4]` against the pulse floor **0.35**, so a burst ending at the floor steps **up 0.05 for one frame** (a 14 % step) before the light dies. Arguably deliberate: running the skip to the end would cut the light off abruptly from the floor instead of fading. The keeper asserts the guard's real guarantee (bright frames skipped) and prints the last-frame arithmetic every run. If it ever reads as a blink, the fix is one comparison bound. |
| **The flame-scene-cap keeper leg is flaking, and the reading is environmental** | ⚠ **Pre-dates FX unit #1; wants a RIG RESTART before any reading is trusted.** The leg's alive-count readings slid 3, 4, 4, 2, 1 across one long rig session while the queue half stayed right every time (5 bursts queued 20 flames) — a degrading client, not a cap defect (the cap's own eventually-consistent, errs-low behaviour is documented at the 2026-08-13 trim entry in §6). Re-run the suite on a fresh rig before touching anything. |
| Exotic weapon palette (bows, beams) | No FX class exists; the arrow ammo loads therefore have no overlay rows. A design unit of its own. |
| Pistol/SMG automatic fire is smokeless | A consequence of retiring the burst smoke stream — `bullet.01` carries none of its own. One row field (`tracer` → `bullet.02.orange`) if that is ever wanted. |
| Vision mask vs. self-luminous sprites | The engine offers no route that clears the darkness and keeps the mask. Accepted, documented at the site. |

---

## 9. The Sequencer authoring standard — **RATIFIED 2026-08-11**

Every rule below is one this arc either followed and benefited from, or violated and paid for; the
lesson that produced each is cited beside it. Ratified by the user on 2026-08-11 from the review draft,
and it is the **conformance bar for every new element** from here: a unit that adds or replaces
something on this rail is not done until it can be read against this section. The working-procedure form
of the same standard is the project skill `cp2020-sequencer-fx`.

### A. The element's contract (before any code)

1. **Spec block first.** Every element gets ONE frozen constant block carrying every number a reviewer
   might move, each with the measured basis or the ruling that set it, and the **revert value recorded
   at the site** when a ruling replaces something. *(This file's standing habit —
   `TRACER_COLOR_INCENDIARY`'s revert note; the discharge column's four-report decay.)*
2. **Database keys, never file paths.** Keys resolve on whichever asset tier is installed; existence is
   guarded per draw (`fxDbEntryExists`) and a missing key **skips silently**. Never vendor assets
   (JB2A free is CC BY-NC-SA).
3. **Asset-native first.** Prefer what the clip already bakes in — a multi-file key randomises per play,
   a range-banded key picks per distance, an arrival bloom comes free. **An element that needs a trim, a
   dwell, a derived rate AND a shortened stretch to show one frame of itself is the wrong asset —
   replace it, don't tune it.** *(The discharge column, deleted after four reports.)*
4. **Decode, don't guess.** Sizes are the **drawn frame**, not the ink; durations are measured off the
   installed file's own clock; distance-banded assets get a per-band table, and **arrival and
   content-end are two different numbers answering two different questions**. *(`dashSquares: 0.8`
   "picked, never measured" read faint; the volley band table; the 2026-08-11 arrival decode.)*

### B. Geometry and placement

5. **Grid units, not pixels or scale factors** (`gridUnits: true`), so the look survives any scene.
   Token-relative plants measure from the token's own edge (`tokenRadiusPx`).
6. **One rotation basis.** Everything directional takes its axis from the shooter→aim ray through the
   same call (`rotateTowards` at a point along that ray). An element that computed its own heading is an
   element that can disagree with the round that caused it. *(Blood's exit vector deliberately reuses
   the tracers' basis.)*
7. **Never invent a position you could have asked for.** Fanned classes reuse their **real** pellet
   endpoints; single-bolt classes scatter inside a stated disc **as an admission of ignorance**.
   Constructions that must stay inside a shape are built in the shape's own coordinates and rotated out
   (`patternFirePoints`), with the containment test kept as a **separate** check.
   ⭐ *Extended 2026-08-11:* when the endpoints gain a jitter, everything derived from them takes the
   **same** jitter record — the burning ground now does — or the derived positions quietly stop being
   where the rounds went.

### C. Determinism and randomness

8. **Transient + one-client → `Math.random` is fine** (miss splay, motes), with an injectable `rng` for
   tests. **Long-lived, cross-client-meaningful, or replayed → payload-seeded** (`fxSeedOf` →
   `seededRng`), so agreement is a property of the inputs.
9. ⚠ **The seed must carry per-event entropy when variety across events is the point.** Fold in a rolled
   value (`areaDamages` JSON), a stamped `createdAt`, or a payload nonce — **identity fields alone
   (attacker, weapon, counts) make two identical trigger pulls draw the same picture.** *(Review finding
   F3: the ground-fire seed folds `areaDamages` and varies; the volley seed did not and repeated. The
   pellet fan that replaced the volley folds the same term in the same position.)*
10. **Per-round variety folds in the round index** beside the payload fields.

### D. The fan-out loop (pacing)

11. **One wait per loop, anchored to a slot ladder** (`roundDueAtMs` from one `loopStart`); sleep only
    the remainder. Never accumulate a fixed cadence — timer lateness compounds (measured 2.24×).
12. **Drop-not-queue:** a round later than `FX_DROP_LAG_FRACTION` (0.5) of its own cadence is dropped
    **whole** — audio with picture. The **last round is never dropped** (it carries the settle tag).
    Thresholds are fractions of cadence, never flat ms (a flat 150 fails below 300 ms cadence —
    measured).
    ⭐ *Amended 2026-08-11:* the drop rule owns the **tracer budget only**. A round that HIT still gets
    its arrival elements — they are one sprite each, at the far end of the shot, and they are what says
    the round landed. State the impact budget separately and bound it separately (§4.1a).
13. **Nothing inside the loop is awaited except the one sleep.** Draw verbs are fire-and-forget with a
    `.catch` naming the verb. *(Awaiting one `play()` cost 330 ms per round.)*

### E. The completion signal (settle)

14. **Every element either participates in the settle signal or carries a documented exclusion plus a
    tail entry.** Only the last round's latest-ending element is tagged; scene dressing that outlives
    the action (fires, blood, the pellet arrival marks) is excluded so the damage window never waits on
    it.
15. **The tail arithmetic reads the RESOLVED entry** — class row + ammo overlay + banded spec — so any
    overlay field that moves a duration is a tail input. **Over-stating an element's life is the safe
    direction; under-stating opens the apply window early**, which is the silent one-directional
    failure. *(2026-08-11: the arrival became a tail input the moment the mark started waiting for it.)*
16. ⚠ **Untrimmed long assets need an engine-wait CAP at their content end.** The engine's exit fires at
    clip end, not at the last visible frame; a tagged element whose final seconds are invisible residue
    holds the window shut for them. *(Review finding F4, against the volley.)*

### F. Overlays and load identity

17. **One merge site** (`ammoFxEntry`); the draw path reads only the resolved entry and never knows an
    overlay happened. The key is resolved **once per payload** and threaded down.
18. **Repaint-never-add masks use `=== undefined` key presence.** Declared-as-`null` means "repaintable,
    painted with nothing" — never "tidy" it to a falsy check.
19. **Identity rides the payload** (`modifier` beside `caliber` — they answer different questions and
    neither may displace the other); fingerprints are the compatibility path.
20. ⚠ **A branch that REPLACES the drawn round must still honour the resolved entry's treatments**
    (colour, at minimum) or explicitly document that it suspends them. *(Review finding F9. The branch
    it was written against is shelved; the rule is general and outlives it.)*

### G. Long-lived elements

21. **Caps + lifetimes + eviction, all three:** a per-payload bound, a scene-wide `maxLive` with
    oldest-out eviction (evicted **through the engine's manager**, so the end relays to every client),
    and a stamped `name` under one prefix so the census is a **query of the engine**, never our own
    ledger. Count the **pending** (queued-not-yet-created) against the cap, and release in `finally`.
22. **No document writes from presentation.** The one exception (the face-target rotation) is
    owner-gated, dead-zoned, and its duration joins the presentation arithmetic.

### H. Flow ownership and clocks

23. **One flow-ownership site** (`spreadFlowModeOf`): what-the-round-**is** (pure derivation) and
    what-the-module-**does** (world switch) are two questions with one authoritative answer. Presentation
    asks the IS question when the look must survive the switch — and says so at the call site.
24. **Three clocks, named:** roll time → **visual impact** (`arrivalMs`, ONE derivation per payload) →
    damage application (settle-gated). Delayed dressing hangs on clock 2; the apply window on clock 3.
    ⭐ *Corrected 2026-08-11:* clock 2 must have an answer for **every** draw shape the rail supports. It
    had one for travelled and banded rounds and a **zero** for painted ones, and that zero put four of
    five classes' impacts at the muzzle. A shape with no clock-2 answer is a defect, not a default.

### I. Registration, capture, verification

25. **Capture seams are part of the element** (`_held`, the `_set*` family, armed by nothing that ships)
    and are applied **first** in the chain — a rate or filter set after the seam silently defeats it.
26. **The keeper asserts VALUES:** queued entries, resolved specs, negative cases (off / missing key /
    wrong class), determinism by computing twice — plus at least one leg per element that exercises the
    **live** path, and one that varies the inputs a real table varies (**two separate trigger pulls, not
    two indexes** — the F3 blind-spot rule).
27. **The Review·Shooter exercises every shipped element** (review-shooter parity), and `docs/FX-RAIL.md`
    gets the element's entry **and** its rulings-log lines in the same unit.

### The once-per-payload gate — THE ONE IDIOM

Resolve every gate **once** in `fxWeaponFired`, before the loop, into a local plan object; then declare
the element's issue policy explicitly:

- **`per-payload`** — the call sits **outside** the loop. *(The burning ground's shape.)*
- **`per-round-capped`** — the plan carries a `cap` and the loop checks `queued < cap`. *(The blood
  spray's shape, and the hit mark's since 2026-08-11.)*

Row-flag gating (the smoke's `smokeSingle` + `!burst`) is **retired for new elements**: put the policy in
the plan, not half in the row and half in the loop condition.

### Conformance grades (living elements, at ratification)

| Element | Grade | Gaps against this standard |
|---|---|---|
| Flash light (native) | **A** | n/a (not Sequencer); spec-blocked, capped, socket-announced |
| Muzzle lance | **A** | model citizen — spec, decode, dwell-as-rate, capture-seam order |
| Tracer / pellet fan | **A** | irregularised 2026-08-11, seeded with per-event entropy, bounded by the class's own cone — and, since 2026-08-25, by an absolute arrival cap borrowed from the p.109 band ladder (`SHELL_CHOKE`, §3.2c) |
| Impact marks (`HIT_CONFIRM` / crack / dust) | **A** | parent-path keys documented; promotion masked; **arrival-anchored and off the tracer budget since 2026-08-11** |
| Pellet arrival marks | **A−** | new 2026-08-11 — spec-blocked, endpoint-reusing, excluded from settle; size and trim are unsigned look calls (§8) |
| Smoke puff | **B+** | gate still split row-flag + loop condition — the drift the idiom above retires |
| Motes / burst ambience | **A−** | `Math.random` appropriate (transient); await-cost lesson recorded |
| Ground fire | **A** | the standard's exemplar: seeded with entropy, capped, evicted, named — and it now takes the fan's own jitter |
| Impact audio | **A−** | new 2026-08-12 — spec-blocked with measured levels, arrival-anchored, per-round-capped by import from the splash, capture-seamed (`_setHitSoundSink`), reported by value (`hitAudio`). The two clips' relative loudness is an unsigned look call (§8) |
| Condition overlays | **A** | new 2026-08-12 — spec-blocked with decoded bases and rejected candidates recorded, database-keyed and guarded, grid-unit geometry measured off the figure's own width, slot-per-row so marks cannot slide, capped + evicted + named so the census is a query of the engine, zero document writes (asserted), excluded from the settle signal, capture-seamed (`_setStatusFxRate`), reported by value. Detection is event-driven at the real mutation points with the catch-up on the engine's own signal. Sizes, the acid recolour and the stunned key are unsigned look calls (§8) |
| Extraction arrival | **A−** | new 2026-08-12 — spec-blocked with the reference's five rulings separated from the numbers, database-keyed and guarded per draw, ink fractions measured off the installed clips and corrected for, one anchored ladder, capped + evicted + named so the census is a query of the engine, zero document writes (asserted both directions), excluded from the settle signal with the exclusion stated, capture-seamed (`_setTraumaTimeScale`), reported by value, socket-threaded, referee-gated three times. **The −** is that two of its seven keys were first chosen by NAME and were wrong (§2b.4) — decoded and replaced before ship, but the rule exists so that does not happen at all. The cinematic-only scoping call and the asset/sound asks are in §8 |
| Blood splatter | **A−** | per-round-capped idiom done right; rotation basis shared; F2 inherits |
| Baton round | **A−** | replace-mask precedent; asset measured |
| Spread-zone ghost look | **B+** | not Sequencer; isolated and flag-keyed, but the v13 branch is unverified |
| Spread aim preview | **A−** | added 2026-08-11 — not Sequencer; one spec-blocked alpha, geometry and band ladder shared with the plant by import rather than by copy, teardown on cancel/confirm/`canvasTearDown`, writes no document. Its alpha and readout wording are unsigned look calls (§8) |

*(The volley's own **C** — F3 seed entropy, F4 settle cap, F9 overlay reach, all three — went with the
element on 2026-08-11. It is recorded in §6 rather than graded here: a shelved branch is not a living
element, and the three findings that made it a C are the reason three of the rules above are written the
way they are.)*

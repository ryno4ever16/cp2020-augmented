/**
 * area-shapes.js — core-agnostic "area on the canvas" abstraction.
 *
 * Foundry v14 DELETED the MeasuredTemplate embedded document type (absorbed into Scene
 * Regions). v13.350 still has it. This shim lets the combat code create an area, find the
 * tokens inside it, and clean it up WITHOUT caring which core it's on — so one codebase runs
 * on both. Feature-detect is by the Scene's embedded-document list (authoritative); the
 * MeasuredTemplate *class* still exists on v14 as a hollow deprecation shim, so we must NOT
 * detect on the class reference.
 *
 * Callers pass a core-agnostic descriptor (METRES + pixel origin); the shim converts and emits
 * either a MeasuredTemplate (v13) or a Region (v14). Geometry for Region polygons is the pure,
 * unit-tested code in area-geometry.js. The pure translation `buildAreaData` is exported for tests.
 */

import { metersToUnits, metersToPixels } from "../vehicle/vehicle-grid.js";
import { circleEllipseShape, conePolygonShape, rayPolygonShape, rectPolygonPoints, polygonsIntersect } from "./area-geometry.js";

const SCOPE = "cp2020-augmented";

/* ------------------------------------------------------------------ feature detect */

/** The Scene document class's embedded-type map, on any core. */
function sceneEmbedded() {
  try {
    const SceneCls = (typeof CONFIG !== "undefined" && CONFIG?.Scene?.documentClass)
      || (typeof foundry !== "undefined" && foundry?.documents?.BaseScene);
    return SceneCls?.metadata?.embedded ?? {};
  } catch { return {}; }
}

/** True on v13 (MeasuredTemplate is a native Scene embedded type). */
export function supportsMeasuredTemplates() {
  return "MeasuredTemplate" in sceneEmbedded();
}

/** True on v14 (Region is a native Scene embedded type). */
export function regionsSupported() {
  return "Region" in sceneEmbedded();
}

/**
 * Which backend will createArea use? Regions only when MeasuredTemplate is gone AND Region
 * exists — otherwise templates. Defaults to templates if detection is somehow empty (safest
 * for the must-keep v13 platform).
 */
export function usesRegions() {
  return !supportsMeasuredTemplates() && regionsSupported();
}

/* ------------------------------------------------------------------ pure translation */

/**
 * Build the embedded-document creation data for an area, pure & unit-testable.
 *
 * @param {boolean} useRegions  true → Region data, false → MeasuredTemplate data
 * @param {object}  d           descriptor (see createArea)
 * @param {object}  scene       a scene-like object with `.grid` (for unit conversion only)
 * @returns {object} createEmbeddedDocuments payload (single doc)
 */
export function buildAreaData(useRegions, d, scene) {
  const flags = { [SCOPE]: d.flags ?? {} };
  const color = d.color ?? "#ff6600";
  const x = Number(d.x) || 0;
  const y = Number(d.y) || 0;

  if (useRegions) {
    let shape;
    if (d.kind === "cone") {
      shape = conePolygonShape(x, y, Number(d.dirDeg) || 0, (Number(d.angleDeg) || 60) / 2,
        metersToPixels(scene, d.rangeM), d.segments ?? 12);
    } else if (d.kind === "ray") {
      shape = rayPolygonShape(x, y, Number(d.dirDeg) || 0,
        metersToPixels(scene, d.lengthM), metersToPixels(scene, d.widthM));
    } else { // circle
      shape = circleEllipseShape(x, y, metersToPixels(scene, d.radiusM));
    }
    const regionData = { name: d.name ?? "CP2020 Area", color, shapes: [shape], visibility: 1, flags };
    // Optional inline RegionBehaviors (e.g. a gas cloud's own `cp2020-augmented.gasCloud` behavior). Creating
    // them WITH the region keeps the spawn atomic — no window where a per-round tick sees a behavior-less
    // region. Inline behaviors do NOT fire the createRegionBehavior hook, which is why the region carries its
    // own `visibility: 1` (GAMEMASTER) above rather than relying on the visibility-default hook.
    if (Array.isArray(d.behaviors) && d.behaviors.length) regionData.behaviors = d.behaviors;
    return regionData;
  }

  // MeasuredTemplate (v13): distance/width are in scene grid-distance UNITS.
  const base = {
    x, y, fillColor: color, borderColor: d.borderColor ?? color, flags,
  };
  if (d.kind === "cone") {
    return { ...base, t: "cone", direction: Number(d.dirDeg) || 0,
      angle: Math.max(5, Number(d.angleDeg) || 60), distance: Math.max(0.5, metersToUnits(scene, d.rangeM)) };
  }
  if (d.kind === "ray") {
    return { ...base, t: "ray", direction: Number(d.dirDeg) || 0,
      distance: Math.max(0.5, metersToUnits(scene, d.lengthM)),
      width: Math.max(0.5, metersToUnits(scene, d.widthM)) };
  }
  return { ...base, t: "circle", direction: 0, distance: Math.max(0.5, metersToUnits(scene, d.radiusM)) };
}

/* ------------------------------------------------------------------ handle + I/O */

/** Opaque handle wrapping the created doc so callers never touch the raw type. */
function makeHandle(doc, type) {
  return { doc, type, id: doc?.id ?? null, isRegion: type === "Region" };
}

function gridSize(scene) { return Number(scene?.grid?.size) || 100; }

/** Center point (pixels) of a TokenDocument, from document fields (works off-canvas). */
function tokenCenter(tokenDoc, scene) {
  const gs = gridSize(scene);
  const w = (tokenDoc.width ?? tokenDoc.document?.width ?? 1) * gs;
  const h = (tokenDoc.height ?? tokenDoc.document?.height ?? 1) * gs;
  const tx = tokenDoc.x ?? tokenDoc.document?.x ?? 0;
  const ty = tokenDoc.y ?? tokenDoc.document?.y ?? 0;
  return { x: tx + w / 2, y: ty + h / 2, elevation: tokenDoc.elevation ?? tokenDoc.document?.elevation ?? 0 };
}

/**
 * Create an area on a scene. Descriptor (core-agnostic; METRES + pixel origin):
 *   { kind: "circle"|"cone"|"ray", x, y,                              // origin in PIXELS
 *     radiusM | {dirDeg, angleDeg, rangeM} | {dirDeg, lengthM, widthM},
 *     color?, borderColor?, name?, segments?, flags?,                  // flags = cyberpunk2020-scoped
 *     behaviors? }                                                     // inline RegionBehaviors (v14 only)
 * @returns {Promise<object|null>} handle, or null on failure (never throws).
 */
export async function createArea(scene, descriptor) {
  if (!scene || !descriptor) return null;
  const useRegions = usesRegions();
  const data = buildAreaData(useRegions, descriptor, scene);
  const type = useRegions ? "Region" : "MeasuredTemplate";
  try {
    const [doc] = await scene.createEmbeddedDocuments(type, [data]);
    return doc ? makeHandle(doc, type) : null;
  } catch (err) {
    console.warn(`Cyberpunk2020 | createArea (${type}) failed`, err);
    return null;
  }
}

/** The area's polygon(s) in scene pixels: a Region's polygon shapes as stored; a v13 template's drawn shape offset to
 *  its origin. Empty when the area has no polygon (a circle), so callers fall back to the centre test. */
function areaPolygons(handle) {
  const polys = [];
  if (handle.isRegion) {
    for (const s of handle.doc.shapes ?? []) {
      const pts = s?.points ?? s?._source?.points;
      if ((s?.type === "polygon") && Array.isArray(pts) && pts.length >= 6) polys.push([...pts]);
    }
  } else {
    const obj = handle.doc.object ?? handle.doc._object;
    const pts = obj?.shape?.points;
    if (Array.isArray(pts) && pts.length >= 6) {
      const ox = handle.doc.x, oy = handle.doc.y, p = [];
      for (let i = 0; i < pts.length; i += 2) p.push(pts[i] + ox, pts[i + 1] + oy);
      polys.push(p);
    }
  }
  return polys;
}

/**
 * Tokens whose FOOTPRINT overlaps the area — any part of the figure's square, not only its centre point. The
 * generous reading of "in the pattern" (table ruling 2026-11-05: a centre-point test on a 1–3 m strip never caught
 * a figure beside the aimed one). Polygon areas only; a circle falls back to `tokensInArea`. Same return shape.
 */
export function tokensOverlappingArea(handle, candidates) {
  if (!handle?.doc) return [];
  const polys = areaPolygons(handle);
  if (!polys.length) return tokensInArea(handle, candidates);
  const scene = handle.doc.parent ?? canvas?.scene;
  const toks = candidates ?? (scene?.tokens?.contents ?? scene?.tokens ?? []);
  return tokensOverlappingPolygons(polys, toks, scene);
}

/**
 * The footprint test itself, on bare polygons: the tokens (placeables or documents) whose square overlaps ANY of the
 * flat [x0,y0,x1,y1,…] polygons. Exported so the aim PREVIEW asks the same question of the same geometry the planted
 * pattern is resolved by (spread-placement.js) — one derivation, not a second opinion. PURE but for the grid size.
 */
export function tokensOverlappingPolygons(polys, candidates, scene = canvas?.scene) {
  const gs = gridSize(scene);
  const out = [];
  for (const t of candidates ?? []) {
    const d = t.document ?? t;
    const foot = rectPolygonPoints(Number(d.x) || 0, Number(d.y) || 0, (Number(d.width) || 1) * gs, (Number(d.height) || 1) * gs);
    if (polys.some(poly => polygonsIntersect(foot, poly))) out.push(t);
  }
  return out;
}

/**
 * Tokens whose centre lies inside the area. v14 uses RegionDocument#testPoint; v13 uses the
 * template placeable's PIXI shape.contains (origin-relative). Candidates default to every token
 * on the area's scene. Returns the same token objects passed in (TokenDocuments by default).
 */
export function tokensInArea(handle, candidates) {
  if (!handle?.doc) return [];
  const scene = handle.doc.parent ?? canvas?.scene;
  const toks = candidates ?? (scene?.tokens?.contents ?? scene?.tokens ?? []);
  const out = [];
  if (handle.isRegion) {
    const reg = handle.doc;
    for (const t of toks) {
      const c = tokenCenter(t, scene);
      try { if (reg.testPoint({ x: c.x, y: c.y, elevation: c.elevation })) out.push(t); } catch { /* skip */ }
    }
  } else {
    const obj = handle.doc.object ?? handle.doc._object;
    const shape = obj?.shape;
    const ox = handle.doc.x, oy = handle.doc.y;
    // The MeasuredTemplate placeable (and its .shape) is drawn a beat after the doc is created; if we
    // land here before that, we'd silently report zero tokens. Warn so a "nothing was hit" isn't invisible.
    if (!shape) { console.warn("CP2020 | area containment: template placeable not drawn yet — 0 tokens detected"); return out; }
    for (const t of toks) {
      const c = tokenCenter(t, scene);
      try { if (shape.contains(c.x - ox, c.y - oy)) out.push(t); } catch { /* skip */ }
    }
  }
  return out;
}

/** Existing areas on a scene tagged with our flag key. Returns handles. */
export function areasByFlag(scene, flagKey) {
  if (!scene) return [];
  const coll = usesRegions() ? scene.regions : scene.templates;
  const type = usesRegions() ? "Region" : "MeasuredTemplate";
  const docs = coll?.filter?.((d) => d?.flags?.[SCOPE]?.[flagKey]) ?? [];
  return docs.map((d) => makeHandle(d, type));
}

/** Delete the area behind a handle. Never throws. */
export async function deleteArea(handle) {
  const doc = handle?.doc;
  if (!doc) return;
  // Concurrent collectors can reach the same area (the expiry sweep's interval tick, a canvasReady
  // sweep, a round advance). Deleting an embedded document that is already gone makes core LOG an
  // error before the rejection the catch below swallows, so absence is checked at the last moment
  // instead of tolerated after the fact. TOCTOU remains for the server round-trip itself; the catch
  // still owns that sliver.
  try {
    const coll = doc.parent?.getEmbeddedCollection?.(doc.documentName) ?? doc.collection;
    if (doc.id && coll && !coll.has(doc.id)) return;
  } catch { /* no collection to ask — fall through to the delete */ }
  try { await doc.delete?.(); } catch { /* lost the race to another collector */ }
}

/** Hook name for "area document about to update", per core. */
export function areaPreUpdateHook() {
  return usesRegions() ? "preUpdateRegion" : "preUpdateMeasuredTemplate";
}

/**
 * Hook name for "area document was deleted", per core — the counterpart of areaPreUpdateHook.
 *
 * Derived through the same feature detect as everything else here, so a listener registered on it
 * follows whichever backend createArea actually used. Callers that need to react to an area vanishing
 * (a hand-deleted pattern, an expiry sweep's own delete) register on this rather than naming a core's
 * hook, which is what keeps one listener working on both cores.
 */
export function areaDeleteHook() {
  return usesRegions() ? "deleteRegion" : "deleteMeasuredTemplate";
}

/** Wrap an existing area document (looked up by id on its scene) into a handle, or null. */
export function areaById(scene, id) {
  if (!scene || !id) return null;
  if (usesRegions()) {
    const d = scene.regions?.get?.(id);
    return d ? makeHandle(d, "Region") : null;
  }
  const d = scene.templates?.get?.(id);
  return d ? makeHandle(d, "MeasuredTemplate") : null;
}

/**
 * Shift an area by (dx, dy) pixels — used for gas-cloud wind drift. v13 MeasuredTemplates move
 * by their doc x/y; v14 Regions have no top-level position, so we shift every shape (ellipse
 * centre, or each polygon vertex). Never throws.
 */
export async function moveArea(handle, dx, dy) {
  if (!handle?.doc || (!dx && !dy)) return;
  try {
    if (handle.isRegion) {
      const shapes = (handle.doc.shapes ?? []).map((s) => {
        const o = typeof s.toObject === "function" ? s.toObject() : { ...s };
        if (Array.isArray(o.points)) o.points = o.points.map((v, i) => v + (i % 2 === 0 ? dx : dy));
        else { o.x = (o.x ?? 0) + dx; o.y = (o.y ?? 0) + dy; }
        return o;
      });
      await handle.doc.update({ shapes });
    } else {
      await handle.doc.update({ x: (handle.doc.x ?? 0) + dx, y: (handle.doc.y ?? 0) + dy });
    }
  } catch (e) { console.warn("Cyberpunk2020 | moveArea failed", e); }
}

/**
 * Is `tok` shielded from an area effect originating at (ox,oy) by a wall the module knows nothing
 * about? Graceful: if the collision backend is unavailable, nothing is treated as occluded.
 *
 * ⏪ `areaEffectOcclusion` RETIRED 2026-08-29 (settings-trim): PLACING the walls is the consent, and a
 * scene that carries none exempts nobody — the test simply finds no collision and answers false. The
 * blocking itself is Core p.108 RAW, so the switch only ever offered a way to contradict the map.
 *
 * ⭐ THIS IS NOW THE **NAKED** HALF OF A TWO-PART SPLIT (user ruling 2026-08-25). A wall carrying
 * cover VALUES no longer reaches this test at all: `combat/cover.js` `areaCoverVerdict` asks its own
 * valued-cover question first and only falls through to this one when nothing valued is in the way.
 * The behaviour here is deliberately unchanged — an unvalued move-blocking wall stays a full occluder
 * for area effects and stays nothing at all for aimed fire — because a wall nobody has priced is map
 * furniture, and giving it an SP would be inventing the table's map. ⛔ Callers deciding whether a
 * figure is damaged must ask `areaCoverVerdict`, not this: reached directly, it cannot tell a valued
 * barrier from a bare one.
 *
 * ⏩ Moved here from damage-hooks.js (2026-08-14, with the spread-geometry relocation): the
 * presentation rail asks this same question of a corridor's occupants at its rounds' arrival, and it
 * cannot import damage-hooks (cycle). This file is the shared area toolbox both already import.
 */
export function areaOcclusionTest(ox, oy, tok) {
  try {
    const origin = { x: ox, y: oy };
    const dest   = { x: tok.center?.x ?? tok.x, y: tok.center?.y ?? tok.y };
    const backend = CONFIG?.Canvas?.polygonBackends?.move;
    if (backend?.testCollision) return !!backend.testCollision(origin, dest, { type: "move", mode: "any" });
  } catch (e) { /* no collision support → not occluded */ }
  return false;
}

/**
 * WHERE A RAY FIRST MEETS A BLOCKING WALL — the `closest`-mode sibling of the boolean above.
 *
 * ⭐ WHY IT EXISTS (user ruling 2026-08-26): when a shot's verdict is EXEMPT — a naked, unpriced,
 * move-blocking wall between the origin and the figure — the resolution says the rounds never reached
 * anybody, and until now the PRESENTATION drew them sailing straight through the wall anyway. The
 * picture contradicted the card. Each drawn round is now cut off at the point ITS OWN ray meets the
 * wall, so the eye is told the same thing the card is.
 *
 * ⛔ PER-RAY, NOT PER-SHOT. Six pellets of a fan meet a wall at six different points (and at an oblique
 * angle they can meet different walls entirely), so the caller asks this once per endpoint rather than
 * clipping the whole group to one impact. That is the same rule the rest of this rail follows about
 * never inventing a position it could have asked for.
 *
 * Same backend, same `type: "move"` as the boolean, so the wall a shot is stopped by is by construction
 * the same wall the exemption was decided on — two tests with different notions of "blocking" would
 * clip against one wall and exempt against another.
 *
 * ⚠ DELIBERATELY UNGATED by the world switch. The switch decides whether cover interacts with areas at
 * all, and that question is settled by the caller BEFORE it gets here (`areaCoverVerdict` returns
 * EXEMPT only when the switch is on). Re-asking it here would be a second copy of the same gate.
 *
 * Returns `{x, y}` or **null** — null meaning "nothing in the way, or this platform cannot answer",
 * and every caller must treat null as "draw the full ray", which is exactly today's behaviour.
 */
export function wallImpactPoint(from, to) {
  if (!from || !to) return null;
  try {
    const backend = CONFIG?.Canvas?.polygonBackends?.move;
    if (!backend?.testCollision) return null;
    const hit = backend.testCollision(
      { x: from.x, y: from.y }, { x: to.x, y: to.y }, { type: "move", mode: "closest" },
    );
    if (!hit || !Number.isFinite(hit.x) || !Number.isFinite(hit.y)) return null;
    return { x: hit.x, y: hit.y };
  } catch (e) { /* no collision support → nothing to clip against */ }
  return null;
}

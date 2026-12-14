'use strict';

/*
 * Rules for editing a waypoint's terrain options: which minimum heights above
 * ground may be typed, when Follow may be chosen, and what a point inserted into a
 * terrain leg takes from that leg.
 *
 * Pure module: no DOM. The refusals are message keys of locale/en/messages.json;
 * the caller shows them.
 */

import MWNP from './mwnp.js';
import {
    MIN_AGL_HIGHEST_M, MIN_AGL_LOWEST_M, P3_TERRAIN_MASK, TerrainMode, clearAglMark, clearTerrainBits,
    supportsAglMark, supportsTerrainOptions, terrainModeOfP3, withTerrainMode
} from './mission_terrain.js';
import { altitudeAlongLeg, distanceBetween } from './mission_sim.js';

const SEA_LEVEL_BIT = 1 << MWNP.P3.ALT_TYPE;

/* A waypoint's p3 after its type changed to action. The two parts follow two different
   sets of types:
   - the terrain options (bits 6-14) only mean something on a type with terrain options
     (supportsTerrainOptions: WAYPOINT, POSHOLD_TIME); any other type loses them;
   - the AGL mark (bit 15) stays on any type that may carry it (supportsAglMark:
     WAYPOINT, POSHOLD_UNLIM, POSHOLD_TIME, LAND); any other type loses it, and its p3
     is then a number from 0 to 32767.
   So a WAYPOINT with a Floor leg and the mark becomes a LAND with the mark and no
   terrain options, and an RTH with neither. What is kept keeps the form it came in. */
export function p3AfterTypeChange(action, p3) {
    let result = supportsTerrainOptions(action) ? p3 : clearTerrainBits(p3);
    if (!supportsAglMark(action)) result = clearAglMark(result);
    return result;
}

/* A minimum height above ground (metres) the planner and terrain_nav_min_agl accept. */
export function minAglInRange(metres) {
    return Number.isFinite(metres) && metres >= MIN_AGL_LOWEST_M && metres <= MIN_AGL_HIGHEST_M;
}

/* Why the requested terrain mode may not be set on a waypoint, or null when it may.
   Follow stores an altitude worked out from the ground height at the waypoint, so that
   height has to come from the data the flight controller uses (fromTerrainFile: the
   waypoint's elevation came from a .TER file); a relative altitude also needs the home
   elevation (homeKnown). seaLevel: the waypoint's altitude is above sea level. */
export function terrainModeRefusal(mode, fromTerrainFile, seaLevel, homeKnown) {
    if (mode !== TerrainMode.FOLLOW) return null;
    if (!fromTerrainFile) return 'missionTerrainFollowNeedsTerrain';
    if (!seaLevel && !homeKnown) return 'missionTerrainFollowNeedsHome';
    return null;
}

// ─── A point inserted into a terrain leg ─────────────────────────────────────

function isSeaLevelP3(p3) {
    return (Number(p3) & SEA_LEVEL_BIT) !== 0;
}

function finite(value) {
    return value !== null && value !== undefined && Number.isFinite(Number(value));
}

/* An altitude (cm) on its datum, as cm above sea level; null when it is relative and
   home is not known. */
function aboveSeaLevelCm(altCm, p3, homeCm) {
    if (!finite(altCm)) return null;
    if (isSeaLevelP3(p3)) return Number(altCm);
    return finite(homeCm) ? Number(altCm) + Number(homeCm) : null;
}

/* cm above sea level put on a waypoint's datum; null when that needs home and home is
   not known. */
function onDatumCm(aslCm, p3, homeCm) {
    if (aslCm === null) return null;
    if (isSeaLevelP3(p3)) return aslCm;
    return finite(homeCm) ? aslCm - Number(homeCm) : null;
}

function degrees(position) {
    return { lat: Number(position.lat) / 1e7, lon: Number(position.lon) / 1e7 };
}

/* The stock line of the leg from `from` to `to` where it passes `point` (cm on the
   point's datum), as the firmware flies it (altitudeAlongLeg: the ramp on the distance
   left). null when the leg has no start or a datum cannot be converted. */
function stockLineCm(from, to, point, homeCm) {
    if (!from) return null;
    const allRelative = !isSeaLevelP3(from.p3) && !isSeaLevelP3(to.p3) && !isSeaLevelP3(point.p3);
    // On one relative datum the numbers interpolate as they are, with no home needed.
    const home = allRelative ? 0 : homeCm;
    const fromCm = aboveSeaLevelCm(from.altCm, from.p3, home);
    const toCm = aboveSeaLevelCm(to.altCm, to.p3, home);
    if (fromCm === null || toCm === null) return null;
    const before = distanceBetween(degrees(from), degrees(point));
    const after = distanceBetween(degrees(point), degrees(to));
    const lineCm = altitudeAlongLeg(fromCm, toCm, before + after, after);
    return onDatumCm(lineCm, point.p3, home);
}

/* Follow's held height of the leg (cm over the ground at `to`) put over the ground at
   `point` (cm on the point's datum). null when a ground or a datum is not known. */
function followHeightCm(to, point, homeCm) {
    if (!finite(to.groundCm) || !finite(point.groundCm)) return null;
    const toCm = aboveSeaLevelCm(to.altCm, to.p3, homeCm);
    if (toCm === null) return null;
    const heldCm = toCm - Number(to.groundCm);
    return onDatumCm(Number(point.groundCm) + heldCm, point.p3, homeCm);
}

/* A point inserted on a leg splits it in two. The leg's terrain options are stored on
   its far end (to), so without this the first half would be a stock leg at the default
   height and lose the minimum the leg had. The new point takes the far end's terrain
   mode and minimum, and an altitude that keeps the leg as it was:
   - Floor: the leg's stock line where it passes the point (what a Floor leg flies with
     no terrain data), so the split leaves that line where it was.
   - Follow: the far end's held height over the point's own ground.
   - Follow the point may not have (followAllowed false: see terrainModeRefusal) becomes
     Floor with the same minimum, and followAsFloor says so for the caller to show.
   Only bits 6-14 are copied: the point keeps its own datum, user actions and AGL mark,
   and never takes the far end's.
   A stock leg, or a far end of a type without terrain options, leaves the point as it
   came. Where an altitude cannot be worked out (no start of the leg, a ground or home
   not known) the point keeps the altitude it came with.
   point: { lat, lon, p3, altCm, groundCm } as the add rules made it (lat, lon in 1e-7
   degrees; groundCm may be null). to: { lat, lon, action, p3, altCm, groundCm }.
   from: { lat, lon, p3, altCm } of the leg's start, or null. homeCm: home's ground, or
   null. Returns { p3, altCm, mode, followAsFloor }. */
export function insertedTerrainFields({ point, to, from = null, homeCm = null, followAllowed = true }) {
    const unchanged = { p3: point.p3, altCm: point.altCm, mode: TerrainMode.OFF, followAsFloor: false };
    if (!to) return unchanged;
    let mode = terrainModeOfP3(to.action, to.p3);
    if (mode === TerrainMode.OFF) return unchanged;

    const followAsFloor = mode === TerrainMode.FOLLOW && !followAllowed;
    if (followAsFloor) mode = TerrainMode.FLOOR;

    const copied = (Number(point.p3) & ~P3_TERRAIN_MASK) | (Number(to.p3) & P3_TERRAIN_MASK);
    const p3 = withTerrainMode(copied, mode);
    const target = { ...point, p3 };
    const altCm = mode === TerrainMode.FOLLOW
        ? followHeightCm(to, target, homeCm)
        : stockLineCm(from, to, target, homeCm);

    return { p3, altCm: altCm === null ? point.altCm : Math.round(altCm), mode, followAsFloor };
}

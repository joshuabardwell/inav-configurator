'use strict';

/*
 * The terrain route of a mission and its analysis: the waypoints in the order
 * they are flown with their altitudes above sea level, the ground under the
 * legs and the turns, the clearance the planner predicts, and the comparison
 * of the planner's ground with the flight controller's after a mission was
 * sent.
 *
 * Pure module: no DOM, no map library, no file or network access. Elevations
 * come from a lookup the caller hands in, with the call shape of
 * js/elevationProvider.js getElevations(points, options).
 */

import MWNP from './mwnp.js';
import { TerrainMode, analyseClearance, sampleLegs } from './mission_terrain.js';
import { routeTurnSweeps, turnGround } from './mission_turn.js';

/* The ground the flight controller reports may differ this much (metres) from the planner's. */
export const TERRAIN_CHECK_TOLERANCE_M = 5;

/* P3 bit 0: the altitude is above sea level rather than relative to home. */
export function altitudeIsSeaLevel(p3) {
    return (p3 & (1 << MWNP.P3.ALT_TYPE)) != 0;
}

/* The route the terrain analysis works on. flown: the waypoints in the order
   they are flown, as { lat, lon (degrees), alt (cm), p3, action, number, label };
   homeM: the home elevation in metres, or null when it is not known. Each
   point's altAmslM is null for a relative altitude while homeM is null. */
export function terrainRoute(flown, homeM) {
    return flown.map(wp => {
        const altM = Number(wp.alt) / 100;
        const absolute = altitudeIsSeaLevel(wp.p3);
        return {
            lat: Number(wp.lat),
            lon: Number(wp.lon),
            altAmslM: absolute ? altM : (homeM === null ? null : altM + homeM),
            action: wp.action,
            p3: Number(wp.p3),
            number: wp.number,
            label: wp.label
        };
    });
}

/* The highest ground each turn of the route may cross (mission_turn.js turnGround()).
   Only the terrain folder is asked ({online: false}): the sweep's points are not in
   path order, which the online source's thinning needs, and the card holds the same
   files. */
export async function turnGroundOfRoute(route, speedMs, turnSettings, getElevations) {
    const turns = routeTurnSweeps(route, speedMs, turnSettings);
    const ground = await Promise.all(turns.map(async (turn) => {
        if (!turn) return null;
        const results = await getElevations(turn.positions, {online: false});
        return results.map(result => result.elevation);
    }));
    return turnGround(turns, ground);
}

/* Samples every leg, looks the ground up under each sample and each turn, and works
   out the predicted altitude and clearance. Returns analyseClearance()'s result with
   route, sampling, terrainM (metres or null per sample) and sources
   (summariseSources(results) of the samples' lookup) added.

   speedMs, turnSettings, globalMinM and params may each be given as a value or as a
   function returning it; a function is called when the value is needed, after the
   samples' lookup (speedMs and turnSettings) or after the turns' lookup (globalMinM,
   params), so settings changed during a slow lookup are the ones used. */
export async function analyseTerrainRoute(route, { getElevations, summariseSources, speedMs, turnSettings, globalMinM, params }) {
    const sampling = sampleLegs(route);
    const results = await getElevations(sampling.samples);
    const terrainM = results.map(result => result.elevation);
    const turns = await turnGroundOfRoute(route, valueOf(speedMs), valueOf(turnSettings), getElevations);
    return {
        ...analyseClearance({route, sampling, terrainM, globalMinM: valueOf(globalMinM), params: valueOf(params), turns}),
        route,
        sampling,
        terrainM,
        sources: summariseSources(results)
    };
}

function valueOf(given) {
    return typeof given === 'function' ? given() : given;
}

/* The legs of an analysis that are flown in Floor or Follow. */
export function terrainLegsOf(analysis) {
    return analysis.legs.filter(leg => leg && leg.mode !== TerrainMode.OFF);
}

/* The points to ask the flight controller about after a mission was sent: one entry per
   waypoint at either end of a terrain leg, in leg order, each waypoint once, as
   { label, lat, lon, plannerM } with plannerM the planner's ground there (or null). */
export function terrainCheckPoints(analysis, terrainLegs = terrainLegsOf(analysis)) {
    const wanted = [];
    terrainLegs.forEach(leg => {
        [leg.index - 1, leg.index].forEach(i => {
            const point = analysis.route[i];
            const sample = i === 0 ? 0 : analysis.sampling.legs[i].lastSample;
            if (!wanted.some(entry => entry.label === point.label)) {
                wanted.push({label: point.label, lat: point.lat, lon: point.lon, plannerM: analysis.terrainM[sample]});
            }
        });
    });
    return wanted;
}

/* Sorts the points of terrainCheckPoints() by what the flight controller answered.
   result: { heights } with heights[n] in metres or null for wanted[n] (as
   js/terrainMsp.js queryTerrainHeights returns it), or null when it did not answer.
   Returns { missing, differing, checked }: the labels without ground on the card,
   the labels whose ground differs from the planner's by more than
   TERRAIN_CHECK_TOLERANCE_M, and how many points agree (or the planner had no
   ground to compare). */
export function sortTerrainCheck(wanted, result) {
    const missing = [];
    const differing = [];
    let checked = 0;
    wanted.forEach(({label, plannerM}, n) => {
        const onCard = result ? result.heights[n] : null;
        if (onCard === null) {
            missing.push(label);
        } else if (plannerM !== null && Math.abs(onCard - plannerM) > TERRAIN_CHECK_TOLERANCE_M) {
            differing.push(label);
        } else {
            checked++;
        }
    });
    return { missing, differing, checked };
}

/* What stops the check before any height is asked, from the flight controller's terrain
   status (js/terrainMsp.js queryTerrainStatus: null for a firmware without the command):
   'STOCK', 'DISABLED' (terrain_enabled is OFF), 'CARD_FAILURE', 'ARMED', or null when the
   heights may be asked. Tested in this order. */
export function terrainCheckStop(status) {
    if (!status) return 'STOCK';
    if (!status.enabled) return 'DISABLED';
    if (status.ioFailure) return 'CARD_FAILURE';
    if (status.armed) return 'ARMED';
    return null;
}

/* The message key (locale/en/messages.json) for each outcome of the check. MISSING and
   DIFFERING take the labels joined with ', '; OK takes the number of points checked. */
export const TerrainCheckMessage = Object.freeze({
    STOCK: 'missionTerrainFcStock',
    DISABLED: 'missionTerrainFcDisabled',
    CARD_FAILURE: 'missionTerrainFcCardFailure',
    ARMED: 'missionTerrainFcArmed',
    MISSING: 'missionTerrainFcMissing',
    DIFFERING: 'missionTerrainFcDiffers',
    OK: 'missionTerrainFcOk'
});

/* The problems the check reports, in the order they are shown: the stop, when there is one
   (stop: terrainCheckStop()'s answer), else MISSING then DIFFERING from sortTerrainCheck()'s
   result. Each is { code, labels? }; an empty list means the check passed. */
export function terrainCheckProblems(stop, sorted = null) {
    if (stop) return [{ code: stop }];
    const problems = [];
    if (sorted && sorted.missing.length) problems.push({ code: 'MISSING', labels: sorted.missing });
    if (sorted && sorted.differing.length) problems.push({ code: 'DIFFERING', labels: sorted.differing });
    return problems;
}

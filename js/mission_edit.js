'use strict';

/*
 * The Mission Planner's rules for editing a mission: what an edit does to a
 * waypoint's altitude and parameters, and which edits are refused.
 *
 * Pure module: no DOM, no settings store, no elevation lookup. Altitudes are in
 * cm and ground elevations in metres, as the elevation lookup gives them; an
 * unknown elevation is anything that is not a number ("N/A"). A home elevation
 * of null or undefined means home is unknown (not on the map, or its elevation
 * not looked up). Planner settings, unit conversions and the waypoint collection
 * come in as arguments. A refusal is a message key of locale/en/messages.json;
 * the caller shows it.
 */

import MWNP from './mwnp.js';
import { altitudeOnDatumCm } from './mission_datum.js';
import { clearAglMark } from './mission_terrain.js';

export function isBitSet(bits, testBit) {
    return (bits & (1 << testBit)) != 0;
}

export function setBit(bits, bit, value) {
    return value ? bits | (1 << bit) : bits & ~(1 << bit);
}

function isSeaLevel(p3) {
    return isBitSet(p3, MWNP.P3.ALT_TYPE);
}

/* The AGL mark (mission_terrain.js) only holds on sea level: a p3 that is relative to
   home loses it. */
function keepAglMarkOnSeaLevel(p3) {
    return isSeaLevel(p3) ? p3 : clearAglMark(p3);
}

function homeUnknown(homeElevationM) {
    return homeElevationM === null || homeElevationM === undefined;
}

function isKnownNumber(value) {
    return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
}

// ─── Altitude and ground clearance ───────────────────────────────────────────

/* Height of a waypoint above the ground under it (m). Above sea level it is
   measured from that ground; relative to home it needs the home elevation and is
   null without it. */
export function groundClearanceM(altCm, absolute, elevationM, homeElevationM) {
    if (absolute) {
        return altCm / 100 - elevationM;
    }
    if (homeUnknown(homeElevationM)) return null;
    return altCm / 100 + (homeElevationM - elevationM);
}

/* The altitude (cm) that gives a typed ground clearance (m): the inverse of
   groundClearanceM. Null when a relative altitude has no home to count from. */
export function altitudeFromClearanceCm(clearanceM, absolute, elevationM, homeElevationM) {
    if (absolute) {
        return Math.round((clearanceM + elevationM) * 100);
    }
    if (homeUnknown(homeElevationM)) return null;
    return Math.round((clearanceM + elevationM - Number(homeElevationM)) * 100);
}

/* The below-ground rule. An altitude under the ground at the waypoint is either
   refused (keepAltCm given: that altitude is kept) or raised: above sea level to
   the default altitude over the ground, relative to home to the fallback clearance
   over the ground (the default altitude when the fallback is not a number).
   Nothing is judged when the elevation is unknown or a relative altitude has no
   home. A raised altitude is whole centimetres, as the wire record holds it.
   Returns the altitude, whether it was below ground, and the clearance of the
   returned altitude (null: relative without home). */
export function keepAboveGround({ altCm, absolute, elevationM, homeElevationM = null, keepAltCm = null,
    fallbackClearanceCm, defaultAltCm }) {
    let altitude = altCm;
    let belowGround = false;
    const keep = keepAltCm !== null && keepAltCm !== undefined;

    if (absolute) {
        if (altCm < 100 * elevationM) {
            belowGround = true;
            altitude = keep ? keepAltCm : Math.round(defaultAltCm + 100 * elevationM);
        }
    } else if (!homeUnknown(homeElevationM)) {
        if ((altCm / 100 + homeElevationM) < elevationM) {
            belowGround = true;
            if (keep) {
                altitude = keepAltCm;
            } else {
                const clearanceCm = isNaN(fallbackClearanceCm) ? defaultAltCm : fallbackClearanceCm;
                altitude = Math.round(clearanceCm + 100 * (elevationM - homeElevationM));
            }
        }
    }
    return {
        altCm: altitude,
        belowGround,
        clearanceM: groundClearanceM(altitude, absolute, elevationM, homeElevationM)
    };
}

/* Whether the mission reads its altitudes from sea level: its first waypoint
   says. An empty mission answers whenEmpty (the choice last saved). */
export function usesSeaLevel(waypoints, whenEmpty) {
    if (!waypoints.length) return whenEmpty;
    return isSeaLevel(waypoints[0].getP3());
}

/* The altitude of a waypoint moved to other ground (cm). Above sea level it keeps
   the height it had over the ground it stood on (groundBeforeCm, undefined when
   that was never known); relative to home the number stays. The below-ground
   rule is applied after this, separately. */
export function altitudeAfterMoveCm(altCm, absolute, groundBeforeCm, elevationM) {
    if (groundBeforeCm !== undefined && absolute) {
        return Math.round(elevationM * 100 + (altCm - groundBeforeCm));
    }
    return altCm;
}

// ─── New waypoints ───────────────────────────────────────────────────────────

/* The fields of a waypoint added or inserted by a click on the map: a WAYPOINT at
   the default altitude and speed, relative to home.
   - With home known (homeElevationM) and the ground looked up (elevationM not
     undefined), the default altitude is raised when it is under the ground
     (check: the below-ground result, for the caller to show).
   - In a mission on sea level (seaLevel) it joins that datum at the default
     altitude over its ground; with no elevation it stays relative
     (noElevation, for the caller to report). */
export function newWaypointFields({ defaultAltCm, defaultSpeedCms, elevationM, homeElevationM = null,
    seaLevel = false, fallbackClearanceCm }) {
    const fields = {
        altCm: Number(defaultAltCm),
        p1: Number(defaultSpeedCms),
        p3: 0,
        check: null,
        seaLevel: false,
        noElevation: false
    };

    if (!homeUnknown(homeElevationM) && elevationM !== undefined) {
        fields.check = keepAboveGround({ altCm: defaultAltCm, absolute: false, elevationM, homeElevationM,
            fallbackClearanceCm, defaultAltCm });
        fields.altCm = fields.check.altCm;
    }

    if (seaLevel) {
        const elevation = elevationM === undefined ? Number.NaN : Number(elevationM);
        if (Number.isNaN(elevation)) {
            fields.noElevation = true;
        } else {
            fields.seaLevel = true;
            fields.p3 = setBit(fields.p3, MWNP.P3.ALT_TYPE, true);
            fields.altCm = Math.round(Number(defaultAltCm) + elevation * 100);
        }
    }
    return fields;
}

/* Whether the flight controller has room for one more mission record. */
export function canAddRecord(collection) {
    return collection.get().length < collection.getMaxWaypoints();
}

/* Whether a typed position (degrees) is a place on the earth. */
export function checkLatLon(latDeg, lonDeg) {
    return Number.isFinite(latDeg) && Number.isFinite(lonDeg)
        && latDeg >= -90 && latDeg <= 90 && lonDeg >= -180 && lonDeg <= 180;
}

// ─── Waypoint type and parameters ────────────────────────────────────────────

/* The parameter fields of each waypoint type (keys: MWNP.WPTYPE values): the label of
   p1, p2 and p3, '' where the type has no such field. p3's field is the "Sea level Ref"
   switch of the edit box; an option row (JUMP, SET_HEAD, RTH) has fields for p1 and p2
   only, and a field with no label is disabled there. */
export const pointParameterLabels = Object.freeze({
    1:  Object.freeze({parameter1: 'Speed', parameter2: '', parameter3: 'Sea level Ref'}),
    2:  Object.freeze({parameter1: '', parameter2: '', parameter3: ''}),
    3:  Object.freeze({parameter1: 'Wait time (s)', parameter2: 'Speed', parameter3: 'Sea level Ref'}),
    4:  Object.freeze({parameter1: 'Force land (non zero)', parameter2: '', parameter3: ''}),
    5:  Object.freeze({parameter1: '', parameter2: '', parameter3: ''}),
    6:  Object.freeze({parameter1: 'Target WP number', parameter2: 'Number of repeat (-1: infinite)', parameter3: ''}),
    7:  Object.freeze({parameter1: 'Heading (deg)', parameter2: '', parameter3: ''}),
    8:  Object.freeze({parameter1: 'Speed', parameter2: '', parameter3: 'Sea level Ref'})
});

/* Which parameter fields a waypoint type shows: { p1, p2, p3 } (p3: the sea-level
   switch), each true where pointParameterLabels has a label. null for an action that
   is not in the table. */
export function shownParameters(action) {
    if (!Object.prototype.hasOwnProperty.call(pointParameterLabels, action)) return null;
    const labels = pointParameterLabels[action];
    return { p1: labels.parameter1 !== '', p2: labels.parameter2 !== '', p3: labels.parameter3 !== '' };
}

/* Whether a waypoint of this type flies to an altitude of its own, so that its altitude,
   datum and ground clearance are shown, judged and drawn: WAYPOINT, POSHOLD_UNLIM,
   POSHOLD_TIME and LAND. False for a SET_POI: the firmware takes only the bearing to the
   point (navigation.c, NAV_POS_UPDATE_BEARING) and never flies to it, so its altitude is
   kept as stored but not shown or changed. False also for an option row (JUMP, SET_HEAD,
   RTH), which has no altitude field. */
export function altitudeFlown(action) {
    const type = Number(action);
    return type === MWNP.WPTYPE.WAYPOINT || type === MWNP.WPTYPE.POSHOLD_UNLIM
        || type === MWNP.WPTYPE.POSHOLD_TIME || type === MWNP.WPTYPE.LAND;
}

/* p1 and p2 after a waypoint's type changed from oldAction to newAction. The
   speed moves with the type between WAYPOINT (p1) and POSHOLD_TIME (p2), where
   the hold time starts at 0. A SET_POI, POSHOLD_TIME or LAND otherwise starts
   from zeros; other changes keep both. */
export function parametersAfterTypeChange(oldAction, newAction, p1, p2) {
    const from = Number(oldAction);
    const to = Number(newAction);
    if (from === MWNP.WPTYPE.POSHOLD_TIME && to === MWNP.WPTYPE.WAYPOINT) {
        return { p1: p2, p2: 0 };
    }
    if (from === MWNP.WPTYPE.WAYPOINT && to === MWNP.WPTYPE.POSHOLD_TIME) {
        return { p1: 0, p2: p1 };
    }
    if ([MWNP.WPTYPE.SET_POI, MWNP.WPTYPE.POSHOLD_TIME, MWNP.WPTYPE.LAND].includes(to)) {
        return { p1: 0, p2: 0 };
    }
    return { p1, p2 };
}

/* A typed number in firmware units, or null when it is no number: NaN would be
   uploaded as 0. A decimal comma is read as a point. toFirmware converts from the
   display unit (omit it for a value without a unit). */
export function parseTypedNumber(text, toFirmware) {
    const typed = String(text ?? '').trim().replace(',', '.');
    const value = Number(typed);
    if (typed === '' || !Number.isFinite(value)) return null;
    return toFirmware ? toFirmware(value) : value;
}

/* A waypoint's p1 or p2 (key 'parameter1' / 'parameter2') from the typed text.
   Text that is no number keeps the stored value. Speeds and hold times are made
   positive; a heading keeps its sign (-1 = no heading). wholeNumbers rounds a
   hold time or heading to whole units. */
export function pointParameterFromText(action, key, text, storedValue, toFirmware, { wholeNumbers = false } = {}) {
    let value = parseTypedNumber(text, toFirmware);
    if (value === null) return storedValue;

    if (key === 'parameter1') {
        if (action != MWNP.WPTYPE.SET_HEAD) value = Math.abs(value);
        if (wholeNumbers && (action == MWNP.WPTYPE.POSHOLD_TIME || action == MWNP.WPTYPE.SET_HEAD)) {
            value = Math.round(value);
        }
    } else if (action == MWNP.WPTYPE.POSHOLD_TIME) {
        value = Math.abs(value);
    }
    return value;
}

// ─── Altitude datum of one waypoint ──────────────────────────────────────────

/* Switching one waypoint between sea level and relative to home. p3 is the p3
   the switch asks for and currentP3 the waypoint's p3 now; when they are equal
   nothing moves. Otherwise the altitude is recomputed on the new datum (toAbsolute)
   from the clearance on screen (clearanceCm, the default altitude when that is not
   a number), the waypoint's ground and home's (see altitudeOnDatumCm). Without the
   waypoint's ground the switch is refused and nothing changes. A switch to home
   drops the AGL mark (the p3 returned is then 0 to 32767). */
export function switchDatum({ p3, currentP3, toAbsolute, elevationAtWP, elevationAtHome, clearanceCm, defaultAltCm }) {
    if (p3 == currentP3) return { moved: false };
    if (!isKnownNumber(elevationAtWP)) return { refusal: 'missionApplyNoElevation' };

    const clearance = isNaN(clearanceCm) ? defaultAltCm : clearanceCm;
    return {
        moved: true,
        p3: keepAglMarkOnSeaLevel(p3),
        altCm: altitudeOnDatumCm(toAbsolute, clearance, elevationAtWP, elevationAtHome)
    };
}

// ─── Option rows (JUMP, SET_HEAD, RTH attached to a waypoint) ───────────────

/* p1 of an option row whose action was just chosen, and what its field shows.
   A JUMP targets user point 1; an RTH lands on a multirotor when connected. */
export function optionRowDefaults(collection, action, { multirotor = false, offline = false } = {}) {
    if (action == MWNP.WPTYPE.JUMP) {
        return { p1: collection.convertJumpNumberToWaypoint(0), shown: 1 };
    }
    if (action == MWNP.WPTYPE.RTH && !offline && multirotor) {
        return { p1: 1, shown: 1 };
    }
    return { p1: 0, shown: 0 };
}

function wholeNumberOf(fieldValue, wholeNumbers) {
    if (!wholeNumbers) return fieldValue;
    const value = Number(fieldValue);
    return Number.isFinite(value) ? Math.round(value) : fieldValue;
}

/* p1 of an option row from its field (the field's raw value, compared as the
   field gives it). Returns { p1 } or, when the value is refused, also the refusal
   and what the field shows instead (shown).
   - SET_HEAD: heading 0 up to 360, or -1; refused: -1.
   - RTH: land 0 or 1; refused: 0.
   - JUMP: the field holds a user point number (1 = first waypoint); it must be one
     of the mission's points and not a SET_POI. Refused: the stored target stays and
     the field shows its number again.
   wholeNumbers rounds a heading to whole degrees before it is checked. */
export function optionP1FromField(collection, action, fieldValue, storedP1, { wholeNumbers = false } = {}) {
    const v = action == MWNP.WPTYPE.SET_HEAD ? wholeNumberOf(fieldValue, wholeNumbers) : fieldValue;

    if (action == MWNP.WPTYPE.SET_HEAD) {
        if (v >= 360 || (v < 0 && v != -1)) {
            return { p1: -1, shown: -1, refusal: 'MissionPlannerHeadSettingsCheck' };
        }
        return { p1: Number(v) };
    }
    if (action == MWNP.WPTYPE.RTH) {
        if (v != 0 && v != 1) {
            return { p1: 0, shown: 0, refusal: 'MissionPlannerRTHSettingsCheck' };
        }
        return { p1: Number(v) };
    }
    if (action == MWNP.WPTYPE.JUMP) {
        const keep = { p1: storedP1, shown: collection.convertWaypointToJumpNumber(storedP1) + 1 };
        if (v > collection.getNonAttachedList().length || v < 1) {
            return { ...keep, refusal: 'MissionPlannerJumpSettingsCheck' };
        }
        const target = collection.convertJumpNumberToWaypoint(Number(v) - 1);
        const poiList = collection.getPoiList();
        if (poiList.length != 0 && poiList.includes(target)) {
            return { ...keep, refusal: 'MissionPlannerJump3SettingsCheck' };
        }
        return { p1: target };
    }
    return { p1: Number(v) };
}

/* p2 of an option row from its field: a JUMP's repeat count, 0 to 10 or -1
   (for ever); refused: 0. wholeNumbers rounds the count. */
export function optionP2FromField(action, fieldValue, { wholeNumbers = false } = {}) {
    if (action == MWNP.WPTYPE.JUMP) {
        const v = wholeNumberOf(fieldValue, wholeNumbers);
        if (v > 10 || (v < 0 && v != -1)) {
            return { p2: 0, shown: 0, refusal: 'MissionPlannerJump2SettingsCheck' };
        }
        return { p2: Number(v) };
    }
    return { p2: Number(fieldValue) };
}

// ─── Deleting a waypoint ─────────────────────────────────────────────────────

/* Whether a waypoint may be deleted. Refused while any JUMP targets it; with
   option rows attached the caller asks first (needsConfirm), and they go with it. */
export function deleteCheck(collection, marker) {
    const attached = collection.getAttachedFromWaypoint(marker) || [];
    if (collection.isJumpTargetAttached(marker)) {
        return { refusal: 'MissionPlannerJumpTargetRemoval', attached };
    }
    return { needsConfirm: attached.length > 0, attached };
}

/* Drops the attached rows, then the waypoint. beforeDrop(row) runs just before each
   row goes, while its number is still the one it had. */
export function dropWithAttached(collection, marker, attached, beforeDrop) {
    attached.forEach(function (row) {
        if (beforeDrop) beforeDrop(row);
        collection.dropWaypoint(row);
    });
    collection.dropWaypoint(marker);
}

// ─── Mission defaults written into waypoints ─────────────────────────────────

/* The two types the default speed is written to: a WAYPOINT's p1 and a
   POSHOLD_TIME's p2. A LAND keeps its own speed. */
export function carriesSpeed(action) {
    return action == MWNP.WPTYPE.WAYPOINT || action == MWNP.WPTYPE.POSHOLD_TIME;
}

export function writeSpeed(wp, speedCms) {
    if (wp.getAction() == MWNP.WPTYPE.WAYPOINT) {
        wp.setP1(speedCms);
    } else if (wp.getAction() == MWNP.WPTYPE.POSHOLD_TIME) {
        wp.setP2(speedCms);
    }
}

/* Below the ground it flies over means straight into the terrain. The terrain is the
   true ground; the conversion datum stands in when only the reference moved on a known
   home, and without either there is nothing to judge against. plan carries terrainCm
   (one ground per waypoint, or null) and homeCm (or null). */
export function endsBelowGround(wp, index, plan) {
    // A point of interest marks a place on the ground for the camera to look at; the
    // aircraft never flies to it, and the save leaves its altitude alone.
    if (!altitudeFlown(wp.getAction())) return false;

    let groundCm = null;
    if (plan.terrainCm) {
        groundCm = plan.terrainCm[index];
    } else if (plan.homeCm !== null) {
        groundCm = plan.homeCm;
    }
    if (groundCm === null) return false;

    const wpAbsolute = isSeaLevel(wp.getP3());
    return (wpAbsolute ? wp.getAlt() - groundCm : wp.getAlt()) < 0;
}

/* Writes the mission defaults into one waypoint (index: its place in plan.terrainCm).
   plan: { switchMoved, toAbsolute, homeCm, terrainCm, applyAlt, speedChanged }.
   defaults: { alt (cm above the ground), speed (cm/s) }.
   - A moved datum switch converts the waypoint by the home elevation; a switch to
     home drops the AGL mark.
   - The default altitude is written to every type but SET_POI, over the waypoint's
     own terrain when it is on sea level.
   - The speed goes to the types that carry one.
   Returns whether the datum moved (a LAND's approach then follows, which is the
   caller's) and whether the waypoint now ends below ground. */
export function writeDefaults(wp, index, plan, defaults) {
    let datumMoved = false;
    if (plan.switchMoved && isSeaLevel(wp.getP3()) != plan.toAbsolute) {
        // Waypoint relative altitude is measured from home, never local terrain.
        const conversionCm = plan.homeCm;
        wp.setP3(keepAglMarkOnSeaLevel(setBit(wp.getP3(), MWNP.P3.ALT_TYPE, plan.toAbsolute)));
        wp.setAlt(Math.round(wp.getAlt() + (plan.toAbsolute ? conversionCm : -conversionCm)));
        datumMoved = true;
    }

    // A POI's altitude is not flown, so the default is not forced onto it. On sea
    // level the default measures from the terrain under this waypoint.
    if (plan.applyAlt && altitudeFlown(wp.getAction())) {
        const wpAbsolute = isSeaLevel(wp.getP3());
        wp.setAlt(wpAbsolute ? Math.round(plan.terrainCm[index] + defaults.alt) : defaults.alt);
    }
    if (plan.speedChanged) writeSpeed(wp, defaults.speed);

    return { datumMoved, belowGround: endsBelowGround(wp, index, plan) };
}

// ─── Saving the mission defaults: the plan and its grounds ───────────────────

/* The plan of a Save of the mission defaults, as writeDefaults takes it. Saving writes
   the default altitude and speed whether or not the fields were touched: after a
   waypoint was dragged or edited by hand, Save is how the whole mission goes back onto
   the defaults. The sea-level switch has moved when it now says otherwise than when the
   defaults were opened (switchOnOpen); then every waypoint changes datum. homeCm and
   terrainCm start unknown (null) and are filled in from the grounds obtained. */
export function defaultsPlan(toAbsolute, switchOnOpen) {
    const plan = { toAbsolute, speedChanged: true, applyAlt: true, homeCm: null, terrainCm: null };
    plan.switchMoved = plan.toAbsolute !== switchOnOpen;
    return plan;
}

/* The grounds a plan asks for. Two grounds serve two jobs: converting the datum shifts
   every altitude by home's elevation (home: the switch moved), which keeps the flown
   path the same; the default altitude is a height over the ground each waypoint flies
   over, and the below-ground warning is judged against that ground, so the terrain under
   every waypoint is asked whenever altitudes move at all (terrain). */
export function defaultsGroundsWanted(plan) {
    return { home: !!plan.switchMoved, terrain: !!(plan.switchMoved || plan.applyAlt) };
}

/* Whether the default altitude cannot be written without the terrain under the
   waypoints: the switch moved to sea level, or, with the switch where it was, any
   waypoint is on sea level. Asked before the terrain is looked up. */
export function defaultsAltitudeNeedsTerrain(waypoints, plan) {
    return !!(plan.applyAlt && (plan.switchMoved
        ? plan.toAbsolute
        : waypoints.some(wp => isSeaLevel(wp.getP3()))));
}

/* The terrain for the defaults from one lookup of every waypoint's ground (metres in
   waypoint order, null where there is none): all of them, or null when any is missing. */
export function defaultsTerrainM(elevations) {
    return elevations.includes(null) ? null : elevations;
}

/* The terrain looked up (defaultsTerrainM's answer: metres per waypoint, or null) into
   the plan as terrainCm. Without it, an altitude that needs it (altitudeNeedsTerrain,
   from defaultsAltitudeNeedsTerrain) is dropped from the plan, and the switch and the
   speed still go ahead. Answers { altitudeUnavailable }: true when the altitude was
   dropped, with refusal 'missionApplyNoElevation' for the caller to show; the caller
   also puts the default altitude back, so the next Save can try again. */
export function takeDefaultsTerrain(plan, terrainM, altitudeNeedsTerrain) {
    if (terrainM) {
        plan.terrainCm = terrainM.map(e => e * 100);
        return { altitudeUnavailable: false };
    }
    if (altitudeNeedsTerrain) {
        plan.applyAlt = false;
        return { altitudeUnavailable: true, refusal: 'missionApplyNoElevation' };
    }
    return { altitudeUnavailable: false };
}

/* Whether the grounds obtained are enough to write the plan. With the switch where it
   was, always. A moved switch converts by home's elevation, so it needs homeCm; with a
   LAND in the mission it also needs the terrain, since the approach must not be left on
   a different datum from its waypoint. */
export function defaultsGotGrounds(waypoints, plan) {
    const landingNeedsTerrain = waypoints.some(wp => wp.getAction() == MWNP.WPTYPE.LAND);
    return !plan.switchMoved || (plan.homeCm !== null && (!landingNeedsTerrain || plan.terrainCm !== null));
}

/* What a Save does when the grounds are not enough (defaultsGotGrounds false): the
   speed is still written (speed: the plan writes one; it needs no ground), the default
   altitude is put back when the plan meant to write it (revertAltitude), the switch goes
   back to where it was (revertSwitch), and the refusal is shown. */
export function defaultsWithoutGrounds(plan) {
    return { speed: !!plan.speedChanged, revertAltitude: !!plan.applyAlt, revertSwitch: true, refusal: 'missionApplyNoElevation' };
}

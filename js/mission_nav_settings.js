'use strict';

/*
 * What the flight controller's mission, return-to-home and failsafe settings make the
 * aircraft do, and the two limits among them that a mission can break.
 *
 * Pure module: no DOM, no MSP, and no text for the user: facts, keys and numbers. The
 * caller reads the settings and hands them in as { settingName: number }, in the flight
 * controller's own units. A lookup setting is its position in the table, as the enums
 * below have it, not its text. A setting that was not read is null or left out.
 *
 * A fact that cannot be told is marked, never guessed: a choice is the enum's key or
 * UNKNOWN, a yes/no or a number is null. That covers a setting that was not read, a value
 * that is not a whole number, and a number outside the enum.
 *
 * The firmware lines are cited by function, in src/main/ of the firmware; they are the
 * same in 10.0.0-rc2 and in this fork.
 */

import MWNP from './mwnp.js';
import { altitudeOnDatumCm } from './mission_datum.js';
import { altitudeFlown, isBitSet } from './mission_edit.js';
import { distanceBetween } from './mission_sim.js';
import { TerrainMode } from './mission_terrain.js';

export const UNKNOWN = 'UNKNOWN';

/* flight/failsafe.h, failsafeProcedure_e; the names are settings.yaml's. */
export const FailsafeProcedure = Object.freeze({ LAND: 0, DROP: 1, RTH: 2, NONE: 3 });

/* navigation/navigation.h, nav_rth_alt_profile_e; the names are settings.yaml's. The enum's
   5 (AT_LEAST_ALT_LINEAR_DESCENT) is not in the setting's table, so it is unknown here. */
export const RthAltitudeMode = Object.freeze({ CURRENT: 0, EXTRA: 1, FIXED: 2, MAX: 3, AT_LEAST: 4 });

/* navigation/navigation.h, navRTHClimbFirst_e. */
export const RthClimbFirst = Object.freeze({ OFF: 0, ON: 1, ON_FW_SPIRAL: 2 });

/* navigation/navigation.h, navRTHAllowLanding_e. */
export const RthLanding = Object.freeze({ NEVER: 0, ALWAYS: 1, FS_ONLY: 2 });

/* How long a failsafe is held back during a mission. */
export const MissionDelay = Object.freeze({ NONE: 'NONE', SECONDS: 'SECONDS', NEVER: 'NEVER' });

export const RingKind = Object.freeze({
    MIN_RTH_DISTANCE: 'MIN_RTH_DISTANCE',
    FAILSAFE_MIN_DISTANCE: 'FAILSAFE_MIN_DISTANCE'
});

/* navigation/navigation.h, NAV_WP_FLAG_HOME: the record's position is Home's. */
const WP_FLAG_HOME = 0x48;

function keyOf(choices, value) {
    return Object.keys(choices).find(key => choices[key] === value) ?? UNKNOWN;
}

/* A setting that is a whole number from 0 up, or null. */
function amount(value) {
    return Number.isInteger(value) && value >= 0 ? value : null;
}

/* Whether a setting for which 0 means "off" is on; null when it is not known. */
function isOn(value) {
    const n = amount(value);
    return n === null ? null : n > 0;
}

// ─── What the aircraft will do ───────────────────────────────────────────────

/* flight/failsafe.c, failsafeChooseFailsafeProcedure().
     procedure      the FailsafeProcedure key at failsafe_min_distance or farther
     nearProcedure  the key closer than that (the test is <); the same as procedure when
                    the distance is 0, because it is then not looked at
     split          whether the distance is looked at at all
     minDistanceCm
     missionDelay   a MissionDelay key: while a mission is flown (its own RTH included) the
                    procedure is held back this long; NEVER (-1) for as long as it is flown
     missionDelayS  the seconds with SECONDS, else null
   The distance is to the point where the aircraft armed. Without a GPS fix and a Home the
   firmware takes `procedure` at any distance. */
export function failsafeFacts(values = {}) {
    const procedure = keyOf(FailsafeProcedure, values.failsafe_procedure);
    const split = isOn(values.failsafe_min_distance);
    let nearProcedure = UNKNOWN;
    if (split === false) nearProcedure = procedure;
    if (split === true) nearProcedure = keyOf(FailsafeProcedure, values.failsafe_min_distance_procedure);

    const delay = values.failsafe_mission_delay;
    let missionDelay = UNKNOWN;
    if (delay === -1) missionDelay = MissionDelay.NEVER;
    if (delay === 0) missionDelay = MissionDelay.NONE;
    if (amount(delay) > 0) missionDelay = MissionDelay.SECONDS;

    return {
        procedure,
        nearProcedure,
        split,
        minDistanceCm: amount(values.failsafe_min_distance),
        missionDelay,
        missionDelayS: missionDelay === MissionDelay.SECONDS ? delay : null
    };
}

/* Whether nav_rth_altitude takes part in the altitude of the way home. */
function usesRthAltitude(mode, altitudeCm) {
    if (mode === UNKNOWN) return null;
    if (mode === 'CURRENT') return false;
    if (mode === 'MAX') return isOn(altitudeCm);
    return true;
}

/* navigation/navigation.c:
     altitudeMode   updateDesiredRTHAltitude(), a RthAltitudeMode key. The way home is flown at
                    CURRENT   the altitude RTH began at
                    EXTRA     that altitude + nav_rth_altitude
                    FIXED     nav_rth_altitude above Home, climbing or descending to it
                    MAX       the highest altitude of the flight, and at least
                              nav_rth_altitude above Home when that is not 0
                    AT_LEAST  nav_rth_altitude above Home, or the altitude RTH began at when
                              that is higher
     altitudeCm     nav_rth_altitude
     altitudeUsed   whether the mode uses it: never in CURRENT, in MAX not when it is 0
     climbFirst     a RthClimbFirst key: navOnEnteringState_NAV_STATE_RTH_CLIMB_TO_SAFE_ALT()
                    turns for Home at once with OFF. ON_FW_SPIRAL differs from ON only on a
                    fixed wing: a circle where RTH began, not a straight climb
                    (navOnEnteringState_NAV_STATE_RTH_INITIALIZE())
     landing        a RthLanding key
     landsOnRth, landsOnFailsafeRth
                    navigationRTHAllowsLanding(): whether it lands at Home after an RTH the
                    pilot asked for, and after a failsafe's. The RTH at the end of a mission
                    goes by its own p1, not by this setting
     homeAltitudeCm, changesAltitudeAtHome
                    rthGetHomeTargetPosition(RTH_HOME_FINAL_LOITER): where it does not land it
                    goes to nav_rth_home_altitude above Home; with 0 it stays at the altitude
                    it arrived at
     minDistanceCm, minDistanceOn
                    navOnEnteringState_NAV_STATE_RTH_INITIALIZE(): RTH begun closer to Home
                    than nav_min_rth_distance skips the climb and the way home, and Home is
                    then where the aircraft is; a fixed wing does not begin an RTH there at
                    all, except a failsafe's */
export function rthFacts(values = {}) {
    const altitudeMode = keyOf(RthAltitudeMode, values.nav_rth_alt_mode);
    const landing = keyOf(RthLanding, values.nav_rth_allow_landing);
    return {
        altitudeMode,
        altitudeCm: amount(values.nav_rth_altitude),
        altitudeUsed: usesRthAltitude(altitudeMode, values.nav_rth_altitude),
        climbFirst: keyOf(RthClimbFirst, values.nav_rth_climb_first),
        landing,
        landsOnRth: landing === UNKNOWN ? null : landing === 'ALWAYS',
        landsOnFailsafeRth: landing === UNKNOWN ? null : landing !== 'NEVER',
        homeAltitudeCm: amount(values.nav_rth_home_altitude),
        changesAltitudeAtHome: isOn(values.nav_rth_home_altitude),
        minDistanceCm: amount(values.nav_min_rth_distance),
        minDistanceOn: isOn(values.nav_min_rth_distance)
    };
}

/* The distances from Home at which the aircraft's behaviour changes, as [{ kind (RingKind),
   radiusM }]. A distance that is 0 (off) or not known has no ring. */
export function homeRings(values = {}) {
    const rings = [];
    const add = (kind, cm) => {
        if (isOn(cm)) rings.push({ kind, radiusM: cm / 100 });
    };
    add(RingKind.MIN_RTH_DISTANCE, values.nav_min_rth_distance);
    add(RingKind.FAILSAFE_MIN_DISTANCE, values.failsafe_min_distance);
    return rings;
}

// ─── What a mission breaks ───────────────────────────────────────────────────
//
// waypoints: in storage order (WaypointCollection.get()). A finding names its waypoint by
// `record`, its place in that list from 1, and `userNumber`, the number the planner shows
// on the map, null for an option row (JUMP, SET_HEAD, RTH), which has none.

function userNumberOf(waypoint) {
    return waypoint.isAttached() ? null : waypoint.getLayerNumber() + 1;
}

/* A waypoint's altitude above Home (cm), or null when that needs a ground at Home that is
   not known. An altitude above sea level is a height over ground at 0 m. */
function altitudeAboveHomeCm(waypoint, homeElevationM) {
    const altCm = Number(waypoint.getAlt());
    if (!isBitSet(waypoint.getP3(), MWNP.P3.ALT_TYPE)) return altCm;
    return Number.isFinite(homeElevationM) ? altitudeOnDatumCm(false, altCm, 0, homeElevationM) : null;
}

/* The waypoints higher above Home than nav_max_altitude: the aircraft stops climbing there
   (navigation/navigation.c, updateClimbRateToAltitudeController()). homeElevationM: the
   ground at Home (metres), or null.
   Returns [{ record, userNumber, limitCm, actualCm }], heights above Home; empty when the
   limit is off, when it does not apply in a mission (nav_wp_enforce_altitude is not 0),
   and when either setting is not known. A waypoint whose height above Home is not known is
   left out. Only the waypoints' own altitudes are looked at, not what a terrain leg climbs
   to between them. */
export function waypointsAboveMaxAltitude(waypoints, values = {}, { homeElevationM = null } = {}) {
    if (isOn(values.nav_max_altitude) !== true || isOn(values.nav_wp_enforce_altitude) !== false) return [];
    const limitCm = values.nav_max_altitude;
    const found = [];
    waypoints.forEach((waypoint, index) => {
        if (!altitudeFlown(waypoint.getAction())) return;
        const actualCm = altitudeAboveHomeCm(waypoint, homeElevationM);
        if (actualCm !== null && actualCm > limitCm) {
            found.push({ record: index + 1, userNumber: userNumberOf(waypoint), limitCm, actualCm });
        }
    });
    return found;
}

/* The Floor and Follow legs on which the ground and the leg's minimum AGL need more height
   than nav_max_altitude: the limit wins there (terrain/terrain_nav_hold_core.c,
   terrainNavHoldCoreUpdate(), "ceiling arbitration"), so the aircraft flies lower over the
   ground than the leg's minimum.
   analysis: the terrain analysis of the mission (mission_terrain_route.js
   analyseTerrainRoute(): terrainM, the ground per sample in metres above sea level, and
   minM, the minimum that applies there, with legs, sampling and route). homeElevationM: the
   ground at Home (metres), or null.
   Returns [{ legIndex, fromLabel, toLabel, limitCm, neededCm }]: neededCm is the highest
   ground + minimum on the leg, above Home; the labels are the numbers the planner shows for
   the leg's two waypoints. A leg flown more than once (a JUMP) is given once, at its first
   flight. Empty under the same conditions as waypointsAboveMaxAltitude(), and when Home's
   ground is not known. A sample without ground, and a leg without a minimum (a landing), are
   passed over. */
export function terrainLegsAboveMaxAltitude(analysis, values = {}, { homeElevationM = null } = {}) {
    if (isOn(values.nav_max_altitude) !== true || isOn(values.nav_wp_enforce_altitude) !== false) return [];
    if (!analysis || !Number.isFinite(homeElevationM)) return [];
    const limitCm = values.nav_max_altitude;
    const found = [];
    analysis.legs.forEach((leg, index) => {
        if (!leg || leg.mode === TerrainMode.OFF) return;
        const span = analysis.sampling.legs[index];
        let topM = null;
        for (let k = span.firstSample; k <= span.lastSample; k++) {
            const floorM = analysis.terrainM[k] + analysis.minM[k];
            if (analysis.terrainM[k] !== null && Number.isFinite(floorM) && (topM === null || floorM > topM)) topM = floorM;
        }
        if (topM === null) return;
        const neededCm = Math.round((topM - homeElevationM) * 100);
        const fromLabel = analysis.route[index - 1].label;
        const toLabel = analysis.route[index].label;
        const again = found.some(f => f.fromLabel === fromLabel && f.toLabel === toLabel);
        if (neededCm > limitCm && !again) found.push({ legIndex: index, fromLabel, toLabel, limitCm, neededCm });
    });
    return found;
}

const isPlace = position => !!position && Number.isFinite(position.lat) && Number.isFinite(position.lon)
    && !(position.lat === 0 && position.lon === 0);

const inDegrees = position => ({ lat: position.lat / 1e7, lon: position.lon / 1e7 });

/* Whether Home is farther from the mission's first record than nav_wp_max_safe_distance: an
   aircraft standing there does not arm (navigation/navigation.c, navigationIsBlockingArming()).
   home: { lat, lon } in 1e-7 degrees, or null.
   The firmware measures to the first record whatever its type, a SET_POI's place included
   (distanceToFirstWP()); one without a position, or with the Home flag, stands for Home
   itself (mapWaypointToLocalPosition()) and is never too far.
   Returns { record, userNumber, limitM, actualM }, or null when the first record is near
   enough, and when the limit is off or not known or there is no Home or no record.
   distanceBetween gives 0.1% less than the firmware, whose earth is that much larger. */
export function firstWaypointTooFar(waypoints, values = {}, { home = null } = {}) {
    if (isOn(values.nav_wp_max_safe_distance) !== true || !isPlace(home) || !waypoints.length) return null;
    const first = waypoints[0];
    const place = { lat: Number(first.getLat()), lon: Number(first.getLon()) };
    if (!isPlace(place) || first.getEndMission() === WP_FLAG_HOME) return null;
    const limitM = values.nav_wp_max_safe_distance;
    const actualM = distanceBetween(inDegrees(home), inDegrees(place));
    return actualM > limitM ? { record: 1, userNumber: userNumberOf(first), limitM, actualM } : null;
}

/* Whether nav_wp_multi_mission_index may be set to `index` on a flight controller that holds
   missionCount missions (null: not known). An index above the count is put back to 1 at
   power-up and at the next load (navigation/navigation.c, navigationInit(),
   loadNonVolatileWaypointList()), so 1 is always allowed.
   Returns { allowed, missionCount }; allowed is null for an index above 1 when the count is
   not known. */
export function missionIndexCheck(index, missionCount) {
    const count = amount(missionCount);
    let allowed = false;
    if (index === 1) allowed = true;
    else if (Number.isInteger(index) && index > 1) allowed = count === null ? null : index <= count;
    return { allowed, missionCount: count };
}

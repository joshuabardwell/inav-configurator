import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
    failsafeFacts, firstWaypointTooFar, homeRings, missionIndexCheck, rthFacts, terrainLegsAboveMaxAltitude,
    waypointsAboveMaxAltitude
} from '../js/mission_nav_settings.js';

/* The settings are numbers as the flight controller sends them. The positions in the tables
   are settings.yaml's: failsafe_procedure LAND 0, DROP 1, RTH 2, NONE 3; nav_rth_alt_mode
   CURRENT 0, EXTRA 1, FIXED 2, MAX 3, AT_LEAST 4; nav_rth_climb_first OFF 0, ON 1,
   ON_FW_SPIRAL 2; nav_rth_allow_landing NEVER 0, ALWAYS 1, FS_ONLY 2. */

const NOT_A_VALUE = [undefined, null, NaN, 1.5, -2, '1', 'RTH'];

describe('failsafeFacts', () => {
    const facts = (procedure, distanceCm, nearProcedure, delay = 0) => failsafeFacts({
        failsafe_procedure: procedure,
        failsafe_min_distance: distanceCm,
        failsafe_min_distance_procedure: nearProcedure,
        failsafe_mission_delay: delay
    });

    test('each procedure, beyond the minimum distance and inside it', () => {
        const order = ['LAND', 'DROP', 'RTH', 'NONE'];
        for (let n = 0; n < 4; n++) {
            const far = facts(n, 15000, 3 - n);
            assert.equal(far.procedure, order[n]);
            assert.equal(far.nearProcedure, order[3 - n]);
            assert.equal(far.split, true);
            assert.equal(far.minDistanceCm, 15000);
        }
    });

    test('a minimum distance of 0 is off: one procedure at any distance', () => {
        const off = facts(2, 0, 1);
        assert.equal(off.split, false);
        assert.equal(off.procedure, 'RTH');
        assert.equal(off.nearProcedure, 'RTH');
        const smallest = facts(2, 1, 1);
        assert.equal(smallest.split, true);
        assert.equal(smallest.nearProcedure, 'DROP');
    });

    test('the mission delay: none, seconds, and -1 for the whole mission', () => {
        const delayOf = seconds => {
            const { missionDelay, missionDelayS } = facts(2, 0, 1, seconds);
            return [missionDelay, missionDelayS];
        };
        assert.deepEqual(delayOf(0), ['NONE', null]);
        assert.deepEqual(delayOf(1), ['SECONDS', 1]);
        assert.deepEqual(delayOf(600), ['SECONDS', 600]);
        assert.deepEqual(delayOf(-1), ['NEVER', null]);
        for (const value of NOT_A_VALUE) assert.deepEqual(delayOf(value ?? null), ['UNKNOWN', null], String(value));
    });

    test('a procedure outside the table is unknown, and does not hide the other', () => {
        assert.equal(facts(4, 15000, 1).procedure, 'UNKNOWN');
        assert.equal(facts(4, 15000, 1).nearProcedure, 'DROP');
        assert.equal(facts(2, 15000, 4).procedure, 'RTH');
        assert.equal(facts(2, 15000, 4).nearProcedure, 'UNKNOWN');
        assert.equal(facts(4, 0, 1).nearProcedure, 'UNKNOWN');
        for (const value of NOT_A_VALUE) assert.equal(facts(value, 0, 1).procedure, 'UNKNOWN', String(value));
    });

    test('an unknown minimum distance: whether there is a split, and the procedure inside it, are unknown', () => {
        for (const value of NOT_A_VALUE) {
            const out = facts(2, value, 1);
            assert.deepEqual([out.procedure, out.nearProcedure, out.split, out.minDistanceCm], ['RTH', 'UNKNOWN', null, null], String(value));
        }
    });

    test('nothing read', () => {
        const nothing = {
            procedure: 'UNKNOWN', nearProcedure: 'UNKNOWN', split: null, minDistanceCm: null,
            missionDelay: 'UNKNOWN', missionDelayS: null
        };
        assert.deepEqual(failsafeFacts({}), nothing);
        assert.deepEqual(failsafeFacts(), nothing);
    });
});

describe('rthFacts', () => {
    test('each altitude mode, and whether it uses nav_rth_altitude', () => {
        const altitude = (mode, cm) => {
            const out = rthFacts({ nav_rth_alt_mode: mode, nav_rth_altitude: cm });
            return [out.altitudeMode, out.altitudeCm, out.altitudeUsed];
        };
        assert.deepEqual(altitude(0, 5000), ['CURRENT', 5000, false]);
        assert.deepEqual(altitude(1, 5000), ['EXTRA', 5000, true]);
        assert.deepEqual(altitude(2, 5000), ['FIXED', 5000, true]);
        assert.deepEqual(altitude(3, 5000), ['MAX', 5000, true]);
        assert.deepEqual(altitude(4, 5000), ['AT_LEAST', 5000, true]);
    });

    test('an altitude of 0 is left out by MAX only', () => {
        const used = mode => rthFacts({ nav_rth_alt_mode: mode, nav_rth_altitude: 0 }).altitudeUsed;
        assert.deepEqual([0, 1, 2, 3, 4].map(used), [false, true, true, false, true]);
        assert.equal(rthFacts({ nav_rth_alt_mode: 3, nav_rth_altitude: 1 }).altitudeUsed, true);
    });

    test('an altitude mode outside the table, and an altitude not read', () => {
        for (const mode of [5, ...NOT_A_VALUE]) {
            const out = rthFacts({ nav_rth_alt_mode: mode, nav_rth_altitude: 5000 });
            assert.deepEqual([out.altitudeMode, out.altitudeUsed], ['UNKNOWN', null], String(mode));
        }
        const unread = rthFacts({ nav_rth_alt_mode: 3 });
        assert.deepEqual([unread.altitudeMode, unread.altitudeCm, unread.altitudeUsed], ['MAX', null, null]);
    });

    test('climb first', () => {
        const climb = value => rthFacts({ nav_rth_climb_first: value }).climbFirst;
        assert.deepEqual([0, 1, 2, 3].map(climb), ['OFF', 'ON', 'ON_FW_SPIRAL', 'UNKNOWN']);
    });

    test('landing, after the pilot\'s RTH and after a failsafe\'s', () => {
        const landing = value => {
            const out = rthFacts({ nav_rth_allow_landing: value });
            return [out.landing, out.landsOnRth, out.landsOnFailsafeRth];
        };
        assert.deepEqual(landing(0), ['NEVER', false, false]);
        assert.deepEqual(landing(1), ['ALWAYS', true, true]);
        assert.deepEqual(landing(2), ['FS_ONLY', false, true]);
        assert.deepEqual(landing(3), ['UNKNOWN', null, null]);
    });

    test('the altitude at Home: 0 stays', () => {
        const atHome = cm => {
            const out = rthFacts({ nav_rth_home_altitude: cm });
            return [out.homeAltitudeCm, out.changesAltitudeAtHome];
        };
        assert.deepEqual(atHome(0), [0, false]);
        assert.deepEqual(atHome(1), [1, true]);
        assert.deepEqual(atHome(null), [null, null]);
    });

    test('the minimum RTH distance: 0 is off', () => {
        const nearHome = cm => {
            const out = rthFacts({ nav_min_rth_distance: cm });
            return [out.minDistanceCm, out.minDistanceOn];
        };
        assert.deepEqual(nearHome(0), [0, false]);
        assert.deepEqual(nearHome(1), [1, true]);
        assert.deepEqual(nearHome(-1), [null, null]);
    });

    test('nothing read', () => {
        const nothing = {
            altitudeMode: 'UNKNOWN', altitudeCm: null, altitudeUsed: null, climbFirst: 'UNKNOWN',
            landing: 'UNKNOWN', landsOnRth: null, landsOnFailsafeRth: null,
            homeAltitudeCm: null, changesAltitudeAtHome: null, minDistanceCm: null, minDistanceOn: null
        };
        assert.deepEqual(rthFacts({}), nothing);
        assert.deepEqual(rthFacts(), nothing);
    });
});

describe('homeRings', () => {
    test('both distances, in metres', () => {
        assert.deepEqual(homeRings({ nav_min_rth_distance: 550, failsafe_min_distance: 15000 }), [
            { kind: 'MIN_RTH_DISTANCE', radiusM: 5.5 },
            { kind: 'FAILSAFE_MIN_DISTANCE', radiusM: 150 }
        ]);
    });

    test('no ring for a distance that is 0 or not known', () => {
        assert.deepEqual(homeRings({ nav_min_rth_distance: 0, failsafe_min_distance: 1 }),
            [{ kind: 'FAILSAFE_MIN_DISTANCE', radiusM: 0.01 }]);
        assert.deepEqual(homeRings({ nav_min_rth_distance: 500, failsafe_min_distance: 0 }),
            [{ kind: 'MIN_RTH_DISTANCE', radiusM: 5 }]);
        for (const value of NOT_A_VALUE) {
            assert.deepEqual(homeRings({ nav_min_rth_distance: value, failsafe_min_distance: value }), [], String(value));
        }
        assert.deepEqual(homeRings(), []);
    });
});

const WAYPOINT = 1, POSHOLD_UNLIM = 2, POSHOLD_TIME = 3, RTH = 4, SET_POI = 5, JUMP = 6, SET_HEAD = 7, LAND = 8;
const SEA_LEVEL = 1;                // p3 bit 0
const SEA_LEVEL_AGL_MARK = -32767;  // p3 bits 0 and 15, signed as on the wire
const HOME = { lat: 470000000, lon: 80000000 };

/* The waypoints of [{ action, alt, p3, lat, lon, flag }], numbered as WaypointCollection.update()
   numbers them: an option row has no map number. */
function mission(items) {
    let layer = 0;
    return items.map(({ action, alt = 0, p3 = 0, lat = 470010000, lon = 80000000, flag = 0 }) => {
        const attached = [RTH, JUMP, SET_HEAD].includes(action);
        const layerNumber = attached ? 'undefined' : layer++;
        return {
            getAction: () => action,
            getAlt: () => alt,
            getP3: () => p3,
            getLat: () => lat,
            getLon: () => lon,
            getEndMission: () => flag,
            isAttached: () => attached,
            getLayerNumber: () => layerNumber
        };
    });
}

describe('waypointsAboveMaxAltitude', () => {
    const CAPPED = { nav_max_altitude: 12000, nav_wp_enforce_altitude: 0 };

    test('at the limit is not above it; 1 cm more is', () => {
        const waypoints = mission([{ action: WAYPOINT, alt: 12000 }, { action: WAYPOINT, alt: 12001 }]);
        assert.deepEqual(waypointsAboveMaxAltitude(waypoints, CAPPED),
            [{ record: 2, userNumber: 2, limitCm: 12000, actualCm: 12001 }]);
    });

    test('an altitude above sea level is judged above the ground at Home', () => {
        const waypoints = mission([
            { action: WAYPOINT, alt: 57050, p3: SEA_LEVEL },
            { action: WAYPOINT, alt: 57051, p3: SEA_LEVEL },
            { action: WAYPOINT, alt: 57052, p3: SEA_LEVEL_AGL_MARK }
        ]);
        assert.deepEqual(waypointsAboveMaxAltitude(waypoints, CAPPED, { homeElevationM: 450.5 }), [
            { record: 2, userNumber: 2, limitCm: 12000, actualCm: 12001 },
            { record: 3, userNumber: 3, limitCm: 12000, actualCm: 12002 }
        ]);
    });

    test('Home at sea level is a known ground', () => {
        const waypoints = mission([{ action: WAYPOINT, alt: 12001, p3: SEA_LEVEL }]);
        assert.equal(waypointsAboveMaxAltitude(waypoints, CAPPED, { homeElevationM: 0 })[0].actualCm, 12001);
    });

    test('Home\'s ground not known: only the waypoints relative to Home are judged', () => {
        const waypoints = mission([{ action: WAYPOINT, alt: 90000, p3: SEA_LEVEL }, { action: WAYPOINT, alt: 90000 }]);
        for (const homeElevationM of [undefined, null, NaN, 'N/A']) {
            assert.deepEqual(waypointsAboveMaxAltitude(waypoints, CAPPED, { homeElevationM }).map(f => f.record), [2], String(homeElevationM));
        }
    });

    test('only the types flown to at their own altitude, with the planner\'s numbers', () => {
        const waypoints = mission([WAYPOINT, JUMP, SET_HEAD, POSHOLD_UNLIM, SET_POI, POSHOLD_TIME, LAND, RTH]
            .map(action => ({ action, alt: 20000 })));
        assert.deepEqual(waypointsAboveMaxAltitude(waypoints, CAPPED).map(f => [f.record, f.userNumber]),
            [[1, 1], [4, 2], [6, 4], [7, 5]]);
    });

    test('nothing when the limit is off, not applied in a mission, or a setting is not known', () => {
        const waypoints = mission([{ action: WAYPOINT, alt: 90000 }]);
        const count = values => waypointsAboveMaxAltitude(waypoints, values).length;
        assert.equal(count(CAPPED), 1);
        assert.equal(count({ ...CAPPED, nav_max_altitude: 0 }), 0);
        assert.equal(count({ ...CAPPED, nav_wp_enforce_altitude: 1 }), 0);
        for (const value of NOT_A_VALUE) {
            assert.equal(count({ ...CAPPED, nav_max_altitude: value }), 0, String(value));
            assert.equal(count({ ...CAPPED, nav_wp_enforce_altitude: value }), 0, String(value));
        }
        assert.equal(count(undefined), 0);
    });
});

describe('firstWaypointTooFar', () => {
    /* One 1e-7 degree of latitude is 6371000 * pi / 180 / 1e7 = 0.011119492664 m, so 100 m is
       between 8993 (99.9976 m) and 8994 (100.0087 m) of them. */
    const LIMIT = { nav_wp_max_safe_distance: 100 };
    const north = (units, more = {}) => ({ action: WAYPOINT, lat: HOME.lat + units, lon: HOME.lon, ...more });
    const check = (items, values = LIMIT, home = HOME) => firstWaypointTooFar(mission(items), values, { home });

    test('just inside the limit, and just beyond it', () => {
        assert.equal(check([north(8993)]), null);
        const { actualM, ...rest } = check([north(8994)]);
        assert.deepEqual(rest, { record: 1, userNumber: 1, limitM: 100 });
        assert.ok(Math.abs(actualM - 100.0087) < 0.0001, String(actualM));
    });

    test('only the first record counts', () => {
        assert.equal(check([north(1000), north(900000)]), null);
        assert.equal(check([north(900000), north(1000)]).record, 1);
    });

    test('the first record is measured to whatever its type', () => {
        assert.equal(check([north(9000, { action: SET_POI }), north(0)])?.userNumber, 1);
        const option = check([north(9000, { action: SET_HEAD }), north(0)]);
        assert.deepEqual([option.record, option.userNumber], [1, null]);
    });

    test('a first record that stands for Home is not too far', () => {
        assert.equal(check([{ action: SET_HEAD, lat: 0, lon: 0 }, north(900000)]), null);
        assert.equal(check([north(900000, { flag: 0x48 })]), null);
        assert.notEqual(check([north(900000, { flag: 0xA5 })]), null);
    });

    test('nothing without a Home, a record, or a limit', () => {
        const far = [north(900000)];
        for (const home of [null, undefined, { lat: 0, lon: 0 }, { lat: NaN, lon: 80000000 }]) {
            assert.equal(firstWaypointTooFar(mission(far), LIMIT, { home }), null);
        }
        assert.equal(firstWaypointTooFar(mission(far), LIMIT), null);
        assert.equal(check([]), null);
        assert.equal(check(far, { nav_wp_max_safe_distance: 0 }), null);
        assert.notEqual(check(far, { nav_wp_max_safe_distance: 1 }), null);
        for (const value of NOT_A_VALUE) assert.equal(check(far, { nav_wp_max_safe_distance: value }), null, String(value));
        assert.equal(check(far, {}), null);
    });
});

describe('missionIndexCheck', () => {
    test('up to the number of missions held', () => {
        assert.deepEqual(missionIndexCheck(3, 3), { allowed: true, missionCount: 3 });
        assert.deepEqual(missionIndexCheck(4, 3), { allowed: false, missionCount: 3 });
    });

    test('1 is allowed whatever is held', () => {
        assert.deepEqual(missionIndexCheck(1, 0), { allowed: true, missionCount: 0 });
        assert.deepEqual(missionIndexCheck(2, 0), { allowed: false, missionCount: 0 });
        assert.deepEqual(missionIndexCheck(1, null), { allowed: true, missionCount: null });
    });

    test('a count that is not known leaves any other index open', () => {
        for (const count of NOT_A_VALUE) {
            assert.deepEqual(missionIndexCheck(2, count), { allowed: null, missionCount: null }, String(count));
        }
    });

    test('not an index', () => {
        for (const index of [0, -1, 1.5, NaN, null, undefined, '2']) {
            assert.equal(missionIndexCheck(index, 9).allowed, false, String(index));
        }
    });
});

describe('terrainLegsAboveMaxAltitude', () => {
    /* Home's ground at 1000 m. Three waypoints, two legs of three samples each; the terrain
       modes are mission_terrain.js's: OFF 0, FLOOR 1, FOLLOW 2. The minimum is 60 m. */
    const HOME_M = 1000;
    const analysis = (modes, terrainM, minM = [60, 60, 60, 60, 60, 60]) => ({
        route: [{ label: 1 }, { label: 2 }, { label: 3 }],
        legs: [null, { mode: modes[0] }, { mode: modes[1] }],
        sampling: { legs: [null, { firstSample: 0, lastSample: 2 }, { firstSample: 3, lastSample: 5 }] },
        terrainM,
        minM
    });
    const FLAT = [1000, 1000, 1000, 1000, 1000, 1000];
    const LIMIT = { nav_max_altitude: 12000, nav_wp_enforce_altitude: 0 };
    const check = (a, values = LIMIT, home = HOME_M) => terrainLegsAboveMaxAltitude(a, values, { homeElevationM: home });

    test('a leg whose ground and minimum are above the limit, with that height above Home', () => {
        assert.deepEqual(check(analysis([0, 1], [1000, 1000, 1000, 1000, 1070.5, 1000])),
            [{ legIndex: 2, fromLabel: 2, toLabel: 3, limitCm: 12000, neededCm: 13050 }]);
        assert.deepEqual(check(analysis([2, 0], [1000, 1061, 1000, 1000, 1000, 1000])),
            [{ legIndex: 1, fromLabel: 1, toLabel: 2, limitCm: 12000, neededCm: 12100 }]);
    });

    test('exactly at the limit is not above it; 1 cm more is', () => {
        assert.deepEqual(check(analysis([1, 0], [1000, 1060, 1000, 1000, 1000, 1000])), []);
        assert.equal(check(analysis([1, 0], [1000, 1060.01, 1000, 1000, 1000, 1000])).length, 1);
    });

    test('the limit above the minimum is no finding, however high the leg is flown', () => {
        // flat ground at Home's height, minimum 60 m, limit 65 m: 65 m over the ground is enough
        assert.deepEqual(check(analysis([1, 2], FLAT), { nav_max_altitude: 6500, nav_wp_enforce_altitude: 0 }), []);
        assert.equal(check(analysis([1, 2], FLAT), { nav_max_altitude: 5999, nav_wp_enforce_altitude: 0 }).length, 2);
    });

    test('a leg without a terrain mode is left out', () => {
        assert.deepEqual(check(analysis([0, 0], [1000, 1200, 1000, 1000, 1200, 1000])), []);
    });

    test('a sample without ground and a leg without a minimum are passed over', () => {
        const none = -Infinity;
        assert.deepEqual(check(analysis([1, 1], [null, null, null, 1000, 1240, null])),
            [{ legIndex: 2, fromLabel: 2, toLabel: 3, limitCm: 12000, neededCm: 30000 }]);
        assert.deepEqual(check(analysis([1, 1], [1000, 1240, 1000, 1000, 1000, 1000], [none, none, none, 60, 60, 60])), []);
    });

    test('a leg flown twice is given once', () => {
        // WP 1 to WP 2, back by a JUMP, and WP 1 to WP 2 again
        const jump = {
            route: [{ label: 1 }, { label: 2 }, { label: 1 }, { label: 2 }],
            legs: [null, { mode: 1 }, { mode: 0 }, { mode: 1 }],
            sampling: { legs: [null, { firstSample: 0, lastSample: 2 }, { firstSample: 3, lastSample: 3 }, { firstSample: 4, lastSample: 6 }] },
            terrainM: [1000, 1100, 1000, 1000, 1000, 1100, 1000],
            minM: [60, 60, 60, 60, 60, 60, 60]
        };
        assert.deepEqual(check(jump), [{ legIndex: 1, fromLabel: 1, toLabel: 2, limitCm: 12000, neededCm: 16000 }]);
    });

    test('nothing when the limit is off, does not apply, or is not known, and without Home ground or an analysis', () => {
        const a = analysis([1, 0], [1000, 1200, 1000, 1000, 1000, 1000]);
        assert.equal(check(a).length, 1);
        assert.deepEqual(check(a, { nav_max_altitude: 0, nav_wp_enforce_altitude: 0 }), []);
        assert.deepEqual(check(a, { nav_max_altitude: 12000, nav_wp_enforce_altitude: 100 }), []);
        assert.deepEqual(check(a, { nav_max_altitude: 12000 }), []);
        assert.deepEqual(check(a, { nav_wp_enforce_altitude: 0 }), []);
        assert.deepEqual(check(a, LIMIT, null), []);
        assert.deepEqual(check(null), []);
    });
});

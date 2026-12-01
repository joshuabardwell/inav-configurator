import assert from 'node:assert/strict';
import { register } from 'node:module';
import { describe, test } from 'node:test';

import MWNP from '../js/mwnp.js';
import {
    altitudeAfterMoveCm, altitudeFromClearanceCm, canAddRecord, carriesSpeed, checkLatLon, deleteCheck,
    dropWithAttached, endsBelowGround, groundClearanceM, isBitSet, keepAboveGround, newWaypointFields,
    optionP1FromField, optionP2FromField, optionRowDefaults, parametersAfterTypeChange, parseTypedNumber,
    pointParameterFromText, pointParameterLabels, setBit, shownParameters, switchDatum, usesSeaLevel, writeDefaults,
    writeSpeed
} from '../js/mission_edit.js';

/* The JUMP, POI and delete rules run against the real WaypointCollection. Its imports
   are written for Vite ('./mwnp', 'ol/sphere'); Node refuses a specifier without an
   extension, so this hook retries such an import from js/ once with ".js" added. */
const retryWithJs = `
export async function resolve(specifier, context, nextResolve) {
    try {
        return await nextResolve(specifier, context);
    } catch (e) {
        const fromJs = typeof context.parentURL === 'string' && context.parentURL.includes('/js/');
        const retry = e && (e.code === 'ERR_MODULE_NOT_FOUND' || e.code === 'ERR_UNSUPPORTED_DIR_IMPORT');
        if (!fromJs || !retry || /\\.[A-Za-z0-9]+$/.test(specifier) || specifier.startsWith('node:')) throw e;
        return nextResolve(specifier + '.js', context);
    }
}`;
register('data:text/javascript,' + encodeURIComponent(retryWithJs));
const { default: Waypoint } = await import('../js/waypoint.js');
const { default: WaypointCollection } = await import('../js/waypointCollection.js');

const { WAYPOINT, POSHOLD_UNLIM, POSHOLD_TIME, RTH, SET_POI, JUMP, SET_HEAD, LAND } = MWNP.WPTYPE;

/* A mission in storage order. Each entry is [action, { alt, p1, p2, p3 }]; JUMP, SET_HEAD
   and RTH become option rows of the waypoint before them, as the planner stores them. */
function missionOf(...entries) {
    const mission = new WaypointCollection();
    entries.forEach(([action, fields = {}], number) => {
        mission.put(new Waypoint(number, action, 0, 0, fields.alt ?? 5000, fields.p1 ?? 0, fields.p2 ?? 0, fields.p3 ?? 0));
    });
    mission.update();
    return mission;
}

function waypoint(action = WAYPOINT, fields = {}) {
    return new Waypoint(0, action, 0, 0, fields.alt ?? 5000, fields.p1 ?? 0, fields.p2 ?? 0, fields.p3 ?? 0);
}

describe('isBitSet and setBit', () => {
    // The tab's own copies, as they were before they moved into the module.
    const oldIsBitSet = (bits, testBit) => ((bits & (1 << testBit)) != 0);
    const oldSetBit = (bits, bit, value) => value ? bits |= (1 << bit) : bits &= ~(1 << bit);

    test('answer as the tab always did, for every p3 bit', () => {
        for (const bits of [0, 1, 2, 0x1F, 0x2041, 0x7FFF, 0xFFFF]) {
            for (let bit = 0; bit < 16; bit++) {
                assert.equal(isBitSet(bits, bit), oldIsBitSet(bits, bit));
                assert.equal(setBit(bits, bit, true), oldSetBit(bits, bit, true));
                assert.equal(setBit(bits, bit, false), oldSetBit(bits, bit, false));
            }
        }
    });
});

describe('groundClearanceM and altitudeFromClearanceCm', () => {
    test('above sea level the clearance is over the ground at the waypoint', () => {
        assert.equal(groundClearanceM(35000, true, 300, null), 50);
        assert.equal(altitudeFromClearanceCm(50, true, 300, null), 35000);
    });

    test('relative to home the ground above home is taken off', () => {
        assert.equal(groundClearanceM(5000, false, 300, 250), 0);
        assert.equal(groundClearanceM(10000, false, 200, 250), 150);
        assert.equal(altitudeFromClearanceCm(150, false, 200, 250), 10000);
        assert.equal(altitudeFromClearanceCm(12.345, false, 200, 250), Math.round((12.345 + 200 - 250) * 100));
    });

    test('relative without home has no answer', () => {
        assert.equal(groundClearanceM(5000, false, 300, null), null);
        assert.equal(groundClearanceM(5000, false, 300, undefined), null);
        assert.equal(altitudeFromClearanceCm(50, false, 300, null), null);
    });

    test('a home elevation of 0 is known', () => {
        assert.equal(groundClearanceM(5000, false, 30, 0), 20);
        assert.equal(altitudeFromClearanceCm(20, false, 30, 0), 5000);
    });
});

describe('keepAboveGround', () => {
    const base = { defaultAltCm: 5000 };

    test('above sea level: below the ground is raised to the default over the ground', () => {
        assert.deepEqual(keepAboveGround({ ...base, altCm: 20000, absolute: true, elevationM: 300 }),
            { altCm: 35000, belowGround: true, clearanceM: 50 });
    });

    test('a refused altitude keeps the one given', () => {
        assert.deepEqual(keepAboveGround({ ...base, altCm: 20000, absolute: true, elevationM: 300, keepAltCm: 40000 }),
            { altCm: 40000, belowGround: true, clearanceM: 100 });
        assert.deepEqual(keepAboveGround({ ...base, altCm: -6000, absolute: false, elevationM: 300, homeElevationM: 250, keepAltCm: 7000 }),
            { altCm: 7000, belowGround: true, clearanceM: 20 });
    });

    test('relative: raised to the clearance on screen, else the default altitude', () => {
        assert.deepEqual(keepAboveGround({ ...base, altCm: 1000, absolute: false, elevationM: 300, homeElevationM: 250, fallbackClearanceCm: 3000 }),
            { altCm: 8000, belowGround: true, clearanceM: 30 });
        assert.deepEqual(keepAboveGround({ ...base, altCm: 1000, absolute: false, elevationM: 300, homeElevationM: 250, fallbackClearanceCm: NaN }),
            { altCm: 10000, belowGround: true, clearanceM: 50 });
        assert.equal(keepAboveGround({ ...base, altCm: 1000, absolute: false, elevationM: 300, homeElevationM: 250 }).altCm, 10000);
    });

    test('above the ground nothing changes', () => {
        assert.deepEqual(keepAboveGround({ ...base, altCm: 36000, absolute: true, elevationM: 300 }),
            { altCm: 36000, belowGround: false, clearanceM: 60 });
        assert.deepEqual(keepAboveGround({ ...base, altCm: 6000, absolute: false, elevationM: 300, homeElevationM: 250 }),
            { altCm: 6000, belowGround: false, clearanceM: 10 });
    });

    test('relative without home is not judged', () => {
        assert.deepEqual(keepAboveGround({ ...base, altCm: -90000, absolute: false, elevationM: 300, homeElevationM: null }),
            { altCm: -90000, belowGround: false, clearanceM: null });
    });

    test('an unknown elevation is not judged; the clearance is NaN, as the tab always showed', () => {
        for (const absolute of [true, false]) {
            const checked = keepAboveGround({ ...base, altCm: -90000, absolute, elevationM: 'N/A', homeElevationM: 250 });
            assert.equal(checked.altCm, -90000);
            assert.equal(checked.belowGround, false);
            assert.ok(Number.isNaN(checked.clearanceM));
        }
    });
});

describe('usesSeaLevel', () => {
    test('the first waypoint says, an empty mission keeps the saved choice', () => {
        assert.equal(usesSeaLevel([], true), true);
        assert.equal(usesSeaLevel([], false), false);
        assert.equal(usesSeaLevel([waypoint(WAYPOINT, { p3: 1 }), waypoint()], false), true);
        assert.equal(usesSeaLevel([waypoint(), waypoint(WAYPOINT, { p3: 1 })], true), false);
    });
});

describe('altitudeAfterMoveCm', () => {
    test('above sea level the height over the old ground moves to the new ground', () => {
        assert.equal(altitudeAfterMoveCm(26000, true, 20000, 300), 36000);
        assert.equal(altitudeAfterMoveCm(26000, true, 20000, 300.004), 36000);
    });

    test('relative, or with the old ground never known, the number stays', () => {
        assert.equal(altitudeAfterMoveCm(26000, false, 20000, 300), 26000);
        assert.equal(altitudeAfterMoveCm(26000, true, undefined, 300), 26000);
    });
});

describe('newWaypointFields', () => {
    const defaults = { defaultAltCm: 5000, defaultSpeedCms: 300 };

    test('without home and on a relative mission: the defaults as they are', () => {
        assert.deepEqual(newWaypointFields({ ...defaults, elevationM: 300 }),
            { altCm: 5000, p1: 300, p3: 0, check: null, seaLevel: false, noElevation: false });
    });

    test('with home known a default under the ground is raised', () => {
        const fields = newWaypointFields({ ...defaults, elevationM: 400, homeElevationM: 250, fallbackClearanceCm: NaN });
        assert.equal(fields.altCm, 5000 + 15000);
        assert.equal(fields.check.belowGround, true);
        assert.equal(fields.p3, 0);
    });

    test('the ground was not looked up (undefined): nothing is checked', () => {
        assert.equal(newWaypointFields({ ...defaults, elevationM: undefined, homeElevationM: 250 }).check, null);
    });

    test('a mission on sea level is joined at the default over the ground', () => {
        const fields = newWaypointFields({ ...defaults, elevationM: 312.4, seaLevel: true });
        assert.equal(fields.p3, 1);
        assert.equal(fields.altCm, Math.round(5000 + 312.4 * 100));
        assert.equal(fields.seaLevel, true);
        assert.equal(newWaypointFields({ ...defaults, elevationM: '312.4', seaLevel: true }).altCm, 36240);
    });

    test('on sea level without an elevation it stays relative and says so', () => {
        for (const elevationM of [undefined, 'N/A', NaN]) {
            const fields = newWaypointFields({ ...defaults, elevationM, seaLevel: true });
            assert.equal(fields.p3, 0);
            assert.equal(fields.altCm, 5000);
            assert.equal(fields.noElevation, true);
        }
    });
});

describe('canAddRecord', () => {
    test('false once the collection holds the maximum', () => {
        const mission = missionOf([WAYPOINT], [WAYPOINT]);
        mission.setMaxWaypoints(3);
        assert.equal(canAddRecord(mission), true);
        mission.setMaxWaypoints(2);
        assert.equal(canAddRecord(mission), false);
    });
});

describe('checkLatLon', () => {
    test('finite and on the earth', () => {
        assert.equal(checkLatLon(47.1, 8.5), true);
        assert.equal(checkLatLon(-90, -180), true);
        assert.equal(checkLatLon(90, 180), true);
        assert.equal(checkLatLon(90.0001, 0), false);
        assert.equal(checkLatLon(0, -180.0001), false);
        assert.equal(checkLatLon(NaN, 0), false);
        assert.equal(checkLatLon(0, Infinity), false);
        assert.equal(checkLatLon('47', 8), false);
    });
});

describe('parametersAfterTypeChange', () => {
    test('POSHOLD_TIME to WAYPOINT carries the speed into p1 (fix)', () => {
        // Before: nothing was reset, so the hold time (p1, seconds) became the speed in cm/s
        // and the speed stayed in p2.
        assert.deepEqual(parametersAfterTypeChange(POSHOLD_TIME, WAYPOINT, 30, 500), { p1: 500, p2: 0 });
    });

    test('WAYPOINT to POSHOLD_TIME carries the speed into p2, hold time 0 (fix)', () => {
        // Before: p1 = p2 = 0, so the speed was lost.
        assert.deepEqual(parametersAfterTypeChange(WAYPOINT, POSHOLD_TIME, 500, 0), { p1: 0, p2: 500 });
    });

    test('to SET_POI, POSHOLD_TIME or LAND from elsewhere: zeros, as before', () => {
        assert.deepEqual(parametersAfterTypeChange(WAYPOINT, SET_POI, 500, 7), { p1: 0, p2: 0 });
        assert.deepEqual(parametersAfterTypeChange(SET_POI, POSHOLD_TIME, 4, 7), { p1: 0, p2: 0 });
        assert.deepEqual(parametersAfterTypeChange(WAYPOINT, LAND, 500, 7), { p1: 0, p2: 0 });
        assert.deepEqual(parametersAfterTypeChange(LAND, POSHOLD_TIME, 300, 0), { p1: 0, p2: 0 });
        assert.deepEqual(parametersAfterTypeChange(POSHOLD_TIME, SET_POI, 30, 500), { p1: 0, p2: 0 });
    });

    test('other changes keep both, as before', () => {
        assert.deepEqual(parametersAfterTypeChange(LAND, WAYPOINT, 300, 0), { p1: 300, p2: 0 });
        assert.deepEqual(parametersAfterTypeChange(WAYPOINT, POSHOLD_UNLIM, 500, 7), { p1: 500, p2: 7 });
        assert.deepEqual(parametersAfterTypeChange(POSHOLD_TIME, RTH, 30, 500), { p1: 30, p2: 500 });
        assert.deepEqual(parametersAfterTypeChange(SET_POI, WAYPOINT, 0, 0), { p1: 0, p2: 0 });
    });

    test('a type kept (a second LAND refused) resets as the tab always did', () => {
        assert.deepEqual(parametersAfterTypeChange(POSHOLD_TIME, POSHOLD_TIME, 30, 500), { p1: 0, p2: 0 });
        assert.deepEqual(parametersAfterTypeChange(WAYPOINT, WAYPOINT, 500, 7), { p1: 500, p2: 7 });
    });
});

describe('pointParameterLabels and shownParameters', () => {
    // The tab's table as it was before it moved here: every type, every label.
    const before = {
        [WAYPOINT]:      ['Speed', '', 'Sea level Ref'],
        [POSHOLD_UNLIM]: ['', '', ''],
        [POSHOLD_TIME]:  ['Wait time (s)', 'Speed', 'Sea level Ref'],
        [RTH]:           ['Force land (non zero)', '', ''],
        [SET_POI]:       ['', '', ''],
        [JUMP]:          ['Target WP number', 'Number of repeat (-1: infinite)', ''],
        [SET_HEAD]:      ['Heading (deg)', '', ''],
        [LAND]:          ['Speed', '', 'Sea level Ref']
    };

    test('the labels of every type, in the order the tab walks them', () => {
        assert.deepEqual(Object.keys(pointParameterLabels), Object.keys(before));
        for (const [action, labels] of Object.entries(before)) {
            assert.deepEqual(Object.keys(pointParameterLabels[action]), ['parameter1', 'parameter2', 'parameter3'], action);
            assert.deepEqual(Object.values(pointParameterLabels[action]), labels, action);
        }
    });

    test('the sea-level switch: WAYPOINT, POSHOLD_TIME and LAND only', () => {
        assert.deepEqual(shownParameters(WAYPOINT), { p1: true, p2: false, p3: true });
        assert.deepEqual(shownParameters(POSHOLD_TIME), { p1: true, p2: true, p3: true });
        assert.deepEqual(shownParameters(LAND), { p1: true, p2: false, p3: true });
        assert.deepEqual(shownParameters(SET_POI), { p1: false, p2: false, p3: false });
        assert.deepEqual(shownParameters(POSHOLD_UNLIM), { p1: false, p2: false, p3: false });
    });

    test('option rows: JUMP has p1 and p2, SET_HEAD and RTH p1 only', () => {
        assert.deepEqual(shownParameters(JUMP), { p1: true, p2: true, p3: false });
        assert.deepEqual(shownParameters(SET_HEAD), { p1: true, p2: false, p3: false });
        assert.deepEqual(shownParameters(RTH), { p1: true, p2: false, p3: false });
    });

    test('a field is shown exactly where it has a label, and a number key works as a string key', () => {
        for (const [action, labels] of Object.entries(before)) {
            assert.deepEqual(shownParameters(Number(action)), { p1: labels[0] !== '', p2: labels[1] !== '', p3: labels[2] !== '' });
            assert.deepEqual(shownParameters(action), shownParameters(Number(action)));
        }
    });

    test('an action not in the table has no fields', () => {
        for (const action of [0, 9, 255, -1, 'toString', undefined, null]) {
            assert.equal(shownParameters(action), null, String(action));
        }
    });

    test('the table cannot be changed by a caller', () => {
        assert.ok(Object.isFrozen(pointParameterLabels));
        assert.ok(Object.values(pointParameterLabels).every(Object.isFrozen));
    });
});

describe('parseTypedNumber and pointParameterFromText', () => {
    const toFirmware = value => Math.round(value * 10);

    test('text that is no number is null, a decimal comma is a point', () => {
        for (const typed of ['abc', '', '   ', 'NaN', 'Infinity', undefined, null]) {
            assert.equal(parseTypedNumber(typed), null, String(typed));
        }
        assert.equal(parseTypedNumber(' 30,5 '), 30.5);
        assert.equal(parseTypedNumber('30,5', toFirmware), 305);
    });

    test('no number keeps the stored value', () => {
        assert.equal(pointParameterFromText(WAYPOINT, 'parameter1', 'x', 444, toFirmware), 444);
        assert.equal(pointParameterFromText(POSHOLD_TIME, 'parameter2', '', 555, toFirmware), 555);
    });

    test('speed and hold time are made positive; speed is converted, hold time not rounded', () => {
        assert.equal(pointParameterFromText(WAYPOINT, 'parameter1', '-5', 0, toFirmware), 50);
        assert.equal(pointParameterFromText(POSHOLD_TIME, 'parameter1', '-2.5', 0, null), 2.5);
        assert.equal(pointParameterFromText(POSHOLD_TIME, 'parameter2', '-5', 0, toFirmware), 50);
    });

    test('a heading keeps its sign; a p2 other than the hold speed is not made positive', () => {
        assert.equal(pointParameterFromText(SET_HEAD, 'parameter1', '-1', 0, null), -1);
        assert.equal(pointParameterFromText(WAYPOINT, 'parameter2', '-3', 0, null), -3);
    });

    test('wholeNumbers rounds a hold time and a heading, nothing else', () => {
        const whole = { wholeNumbers: true };
        assert.equal(pointParameterFromText(POSHOLD_TIME, 'parameter1', '2.5', 0, null, whole), 3);
        assert.equal(pointParameterFromText(SET_HEAD, 'parameter1', '90.4', 0, null, whole), 90);
        assert.equal(pointParameterFromText(LAND, 'parameter1', '1.5', 0, null, whole), 1.5);
    });
});

describe('switchDatum', () => {
    const request = { p3: 1, currentP3: 0, toAbsolute: true, elevationAtWP: 300, elevationAtHome: 250, clearanceCm: 4000, defaultAltCm: 5000 };

    test('nothing moves when the bit already matches', () => {
        assert.deepEqual(switchDatum({ ...request, currentP3: 1 }), { moved: false });
        assert.deepEqual(switchDatum({ ...request, currentP3: 1, elevationAtWP: 'N/A' }), { moved: false });
    });

    test('the clearance on screen is kept on the new datum', () => {
        assert.deepEqual(switchDatum(request), { moved: true, p3: 1, altCm: 34000 });
        assert.deepEqual(switchDatum({ ...request, p3: 0, currentP3: 1, toAbsolute: false }), { moved: true, p3: 0, altCm: 4000 + 5000 });
    });

    test('no clearance on screen: the default altitude stands in', () => {
        assert.equal(switchDatum({ ...request, clearanceCm: NaN }).altCm, 35000);
    });

    test('home unknown: the waypoint ground stands in for home, as before', () => {
        assert.equal(switchDatum({ ...request, p3: 0, currentP3: 1, toAbsolute: false, elevationAtHome: 'N/A' }).altCm, 4000);
    });

    test('an unknown waypoint elevation refuses the switch (fix)', () => {
        // Before: "N/A" * 100 is NaN, and NaN was stored as the altitude with the bit already flipped.
        for (const elevationAtWP of ['N/A', NaN, undefined, null, '']) {
            assert.deepEqual(switchDatum({ ...request, elevationAtWP }), { refusal: 'missionApplyNoElevation' }, String(elevationAtWP));
            assert.deepEqual(switchDatum({ ...request, p3: 0, currentP3: 1, toAbsolute: false, elevationAtWP }),
                { refusal: 'missionApplyNoElevation' });
        }
    });
});

describe('optionRowDefaults', () => {
    // 0 WAYPOINT, 1 JUMP on it, 2 WAYPOINT: user point 1 is stored at 0, user point 2 at 2.
    const mission = () => missionOf([WAYPOINT], [JUMP, { p1: 2, p2: 1 }], [WAYPOINT]);

    test('JUMP stores user point 1 in its stored form (fix)', () => {
        // Before: raw p1 = 1 was stored, which is the JUMP row itself here, while the field showed 1.
        assert.deepEqual(optionRowDefaults(mission(), JUMP, { multirotor: true, offline: false }), { p1: 0, shown: 1 });
    });

    test('RTH lands on a connected multirotor only', () => {
        assert.deepEqual(optionRowDefaults(mission(), RTH, { multirotor: true, offline: false }), { p1: 1, shown: 1 });
        assert.deepEqual(optionRowDefaults(mission(), RTH, { multirotor: true, offline: true }), { p1: 0, shown: 0 });
        assert.deepEqual(optionRowDefaults(mission(), RTH, { multirotor: false, offline: false }), { p1: 0, shown: 0 });
    });

    test('SET_HEAD starts at 0', () => {
        assert.deepEqual(optionRowDefaults(mission(), SET_HEAD, { multirotor: true }), { p1: 0, shown: 0 });
    });
});

describe('optionP1FromField', () => {
    // 0 WAYPOINT, 1 SET_POI, 2 WAYPOINT, 3 JUMP on 2 (target storage 0 = user point 1).
    const mission = () => missionOf([WAYPOINT], [SET_POI], [WAYPOINT], [JUMP, { p1: 0, p2: 1 }]);

    test('SET_HEAD: 0 up to 360 or -1; else -1 with the alert', () => {
        assert.deepEqual(optionP1FromField(mission(), SET_HEAD, '359', 0), { p1: 359 });
        assert.deepEqual(optionP1FromField(mission(), SET_HEAD, '-1', 0), { p1: -1 });
        assert.deepEqual(optionP1FromField(mission(), SET_HEAD, '359.5', 0), { p1: 359.5 });
        for (const typed of ['360', '-2', '-0.5']) {
            assert.deepEqual(optionP1FromField(mission(), SET_HEAD, typed, 90),
                { p1: -1, shown: -1, refusal: 'MissionPlannerHeadSettingsCheck' }, typed);
        }
        assert.deepEqual(optionP1FromField(mission(), SET_HEAD, '', 90), { p1: 0 }, 'an empty field is 0, as before');
    });

    test('SET_HEAD with wholeNumbers: rounded before the check', () => {
        assert.deepEqual(optionP1FromField(mission(), SET_HEAD, '90.4', 0, { wholeNumbers: true }), { p1: 90 });
        assert.equal(optionP1FromField(mission(), SET_HEAD, '359.5', 0, { wholeNumbers: true }).refusal, 'MissionPlannerHeadSettingsCheck');
    });

    test('RTH: 0 or 1; else 0 with the alert', () => {
        assert.deepEqual(optionP1FromField(mission(), RTH, '1', 0), { p1: 1 });
        assert.deepEqual(optionP1FromField(mission(), RTH, '0', 1), { p1: 0 });
        assert.deepEqual(optionP1FromField(mission(), RTH, '2', 1), { p1: 0, shown: 0, refusal: 'MissionPlannerRTHSettingsCheck' });
    });

    test('JUMP: a user point number becomes its stored form', () => {
        assert.deepEqual(optionP1FromField(mission(), JUMP, '3', 0), { p1: 2 });
        assert.deepEqual(optionP1FromField(mission(), JUMP, '1', 2), { p1: 0 });
    });

    test('JUMP out of range keeps the stored target and shows it again (fix)', () => {
        // Before: user point 1 was stored and shown, whatever the old target was.
        for (const typed of ['4', '0', '-1', '']) {
            assert.deepEqual(optionP1FromField(mission(), JUMP, typed, 2),
                { p1: 2, shown: 3, refusal: 'MissionPlannerJumpSettingsCheck' }, typed);
        }
    });

    test('JUMP to a SET_POI keeps the stored target and shows it again (fix)', () => {
        // Before: user point 1 was stored, even when that point was itself a SET_POI.
        assert.deepEqual(optionP1FromField(mission(), JUMP, '2', 2),
            { p1: 2, shown: 3, refusal: 'MissionPlannerJump3SettingsCheck' });
    });
});

describe('optionP2FromField', () => {
    test('JUMP repeat: 0 to 10 or -1; else 0 with the alert', () => {
        assert.deepEqual(optionP2FromField(JUMP, '10'), { p2: 10 });
        assert.deepEqual(optionP2FromField(JUMP, '-1'), { p2: -1 });
        assert.deepEqual(optionP2FromField(JUMP, '2.5'), { p2: 2.5 });
        for (const typed of ['11', '-2']) {
            assert.deepEqual(optionP2FromField(JUMP, typed), { p2: 0, shown: 0, refusal: 'MissionPlannerJump2SettingsCheck' });
        }
    });

    test('wholeNumbers rounds the repeat count', () => {
        assert.deepEqual(optionP2FromField(JUMP, '2.4', { wholeNumbers: true }), { p2: 2 });
        assert.equal(optionP2FromField(JUMP, '10.4', { wholeNumbers: true }).p2, 10);
    });

    test('other rows take the number as typed', () => {
        assert.deepEqual(optionP2FromField(SET_HEAD, '7'), { p2: 7 });
    });
});

describe('deleteCheck and dropWithAttached', () => {
    test('a JUMP target is refused, even by its own JUMP', () => {
        const mission = missionOf([WAYPOINT], [JUMP, { p1: 0, p2: 1 }], [WAYPOINT]);
        const check = deleteCheck(mission, mission.getWaypoint(0));
        assert.equal(check.refusal, 'MissionPlannerJumpTargetRemoval');
    });

    test('attached rows need a confirm and go with the waypoint', () => {
        const mission = missionOf([WAYPOINT], [WAYPOINT], [SET_HEAD, { p1: 90 }], [RTH], [WAYPOINT]);
        const marker = mission.getWaypoint(1);
        const check = deleteCheck(mission, marker);
        assert.equal(check.refusal, undefined);
        assert.equal(check.needsConfirm, true);
        assert.deepEqual(check.attached.map(row => row.getAction()), [SET_HEAD, RTH]);

        const seen = [];
        dropWithAttached(mission, marker, check.attached, row => seen.push([row.getAction(), row.getNumber()]));
        // Each row still has its number when it is handed over: the first drop shifts the next one down.
        assert.deepEqual(seen, [[SET_HEAD, 2], [RTH, 2]]);
        assert.deepEqual(mission.get().map(wp => [wp.getNumber(), wp.getAction()]), [[0, WAYPOINT], [1, WAYPOINT]]);
    });

    test('a plain waypoint goes without a confirm and later JUMP targets shift down', () => {
        const mission = missionOf([WAYPOINT], [WAYPOINT], [WAYPOINT], [JUMP, { p1: 2, p2: 1 }]);
        const check = deleteCheck(mission, mission.getWaypoint(1));
        assert.deepEqual({ ...check, attached: check.attached.length }, { needsConfirm: false, attached: 0 });
        dropWithAttached(mission, mission.getWaypoint(1), check.attached);
        assert.equal(mission.get().length, 3);
        assert.equal(mission.getWaypoint(2).getP1(), 1);
    });
});

describe('writing the mission defaults', () => {
    const plan = (fields = {}) => ({ switchMoved: false, toAbsolute: false, homeCm: null, terrainCm: null,
        applyAlt: false, speedChanged: false, ...fields });
    const defaults = { alt: 8000, speed: 300 };

    test('the speed goes to a WAYPOINT p1 and a POSHOLD_TIME p2 only', () => {
        assert.equal(carriesSpeed(WAYPOINT), true);
        assert.equal(carriesSpeed(POSHOLD_TIME), true);
        assert.equal(carriesSpeed(LAND), false);
        const cruise = waypoint(WAYPOINT, { p1: 1 });
        const hold = waypoint(POSHOLD_TIME, { p1: 30, p2: 1 });
        const land = waypoint(LAND, { p1: 120 });
        for (const wp of [cruise, hold, land]) writeSpeed(wp, 300);
        assert.deepEqual([cruise.getP1(), hold.getP1(), hold.getP2(), land.getP1()], [300, 30, 300, 120]);
    });

    test('a moved switch converts by the home elevation', () => {
        const wp = waypoint(WAYPOINT, { alt: 5000 });
        assert.deepEqual(writeDefaults(wp, 0, plan({ switchMoved: true, toAbsolute: true, homeCm: 20000 }), defaults),
            { datumMoved: true, belowGround: false });
        assert.deepEqual([wp.getP3(), wp.getAlt()], [1, 25000]);
        assert.deepEqual(writeDefaults(wp, 0, plan({ switchMoved: true, toAbsolute: true, homeCm: 20000 }), defaults).datumMoved, false);
        writeDefaults(wp, 0, plan({ switchMoved: true, toAbsolute: false, homeCm: 20000 }), defaults);
        assert.deepEqual([wp.getP3(), wp.getAlt()], [0, 5000]);
    });

    test('the default altitude goes over the terrain on sea level, and never onto a SET_POI', () => {
        const relative = waypoint(WAYPOINT, { alt: 1 });
        const absolute = waypoint(WAYPOINT, { alt: 1, p3: 1 });
        const poi = waypoint(SET_POI, { alt: 1 });
        const p = plan({ applyAlt: true, terrainCm: [30000, 30000.4, 30000] });
        writeDefaults(relative, 0, p, defaults);
        writeDefaults(absolute, 1, p, defaults);
        writeDefaults(poi, 2, p, defaults);
        assert.deepEqual([relative.getAlt(), absolute.getAlt(), poi.getAlt()], [8000, 38000, 1]);
    });

    test('endsBelowGround judges against the terrain, else home, else not at all', () => {
        const low = waypoint(WAYPOINT, { alt: 29000, p3: 1 });
        assert.equal(endsBelowGround(low, 0, plan({ terrainCm: [30000] })), true);
        assert.equal(endsBelowGround(low, 0, plan({ homeCm: 20000 })), false);
        assert.equal(endsBelowGround(low, 0, plan()), false);
        assert.equal(endsBelowGround(waypoint(WAYPOINT, { alt: -1 }), 0, plan({ homeCm: 20000 })), true);
        assert.equal(endsBelowGround(waypoint(SET_POI, { alt: -1 }), 0, plan({ homeCm: 20000 })), false);
        assert.equal(writeDefaults(waypoint(WAYPOINT, { alt: -1 }), 0, plan({ homeCm: 0 }), defaults).belowGround, true);
    });
});

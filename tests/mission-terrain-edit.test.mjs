import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import MWNP from '../js/mwnp.js';
import {
    MIN_AGL_HIGHEST_M, MIN_AGL_LOWEST_M, TerrainMode, hasAglMark, legMinOverrideM, terrainModeOfP3, withLegMin,
    withTerrainMode
} from '../js/mission_terrain.js';
import {
    insertedTerrainFields, minAglInRange, p3AfterTypeChange, terrainModeRefusal
} from '../js/mission_terrain_edit.js';

describe('p3AfterTypeChange', () => {
    // Sea level (bit 0), a user action bit (bit 2), terrain Follow and an 80 m minimum.
    const p3 = withLegMin(withTerrainMode(0b101, TerrainMode.FOLLOW), 80);

    test('a waypoint the aircraft flies to keeps its terrain options', () => {
        assert.equal(p3AfterTypeChange(MWNP.WPTYPE.WAYPOINT, p3), p3);
        assert.equal(p3AfterTypeChange(MWNP.WPTYPE.POSHOLD_TIME, p3), p3);
    });

    test('any other type loses them and keeps the stock bits, as the tab did inline', () => {
        for (const action of [MWNP.WPTYPE.POSHOLD_UNLIM, MWNP.WPTYPE.RTH, MWNP.WPTYPE.SET_POI, MWNP.WPTYPE.LAND]) {
            assert.equal(p3AfterTypeChange(action, p3), 0b101, String(action));
        }
    });

    // The same p3 with the AGL mark, signed (as the wire holds it) and unsigned.
    const markedForms = [['signed', p3 - 0x8000], ['unsigned', p3 + 0x8000]];

    test('between WAYPOINT and POSHOLD_TIME the AGL mark stays, p3 unchanged', () => {
        for (const [form, value] of markedForms) {
            assert.equal(p3AfterTypeChange(MWNP.WPTYPE.WAYPOINT, value), value, form);
            assert.equal(p3AfterTypeChange(MWNP.WPTYPE.POSHOLD_TIME, value), value, form);
        }
    });

    test('a LAND or POSHOLD_UNLIM keeps the AGL mark, in the form it came, and loses the terrain options', () => {
        for (const [form, value] of markedForms) {
            const shift = value - p3;     // -0x8000 signed, +0x8000 unsigned
            for (const action of [MWNP.WPTYPE.POSHOLD_UNLIM, MWNP.WPTYPE.LAND]) {
                const after = p3AfterTypeChange(action, value);
                assert.equal(after, 0b101 + shift, `${form}, ${action}`);
                assert.equal(hasAglMark(after), true, `${form}, ${action}`);
                assert.equal(terrainModeOfP3(MWNP.WPTYPE.WAYPOINT, after), TerrainMode.OFF, `${form}, ${action}`);
                assert.equal(legMinOverrideM(MWNP.WPTYPE.WAYPOINT, after), null, `${form}, ${action}`);
            }
        }
    });

    test('a marked LAND or POSHOLD_UNLIM changed back to a WAYPOINT keeps the mark', () => {
        for (const [form, value] of markedForms) {
            for (const action of [MWNP.WPTYPE.POSHOLD_UNLIM, MWNP.WPTYPE.LAND]) {
                const back = p3AfterTypeChange(MWNP.WPTYPE.WAYPOINT, p3AfterTypeChange(action, value));
                assert.equal(hasAglMark(back), true, `${form}, ${action}`);
                assert.equal(back & 0x7FFF, 0b101, `${form}, ${action}`);
            }
        }
    });

    test('any type that cannot carry the AGL mark drops it with the terrain options', () => {
        for (const [form, value] of markedForms) {
            for (const action of [MWNP.WPTYPE.RTH, MWNP.WPTYPE.SET_POI, MWNP.WPTYPE.JUMP, MWNP.WPTYPE.SET_HEAD]) {
                const after = p3AfterTypeChange(action, value);
                assert.equal(after, 0b101, `${form}, ${action}`);
                assert.equal(hasAglMark(after), false);
                // From a marked LAND (no terrain options left) the mark goes the same way.
                const fromLand = p3AfterTypeChange(action, p3AfterTypeChange(MWNP.WPTYPE.LAND, value));
                assert.equal(fromLand, 0b101, `${form}, LAND -> ${action}`);
            }
        }
    });
});

describe('minAglInRange', () => {
    test('the limits of terrain_nav_min_agl are inclusive', () => {
        assert.equal(minAglInRange(MIN_AGL_LOWEST_M), true);
        assert.equal(minAglInRange(MIN_AGL_HIGHEST_M), true);
        assert.equal(minAglInRange(77.5), true);
        assert.equal(minAglInRange(MIN_AGL_LOWEST_M - 0.01), false);
        assert.equal(minAglInRange(MIN_AGL_HIGHEST_M + 0.01), false);
    });

    test('what Number() makes of bad typing is refused', () => {
        for (const typed of ['', 'abc', '60m', ' ']) {
            const value = Number(String(typed).trim());
            assert.equal(minAglInRange(value), value >= MIN_AGL_LOWEST_M && value <= MIN_AGL_HIGHEST_M, typed);
        }
        assert.equal(minAglInRange(NaN), false);
        assert.equal(minAglInRange(Infinity), false);
        assert.equal(minAglInRange(Number('')), false, 'an empty box is 0');
    });
});

describe('terrainModeRefusal', () => {
    test('Off and Floor are never refused', () => {
        for (const mode of [TerrainMode.OFF, TerrainMode.FLOOR, 3]) {
            assert.equal(terrainModeRefusal(mode, false, false, false), null);
        }
    });

    test('Follow needs the waypoint ground from a .TER file, whatever the altitude reference', () => {
        assert.equal(terrainModeRefusal(TerrainMode.FOLLOW, false, true, true), 'missionTerrainFollowNeedsTerrain');
        assert.equal(terrainModeRefusal(TerrainMode.FOLLOW, false, false, false), 'missionTerrainFollowNeedsTerrain');
    });

    test('Follow on a relative altitude needs the home elevation', () => {
        assert.equal(terrainModeRefusal(TerrainMode.FOLLOW, true, false, false), 'missionTerrainFollowNeedsHome');
        assert.equal(terrainModeRefusal(TerrainMode.FOLLOW, true, false, 0), 'missionTerrainFollowNeedsHome');
        assert.equal(terrainModeRefusal(TerrainMode.FOLLOW, true, false, true), null);
        assert.equal(terrainModeRefusal(TerrainMode.FOLLOW, true, true, false), null);
    });
});

describe('insertedTerrainFields', () => {
    const W = MWNP.WPTYPE.WAYPOINT;
    const SEA = 1;                      // p3 bit 0: altitude above sea level
    const floor120 = (datum) => withLegMin(withTerrainMode(datum, TerrainMode.FLOOR), 120);
    const follow100 = (datum) => withLegMin(withTerrainMode(datum, TerrainMode.FOLLOW), 100);
    // A leg due north, the new point half way along it (1e-7 degrees).
    const A = { lat: 340000000, lon: -1117900000 };
    const B = { lat: 340100000, lon: -1117900000 };
    const N = { lat: 340050000, lon: -1117900000 };
    // altitudeAlongLeg ramps over the first 90 % of the leg: half way is 0.5 / 0.9 of the climb.
    const halfWay = (fromCm, toCm) => Math.round(fromCm + (toCm - fromCm) * 0.5 / 0.9);

    test('a Floor leg: the point takes its mode and minimum and sits on the leg\'s stock line', () => {
        const r = insertedTerrainFields({
            point: { ...N, p3: SEA, altCm: 145000, groundCm: 140000 },
            to: { ...B, action: W, p3: floor120(SEA), altCm: 200000, groundCm: 160000 },
            from: { ...A, p3: SEA, altCm: 100000 },
        });
        assert.equal(r.mode, TerrainMode.FLOOR);
        assert.equal(terrainModeOfP3(W, r.p3), TerrainMode.FLOOR);
        assert.equal(legMinOverrideM(W, r.p3), 120);
        assert.equal(r.p3 & 1, SEA);
        assert.equal(r.altCm, halfWay(100000, 200000));
        assert.equal(r.followAsFloor, false);
    });

    test('the point keeps its own datum and user action bits', () => {
        const ownP3 = 0b100;            // relative, user action 1
        const r = insertedTerrainFields({
            point: { ...N, p3: ownP3, altCm: 5000, groundCm: 140000 },
            to: { ...B, action: W, p3: floor120(SEA), altCm: 200000, groundCm: 160000 },
            from: { ...A, p3: 0, altCm: 50000 },     // relative: 100000 above sea level
            homeCm: 50000,
        });
        assert.equal(r.p3 & 0b111, ownP3);
        assert.equal(legMinOverrideM(W, r.p3), 120);
        assert.equal(r.altCm, halfWay(100000, 200000) - 50000, 'the line, back on the relative datum');
    });

    test('on one relative datum the line needs no home', () => {
        const r = insertedTerrainFields({
            point: { ...N, p3: 0, altCm: 5000, groundCm: null },
            to: { ...B, action: W, p3: floor120(0), altCm: 20000, groundCm: null },
            from: { ...A, p3: 0, altCm: 10000 },
        });
        assert.equal(r.altCm, halfWay(10000, 20000));
    });

    test('mixed datums without home, or a leg with no start, keep the altitude given', () => {
        const to = { ...B, action: W, p3: floor120(SEA), altCm: 200000, groundCm: 160000 };
        const mixed = insertedTerrainFields({
            point: { ...N, p3: 0, altCm: 5000, groundCm: 140000 }, to, from: { ...A, p3: SEA, altCm: 100000 },
        });
        assert.equal(mixed.altCm, 5000);
        assert.equal(mixed.mode, TerrainMode.FLOOR, 'the mode and minimum are still copied');
        const noStart = insertedTerrainFields({ point: { ...N, p3: SEA, altCm: 145000, groundCm: 140000 }, to });
        assert.equal(noStart.altCm, 145000);
        assert.equal(legMinOverrideM(W, noStart.p3), 120);
    });

    test('a Follow leg: the far end\'s held height over the point\'s own ground', () => {
        const r = insertedTerrainFields({
            point: { ...N, p3: SEA, altCm: 135000, groundCm: 130000 },
            to: { ...B, action: W, p3: follow100(SEA), altCm: 160000, groundCm: 140000 },   // holds 200 m
            from: { ...A, p3: SEA, altCm: 100000 },
        });
        assert.equal(r.mode, TerrainMode.FOLLOW);
        assert.equal(legMinOverrideM(W, r.p3), 100);
        assert.equal(r.altCm, 150000);
    });

    test('a Follow height on a relative point uses home', () => {
        const r = insertedTerrainFields({
            point: { ...N, p3: 0, altCm: 5000, groundCm: 130000 },
            to: { ...B, action: W, p3: follow100(0), altCm: 30000, groundCm: 140000 },   // 150000 ASL: holds 100 m
            homeCm: 120000,
        });
        assert.equal(r.altCm, 130000 + 10000 - 120000);
    });

    test('Follow the point may not have becomes Floor with the same minimum', () => {
        const r = insertedTerrainFields({
            point: { ...N, p3: SEA, altCm: 135000, groundCm: 130000 },
            to: { ...B, action: W, p3: follow100(SEA), altCm: 160000, groundCm: 140000 },
            from: { ...A, p3: SEA, altCm: 100000 },
            followAllowed: false,
        });
        assert.equal(r.mode, TerrainMode.FLOOR);
        assert.equal(terrainModeOfP3(W, r.p3), TerrainMode.FLOOR);
        assert.equal(legMinOverrideM(W, r.p3), 100);
        assert.equal(r.followAsFloor, true);
        assert.equal(r.altCm, halfWay(100000, 160000), 'and the Floor altitude, the stock line');
    });

    test('Follow with a ground unknown keeps the altitude given', () => {
        const r = insertedTerrainFields({
            point: { ...N, p3: SEA, altCm: 135000, groundCm: null },
            to: { ...B, action: W, p3: follow100(SEA), altCm: 160000, groundCm: 140000 },
        });
        assert.equal(r.altCm, 135000);
        assert.equal(r.mode, TerrainMode.FOLLOW);
    });

    test('a leg minimum left on the global setting is copied as such', () => {
        const r = insertedTerrainFields({
            point: { ...N, p3: SEA, altCm: 145000, groundCm: 140000 },
            to: { ...B, action: W, p3: withTerrainMode(SEA, TerrainMode.FLOOR), altCm: 200000, groundCm: 160000 },
        });
        assert.equal(r.mode, TerrainMode.FLOOR);
        assert.equal(legMinOverrideM(W, r.p3), null);
    });

    test('a stock leg, a far end without terrain options or no far end leave the point as it came', () => {
        const point = { ...N, p3: SEA, altCm: 145000, groundCm: 140000 };
        const from = { ...A, p3: SEA, altCm: 100000 };
        const expected = { p3: SEA, altCm: 145000, mode: TerrainMode.OFF, followAsFloor: false };
        assert.deepEqual(insertedTerrainFields({ point, from,
            to: { ...B, action: W, p3: SEA, altCm: 200000, groundCm: 160000 } }), expected);
        assert.deepEqual(insertedTerrainFields({ point, from,
            to: { ...B, action: MWNP.WPTYPE.LAND, p3: floor120(SEA), altCm: 200000, groundCm: 160000 } }), expected);
        assert.deepEqual(insertedTerrainFields({ point, from, to: null }), expected);
    });

    // SEA with the AGL mark, signed and unsigned.
    const markedSea = [['signed', SEA - 0x8000], ['unsigned', SEA + 0x8000]];

    test('the point keeps its own AGL mark on a terrain leg, in the form it came', () => {
        for (const [form, ownP3] of markedSea) {
            const r = insertedTerrainFields({
                point: { ...N, p3: ownP3, altCm: 145000, groundCm: 140000 },
                to: { ...B, action: W, p3: floor120(SEA), altCm: 200000, groundCm: 160000 },
                from: { ...A, p3: SEA, altCm: 100000 },
            });
            assert.equal(hasAglMark(r.p3), true, form);
            assert.equal(r.p3, floor120(SEA) + (ownP3 - SEA), `${form}: the leg's options under the point's own mark`);
            assert.equal(legMinOverrideM(W, r.p3), 120, form);
            assert.equal(terrainModeOfP3(W, r.p3), TerrainMode.FLOOR, form);
        }
    });

    test('the far end\'s AGL mark is never copied', () => {
        for (const [form, markedEnd] of markedSea) {
            const r = insertedTerrainFields({
                point: { ...N, p3: SEA, altCm: 145000, groundCm: 140000 },
                to: { ...B, action: W, p3: floor120(markedEnd), altCm: 200000, groundCm: 160000 },
                from: { ...A, p3: SEA, altCm: 100000 },
            });
            assert.equal(hasAglMark(r.p3), false, form);
            assert.equal(r.p3, floor120(SEA), form);
        }
    });

    test('a stock leg leaves a marked point\'s p3 exactly as it came', () => {
        for (const [form, ownP3] of markedSea) {
            const r = insertedTerrainFields({
                point: { ...N, p3: ownP3, altCm: 145000, groundCm: 140000 },
                to: { ...B, action: W, p3: SEA - 0x8000, altCm: 200000, groundCm: 160000 },
                from: { ...A, p3: SEA, altCm: 100000 },
            });
            assert.equal(r.p3, ownP3, form);
        }
    });
});

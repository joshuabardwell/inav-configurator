import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { altitudeOnDatumCm, landingApproachOnDatum } from '../js/mission_datum.js';

describe('altitudeOnDatumCm', () => {
    test('above sea level: the clearance over the waypoint ground', () => {
        assert.equal(altitudeOnDatumCm(true, 5000, 1234.5, 1000), 128450);
        assert.equal(altitudeOnDatumCm(1, 5000, 1234.5, 'N/A'), 128450);
    });

    test('relative to home: the clearance plus the ground above home', () => {
        assert.equal(altitudeOnDatumCm(false, 5000, 1234.5, 1000), 5000 + 23450);
        assert.equal(altitudeOnDatumCm(false, 5000, 900, 1000), 5000 - 10000);
        assert.equal(altitudeOnDatumCm(false, 5000, 900, '1000'), 5000 - 10000);
    });

    test('an unknown home elevation is replaced by the waypoint ground', () => {
        assert.equal(altitudeOnDatumCm(false, 5000, 1234.5, 'N/A'), 5000);
        assert.equal(altitudeOnDatumCm(false, 5000, 1234.5, NaN), 5000);
        assert.equal(altitudeOnDatumCm(false, 5000, 1234.5, undefined), 5000);
    });

    test('as the tab always did, only what isNaN calls no number falls back: an empty home reads as 0', () => {
        assert.equal(altitudeOnDatumCm(false, 5000, 1234.5, ''), 5000 + 123450);
        assert.equal(altitudeOnDatumCm(false, 5000, 1234.5, null), 5000 + 123450);
    });
});

describe('landingApproachOnDatum', () => {
    const approach = (isSeaLevelRef, elevation = 0) => ({ approachAltAsl: 6000, landAltAsl: 500, isSeaLevelRef, elevation });

    test('relative to above sea level adds the landing ground', () => {
        assert.deepEqual(landingApproachOnDatum(approach(0, 99999), true, 250),
            { approachAltAsl: 31000, landAltAsl: 25500, elevation: 25000, isSeaLevelRef: 1 });
    });

    test('above sea level again: measured afresh over the new ground', () => {
        assert.deepEqual(landingApproachOnDatum(approach(1, 20000), true, 250),
            { approachAltAsl: 11000, landAltAsl: 5500, elevation: 25000, isSeaLevelRef: 1 });
    });

    test('above sea level to relative takes the landing ground off', () => {
        assert.deepEqual(landingApproachOnDatum({ approachAltAsl: 31000, landAltAsl: 25500, isSeaLevelRef: 1, elevation: 20000 }, false, 250),
            { approachAltAsl: 6000, landAltAsl: 500, elevation: 25000, isSeaLevelRef: 0 });
    });

    test('a round trip over the same ground restores the heights exactly', () => {
        const there = landingApproachOnDatum(approach(0), true, 312.4);
        const back = landingApproachOnDatum(there, false, 312.4);
        assert.equal(back.approachAltAsl, 6000);
        assert.equal(back.landAltAsl, 500);
        assert.equal(back.isSeaLevelRef, 0);
    });

    test('the altitudes are whole centimetres for any ground; the ground is kept as given', () => {
        // 312.4 * 100 is 31239.999999999996 in floating point
        const there = landingApproachOnDatum(approach(0), true, 312.4);
        assert.deepEqual(there, { approachAltAsl: 37240, landAltAsl: 31740, elevation: 312.4 * 100, isSeaLevelRef: 1 });
        for (const ground of [1341.5550433742055, 1341.9, 1477]) {
            for (const toAbsolute of [true, false]) {
                for (const start of [approach(0), approach(1, 134190), approach(1, 134155.50433742055)]) {
                    const c = landingApproachOnDatum(start, toAbsolute, ground);
                    assert.ok(Number.isInteger(c.approachAltAsl) && Number.isInteger(c.landAltAsl), JSON.stringify({ ground, toAbsolute, start, c }));
                }
            }
        }
        assert.equal(landingApproachOnDatum(approach(0), true, 1341.5550433742055).approachAltAsl, Math.round(6000 + 134155.50433742055));
    });
});

describe('altitudeOnDatumCm gives whole centimetres', () => {
    test('the 0.1 m ground that gave 18509.999999999993: home 1341.9 m, ground 1477 m, clearance 50 m', () => {
        // 5000 + 100 * (1477 - 1341.9) is 18509.999999999993 in floating point
        assert.equal(5000 + 100 * (1477 - 1341.9), 18509.999999999993);
        assert.equal(altitudeOnDatumCm(false, 5000, 1477, 1341.9), 18510);
        // to sea level with the clearance the tab shows for 50 m over home 1341.9 m, ground 1457.1 m:
        // 139190.00000000003 before
        const shownClearanceCm = 100 * (5000 / 100 + (1341.9 - 1457.1));
        assert.equal(shownClearanceCm + 1457.1 * 100, 139190.00000000003);
        assert.equal(altitudeOnDatumCm(true, shownClearanceCm, 1457.1, 1341.9), 139190);
    });

    test('a ground that is not a multiple of 0.1 m is rounded to the nearest centimetre', () => {
        const ground = 1341.5550433742055;
        assert.equal(altitudeOnDatumCm(true, 5000, ground, 'N/A'), 139156);
        assert.equal(altitudeOnDatumCm(false, 5000, ground, 1300.2), Math.round(5000 + 100 * (ground - 1300.2)));
        assert.equal(altitudeOnDatumCm(false, 5000, 1300.2, ground), Math.round(5000 + 100 * (1300.2 - ground)));
        for (const clearance of [0, 5000, 4999.5, 12345.678, -250.25]) {
            for (const home of [ground, 1341.9, 0, 'N/A', 2000.0001]) {
                for (const toAbsolute of [true, false]) {
                    const alt = altitudeOnDatumCm(toAbsolute, clearance, ground, home);
                    assert.ok(Number.isInteger(alt), JSON.stringify({ toAbsolute, clearance, home, alt }));
                }
            }
        }
    });
});

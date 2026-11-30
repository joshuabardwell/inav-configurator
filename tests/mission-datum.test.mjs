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

    test('a round trip over the same ground restores the heights, to the float error: nothing is rounded', () => {
        const there = landingApproachOnDatum(approach(0), true, 312.4);
        const back = landingApproachOnDatum(there, false, 312.4);
        assert.equal(back.approachAltAsl, 6000 - 0 + 312.4 * 100 - 312.4 * 100);
        assert.ok(Math.abs(back.approachAltAsl - 6000) < 1e-6);
        assert.ok(Math.abs(back.landAltAsl - 500) < 1e-6);
        assert.equal(back.isSeaLevelRef, 0);
    });
});

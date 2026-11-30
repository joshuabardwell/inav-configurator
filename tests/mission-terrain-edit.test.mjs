import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import MWNP from '../js/mwnp.js';
import { MIN_AGL_HIGHEST_M, MIN_AGL_LOWEST_M, TerrainMode, withLegMin, withTerrainMode } from '../js/mission_terrain.js';
import { minAglInRange, p3AfterTypeChange, terrainModeRefusal } from '../js/mission_terrain_edit.js';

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

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FirmwareDefaults } from '../js/mission_sim.js';
import { MIN_AGL_DEFAULT_M } from '../js/mission_terrain.js';
import { TurnMode } from '../js/mission_turn.js';
import {
    DEFAULT_SPEED_MS, TERRAIN_ANALYSIS_SETTINGS, analysisSettings, defaultMinAgl, defaultMinAglChange,
    terrainSettingsFromFc
} from '../js/mission_terrain_settings.js';

/* What the fork answers with every setting changed from its default. */
const FORK = {
    nav_fw_bank_angle: 40,
    max_angle_inclination_rll: 350,
    nav_wp_radius: 1500,
    fw_reference_airspeed: 1850,
    terrain_nav_min_agl: 8000,
    terrain_nav_lookahead: 400,
    nav_fw_auto_climb_rate: 650,
    nav_fw_alt_control_response: 60,
    nav_fw_wp_turn_mode: 'COORD_FLYOVER',
    nav_fw_wp_tracking_accuracy: 2,
    nav_fw_wp_tracking_max_angle: 45,
    nav_fw_wp_turn_max_lead_time: 4000
};

describe('terrainSettingsFromFc', () => {
    test('the twelve settings, in the order the tab asks for them', () => {
        assert.deepEqual(Object.keys(FORK), [...TERRAIN_ANALYSIS_SETTINGS]);
    });

    test('every setting the fork gives, in the units the analysis takes', () => {
        assert.deepEqual(terrainSettingsFromFc(FORK, 24), {
            bankAngleDeg: 40,
            bankCeilingDeg: 35,
            wpRadiusCm: 1500,
            speedMs: 19,
            minAglM: 80,
            params: { lookaheadM: 400, climbRateMs: 6.5, altResponse: 0.6, cacheBlocks: 24 },
            turn: { turnMode: TurnMode.COORD_FLYOVER, tracking: true, trackMaxAngleDeg: 45, maxLeadMs: 4000 }
        });
    });

    test('stock firmware: the terrain settings and the cache size are missing', () => {
        const stock = { ...FORK, terrain_nav_min_agl: null, terrain_nav_lookahead: null };
        const out = terrainSettingsFromFc(stock, null);
        assert.equal('minAglM' in out, false);
        assert.equal('lookaheadM' in out.params, false);
        assert.equal('cacheBlocks' in out.params, false);
        assert.equal(out.params.climbRateMs, 6.5);
    });

    test('nothing answered gives nothing', () => {
        assert.deepEqual(terrainSettingsFromFc({}), { params: {}, turn: {} });
        assert.deepEqual(terrainSettingsFromFc(), { params: {}, turn: {} });
    });

    test('a zero keeps the default, except for the bank, the radius, the lookahead and tracking', () => {
        const zeros = Object.fromEntries(TERRAIN_ANALYSIS_SETTINGS.map(name => [name, 0]));
        zeros.nav_fw_wp_turn_mode = 'NOT_A_MODE';
        assert.deepEqual(terrainSettingsFromFc(zeros, 0), {
            bankAngleDeg: 0,
            wpRadiusCm: 0,
            params: { lookaheadM: 0 },
            turn: { tracking: false }
        });
    });

    test('values given as text are read as whole numbers, as the tab reads them', () => {
        const out = terrainSettingsFromFc({ nav_fw_bank_angle: '32', fw_reference_airspeed: '1549.9', nav_wp_radius: 'x' });
        assert.equal(out.bankAngleDeg, 32);
        assert.equal(out.speedMs, 15);
        assert.equal('wpRadiusCm' in out, false);
    });

    test('the turn mode is matched by name in any case', () => {
        assert.equal(terrainSettingsFromFc({ nav_fw_wp_turn_mode: 'coord_flyinto' }).turn.turnMode, TurnMode.COORD_FLYINTO);
        assert.equal(terrainSettingsFromFc({ nav_fw_wp_turn_mode: 'DIRECT' }).turn.turnMode, TurnMode.DIRECT);
    });
});

describe('analysisSettings', () => {
    test('defaults when no flight controller answered', () => {
        assert.deepEqual(analysisSettings(), {
            speedMs: DEFAULT_SPEED_MS,
            turnSettings: { bankDeg: FirmwareDefaults.bankAngleDeg, wpRadiusM: FirmwareDefaults.waypointRadiusCm / 100 },
            globalMinM: MIN_AGL_DEFAULT_M,
            params: { speedMs: DEFAULT_SPEED_MS }
        });
    });

    test('the fork\'s settings: the ceiling binds the bank', () => {
        const fc = terrainSettingsFromFc(FORK, 24);
        assert.deepEqual(analysisSettings(fc, 80), {
            speedMs: 19,
            turnSettings: { turnMode: TurnMode.COORD_FLYOVER, tracking: true, trackMaxAngleDeg: 45, maxLeadMs: 4000, bankDeg: 35, wpRadiusM: 15 },
            globalMinM: 80,
            params: { lookaheadM: 400, climbRateMs: 6.5, altResponse: 0.6, cacheBlocks: 24, speedMs: 19 }
        });
    });

    test('a ceiling above the bank asked for, or none, leaves the bank', () => {
        assert.equal(analysisSettings({ bankAngleDeg: 30, bankCeilingDeg: 45 }).turnSettings.bankDeg, 30);
        assert.equal(analysisSettings({ bankAngleDeg: 30, bankCeilingDeg: 0 }).turnSettings.bankDeg, 30);
    });

    test('does not change what it is given', () => {
        const fc = terrainSettingsFromFc(FORK, 24);
        const copy = structuredClone(fc);
        analysisSettings(fc, 80);
        assert.deepEqual(fc, copy);
    });
});

describe('defaultMinAgl', () => {
    test('the flight controller\'s value wins', () => {
        assert.deepEqual(defaultMinAgl({ fcMinM: 80, storedM: 100 }), { globalMinM: 80, minFromFc: true });
    });

    test('else the stored copy when in range', () => {
        assert.deepEqual(defaultMinAgl({ storedM: 100 }), { globalMinM: 100, minFromFc: false });
        assert.deepEqual(defaultMinAgl({ fcMinM: 0, storedM: 100 }), { globalMinM: 100, minFromFc: false });
    });

    test('else 60 m', () => {
        assert.deepEqual(defaultMinAgl(), { globalMinM: MIN_AGL_DEFAULT_M, minFromFc: false });
        assert.deepEqual(defaultMinAgl({ storedM: 30 }), { globalMinM: MIN_AGL_DEFAULT_M, minFromFc: false });
        assert.deepEqual(defaultMinAgl({ storedM: NaN }), { globalMinM: MIN_AGL_DEFAULT_M, minFromFc: false });
    });
});

describe('defaultMinAglChange', () => {
    test('out of range is refused', () => {
        assert.deepEqual(defaultMinAglChange({ typed: 49, currentM: 60 }), { refused: true });
        assert.deepEqual(defaultMinAglChange({ typed: 121, currentM: 60 }), { refused: true });
        assert.deepEqual(defaultMinAglChange({ typed: NaN, currentM: 60 }), { refused: true });
    });

    test('rounded to whole metres', () => {
        assert.deepEqual(defaultMinAglChange({ typed: 75.4, currentM: 60 }), { refused: false, metres: 75, changed: true, writeToFc: false });
    });

    test('written to the flight controller only when changed, supplied by it, and connected', () => {
        assert.equal(defaultMinAglChange({ typed: 75, currentM: 60, minFromFc: true, connected: true }).writeToFc, true);
        assert.equal(defaultMinAglChange({ typed: 60, currentM: 60, minFromFc: true, connected: true }).writeToFc, false);
        assert.equal(defaultMinAglChange({ typed: 75, currentM: 60, minFromFc: false, connected: true }).writeToFc, false);
        assert.equal(defaultMinAglChange({ typed: 75, currentM: 60, minFromFc: true, connected: false }).writeToFc, false);
    });
});

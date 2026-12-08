import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { TerrainDefaults, TerrainMode, analyseClearance, sampleLegs, withLegMin, withTerrainMode } from '../js/mission_terrain.js';
import { TurnMode, routeTurnSweeps, turnGround } from '../js/mission_turn.js';
import {
    TERRAIN_CHECK_TOLERANCE_M,
    altitudeIsSeaLevel,
    analyseTerrainRoute,
    TerrainCheckMessage,
    sortTerrainCheck,
    terrainCheckPoints,
    terrainCheckProblems,
    terrainCheckStop,
    terrainLegsOf,
    terrainRoute,
    turnGroundOfRoute
} from '../js/mission_terrain_route.js';

/* A dog-leg over a ridge near Sedona: home, two Floor/Follow legs, a stock leg home. */
const SEA = 1;
const floor = p3 => withTerrainMode(withLegMin(p3, 100), TerrainMode.FLOOR);
const follow = p3 => withTerrainMode(p3, TerrainMode.FOLLOW);
const flown = [
    { lat: 34.85, lon: -111.788, alt: 160000, p3: SEA, action: 1, number: 0, label: 1 },
    { lat: 34.8636, lon: -111.788, alt: 165000, p3: floor(SEA), action: 1, number: 1, label: 2 },
    { lat: 34.8837, lon: -111.7962, alt: 170000, p3: follow(SEA), action: 1, number: 2, label: 3 },
    { lat: 34.86, lon: -111.77, alt: 30000, p3: 0, action: 1, number: 3, label: 4 },
];
const ground = (lat, lon) => (lat > 34.88 ? null : 1300 + 300 * Math.sin(lat * 900) * Math.cos(lon * 700));

function lookup() {
    const calls = [];
    const getElevations = (points, ...rest) => {
        calls.push({ count: points.length, rest });
        return Promise.resolve(points.map(p => ({ elevation: ground(p.lat, p.lon), source: 'TER' })));
    };
    return { calls, getElevations };
}

describe('terrainRoute', () => {
    test('P3 bit 0 marks a sea-level altitude', () => {
        assert.equal(altitudeIsSeaLevel(1), true);
        assert.equal(altitudeIsSeaLevel(floor(1)), true);
        assert.equal(altitudeIsSeaLevel(follow(0)), false);
        assert.equal(altitudeIsSeaLevel('3'), true);
    });

    test('altitudes above sea level in metres; relative ones from home', () => {
        const route = terrainRoute(flown, 1250);
        assert.deepEqual(route.map(wp => wp.altAmslM), [1600, 1650, 1700, 300 + 1250]);
        assert.deepEqual(route[2], { lat: 34.8837, lon: -111.7962, altAmslM: 1700, action: 1, p3: follow(SEA), number: 2, label: 3 });
    });

    test('a relative altitude without a home elevation is null', () => {
        assert.deepEqual(terrainRoute(flown, null).map(wp => wp.altAmslM), [1600, 1650, 1700, null]);
    });

    test('numbers given as text become numbers; action, number and label pass through', () => {
        const [wp] = terrainRoute([{ lat: '34.5', lon: '-111.5', alt: '12345', p3: '1', action: 8, number: 'n', label: 'L' }], null);
        assert.deepEqual(wp, { lat: 34.5, lon: -111.5, altAmslM: 123.45, action: 8, p3: 1, number: 'n', label: 'L' });
    });
});

describe('turnGroundOfRoute', () => {
    test('asks only the terrain folder about each turn and keeps its highest ground', async () => {
        const route = terrainRoute(flown, 1250);
        const settings = { turnMode: TurnMode.COORD_FLYBY, bankDeg: 45, wpRadiusM: 10 };
        const { calls, getElevations } = lookup();
        const result = await turnGroundOfRoute(route, 30, settings, getElevations);

        const turns = routeTurnSweeps(route, 30, settings);
        const expected = turnGround(turns, turns.map(turn => turn && turn.positions.map(p => ground(p.lat, p.lon))));
        assert.deepEqual(result, expected);
        assert.equal(calls.length, turns.filter(Boolean).length);
        assert.ok(calls.every(call => call.rest.length === 1 && call.rest[0].online === false));
    });
});

describe('analyseTerrainRoute', () => {
    const turnSettings = { turnMode: TurnMode.COORD_FLYOVER, bankDeg: 35, wpRadiusM: 15 };
    const params = { ...TerrainDefaults, speedMs: 30 };
    const summariseSources = results => ({ n: results.length, missing: results.filter(r => r.elevation === null).length });

    test('the analysis object as the tab assembled it', async () => {
        const route = terrainRoute(flown, 1250);
        const { calls, getElevations } = lookup();
        const analysis = await analyseTerrainRoute(route, { getElevations, summariseSources, speedMs: 30, turnSettings, globalMinM: 60, params });

        const sampling = sampleLegs(route);
        const terrainM = sampling.samples.map(s => ground(s.lat, s.lon));
        const turns = turnGround(routeTurnSweeps(route, 30, turnSettings),
            routeTurnSweeps(route, 30, turnSettings).map(turn => turn && turn.positions.map(p => ground(p.lat, p.lon))));
        const expected = {
            ...analyseClearance({ route, sampling, terrainM, globalMinM: 60, params, turns }),
            route, sampling, terrainM, sources: summariseSources(terrainM.map(elevation => ({ elevation })))
        };
        assert.deepEqual(analysis, expected);
        assert.equal(analysis.route, route);
        assert.ok(analysis.terrainM.includes(null), 'the route crosses ground without data');
        assert.deepEqual(calls[0], { count: sampling.samples.length, rest: [] }, 'the samples are looked up with the default sources');
    });

    test('settings given as functions are read when the original read them: after the lookups', async () => {
        const route = terrainRoute(flown, 1250);
        const order = [];
        const getElevations = (points, options) => {
            order.push(options ? 'turn lookup' : 'sample lookup');
            return Promise.resolve(points.map(() => ({ elevation: 1000 })));
        };
        await analyseTerrainRoute(route, {
            getElevations, summariseSources: () => order.push('sources'),
            speedMs: () => { order.push('speed'); return 30; },
            turnSettings: () => { order.push('turn settings'); return turnSettings; },
            globalMinM: () => { order.push('minimum'); return 60; },
            params: () => { order.push('params'); return params; },
        });
        const first = name => order.indexOf(name);
        assert.ok(first('sample lookup') < first('speed'));
        assert.ok(first('speed') < first('turn settings'));
        assert.ok(first('turn settings') < first('turn lookup'));
        assert.ok(order.lastIndexOf('turn lookup') < first('minimum'));
        assert.ok(first('minimum') < first('params'));
        assert.ok(first('params') < first('sources'));
    });

    test('a failing lookup rejects', async () => {
        const route = terrainRoute(flown, 1250);
        await assert.rejects(analyseTerrainRoute(route, { getElevations: () => Promise.reject(new Error('offline')),
            summariseSources, speedMs: 30, turnSettings, globalMinM: 60, params }), /offline/);
    });
});

describe('the terrain check after a send', () => {
    // Route labels 1-5; leg i flies from route[i - 1] to route[i].
    const analysis = {
        route: [1, 2, 3, 4, 5].map(label => ({ label, lat: 34 + label / 100, lon: -111 - label / 100 })),
        sampling: { legs: [null, { lastSample: 4 }, { lastSample: 9 }, { lastSample: 14 }, { lastSample: 19 }] },
        terrainM: Array.from({ length: 20 }, (_, k) => (k === 14 ? null : 1000 + k)),
        legs: [null, { index: 1, mode: TerrainMode.FLOOR }, { index: 2, mode: TerrainMode.OFF },
            { index: 3, mode: TerrainMode.FOLLOW }, { index: 4, mode: TerrainMode.FLOOR }],
    };

    test('terrain legs are the Floor and Follow ones', () => {
        assert.deepEqual(terrainLegsOf(analysis).map(leg => leg.index), [1, 3, 4]);
    });

    test('both ends of each terrain leg, each waypoint once, with the planner ground there', () => {
        assert.deepEqual(terrainCheckPoints(analysis), [
            { label: 1, lat: 34.01, lon: -111.01, plannerM: 1000 },     // the start is sample 0
            { label: 2, lat: 34.02, lon: -111.02, plannerM: 1004 },
            { label: 3, lat: 34.03, lon: -111.03, plannerM: 1009 },
            { label: 4, lat: 34.04, lon: -111.04, plannerM: null },
            { label: 5, lat: 34.05, lon: -111.05, plannerM: 1019 },
        ]);
        assert.deepEqual(terrainCheckPoints(analysis, [analysis.legs[4]]).map(p => p.label), [4, 5]);
    });

    test('waypoints are told apart by label', () => {
        const twice = { ...analysis, route: analysis.route.map(p => ({ ...p, label: p.label === 3 ? 2 : p.label })) };
        assert.deepEqual(terrainCheckPoints(twice).map(p => p.label), [1, 2, 4, 5]);
    });

    test('sorting the answer: no ground, other ground, or the same within the tolerance', () => {
        const wanted = [
            { label: 'A', plannerM: 1000 }, { label: 'B', plannerM: 1000 }, { label: 'C', plannerM: 1000 },
            { label: 'D', plannerM: 1000 }, { label: 'E', plannerM: null }, { label: 'F', plannerM: 1000 },
        ];
        const heights = [null, 1000 + TERRAIN_CHECK_TOLERANCE_M, 1000 - TERRAIN_CHECK_TOLERANCE_M - 0.1, 1006, 4321];
        assert.deepEqual(sortTerrainCheck(wanted, { heights }),
            { missing: ['A'], differing: ['C', 'D'], checked: 3 }, 'F has no height at all: compared as unknown, counted as checked');
    });

    test('no answer from the flight controller: every point is missing', () => {
        assert.deepEqual(sortTerrainCheck([{ label: 1, plannerM: 3 }, { label: 2, plannerM: null }], null),
            { missing: [1, 2], differing: [], checked: 0 });
    });
});

describe('terrainCheckStop and terrainCheckProblems', () => {
    const ok = { enabled: true, ioFailure: false, armed: false };
    test('the status is tested in the order the planner tests it', () => {
        assert.equal(terrainCheckStop(null), 'STOCK');
        assert.equal(terrainCheckStop({ enabled: false, ioFailure: true, armed: true }), 'DISABLED');
        assert.equal(terrainCheckStop({ enabled: true, ioFailure: true, armed: true }), 'CARD_FAILURE');
        assert.equal(terrainCheckStop({ ...ok, armed: true }), 'ARMED');
        assert.equal(terrainCheckStop(ok), null);
    });
    test('a stop is the only problem', () => {
        assert.deepEqual(terrainCheckProblems('ARMED', { missing: ['2'], differing: [], checked: 0 }), [{ code: 'ARMED' }]);
    });
    test('missing before differing; none when all agree', () => {
        assert.deepEqual(terrainCheckProblems(null, { missing: [2], differing: [3, 4], checked: 1 }),
            [{ code: 'MISSING', labels: [2] }, { code: 'DIFFERING', labels: [3, 4] }]);
        assert.deepEqual(terrainCheckProblems(null, { missing: [], differing: [], checked: 3 }), []);
    });
    test('every code has a message key in the locale', async () => {
        const fs = await import('node:fs');
        const messages = JSON.parse(fs.readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        for (const key of Object.values(TerrainCheckMessage)) assert.ok(messages[key], key);
    });
});

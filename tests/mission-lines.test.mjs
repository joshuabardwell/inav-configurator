import assert from 'node:assert/strict';
import { register } from 'node:module';
import { describe, test } from 'node:test';

import MWNP from '../js/mwnp.js';
import { MapItemKind, missionMapItems, missionMapLines } from '../js/mission_lines.js';

/* The missions are built with the real Waypoint and WaypointCollection. Their imports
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

const { WAYPOINT, POSHOLD_TIME, RTH, SET_POI, JUMP, SET_HEAD, LAND } = MWNP.WPTYPE;
const OPTION_ROWS = [JUMP, SET_HEAD, RTH];

const LAT0 = 345000000;
const LON0 = -1118000000;

/* Where storage number n sits: map items get a position of their own, option rows
   (JUMP, SET_HEAD, RTH) keep 0/0 as the planner stores them. */
const latOf = n => LAT0 + n * 1000;
const lonOf = n => LON0 + n * 2000;
const end = n => ({ number: n, lat: latOf(n), lon: lonOf(n) });

/* A mission in storage order. Each entry is [action, { p1, p2, flag }]. With
   keepFlags the end-of-mission flags are taken as given (a multi-mission, as the
   tab loads one with update(false, ...)); otherwise update() sets the last item's. */
function missionOf(entries, keepFlags = false) {
    const mission = new WaypointCollection();
    entries.forEach(([action, fields = {}], number) => {
        const geo = !OPTION_ROWS.includes(action);
        mission.put(new Waypoint(number, action, geo ? latOf(number) : 0, geo ? lonOf(number) : 0, 5000,
            fields.p1 ?? 0, fields.p2 ?? 0, 0, fields.flag ?? 0, true, false, '', fields.missionIdx ?? 0));
    });
    mission.update(!keepFlags);
    return mission;
}

const BLUE = '#1497f1';
const ORANGE = '#ffb725';
const MAGENTA = '#e935d6';

/* The paintLine call the old repaintLine4Waypoints made, as a descriptor. */
const leg = (a, b) => ({ kind: 'leg', from: end(a), to: end(b), pos2ID: b, color: BLUE, lineDash: 0, text: '', selection: true, arrow: false });
const poi = (a, b, lineDash) => ({ kind: 'poi', from: end(a), to: end(b), pos2ID: b, color: ORANGE, lineDash, text: '', selection: true, arrow: false });
const heading = (a, b, deg) => ({ kind: 'heading', from: end(a), to: end(b), pos2ID: b, color: BLUE, lineDash: 0, text: deg + '°', selection: true, arrow: false, heading: String(deg) });
const jump = (a, target, number, p2) => ({ kind: 'jump', from: end(a), to: end(target), pos2ID: number, color: MAGENTA, lineDash: 5,
    text: 'Repeat x' + (p2 == -1 ? ' infinite' : String(p2)), selection: false, arrow: true, target, repeat: p2 });
const rthMarker = (a, layer) => ({ kind: 'rthMarker', at: end(a), parentLayerNumber: layer });
const headingMarker = (a, layer, deg) => ({ kind: 'headingMarker', at: end(a), parentLayerNumber: layer, heading: deg });
const landApproach = (a, missionIdx = 0) => ({ kind: 'landApproach', at: end(a), multiMissionIdx: missionIdx });

describe('missionMapItems: the old tab traced by hand', () => {
    /* Each expectation below was written by reading repaintLine4Waypoints as it stood
       at commit 37d2f3c8 and following it item by item, before the rule moved here. */

    test('plain three waypoints: two blue legs, each numbered by its far end', () => {
        const mission = missionOf([[WAYPOINT], [WAYPOINT], [WAYPOINT]]);
        assert.deepEqual(missionMapItems(mission.get()), [leg(0, 1), leg(1, 2)]);
    });

    test('a SET_POI turns the following legs orange; it is not a point of the line', () => {
        const mission = missionOf([[WAYPOINT], [WAYPOINT], [SET_POI], [WAYPOINT], [WAYPOINT], [WAYPOINT]]);
        // One POI so far: solid. The leg after the POI starts from the waypoint before it.
        assert.deepEqual(missionMapItems(mission.get()), [leg(0, 1), poi(1, 3, 0), poi(3, 4, 0), poi(4, 5, 0)]);
    });

    test('every second SET_POI dashes the orange legs', () => {
        const mission = missionOf([[WAYPOINT], [SET_POI], [WAYPOINT], [SET_POI], [WAYPOINT], [WAYPOINT]]);
        assert.deepEqual(missionMapItems(mission.get()), [poi(0, 2, 0), poi(2, 4, 5), poi(4, 5, 5)]);
    });

    test('a SET_HEAD marks its waypoint and labels the following legs', () => {
        const mission = missionOf([[WAYPOINT], [SET_HEAD, { p1: 90 }], [WAYPOINT], [WAYPOINT]]);
        // Layer numbers count map items only: waypoint 0 is layer 0.
        assert.deepEqual(missionMapItems(mission.get()), [headingMarker(0, 0, 90), heading(0, 2, 90), heading(2, 3, 90)]);
    });

    test('SET_HEAD -1 ends the heading: plain legs again, no marker', () => {
        const mission = missionOf([[WAYPOINT], [SET_HEAD, { p1: 180 }], [WAYPOINT], [SET_HEAD, { p1: -1 }], [WAYPOINT]]);
        assert.deepEqual(missionMapItems(mission.get()), [headingMarker(0, 0, 180), heading(0, 2, 180), leg(2, 4)]);
    });

    test('a JUMP repeating 3 times: magenta, dashed, arrowed, not selectable, numbered by the JUMP', () => {
        const mission = missionOf([[WAYPOINT], [WAYPOINT], [WAYPOINT], [JUMP, { p1: 0, p2: 3 }]]);
        assert.deepEqual(missionMapItems(mission.get()), [leg(0, 1), leg(1, 2), jump(2, 0, 3, 3)]);
        assert.equal(missionMapItems(mission.get())[2].text, 'Repeat x3');
    });

    test('a JUMP repeating forever says infinite', () => {
        const mission = missionOf([[WAYPOINT], [WAYPOINT], [JUMP, { p1: 0, p2: -1 }]]);
        assert.deepEqual(missionMapItems(mission.get()), [leg(0, 1), jump(1, 0, 2, -1)]);
        assert.equal(missionMapItems(mission.get())[1].text, 'Repeat x infinite');
    });

    test('POI then HEAD: the heading ends the POI; a later POI ends the heading', () => {
        const mission = missionOf([[WAYPOINT], [SET_POI], [WAYPOINT], [SET_HEAD, { p1: 45 }], [WAYPOINT], [SET_POI], [WAYPOINT]]);
        // Layers: W0 0, POI1 1, W2 2, W4 3, POI5 4, W6 5. Second POI overall: dashed.
        assert.deepEqual(missionMapItems(mission.get()), [
            poi(0, 2, 0), headingMarker(2, 2, 45), heading(2, 4, 45), poi(4, 6, 5)
        ]);
    });

    test('HEAD then POI then HEAD -1: back to plain legs', () => {
        const mission = missionOf([[WAYPOINT], [SET_HEAD, { p1: 10 }], [WAYPOINT], [SET_POI], [WAYPOINT], [SET_HEAD, { p1: -1 }], [WAYPOINT]]);
        assert.deepEqual(missionMapItems(mission.get()), [
            headingMarker(0, 0, 10), heading(0, 2, 10), poi(2, 4, 0), leg(4, 6)
        ]);
    });

    test('a mission ending in RTH: an RTH marker on the last waypoint, no line', () => {
        const mission = missionOf([[WAYPOINT], [WAYPOINT], [RTH]]);
        assert.deepEqual(missionMapItems(mission.get()), [leg(0, 1), rthMarker(1, 1)]);
    });

    test('a POSHOLD_TIME is a point of the line like a waypoint', () => {
        const mission = missionOf([[WAYPOINT], [POSHOLD_TIME, { p1: 20 }], [WAYPOINT]]);
        assert.deepEqual(missionMapItems(mission.get()), [leg(0, 1), leg(1, 2)]);
    });

    test('a LAND gets its leg, then its approach', () => {
        const mission = missionOf([[WAYPOINT], [LAND, { missionIdx: 0 }]]);
        assert.deepEqual(missionMapItems(mission.get()), [leg(0, 1), landApproach(1, 0)]);
    });

    test('multi-mission: the end flag breaks the line and a JUMP counts from its own mission', () => {
        const mission = missionOf([
            [WAYPOINT], [WAYPOINT, { flag: 0xA5 }],
            [WAYPOINT, { missionIdx: 1 }], [WAYPOINT, { missionIdx: 1 }], [JUMP, { p1: 0, p2: 2, flag: 0xA5, missionIdx: 1 }]
        ], true);
        // JUMP p1 0 in the second mission is storage number 2 + 0.
        assert.deepEqual(missionMapItems(mission.get()), [leg(0, 1), leg(2, 3), jump(3, 2, 4, 2)]);
    });

    test('a SET_HEAD with nothing before it changes the legs but has no marker', () => {
        const mission = missionOf([[SET_POI], [SET_HEAD, { p1: 30 }], [WAYPOINT], [WAYPOINT]]);
        assert.deepEqual(missionMapItems(mission.get()), [heading(2, 3, 30)]);
    });

    test('a JUMP with no waypoint before it keeps a missing start (the tab then fails as before)', () => {
        const mission = missionOf([[SET_POI], [JUMP, { p1: 0, p2: 1 }], [WAYPOINT]]);
        const items = missionMapItems(mission.get());
        assert.equal(items.length, 1);
        assert.equal(items[0].kind, 'jump');
        assert.equal(items[0].from, null);
        assert.deepEqual(items[0].to, end(0));
    });

    test('a JUMP to a number that is not there keeps a missing end', () => {
        const mission = missionOf([[WAYPOINT], [JUMP, { p1: 7, p2: 1 }]]);
        const items = missionMapItems(mission.get());
        assert.equal(items[0].to, null);
        assert.equal(items[0].target, 7);
    });
});

describe('missionMapItems: every_action_stock.mission', () => {
    /* The items of atak_inav_plugin's baseline/tmp/every_action_stock.mission as the tab
       holds them after loading (numbers from 0, the JUMP's p1 made 0-based, the last
       item flagged 0xA5 by update(true, true)). */
    const at = (lat, lon) => ({ lat: Math.round(lat * 10000000), lon: Math.round(lon * 10000000) });
    const rows = [
        [WAYPOINT, at(34.5001, -111.7999), 0, 0],
        [SET_HEAD, at(0, 0), 270, 0],
        [WAYPOINT, at(34.5009, -111.7998), 1500, 0],
        [SET_POI, at(34.5012, -111.7994), 0, 0],
        [WAYPOINT, at(34.5018, -111.7991), 0, 0],
        [POSHOLD_TIME, at(34.5027, -111.7982), 20, 800],
        [JUMP, at(0, 0), 2, 3],
        [SET_HEAD, at(0, 0), -1, 0],
        [WAYPOINT, at(34.5036, -111.7991), 0, 0],
        [LAND, at(34.504, -111.79905), 300, 0],
        [RTH, at(0, 0), 1, 0],
    ];
    const mission = new WaypointCollection();
    rows.forEach(([action, pos, p1, p2], number) => mission.put(new Waypoint(number, action, pos.lat, pos.lon, 0, p1, p2)));
    mission.update(true);
    const pos = n => ({ number: n, lat: rows[n][1].lat, lon: rows[n][1].lon });

    test('traced by hand from the old tab', () => {
        assert.deepEqual(missionMapItems(mission.get()), [
            { kind: 'headingMarker', at: pos(0), parentLayerNumber: 0, heading: 270 },
            { kind: 'heading', from: pos(0), to: pos(2), pos2ID: 2, color: BLUE, lineDash: 0, text: '270°', selection: true, arrow: false, heading: '270' },
            { kind: 'poi', from: pos(2), to: pos(4), pos2ID: 4, color: ORANGE, lineDash: 0, text: '', selection: true, arrow: false },
            { kind: 'poi', from: pos(4), to: pos(5), pos2ID: 5, color: ORANGE, lineDash: 0, text: '', selection: true, arrow: false },
            { kind: 'jump', from: pos(5), to: pos(2), pos2ID: 6, color: MAGENTA, lineDash: 5, text: 'Repeat x3', selection: false, arrow: true, target: 2, repeat: 3 },
            { kind: 'leg', from: pos(5), to: pos(8), pos2ID: 8, color: BLUE, lineDash: 0, text: '', selection: true, arrow: false },
            { kind: 'leg', from: pos(8), to: pos(9), pos2ID: 9, color: BLUE, lineDash: 0, text: '', selection: true, arrow: false },
            { kind: 'landApproach', at: pos(9), multiMissionIdx: 0 },
            { kind: 'rthMarker', at: pos(9), parentLayerNumber: 6 },
        ]);
    });

    test('three line styles, as the live tab was seen to stroke', () => {
        const styles = new Set(missionMapLines(mission.get()).map(l => l.color + '/' + l.lineDash));
        assert.deepEqual([...styles].sort(), ['#1497f1/0', '#e935d6/5', '#ffb725/0']);
    });
});

describe('missionMapLines', () => {
    test('is the line items of missionMapItems, in the same order', () => {
        const mission = missionOf([[WAYPOINT], [SET_HEAD, { p1: 90 }], [WAYPOINT], [JUMP, { p1: 0, p2: 1 }], [LAND], [RTH]]);
        const lines = missionMapLines(mission.get());
        assert.deepEqual(lines, missionMapItems(mission.get()).filter(i => ['leg', 'poi', 'heading', 'jump'].includes(i.kind)));
        assert.deepEqual(lines.map(l => l.kind), ['heading', 'jump', 'heading']);
    });

    test('MapItemKind names every kind', () => {
        assert.deepEqual(Object.values(MapItemKind).sort(),
            ['heading', 'headingMarker', 'jump', 'landApproach', 'leg', 'poi', 'rthMarker']);
    });

    test('an empty mission has nothing to draw', () => {
        assert.deepEqual(missionMapItems([]), []);
    });
});

/* The old repaintLine4Waypoints, copied from tabs/mission_control.js at commit 37d2f3c8
   with only the drawing replaced by a record of what was drawn: fromLonLat is the
   identity on [lon, lat], paintLine records its arguments, the marker blocks record
   their anchor and parent layer, addFwApproach records its arguments. One change: a
   JUMP to a missing number throws in the old code; here it records an undefined end. */
function oldRepaint(mission) {
    const calls = [];
    const fromLonLat = (p) => p;
    const paintLine = (pos1, pos2, pos2ID, color = '#1497f1', lineDash = 0, lineText = "", selection = true, arrow = false) =>
        calls.push(['line', pos1, pos2, pos2ID, color, lineDash, lineText, selection, arrow]);
    const isValidCoordinate = (value) => Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);

    let oldPos,
        oldAction,
        poiList = [],
        oldHeading,
        lastWaypointLayerNumber = -1,
        multiMissionWPNum = 0;
    let activatePoi = false;
    let activateHead = false;
    mission.get().forEach(function (element) {
        if (!element.isAttached()) {
            let coord = fromLonLat([element.getLonMap(), element.getLatMap()]);
            if (element.getAction() == 5) {
                poiList.push(element.getNumber());
                activatePoi = true;
                activateHead = false;
            }
            else {
                if (typeof oldPos !== 'undefined' && activatePoi != true && activateHead != true){
                    paintLine(oldPos, coord, element.getNumber());
                }
                else if (typeof oldPos !== 'undefined' && activatePoi == true && activateHead != true) {
                    if ((poiList.length % 2) == 0) {
                        paintLine(oldPos, coord, element.getNumber(), '#ffb725', 5);
                    }
                    else {
                        paintLine(oldPos, coord, element.getNumber(), '#ffb725');
                    }
                }
                else if (typeof oldPos !== 'undefined' && activatePoi != true && activateHead == true) {
                    paintLine(oldPos, coord, element.getNumber(), '#1497f1', 0, String(oldHeading)+"°");
                }

                if (element.getEndMission() == 0xA5) {
                    oldPos = undefined;
                    activatePoi = false;
                    activateHead = false;
                    multiMissionWPNum = element.getNumber() + 1;
                } else {
                    oldPos = coord;
                    lastWaypointLayerNumber = element.getLayerNumber();
                }
            }
        }
        else if (element.isAttached()) {
            if (element.getAction() == MWNP.WPTYPE.RTH && isValidCoordinate(oldPos)) {
                calls.push(['rth', oldPos, lastWaypointLayerNumber]);
            }
            else if (element.getAction() == MWNP.WPTYPE.JUMP) {
                let jumpWPIndex = multiMissionWPNum + element.getP1();
                const target = mission.getWaypoint(jumpWPIndex);
                let coord = target ? fromLonLat([target.getLonMap(), target.getLatMap()]) : undefined;
                paintLine(oldPos, coord, element.getNumber(), '#e935d6', 5, "Repeat x"+(element.getP2() == -1 ? " infinite" : String(element.getP2())), false, true);
            }
            else if (element.getAction() == MWNP.WPTYPE.SET_HEAD) {
                if (element.getP1() == -1) {
                    activatePoi = false;
                    activateHead = false;
                    oldHeading = 'undefined'
                }
                else if (element.getP1() !== undefined && element.getP1() != -1) {
                    activatePoi = false;
                    activateHead = true;
                    oldHeading = String(element.getP1());
                    if (isValidCoordinate(oldPos)) {
                        const headingDeg = element.getP1();
                        calls.push(['heading', oldPos, lastWaypointLayerNumber, headingDeg + '°']);
                    }
                }
            }

            if (element.getEndMission() == 0xA5) {
                oldPos = undefined;
                activatePoi = false;
                activateHead = false;
                multiMissionWPNum = element.getNumber() + 1;
            }
        }
        if (element.getAction() == MWNP.WPTYPE.LAND) {
            calls.push(['land', element.getLonMap(), element.getLatMap(), element.getMultiMissionIdx()]);
        }
    });
    return calls;
}

/* The new repaintLine4Waypoints loop, with the same drawing replaced the same way. */
function newRepaint(mission) {
    const calls = [];
    const fromLonLat = (p) => p;
    const isValidCoordinate = (value) => Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);
    const toMap = (e) => e ? fromLonLat([e.lon / 10000000, e.lat / 10000000]) : undefined;
    missionMapItems(mission.get()).forEach(function (item) {
        if (item.kind == MapItemKind.RTH_MARKER) {
            const anchor = toMap(item.at);
            if (isValidCoordinate(anchor)) calls.push(['rth', anchor, item.parentLayerNumber]);
        } else if (item.kind == MapItemKind.HEADING_MARKER) {
            const anchor = toMap(item.at);
            if (isValidCoordinate(anchor)) calls.push(['heading', anchor, item.parentLayerNumber, item.heading + '°']);
        } else if (item.kind == MapItemKind.LAND_APPROACH) {
            calls.push(['land', item.at.lon / 10000000, item.at.lat / 10000000, item.multiMissionIdx]);
        } else {
            calls.push(['line', toMap(item.from), toMap(item.to), item.pos2ID, item.color, item.lineDash, item.text, item.selection, item.arrow]);
        }
    });
    return calls;
}

describe('missionMapItems drawn as the tab draws them: same calls as the old tab', () => {
    // A small seeded generator, so a failure can be replayed.
    function rng(seed) {
        let s = seed >>> 0;
        return () => {
            s = (s + 0x6D2B79F5) >>> 0;
            let t = s;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    const ACTIONS = [WAYPOINT, WAYPOINT, WAYPOINT, MWNP.WPTYPE.POSHOLD_UNLIM, POSHOLD_TIME, RTH, SET_POI, SET_POI, JUMP, SET_HEAD, SET_HEAD, LAND];

    function randomMission(random) {
        const length = 1 + Math.floor(random() * 14);
        const entries = [];
        for (let n = 0; n < length; n++) {
            const action = ACTIONS[Math.floor(random() * ACTIONS.length)];
            const fields = { missionIdx: Math.floor(random() * 3) };
            if (action == SET_HEAD) fields.p1 = [-1, 0, 90, 359][Math.floor(random() * 4)];
            if (action == JUMP) {
                fields.p1 = Math.floor(random() * length);
                fields.p2 = [-1, 0, 1, 5][Math.floor(random() * 4)];
            }
            if (random() < 0.15) fields.flag = 0xA5;
            entries.push([action, fields]);
        }
        return missionOf(entries, random() < 0.5);
    }

    test('600 random missions, single and multi', () => {
        const random = rng(20261130);
        for (let i = 0; i < 600; i++) {
            const mission = randomMission(random);
            assert.deepEqual(newRepaint(mission), oldRepaint(mission), 'mission #' + i);
        }
    });

    test('a waypoint with no position draws its lines but no markers on it', () => {
        const mission = missionOf([[WAYPOINT], [WAYPOINT], [SET_HEAD, { p1: 90 }], [RTH], [WAYPOINT]]);
        mission.get()[1].setLat(NaN);
        assert.deepEqual(newRepaint(mission), oldRepaint(mission));
        assert.equal(newRepaint(mission).filter(c => c[0] == 'rth' || c[0] == 'heading').length, 0);
    });

    test('the hand-traced missions above draw the same as the old tab', () => {
        for (const entries of [
            [[WAYPOINT], [WAYPOINT], [SET_POI], [WAYPOINT], [WAYPOINT], [WAYPOINT]],
            [[WAYPOINT], [SET_POI], [WAYPOINT], [SET_HEAD, { p1: 45 }], [WAYPOINT], [SET_POI], [WAYPOINT]],
            [[WAYPOINT], [SET_HEAD, { p1: 10 }], [WAYPOINT], [SET_POI], [WAYPOINT], [SET_HEAD, { p1: -1 }], [WAYPOINT]],
            [[WAYPOINT], [WAYPOINT], [JUMP, { p1: 0, p2: -1 }], [RTH]],
            [[WAYPOINT], [LAND], [RTH]],
        ]) {
            const mission = missionOf(entries);
            assert.deepEqual(newRepaint(mission), oldRepaint(mission));
        }
    });
});

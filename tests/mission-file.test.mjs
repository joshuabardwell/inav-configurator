import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import MWNP from '../js/mwnp.js';
import { missionFromXml, missionToXml, parseBooleans, parseMissionXml, readMissionFile } from '../js/mission_file.js';

// Git may check text fixtures out with CRLF; the saved bytes are pinned by their hash as well.
const fixture = name => readFileSync(new URL('./fixtures/mission-file/' + name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

/* What Mission Control writes for a file it has just read: the map centre and zoom the
   file gave, one mission unless the file holds several. In a multi-mission file the item
   numbers restart per mission; the loader numbers them on across all missions. */
function rewrite(data) {
    const multimission = data.missionCount > 1;
    const items = multimission ? data.items.map((item, n) => ({ ...item, number: n + 1 })) : data.items;
    return missionToXml({ multimission, center: data.center, home: data.home, items, approaches: data.approaches });
}

const minimal = body => `<?xml version="1.0"?>\n<mission>\n${body}\n</mission>`;

describe('HITL missions save as Mission Control saved them before the extraction', () => {
    // Saved by Mission Control's Save File after its Load File (atak_inav_plugin baseline/missions.json).
    const saved = {
        hitl_sedona_terrain: '4549890e1bf2008e7ad6e8be73a91ac99742c46ec1d11ad1d3a965c0c30db105',
        hitl_sedona_notile: '836417fa79cdb6ba35ebc71c9d80624bc75977a9e40e835294fd3f3d4557e9cd',
        hitl_sedona_handover: '19e6eeb0859d29699881c6b3620ad923cd8901d52f98b3804ba76a7f18165793',
    };
    for (const [name, hash] of Object.entries(saved)) {
        test(name, async () => {
            const data = await readMissionFile(fixture(name + '.mission'));
            const xml = rewrite(data);
            assert.equal(xml, fixture(name + '.saved.mission'));
            assert.equal(sha256(xml), hash);
        });
    }

    test('the reader keeps the centre unrounded and rounds home and positions to 1e-7 degrees', async () => {
        const data = await readMissionFile(fixture('hitl_sedona_handover.mission'));
        assert.equal(data.version, '2.3-pre8');
        assert.deepEqual(data.center, { lon: parseFloat('-111.7900') * 10000000, lat: parseFloat('34.8700') * 10000000, zoom: 14 });
        assert.deepEqual(data.home, { lon: -1117880000, lat: 348500000 });
        assert.equal(data.missionCount, 1);
        assert.equal(data.items.length, 5);
        assert.deepEqual(data.items[1], { number: 2, action: MWNP.WPTYPE.WAYPOINT, lat: 348837000, lon: -1117962000,
            alt: 159000, p1: 0, p2: 0, p3: 15873, flag: 0, missionIdx: -1 });
        assert.equal(data.items[4].flag, 0xA5);
        assert.deepEqual(data.approaches, []);
    });
});

describe('every action and the landing approaches', () => {
    test('read', async () => {
        const data = await readMissionFile(fixture('all-actions.mission'));
        assert.deepEqual(data.items.map(item => MWNP.WPTYPE.REV[item.action]),
            ['WAYPOINT', 'POSHOLD_TIME', 'SET_HEAD', 'WAYPOINT', 'JUMP', 'SET_POI', 'POSHOLD_UNLIM', 'RTH', 'LAND']);
        const jump = data.items[4];
        assert.deepEqual([jump.number, jump.p1, jump.p2], [5, 2, 3], 'parameter1 stays 1-based: back to item 2');
        assert.deepEqual([data.items[1].p1, data.items[1].p2], [30, 1200]);
        assert.equal(data.items[2].p1, 270);
        assert.equal(data.items[7].p1, 1);
        assert.deepEqual([data.items[8].p3, data.items[8].flag], [1, 0xA5]);
        assert.equal(data.missionCount, 1);
        assert.ok(data.items.every(item => item.missionIdx === -1));
        assert.deepEqual(data.approaches, [
            { index: 0, number: 8, approachAltAsl: 46000, landAltAsl: 41500, approachDirection: 1, landHeading1: 90, landHeading2: -270, isSeaLevelRef: 1 },
            { index: 2, number: 10, approachAltAsl: 6000, landAltAsl: 500, approachDirection: 0, landHeading1: 0, landHeading2: 45, isSeaLevelRef: 0 },
        ]);
    });

    test('written back byte for byte', async () => {
        const text = fixture('all-actions.mission');
        assert.equal(rewrite(await readMissionFile(text)), text);
    });

    test('approaches without a landing heading are left out, the others keep their index', () => {
        const approach = (index, landHeading1, landHeading2) => ({ index, number: 8 + index, approachAltAsl: 1, landAltAsl: 2,
            approachDirection: 7, landHeading1, landHeading2, isSeaLevelRef: 'x' });
        const xml = missionToXml({ multimission: false, center: { lon: 0, lat: 0, zoom: 3 }, home: { lon: 0, lat: 0 }, items: [],
            approaches: [approach(0, 0, 0), approach(1, 0, 5), approach(2, 0, 0), approach(3, -1, 0)] });
        assert.deepEqual(xml.split('\n').filter(line => line.includes('fwapproach')), [
            '\t<fwapproach index="1" no="9" approach-alt="1" land-alt="2" approach-direction="right" landheading1="0" landheading2="5" sealevel-ref="true"/>',
            '\t<fwapproach index="3" no="11" approach-alt="1" land-alt="2" approach-direction="right" landheading1="-1" landheading2="0" sealevel-ref="true"/>',
        ]);
    });
});

describe('several missions in one file', () => {
    test('read: each item knows its mission, numbers and JUMP targets restart per mission', async () => {
        const data = await readMissionFile(fixture('two-missions.mission'));
        assert.equal(data.version, '4.0.0');
        assert.equal(data.missionCount, 2);
        assert.deepEqual(data.items.map(item => [item.number, item.missionIdx, item.flag]),
            [[1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0xA5], [1, 1, 0], [2, 1, 0xA5]]);
        assert.deepEqual([data.items[2].action, data.items[2].p1], [MWNP.WPTYPE.JUMP, 1]);
        assert.deepEqual(data.approaches.map(approach => approach.index), [1]);
    });

    test('written back byte for byte, with a meta line before each mission', async () => {
        const text = fixture('two-missions.mission');
        assert.equal(rewrite(await readMissionFile(text)), text);
        assert.equal(text.match(/<meta mission="\d"\/>/g).length, 2);
    });

    test('a single-mission save writes no meta lines and the old version', async () => {
        const data = await readMissionFile(fixture('two-missions.mission'));
        const items = data.items.map((item, n) => ({ ...item, number: n + 1 }));
        const xml = missionToXml({ multimission: 0, center: data.center, home: data.home, items, approaches: [] });
        assert.ok(!xml.includes('meta'));
        assert.ok(xml.includes('<version value="2.3-pre8"/>'));
        assert.deepEqual([...xml.matchAll(/ no="(\d+)"/g)].map(m => Number(m[1])), [1, 2, 3, 4, 1, 2]);
    });

    test('the numbers written count from the item after each mission end, whatever they are', () => {
        const item = (number, flag = 0) => ({ number, action: 1, lat: 0, lon: 0, alt: 0, p1: 0, p2: 0, p3: 0, flag });
        const xml = missionToXml({ multimission: true, center: { lon: 0, lat: 0, zoom: 1 }, home: { lon: 0, lat: 0 },
            items: [item(1), item(3, 0xA5), item(4), item(9, 0xA5), item(12)], approaches: [] });
        assert.deepEqual([...xml.matchAll(/ no="(-?\d+)"/g)].map(m => Number(m[1])), [1, 3, 1, 6, 3]);
        // A meta line only where a number is the first after a mission end (or 1 at the start).
        assert.deepEqual([...xml.matchAll(/<meta mission="(\d+)"\/>/g)].map(m => Number(m[1])), [1, 2]);
    });
});

describe('the reader matches names loosely, as mwp files differ', () => {
    test('element and attribute names: substrings, any case, the first match in a fixed order wins', async () => {
        const data = await readMissionFile(`<?xml version="1.0"?>
<MISSION>
<Version VALUE="2.3"/>
<Mwp CX="-1.23456789" zoom="12.9"/><mwp cy="2.5" HOME-X="3.33333333" home-y="-4.44444444"/>
<MissionItem NO="7" Action="ph_unlim" Lat="1.000000049" LON="2.00000005" ALT="12.9" Parameter1="3.7" parameter2="x" parameter3="-1" FLAG="165" extra="1"/>
<missionitem action="nothing" anomaly="5"/>
<missionitem no="3" action="Waypoint" flag="0xA5"/>
<other foo="1"/>
</MISSION>`);
        assert.equal(data.version, '2.3');
        assert.deepEqual(data.center, { lon: -1.23456789 * 10000000, zoom: 12, lat: 25000000 });
        assert.deepEqual(Object.keys(data.center), ['lon', 'zoom', 'lat'], 'keys in the order the file gives them');
        assert.deepEqual(data.home, { lon: 33333333, lat: -44444444 });
        const [first, second, third] = data.items;
        assert.deepEqual(first, { number: 7, action: MWNP.WPTYPE.POSHOLD_UNLIM, lat: 10000000, lon: 20000001, alt: 1290,
            p1: 3, p2: NaN, p3: -1, flag: 165, missionIdx: -1 });
        // "anomaly" holds "no"; an unknown action is 0; the rest keeps a new Waypoint's defaults.
        assert.deepEqual(second, { number: 5, action: 0, lat: 0, lon: 0, alt: 0, p1: 0, p2: 0, p3: 0, flag: 0, missionIdx: -1 });
        assert.deepEqual([third.action, third.flag], [MWNP.WPTYPE.WAYPOINT, 0xA5], 'parseInt reads the hex form too');
        assert.equal(data.missionCount, 2);
        assert.equal(data.items.length, 3);
    });

    test('actions are tried in order: WAYPOINT, PH_UNLIM, PH_TIME, RTH, SET_POI, JUMP, SET_HEAD, LAND', async () => {
        const actions = ['waypoint', 'POSHOLD_UNLIM', 'PH_TIME', 'poshold_time', 'RTH', 'SET_POI', 'jump', 'SET_HEAD', 'LAND',
            'LAND_WAYPOINT', 'RTH_LAND', 'FLY'];
        const data = await readMissionFile(minimal(actions.map(a => `<missionitem action="${a}"/>`).join('\n')));
        assert.deepEqual(data.items.map(item => item.action), [1, 2, 3, 3, 4, 5, 6, 7, 8, 1, 4, 0]);
    });

    test('a meta line sets the mission of the items after it; a bad one gives NaN', async () => {
        const data = await readMissionFile(minimal('<missionitem no="1"/><meta mission="3"/><missionitem no="1"/><meta/>' +
            '<missionitem no="2"/><meta mission="x"/><missionitem no="3"/>'));
        assert.deepEqual(data.items.map(item => item.missionIdx), [-1, 2, 2, NaN]);
    });

    test('a file without version, centre or home gives none', async () => {
        const data = await readMissionFile(minimal('<missionitem no="1"/>'));
        assert.equal(data.version, undefined);
        assert.deepEqual(data.center, {});
        assert.deepEqual(data.home, {});
    });

    test('only the first root that names a mission is read', () => {
        const data = missionFromXml({
            other: { $$: [{ '#name': 'missionitem', $: { no: '9' } }] },
            mission: { $$: [{ '#name': 'missionitem', $: { no: '1' } }] },
            mission2: { $$: [{ '#name': 'missionitem', $: { no: '2' } }] },
        });
        assert.deepEqual(data.items.map(item => item.number), [1]);
    });

    test('approach attributes', async () => {
        const data = await readMissionFile(minimal(
            '<fwapproach no="3" approach-alt="1.5" approach-direction="LEFT" landheading1="45" sealevel-ref="TRUE"/>\n' +
            '<fwapproach index="2" approach-direction="left" sealevel-ref="false"/>\n' +
            '<fwapproach index="4" sealevel-ref="yes"/>\n<fwapproach index="5" sealevel-ref=""/>'));
        assert.deepEqual(data.approaches[0], { index: -1, number: 3, approachAltAsl: 1, landAltAsl: 0, approachDirection: 1,
            landHeading1: 45, landHeading2: 0, isSeaLevelRef: 1 }, 'only "left" exactly is left');
        assert.deepEqual([data.approaches[1].approachDirection, data.approaches[1].isSeaLevelRef], [0, 0]);
        assert.equal(data.approaches[2].isSeaLevelRef, 1, 'any other non-empty text counts as true');
        assert.equal(data.approaches[3].isSeaLevelRef, 0);
    });

    test('parseBooleans', () => {
        assert.equal(parseBooleans('TRUE'), true);
        assert.equal(parseBooleans('False'), false);
        assert.equal(parseBooleans('yes'), 'yes');
        assert.equal(parseBooleans(' true'), ' true');
    });

    test('text that is not XML is refused', async () => {
        await assert.rejects(parseMissionXml('<mission><missionitem no="1"></mission>'));
        await assert.rejects(readMissionFile('<mission'));
    });
});

describe('the writer', () => {
    const base = { multimission: false, home: { lon: 85400000, lat: 473700000 }, approaches: [] };

    test('rounds the centre to 1e-7 degrees and writes the zoom as given', () => {
        const xml = missionToXml({ ...base, center: { lon: 8.123456789 * 10000000, lat: 47.98765432 * 10000000, zoom: 14.5 }, items: [] });
        assert.ok(xml.includes('<mwp cx="8.1234568" cy="47.9876543" home-x="8.54" home-y="47.37" zoom="14.5"/>'), xml);
    });

    test('writes altitudes in metres, positions in degrees and the action by name', () => {
        const xml = missionToXml({ ...base, center: { lon: 0, lat: 0, zoom: 1 },
            items: [{ number: 1, action: 3, lat: 473700001, lon: -85400000, alt: 12345, p1: 1, p2: 2, p3: 3, flag: 0xA5 }] });
        assert.ok(xml.includes('<missionitem no="1" action="POSHOLD_TIME" lat="47.3700001" lon="-8.54" alt="123.45" ' +
            'parameter1="1" parameter2="2" parameter3="3" flag="165"/>'), xml);
    });

    test('an altitude keeps its centimetres through a save and a load', async () => {
        // 60 m AGL over ground at 1234.56 m is 129456 cm; -1 cm and 1 cm are the smallest steps.
        const values = [129456, 6012, 5999, 1, -1, -12345, 0, 10000];
        const items = values.map((alt, i) => ({ number: i + 1, action: MWNP.WPTYPE.WAYPOINT, lat: 473700000, lon: 85400000,
            alt, p1: 0, p2: 0, p3: 0, flag: i === values.length - 1 ? 0xA5 : 0 }));
        const xml = missionToXml({ ...base, center: { lon: 0, lat: 0, zoom: 1 }, items });
        assert.ok(xml.includes('alt="1294.56"'), xml);
        const read = await readMissionFile(xml);
        assert.deepEqual(read.items.map(item => item.alt), values);
    });

    test('a p3 with the AGL mark (bit 15) is read and written back unchanged, in either form', async () => {
        // -32768: the mark alone; -12345: the mark beside other bits; 32768 and 53191 the
        // same bits unsigned, as another tool might write them; 0x7FFF every bit but the mark.
        const values = [-32768, -12345, -1, 32768, 53191, 0x7FFF];
        const items = values.map((p3, i) => ({ number: i + 1, action: i % 2 ? MWNP.WPTYPE.POSHOLD_TIME : MWNP.WPTYPE.WAYPOINT,
            lat: 473700000, lon: 85400000, alt: 10000, p1: 0, p2: 0, p3, flag: i === values.length - 1 ? 0xA5 : 0 }));
        const xml = missionToXml({ ...base, center: { lon: 0, lat: 0, zoom: 1 }, items });
        for (const p3 of values) assert.ok(xml.includes(`parameter3="${p3}"`), String(p3));
        const read = await readMissionFile(xml);
        assert.deepEqual(read.items.map(item => item.p3), values);
        const again = missionToXml({ ...base, center: { lon: 0, lat: 0, zoom: 1 },
            items: read.items.map(({ missionIdx, ...item }) => item) });
        assert.equal(again, xml, 'a second round trip gives the same text');
    });

    test('an empty mission', () => {
        assert.equal(missionToXml({ ...base, center: { lon: 0, lat: 0, zoom: 16 }, items: [] }),
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<mission>\n\t<version value="2.3-pre8"/>\n' +
            '\t<mwp cx="0" cy="0" home-x="8.54" home-y="47.37" zoom="16"/>\n</mission>');
    });
});

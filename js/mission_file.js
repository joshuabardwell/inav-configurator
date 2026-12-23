'use strict';

/*
 * The .mission file (mwp's XML mission format) as Mission Control reads and
 * writes it.
 *
 * Pure module: no DOM, no map, no flight controller state. The reader turns
 * the file's text into plain data and the writer turns plain data into the
 * text Mission Control saves; tabs/mission_control.js moves that data in and
 * out of the mission, HOME and FC.FW_APPROACH.
 *
 * Positions are in 1e-7 degrees and altitudes in cm, as on the wire. Item
 * numbers and a JUMP's parameter1 are as they stand in a single-mission file:
 * 1-based.
 */

import xml2js from 'xml2js';
import MWNP from './mwnp.js';

/* The parsed XML tree of a .mission file. Rejects when the text is not XML. */
export function parseMissionXml(text) {
    return new Promise((resolve, reject) => {
        xml2js.Parser({ 'explicitChildren': true, 'preserveChildrenOrder': true }).parseString(text, (err, res) => {
            if (err) reject(err);
            else resolve(res);
        });
    });
}

/* "true" or "false" in any case becomes a boolean; anything else is returned as it is. */
export function parseBooleans(str) {
    if (/^(?:true|false)$/i.test(str)) {
        str = str.toLowerCase() === 'true';
    }
    return str;
}

/* The mission in a parsed .mission tree, as plain data:
 *   version      the version element's value, undefined when the file has none
 *   center       { lon, lat, zoom }: only the keys the file gives (lon and lat
 *                in 1e-7 degrees, not rounded)
 *   home         { lon, lat } in 1e-7 degrees: only the keys the file gives
 *   items        every missionitem in file order: { number, action, lat, lon,
 *                alt, p1, p2, p3, flag, missionIdx }; action is an MWNP.WPTYPE
 *                value (0 when not recognised), missionIdx is the 0-based mission
 *                of the last meta line before it (-1 without one)
 *   missionCount how many items end a mission (flag 0xA5)
 *   approaches   every fwapproach in file order: { index, number, approachAltAsl,
 *                landAltAsl, approachDirection, landHeading1, landHeading2,
 *                isSeaLevelRef }; index is -1 when the file gives none
 * Element and attribute names are matched loosely, as mwp's files differ: by
 * substring and without regard to case, the first match in a fixed order
 * winning. Unknown attributes are ignored, absent ones keep the defaults of a
 * new Waypoint or FwApproach. */
export function missionFromXml(result) {
    const data = { version: undefined, center: {}, home: {}, items: [], missionCount: 0, approaches: [] };
    var node = null;
    var nodemission = null;
    for (var noderoot in result) {
        if (!nodemission && noderoot.match(/mission/i)) {
            nodemission = result[noderoot];
            var missionIdx = -1;
            if (nodemission.$$ && nodemission.$$.length) {
                for (var i = 0; i < nodemission.$$.length; i++) {
                    node = nodemission.$$[i];
                    if (node['#name'].match(/version/i) && node.$) {
                        for (var attr in node.$) {
                            if (attr.match(/value/i)) {
                                data.version = node.$[attr];
                            }
                        }
                    } else if (node['#name'].match(/meta/i) || node['#name'].match(/mwp/i) && node.$) {
                        for (var attr in node.$) {
                            if (attr.match(/mission/i)) {
                                missionIdx = parseInt(node.$[attr]) -1;
                            } else if (attr.match(/zoom/i)) {
                                data.center.zoom = parseInt(node.$[attr]);
                            } else if (attr.match(/cx/i)) {
                                data.center.lon = parseFloat(node.$[attr]) * 10000000;
                            } else if (attr.match(/cy/i)) {
                                data.center.lat = parseFloat(node.$[attr]) * 10000000;
                            } else if (attr.match(/home\-x/i)) {
                                data.home.lon = Math.round(parseFloat(node.$[attr]) * 10000000);
                            } else if (attr.match(/home\-y/i)) {
                                data.home.lat = Math.round(parseFloat(node.$[attr]) * 10000000);
                            }
                        }
                    } else if (node['#name'].match(/missionitem/i) && node.$) {
                        const point = { number: 0, action: 0, lat: 0, lon: 0, alt: 0, p1: 0, p2: 0, p3: 0, flag: 0, missionIdx: missionIdx };
                        for (var attr in node.$) {
                            if (attr.match(/no/i)) {
                                point.number = parseInt(node.$[attr]);
                            } else if (attr.match(/action/i)) {
                                point.action = actionOf(node.$[attr]);
                            } else if (attr.match(/lat/i)) {
                                point.lat = Math.round(parseFloat(node.$[attr]) * 10000000);
                            } else if (attr.match(/lon/i)) {
                                point.lon = Math.round(parseFloat(node.$[attr]) * 10000000);
                            } else if (attr.match(/alt/i)) {
                                // metres with a fraction, as missionToXml writes them: parseInt
                                // here lost the centimetres of every altitude on a save and load
                                point.alt = Math.round(parseFloat(node.$[attr]) * 100);
                            } else if (attr.match(/parameter1/i)) {
                                point.p1 = parseInt(node.$[attr]);
                            } else if (attr.match(/parameter2/i)) {
                                point.p2 = parseInt(node.$[attr]);
                            } else if (attr.match(/parameter3/i)) {
                                point.p3 = parseInt(node.$[attr]);
                            } else if (attr.match(/flag/i)) {
                                point.flag = parseInt(node.$[attr]);
                                if (parseInt(node.$[attr]) == 0xA5) {
                                    data.missionCount ++;
                                }
                            }
                        }
                        data.items.push(point);
                    } else if (node['#name'].match(/fwapproach/i) && node.$) {
                        const approach = { index: -1, number: 0, approachAltAsl: 0, landAltAsl: 0, approachDirection: 0,
                            landHeading1: 0, landHeading2: 0, isSeaLevelRef: 0 };
                        for (var attr in node.$) {
                            if (attr.match(/index/i)) {
                                approach.index = parseInt(node.$[attr]);
                            } else if (attr.match(/no/i)) {
                                approach.number = parseInt(node.$[attr]);
                            } else if (attr.match(/approach-alt/i)) {
                                approach.approachAltAsl = parseInt(node.$[attr]);
                            } else if (attr.match(/land-alt/i)) {
                                approach.landAltAsl = parseInt(node.$[attr]);
                            } else if (attr.match(/approach-direction/i)) {
                                approach.approachDirection = node.$[attr] == 'left' ? 0 : 1;
                            } else if (attr.match(/landheading1/i)) {
                                approach.landHeading1 = parseInt(node.$[attr]);
                            } else if (attr.match(/landheading2/i)) {
                                approach.landHeading2 = parseInt(node.$[attr]);
                            } else if (attr.match(/sealevel-ref/i)) {
                                approach.isSeaLevelRef = parseBooleans(node.$[attr]) ? 1 : 0;
                            }
                        }
                        data.approaches.push(approach);
                    }
                }
            }
        }
    }
    return data;
}

/* A missionitem's action text as an MWNP.WPTYPE value, matched in this order. */
function actionOf(text) {
    if (text.match(/WAYPOINT/i)) {
        return MWNP.WPTYPE.WAYPOINT;
    } else if (text.match(/PH_UNLIM/i) || text.match(/POSHOLD_UNLIM/i)) {
        return MWNP.WPTYPE.POSHOLD_UNLIM;
    } else if (text.match(/PH_TIME/i) || text.match(/POSHOLD_TIME/i)) {
        return MWNP.WPTYPE.POSHOLD_TIME;
    } else if (text.match(/RTH/i)) {
        return MWNP.WPTYPE.RTH;
    } else if (text.match(/SET_POI/i)) {
        return MWNP.WPTYPE.SET_POI;
    } else if (text.match(/JUMP/i)) {
        return MWNP.WPTYPE.JUMP;
    } else if (text.match(/SET_HEAD/i)) {
        return MWNP.WPTYPE.SET_HEAD;
    } else if (text.match(/LAND/i)) {
        return MWNP.WPTYPE.LAND;
    }
    return 0;
}

/* The mission in a .mission file's text (see missionFromXml). Rejects when the text is not XML. */
export async function readMissionFile(text) {
    return missionFromXml(await parseMissionXml(text));
}

/* The text of a .mission file:
 *   multimission  truthy for a file of several missions: version 4.0.0 and a
 *                 meta line before the first item of each mission
 *   center        { lon, lat, zoom } of the map; lon and lat in 1e-7 degrees,
 *                 written rounded to 1e-7 degrees
 *   home          { lon, lat } in 1e-7 degrees
 *   items         in mission order: { number, action, lat, lon, alt, p1, p2, p3, flag };
 *                 number counts from 1 across all missions, a JUMP's p1 is 1-based
 *                 within its mission; flag 0xA5 ends a mission and the numbers
 *                 written restart from 1 after it
 *   approaches    { index, number, approachAltAsl, landAltAsl, approachDirection,
 *                 landHeading1, landHeading2, isSeaLevelRef }; only those with a
 *                 landing heading are written */
export function missionToXml({ multimission, center, home, items, approaches }) {
    let version = multimission ? '4.0.0' : '2.3-pre8';
    var data = {
        'version': { $: { 'value': version } },
        'mwp': { $: { 'cx': (Math.round(center.lon) / 10000000),
                      'cy': (Math.round(center.lat) / 10000000),
                      'home-x' : home.lon / 10000000,
                      'home-y' : home.lat / 10000000,
                      'zoom': center.zoom } },
        'missionitem': [],
        'fwapproach': []
    };

    let missionStart = 0;
    let missionNumber = 1;
    items.forEach(function (item) {
        if (item.number - missionStart == 1 && multimission) {
            let meta = {$:{
                    'mission': missionNumber
                }};
            data.missionitem.push(meta);
        }
        var point = { $: {
                    'no': item.number - missionStart,
                    'action': MWNP.WPTYPE.REV[item.action],
                    'lat': item.lat / 10000000,
                    'lon': item.lon / 10000000,
                    'alt': (item.alt / 100),
                    'parameter1': item.p1,
                    'parameter2': item.p2,
                    'parameter3': item.p3,
                    'flag': item.flag,
                } };
        data.missionitem.push(point);

        if (item.flag == 0xA5) {
            missionStart = item.number;
            missionNumber ++;
        }
    });
    approaches.forEach(function (approach) {
        if (approach.landHeading1 != 0 || approach.landHeading2 != 0) {
            var entry = { $: {
                'index': approach.index,
                'no': approach.number,
                'approach-alt': approach.approachAltAsl,
                'land-alt': approach.landAltAsl,
                'approach-direction': approach.approachDirection == 0 ? 'left' : 'right',
                'landheading1': approach.landHeading1,
                'landheading2': approach.landHeading2,
                'sealevel-ref': approach.isSeaLevelRef ? 'true' : 'false'
            }};
            data.fwapproach.push(entry);
        }
    });

    var builder = new xml2js.Builder({ 'rootName': 'mission', 'renderOpts': { 'pretty': true, 'indent': '\t', 'newline': '\n' } });
    var xml = builder.buildObject(data);
    return xml.replace(/missionitem mission/g, 'meta mission');
}

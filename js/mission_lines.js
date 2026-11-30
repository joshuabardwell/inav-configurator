'use strict';

/*
 * What the Mission Planner draws on the 2D map between and beside the waypoints:
 * the lines from one map point to the next, styled by the SET_POI and SET_HEAD in
 * force, the JUMP lines, and the RTH, heading and landing-approach marks that are
 * painted in the same pass.
 *
 * Pure module: no DOM, no map library, no flight controller state. It takes the
 * waypoints in storage order (WaypointCollection.get()) and returns plain items in
 * the order the tab paints them. Positions are in 1e-7 degrees, as the waypoints
 * hold them; the caller converts them for its own map.
 *
 * A line item is one paintLine call of tabs/mission_control.js:
 *   { kind, from, to, pos2ID, color, lineDash, text, selection, arrow }
 * from and to are { number, lat, lon } of the two ends (storage numbers), or null
 * when the old code had no point there (a JUMP with no map point before it in its
 * mission, or a JUMP to a number that is not in the list). pos2ID is the number
 * the line's layer is known by: the far end of a leg, the JUMP itself for a jump.
 * A heading line also carries heading (the SET_HEAD's p1 as text); a jump line
 * carries target (the storage number it goes to) and repeat (its p2).
 * The other items, which the tab paints in the same pass:
 *   { kind: 'rthMarker', at, parentLayerNumber }
 *   { kind: 'headingMarker', at, parentLayerNumber, heading }   heading: p1 as stored
 *   { kind: 'landApproach', at, multiMissionIdx }
 * A marker's at is the map point it sits on; the tab draws it only where that
 * point's map coordinate is finite.
 */

import MWNP from './mwnp.js';

export const MapItemKind = Object.freeze({
    LEG: 'leg',                       // plain blue line
    POI: 'poi',                       // orange line while a SET_POI is in force
    HEADING: 'heading',               // blue line labelled with the SET_HEAD in force
    JUMP: 'jump',                     // magenta dashed arrow back to the JUMP's target
    RTH_MARKER: 'rthMarker',
    HEADING_MARKER: 'headingMarker',
    LAND_APPROACH: 'landApproach',
});

const LINE_KINDS = [MapItemKind.LEG, MapItemKind.POI, MapItemKind.HEADING, MapItemKind.JUMP];

const LEG_COLOR = '#1497f1';
const POI_COLOR = '#ffb725';
const JUMP_COLOR = '#e935d6';
const END_OF_MISSION = 0xA5;

function endOf(waypoint) {
    return { number: waypoint.getNumber(), lat: waypoint.getLat(), lon: waypoint.getLon() };
}

function line(kind, from, to, pos2ID, color, lineDash, text, selection, arrow) {
    return { kind, from, to, pos2ID, color, lineDash, text, selection, arrow };
}

/* The waypoint with storage number `number`, as WaypointCollection.getWaypoint finds it. */
function waypointNumbered(waypoints, number) {
    for (const index in waypoints) {
        if (Object.prototype.hasOwnProperty.call(waypoints, index) && waypoints[index].getNumber() == number) {
            return waypoints[index];
        }
    }
    return undefined;
}

/* Everything repaintLine4Waypoints paints for these waypoints, in painting order. */
export function missionMapItems(waypoints) {
    const items = [];
    let previous = null;              // the last map point of this mission the line passed through
    let previousLayerNumber = -1;
    let poiCount = 0;                 // SET_POIs so far, across all missions
    let heading;                      // p1 of the SET_HEAD in force, as text
    let firstOfMission = 0;           // storage number a JUMP's p1 counts from
    let poiActive = false;
    let headingActive = false;

    const endMission = (waypoint) => {
        previous = null;
        poiActive = false;
        headingActive = false;
        firstOfMission = waypoint.getNumber() + 1;
    };

    waypoints.forEach(function (waypoint) {
        const action = waypoint.getAction();
        if (!waypoint.isAttached()) {
            if (action == MWNP.WPTYPE.SET_POI) {
                // The POI is not a point of the line: it styles the legs after it.
                poiCount++;
                poiActive = true;
                headingActive = false;
            } else {
                const here = endOf(waypoint);
                const number = waypoint.getNumber();
                if (previous !== null && !poiActive && !headingActive) {
                    items.push(line(MapItemKind.LEG, previous, here, number, LEG_COLOR, 0, '', true, false));
                } else if (previous !== null && poiActive && !headingActive) {
                    // The dash changes with each new POI: solid after the 1st, 3rd...
                    items.push(line(MapItemKind.POI, previous, here, number, POI_COLOR, poiCount % 2 == 0 ? 5 : 0, '', true, false));
                } else if (previous !== null && !poiActive && headingActive) {
                    const item = line(MapItemKind.HEADING, previous, here, number, LEG_COLOR, 0, String(heading) + '°', true, false);
                    item.heading = heading;
                    items.push(item);
                }

                if (waypoint.getEndMission() == END_OF_MISSION) {
                    endMission(waypoint);
                } else {
                    previous = here;
                    previousLayerNumber = waypoint.getLayerNumber();
                }
            }
        } else {
            if (action == MWNP.WPTYPE.RTH && previous !== null) {
                items.push({ kind: MapItemKind.RTH_MARKER, at: previous, parentLayerNumber: previousLayerNumber });
            } else if (action == MWNP.WPTYPE.JUMP) {
                const target = firstOfMission + waypoint.getP1();
                const targetWaypoint = waypointNumbered(waypoints, target);
                const repeat = waypoint.getP2();
                const item = line(MapItemKind.JUMP, previous, targetWaypoint ? endOf(targetWaypoint) : null, waypoint.getNumber(),
                    JUMP_COLOR, 5, 'Repeat x' + (repeat == -1 ? ' infinite' : String(repeat)), false, true);
                item.target = target;
                item.repeat = repeat;
                items.push(item);
            } else if (action == MWNP.WPTYPE.SET_HEAD) {
                // -1 ends the heading (and any POI); another value starts one, which also ends a POI.
                const p1 = waypoint.getP1();
                if (p1 == -1) {
                    poiActive = false;
                    headingActive = false;
                    heading = 'undefined';
                } else if (p1 !== undefined && p1 != -1) {
                    poiActive = false;
                    headingActive = true;
                    heading = String(p1);
                    if (previous !== null) {
                        items.push({ kind: MapItemKind.HEADING_MARKER, at: previous, parentLayerNumber: previousLayerNumber, heading: p1 });
                    }
                }
            }

            if (waypoint.getEndMission() == END_OF_MISSION) {
                endMission(waypoint);
            }
        }
        if (action == MWNP.WPTYPE.LAND) {
            items.push({ kind: MapItemKind.LAND_APPROACH, at: endOf(waypoint), multiMissionIdx: waypoint.getMultiMissionIdx() });
        }
    });
    return items;
}

/* Only the lines of missionMapItems: one item per paintLine call, in painting order. */
export function missionMapLines(waypoints) {
    return missionMapItems(waypoints).filter(item => LINE_KINDS.includes(item.kind));
}

'use strict';

/*
 * Moving one waypoint between the two altitude datums of a mission: above sea
 * level (P3 bit 0 set) and relative to home.
 *
 * Pure module: numbers in, numbers out. Altitudes are in cm; the ground
 * elevations handed in are in metres, as the elevation lookup gives them.
 */

/* The waypoint's altitude on its new datum, keeping the ground clearance it was
   given, in whole centimetres as the wire record holds it. Relative to home it is
   measured from the home elevation; when that is not known (not a number) the
   waypoint's own ground stands in for it. */
export function altitudeOnDatumCm(toAbsolute, groundClearanceCm, elevationAtWP, elevationAtHome) {
    if (toAbsolute) {
        return Math.round(groundClearanceCm + elevationAtWP * 100);
    }
    if (isNaN(elevationAtHome)) {
        elevationAtHome = elevationAtWP;
    }
    return Math.round(groundClearanceCm + 100 * (elevationAtWP - elevationAtHome));
}

/* A landing's approach and landing altitudes when its waypoint changes datum.
   approach is { approachAltAsl, landAltAsl, isSeaLevelRef, elevation } (cm;
   elevation is the ground the altitudes were measured over when they were held
   against the sea). Returns the same fields for the new datum, measured over
   the waypoint's ground (elevationAtWP, metres). The two altitudes are whole
   centimetres, as the approach record holds them; elevation is the ground as
   given (it stays in the planner and is not sent). */
export function landingApproachOnDatum(approach, toAbsolute, elevationAtWP) {
    let oldElevation = 0;
    if (approach.isSeaLevelRef) {
        oldElevation = approach.elevation;
    }

    let approachAltAsl, landAltAsl;
    if (toAbsolute) {
        approachAltAsl = approach.approachAltAsl - oldElevation + elevationAtWP * 100;
        landAltAsl = approach.landAltAsl - oldElevation + elevationAtWP * 100;
    } else {
        approachAltAsl = approach.approachAltAsl - elevationAtWP * 100;
        landAltAsl = approach.landAltAsl - elevationAtWP * 100;
    }
    return {
        approachAltAsl: Math.round(approachAltAsl),
        landAltAsl: Math.round(landAltAsl),
        elevation: elevationAtWP * 100,
        isSeaLevelRef: toAbsolute ? 1 : 0
    };
}

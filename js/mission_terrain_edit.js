'use strict';

/*
 * Rules for editing a waypoint's terrain options: which minimum heights above
 * ground may be typed, and when Follow may be chosen.
 *
 * Pure module: no DOM. The refusals are message keys of locale/en/messages.json;
 * the caller shows them.
 */

import { MIN_AGL_HIGHEST_M, MIN_AGL_LOWEST_M, TerrainMode } from './mission_terrain.js';

/* A minimum height above ground (metres) the planner and terrain_nav_min_agl accept. */
export function minAglInRange(metres) {
    return Number.isFinite(metres) && metres >= MIN_AGL_LOWEST_M && metres <= MIN_AGL_HIGHEST_M;
}

/* Why the requested terrain mode may not be set on a waypoint, or null when it may.
   Follow stores an altitude worked out from the ground height at the waypoint, so that
   height has to come from the data the flight controller uses (fromTerrainFile: the
   waypoint's elevation came from a .TER file); a relative altitude also needs the home
   elevation (homeKnown). seaLevel: the waypoint's altitude is above sea level. */
export function terrainModeRefusal(mode, fromTerrainFile, seaLevel, homeKnown) {
    if (mode !== TerrainMode.FOLLOW) return null;
    if (!fromTerrainFile) return 'missionTerrainFollowNeedsTerrain';
    if (!seaLevel && !homeKnown) return 'missionTerrainFollowNeedsHome';
    return null;
}

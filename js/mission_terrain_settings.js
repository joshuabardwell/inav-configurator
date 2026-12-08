'use strict';

/*
 * The flight controller's settings behind the terrain analysis, and the default minimum
 * height above ground: how the Mission Control tab turns what the flight controller
 * answers into the numbers the analysis takes, and when a changed default minimum is
 * written back to it.
 *
 * Pure module: no DOM, no MSP. The caller reads the settings (as text for a lookup
 * setting, a number otherwise) and hands them in; a setting the flight controller did not
 * answer is null or left out, and the planner's default stands for it.
 */

import { FirmwareDefaults } from './mission_sim.js';
import { MIN_AGL_DEFAULT_M } from './mission_terrain.js';
import { minAglInRange } from './mission_terrain_edit.js';
import { TurnMode } from './mission_turn.js';

/* The simulation's cruise speed when the flight controller gives none (m/s). */
export const DEFAULT_SPEED_MS = 15;

/* The settings the analysis reads, in the order the tab asks for them. */
export const TERRAIN_ANALYSIS_SETTINGS = Object.freeze([
    'nav_fw_bank_angle',            // bank asked for, degrees
    'max_angle_inclination_rll',    // bank ceiling, decidegrees
    'nav_wp_radius',                // cm
    'fw_reference_airspeed',        // cm/s
    'terrain_nav_min_agl',          // cm (this fork only)
    'terrain_nav_lookahead',        // m (this fork only)
    'nav_fw_auto_climb_rate',       // cm/s
    'nav_fw_alt_control_response',  // percent
    'nav_fw_wp_turn_mode',          // lookup table text
    'nav_fw_wp_tracking_accuracy',  // m, 0 = off
    'nav_fw_wp_tracking_max_angle', // degrees
    'nav_fw_wp_turn_max_lead_time'  // ms
]);

/* A setting's value as a whole number, as the tab reads one (parseInt), or null. */
function wholeNumber(value) {
    if (value === null || value === undefined) return null;
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? n : null;
}

const positive = value => {
    const n = wholeNumber(value);
    return n !== null && n > 0 ? n : null;
};

/* What the flight controller's answers set. values: { settingName: value } for the names in
   TERRAIN_ANALYSIS_SETTINGS (null or missing = not answered); cacheBlocks: the terrain
   cache size from the fork's terrain status, or null. Returns only what the flight
   controller gave:
     { bankAngleDeg?, bankCeilingDeg?, wpRadiusCm?, speedMs?, minAglM?,
       params: { lookaheadM?, climbRateMs?, altResponse?, cacheBlocks? },
       turn: { turnMode?, tracking?, trackMaxAngleDeg?, maxLeadMs? } }
   The rules are the tab's load chain's: a zero or missing value keeps the default, except
   the bank angle, the waypoint radius and the lookahead, which keep any number given. */
export function terrainSettingsFromFc(values = {}, cacheBlocks = null) {
    const out = { params: {}, turn: {} };
    const v = name => values[name];

    const bank = wholeNumber(v('nav_fw_bank_angle'));
    if (bank !== null) out.bankAngleDeg = bank;
    const ceiling = positive(v('max_angle_inclination_rll'));
    if (ceiling !== null) out.bankCeilingDeg = ceiling / 10;
    const radius = wholeNumber(v('nav_wp_radius'));
    if (radius !== null) out.wpRadiusCm = radius;
    const airspeed = positive(v('fw_reference_airspeed'));
    if (airspeed !== null) out.speedMs = Math.round(airspeed / 100);
    const minAgl = positive(v('terrain_nav_min_agl'));
    if (minAgl !== null) out.minAglM = minAgl / 100;

    const lookahead = wholeNumber(v('terrain_nav_lookahead'));
    if (lookahead !== null) out.params.lookaheadM = lookahead;
    const climb = positive(v('nav_fw_auto_climb_rate'));
    if (climb !== null) out.params.climbRateMs = climb / 100;
    const response = positive(v('nav_fw_alt_control_response'));
    if (response !== null) out.params.altResponse = response / 100;
    if (Number.isFinite(cacheBlocks) && cacheBlocks > 0) out.params.cacheBlocks = cacheBlocks;

    const turnModeName = String(v('nav_fw_wp_turn_mode') ?? '').toUpperCase();
    if (turnModeName in TurnMode) out.turn.turnMode = TurnMode[turnModeName];
    const tracking = wholeNumber(v('nav_fw_wp_tracking_accuracy'));
    if (tracking !== null) out.turn.tracking = tracking > 0;
    const maxAngle = positive(v('nav_fw_wp_tracking_max_angle'));
    if (maxAngle !== null) out.turn.trackMaxAngleDeg = maxAngle;
    const lead = positive(v('nav_fw_wp_turn_max_lead_time'));
    if (lead !== null) out.turn.maxLeadMs = lead;
    return out;
}

/* The settings analyseTerrainRoute takes ({ speedMs, turnSettings, globalMinM, params }),
   from terrainSettingsFromFc()'s result (or {} when no flight controller answered) and the
   default minimum (defaultMinAgl().globalMinM). The tab's terrainParams() and
   turnSettings(): the bank is the tighter of the bank asked for and the ceiling. */
export function analysisSettings(fc = {}, globalMinM = MIN_AGL_DEFAULT_M) {
    const bankAngleDeg = fc.bankAngleDeg ?? FirmwareDefaults.bankAngleDeg;
    const bankCeilingDeg = fc.bankCeilingDeg ?? 0;
    const wpRadiusCm = fc.wpRadiusCm ?? FirmwareDefaults.waypointRadiusCm;
    const speedMs = fc.speedMs ?? DEFAULT_SPEED_MS;
    const ceilingBinds = bankCeilingDeg > 0 && bankCeilingDeg < bankAngleDeg;
    return {
        speedMs,
        turnSettings: {
            ...(fc.turn || {}),
            bankDeg: ceilingBinds ? bankCeilingDeg : bankAngleDeg,
            wpRadiusM: wpRadiusCm / 100
        },
        globalMinM,
        params: { ...(fc.params || {}), speedMs }
    };
}

/* The default minimum height above ground: the flight controller's terrain_nav_min_agl
   when it gave one (fcMinM, metres), else the planner's stored copy (storedM) when that is
   in range, else MIN_AGL_DEFAULT_M. Returns { globalMinM, minFromFc }. */
export function defaultMinAgl({ fcMinM = null, storedM = null } = {}) {
    if (Number.isFinite(fcMinM) && fcMinM > 0) return { globalMinM: fcMinM, minFromFc: true };
    const stored = Number(storedM);
    return { globalMinM: storedM !== null && minAglInRange(stored) ? stored : MIN_AGL_DEFAULT_M, minFromFc: false };
}

/* A default minimum typed by the user. typed: the number typed; currentM: the default in
   use; minFromFc: it came from the flight controller; connected: a flight controller is
   connected now. Returns { refused: true } when the number is out of range (nothing
   changes), else { refused: false, metres (whole), changed, writeToFc }: writeToFc when it
   changed and the connected flight controller supplied the setting. The caller keeps
   `metres` as its stored copy either way, and after writing it to the flight controller
   saves the EEPROM. */
export function defaultMinAglChange({ typed, currentM, minFromFc = false, connected = false }) {
    const n = Number(typed);
    if (!minAglInRange(n)) return { refused: true };
    const metres = Math.round(n);
    const changed = metres !== currentM;
    return { refused: false, metres, changed, writeToFc: changed && !!minFromFc && !!connected };
}

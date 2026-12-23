import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildCopernicusGrid, ensureCopernicusCellData, hgtElevation, SRTM_GRID, COPERNICUS_GRID
} from '../js/terrain_elevation.js';

// The east and south edges of a Copernicus cell (grid column and row 3600) belong
// to its neighbour tiles. These tests build grids from stand-in tiles handed over
// in imgCache, so nothing is downloaded: an entry { image, full: true } is a tile
// held whole, and null is a tile that does not exist.

/* A tile whose height at (row, col) is heightAt(row, col); 3600 wide unless told. */
function tile(heightAt, width = COPERNICUS_GRID) {
    return {
        image: {
            getWidth: () => width,
            getHeight: () => COPERNICUS_GRID,
            readRasters: async ({ window: [x0, y0, x1, y1] }) => {
                const out = new Float32Array((x1 - x0) * (y1 - y0));
                let k = 0;
                for (let r = y0; r < y1; r++) {
                    for (let c = x0; c < x1; c++) out[k++] = heightAt(r, c);
                }
                return [out];
            }
        },
        full: true
    };
}

const flat = (h) => tile(() => h);
const at = (view, row, col) => view.getInt16((row * SRTM_GRID + col) * 2, false);
const METRE_LAT = 1 / 111320;

test('an edge with no neighbour tile repeats the cell\'s own last row and column', async () => {
    // Heights that differ along both edges, so a copy from the wrong place shows.
    const own = tile((r, c) => 1000 + (r % 7) * 10 + (c % 5));
    const imgCache = { '47_8': own, '47_9': null, '46_8': null, '46_9': null };
    const view = await buildCopernicusGrid(47, 8, 0, COPERNICUS_GRID, 0, COPERNICUS_GRID, imgCache, { full: true });
    for (const r of [0, 1, 1800, 3598, 3599]) {
        assert.equal(at(view, r, 3600), at(view, r, 3599), `east edge, row ${r}`);
        assert.equal(at(view, r, 3600), 1000 + (r % 7) * 10 + (3599 % 5));
    }
    for (const c of [0, 1, 1800, 3598, 3599]) {
        assert.equal(at(view, 3600, c), at(view, 3599, c), `south edge, column ${c}`);
        assert.equal(at(view, 3600, c), 1000 + (3599 % 7) * 10 + (c % 5));
    }
    assert.equal(at(view, 3600, 3600), Math.max(at(view, 3600, 3599), at(view, 3599, 3600)), 'the corner');
});

test('an edge whose neighbour tile exists is still that neighbour\'s', async () => {
    const imgCache = { '47_8': flat(2000), '47_9': flat(1500), '46_8': flat(1200), '46_9': flat(900) };
    const view = await buildCopernicusGrid(47, 8, 0, COPERNICUS_GRID, 0, COPERNICUS_GRID, imgCache, { full: true });
    assert.equal(at(view, 0, 3600), 1500);
    assert.equal(at(view, 3599, 3600), 1500);
    assert.equal(at(view, 3600, 0), 1200);
    assert.equal(at(view, 3600, 3599), 1200);
    assert.equal(at(view, 3600, 3600), 900);
    assert.equal(at(view, 1800, 1800), 2000);
});

test('one missing neighbour: the other edge and the corner keep their own sources', async () => {
    // no east tile, but a south and a south-east one
    let imgCache = { '47_8': flat(2000), '47_9': null, '46_8': flat(1200), '46_9': flat(900) };
    let view = await buildCopernicusGrid(47, 8, 0, COPERNICUS_GRID, 0, COPERNICUS_GRID, imgCache, { full: true });
    assert.equal(at(view, 100, 3600), 2000);
    assert.equal(at(view, 3600, 100), 1200);
    assert.equal(at(view, 3600, 3600), 900);
    // no south or south-east tile, but an east one: the corner takes the higher edge neighbour
    imgCache = { '47_8': flat(2000), '47_9': flat(1500), '46_8': null, '46_9': null };
    view = await buildCopernicusGrid(47, 8, 0, COPERNICUS_GRID, 0, COPERNICUS_GRID, imgCache, { full: true });
    assert.equal(at(view, 100, 3600), 1500);
    assert.equal(at(view, 3600, 100), 2000);
    assert.equal(at(view, 3600, 3600), 2000);
});

test('a 2000 m plateau with no east or south neighbour reads 2000 m right up to both edges', async () => {
    // The case of the 2026-12-23 review: with the edge left at 0 the ground read 177 m at
    // 1 m from the east edge and 1269 m at 20 m.
    const imgCache = { '47_8': flat(2000), '47_9': null, '48_8': null, '48_9': null, '46_8': null, '46_9': null };
    const grids = await ensureCopernicusCellData(47, 8, {}, imgCache, null, null);
    assert.deepEqual(Object.keys(grids), ['47_8'], 'no neighbour strips');
    const metreLon = METRE_LAT / Math.cos(47.5 * Math.PI / 180);
    for (const m of [0.5, 1, 5, 10, 20, 30, 40, 100]) {
        assert.equal(hgtElevation(grids, 47, 8, 47.5, 9 - m * metreLon), 2000, `${m} m from the east edge`);
        assert.equal(hgtElevation(grids, 47, 8, 47 + m * METRE_LAT, 8.5), 2000, `${m} m from the south edge`);
    }
    // past the edge the .TER block grid still asks: it gets the edge, not sea level
    assert.equal(hgtElevation(grids, 47, 8, 47.5, 9 + 500 * metreLon), 2000);
    assert.equal(hgtElevation(grids, 47, 8, 47 + 0.5 * METRE_LAT, 9 - 0.5 * metreLon), 2000, 'the south-east corner');
});

test('a neighbour\'s strip gets the same treatment on its own south edge', async () => {
    // The east neighbour exists but the tile south of it does not: its strip's row 3600
    // (read near the south end of the margin east of the cell) repeats its row 3599.
    const imgCache = { '47_8': flat(2000), '47_9': flat(1500), '48_8': null, '48_9': null, '46_8': null, '46_9': null };
    const grids = await ensureCopernicusCellData(47, 8, {}, imgCache, null, null);
    assert.ok(grids['47_9'], 'the east strip');
    assert.equal(hgtElevation(grids, 47, 8, 47 + 0.5 * METRE_LAT, 9.0005), 1500);
});

test('a narrow polar-band tile repeats its edges the same way', async () => {
    // 60-70 degrees: tiles are 1800 px wide and the grid columns are interpolated
    const imgCache = { '64_-22': tile(() => 700, 1800), '64_-21': null, '63_-22': null, '63_-21': null };
    const view = await buildCopernicusGrid(64, -22, 0, COPERNICUS_GRID, 0, COPERNICUS_GRID, imgCache, { full: true });
    assert.equal(at(view, 10, 3599), 700);
    assert.equal(at(view, 10, 3600), 700);
    assert.equal(at(view, 3600, 10), 700);
    assert.equal(at(view, 3600, 3600), 700);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { folderBlockState, folderClearQuestion } from '../js/folder_block.js';

test('the count line and the greyed-out links follow the same rules for both kinds', () => {
    for (const kind of ['terrain', 'imagery']) {
        const none = folderBlockState(kind, { isDefault: true, files: 0, bytes: 0 });
        assert.equal(none.clearOff, true, kind);
        assert.equal(none.defaultOff, true, kind);
        const some = folderBlockState(kind, { isDefault: false, files: 11, bytes: 370e6 });
        assert.equal(some.clearOff, false, kind);
        assert.equal(some.defaultOff, false, kind);
        // Unknown (still reading): no line, Clear greyed out.
        const unknown = folderBlockState(kind, { isDefault: false, files: null, bytes: null });
        assert.equal(unknown.countText, '', kind);
        assert.equal(unknown.clearOff, true, kind);
    }
});

test('count lines', () => {
    const t = (kind, files, bytes) => folderBlockState(kind, { isDefault: true, files, bytes }).countText;
    assert.equal(t('terrain', 0, 0), 'No terrain files yet.');
    assert.equal(t('terrain', 1, 33e6), '1 terrain file, 33 MB.');
    assert.equal(t('terrain', 11, 370e6), '11 terrain files, 370 MB.');
    assert.equal(t('terrain', 26464, 642.1e9), '26,464 terrain files, 642.1 GB.');
    assert.equal(t('imagery', 0, 0), 'No imagery yet.');
    assert.equal(t('imagery', 1, 20e3), '1 imagery file, 20 KB.');
    assert.equal(t('imagery', 534, 10e6), '534 imagery files, 10 MB.');
    assert.throws(() => folderBlockState('maps', { files: 1 }), /unknown folder kind/);
});

test('Clear asks with the count, the size and the folder', () => {
    const q = folderClearQuestion('terrain', { files: 11, bytes: 370e6, dir: 'C:\\T' });
    assert.match(q, /^Delete 11 terrain files \(370 MB\) from this folder\?\nC:\\T\n/);
    assert.match(q, /downloads the elevation data again/);
    assert.match(q, /Other files in the folder are kept/);
    assert.match(folderClearQuestion('terrain', { files: 1, bytes: 33e6, dir: 'D' }), /^Delete 1 terrain file \(33 MB\)/);
    assert.equal(folderClearQuestion('imagery', { files: 534, bytes: 10e6, dir: 'C:\\I' }),
        'Delete all map imagery (534 files, 10 MB) from this folder?\nC:\\I');
});

// ─── The three folder blocks look and work alike ───────────────────────────
// Map Generator: terrain and imagery folders; Mission Control: terrain folder.
// Read from the tabs' HTML and JS as they are on disk.
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const messages = JSON.parse(read('locale/en/messages.json'));

// The markup of the element with this id, up to its closing tag.
function elementById(html, id) {
    const start = html.indexOf(`id="${id}"`);
    assert.ok(start >= 0, `no element with id ${id}`);
    const open = html.lastIndexOf('<', start);
    const tag = html.slice(open + 1).match(/^\w+/)[0];
    const re = new RegExp(`<${tag}\\b|</${tag}>`, 'g');
    re.lastIndex = open;
    let depth = 0;
    for (let m; (m = re.exec(html));) {
        depth += m[0].startsWith('</') ? -1 : 1;
        if (depth === 0) return html.slice(open, re.lastIndex);
    }
    throw new Error(`unclosed element ${id}`);
}

// From the path link on: each element as "tag.class", links with their text
// (from data-i18n), and the id of every link.
function blockShape(block) {
    const from = block.indexOf('terrainFolder-path');
    const body = block.slice(block.lastIndexOf('<', from));
    const shape = [];
    const ids = [];
    for (const m of body.matchAll(/<(a|span|div)\b([^>]*)>/g)) {
        const attrs = m[2];
        const cls = (attrs.match(/class="([^"]*)"/) || [])[1] || '';
        const id = (attrs.match(/id="([^"]*)"/) || [])[1];
        let item = m[1] + (cls ? '.' + cls.split(/\s+/).join('.') : '');
        if (m[1] === 'a') {
            const key = (attrs.match(/data-i18n="([^"]*)"/) || [])[1];
            if (key) item += `"${messages[key]?.message}"`;
            if (/data-i18n_title="/.test(attrs)) item += '[choose another folder]';
            ids.push(id);
        }
        shape.push(item);
    }
    return { shape, ids };
}

const BLOCKS = [
    { name: 'Map Generator terrain', html: 'tabs/map_generator.html', js: 'tabs/map_generator.js', id: 'mapgen_terrain_folder_box' },
    { name: 'Map Generator imagery', html: 'tabs/map_generator.html', js: 'tabs/map_generator.js', id: 'mapgen_imagery_folder_box' },
    { name: 'Mission Control terrain', html: 'tabs/mission_control.html', js: 'tabs/mission_control.js', id: 'MPterrainFolderRow' },
];

test('the three folder blocks have the same layout', () => {
    const expected = [
        'a.terrainFolder-path[choose another folder]',
        'div.terrainFolder-actions',
        'a"Restore default"', 'span.terrainFolder-sep', 'a"Open folder"', 'span.terrainFolder-sep', 'a"Clear"',
        'div.terrainFolder-count',
    ];
    for (const b of BLOCKS) {
        assert.deepEqual(blockShape(elementById(read(b.html), b.id)).shape, expected, b.name);
    }
});

test('every link in the folder blocks has a click handler, and the count and greyed-out links come from folder_block.js', () => {
    for (const b of BLOCKS) {
        const js = read(b.js);
        const { ids } = blockShape(elementById(read(b.html), b.id));
        assert.equal(ids.length, 4, b.name);
        for (const id of ids) {
            assert.ok(id, `${b.name}: a link without an id`);
            assert.ok(js.includes(`$('#${id}').on('click'`), `${b.name}: #${id} has no click handler`);
        }
        assert.match(js, /from '\.\/\.\.\/js\/folder_block\.js'/, b.name);
        assert.match(js, /folderClearQuestion\(/, b.name);
    }
    // Each block's count line, "Restore default" and "Clear" are set from one folderBlockState() result.
    const mg = read('tabs/map_generator.js');
    assert.equal((mg.match(/folderBlockState\('terrain'/g) || []).length, 1);
    assert.equal((mg.match(/folderBlockState\('imagery'/g) || []).length, 1);
    assert.equal((read('tabs/mission_control.js').match(/folderBlockState\('terrain'/g) || []).length, 1);
});

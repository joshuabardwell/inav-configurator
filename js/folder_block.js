'use strict';

/*
 * The folder blocks: "Terrain files stored in:" and "Map imagery stored in:" in
 * the Map Generator, and the terrain folder in Mission Control. Each shows the
 * folder's path (the link that chooses another folder), then
 * "Restore default | Open folder | Clear", then a count line. The look is in
 * main.css (terrainFolder-*); what each block shows comes from here, so all of
 * them read and behave the same. DOM-free: tests/folder-block.test.mjs.
 */

import { formatBytes } from './offline_regions.js';

// What the count line calls the files, one and many, and the line for none.
const KINDS = {
    terrain: { one: 'terrain file', many: 'terrain files', none: 'No terrain files yet.' },
    imagery: { one: 'imagery file', many: 'imagery files', none: 'No imagery yet.' },
};

/*
 * kind: 'terrain' or 'imagery'. isDefault: the default folder is the active one.
 * files, bytes: what the folder holds (null while unknown).
 * Returns { countText, defaultOff, clearOff }: the count line, and whether
 * "Restore default" and "Clear" are greyed out.
 */
export function folderBlockState(kind, { isDefault, files, bytes }) {
    const words = KINDS[kind];
    if (!words) throw new Error('unknown folder kind: ' + kind);
    const known = Number.isFinite(files);
    const count = known ? files : 0;
    let countText = '';
    if (known) {
        countText = count === 0
            ? words.none
            : `${count.toLocaleString('en-US')} ${count === 1 ? words.one : words.many}, ${formatBytes(bytes || 0)}.`;
    }
    return { countText, defaultOff: Boolean(isDefault), clearOff: count === 0 };
}

/* The question asked before Clear deletes anything. */
export function folderClearQuestion(kind, { files, bytes, dir }) {
    if (kind === 'terrain') {
        return `Delete ${files.toLocaleString('en-US')} terrain file${files === 1 ? '' : 's'} (${formatBytes(bytes || 0)}) from this folder?\n${dir}\n\n` +
            'Building them again downloads the elevation data again. Other files in the folder are kept.';
    }
    if (kind === 'imagery') {
        return `Delete all map imagery (${files.toLocaleString('en-US')} file${files === 1 ? '' : 's'}, ${formatBytes(bytes || 0)}) from this folder?\n${dir}`;
    }
    throw new Error('unknown folder kind: ' + kind);
}

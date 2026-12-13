// File helpers for the Map Generator's offline data folder (map imagery) and
// the copies to the SD card. Runs in the Electron main process so large downloads
// stream straight to disk instead of passing through the renderer. No Electron
// imports: tests/offline-store.test.mjs runs it under plain node.

import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, rename, rm, rmdir, stat, statfs, readdir, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';

let controller = new AbortController();

// Aborts every download in flight. New downloads after this call run normally.
export function abortDownloads() {
    controller.abort();
    controller = new AbortController();
}

async function exists(file) {
    try {
        await stat(file);
        return true;
    } catch {
        return false;
    }
}

// Creates dir and its parents if they are missing. On Windows mkdir throws
// EPERM for a drive root ("J:\") even with { recursive: true }, which made
// every copy to an SD card's root fail. So when mkdir throws and the folder is
// there anyway, carry on: the write that follows reports any real problem.
// `fs` is only replaced by tests.
export async function makeDir(dir, fs = { mkdir, stat }) {
    try {
        await fs.mkdir(dir, { recursive: true });
    } catch (err) {
        let isFolder = false;
        try {
            isFolder = (await fs.stat(dir)).isDirectory();
        } catch { /* not there: the mkdir error stands */ }
        if (!isFolder) throw err;
    }
}

// Makes sure the folder that will hold `file` exists.
export function ensureParentDir(file, fs) {
    return makeDir(path.dirname(file), fs);
}

// Downloads url to dest through dest.part, renamed into place only when the
// whole body arrived (and matches Content-Length when the server sends one), so
// a stopped run never leaves a truncated file that a later run would trust.
// Returns { status, bytes } where status is the HTTP status, 'exists' when
// skipIfExists found the file, or 'error' with a message.
export async function downloadToFile(url, dest, opts = {}) {
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) {
        return { status: 'error', error: 'only https URLs are allowed' };
    }
    if (opts.skipIfExists && await exists(dest)) {
        return { status: 'exists', bytes: 0 };
    }
    const part = dest + '.part';
    const signal = controller.signal;
    try {
        const resp = await fetch(url, { signal });
        if (!resp.ok) {
            await resp.body?.cancel().catch(() => {});
            return { status: resp.status, bytes: 0 };
        }
        await ensureParentDir(dest);
        await pipeline(Readable.fromWeb(resp.body), createWriteStream(part), { signal });
        const { size } = await stat(part);
        // With a Content-Encoding, fetch decodes the body and Content-Length is
        // the encoded size, so the check only applies to identity responses.
        const encoded = (resp.headers.get('content-encoding') || 'identity') !== 'identity';
        const expected = encoded ? 0 : Number(resp.headers.get('content-length'));
        if (expected && size !== expected) {
            await rm(part, { force: true });
            return { status: 'error', error: `short download: ${size} of ${expected} bytes` };
        }
        await rename(part, dest);
        return { status: resp.status, bytes: size };
    } catch (err) {
        await rm(part, { force: true }).catch(() => {});
        return { status: 'error', error: signal.aborted ? 'aborted' : String(err?.message || err) };
    }
}

// Writes data to dest through dest.part, so a crash mid-write never leaves a
// truncated file in place. Returns false on success, else the error message.
export async function writeFileAtomic(dest, data) {
    const part = dest + '.part';
    try {
        await ensureParentDir(dest);
        await writeFile(part, data);
        await rename(part, dest);
        return false;
    } catch (err) {
        await rm(part, { force: true }).catch(() => {});
        return String(err?.message || err);
    }
}

// Copies src to dest through dest.part, like writeFileAtomic. Used to put .TER
// files from the terrain folder onto an SD card without passing 40 MB through
// the renderer. Returns false on success, else the error message.
export async function copyFileAtomic(src, dest) {
    const part = dest + '.part';
    try {
        await ensureParentDir(dest);
        await copyFile(src, part);
        await rename(part, dest);
        return false;
    } catch (err) {
        await rm(part, { force: true }).catch(() => {});
        return String(err?.message || err);
    }
}

// Makes sure dir exists and is a folder. Returns false on success, else the
// error message. The caller hands dir to the system's file manager, which
// would run a file instead of showing it, so anything but a folder is refused.
export async function ensureFolder(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) return 'not an absolute path';
    try {
        await makeDir(dir);
        const s = await stat(dir);
        return s.isDirectory() ? false : 'not a folder';
    } catch (err) {
        return String(err?.message || err);
    }
}

// Free bytes on the drive holding dir (or its nearest existing parent).
export async function diskFree(dir) {
    let p = path.resolve(dir);
    for (;;) {
        try {
            const s = await statfs(p);
            return s.bavail * s.bsize;
        } catch (err) {
            const parent = path.dirname(p);
            if (parent === p) throw err;
            p = parent;
        }
    }
}

// Lists the files directly inside dir as { name, size }; [] if dir is missing.
// .part files are left out: they are unfinished downloads.
export async function listFiles(dir) {
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    const out = [];
    for (const e of entries) {
        if (!e.isFile() || e.name.endsWith('.part')) continue;
        const { size } = await stat(path.join(dir, e.name));
        out.push({ name: e.name, size });
    }
    return out;
}

// Total size and file count of everything under dir; zeros if it is missing.
export async function dirSize(dir) {
    let bytes = 0;
    let files = 0;
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true, recursive: true });
    } catch {
        return { bytes, files };
    }
    for (const e of entries) {
        if (!e.isFile()) continue;
        try {
            const { size } = await stat(path.join(e.parentPath ?? e.path, e.name));
            bytes += size;
            files++;
        } catch { /* removed while walking */ }
    }
    return { bytes, files };
}

// Map imagery used to be kept in <userData>/offline_terrain/imagery; it is now
// in <userData>/map_imagery/imagery. Moves it once, as one rename of the
// imagery folder (same drive, so it is moved whole or not at all). Nothing is
// moved when the user chose a folder of their own (customDir), when there is
// no old folder, or when the new one already exists. The old offline_terrain
// folder is removed only if the move left it empty.
// Returns 'moved', or why nothing was moved.
export async function moveOldImageryFolder(userData, customDir) {
    if (customDir) return 'custom folder';
    const oldRoot = path.join(userData, 'offline_terrain');
    const oldDir = path.join(oldRoot, 'imagery');
    const newDir = path.join(userData, 'map_imagery', 'imagery');
    if (!await exists(oldDir)) return 'no old folder';
    if (await exists(newDir)) return 'new folder exists';
    try {
        await makeDir(path.dirname(newDir));
        await rename(oldDir, newDir);
    } catch (err) {
        return String(err?.message || err);
    }
    try {
        if ((await readdir(oldRoot)).length === 0) await rmdir(oldRoot);
    } catch { /* left in place */ }
    return 'moved';
}

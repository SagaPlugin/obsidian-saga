import { Platform } from 'obsidian';
import { classifyNameList, type IndividualList } from './name-generator';

export interface NameDirectoryReader {
    entries(path: string): Promise<string[]>;
    read(path: string, fileName: string, signal: AbortSignal): Promise<string>;
    isCsv(fileName: string): boolean;
    /** Bytes on disk, asked before reading so an oversized file is refused unread. */
    size?(path: string, fileName: string): Promise<number>;
}

/** Ceilings far above real name lists (hundreds of files, kilobytes each) that keep a wrong folder from exhausting memory. */
export const NAME_CSV_MAX_FILES = 2000;
export const NAME_CSV_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const NAME_CSV_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const megabytes = (bytes: number) => `${bytes / (1024 * 1024)} MB`;
const tooLarge = () => new Error(`Larger than the ${megabytes(NAME_CSV_MAX_FILE_BYTES)} a name list can be.`);

export interface NameListLoadResult {
    lists: IndividualList[];
    emptyFiles: string[];
}

export function decodeNameCsv(bytes: Uint8Array): string {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new Error('Invalid text encoding. Save the CSV as UTF-8.'); }
}

/** The only Node boundary. Never evaluated on startup, in Settings, or on mobile. */
function desktopReader(): NameDirectoryReader {
    if (!Platform.isDesktop) { throw new Error('External name lists require Obsidian desktop.'); }
    if (!Platform.isDesktopApp) throw new Error('External name lists require Obsidian desktop.');
    // Keep these requires inside the capability guard; static imports would break mobile startup.
    // Obsidian evaluates plugins as CommonJS; keep its host require rather than relying on an ESM import callback.
    const fs = require('node:fs/promises') as typeof import('node:fs/promises');
    const path = require('node:path') as typeof import('node:path');
    return {
        entries: folder => fs.readdir(folder),
        read: async (folder, file, signal) => {
            const bytes = await fs.readFile(path.join(folder, file), { signal });
            // The size was checked before reading; a file that grew since is refused too.
            if (bytes.byteLength > NAME_CSV_MAX_FILE_BYTES) throw tooLarge();
            return decodeNameCsv(bytes);
        },
        isCsv: file => path.extname(file).toLowerCase() === '.csv',
        size: async (folder, file) => (await fs.stat(path.join(folder, file))).size,
    };
}

export async function loadNameLists(folder: string, signal: AbortSignal,
    getReader: () => NameDirectoryReader = desktopReader): Promise<NameListLoadResult> {
    const reader = getReader();
    const lists: IndividualList[] = [];
    const emptyFiles: string[] = [];
    const files = await reader.entries(folder.trim());
    const csvCount = files.filter(fileName => reader.isCsv(fileName)).length;
    if (csvCount > NAME_CSV_MAX_FILES) throw new Error(`This folder has ${csvCount.toLocaleString()} CSV files, more than the ${NAME_CSV_MAX_FILES.toLocaleString()} name lists Saga reads. Choose a folder with only name lists.`);
    let totalBytes = 0;
    for (const fileName of files) {
        signal.throwIfAborted();
        if (!reader.isCsv(fileName)) continue;
        // Intentionally read every matching entry, including directories: any failure rejects the load.
        try {
            if (reader.size) {
                const bytes = await reader.size(folder.trim(), fileName);
                if (bytes > NAME_CSV_MAX_FILE_BYTES) throw tooLarge();
                totalBytes += bytes;
                if (totalBytes > NAME_CSV_MAX_TOTAL_BYTES) throw new Error(`The name lists together pass the ${megabytes(NAME_CSV_MAX_TOTAL_BYTES)} Saga reads at once.`);
            }
            const text = await reader.read(folder.trim(), fileName, signal);
            signal.throwIfAborted();
            const list = classifyNameList(fileName, text);
            if (list) lists.push(list); else emptyFiles.push(fileName);
        } catch (error) {
            signal.throwIfAborted();
            throw new Error(`${fileName}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    signal.throwIfAborted();
    return { lists, emptyFiles };
}

interface DirectoryPicker {
    showOpenDialog(options: { properties: string[] }): Promise<{ canceled: boolean; filePaths: string[] }>;
}

/** Optional host capability; manual path entry is always available. */
export async function browseNameFolder(): Promise<string | null> {
    if (!Platform.isDesktopApp) throw new Error('External name lists require Obsidian desktop. Paste a path to keep it for desktop use.');
    const host = window as Window & { electron?: { remote?: { dialog?: DirectoryPicker } } };
    const dialog = host.electron?.remote?.dialog;
    if (!dialog || typeof dialog.showOpenDialog !== 'function') {
        throw new Error('Native folder picker unavailable. Paste the external folder path manually.');
    }
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
}

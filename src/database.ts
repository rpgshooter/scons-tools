import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

export interface CompileEntry {
    directory: string;
    file: string;
    command?: string;
    arguments?: string[];
}

export function databaseKey(parts: unknown[]): string {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function modifiedTime(file: string): Promise<number | undefined> {
    try {
        return (await fs.stat(file)).mtimeMs;
    } catch {
        return undefined;
    }
}

function samePath(left: string, right: string): boolean {
    return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** Finds the entry of a source file. A folder that doesn't exist here (container builds) counts as the database's own. */
export async function findEntry(database: string, sourceFile: string): Promise<CompileEntry | undefined> {
    const entries = JSON.parse(await fs.readFile(database, 'utf8')) as CompileEntry[];
    const folders = new Map<string, string>();
    for (const entry of entries) {
        let folder = folders.get(entry.directory);
        if (folder === undefined) {
            folder = await modifiedTime(entry.directory) === undefined ? path.dirname(database) : entry.directory;
            folders.set(entry.directory, folder);
        }
        if (samePath(path.resolve(folder, entry.file), sourceFile)) {
            return { ...entry, directory: folder };
        }
    }
    return undefined;
}

function isMicrosoftCompiler(words: string[]): boolean {
    return words.slice(0, 2).some(word => /^(.*[\\/])?(clang-)?cl(\.exe)?$/i.test(word.replace(/"/g, '')));
}

/** The arguments that make a compiler look for errors without writing an object file. */
export function checkOnlyFlag(entry: CompileEntry): string {
    const words = entry.arguments ?? (entry.command ?? '').match(/"[^"]*"|\S+/g) ?? [];
    return isMicrosoftCompiler(words) ? '/Zs' : '-fsyntax-only';
}

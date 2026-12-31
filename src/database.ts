import { createHash } from 'crypto';
import * as fs from 'fs/promises';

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

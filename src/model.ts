import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';


export interface SconsVariable {
    key: string;
    help: string;
    default: string | null;
    value: string;
    choices: string[] | null;
    aliases: string[];
}

export interface SconsArtifact {
    path: string;
    builder: string;
    sources: string[];
    default: boolean;
    location: { file: string; line: number } | null;
}

export interface SconsModel {
    version: 1;
    top: string;
    defaultTargets: string[];
    aliases: string[];
    artifacts: SconsArtifact[];
    variables: SconsVariable[];
    compileDatabase: string | null;
    buildHash: string;
}

const READ_TIMEOUT = 120_000;

export class IntrospectionError extends Error {
    constructor(message: string, readonly output: string) {
        super(message);
    }
}


export async function resolvePython(sconsPath: string, configured: string): Promise<string> {
    if (configured) {
        return configured;
    }
    try {
        const script = await which(sconsPath);
        const head = (await fs.readFile(script, 'utf8')).split('\n', 1)[0];
        const m = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(head);
        if (m) {

            return path.basename(m[1]) === 'env' && m[2] ? m[2] : m[1];
        }
    } catch {

    }
    return process.platform === 'win32' ? 'python' : 'python3';
}

export async function introspect(opts: {
    python: string;
    scriptPath: string;
    cwd: string;
    args: string[];
}): Promise<SconsModel> {
    const temporaryFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'scons-tools-'));
    try {
        return await readModel(opts, path.join(temporaryFolder, 'model.json'));
    } finally {
        await fs.rm(temporaryFolder, { recursive: true, force: true });
    }
}

async function readModel(
    opts: { python: string; scriptPath: string; cwd: string; args: string[] }, outFile: string,
): Promise<SconsModel> {
    const output = await new Promise<string>((resolve, reject) => {
        const child = execFile(
            opts.python,
            [opts.scriptPath, '-Q', ...opts.args],
            { cwd: opts.cwd, env: { ...process.env, SCONS_TOOLS_OUT: outFile }, maxBuffer: 16 << 20, timeout: READ_TIMEOUT },
            (err, stdout, stderr) => {
                const out = stdout + stderr;
                if (err?.killed) {
                    reject(new IntrospectionError(`SCons did not finish reading the project in ${READ_TIMEOUT / 1000} seconds`, out));
                } else if (err) {
                    reject(new IntrospectionError(`SCons introspection failed: ${err.message}`, out));
                } else {
                    resolve(out);
                }
            },
        );
        child.stdin?.end();
    });
    try {
        return JSON.parse(await fs.readFile(outFile, 'utf8')) as SconsModel;
    } catch (e) {
        throw new IntrospectionError(`SCons introspection produced no model (${String(e)})`, output);
    }
}

async function which(cmd: string): Promise<string> {
    if (path.isAbsolute(cmd)) {
        return cmd;
    }
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
        const candidate = path.join(dir, cmd);
        try {
            await fs.access(candidate);
            return candidate;
        } catch {

        }
    }
    throw new Error(`${cmd} not found on PATH`);
}

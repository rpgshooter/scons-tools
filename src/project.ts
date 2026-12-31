import * as path from 'path';
import * as vscode from 'vscode';
import { databaseKey, modifiedTime } from './database';
import { introspect, IntrospectionError, resolvePython, SconsModel } from './model';

export const SCRIPT_NAMES = ['SConstruct', 'Sconstruct', 'sconstruct', 'SConstruct.py', 'Sconstruct.py', 'sconstruct.py'];
const DEFAULT_SOURCE_DIRECTORY = '${workspaceFolder}';
const OVERRIDES_KEY = 'scons.variableOverrides';
const DATABASE_KEY = 'scons.compileDatabaseKey';
const SEVERAL_KEY = 'scons.severalSelection';
const FAST_BUILD_ARGUMENTS = ['--implicit-cache', '--max-drift=1'];


export class SconsProject implements vscode.Disposable {
    private _model: SconsModel | undefined;
    private foundDirectory: string | undefined;
    private reading: Promise<void> | undefined;
    private readAgain = false;
    private readonly _onDidChange = new vscode.EventEmitter<void>();
    readonly onDidChange = this._onDidChange.event;

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly log: vscode.OutputChannel,
    ) {}

    get model(): SconsModel | undefined {
        return this._model;
    }

    get sourceDirectory(): string {
        const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
        const configured = config().get<string>('sourceDirectory', DEFAULT_SOURCE_DIRECTORY);
        if (configured === DEFAULT_SOURCE_DIRECTORY && this.foundDirectory) {
            return this.foundDirectory;
        }
        return path.resolve(folder, configured.replace(DEFAULT_SOURCE_DIRECTORY, folder));
    }

    /** The SCons file closest to the top of the workspace. Libraries that a project brings along are not the project. */
    private async findSourceDirectory(): Promise<string | undefined> {
        const files = await vscode.workspace.findFiles(
            `**/{${SCRIPT_NAMES.join(',')}}`, '**/{node_modules,godot-cpp,.git}/**');
        const depth = (file: vscode.Uri) => vscode.workspace.asRelativePath(file, false).split('/').length;
        files.sort((left, right) => depth(left) - depth(right) || left.fsPath.localeCompare(right.fsPath));
        return files[0] && path.dirname(files[0].fsPath);
    }

    get overrides(): Record<string, string> {
        return this.context.workspaceState.get<Record<string, string>>(OVERRIDES_KEY, {});
    }

    async setOverride(key: string, value: string | undefined): Promise<void> {
        const next = { ...this.overrides };
        if (value === undefined) {
            delete next[key];
        } else {
            next[key] = value;
        }
        await this.context.workspaceState.update(OVERRIDES_KEY, next);
        await this.configure();
    }

    async resetOverrides(): Promise<void> {
        await this.context.workspaceState.update(OVERRIDES_KEY, {});
        await this.configure();
    }

    get severalSelection(): string[] {
        return this.context.workspaceState.get<string[]>(SEVERAL_KEY, []);
    }

    async rememberSeveralSelection(selection: string[]): Promise<void> {
        await this.context.workspaceState.update(SEVERAL_KEY, selection);
    }

    variantArgs(): string[] {
        return Object.entries(this.overrides).map(([k, v]) => `${k}=${v}`);
    }

    buildArgs(): string[] {
        const args = [...this.variantArgs(), ...config().get<string[]>('buildArgs', [])];
        if (config().get<boolean>('fastBuilds', false)) {
            args.push(...FAST_BUILD_ARGUMENTS);
        }
        return args;
    }

    get compileDatabase(): string | undefined {
        const model = this._model;
        return model && (model.compileDatabase ?? path.join(model.top, 'compile_commands.json'));
    }

    currentDatabaseKey(): string {
        return databaseKey([
            this.compileDatabase, this._model?.buildHash, this.variantArgs(), config().get<string[]>('buildArgs', []),
        ]);
    }

    /** Writing compile_commands.json slows a build down, so ask for it only when the old one is missing or outdated. */
    async compileDatabaseArgs(): Promise<string[]> {
        const supported = config().get<boolean>('autoCompileDb', true)
            && this._model?.variables.some(v => v.key === 'compiledb')
            && !('compiledb' in this.overrides);
        if (!supported) {
            return [];
        }
        const upToDate = this.context.workspaceState.get<string>(DATABASE_KEY) === this.currentDatabaseKey()
            && await modifiedTime(this.compileDatabase!) !== undefined;
        return upToDate ? [] : ['compiledb=yes'];
    }

    async rememberDatabaseKey(key: string): Promise<void> {
        await this.context.workspaceState.update(DATABASE_KEY, key);
    }

    /** Reads the project. Calls that arrive while it is being read lead to one more read, so the newest state wins. */
    configure(): Promise<void> {
        if (this.reading) {
            this.readAgain = true;
            return this.reading;
        }
        this.reading = this.readUntilCurrent();
        return this.reading;
    }

    private async readUntilCurrent(): Promise<void> {
        try {
            do {
                this.readAgain = false;
                await this.readProject();
            } while (this.readAgain);
        } finally {
            this.reading = undefined;
        }
    }

    private async readProject(): Promise<void> {
        this.foundDirectory = await this.findSourceDirectory();
        const sconsPath = config().get<string>('sconsPath', 'scons');
        const python = await resolvePython(sconsPath, config().get<string>('pythonPath', ''));
        const args = this.variantArgs();
        this.log.appendLine(`[configure] ${python} introspect.py ${args.join(' ')}  (cwd: ${this.sourceDirectory})`);
        try {
            this._model = await introspect({
                python,
                scriptPath: this.context.asAbsolutePath('python/introspect.py'),
                cwd: this.sourceDirectory,
                args,
            });
            this.log.appendLine(
                `[configure] ${this._model.artifacts.length} artifacts, ${this._model.variables.length} variables`);
        } catch (e) {
            this._model = undefined;
            if (e instanceof IntrospectionError) {
                this.log.appendLine(e.output);
            }
            this.log.appendLine(`[configure] ${String(e)}`);
            void this.offerHelp();
        }
        this._onDidChange.fire();
    }

    /** A remembered value that the project no longer accepts keeps it from loading, so offer to reset them. */
    private async offerHelp(): Promise<void> {
        const showOutput = 'Show Output';
        const resetVariables = 'Reset Variables';
        const choices = this.variantArgs().length > 0 ? [showOutput, resetVariables] : [showOutput];
        const choice = await vscode.window.showErrorMessage('SCons could not read the project.', ...choices);
        if (choice === showOutput) {
            this.log.show();
        } else if (choice === resetVariables) {
            await this.resetOverrides();
        }
    }

    dispose(): void {
        this._onDidChange.dispose();
    }
}

export function config(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('scons');
}

import * as vscode from 'vscode';
import { BuildWatcher, runScons, SconsTaskProvider } from './build';
import { compileCurrentFile } from './compile';
import { makeLibrarySwitchable } from './library';
import { SCRIPT_NAMES, SconsProject } from './project';
import { buildSeveral } from './several';
import { artifactOf, targetArg, TargetNode, TargetsTree, VariablesTree } from './views';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const log = vscode.window.createOutputChannel('SCons');
    const project = new SconsProject(context, log);
    const status = new VariantStatus(project);
    const builds = new BuildWatcher(project);

    context.subscriptions.push(
        log, project, status, builds,
        vscode.window.registerTreeDataProvider('scons.variables', track(context, new VariablesTree(project))),
        vscode.window.registerTreeDataProvider('scons.targets', track(context, new TargetsTree(project))),
        vscode.tasks.registerTaskProvider('scons', new SconsTaskProvider(project)),

        vscode.commands.registerCommand('scons.configure', () => project.configure()),
        vscode.commands.registerCommand('scons.build', () => runScons(project, [], 'build')),
        vscode.commands.registerCommand('scons.buildSeveral', () => buildSeveral(project)),
        vscode.commands.registerCommand('scons.clean', () => runScons(project, ['-c'], 'clean', { compileDatabase: false })),
        vscode.commands.registerCommand('scons.buildTarget', (node?: TargetNode) => {
            const target = targetArg(node);
            return target && runScons(project, [target], `build ${target}`);
        }),
        vscode.commands.registerCommand('scons.compileCurrentFile', () => compileCurrentFile(project)),
        vscode.commands.registerCommand('scons.makeLibrarySwitchable', (node?: TargetNode) => {
            const artifact = artifactOf(node);
            return artifact && makeLibrarySwitchable(project, context.asAbsolutePath('python/library_switch.py'), artifact);
        }),
        vscode.commands.registerCommand('scons.selectVariables', (key?: string) => selectVariable(project, key)),
        vscode.commands.registerCommand('scons.resetVariables', () => project.resetOverrides()),
    );

    // Re-read the build description whenever an SCons file changes.
    const watcher = vscode.workspace.createFileSystemWatcher(
        `**/{${SCRIPT_NAMES.join(',')},SConscript,*.scons,site_scons/**/*.py}`);
    const reconfigure = debounce(() => { void project.configure(); }, 500);
    watcher.onDidChange(reconfigure);
    watcher.onDidCreate(reconfigure);
    watcher.onDidDelete(reconfigure);
    context.subscriptions.push(watcher);

    // New and deleted sources change the target list. Builds create sources too, so wait until they are done.
    let sourcesChanged = false;
    const refreshSources = debounce(() => {
        if (sourcesChanged && !builds.isBuilding) {
            sourcesChanged = false;
            void project.configure();
        }
    }, 1000);
    const noteSourceChange = () => {
        sourcesChanged = true;
        refreshSources();
    };
    const sourceWatcher = vscode.workspace.createFileSystemWatcher('**/*.{c,cc,cpp,cxx,m,mm}', false, true, false);
    sourceWatcher.onDidCreate(noteSourceChange);
    sourceWatcher.onDidDelete(noteSourceChange);
    context.subscriptions.push(sourceWatcher, builds.onDidFinish(refreshSources));

    await vscode.commands.executeCommand('setContext', 'scons.hasProject', true);

    await project.configure();
}

export function deactivate(): void {}

/** Two-step pick: which variable, then which value (or free text if it has no choices). */
async function selectVariable(project: SconsProject, key?: string): Promise<void> {
    const vars = project.model?.variables ?? [];
    if (!key) {
        const picked = await vscode.window.showQuickPick(
            [...vars.filter(v => v.choices), ...vars.filter(v => !v.choices)].map(v => ({
                label: v.key,
                description: v.value,
                detail: v.help,
            })),
            { placeHolder: 'SCons variable to change' },
        );
        key = picked?.label;
    }
    const v = vars.find(x => x.key === key);
    if (!v) {
        return;
    }

    const RESET = '$(discard) Reset to default';
    let value: string | undefined;
    if (v.choices) {
        const picked = await vscode.window.showQuickPick(
            [...v.choices.map(c => ({ label: c, description: c === v.default ? 'default' : undefined, picked: c === v.value })),
             { label: RESET }],
            { placeHolder: `${v.key}: ${v.help}` },
        );
        value = picked?.label;
    } else {
        value = await vscode.window.showInputBox({ prompt: `${v.key}: ${v.help}`, value: v.value });
    }
    if (value === undefined) {
        return;
    }
    await project.setOverride(v.key, value === RESET ? undefined : value);
}


class VariantStatus implements vscode.Disposable {
    private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    private readonly buildItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
    private readonly sub: vscode.Disposable;

    constructor(private readonly project: SconsProject) {
        this.item.command = 'scons.selectVariables';
        this.buildItem.command = 'scons.build';
        this.buildItem.text = '$(gear) Build';
        this.buildItem.tooltip = 'SCons: Build';
        this.sub = project.onDidChange(() => this.update());
        this.update();
    }

    private update(): void {
        const model = this.project.model;
        if (!model) {
            this.item.text = '$(warning) SCons';
            this.item.tooltip = 'SCons: not configured';
            this.item.show();
            this.buildItem.hide();
            return;
        }
        const shown = model.variables.filter(v => v.choices && (v.key in this.project.overrides || v.key === 'target'));
        this.item.text = `$(tools) ${shown.map(v => v.value).join(' · ') || 'SCons'}`;
        this.item.tooltip = shown.map(v => `${v.key}=${v.value}`).join('\n') + '\n\nClick to change build variables';
        this.item.show();
        this.buildItem.show();
    }

    dispose(): void {
        this.sub.dispose();
        this.item.dispose();
        this.buildItem.dispose();
    }
}

function track<T extends vscode.Disposable>(context: vscode.ExtensionContext, d: T): T {
    context.subscriptions.push(d);
    return d;
}

function debounce(fn: () => void, ms: number): () => void {
    let timer: NodeJS.Timeout | undefined;
    return () => {
        clearTimeout(timer);
        timer = setTimeout(fn, ms);
    };
}

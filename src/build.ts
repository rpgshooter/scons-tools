import * as vscode from 'vscode';
import { modifiedTime } from './database';
import { config, SconsProject } from './project';

export const PROBLEM_MATCHERS = ['$scons-gcc', '$msCompile'];

/** Runs a task and returns its exit code, or undefined when it was stopped or could not start. */
export async function runTask(
    task: vscode.Task, cancellation?: vscode.CancellationToken,
): Promise<number | undefined> {
    const exitCodes = new Map<vscode.TaskExecution, number | undefined>();
    const ended = new Set<vscode.TaskExecution>();
    let check = () => {};
    const subscriptions = [
        vscode.tasks.onDidEndTaskProcess(event => {
            exitCodes.set(event.execution, event.exitCode);
            check();
        }),
        vscode.tasks.onDidEndTask(event => {
            ended.add(event.execution);
            check();
        }),
    ];
    try {
        const execution = await vscode.tasks.executeTask(task);
        if (cancellation) {
            subscriptions.push(cancellation.onCancellationRequested(() => execution.terminate()));
            if (cancellation.isCancellationRequested) {
                execution.terminate();
            }
        }
        return await new Promise<number | undefined>(resolve => {
            check = () => {
                if (exitCodes.has(execution)) {
                    resolve(exitCodes.get(execution));
                } else if (ended.has(execution)) {
                    setTimeout(() => { resolve(exitCodes.get(execution)); }, 200);
                }
            };
            check();
        });
    } finally {
        subscriptions.forEach(subscription => { subscription.dispose(); });
    }
}

function makeTask(project: SconsProject, definition: vscode.TaskDefinition, args: string[], name: string): vscode.Task {
    const task = new vscode.Task(
        definition, vscode.TaskScope.Workspace, name, 'scons',
        new vscode.ProcessExecution(config().get<string>('sconsPath', 'scons'), args, { cwd: project.sourceDirectory }),
        PROBLEM_MATCHERS,
    );
    task.group = vscode.TaskGroup.Build;
    return task;
}

export async function runScons(
    project: SconsProject, extra: string[], label: string,
    options: { compileDatabase?: boolean; cancellation?: vscode.CancellationToken } = {},
): Promise<number | undefined> {
    const databaseArgs = options.compileDatabase === false ? [] : await project.compileDatabaseArgs();
    const args = [...project.buildArgs(), ...databaseArgs, ...extra];
    const task = makeTask(project, { type: 'scons', args }, args, label);
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Silent, clear: true };
    return runTask(task, options.cancellation);
}

export class SconsTaskProvider implements vscode.TaskProvider {
    constructor(private readonly project: SconsProject) {}

    async provideTasks(): Promise<vscode.Task[]> {
        return [await this.make({ type: 'scons', args: [] }, 'build')];
    }

    resolveTask(task: vscode.Task): Promise<vscode.Task> {
        return this.make(task.definition, task.name);
    }

    private async make(definition: vscode.TaskDefinition, name: string): Promise<vscode.Task> {
        const args = [...this.project.buildArgs(), ...await this.project.compileDatabaseArgs(), ...(definition.args as string[] | undefined ?? [])];
        return makeTask(this.project, definition, args, name);
    }
}

/** Notices when a build wrote compile_commands.json, and tells whether any build is running. */
export class BuildWatcher implements vscode.Disposable {
    private readonly running = new Map<vscode.TaskExecution, Promise<{ key: string; file?: string; time?: number }>>();
    private readonly subscriptions: vscode.Disposable[];
    private readonly finished = new vscode.EventEmitter<void>();
    readonly onDidFinish = this.finished.event;

    constructor(private readonly project: SconsProject) {
        this.subscriptions = [
            vscode.tasks.onDidStartTask(event => {
                if (event.execution.task.definition.type === 'scons') {
                    this.running.set(event.execution, this.snapshot());
                }
            }),
            vscode.tasks.onDidEndTask(event => this.finish(event.execution)),
        ];
    }

    get isBuilding(): boolean {
        return this.running.size > 0;
    }

    private async snapshot(): Promise<{ key: string; file?: string; time?: number }> {
        const key = this.project.currentDatabaseKey();
        const file = this.project.compileDatabase;
        return { key, file, time: file ? await modifiedTime(file) : undefined };
    }

    private async finish(execution: vscode.TaskExecution): Promise<void> {
        const pending = this.running.get(execution);
        if (!pending) {
            return;
        }
        this.running.delete(execution);
        const before = await pending;
        const time = before.file && await modifiedTime(before.file);
        if (time && time !== before.time) {
            await this.project.rememberDatabaseKey(before.key);
        }
        this.finished.fire();
    }

    dispose(): void {
        this.subscriptions.forEach(subscription => { subscription.dispose(); });
        this.finished.dispose();
    }
}

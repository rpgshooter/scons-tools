import * as vscode from 'vscode';
import { config, SconsProject } from './project';

const PROBLEM_MATCHERS = ['$scons-gcc', '$msCompile'];

/** Runs a task and returns its exit code, or undefined when it was stopped or could not start. */
async function runTask(task: vscode.Task): Promise<number | undefined> {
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
        return await new Promise<number | undefined>(resolve => {
            check = () => {
                if (exitCodes.has(execution)) {
                    resolve(exitCodes.get(execution));
                } else if (ended.has(execution)) {
                    setTimeout(() => resolve(exitCodes.get(execution)), 200);
                }
            };
            check();
        });
    } finally {
        subscriptions.forEach(subscription => subscription.dispose());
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
): Promise<number | undefined> {
    const args = [...project.buildArgs(), ...extra];
    const task = makeTask(project, { type: 'scons', args }, args, label);
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Silent, clear: true };
    return runTask(task);
}

export class SconsTaskProvider implements vscode.TaskProvider {
    constructor(private readonly project: SconsProject) {}

    provideTasks(): vscode.Task[] {
        return [this.make({ type: 'scons', args: [] }, 'build')];
    }

    resolveTask(task: vscode.Task): vscode.Task {
        return this.make(task.definition, task.name);
    }

    private make(definition: vscode.TaskDefinition, name: string): vscode.Task {
        const args = [...this.project.buildArgs(), ...(definition.args ?? [])];
        return makeTask(this.project, definition, args, name);
    }
}

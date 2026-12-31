import * as vscode from 'vscode';
import { config, SconsProject } from './project';

export async function runScons(project: SconsProject, extra: string[], label: string): Promise<boolean> {
    const args = [...project.buildArgs(), ...extra];
    const task = new vscode.Task(
        { type: 'scons', args },
        vscode.TaskScope.Workspace,
        label,
        'scons',
        new vscode.ProcessExecution(config().get<string>('sconsPath', 'scons'), args, {
            cwd: project.sourceDirectory,
        }),
        ['$gcc'],
    );
    task.group = vscode.TaskGroup.Build;
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Silent, clear: true };

    const execution = await vscode.tasks.executeTask(task);
    return new Promise(resolve => {
        const sub = vscode.tasks.onDidEndTaskProcess(e => {
            if (e.execution === execution) {
                sub.dispose();
                resolve(e.exitCode === 0);
            }
        });
    });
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
        const task = new vscode.Task(
            definition, vscode.TaskScope.Workspace, name, 'scons',
            new vscode.ProcessExecution(config().get<string>('sconsPath', 'scons'), args, {
                cwd: this.project.sourceDirectory,
            }),
            ['$gcc'],
        );
        task.group = vscode.TaskGroup.Build;
        return task;
    }
}

import * as vscode from 'vscode';
import { runScons } from './build';
import { SconsVariable } from './model';
import { SconsProject } from './project';

const FIRST_VARIABLES = ['platform', 'target', 'arch'];

interface ChoiceItem extends vscode.QuickPickItem {
    variable?: string;
    value?: string;
}

/** Every combination of the picked values, one build each. */
export function combine(picked: Map<string, string[]>): string[][] {
    let combinations: string[][] = [[]];
    for (const [variable, values] of picked) {
        combinations = combinations.flatMap(combination => values.map(value => [...combination, `${variable}=${value}`]));
    }
    return combinations;
}

function makeItems(variables: SconsVariable[], selected: string[]): ChoiceItem[] {
    const rank = (variable: SconsVariable) => {
        const index = FIRST_VARIABLES.indexOf(variable.key);
        return index < 0 ? FIRST_VARIABLES.length : index;
    };
    return variables
        .filter(variable => variable.choices)
        .sort((left, right) => rank(left) - rank(right))
        .flatMap(variable => [
            { label: variable.key, kind: vscode.QuickPickItemKind.Separator },
            ...variable.choices!.map(value => ({
                label: value,
                description: variable.key,
                variable: variable.key,
                value,
                picked: selected.includes(`${variable.key}=${value}`),
            })),
        ]);
}

export async function buildSeveral(project: SconsProject): Promise<void> {
    const items = makeItems(project.model?.variables ?? [], project.severalSelection);
    if (items.length === 0) {
        vscode.window.showInformationMessage('This project has no build variables with a list of values.');
        return;
    }
    const selection = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        matchOnDescription: true,
        title: 'Build Several',
        placeHolder: 'Pick values, for example two platforms and two targets for four builds',
    });
    if (!selection || selection.length === 0) {
        return;
    }
    const picked = new Map<string, string[]>();
    for (const item of selection) {
        picked.set(item.variable!, [...picked.get(item.variable!) ?? [], item.value!]);
    }
    await project.rememberSeveralSelection(selection.map(item => `${item.variable}=${item.value}`));
    await buildCombinations(project, combine(picked));
}

/** Builds one after the other, because SCons builds in the same folder would overwrite each other's records. */
export async function buildCombinations(project: SconsProject, combinations: string[][]): Promise<string[]> {
    const failed: string[] = [];
    let finished = 0;
    let stopped = false;
    await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'SCons', cancellable: true },
        async (progress, cancellation) => {
            for (const combination of combinations) {
                if (cancellation.isCancellationRequested) {
                    stopped = true;
                    return;
                }
                const label = combination.join(' ');
                progress.report({ message: `${finished + 1} of ${combinations.length}: ${label}` });
                const exitCode = await runScons(project, combination, `build ${label}`, {
                    compileDatabase: false, cancellation,
                });
                if (exitCode === undefined || cancellation.isCancellationRequested) {
                    stopped = true;
                    return;
                }
                finished++;
                if (exitCode !== 0) {
                    failed.push(label);
                }
                progress.report({ increment: 100 / combinations.length });
            }
        },
    );
    const summary = `${finished - failed.length} of ${combinations.length} builds succeeded.`;
    if (stopped) {
        vscode.window.showWarningMessage(`Stopped. ${summary}`);
    } else if (failed.length > 0) {
        vscode.window.showErrorMessage(`${summary} Failed: ${failed.join(', ')}`);
    } else {
        vscode.window.showInformationMessage(summary);
    }
    return failed;
}

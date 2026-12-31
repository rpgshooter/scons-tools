import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';
import { resolvePython, SconsArtifact } from './model';
import { config, SconsProject } from './project';

const PREVIEW_SCHEME = 'scons-preview';

interface SwitchResult {
    error?: string;
    variable?: string;
    snippet: string;
    edit?: { start: [number, number]; end: [number, number]; text: string };
}

/** Edits the SCons file of a library so that a build variable chooses between static and shared. */
export async function makeLibrarySwitchable(
    project: SconsProject, scriptPath: string, artifact: SconsArtifact,
): Promise<boolean> {
    if (!artifact.location) {
        return false;
    }
    const document = await vscode.workspace.openTextDocument(artifact.location.file);
    if (document.isDirty) {
        vscode.window.showWarningMessage(`Save ${path.basename(document.fileName)} first.`);
        return false;
    }

    const python = await resolvePython(config().get<string>('sconsPath', 'scons'), config().get<string>('pythonPath', ''));
    const request = JSON.stringify({
        ...artifact.location,
        builder: artifact.builder,
        name: path.basename(artifact.path).replace(/^lib/, '').split('.')[0],
        variables: project.model?.variables.map(variable => variable.key) ?? [],
    });
    let result: SwitchResult;
    try {
        result = JSON.parse((await promisify(execFile)(python, [scriptPath, request])).stdout) as SwitchResult;
    } catch (error) {
        vscode.window.showErrorMessage(`Could not read ${path.basename(document.fileName)}: ${String(error)}`);
        return false;
    }

    if (result.error || !result.edit) {
        const choice = await vscode.window.showWarningMessage(result.error ?? 'This file cannot be edited.', 'Show Code');
        if (choice) {
            await vscode.window.showTextDocument(
                await vscode.workspace.openTextDocument({ language: 'python', content: result.snippet }));
        }
        return false;
    }

    const range = new vscode.Range(...result.edit.start, ...result.edit.end);
    if (!await confirmEdit(document, range, result.edit.text, result.variable!, await isGodotExtension(artifact))) {
        return false;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, range, result.edit.text);
    return await vscode.workspace.applyEdit(edit) && document.save();
}

async function confirmEdit(
    document: vscode.TextDocument, range: vscode.Range, text: string, variable: string, isGodot: boolean,
): Promise<boolean> {
    const before = document.getText();
    const after = before.slice(0, document.offsetAt(range.start)) + text + before.slice(document.offsetAt(range.end));
    const preview = vscode.Uri.from({ scheme: PREVIEW_SCHEME, path: document.uri.path, query: String(Date.now()) });
    const provider = vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, {
        provideTextDocumentContent: () => after,
    });
    try {
        await vscode.commands.executeCommand(
            'vscode.diff', document.uri, preview, `${path.basename(document.fileName)}: static/shared`, { preview: true });
        const choice = await vscode.window.showQuickPick(['Apply', 'Cancel'], {
            title: `Add the build variable "${variable}" to ${path.basename(document.fileName)}?`,
            placeHolder: isGodot
                ? 'Keep this one shared for Godot: a .gdextension file loads it, and that needs a shared library'
                : undefined,
            ignoreFocusOut: true,
        });
        const isUnchanged = document.getText() === before;
        if (choice === 'Apply' && !isUnchanged) {
            vscode.window.showWarningMessage('The file changed in the meantime, so nothing was applied.');
        }
        return choice === 'Apply' && isUnchanged;
    } finally {
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
            tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === preview.toString());
        await vscode.window.tabGroups.close(tabs);
        provider.dispose();
    }
}

async function isGodotExtension(artifact: SconsArtifact): Promise<boolean> {
    const name = path.basename(artifact.path).split('.')[0];
    for (const file of await vscode.workspace.findFiles('**/*.gdextension')) {
        if (new TextDecoder().decode(await vscode.workspace.fs.readFile(file)).includes(`${name}.`)) {
            return true;
        }
    }
    return false;
}

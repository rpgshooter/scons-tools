import * as path from 'path';
import * as vscode from 'vscode';
import { PROBLEM_MATCHERS, runTask } from './build';
import { checkOnlyFlag, CompileEntry, findEntry, modifiedTime } from './database';
import { SconsProject } from './project';

const SOURCE_ENDINGS = ['.cpp', '.cc', '.cxx', '.c', '.mm', '.m'];
const HEADER_ENDING = /\.(h|hh|hpp|hxx)$/i;

async function findEntryForFile(database: string, file: string): Promise<CompileEntry | undefined> {
    const base = HEADER_ENDING.test(file) ? file.replace(HEADER_ENDING, '') : undefined;
    const candidates = base === undefined ? [file] : SOURCE_ENDINGS.map(ending => base + ending);
    for (const candidate of candidates) {
        const entry = await findEntry(database, candidate);
        if (entry) {
            return entry;
        }
    }
    return undefined;
}

function makeExecution(entry: CompileEntry): vscode.ProcessExecution | vscode.ShellExecution {
    const flag = checkOnlyFlag(entry);
    if (entry.arguments) {
        return new vscode.ProcessExecution(entry.arguments[0], [...entry.arguments.slice(1), flag], { cwd: entry.directory });
    }
    const shell = process.platform === 'win32'
        ? { executable: 'cmd.exe', shellArgs: ['/d', '/c'] }
        : { executable: '/bin/sh', shellArgs: ['-c'] };
    return new vscode.ShellExecution(`${entry.command} ${flag}`, { cwd: entry.directory, ...shell });
}

export async function compileCurrentFile(project: SconsProject): Promise<number | undefined> {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.uri.scheme !== 'file') {
        vscode.window.showInformationMessage('Open a source file first.');
        return undefined;
    }
    if (document.isDirty && !await document.save()) {
        return undefined;
    }
    const database = project.compileDatabase;
    if (!database || await modifiedTime(database) === undefined) {
        vscode.window.showWarningMessage('There is no compile_commands.json. Build the project first.');
        return undefined;
    }

    let entry: CompileEntry | undefined;
    try {
        entry = await findEntryForFile(database, document.uri.fsPath);
    } catch (error) {
        vscode.window.showErrorMessage(`Could not read compile_commands.json: ${String(error)}`);
        return undefined;
    }
    const name = path.basename(document.uri.fsPath);
    if (!entry) {
        vscode.window.showWarningMessage(`${name} is not in compile_commands.json. If the file is new, build the project first.`);
        return undefined;
    }

    const task = new vscode.Task(
        { type: 'scons', args: [] }, vscode.TaskScope.Workspace, `compile ${path.basename(entry.file)}`, 'scons',
        makeExecution(entry), PROBLEM_MATCHERS,
    );
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Silent, clear: true };
    return runTask(task);
}

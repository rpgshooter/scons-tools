import * as path from 'path';
import * as vscode from 'vscode';
import { SconsArtifact, SconsVariable } from './model';
import { SconsProject } from './project';

abstract class ProjectTree<T> implements vscode.TreeDataProvider<T>, vscode.Disposable {
    private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
    private readonly sub: vscode.Disposable;

    constructor(protected readonly project: SconsProject) {
        this.sub = project.onDidChange(() => this._onDidChangeTreeData.fire());
    }

    abstract getTreeItem(element: T): vscode.TreeItem;
    abstract getChildren(element?: T): T[];

    dispose(): void {
        this.sub.dispose();
        this._onDidChangeTreeData.dispose();
    }
}


export class VariablesTree extends ProjectTree<SconsVariable> {
    getChildren(element?: SconsVariable): SconsVariable[] {
        if (element) {
            return [];
        }
        const vars = this.project.model?.variables ?? [];
        return [...vars.filter(v => v.choices), ...vars.filter(v => !v.choices)];
    }

    getTreeItem(v: SconsVariable): vscode.TreeItem {
        const overridden = v.key in this.project.overrides;
        const item = new vscode.TreeItem(v.key);
        item.description = v.value === '' ? '(empty)' : v.value;
        item.tooltip = new vscode.MarkdownString(
            `**${v.key}** — ${v.help}\n\ndefault: \`${v.default ?? ''}\`` +
            (v.choices ? `\n\nchoices: ${v.choices.map(c => `\`${c}\``).join(', ')}` : ''));
        item.iconPath = new vscode.ThemeIcon(overridden ? 'circle-filled' : 'circle-outline');
        item.command = { command: 'scons.selectVariables', title: 'Set', arguments: [v.key] };
        return item;
    }
}


export type TargetNode =
    | { kind: 'artifact'; artifact: SconsArtifact }
    | { kind: 'alias'; name: string }
    | { kind: 'source'; path: string };

const LIBRARY_LABELS: Record<string, string> = {
    SharedLibrary: 'shared library',
    StaticLibrary: 'static library',
    Library: 'static library',
    LoadableModule: 'loadable module',
    Program: 'program',
};

export class TargetsTree extends ProjectTree<TargetNode> {
    getChildren(element?: TargetNode): TargetNode[] {
        const model = this.project.model;
        if (!model) {
            return [];
        }
        if (!element) {
            const rank = (a: SconsArtifact) => (a.builder === 'StaticLibrary' || a.builder === 'Library' ? 1 : 0);
            const artifacts = [...model.artifacts].sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
            return [
                ...artifacts.map(artifact => ({ kind: 'artifact', artifact }) as const),
                ...model.aliases.map(name => ({ kind: 'alias', name }) as const),
            ];
        }
        if (element.kind === 'artifact') {
            return element.artifact.sources.map(p => ({ kind: 'source', path: p }) as const);
        }
        return [];
    }

    getTreeItem(node: TargetNode): vscode.TreeItem {
        const top = this.project.model!.top;
        switch (node.kind) {
            case 'artifact': {
                const a = node.artifact;
                const item = new vscode.TreeItem(path.basename(a.path), vscode.TreeItemCollapsibleState.Collapsed);
                item.description = `${LIBRARY_LABELS[a.builder] ?? a.builder}${a.default ? ' · default' : ''} · ${a.sources.length} sources`;
                item.tooltip = a.path;
                item.contextValue = a.location && /Library$/.test(a.builder) ? 'target library' : 'target';
                item.iconPath = new vscode.ThemeIcon(a.builder === 'Program' ? 'file-binary' : 'library');
                return item;
            }
            case 'alias': {
                const item = new vscode.TreeItem(node.name);
                item.description = 'alias';
                item.contextValue = 'target';
                item.iconPath = new vscode.ThemeIcon('symbol-reference');
                return item;
            }
            case 'source': {
                const uri = vscode.Uri.file(path.join(top, node.path));
                const item = new vscode.TreeItem(uri);
                item.description = path.dirname(node.path);
                item.command = { command: 'vscode.open', title: 'Open', arguments: [uri] };
                return item;
            }
        }
    }
}

export function artifactOf(node: TargetNode | undefined): SconsArtifact | undefined {
    return node?.kind === 'artifact' ? node.artifact : undefined;
}

export function targetArg(node: TargetNode | undefined): string | undefined {
    return node?.kind === 'artifact' ? node.artifact.path : node?.kind === 'alias' ? node.name : undefined;
}

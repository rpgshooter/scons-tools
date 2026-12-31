# SCons Tools

A VS Code / VSCodium extension for projects built with SCons, such as Godot C++ extensions.

- **Variables:** lists the build variables of the project (`target`, `platform`, ...) and lets you change them. Changes are remembered per workspace.
- **Targets:** lists the programs, libraries and aliases of the project with their sources, and builds a single one.
- **Build Several:** pick for example two platforms and two targets, and it builds all four one after the other.
- **Compile Current File:** checks the open file for errors with the project's own compiler command, without starting SCons. With MSVC, start the editor from a developer command prompt.
- **Static or shared:** right-click a library and choose *Make Static/Shared Switchable*. After you confirm the change to your SCons file, the type is a build variable you can pick from a list.
- Build and clean from the command palette, build from the status bar. Compiler errors show up in the Problems panel.
- Keeps `compile_commands.json` up to date for clangd when the project has a `compiledb` variable. It adds `compiledb=yes` only to builds that need it.
- Reads the project again when an `SConstruct`, `SConscript` or `.scons` file changes, or when source files are added or deleted.

It starts by itself in a workspace that contains an `SConstruct`. SCons has to be installed, version 4.0 or newer.

To list variables and targets, the extension runs the project's SCons files without building anything. Only open projects you trust.

## Install

Search for **SCons Tools** in the extensions panel. It is on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=rpg.scons-tools) and, for VSCodium, on [Open VSX](https://open-vsx.org/extension/rpg/scons-tools).

To build it from source:

```
npm install
npm run compile
npx @vscode/vsce package
codium --install-extension scons-tools-*.vsix
```

## Settings

| Setting | Default | |
|---|---|---|
| `scons.sourceDirectory` | `${workspaceFolder}` | Folder with the `SConstruct`. The default finds the one closest to the top of the workspace |
| `scons.sconsPath` | `scons` | The SCons executable |
| `scons.pythonPath` | empty | Python that has SCons. Empty: taken from the `scons` script |
| `scons.buildArgs` | `[]` | Extra arguments, for example `["-j8"]` |
| `scons.autoCompileDb` | `true` | Write `compile_commands.json` when it is missing or outdated |
| `scons.fastBuilds` | `false` | Start builds faster with `--implicit-cache --max-drift=1`. SCons can then miss a new header that replaces one from a later include folder |

## License

MIT

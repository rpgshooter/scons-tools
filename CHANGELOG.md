# Changelog

## Unreleased

- The extension has an icon.

## 0.1.2

- Projects whose `SConstruct` is in a subfolder work without changing a setting.
- Compiler errors in such projects show up in the Problems panel.
- Several quick changes to build variables no longer end with an old state.
- A project that never finishes loading no longer blocks the extension. It gives up after two minutes.
- On Windows a library is listed once, without its import library and `.def` file.
- A variable that a project sets twice shows its final value.
- *Make Static/Shared Switchable* never leaves a broken `SConstruct`, and refuses more file names it can't switch.
- All names that SCons accepts for an `SConstruct` are recognised, such as `SConstruct.py`.
- When a project can't be read, the message offers to reset the changed variables.

## 0.1.1

- *Make Static/Shared Switchable* works for libraries named with `env["SHLIBSUFFIX"]`, as most Godot extensions do.
- It says when a library has to stay shared because Godot loads it.

## 0.1.0

- New: *Build Several*, *Compile Current File* and *Make Static/Shared Switchable*.
- New setting `scons.fastBuilds`.
- `compile_commands.json` is only written when it is missing or outdated.
- Compiler errors show up in the Problems panel.
- Targets are listed for projects without `Default()`, with their source files instead of object files.

## 0.0.2

- Published from GitHub, no other changes.

## 0.0.1

- First version: build variables, targets, tasks and `compile_commands.json` for clangd.

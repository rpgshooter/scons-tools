"""Run SCons up to the point of building, dump project metadata as JSON, exit.

Usage: python introspect.py <scons args...>
Output file: $SCONS_TOOLS_OUT (required).

Nothing is built: we hook SCons.Script.Main._build_targets, which is called
after every SConscript has been read and all targets/variables are known.
"""
import json
import os
import re
import sys

import SCons.Builder
import SCons.Script
import SCons.Script.Main as Main
import SCons.Variables
import SCons.Node.Alias

OUT = os.environ["SCONS_TOOLS_OUT"]
ARTIFACT_BUILDERS = {"Program", "SharedLibrary", "StaticLibrary", "LoadableModule", "Library"}
CHOICES_RE = re.compile(r"\(([^()]*\|[^()]*)\)\s*$")

variables = []
_orig_update = SCons.Variables.Variables.Update


def _record_update(self, env, args=None):
    _orig_update(self, env, args)
    for opt in self.options:
        if any(v["key"] == opt.key for v in variables):
            continue
        m = CHOICES_RE.search(opt.help or "")
        variables.append({
            "key": opt.key,
            "help": CHOICES_RE.sub("", opt.help or "").strip(),
            "default": None if opt.default is None else str(opt.default),
            "value": str(env.get(opt.key, "")),
            "choices": [c for c in m.group(1).split("|")] if m else None,
            "aliases": list(getattr(opt, "aliases", []) or []),
        })


SCons.Variables.Variables.Update = _record_update


def _builder_name(node):
    b = node.get_builder() if node.has_builder() else None
    if b is None:
        return None
    try:
        return b.get_name(node.get_env())
    except Exception:
        return None


declared_artifacts = []
_original_builder_call = SCons.Builder.BuilderBase.__call__


def _record_builder_call(self, *args, **kwargs):
    nodes = _original_builder_call(self, *args, **kwargs)
    declared_artifacts.extend(node for node in nodes or [] if _builder_name(node) in ARTIFACT_BUILDERS)
    return nodes


SCons.Builder.BuilderBase.__call__ = _record_builder_call


def _source_files(node):
    """The files a library or program is written in, not the object files in between."""
    files = set()
    for source in node.sources:
        if not hasattr(source, "get_abspath"):
            continue
        is_object = source.has_builder() and _builder_name(source) not in ARTIFACT_BUILDERS
        if is_object and source.sources and hasattr(source.sources[0], "get_abspath"):
            source = source.sources[0]
        files.add(source.srcnode().get_abspath() if hasattr(source, "srcnode") else source.get_abspath())
    return files


def _dump(fs, options, targets, target_top):
    roots = list(SCons.Script.DEFAULT_TARGETS) + list(targets or [])
    aliases = sorted(SCons.Node.Alias.default_ans.keys())
    roots += [SCons.Node.Alias.default_ans[a] for a in aliases]
    roots += declared_artifacts

    artifacts, seen, stack = {}, set(), list(roots)
    top = fs.Dir("#").get_abspath()
    while stack:
        n = stack.pop()
        if id(n) in seen:
            continue
        seen.add(id(n))
        name = _builder_name(n)
        path = n.get_abspath() if hasattr(n, "get_abspath") else str(n)
        if name in ARTIFACT_BUILDERS and path.startswith(top):
            artifacts[path] = {
                "path": os.path.relpath(path, top),
                "builder": name,
                "sources": sorted(os.path.relpath(source, top) for source in _source_files(n)),
                "default": n in SCons.Script.DEFAULT_TARGETS,
            }
        stack.extend(n.children(scan=0))

    with open(OUT, "w") as f:
        json.dump({
            "version": 1,
            "top": top,
            "defaultTargets": [str(t) for t in SCons.Script.DEFAULT_TARGETS],
            "aliases": aliases,
            "artifacts": sorted(artifacts.values(), key=lambda a: a["path"]),
            "variables": variables,
        }, f, indent=2)
    sys.stdout.flush()
    os._exit(0)  # don't let SCons report "nothing to build" / write .sconsign


Main._build_targets = _dump
sys.argv = ["scons"] + sys.argv[1:]
SCons.Script.main()

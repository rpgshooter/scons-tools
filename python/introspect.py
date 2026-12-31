"""Run SCons up to the point of building, dump project metadata as JSON, exit.

Usage: python introspect.py <scons args...>
Output file: $SCONS_TOOLS_OUT (required).

Nothing is built: we hook SCons.Script.Main._build_targets, which is called
after every SConscript has been read and all targets/variables are known.
"""
import hashlib
import json
import os
import re
import sys

import SCons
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


def _is_inside(path, folder):
    return path.startswith(folder.rstrip(os.sep) + os.sep)


script_nodes = []
SConscript = sys.modules["SCons.Script.SConscript"]
_original_frame_init = SConscript.Frame.__init__


def _record_script(self, *args, **kwargs):
    _original_frame_init(self, *args, **kwargs)
    if self.sconscript is not None:
        script_nodes.append(self.sconscript)


SConscript.Frame.__init__ = _record_script

declared_artifacts = []
declared_databases = []
side_products = set()
call_locations = {}
_original_builder_call = SCons.Builder.BuilderBase.__call__


def _calling_script():
    frame = sys._getframe(2)
    scons_folder = os.path.dirname(os.path.abspath(SCons.__file__))
    while frame is not None and _is_inside(os.path.abspath(frame.f_code.co_filename), scons_folder):
        frame = frame.f_back
    if frame is None:
        return None
    return os.path.realpath(frame.f_code.co_filename), frame.f_lineno


def _record_builder_call(self, *args, **kwargs):
    nodes = _original_builder_call(self, *args, **kwargs)
    if not nodes:
        return nodes
    name = _builder_name(nodes[0])
    if name in ARTIFACT_BUILDERS:
        declared_artifacts.append(nodes[0])
        call_locations[id(nodes[0])] = _calling_script()
        # On Windows the import library and the .def file are results of the same call.
        side_products.update(id(node) for node in nodes[1:])
    elif name == "CompilationDatabase":
        declared_databases.append(nodes[0].get_abspath())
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


def _script_files(top):
    files = {os.path.realpath(node.rfile().get_abspath()) for node in script_nodes}
    modules = {os.path.realpath(module.__file__) for module in list(sys.modules.values())
               if getattr(module, "__file__", None)}
    return files, files | {path for path in modules if _is_inside(path, os.path.realpath(top))}


def _build_hash(files, artifacts):
    digest = hashlib.sha256()
    for path in sorted(files):
        digest.update(path.encode())
        try:
            with open(path, "rb") as script:
                digest.update(hashlib.sha256(script.read()).digest())
        except OSError:
            pass
    for artifact in artifacts:
        digest.update(json.dumps([artifact["path"], artifact["builder"], artifact["sources"]]).encode())
    return digest.hexdigest()


def _dump(fs, options, targets, target_top):
    roots = list(SCons.Script.DEFAULT_TARGETS) + list(targets or [])
    aliases = sorted(SCons.Node.Alias.default_ans.keys())
    roots += [SCons.Node.Alias.default_ans[a] for a in aliases]
    roots += declared_artifacts

    artifacts, seen, stack = {}, set(), list(roots)
    top = fs.Dir("#").get_abspath()
    scripts, hashed_files = _script_files(top)
    while stack:
        n = stack.pop()
        if id(n) in seen:
            continue
        seen.add(id(n))
        name = _builder_name(n)
        path = n.get_abspath() if hasattr(n, "get_abspath") else str(n)
        if name in ARTIFACT_BUILDERS and id(n) not in side_products and _is_inside(path, top):
            location = call_locations.get(id(n))
            artifacts[path] = {
                "path": os.path.relpath(path, top),
                "builder": name,
                "sources": sorted(os.path.relpath(source, top) for source in _source_files(n)),
                "default": n in SCons.Script.DEFAULT_TARGETS,
                "location": {"file": location[0], "line": location[1]}
                            if location and location[0] in scripts else None,
            }
        stack.extend(n.children(scan=0))

    sorted_artifacts = sorted(artifacts.values(), key=lambda a: a["path"])
    with open(OUT, "w") as f:
        json.dump({
            "version": 1,
            "top": top,
            "defaultTargets": [str(t) for t in SCons.Script.DEFAULT_TARGETS],
            "aliases": aliases,
            "artifacts": sorted_artifacts,
            "variables": variables,
            "compileDatabase": declared_databases[0] if declared_databases else None,
            "buildHash": _build_hash(hashed_files, sorted_artifacts),
        }, f, indent=2)
    sys.stdout.flush()
    os._exit(0)  # don't let SCons report "nothing to build" / write .sconsign


Main._build_targets = _dump
sys.argv = ["scons"] + sys.argv[1:]
SCons.Script.main()

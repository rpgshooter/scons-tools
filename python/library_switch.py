"""Work out the edit that lets a build variable choose between a static and a shared library.

Usage: python library_switch.py <request as JSON>
Prints JSON: {"edit": {...}, "variable": ..., "snippet": ...} or {"error": ..., "snippet": ...}
Lines and columns count from zero, columns in UTF-16 units like VS Code.
"""
import ast
import json
import re
import sys

LIBRARY_TYPES = {"SharedLibrary": "shared", "StaticLibrary": "static", "Library": "static"}
FIXED_ENDINGS = re.compile(r"(\.so|\.dll|\.dylib|\.a|\.lib|SHLIBSUFFIX|LIBSUFFIX)\b", re.IGNORECASE)


class CannotEdit(Exception):
    pass


def make_identifier(text):
    return re.sub(r"\W+", "_", text).strip("_").lower()


def choose_variable(library_name, taken):
    if "library" not in taken:
        return "library"
    base = make_identifier(library_name)
    if not base or base[0].isdigit():
        base = "other_" + base
    candidate = f"{base}_library"
    number = 2
    while candidate in taken:
        candidate = f"{base}_library_{number}"
        number += 1
    return candidate


def make_code(environment, variable, current, indentation=""):
    lines = [
        f"{variable}_options = Variables(None, ARGUMENTS)",
        f'{variable}_options.Add(EnumVariable("{variable}", "Library type", "{current}", ["shared", "static"]))',
        f"{variable}_options.Update({environment})",
        f'build_{variable} = {environment}.StaticLibrary if {environment}["{variable}"] == "static"'
        f" else {environment}.SharedLibrary",
    ]
    return "".join(f"{indentation}{line}\n" for line in lines)


def find_call(tree, line):
    calls = [node for node in ast.walk(tree)
             if isinstance(node, ast.Call) and node.lineno <= line <= node.end_lineno]
    library_calls = [node for node in calls
                     if isinstance(node.func, ast.Attribute) and node.func.attr in LIBRARY_TYPES]
    if len(library_calls) == 1:
        return library_calls[0]
    if library_calls:
        raise CannotEdit("There is more than one library on that line.")
    names = {node.func.id for node in calls if isinstance(node.func, ast.Name)}
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.IfExp):
            if any(isinstance(target, ast.Name) and target.id in names for target in node.targets):
                raise CannotEdit("This library can already be switched.")
    raise CannotEdit("The library is not made with a plain env.SharedLibrary(...) or env.StaticLibrary(...) call.")


def find_statement(tree, call):
    statements = [node for node in ast.walk(tree)
                  if isinstance(node, ast.stmt) and node.lineno <= call.lineno and node.end_lineno >= call.end_lineno]
    return max(statements, key=lambda node: (node.lineno, node.col_offset))


def utf16_column(line, byte_column):
    return len(line.encode()[:byte_column].decode().encode("utf-16-le")) // 2


def make_edits(source, request):
    tree = ast.parse(source)
    lines = source.split("\n")
    call = find_call(tree, request["line"])
    if not isinstance(call.func.value, ast.Name):
        raise CannotEdit("The library is not made with a plain environment variable such as env.")
    environment = call.func.value.id
    arguments = call.args[:1] + [keyword.value for keyword in call.keywords if keyword.arg == "target"]
    if any(FIXED_ENDINGS.search(ast.get_source_segment(source, argument) or "") for argument in arguments):
        raise CannotEdit("The file name of this library has a fixed ending, which would be wrong for the other type. "
                         "Remove the ending first, SCons adds the right one.")
    statement = find_statement(tree, call)
    line = lines[statement.lineno - 1]
    indentation = line.encode()[:statement.col_offset].decode()
    if indentation.strip():
        raise CannotEdit("The library shares its line with other code.")

    names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}
    taken = set(request["variables"])
    taken |= {name[:-len("_options")] for name in names if name.endswith("_options")}
    taken |= {name[len("build_"):] for name in names if name.startswith("build_")}
    variable = choose_variable(request["name"], taken)
    current = LIBRARY_TYPES[call.func.attr]
    function = call.func
    between = lines[statement.lineno - 1:function.lineno]
    between[-1] = between[-1].encode()[:function.col_offset].decode()
    return {
        "variable": variable,
        "snippet": make_code(environment, variable, current),
        "edit": {
            "start": [statement.lineno - 1, 0],
            "end": [function.end_lineno - 1, utf16_column(lines[function.end_lineno - 1], function.end_col_offset)],
            "text": make_code(environment, variable, current, indentation) + "\n".join(between) + f"build_{variable}",
        },
    }


def main():
    request = json.loads(sys.argv[1])
    try:
        with open(request["file"], encoding="utf-8-sig") as script:
            result = make_edits(script.read(), request)
    except (CannotEdit, SyntaxError) as error:
        variable = choose_variable(request["name"], set(request["variables"]))
        current = LIBRARY_TYPES.get(request["builder"], "shared")
        snippet = make_code("env", variable, current) + f'build_{variable}("{request["name"]}", sources)\n'
        result = {"error": str(error), "snippet": snippet}
    print(json.dumps(result))


if __name__ == "__main__":
    main()

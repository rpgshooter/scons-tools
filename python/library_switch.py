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
SUFFIX_LOOKUP = re.compile(r"""\b\w+\[\s*["'](?:SH)?LIBSUFFIX["']\s*\]""")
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


def make_code(environment, variable, current, indentation="", with_suffix=False):
    lines = [
        f"{variable}_options = Variables(None, ARGUMENTS)",
        f'{variable}_options.Add(EnumVariable("{variable}", "Library type", "{current}", ["shared", "static"]))',
        f"{variable}_options.Update({environment})",
        f'build_{variable} = {environment}.StaticLibrary if {environment}["{variable}"] == "static"'
        f" else {environment}.SharedLibrary",
    ]
    if with_suffix:
        lines.append(f'{variable}_suffix = {environment}["LIBSUFFIX"] if {environment}["{variable}"] == "static"'
                     f' else {environment}["SHLIBSUFFIX"]')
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


def assigned_values(statement, name):
    """What a statement puts into a variable."""
    if isinstance(statement, ast.Assign):
        targets, value = statement.targets, statement.value
    elif isinstance(statement, (ast.AugAssign, ast.AnnAssign, ast.NamedExpr)):
        targets, value = [statement.target], statement.value
    elif isinstance(statement, ast.For):
        targets, value = [statement.target], statement.iter
    else:
        return []
    stores = any(isinstance(node, ast.Name) and node.id == name for target in targets for node in ast.walk(target))
    return [value] if stores and value is not None else []


def expand_names(tree, node, line):
    """The node and everything assigned before to the names it uses."""
    found, waiting, seen = [], [node], set()
    while waiting:
        current = waiting.pop()
        found.append(current)
        for name in ast.walk(current):
            if isinstance(name, ast.Name) and name.id not in seen:
                seen.add(name.id)
                waiting += [value for statement in ast.walk(tree)
                            for value in assigned_values(statement, name.id) if statement.lineno < line]
    return found


def make_edits(source, request):
    tree = ast.parse(source)
    lines = source.split("\n")
    call = find_call(tree, request["line"])
    if not isinstance(call.func.value, ast.Name):
        raise CannotEdit("The library is not made with a plain environment variable such as env.")
    environment = call.func.value.id
    arguments = call.args[:1] + [keyword.value for keyword in call.keywords if keyword.arg == "target"]
    argument = arguments[0] if arguments else None
    argument_text = ast.get_source_segment(source, argument) if argument else ""
    with_suffix = SUFFIX_LOOKUP.search(argument_text) is not None
    texts = [SUFFIX_LOOKUP.sub("", argument_text)]
    if argument:
        texts += [ast.get_source_segment(source, node) or ""
                  for node in expand_names(tree, argument, call.lineno)[1:]]
    if any(FIXED_ENDINGS.search(text) for text in texts):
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
    line_starts = [0]
    for text in lines:
        line_starts.append(line_starts[-1] + len(text) + 1)

    def offset(line_number, byte_column):
        return line_starts[line_number - 1] + len(lines[line_number - 1].encode()[:byte_column].decode())

    function = call.func
    start = line_starts[statement.lineno - 1]
    function_start = offset(function.lineno, function.col_offset)
    function_end = offset(function.end_lineno, function.end_col_offset)
    text = make_code(environment, variable, current, indentation, with_suffix)
    text += source[start:function_start] + f"build_{variable}"
    end_line, end_column = function.end_lineno, function.end_col_offset
    if with_suffix:
        argument_start = offset(argument.lineno, argument.col_offset)
        text += source[function_end:argument_start] + SUFFIX_LOOKUP.sub(f"{variable}_suffix", argument_text)
        end_line, end_column = argument.end_lineno, argument.end_col_offset
    try:
        ast.parse(source[:start] + text + source[offset(end_line, end_column):])
    except SyntaxError:
        raise CannotEdit("The library is in a place where no code can be added before it.") from None
    return {
        "variable": variable,
        "snippet": make_code(environment, variable, current, "", with_suffix),
        "edit": {
            "start": [statement.lineno - 1, 0],
            "end": [end_line - 1, utf16_column(lines[end_line - 1], end_column)],
            "text": text,
        },
    }


def main():
    request = json.loads(sys.argv[1])
    try:
        with open(request["file"], encoding="utf-8-sig") as script:
            try:
                source = script.read()
            except UnicodeDecodeError:
                raise CannotEdit("The file is not saved as UTF-8.") from None
        result = make_edits(source, request)
    except (CannotEdit, SyntaxError) as error:
        variable = choose_variable(request["name"], set(request["variables"]))
        current = LIBRARY_TYPES.get(request["builder"], "shared")
        snippet = make_code("env", variable, current) + f'build_{variable}("{request["name"]}", sources)\n'
        result = {"error": str(error), "snippet": snippet}
    print(json.dumps(result))


if __name__ == "__main__":
    main()

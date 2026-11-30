"""Automatic format check for LLM-written code (step 2 of the recommendations in README.md). No model call.

    from format_check import format_check
    problem = format_check(code, func="fit_decay", inputs=["df", "t", "y"])
    if problem:
        ...  # re-ask the model once, pasting `problem`

Returns "" if the code looks usable, otherwise one sentence you can send back to the model.
"""
import ast


def format_check(code: str, func: str | None = None, inputs=()) -> str:
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return f"The code is not valid Python ({e.msg}, line {e.lineno})."
    if func and not any(isinstance(n, ast.FunctionDef) and n.name == func for n in ast.walk(tree)):
        return f"Please define the function `{func}` with a `def` line."
    overwritten = sorted({t.id for n in tree.body if isinstance(n, (ast.Assign, ast.AnnAssign))
                          for t in (n.targets if isinstance(n, ast.Assign) else [n.target])
                          if isinstance(t, ast.Name) and t.id in set(inputs)})
    if overwritten:
        return (f"Do not create or overwrite {', '.join(overwritten)}: they already exist and hold "
                f"my real data. Only write the code that uses them.")
    return ""


if __name__ == "__main__":
    assert format_check("def f(x):\n    return x") == ""
    assert "define" in format_check("x = 1", func="f")
    assert "overwrite df" in format_check("df = pd.DataFrame({'a': [1]})\nresult = df.a.sum()", inputs=["df"])
    assert "not valid" in format_check("def f(:")
    print("format_check: all checks passed")

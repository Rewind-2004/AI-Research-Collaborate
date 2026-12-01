/* Every prompt the assistant sends. Each builder takes only what that step is allowed to see:
   - the code writer never sees the person's known-answer case or any test (E10: seeing one check
     led models to tune the code to it);
   - the test writer and the test checker never see the code, so tests are an independent opinion
     (AlphaCodium, CodeT);
   - the reviewer must back every finding with a test that the page then runs (verified review). */
(() => {
  'use strict';
  const HELPERS = 'check_close(actual, expected, rel=1e-6, abs=0.0, label=""), check_equal(actual, expected, label=""), check_true(condition, label=""), check_raises(ExceptionType, function, *args, **kwargs)';

  function brief(project) {
    if (!project) return '';
    const parts = [];
    if (project.name) parts.push('Project: ' + project.name);
    if (project.question) parts.push('Research question: ' + project.question);
    if (project.conventions) parts.push('Conventions (units, data formats, names): ' + project.conventions);
    return parts.length ? parts.join('\n') : '';
  }

  function contextBlock(context) {
    if (!context || !context.length) return '';
    return 'Relevant project files (read-only; import from them rather than rewriting them, and match their names and units):\n' +
      context.map(f => `--- ${f.path}${f.note ? ' (' + f.note + ')' : ''} ---\n${f.text}`).join('\n');
  }

  // Real run (gemma4:26b, Check my code): code with weights 1/sigma under a request for an
  // "inverse-variance" mean led to the question "1/sigma or 1/sigma^2?" with the bug as default.
  const SETTLED = 'Never ask about something the request already settles: a named method or quantity fixes its formula (for example "inverse-variance weighting" means weights 1/sigma^2, "in degrees" means the angle must be converted for math.sin).';

  function specText(spec) {
    const lines = [`Write \`${spec.signature}\`.`];
    if (spec.summary) lines.push(spec.summary);
    if (spec.inputs && spec.inputs.length) lines.push('Inputs:\n' + spec.inputs.map(i => `- ${i.name}: ${i.meaning}${i.units ? ' [' + i.units + ']' : ''}${i.type ? ' (' + i.type + ')' : ''}`).join('\n'));
    if (spec.returns) lines.push('Returns: ' + spec.returns);
    if (spec.assumptions && spec.assumptions.length) lines.push('Assumptions:\n' + spec.assumptions.map(a => '- ' + a).join('\n'));
    return lines.join('\n');
  }

  const selectFiles = ({ task, project, fileMap }) => ({
    system: 'You choose which files of a research project a programmer must read before writing new code. Reply with JSON only.',
    user: [brief(project), 'Task:\n' + task, 'Project file map (path, size, and what each file defines or contains):\n' + fileMap,
      'Pick at most 6 files the new code must call, read, or stay consistent with (same function names, column names, units). Prefer files that define functions the task needs and data files it will read. Skip unrelated files.',
      'Reply as {"files": [{"path": "exact path from the map", "why": "one short reason"}]}. Use {"files": []} if none are needed.'].filter(Boolean).join('\n\n'),
    maxTokens: 1500,
  });

  const spec = ({ task, project, context }) => ({
    system: 'You turn a scientist\'s request into a precise Python function interface. You do not write the implementation. Reply with JSON only.',
    user: [brief(project), contextBlock(context), 'Request:\n' + task,
      'Design one top-level function that does what the request asks. Keep any function name the request gives, and reuse names, column names and units from the project files. If the task is mostly a plot or a file, design a function that returns the figure or table so it can be checked.',
      'Reply as {"function": "name", "signature": "def name(arg1, arg2, *, option=default) -> type", "summary": "one sentence", "inputs": [{"name": "", "meaning": "", "type": "", "units": ""}], "returns": "what and in which units", "assumptions": ["each choice you made that the request did not state"], "questions": [{"question": "only a choice that would change the result", "why": "how the answer changes the result", "default": "what you will assume if not told", "options": ["the default", "another reasonable choice"]}]}. Ask at most 3 questions, and only when a reasonable scientist could want a different answer; use [] when the request is clear.', SETTLED].filter(Boolean).join('\n\n'),
    maxTokens: 2000,
  });

  const code = ({ task, project, context, spec: s, variant }) => ({
    system: 'You write correct, readable Python for scientists. Reply with only the code in one ```python block.',
    user: [brief(project), contextBlock(context), 'Goal: ' + task, specText(s),
      'Define the function at top level. Use only the standard library, numpy, scipy, pandas or matplotlib unless the project files use something else. Do not run anything when the file is imported: no example data, no demo calls, no plt.show(). Raise a clear ValueError for inputs that cannot be handled.',
      variant ? 'Write it in a different way from the most common approach (for example a different algorithm or library routine), but with exactly the same signature and behaviour.' : '',
      'Return only the code in one ```python block.'].filter(Boolean).join('\n\n'),
    maxTokens: 6000,
  });

  const tests = ({ task, project, spec: s, knownCase, dataNotes }) => ({
    system: 'You write tests for a Python function you cannot see. A scientist will trust the code only if it passes your tests, so every expected value must be justified without running any code.',
    user: [brief(project), 'Request:\n' + task, specText(s),
      knownCase ? 'The scientist\'s own check (use it exactly, with its numbers, in a test named test_known_...):\n' + knownCase : '',
      dataNotes ? 'What the project\'s data files look like:\n' + dataNotes : '',
      `Write 5 to 8 test functions in one \`\`\`python block. \`${s.function}\` and these helpers already exist, so do not import or define them: ${HELPERS}. You may import math and numpy.`,
      'Name each test by its kind:\n' +
      '- test_known_*: the scientist\'s own check, if one was given.\n' +
      '- test_hand_*: small inputs whose answer you work out by hand; write the arithmetic in a comment.\n' +
      '- test_scale_*: the same kind of check at very different magnitudes (for example 1e-3 and 1e3) when a quantity can vary widely.\n' +
      '- test_property_*: a law that holds for any valid input: conservation, symmetry, monotonic behaviour, units consistency, a known limit.\n' +
      '- test_edge_*: empty, single, zero, negative, unsorted or missing values, only where the request makes the right behaviour clear. Use check_raises only when the request implies an error.',
      'Use check_close with a tolerance suited to the numerics. Keep each test fast and independent; seed any randomness. Do not guess behaviour the request leaves open: list it in comments starting with "# OPEN QUESTION:" instead.',
      'Return only the tests in one ```python block.'].filter(Boolean).join('\n\n'),
    maxTokens: 6000,
  });

  const judge = ({ task, spec: s, failures, knownCase }) => ({
    system: 'You check whether failing tests expect the right answer. You cannot see the code; judge each test only against the request. Reply with JSON only.',
    user: ['Request:\n' + task, specText(s),
      knownCase ? 'The scientist\'s own check, which is correct by definition:\n' + knownCase : '',
      'These tests failed when run on someone\'s code:\n' + failures.map(f => `### ${f.name}\n${f.source}\nResult: ${f.message}${f.note ? '\nNote: ' + f.note : ''}`).join('\n\n'),
      'For each test, recompute its expected value yourself from the request, step by step, then decide: is the test\'s expectation what the request asks for?',
      'The request and the scientist\'s own check outrank any answers to questions listed after the request. If such an answer contradicts them (for example a different formula from the one the request names), do not call a test wrong because of that answer: mark it "unsure" and say what conflicts.',
      'A test that compares two results of the function with each other (a symmetry, a limit, an invariance) has no expected number: judge whether the relation itself holds for what the request asks, not the numbers it printed.',
      'When the test checks one number, also write your calculation as a single Python expression from the test\'s inputs, for example "(1e6 - 32) * 5 / 9 + 273.15" (math functions such as log, exp, sqrt and pi may be used; do not call the function under test). It will be evaluated exactly, so the arithmetic does not have to be done in your head.',
      'Reply as {"verdicts": [{"test": "name", "expectation": "right" | "wrong" | "unsure", "work": "your calculation", "expected_python": "expression, or empty", "reason": "one sentence"}]}. Use "unsure" when the request does not settle it.'].filter(Boolean).join('\n\n'),
    maxTokens: 3000,
  });

  const fix = ({ task, spec: s, codeText, failures, loadError, rejected, hidden }) => ({
    system: 'You fix Python code using the exact results of tests that were run on it. Reply with only the corrected code in one ```python block.',
    user: ['Goal: ' + task, specText(s), 'Current code:\n```python\n' + codeText + '```',
      loadError ? 'The code could not be imported:\n' + loadError
        : 'These checks failed:\n' + failures.map(f => `### ${f.name}\n${f.source ? f.source + '\n' : ''}Result: ${f.message}`).join('\n\n'),
      hidden && hidden.length ? 'Checks you cannot see also fail. They are about: ' + hidden.join('; ') + '. Fix the general behaviour; do not guess their inputs.' : '',
      rejected && rejected.length ? 'Earlier fix attempts were rejected because ' + rejected.join('; ') + '. Try a different correction.' : '',
      'Find the cause and fix it. Keep the function name and signature. Do not special-case these inputs: the code will be re-run on other checks you have not seen. Never round or truncate results to make a check pass: a difference in the 15th or 16th significant digit is floating-point rounding, not a bug, and rounding to a fixed number of decimals destroys small values. Never snap a result to a value it is close to either (for example `if math.isclose(x, 0, abs_tol=1e-14): return 0.0`): that silently changes genuinely small results. Return the complete corrected code in one ```python block.'].filter(Boolean).join('\n\n'),
    maxTokens: 6000,
  });

  const LENSES = {
    general: 'wrong formulas or units, misuse of library functions, wrong axis or index, off-by-one errors, mishandled inputs that the request implies, numerical instability, silently wrong data handling (NaN, sorting, duplicates)',
    science: 'formulas, physical or statistical correctness, units and unit conversions, and whether the method matches the request',
    numerics: 'edge inputs, numerical stability and precision, array shapes and axes, and data handling (NaN, sorting, duplicates, dtypes)',
  };

  const review = ({ task, spec: s, codeText, context, passed, lens = 'general' }) => ({
    system: 'You review scientific Python for bugs that would change a result. You must back every finding with a test that fails on this code if the bug is real; findings without a test are discarded. Reply with JSON only.',
    user: [contextBlock(context), 'Goal: ' + task, specText(s),
      'Code (line numbers added):\n' + codeText.split('\n').map((l, i) => String(i + 1).padStart(3) + '  ' + l).join('\n'),
      passed && passed.length ? 'Checks this code already passes: ' + passed.join(', ') : '',
      'Look for: ' + LENSES[lens] + '. Ignore style, naming, comments, type hints, performance and refactoring: they are out of scope.',
      `For each finding write a test named test_finding_1, test_finding_2, ... that calls \`${s.function}\` on an input where the bug shows and checks the value the request demands, worked out by hand in a comment. The helpers ${HELPERS} exist. A finding counts only if its test fails.`,
      'Reply as {"findings": [{"title": "short", "line": 12, "category": "formula" | "units" | "edge case" | "numerics" | "data handling" | "other", "severity": "important" | "minor", "why": "what goes wrong and when", "test": "def test_finding_1():\\n    ..."}]}. At most 4 findings. If nothing would change a result, reply {"findings": []}.'].filter(Boolean).join('\n\n'),
    maxTokens: 5000,
  });

  const describeCode = ({ codeText, description }) => ({
    system: 'You describe what a scientist wants a piece of code to do, as a function interface. Reply with JSON only.',
    user: ['Code:\n```python\n' + codeText + '```', description ? 'What the scientist says it should do:\n' + description : '',
      'Pick the main function to test (the one the description is about). Describe what it SHOULD do according to the scientist\'s words; where they are silent, describe the evident intent, not the code\'s quirks.',
      'Reply as {"function": "name", "signature": "def ... exactly as in the code", "summary": "one sentence", "inputs": [{"name": "", "meaning": "", "type": "", "units": ""}], "returns": "", "assumptions": ["intent you inferred rather than read in the description"], "questions": [{"question": "only a choice that would change the result", "why": "how the answer changes the result", "default": "what you will assume if not told", "options": ["the default", "another reasonable choice"]}]}. Ask at most 3 questions, only about behaviour the description leaves open and that would change a result; use [] otherwise.', SETTLED,
      'The code may contain exactly the mistake the scientist wants found. Take every default from the description or the standard definition in the field, never from what the code happens to do: where the code disagrees with the description, that is for the tests to catch, not a question.'].filter(Boolean).join('\n\n'),
    maxTokens: 2000,
  });

  const ideaQueries = ({ idea, background }) => ({
    system: 'You help a researcher check a research idea against the literature. Reply with JSON only.',
    user: ['Idea or question:\n' + idea, background ? 'Researcher\'s field and background:\n' + background : '',
      'Write 3 short literature search queries (3 to 7 words each, the terms papers would use) that would find (1) work that already did this, (2) the closest methods, (3) the underlying theory or data. Also say whether the idea is, or depends on, a well-known open problem.',
      'Reply as {"restated": "the idea in one precise sentence", "field": "main field", "queries": ["", "", ""], "open_problem": "name of the famous open problem it depends on, or null"}'].filter(Boolean).join('\n\n'),
    maxTokens: 1500,
  });

  const ideaReport = ({ idea, background, restated, works, counts, openProblem }) => ({
    system: 'You assess a research idea using only the papers provided, plus general knowledge you label as such. Never mention a paper that is not in the list. Reply with JSON only.',
    user: ['Idea:\n' + idea, restated ? 'Restated: ' + restated : '', background ? 'Researcher\'s background:\n' + background : '',
      openProblem ? 'A first pass suggested it depends on this open problem: ' + openProblem + '. Confirm or reject this.' : '',
      'Search hit counts: ' + counts.map(c => `"${c.query}": ${c.count}`).join('; '),
      'Papers found (cite them only by their id):\n' + works.map(w => `[${w.id}] ${w.title} (${w.year || 'n.d.'}; cited ${w.cited ?? '?'} times)${w.abstract ? ' ' + w.abstract : ''}`).join('\n'),
      'Judge: has this been done; is there enough prior knowledge to start; is it feasible for this researcher now. If it depends on a problem that has resisted solution for decades, say so plainly in "warning" and suggest a tractable version.',
      'Also say what kind of contribution it would be, using any of: higher (better accuracy or quality), faster (less time), stronger (more robust or reliable), cheaper (less data, compute or money), broader (works in new settings or answers new questions). Compare the skills the idea needs with the researcher\'s background ("unclear" when no background is given). Compare up to 5 of the closest papers using only what their abstracts say; write "not in abstract" when an abstract does not say.',
      'Reply as {"novelty": "already done" | "partly explored" | "little prior work found", "prior_knowledge": "strong" | "some" | "thin", "feasibility": "good starting project" | "ambitious but workable" | "high risk" | "likely intractable for now", "summary": "2-3 sentences", "warning": "string or null", "contribution": {"types": ["higher" | "faster" | "stronger" | "cheaper" | "broader"], "explain": "1-2 sentences"}, "skills": [{"skill": "", "status": "have" | "learn" | "unclear", "why": ""}], "comparison": [{"id": "W1", "method": "", "data": "", "finding": "", "limitation": ""}], "your_idea": {"method": "", "data": "", "finding": "what you hope to show", "limitation": "the main risk"}, "closest": [{"id": "W1", "relation": "how it overlaps or differs"}], "gaps": ["what still looks open, based on these papers"], "reading": [{"id": "W2", "why": ""}], "first_steps": ["a small, concrete first project or check"], "ask_yourself": ["questions to settle before starting"], "coverage": "what this search may have missed"}'].filter(Boolean).join('\n\n'),
    maxTokens: 7000,
  });

  /* Improve my code: the original is the reference. The input writer never writes expected values
     (the original computes them) and the rewriter never sees the inputs. */
  const cases = ({ codeText, spec: s, goal, dataNotes }) => ({
    system: 'You choose test inputs for comparing two versions of a Python function. You do not write expected outputs: the original code will compute them.',
    user: ['Original code:\n```python\n' + codeText + '```', specText(s), goal ? 'The new version is meant to: ' + goal : '',
      dataNotes ? 'What the project\'s data files look like:\n' + dataNotes : '',
      `Write \`def cases():\` returning a list of 12 to 25 inputs for \`${s.function}\`. Each item is a tuple of positional arguments, or a dict with keys "args" (the list of positional arguments), "kwargs" and "label" (a few words saying what the input tests). A function that takes one list needs that list wrapped: {"args": [[1, 2, 3]]} calls f([1, 2, 3]), while {"args": [1, 2, 3]} would call f(1, 2, 3). Cover typical inputs and, where they make sense for these input types: empty, a single element, zero, negative values, NaN, inf, -0.0, repeated values, unsorted values, very small and very large magnitudes, and a few random inputs made with a fixed seed. Inputs the original rejects with an error are welcome: the new version must raise the same kind of error.`,
      'Also write `def big_case():` returning one input for timing, in the same form. If the goal names an input size (for example "5000 points"), use exactly that size; otherwise make it large enough that the original takes roughly 0.1 to 1 second.',
      'You may import math, random and numpy. Do not import or call the function. Return only the code in one ```python block.'].filter(Boolean).join('\n\n'),
    maxTokens: 4000,
  });

  const improve = ({ codeText, spec: s, goal, context, project }) => ({
    system: 'You rewrite Python for a scientist without changing what it computes. Reply with only the complete new code in one ```python block.',
    user: [brief(project), contextBlock(context), 'What should change: ' + (goal || 'make it clearer and faster'), specText(s),
      'Original code:\n```python\n' + codeText + '```',
      `Keep \`${s.function}\` with the same name and signature, and the same result for every input, including empty inputs, NaN, infinities and the errors it raises. Do not modify the inputs unless the original does. You may restructure, simplify or vectorize (for example with numpy). Keep every other function the file defines.`,
      'Return the complete new file in one ```python block.'].filter(Boolean).join('\n\n'),
    maxTokens: 6000,
  });

  const improveFix = ({ codeText, original, goal, spec: s, mismatches, hiddenLabels, loadError }) => ({
    system: 'You correct a rewritten Python function so that it gives exactly the same results as the original. Reply with only the corrected code in one ```python block.',
    user: ['What the rewrite is for: ' + (goal || 'clearer and faster code'), 'Original code (the reference):\n```python\n' + original + '```',
      'Current rewrite:\n```python\n' + codeText + '```',
      loadError ? 'The rewrite could not be imported:\n' + loadError
        : 'Inputs where the rewrite differs from the original:\n' + mismatches.map(m => `- ${m.label}: ${s.function}${m.args.startsWith('(') ? m.args : '(' + m.args + ')'}\n  ${m.detail}`).join('\n'),
      hiddenLabels && hiddenLabels.length ? 'Inputs you cannot see also differ. They are described as: ' + hiddenLabels.join('; ') + '. Fix the general behaviour; do not guess their values.' : '',
      'Keep the goal of the rewrite. Do not special-case these inputs. Return the complete corrected file in one ```python block.'].filter(Boolean).join('\n\n'),
    maxTokens: 6000,
  });

  const api = { cases, improve, improveFix, HELPERS, LENSES, brief, specText, selectFiles, spec, code, tests, judge, fix, review, describeCode, ideaQueries, ideaReport };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.CompassPrompts = api;
})();

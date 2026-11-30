/* Guide steps 2 and 4 in the browser: a quick format check and the re-ask / fix prompts.
   Mirrors experiments/src/format_check.py. Runs locally; nothing is sent anywhere. */
(() => {
  'use strict';

  function extractCode(text) {
    const blocks = [...String(text).matchAll(/```(?:python|py)?[^\S\n]*\n([\s\S]*?)```/g)];
    return (blocks.length ? blocks.at(-1)[1] : String(text)).trim();
  }

  // Replace string contents and comments with spaces (newlines kept), so brackets, `def`
  // lines and assignments are only looked for in real code.
  function mask(code) {
    let out = '';
    let i = 0;
    let line = 1;
    let openString = null;
    while (i < code.length) {
      const ch = code[i];
      if (ch === '#') {
        while (i < code.length && code[i] !== '\n') { out += ' '; i++; }
        continue;
      }
      if (ch === '"' || ch === "'") {
        const triple = code.startsWith(ch.repeat(3), i);
        const quote = triple ? ch.repeat(3) : ch;
        const startLine = line;
        out += quote;
        i += quote.length;
        let closed = false;
        while (i < code.length) {
          if (code[i] === '\\') {
            if (code[i + 1] === '\n') line++;
            out += code[i + 1] === '\n' ? ' \n' : '  ';
            i += 2;
            continue;
          }
          if (code.startsWith(quote, i)) { out += quote; i += quote.length; closed = true; break; }
          if (code[i] === '\n') {
            if (!triple) break;
            line++;
            out += '\n';
          } else out += ' ';
          i++;
        }
        if (!closed && !openString) openString = { line: startLine, triple };
        continue;
      }
      if (ch === '\n') line++;
      out += ch;
      i++;
    }
    return { text: out, openString };
  }

  function bracketProblem(masked) {
    const pairs = { ')': '(', ']': '[', '}': '{' };
    const stack = [];
    let line = 1;
    for (const ch of masked) {
      if (ch === '\n') line++;
      else if ('([{'.includes(ch)) stack.push({ ch, line });
      else if (ch in pairs) {
        const top = stack.pop();
        if (!top) return `a closing '${ch}' on line ${line} has no opening bracket`;
        if (top.ch !== pairs[ch]) return `'${top.ch}' opened on line ${top.line} is closed by '${ch}' on line ${line}`;
      }
    }
    return stack.length ? `'${stack.at(-1).ch}' opened on line ${stack.at(-1).line} is never closed` : '';
  }

  function escapeRegex(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function formatCheck(code, func = '', inputs = []) {
    const source = String(code ?? '');
    if (!source.trim()) return 'The answer contains no code.';
    const { text, openString } = mask(source);
    if (openString) {
      return `The code does not look like valid Python: a ${openString.triple ? 'triple-quoted ' : ''}string that starts on line ${openString.line} is never closed.`;
    }
    const brackets = bracketProblem(text);
    if (brackets) return `The code does not look like valid Python: ${brackets}.`;
    const name = String(func ?? '').trim();
    if (name && !new RegExp(`^[^\\S\\n]*(?:async[^\\S\\n]+)?def[^\\S\\n]+${escapeRegex(name)}[^\\S\\n]*\\(`, 'm').test(text)) {
      return `Please define the function \`${name}\` with a \`def\` line.`;
    }
    const wanted = new Set(inputs.map(item => String(item).trim()).filter(Boolean));
    const overwritten = new Set();
    for (const row of text.split('\n')) {
      const match = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?::[^=\n]*)?=(?!=)/.exec(row);
      if (!match) continue;
      for (const target of match[1].split(',').map(part => part.trim())) {
        if (wanted.has(target)) overwritten.add(target);
      }
    }
    if (overwritten.size) {
      return `Do not create or overwrite ${[...overwritten].sort().join(', ')}: they already exist and hold my real data. Only write the code that uses them.`;
    }
    return '';
  }

  function reaskPrompt(code, problem) {
    return `An automatic format check found a problem in your previous answer:\n${problem}\n\nYour previous answer:\n\`\`\`python\n${extractCode(code)}\n\`\`\`\n\nFix this. Keep everything else the same unless it is wrong. Return only the code in one \`\`\`python block.`;
  }

  const checks = { extractCode, formatCheck, reaskPrompt };
  if (typeof module !== 'undefined' && module.exports) module.exports = checks;
  else globalThis.CompassChecks = checks;
})();

'use strict';

/**
 * Minimal, zero-dependency YAML subset parser.
 * Supports mappings, sequences (including sequences of mappings),
 * inline arrays [a, b], quoted/unquoted scalars, booleans, numbers, null,
 * and literal/folded block scalars (| and >).
 */

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1])) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function splitTopLevelComma(text) {
  const items = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && text[i - 1] !== '\\') inDouble = !inDouble;
    if (ch === ',' && !inSingle && !inDouble) {
      items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '') items.push(current.trim());
  return items;
}

function parseScalar(raw) {
  const val = String(raw).trim();
  if (val === '' || val === 'null' || val === '~') return null;
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (val === '[]') return [];
  if (val === '{}') return {};
  if (val.startsWith('[') && val.endsWith(']')) {
    const inner = val.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevelComma(inner).map((item) => parseScalar(item));
  }
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    const inner = val.slice(1, -1);
    if (val.startsWith('"')) {
      return inner.replace(/\\(["\\nrt])/g, function (_m, esc) {
        if (esc === 'n') return '\n';
        if (esc === 'r') return '\r';
        if (esc === 't') return '\t';
        return esc;
      });
    }
    return inner.replace(/''/g, "'");
  }
  if (/^-?\d+$/.test(val)) return Number(val);
  if (/^-?\d+\.\d+$/.test(val)) return Number(val);
  return val;
}

function splitKeyValue(text) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && text[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === ':' && !inSingle && !inDouble) {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return [text.slice(0, i).trim(), text.slice(i + 1).trim()];
      }
    }
  }
  return null;
}

function preprocessLines(source) {
  const rawLines = String(source || '').split(/\r?\n/);
  const lines = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (raw.trim() === '---' || raw.trim() === '...') continue;
    const withoutComment = stripComment(raw);
    if (!withoutComment.trim()) continue;
    const indent = withoutComment.match(/^\s*/)[0].length;
    lines.push({ lineNo: i + 1, indent, text: withoutComment.trim(), raw });
  }
  return lines;
}

function parseBlockScalar(rawLines, startRawIndex, parentIndent, style) {
  const collected = [];
  let blockIndent = null;
  let i = startRawIndex;
  for (; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (!raw.trim()) {
      collected.push('');
      continue;
    }
    const indent = raw.match(/^\s*/)[0].length;
    if (indent <= parentIndent) break;
    if (blockIndent === null) blockIndent = indent;
    collected.push(raw.slice(Math.min(indent, blockIndent)));
  }
  while (collected.length > 0 && collected[collected.length - 1] === '') {
    collected.pop();
  }
  const text = style === '>' ? collected.join(' ').replace(/\s+/g, ' ').trim() : collected.join('\n');
  return { value: text, nextRawIndex: i };
}

function parseYaml(source) {
  const rawLines = String(source || '').split(/\r?\n/);
  const lines = preprocessLines(source);
  if (lines.length === 0) return {};

  let idx = 0;

  function parseBlockScalarFromToken(lineObj, style) {
    const startRawIdx = lineObj.lineNo; // 1-based lineNo is index of next line in 0-based rawLines
    const block = parseBlockScalar(rawLines, startRawIdx, lineObj.indent, style);
    while (idx < lines.length && lines[idx].lineNo <= block.nextRawIndex) {
      idx += 1;
    }
    return block.value;
  }

  function parseNode(expectedIndent) {
    if (idx >= lines.length) return null;
    const current = lines[idx];
    if (current.text.startsWith('- ') || current.text === '-') {
      return parseSequence(expectedIndent);
    }
    return parseMapping(expectedIndent);
  }

  function parseSequence(seqIndent) {
    const arr = [];
    while (idx < lines.length) {
      const line = lines[idx];
      if (line.indent < seqIndent) break;
      if (line.indent > seqIndent) {
        throw new Error(`YAML indentation error at line ${line.lineNo}`);
      }
      if (!line.text.startsWith('- ') && line.text !== '-') break;

      const rest = line.text === '-' ? '' : line.text.slice(2).trim();
      idx += 1;

      if (!rest) {
        if (idx < lines.length && lines[idx].indent > seqIndent) {
          arr.push(parseNode(lines[idx].indent));
        } else {
          arr.push(null);
        }
        continue;
      }

      if (rest === '|' || rest === '>') {
        arr.push(parseBlockScalarFromToken(line, rest));
        continue;
      }

      const kv = splitKeyValue(rest);
      if (kv) {
        const obj = {};
        const key = String(parseScalar(kv[0]));
        const valText = kv[1];
        const itemIndent = seqIndent + 2;
        if (valText === '|' || valText === '>') {
          obj[key] = parseBlockScalarFromToken(line, valText);
        } else if (valText !== '') {
          obj[key] = parseScalar(valText);
        } else if (idx < lines.length && lines[idx].indent > seqIndent) {
          obj[key] = parseNode(lines[idx].indent);
        } else {
          obj[key] = null;
        }
        if (idx < lines.length && lines[idx].indent >= itemIndent && !lines[idx].text.startsWith('- ')) {
          const more = parseMapping(lines[idx].indent);
          Object.keys(more).forEach(function (k) {
            obj[k] = more[k];
          });
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
      }
    }
    return arr;
  }

  function parseMapping(mapIndent) {
    const obj = {};
    while (idx < lines.length) {
      const line = lines[idx];
      if (line.indent < mapIndent) break;
      if (line.indent > mapIndent) {
        throw new Error(`YAML indentation error at line ${line.lineNo}`);
      }
      if (line.text.startsWith('- ') || line.text === '-') break;

      const kv = splitKeyValue(line.text);
      if (!kv) {
        throw new Error(`Invalid YAML mapping at line ${line.lineNo}: ${line.text}`);
      }
      const key = String(parseScalar(kv[0]));
      const valText = kv[1];
      idx += 1;

      if (valText === '|' || valText === '>') {
        obj[key] = parseBlockScalarFromToken(line, valText);
      } else if (valText !== '') {
        obj[key] = parseScalar(valText);
      } else if (idx < lines.length && lines[idx].indent > mapIndent) {
        obj[key] = parseNode(lines[idx].indent);
      } else {
        obj[key] = null;
      }
    }
    return obj;
  }

  return parseNode(lines[0].indent);
}

function parseFrontMatter(markdown) {
  const text = String(markdown || '');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { frontMatter: null, body: text };
  return {
    frontMatter: parseYaml(match[1]),
    body: text.slice(match[0].length),
  };
}

module.exports = {
  parseYaml,
  parseFrontMatter,
  parseScalar,
};

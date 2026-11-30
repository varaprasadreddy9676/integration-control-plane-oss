'use strict';

const { log } = require('../logger');

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const TOKEN = /\s*(===|!==|==|!=|>=|<=|&&|\|\||[()!<>]|\.|\b(?:true|false|null|undefined)\b|(?:\d+(?:\.\d+)?)|(?:[A-Za-z_$][\w$]*)|(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|.)/gy;

function tokenize(source) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  let match;
  while (TOKEN.lastIndex < source.length) {
    match = TOKEN.exec(source);
    if (!match) throw new Error('Invalid condition syntax');
    const token = match[1];
    if (!/^\s+$/.test(token)) tokens.push(token);
  }
  return tokens;
}

function parseCondition(source, context) {
  const tokens = tokenize(String(source));
  let cursor = 0;
  const peek = () => tokens[cursor];
  const take = () => tokens[cursor++];
  const expect = (value) => {
    if (take() !== value) throw new Error('Invalid condition syntax');
  };
  const literalOrName = () => {
    const token = take();
    if (token === undefined) throw new Error('Unexpected end of condition');
    if (token === '(') {
      const value = parseOr();
      expect(')');
      return value;
    }
    if (token === '!') return !truthy(literalOrName());
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (token === 'null') return null;
    if (token === 'undefined') return undefined;
    if (/^\d/.test(token)) return Number(token);
    if (token[0] === "'" || token[0] === '"') return decodeString(token);
    if (!/^[A-Za-z_$][\w$]*$/.test(token)) throw new Error('Unsupported condition expression');
    if (FORBIDDEN_KEYS.has(token) || !Object.prototype.hasOwnProperty.call(context || {}, token)) {
      throw new Error(`Unknown or forbidden condition name: ${token}`);
    }
    let value = context[token];
    while (peek() === '.') {
      take();
      const key = take();
      if (!/^[A-Za-z_$][\w$]*$/.test(key || '') || FORBIDDEN_KEYS.has(key)) {
        throw new Error('Forbidden property access');
      }
      if (value === null || value === undefined || !Object.prototype.hasOwnProperty.call(Object(value), key)) {
        value = undefined;
      } else {
        value = value[key];
      }
    }
    if (peek() === '(' || peek() === '[') throw new Error('Calls and computed properties are not allowed');
    return value;
  };
  const parseCompare = () => {
    let left = literalOrName();
    while (['===', '!==', '==', '!=', '>', '>=', '<', '<='].includes(peek())) {
      const op = take();
      const right = literalOrName();
      switch (op) {
        case '===': left = left === right; break;
        case '!==': left = left !== right; break;
        case '==': left = left == right; break; // Preserve the legacy expression semantics.
        case '!=': left = left != right; break;
        case '>': left = left > right; break;
        case '>=': left = left >= right; break;
        case '<': left = left < right; break;
        case '<=': left = left <= right; break;
      }
    }
    return left;
  };
  const parseAnd = () => {
    let left = parseCompare();
    while (peek() === '&&') {
      take();
      const right = parseCompare();
      left = truthy(left) && right;
    }
    return left;
  };
  const parseOr = () => {
    let left = parseAnd();
    while (peek() === '||') {
      take();
      const right = parseAnd();
      left = truthy(left) || right;
    }
    return left;
  };
  const result = parseOr();
  if (cursor !== tokens.length) throw new Error('Unexpected token in condition');
  return result;
}

function decodeString(token) {
  const body = token.slice(1, -1);
  return body.replace(/\\([\\'"nrt])/g, (_match, escaped) => ({ n: '\n', r: '\r', t: '\t' }[escaped] || escaped));
}

function truthy(value) {
  return Boolean(value);
}

function evaluateCondition(condition, context) {
  if (!condition) return true;
  try {
    return truthy(parseCondition(condition, context || {}));
  } catch (err) {
    log('error', 'Condition evaluation failed', { condition, error: err.message });
    return false;
  }
}

module.exports = { evaluateCondition, parseCondition };

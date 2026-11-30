'use strict';

const fs = require('fs');
const dotenv = require('dotenv');

function loadGeneratedSecrets({ env = process.env, file = '/run/icp-secrets/secrets.env', readFile = fs.readFileSync } = {}) {
  let contents;
  try {
    contents = readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EACCES') return false;
    throw error;
  }
  const generated = dotenv.parse(contents);
  for (const [key, value] of Object.entries(generated)) {
    if (env[key] === undefined || env[key] === '') env[key] = value;
  }
  return true;
}

module.exports = { loadGeneratedSecrets };

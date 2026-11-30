'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_FILE = path.join(__dirname, 'profiles.json');
function validateProfile(profile, name) {
  for (const service of ['backend', 'mongodb', 'clickhouse']) {
    const limit = profile?.[service];
    if (!limit || typeof limit.cpus !== 'number' || !Number.isFinite(limit.cpus) || limit.cpus <= 0) {
      throw new Error(`Profile ${name}: ${service}.cpus must be a positive number`);
    }
    if (typeof limit.memory !== 'string' || !/^\d+(?:m|g)$/i.test(limit.memory)) {
      throw new Error(`Profile ${name}: ${service}.memory must be a positive value ending in m or g`);
    }
    if (Number.parseInt(limit.memory, 10) <= 0) throw new Error(`Profile ${name}: ${service}.memory must be positive`);
  }
  return profile;
}
function loadProfile(name, profiles = JSON.parse(fs.readFileSync(DEFAULT_FILE, 'utf8'))) {
  if (!Object.prototype.hasOwnProperty.call(profiles, name)) throw new Error(`Unknown profile: ${name}`);
  return validateProfile(profiles[name], name);
}
module.exports = { loadProfile, validateProfile };

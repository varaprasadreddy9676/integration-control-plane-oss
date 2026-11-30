// Print only the result unless the caller asks for more (LOG_LEVEL=info).
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';

// `docker compose exec` skips the container entrypoint, which is what loads the generated secrets.
// Load them here so this script reaches the same database the running backend uses.
const fs = require('fs');
try {
  const lines = fs.readFileSync('/run/icp-secrets/secrets.env', 'utf8').split('\n');
  for (const line of lines) {
    const at = line.indexOf('=');
    if (at > 0 && process.env[line.slice(0, at)] === undefined) process.env[line.slice(0, at)] = line.slice(at + 1);
  }
} catch (_error) {
  // No generated secrets file (not a Docker install): use the normal environment.
}

const bcrypt = require('bcryptjs');
const mongodb = require('../src/mongodb');
const data = require('../src/data');
const { log } = require('../src/logger');

function parseArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.replace(/^--/, '');
    const value = args[i + 1];
    out[key] = value;
    i += 0;
  }
  return out;
}

async function main() {
  const args = parseArgs();
  const email = args.email;
  const password = args.password;
  const role = args.role || 'ORG_ADMIN';
  const orgId = args.orgId ? Number(args.orgId) : null;

  if (!email || !password) {
    console.log('Usage: node scripts/create-user.js --email you@example.com --password secret --role SUPER_ADMIN');
    console.log('       node scripts/create-user.js --email user@example.com --password secret --role ADMIN|ORG_ADMIN|ORG_USER --orgId 100');
    process.exit(1);
  }

  // Matches the login rule: only SUPER_ADMIN works across organizations
  // without one. Everyone else must belong to an organization to sign in.
  if (role !== 'SUPER_ADMIN' && (!orgId || !Number.isFinite(orgId))) {
    console.log(`orgId is required for the ${role} role. For the first account on a new install, use --role SUPER_ADMIN.`);
    process.exit(1);
  }

  await mongodb.connect();

  const existing = await data.getUserByEmail(email);
  if (existing) {
    console.log('User already exists:', existing.email);
    process.exit(1);
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await data.createUser({
    email,
    passwordHash,
    role,
    orgId
  });

  log('info', 'User created', {
    id: user._id.toString(),
    email: user.email,
    role: user.role,
    orgId: user.orgId || null
  });

  console.log('Created user:', {
    id: user._id.toString(),
    email: user.email,
    role: user.role,
    orgId: user.orgId || null
  });

  process.exit(0);
}

main().catch((err) => {
  console.error('Failed to create user:', err.message);
  process.exit(1);
});

'use strict';

process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';

const mongodb = require('../src/mongodb');
const data = require('../src/data');

function parseArgs() {
  const args = process.argv.slice(2);
  const result = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].startsWith('--')) result[args[i].slice(2)] = args[i + 1];
  }
  return result;
}

async function main() {
  const email = String(parseArgs().email || '').trim().toLowerCase();
  if (!email) {
    console.error('Usage: node scripts/reset-mfa.js --email administrator@example.com');
    process.exitCode = 1;
    return;
  }
  await mongodb.connect();
  const user = await data.getUserByEmail(email);
  if (!user) {
    console.error('User not found');
    process.exitCode = 1;
    return;
  }
  await mongodb.getDb().collection('users').updateOne(
    { _id: user._id },
    { $unset: { mfa: '', mfaOptOut: '' }, $set: { passwordChangedAt: new Date(), keptSessionHash: null, updatedAt: new Date() } }
  );
  await mongodb.getDb().collection('mfa_challenges').deleteMany({ userId: user._id });
  console.log(`MFA reset for ${email}. All sessions must sign in again.`);
  await mongodb.close().catch(() => {});
}

main().catch((error) => {
  console.error('Failed to reset MFA:', error.message);
  process.exitCode = 1;
});

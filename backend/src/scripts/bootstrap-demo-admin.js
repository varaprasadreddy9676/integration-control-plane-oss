'use strict';

const bcrypt = require('bcryptjs');
require('../config');
const { MongoClient } = require('mongodb');

async function main() {
  const [email, password] = (await new Promise((resolve, reject) => {
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { input += chunk; });
    process.stdin.on('end', () => resolve(input));
    process.stdin.on('error', reject);
  })).trimEnd().split('\n');
  if (!email || !password) throw new Error('Admin credentials were not provided');

  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect();
    const users = client.db(process.env.MONGODB_DATABASE || 'integration_gateway').collection('users');
    const existing = await users.findOne({ role: 'SUPER_ADMIN', isActive: { $ne: false } }, { projection: { _id: 1 } });
    if (existing) return;
    const passwordHash = await bcrypt.hash(password, 12);
    await users.insertOne({
      email: email.trim().toLowerCase(),
      passwordHash,
      role: 'SUPER_ADMIN',
      orgId: null,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } finally {
    await client.close();
  }
}

main().catch(() => {
  process.stderr.write('Demo administrator bootstrap failed. Check service health and retry.\n');
  process.exitCode = 1;
});

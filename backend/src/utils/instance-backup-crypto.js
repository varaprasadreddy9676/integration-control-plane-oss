'use strict';

const crypto = require('crypto');

function deriveKey(passphrase, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(passphrase, salt, 32, (error, key) => error ? reject(error) : resolve(key)));
}

async function encryptBackup(payload, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 12) throw new TypeError('A passphrase with at least 12 characters is required');
  const salt = crypto.randomBytes(16);
  const key = await deriveKey(passphrase, salt);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload))), cipher.final()]);
  return { format: 'icp-instance-backup-encrypted-v1', kdf: 'scrypt', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') };
}

async function decryptBackup(backup, passphrase) {
  if (typeof passphrase !== 'string' || !backup || backup.format !== 'icp-instance-backup-encrypted-v1' || backup.kdf !== 'scrypt') throw new Error('Invalid backup');
  const salt = Buffer.from(backup.salt || '', 'base64');
  const iv = Buffer.from(backup.iv || '', 'base64');
  const tag = Buffer.from(backup.tag || '', 'base64');
  const encrypted = Buffer.from(backup.data || '', 'base64');
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16 || encrypted.length === 0) throw new Error('Invalid backup');
  const key = await deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}

module.exports = { encryptBackup, decryptBackup };

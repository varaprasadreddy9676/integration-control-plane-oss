'use strict';

const crypto = require('crypto');
const config = require('../config');
const mongodb = require('../mongodb');
const emailService = require('./email-service');
const { isIntegrationMailConfigured } = require('./notifications/integration-mailer');
const { isSendingPaused } = require('./sending-guard');
const { log } = require('../logger');

const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const forgotPasswordLocks = new Map();

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function emailTransportConfigured() {
  // Only what someone configured: the mail client has a placeholder address when nothing is set.
  return Boolean(config.communicationServiceUrl || isIntegrationMailConfigured());
}

function isPasswordEmailEnabled() {
  return Boolean(String(config.frontendUrl || '').trim()) && emailTransportConfigured() && !isSendingPaused();
}

function linkUrl(token) {
  const frontendUrl = String(config.frontendUrl || '').replace(/\/+$/, '');
  return `${frontendUrl}/set-password#token=${token}`;
}

function emailHtml(user, token, purpose) {
  const duration = purpose === 'invite' ? '72 hours' : '60 minutes';
  const greeting = escapeHtml(user.name || user.email || 'there');
  const url = escapeHtml(linkUrl(token));
  return [
    `<p>Hello ${greeting},</p>`,
    '<p>Use the link below to set your password:</p>',
    `<p><a href="${url}">Set your password</a></p>`,
    `<p>This link expires in ${duration}. Ignore this email if you did not expect it.</p>`,
  ].join('');
}

async function createPasswordLink(user, purpose) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + (purpose === 'invite' ? INVITE_TTL_MS : RESET_TTL_MS));
  const db = await mongodb.getDbSafe();
  const collection = db.collection('password_links');

  // A user has at most one outstanding password link. The raw token is only
  // held long enough to construct the email and is never persisted or logged.
  await collection.deleteMany({ userId: user._id });
  await collection.insertOne({
    userId: user._id,
    tokenHash: hashToken(token),
    purpose,
    createdAt: now,
    expiresAt,
  });
  return token;
}

async function sendPasswordLink(user, purpose) {
  if (!isPasswordEmailEnabled() || !user || user.isActive === false) return false;

  try {
    if (typeof emailService.initialize === 'function' && !emailService.isConfigured) emailService.initialize();
    const token = await createPasswordLink(user, purpose);
    const result = await emailService.sendEmail({
      to: user.email,
      subject: purpose === 'invite' ? 'Your account is ready' : 'Set your password',
      html: emailHtml(user, token, purpose),
    });
    return result?.success === true;
  } catch (error) {
    // Do not include the generated link or email body in logs.
    log('warn', 'Account email could not be sent', { purpose, errorName: error?.name || 'Error' });
    return false;
  }
}

async function consumePasswordLink(token) {
  if (typeof token !== 'string' || !token) return null;
  const db = await mongodb.getDbSafe();
  const result = await db.collection('password_links').findOneAndDelete({
    tokenHash: hashToken(token),
    expiresAt: { $gt: new Date() },
  });
  return result && Object.hasOwn(result, 'value') ? result.value : result;
}

async function latestPasswordLink(userId) {
  const db = await mongodb.getDbSafe();
  return db.collection('password_links').findOne({ userId });
}

async function sendForgotPasswordLink(user) {
  const key = String(user._id);
  const previous = forgotPasswordLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  forgotPasswordLocks.set(key, current);
  await previous;
  try {
    const latest = await latestPasswordLink(user._id);
    if (latest?.createdAt && Date.now() - new Date(latest.createdAt).getTime() < 2 * 60 * 1000) return false;
    return await sendPasswordLink(user, 'reset');
  } finally {
    release();
    if (forgotPasswordLocks.get(key) === current) forgotPasswordLocks.delete(key);
  }
}

async function deletePasswordLinks(userId) {
  const db = await mongodb.getDbSafe();
  await db.collection('password_links').deleteMany({ userId });
}

module.exports = {
  INVITE_TTL_MS,
  RESET_TTL_MS,
  consumePasswordLink,
  createPasswordLink,
  deletePasswordLinks,
  emailHtml,
  isPasswordEmailEnabled,
  latestPasswordLink,
  sendForgotPasswordLink,
  sendPasswordLink,
};

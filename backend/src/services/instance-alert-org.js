'use strict';

const positive = (value) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

/**
 * Instance-wide problems (a failed backup) are not about one organization, but alerts live in an
 * organization's Alert Center and channels. They go to: the organization chosen in Settings, else the
 * one that sends the gateway's own emails (MAIL_VIA_INTEGRATION_ORG_ID), else the lowest-numbered one.
 */
async function resolveInstanceAlertOrg({ db, setting = null, env = process.env }) {
  const chosen = positive(setting) ?? positive(env.MAIL_VIA_INTEGRATION_ORG_ID);
  if (chosen) return chosen;
  const first = await db.collection('organizations').find({}, { projection: { orgId: 1 } }).sort({ orgId: 1 }).limit(1).next();
  return first ? positive(first.orgId) : null;
}

module.exports = { resolveInstanceAlertOrg };

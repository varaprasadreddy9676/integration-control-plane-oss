const express = require('express');
const { sendingPausedResponse } = require('../services/sending-guard');
const data = require('../data');
const asyncHandler = require('../utils/async-handler');
const emailService = require('../services/email-service');
const dashboardCaptureService = require('../services/dashboard-capture');
const config = require('../config');
const { log, logError } = require('../logger');
const { maskLogResponses } = require('../middleware/mask-log-responses');
const { assertViewAllowed, isPortalScopedSession } = require('../middleware/portal-scope');
const { requirePermission } = require('../middleware/permission');
const { ForbiddenError } = require('../utils/errors');

const router = express.Router();
router.use(maskLogResponses);

router.get(
  '/',
  assertViewAllowed('dashboard'),
  asyncHandler(async (req, res) => {
    // These figures cover every integration in the organization, so a portal session that may only see some
    // of them must not receive them.
    if (req.user?.isPortalSession && !(isPortalScopedSession(req) && req.portalScope.allowAll === true)) {
      throw new ForbiddenError('The dashboard is not available to this portal profile');
    }
    const summary = await data.getDashboardSummary(req.orgId);
    res.json(summary);
  })
);

/**
 * POST /dashboard/send-email
 * Email the organization's delivery figures for the last 24 hours, with a link to the dashboard for `days`.
 */
router.post(
  '/send-email',
  // Sending figures to any address takes them out of the gateway, so it needs the export permission.
  requirePermission('analytics:export'),
  asyncHandler(async (req, res) => {
    if (req.user.isPortalSession) throw new ForbiddenError('Portal sessions cannot email dashboard figures');
    if (config.sending?.paused) return sendingPausedResponse(res);
    const { recipients, days = 1, includePdf = false } = req.body;
    const orgId = req.orgId;

    // Validate recipients
    if (!recipients || !Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Recipients array is required',
      });
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const invalidEmails = recipients.filter((email) => !emailRegex.test(email));
    if (invalidEmails.length > 0) {
      return res.status(400).json({
        success: false,
        error: `Invalid email addresses: ${invalidEmails.join(', ')}`,
      });
    }

    if (!Number.isInteger(days) || days < 1 || days > 90) {
      return res.status(400).json({ success: false, error: 'days must be a whole number from 1 to 90' });
    }
    // The console only opens for a signed-in person, so the server cannot draw it for an attachment.
    if (includePdf) {
      return res.status(400).json({
        success: false,
        error: 'A PDF cannot be attached. Send the email without it, or export the PDF from the dashboard.',
      });
    }

    try {
      const tenantInfo = await data.getTenant(orgId);
      const entityName = tenantInfo?.tenantName || `Entity ${orgId}`;

      const summary = await dashboardCaptureService.getDashboardSummary({ orgId });

      const frontendUrl = config.frontendUrl || process.env.FRONTEND_URL || 'http://localhost:5174';
      const dashboardUrl = `${frontendUrl}/dashboard?orgId=${orgId}&days=${days}`;

      log('info', `[Dashboard] Sending email to ${recipients.length} recipient(s)`, { orgId });
      const emailResult = await emailService.sendDailyReport({
        to: recipients,
        orgId,
        entityName,
        dashboardUrl,
        summary,
      });

      if (!emailResult.success) {
        return res.status(500).json({
          success: false,
          error: emailResult.error || 'Failed to send email',
        });
      }

      res.json({
        success: true,
        message: 'Dashboard email sent successfully',
        recipients: emailResult.recipients,
        messageId: emailResult.messageId,
      });
    } catch (error) {
      await logError(error, { scope: 'Dashboard', action: 'sendEmail', orgId });
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  })
);

module.exports = router;

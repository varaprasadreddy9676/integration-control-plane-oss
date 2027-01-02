'use strict';

// Public routes are individually listed here so new public endpoints require review.
module.exports = [
  { mount: '/api/v1/public/integrations', method: 'GET', path: '/:type' },
  { mount: '/api/v1/public/integrations', method: 'POST', path: '/:type' },
  { mount: '/api/v1/public/integrations', method: 'PUT', path: '/:type' },
  { mount: '/api/v1/auth', method: 'POST', path: '/login' },
  { mount: '/api/v1/auth', method: 'GET', path: '/password-emails' },
  { mount: '/api/v1/auth', method: 'POST', path: '/forgot-password' },
  { mount: '/api/v1/auth', method: 'POST', path: '/set-password' },
  { mount: '/api/v1/auth', method: 'POST', path: '/mfa/verify' },
  { mount: '/api/v1/auth', method: 'POST', path: '/mfa/setup' },
  { mount: '/api/v1/auth', method: 'POST', path: '/mfa/enable' },
  { mount: '/api/v1/auth', method: 'POST', path: '/mfa/skip' },
  { mount: '/api/v1/auth', method: 'GET', path: '/sso/config' },
  { mount: '/api/v1/auth', method: 'GET', path: '/sso/start' },
  { mount: '/api/v1/auth', method: 'GET', path: '/sso/callback' },
  { mount: '/api/v1/auth', method: 'POST', path: '/sso/exchange' },
  { mount: '/api/v1/auth', method: 'POST', path: '/portal/launch' },
  { mount: '/api/v1/auth', method: 'POST', path: '/portal/refresh' },
];

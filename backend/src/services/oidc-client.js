'use strict';

let oidcClientPromise;

function getOidcClient() {
  if (!oidcClientPromise) {
    oidcClientPromise = import('openid-client').catch((error) => {
      oidcClientPromise = null;
      throw error;
    });
  }
  return oidcClientPromise;
}

module.exports = { getOidcClient };

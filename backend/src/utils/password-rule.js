'use strict';

/** The one rule for every password the gateway stores. Returns what is wrong with it, or null. */
function passwordError(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) return 'Use a password between 12 and 128 characters.';
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    return 'Include an uppercase letter, a lowercase letter, a number, and a symbol.';
  }
  return null;
}

module.exports = { passwordError };

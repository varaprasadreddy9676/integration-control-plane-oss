const crypto = require('crypto');

const fetchFn = global.fetch.bind(global);
const AbortControllerImpl = global.AbortController;

function uuidv4() {
  return crypto.randomUUID();
}

module.exports = {
  fetch: fetchFn,
  AbortController: AbortControllerImpl,
  uuidv4,
};

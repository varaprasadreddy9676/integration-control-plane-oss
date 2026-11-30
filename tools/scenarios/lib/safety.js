'use strict';

function assertLocalUrl(value, label = 'URL') {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} must be a valid localhost URL`); }
  const host = url.hostname.toLowerCase();
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) throw new Error(`${label} must target localhost`);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${label} must use HTTP(S)`);
  return url;
}

function assertProject(project) {
  if (project !== 'icp-qa') throw new Error('Docker project must be exactly icp-qa');
}

function assertContainerName(name) {
  if (name !== 'icp-qa-scn-target') throw new Error('Refusing to touch a container outside the scenario target');
}

function assertChaosContainer(name) {
  if (name !== 'icp-qa-clickhouse-1') throw new Error('Chaos may only touch icp-qa-clickhouse-1');
}

module.exports = { assertLocalUrl, assertProject, assertContainerName, assertChaosContainer };

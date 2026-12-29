'use strict';

const { createLocalDestination } = require('./local');
const { createS3Destination } = require('./s3');
const { createAzureDestination } = require('./azure');

// Add a new place to keep backups by adding one file here that returns
// { type, describe, put, get, list, remove, test } and listing it below.
const factories = { local: createLocalDestination, s3: createS3Destination, azure: createAzureDestination };

function createDestination(config) {
  const factory = factories[config && config.type];
  if (!factory) throw new Error(`Unsupported backup destination: ${config && config.type}`);
  return factory(config);
}

module.exports = { createDestination, destinationTypes: Object.keys(factories) };

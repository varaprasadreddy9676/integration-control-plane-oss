'use strict';

// Minimal in-memory stand-in for a MongoDB database, enough for the backup engine:
// find with {_id:{$gte}} / {}, countDocuments, insertMany, indexes, createIndex, drop.
const { ObjectId } = require('bson');

function matches(doc, query) {
  const id = query && query._id;
  if (id === undefined) return true;
  if (id && typeof id === 'object' && id.$gte !== undefined) return String(doc._id) >= String(id.$gte);
  if (id && typeof id === 'object' && id.$lt !== undefined) return String(doc._id) < String(id.$lt);
  return String(doc._id) === String(id);
}

function makeCollection(store, name) {
  const docs = () => store.data.get(name);
  return {
    find(query = {}) {
      const list = docs().filter((doc) => matches(doc, query));
      let rows = list;
      const cursor = {
        async *[Symbol.asyncIterator]() { for (const doc of rows) yield doc; },
        sort(spec) { const [[key, dir]] = Object.entries(spec); rows = [...rows].sort((a, b) => (a[key] < b[key] ? 1 : -1) * (dir < 0 ? 1 : -1) * -1 * -1); return cursor; },
        limit(n) { rows = rows.slice(0, n); return cursor; },
        async toArray() { return [...rows]; },
      };
      return cursor;
    },
    async countDocuments(query = {}) { return docs().filter((doc) => matches(doc, query)).length; },
    async insertMany(batch) {
      const seen = new Set(docs().map((doc) => String(doc._id)));
      const fresh = batch.filter((doc) => !seen.has(String(doc._id)));
      if (fresh.length !== batch.length) {
        docs().push(...fresh);
        throw Object.assign(new Error('duplicate key'), { code: 11000, name: 'MongoBulkWriteError', result: { insertedCount: fresh.length } });
      }
      docs().push(...batch);
      return { insertedCount: batch.length };
    },
    async indexes() { return store.indexes.get(name) || [{ v: 2, key: { _id: 1 }, name: '_id_' }]; },
    async createIndex(key, options = {}) {
      const list = store.indexes.get(name) || [{ v: 2, key: { _id: 1 }, name: '_id_' }];
      list.push({ v: 2, key, name: options.name || Object.keys(key).join('_'), ...options });
      store.indexes.set(name, list);
    },
    async deleteMany(query = {}) {
      const keep = docs().filter((doc) => !matches(doc, query));
      const deletedCount = docs().length - keep.length;
      store.data.set(name, keep);
      return { deletedCount };
    },
    async findOne(query = {}) { return docs().find((doc) => matches(doc, query)) || null; },
    async insertOne(doc) { docs().push(doc); return { insertedId: doc._id }; },
    async replaceOne(query, doc, options = {}) {
      const i = docs().findIndex((d) => matches(d, query));
      if (i >= 0) docs()[i] = doc; else if (options.upsert) docs().push(doc);
    },
    async updateOne(query, update, options = {}) {
      let doc = docs().find((d) => matches(d, query));
      if (!doc && options.upsert) { doc = { _id: query._id }; docs().push(doc); }
      if (doc && update.$set) Object.assign(doc, update.$set);
    },
  };
}

function createFakeDb(initial = {}) {
  const store = { data: new Map(), indexes: new Map() };
  for (const [name, docs] of Object.entries(initial)) store.data.set(name, [...docs]);
  const db = {
    store,
    collection(name) {
      if (!store.data.has(name)) store.data.set(name, []);
      return makeCollection(store, name);
    },
    listCollections() { return { async toArray() { return [...store.data.keys()].map((name) => ({ name, type: 'collection' })); } }; },
    async dropDatabase() { store.data.clear(); store.indexes.clear(); },
  };
  return db;
}

/** ObjectId whose timestamp is the given millisecond time, with a counter to keep ids unique. */
let counter = 0;
function idAt(ms) {
  counter += 1;
  const hex = Math.floor(ms / 1000).toString(16).padStart(8, '0') + counter.toString(16).padStart(16, '0');
  return new ObjectId(hex);
}

module.exports = { createFakeDb, idAt };

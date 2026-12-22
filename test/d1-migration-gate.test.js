import test from 'node:test';
import assert from 'node:assert/strict';
import { assessMigrationState, parseAppliedLedgerRows, parseMigrationInventory, parseWranglerJson, validateApproval } from '../scripts/d1-migration-gate.mjs';

const databaseId = '12345678-1234-4234-8234-123456789abc';
const revision = 'a'.repeat(40);
const inventory = ['0001_usage.sql', '0002_v1.sql', '0003_retention_indexes.sql'];
const fileHashes = Object.fromEntries(inventory.map((name, index) => [name, String(index + 1).repeat(64)]));
const assess = (applied, ledgerExists = applied.length > 0) => assessMigrationState({ databaseId, revision, inventory, fileHashes, applied, ledgerExists });
const jsonResult = results => JSON.stringify([{ success: true, results, meta: { duration: 1 } }]);

test('parses Wrangler v4 D1 execute --json fixture and rejects malformed/unrecognized output', () => {
  assert.deepEqual(parseWranglerJson(jsonResult([{ name: 'd1_migrations' }])), [{ name: 'd1_migrations' }]);
  assert.deepEqual(parseWranglerJson(jsonResult([])), []);
  assert.throws(() => parseWranglerJson('Migrations to be applied:\n┌──────┐'), /malformed/);
  assert.throws(() => parseWranglerJson('{"results":[]}'), /unrecognized/);
  assert.throws(() => parseWranglerJson(JSON.stringify([{ success: false, results: [] }])), /unrecognized/);
});

test('migration inventory is sorted, contiguous, and rejects malformed, duplicate-number, or missing files', () => {
  assert.deepEqual(parseMigrationInventory([...inventory].reverse()), inventory);
  assert.throws(() => parseMigrationInventory(['0001_usage.sql', '0003_later.sql']), /gap/);
  assert.throws(() => parseMigrationInventory(['0001_usage.sql', '0001_duplicate.sql']), /Duplicate/);
  assert.throws(() => parseMigrationInventory(['README.md']), /Unrecognized/);
});

test('applied migration ledger rows require contiguous IDs and recognizable names', () => {
  assert.deepEqual(parseAppliedLedgerRows([{ id: 1, name: inventory[0] }, { id: 2, name: inventory[1] }]), inventory.slice(0, 2));
  assert.throws(() => parseAppliedLedgerRows([{ id: 2, name: inventory[1] }]), /malformed/);
  assert.throws(() => parseAppliedLedgerRows([{ id: 1, name: inventory[0] }, { id: 2, name: inventory[0] }]), /duplicate/);
  assert.throws(() => parseAppliedLedgerRows([{ id: '1', name: inventory[0] }]), /malformed/);
});

test('fingerprint accepts fresh, complete, and legitimately partially applied migration states', () => {
  const fresh = assess([]);
  const emptyLedger = assess([], true);
  const partial = assess(inventory.slice(0, 2));
  const complete = assess(inventory);
  assert.deepEqual(fresh.pending, inventory);
  assert.deepEqual(emptyLedger.pending, inventory);
  assert.deepEqual(partial.pending, ['0003_retention_indexes.sql']);
  assert.deepEqual(complete.pending, []);
  for (const state of [fresh, emptyLedger, partial, complete]) assert.match(state.fingerprint, /^[a-f0-9]{64}$/);
  assert.notEqual(fresh.fingerprint, emptyLedger.fingerprint);
});

test('migration state fails closed for unknown, duplicate, unordered, and missing-history records', () => {
  assert.throws(() => assess(['0009_unknown.sql']), /Unexpected/);
  assert.throws(() => assess(['0001_usage.sql', '0001_usage.sql']), /Duplicate/);
  assert.throws(() => assess(['0001_usage.sql', '0003_retention_indexes.sql']), /valid applied prefix/);
  assert.throws(() => assessMigrationState({ databaseId, revision, inventory, fileHashes: {}, applied: [], ledgerExists: false }), /content hash/);
});

test('fingerprint changes with database, repository revision, or migration content', () => {
  const baseline = assess([]).fingerprint;
  assert.notEqual(assessMigrationState({ databaseId: 'abcdefab-1234-4234-8234-123456789abc', revision, inventory, fileHashes, applied: [], ledgerExists: false }).fingerprint, baseline);
  assert.notEqual(assessMigrationState({ databaseId, revision: 'b'.repeat(40), inventory, fileHashes, applied: [], ledgerExists: false }).fingerprint, baseline);
  const changedHashes = { ...fileHashes, [inventory[0]]: 'f'.repeat(64) };
  assert.notEqual(assessMigrationState({ databaseId, revision, inventory, fileHashes: changedHashes, applied: [], ledgerExists: false }).fingerprint, baseline);
  assert.notEqual(assess(['0001_usage.sql']).fingerprint, baseline);
  assert.notEqual(assess([], true).fingerprint, baseline);
});

test('approval requires exact UUID, fresh fingerprint, and explicit reviewed authorization', () => {
  const state = assess(inventory.slice(0, 1));
  const approved = { suppliedDatabaseId: databaseId, configuredDatabaseId: databaseId, suppliedFingerprint: state.fingerprint, expectedFingerprint: state.fingerprint, confirmation: 'APPROVE_D1_AND_WORKER_DEPLOY' };
  assert.equal(validateApproval(approved), true);
  assert.throws(() => validateApproval({ ...approved, suppliedDatabaseId: 'abcdefab-1234-4234-8234-123456789abc' }), /does not match/);
  assert.throws(() => validateApproval({ ...approved, suppliedDatabaseId: '' }), /missing, malformed/);
  assert.throws(() => validateApproval({ ...approved, suppliedFingerprint: '0'.repeat(64) }), /stale/);
  assert.throws(() => validateApproval({ ...approved, suppliedFingerprint: '' }), /stale/);
  assert.throws(() => validateApproval({ ...approved, confirmation: '' }), /Explicit/);
});

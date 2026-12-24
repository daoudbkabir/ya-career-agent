import test from 'node:test';
import assert from 'node:assert/strict';
import { assessMigrationState, expectedSchemaObjects, findConfiguredDatabase, parseAppliedLedgerRows, parseMigrationInventory, parseSchemaObjects, parseWranglerJson, validateApproval, validateInspectionCredentials } from '../scripts/d1-migration-gate.mjs';

const databaseId = '12345678-1234-4234-8234-123456789abc';
const revision = 'a'.repeat(40);
const inventory = ['0001_usage.sql', '0002_v1.sql', '0003_retention_indexes.sql'];
const fileHashes = Object.fromEntries(inventory.map((name, index) => [name, String(index + 1).repeat(64)]));
const assess = (applied, ledgerExists = applied.length > 0, schemaObjects = expectedSchemaObjects(applied, ledgerExists)) => assessMigrationState({ databaseId, revision, inventory, fileHashes, applied, ledgerExists, schemaObjects });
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

test('schema inventory normalizes supported sqlite_master objects and rejects ambiguous rows', () => {
  assert.deepEqual(parseSchemaObjects([{ type: 'table', name: 'daily_usage', tbl_name: 'daily_usage' }, { type: 'index', name: 'idx_usage', tbl_name: 'daily_usage' }]), [
    { type: 'index', name: 'idx_usage', table: 'daily_usage' }, { type: 'table', name: 'daily_usage', table: 'daily_usage' },
  ]);
  assert.throws(() => parseSchemaObjects([{ type: 'table', name: 'sqlite_sequence', tbl_name: 'sqlite_sequence' }]), /internal object/);
  assert.throws(() => parseSchemaObjects([{ type: 'view', name: '', tbl_name: '' }]), /malformed/);
  assert.throws(() => parseSchemaObjects([{ type: 'table', name: 'daily_usage', tbl_name: 'daily_usage' }, { type: 'table', name: 'daily_usage', tbl_name: 'daily_usage' }]), /duplicate/);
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
  assert.throws(() => assessMigrationState({ databaseId, revision, inventory, fileHashes: {}, applied: [], ledgerExists: false, schemaObjects: expectedSchemaObjects([], false) }), /content hash/);
});

test('migration state fails closed when the ledger is absent but any application schema object exists', () => {
  const legacy = [{ type: 'table', name: 'daily_usage', table: 'daily_usage' }];
  assert.throws(() => assess([], false, legacy), /schema conflicts.*unexpected: table:daily_usage:daily_usage/);
  assert.throws(() => assess([], false, [{ type: 'table', name: 'other_app_table', table: 'other_app_table' }]), /schema conflicts.*unexpected/);
});

test('migration state permits only Cloudflare D1 reserved _cf_KV alongside an otherwise empty schema', () => {
  const systemSchema = [{ type: 'table', name: '_cf_KV', table: '_cf_KV' }];
  assert.deepEqual(assess([], false, systemSchema).schemaObjects, systemSchema);
  assert.throws(() => assess([], false, [{ type: 'table', name: '_cf_other', table: '_cf_other' }]), /schema conflicts.*unexpected/);
  assert.throws(() => assess([], false, [{ type: 'view', name: '_cf_KV', table: '_cf_KV' }]), /schema conflicts.*unexpected/);
});

test('migration state requires the exact schema for each applied prefix and ledger presence', () => {
  const oneApplied = assess(inventory.slice(0, 1));
  assert.deepEqual(oneApplied.schemaObjects, expectedSchemaObjects(inventory.slice(0, 1), true));
  assert.throws(() => assess(inventory.slice(0, 1), true, expectedSchemaObjects(inventory.slice(0, 1), true).filter(object => object.name !== 'daily_usage')), /schema conflicts.*missing: table:daily_usage/);
  assert.throws(() => assess([], true, []), /ledger presence/);
});

test('fingerprint changes with database, repository revision, or migration content', () => {
  const baseline = assess([]).fingerprint;
  const schemaObjects = expectedSchemaObjects([], false);
  assert.notEqual(assessMigrationState({ databaseId: 'abcdefab-1234-4234-8234-123456789abc', revision, inventory, fileHashes, applied: [], ledgerExists: false, schemaObjects }).fingerprint, baseline);
  assert.notEqual(assessMigrationState({ databaseId, revision: 'b'.repeat(40), inventory, fileHashes, applied: [], ledgerExists: false, schemaObjects }).fingerprint, baseline);
  const changedHashes = { ...fileHashes, [inventory[0]]: 'f'.repeat(64) };
  assert.notEqual(assessMigrationState({ databaseId, revision, inventory, fileHashes: changedHashes, applied: [], ledgerExists: false, schemaObjects }).fingerprint, baseline);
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

test('inspection credential checks identify each missing or malformed Actions setting', () => {
  assert.throws(() => validateInspectionCredentials({ token: '', accountId: 'a'.repeat(32) }), /secret CLOUDFLARE_D1_READ_TOKEN/);
  assert.throws(() => validateInspectionCredentials({ token: 'test-only', accountId: '' }), /variable CLOUDFLARE_ACCOUNT_ID/);
  assert.throws(() => validateInspectionCredentials({ token: 'test-only', accountId: 'bad' }), /CLOUDFLARE_ACCOUNT_ID is malformed/);
  assert.equal(validateInspectionCredentials({ token: 'test-only', accountId: 'a'.repeat(32) }), true);
});

test('database lookup confirms UUID and name and classifies Cloudflare API failures without exposing response bodies', async () => {
  const args = { token: 'test-only', accountId: 'a'.repeat(32), databaseId, databaseName: 'ya-career-agent-usage' };
  const ok = async () => ({ ok: true, status: 200, json: async () => ({ success: true, result: [{ uuid: databaseId, name: args.databaseName }] }) });
  assert.equal((await findConfiguredDatabase({ ...args, fetchImpl: ok })).uuid, databaseId);
  const failure = status => async () => ({ ok: false, status, json: async () => ({ errors: [{ message: 'sensitive server detail' }] }) });
  await assert.rejects(findConfiguredDatabase({ ...args, fetchImpl: failure(401) }), /rejected CLOUDFLARE_D1_READ_TOKEN/);
  await assert.rejects(findConfiguredDatabase({ ...args, fetchImpl: failure(403) }), /denied D1 database lookup/);
  await assert.rejects(findConfiguredDatabase({ ...args, fetchImpl: failure(404) }), /could not find the account or D1 database/);
  await assert.rejects(findConfiguredDatabase({ ...args, fetchImpl: failure(500) }), /HTTP 500/);
  await assert.rejects(findConfiguredDatabase({ ...args, fetchImpl: async () => { throw new Error('sensitive server detail'); } }), /Could not reach/);
  await assert.rejects(findConfiguredDatabase({ ...args, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ success: true, result: [{ uuid: 'different', name: args.databaseName }] }) }) }), /not found exactly once/);
});

import { createHash } from 'node:crypto';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIGRATION = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const APPROVAL = 'APPROVE_D1_AND_WORKER_DEPLOY';

export function parseWranglerJson(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('Wrangler JSON output is malformed.'); }
  if (!Array.isArray(value) || value.length !== 1 || !value[0] || value[0].success !== true || !Array.isArray(value[0].results)) {
    throw new Error('Wrangler JSON output has an unrecognized D1 result shape.');
  }
  return value[0].results;
}

export function parseMigrationInventory(files) {
  const names = [...files].sort();
  if (!names.length) throw new Error('No migration files were found.');
  const numbers = new Set();
  names.forEach((name, index) => {
    const match = MIGRATION.exec(name);
    if (!match) throw new Error(`Unrecognized migration filename: ${name}`);
    const number = Number(match[1]);
    if (numbers.has(number)) throw new Error(`Duplicate migration number: ${match[1]}`);
    numbers.add(number);
    if (number !== index + 1) throw new Error(`Migration sequence has a gap or does not start at 0001: ${name}`);
  });
  return names;
}

export function parseAppliedLedgerRows(rows) {
  if (!Array.isArray(rows)) throw new Error('Remote migration ledger output is malformed.');
  const names = new Set();
  return rows.map((row, index) => {
    if (!row || !Number.isSafeInteger(row.id) || row.id !== index + 1 || typeof row.name !== 'string') throw new Error('Remote migration ledger contains malformed, duplicate, or non-contiguous records.');
    if (names.has(row.name)) throw new Error(`Remote migration ledger contains duplicate record: ${row.name}`);
    names.add(row.name);
    return row.name;
  });
}

export function assessMigrationState({ databaseId, revision, inventory, fileHashes, applied, ledgerExists }) {
  if (!UUID.test(databaseId ?? '')) throw new Error('Target D1 database ID is not a UUID.');
  if (!/^[0-9a-f]{40,64}$/i.test(revision ?? '')) throw new Error('Repository revision is missing or malformed.');
  if (!Array.isArray(inventory) || !Array.isArray(applied) || typeof ledgerExists !== 'boolean') throw new Error('Migration state is incomplete.');
  const seen = new Set();
  for (const name of applied) {
    if (typeof name !== 'string' || !inventory.includes(name)) throw new Error(`Unexpected remote migration record: ${String(name)}`);
    if (seen.has(name)) throw new Error(`Duplicate remote migration record: ${name}`);
    seen.add(name);
  }
  const expectedApplied = inventory.slice(0, applied.length);
  if (expectedApplied.some((name, index) => name !== applied[index])) throw new Error('Remote migration history is not a valid applied prefix of the repository migration set.');
  const pending = inventory.slice(applied.length);
  const migrations = inventory.map(name => ({ name, sha256: fileHashes[name] }));
  if (migrations.some(item => !/^[0-9a-f]{64}$/.test(item.sha256 ?? ''))) throw new Error('Migration content hash is missing or malformed.');
  const binding = { databaseId: databaseId.toLowerCase(), revision: revision.toLowerCase(), migrations, ledgerExists, applied, pending };
  const fingerprint = createHash('sha256').update(JSON.stringify(binding)).digest('hex');
  return { databaseId: binding.databaseId, revision: binding.revision, inventory, ledgerExists, applied, pending, eligible: true, fingerprint };
}

export function validateApproval({ suppliedDatabaseId, configuredDatabaseId, suppliedFingerprint, expectedFingerprint, confirmation }) {
  if (!UUID.test(suppliedDatabaseId ?? '') || suppliedDatabaseId.toLowerCase() !== configuredDatabaseId.toLowerCase()) throw new Error('Approval database UUID is missing, malformed, or does not match wrangler.jsonc.');
  if (!/^[a-f0-9]{64}$/.test(suppliedFingerprint ?? '') || suppliedFingerprint !== expectedFingerprint) throw new Error('Approval fingerprint is missing, malformed, stale, or does not match the freshly inspected migration state.');
  if (confirmation !== APPROVAL) throw new Error('Explicit deployment approval is missing or invalid.');
  return true;
}

async function configuredDatabase() {
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  if (!Array.isArray(config.d1_databases) || config.d1_databases.length !== 1) throw new Error('Expected exactly one configured D1 database.');
  const db = config.d1_databases[0];
  if (db.database_name !== 'ya-career-agent-usage' || db.migrations_dir !== 'migrations') throw new Error('D1 database name or migrations directory does not match the reviewed project configuration.');
  if (!UUID.test(db.database_id ?? '')) throw new Error('wrangler.jsonc has no valid D1 database UUID.');
  return db;
}

function runWrangler(args) {
  const result = spawnSync('npx', ['--yes', 'wrangler@4', ...args], { encoding: 'utf8', env: process.env, maxBuffer: 2 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error('Read-only Wrangler D1 inspection failed; refusing to continue.');
  return result.stdout;
}

async function inspectRemote(db) {
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) throw new Error('Cloudflare inspection credentials are not configured.');
  if (!/^[0-9a-f]{32}$/i.test(process.env.CLOUDFLARE_ACCOUNT_ID)) throw new Error('CLOUDFLARE_ACCOUNT_ID is malformed.');
  const tableResults = parseWranglerJson(runWrangler(['d1', 'execute', db.database_name, '--remote', '--json', '--command', "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'"]));
  if (tableResults.length > 1 || (tableResults.length === 1 && tableResults[0].name !== 'd1_migrations')) throw new Error('Migration ledger table inspection returned an ambiguous result.');
  if (!tableResults.length) return { ledgerExists: false, applied: [] };
  const rows = parseWranglerJson(runWrangler(['d1', 'execute', db.database_name, '--remote', '--json', '--command', 'SELECT id, name FROM d1_migrations ORDER BY id']));
  return { ledgerExists: true, applied: parseAppliedLedgerRows(rows) };
}

async function loadInventory() {
  const files = parseMigrationInventory(await readdir('migrations').then(entries => entries.filter(name => name.endsWith('.sql'))));
  const fileHashes = {};
  for (const name of files) fileHashes[name] = createHash('sha256').update(await readFile(`migrations/${name}`)).digest('hex');
  return { files, fileHashes };
}

async function report(state, extra = '') {
  const lines = [
    '## D1 migration inspection',
    `- Target database UUID: \`${state.databaseId}\``,
    `- Repository revision: \`${state.revision}\``,
    `- Repository migrations: ${state.inventory.map(name => `\`${name}\``).join(', ')}`,
    `- Remote migration ledger: ${state.ledgerExists ? 'present' : 'absent (fresh database state)'}`,
    `- Remote applied migrations: ${state.applied.length ? state.applied.map(name => `\`${name}\``).join(', ') : '(none)'}`,
    `- Remote pending migrations: ${state.pending.length ? state.pending.map(name => `\`${name}\``).join(', ') : '(none)'}`,
    `- Unrecognized, duplicate, malformed, or inconsistent state: ${state.eligible ? 'none' : 'present; deployment is blocked'}`,
    `- Eligible for approval: ${state.eligible ? 'YES' : 'NO'}`,
    `- Migration-state fingerprint: \`${state.fingerprint}\``,
    extra,
  ].filter(Boolean).join('\n');
  console.log(lines);
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines}\n`); }
    catch { throw new Error('Could not write the D1 inspection report to the GitHub step summary.'); }
  }
}

export async function inspect({ revision = process.env.GITHUB_SHA } = {}) {
  if (process.env.GITHUB_REF && process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('D1 inspection and deployment approval are restricted to the main branch.');
  const db = await configuredDatabase();
  const { files, fileHashes } = await loadInventory();
  const remote = await inspectRemote(db);
  return assessMigrationState({ databaseId: db.database_id, revision, inventory: files, fileHashes, ...remote });
}

async function main() {
  const mode = process.argv[2];
  try {
    const state = await inspect();
    if (mode === 'inspect') {
      await report(state, 'Read-only inspection only: no migration or deployment was run.');
      return;
    }
    if (mode === 'authorize') {
      validateApproval({
        suppliedDatabaseId: process.env.APPROVED_D1_DATABASE_ID,
        configuredDatabaseId: state.databaseId,
        suppliedFingerprint: process.env.APPROVED_MIGRATION_FINGERPRINT,
        expectedFingerprint: state.fingerprint,
        confirmation: process.env.DEPLOYMENT_CONFIRMATION,
      });
      await report(state, 'Fresh remote inspection matched all supplied approval inputs.');
      return;
    }
    throw new Error('Usage: node scripts/d1-migration-gate.mjs inspect|authorize');
  } catch (error) {
    const blocked = [
      '## D1 migration inspection — BLOCKED',
      '- Remote migration state: unknown or inconsistent; deployment is not eligible.',
      `- Reason: ${error.message}`,
      '- No migration or deployment was run by the inspection or approval check.',
    ].join('\n');
    console.error(blocked);
    if (process.env.GITHUB_STEP_SUMMARY) {
      try { await appendFile(process.env.GITHUB_STEP_SUMMARY, `${blocked}\n`); } catch { console.error('Could not write the blocked-state report to the GitHub step summary.'); }
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();

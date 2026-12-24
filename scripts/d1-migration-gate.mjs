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

export function parseSchemaObjects(rows) {
  if (!Array.isArray(rows)) throw new Error('Remote schema inventory output is malformed.');
  const objects = rows.map(row => {
    if (!row || !['table', 'index', 'view', 'trigger'].includes(row.type) || typeof row.name !== 'string' || !row.name || typeof row.tbl_name !== 'string') {
      throw new Error('Remote schema inventory contains a malformed or unrecognized object.');
    }
    if (row.name.startsWith('sqlite_')) throw new Error('Remote schema inventory unexpectedly includes a SQLite internal object.');
    return { type: row.type, name: row.name, table: row.tbl_name };
  }).sort((a, b) => `${a.type}:${a.name}:${a.table}`.localeCompare(`${b.type}:${b.name}:${b.table}`));
  const keys = objects.map(object => `${object.type}:${object.name}`);
  if (new Set(keys).size !== keys.length) throw new Error('Remote schema inventory contains duplicate objects.');
  return objects;
}

const APPLICATION_SCHEMA = [
  [],
  [{ type: 'table', name: 'daily_usage', table: 'daily_usage' }],
  [
    { type: 'table', name: 'admin_audit', table: 'admin_audit' },
    { type: 'table', name: 'daily_usage', table: 'daily_usage' },
    { type: 'table', name: 'faqs', table: 'faqs' },
    { type: 'table', name: 'feedback', table: 'feedback' },
    { type: 'table', name: 'knowledge_articles', table: 'knowledge_articles' },
    { type: 'table', name: 'monthly_usage', table: 'monthly_usage' },
    { type: 'table', name: 'service_requests', table: 'service_requests' },
    { type: 'table', name: 'settings', table: 'settings' },
    { type: 'table', name: 'sync_runs', table: 'sync_runs' },
    { type: 'index', name: 'idx_articles_status_updated', table: 'knowledge_articles' },
    { type: 'index', name: 'idx_requests_status_created', table: 'service_requests' },
  ],
  [
    { type: 'table', name: 'admin_audit', table: 'admin_audit' },
    { type: 'table', name: 'daily_usage', table: 'daily_usage' },
    { type: 'table', name: 'faqs', table: 'faqs' },
    { type: 'table', name: 'feedback', table: 'feedback' },
    { type: 'table', name: 'knowledge_articles', table: 'knowledge_articles' },
    { type: 'table', name: 'monthly_usage', table: 'monthly_usage' },
    { type: 'table', name: 'service_requests', table: 'service_requests' },
    { type: 'table', name: 'settings', table: 'settings' },
    { type: 'table', name: 'sync_runs', table: 'sync_runs' },
    { type: 'index', name: 'idx_admin_audit_created', table: 'admin_audit' },
    { type: 'index', name: 'idx_articles_status_updated', table: 'knowledge_articles' },
    { type: 'index', name: 'idx_feedback_created', table: 'feedback' },
    { type: 'index', name: 'idx_requests_retention', table: 'service_requests' },
    { type: 'index', name: 'idx_requests_status_created', table: 'service_requests' },
    { type: 'index', name: 'idx_sync_runs_started', table: 'sync_runs' },
  ],
];

export function expectedSchemaObjects(applied, ledgerExists) {
  const stage = applied.length;
  if (!Number.isSafeInteger(stage) || stage < 0 || stage >= APPLICATION_SCHEMA.length) throw new Error('Applied migration count is outside the supported repository schema.');
  // Cloudflare documents this exact reserved D1 storage table. It is not application schema and cannot be queried.
  const objects = [...APPLICATION_SCHEMA[stage], { type: 'table', name: '_cf_KV', table: '_cf_KV' }];
  if (ledgerExists) objects.push({ type: 'table', name: 'd1_migrations', table: 'd1_migrations' });
  return objects.sort((a, b) => `${a.type}:${a.name}:${a.table}`.localeCompare(`${b.type}:${b.name}:${b.table}`));
}

export function assessMigrationState({ databaseId, revision, inventory, fileHashes, applied, ledgerExists, schemaObjects }) {
  if (!UUID.test(databaseId ?? '')) throw new Error('Target D1 database ID is not a UUID.');
  if (!/^[0-9a-f]{40,64}$/i.test(revision ?? '')) throw new Error('Repository revision is missing or malformed.');
  if (!Array.isArray(inventory) || !Array.isArray(applied) || typeof ledgerExists !== 'boolean' || !Array.isArray(schemaObjects)) throw new Error('Migration state is incomplete.');
  const seen = new Set();
  for (const name of applied) {
    if (typeof name !== 'string' || !inventory.includes(name)) throw new Error(`Unexpected remote migration record: ${String(name)}`);
    if (seen.has(name)) throw new Error(`Duplicate remote migration record: ${name}`);
    seen.add(name);
  }
  const expectedApplied = inventory.slice(0, applied.length);
  if (expectedApplied.some((name, index) => name !== applied[index])) throw new Error('Remote migration history is not a valid applied prefix of the repository migration set.');
  if (ledgerExists !== schemaObjects.some(object => object.type === 'table' && object.name === 'd1_migrations')) throw new Error('Remote migration ledger presence does not match the schema inventory.');
  const expectedObjects = expectedSchemaObjects(applied, ledgerExists);
  if (JSON.stringify(schemaObjects) !== JSON.stringify(expectedObjects)) {
    const expected = new Set(expectedObjects.map(object => `${object.type}:${object.name}:${object.table}`));
    const actual = new Set(schemaObjects.map(object => `${object.type}:${object.name}:${object.table}`));
    const unexpected = [...actual].filter(object => !expected.has(object));
    const missing = [...expected].filter(object => !actual.has(object));
    throw new Error(`Remote schema conflicts with migration history (unexpected: ${unexpected.join(', ') || 'none'}; missing: ${missing.join(', ') || 'none'}).`);
  }
  const pending = inventory.slice(applied.length);
  const migrations = inventory.map(name => ({ name, sha256: fileHashes[name] }));
  if (migrations.some(item => !/^[0-9a-f]{64}$/.test(item.sha256 ?? ''))) throw new Error('Migration content hash is missing or malformed.');
  const binding = { databaseId: databaseId.toLowerCase(), revision: revision.toLowerCase(), migrations, ledgerExists, applied, pending, schemaObjects };
  const fingerprint = createHash('sha256').update(JSON.stringify(binding)).digest('hex');
  return { databaseId: binding.databaseId, revision: binding.revision, inventory, ledgerExists, applied, pending, schemaObjects, eligible: true, fingerprint };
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
  const result = spawnSync('npx', ['--yes', 'wrangler@4', ...args], {
    encoding: 'utf8',
    env: { ...process.env, CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_D1_READ_TOKEN },
    maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const diagnostic = `${result.stderr ?? ''} ${result.stdout ?? ''}`;
    if (/401|unauthorized|invalid.{0,20}token|authentication/i.test(diagnostic)) throw new Error('Cloudflare rejected the D1 read token. Check that it is active and valid.');
    if (/403|forbidden|permission|access denied/i.test(diagnostic)) throw new Error('Cloudflare denied D1 query access. Check the token has D1 Read permission for the configured account.');
    if (/404|not found|unknown account|database.{0,20}(missing|not found|does not exist)/i.test(diagnostic)) throw new Error('Cloudflare could not find the configured account or D1 database for the read-only query.');
    throw new Error('Read-only Cloudflare D1 query failed. Check the account, database, and D1 Read access.');
  }
  return result.stdout;
}

export function validateInspectionCredentials({ token, accountId }) {
  if (!token) throw new Error('Missing GitHub Actions secret CLOUDFLARE_D1_READ_TOKEN. Add it under Settings → Secrets and variables → Actions → Repository secrets.');
  if (!accountId) throw new Error('Missing GitHub Actions variable CLOUDFLARE_ACCOUNT_ID. Add it under Settings → Secrets and variables → Actions → Repository variables.');
  if (!/^[0-9a-f]{32}$/i.test(accountId)) throw new Error('CLOUDFLARE_ACCOUNT_ID is malformed. Use the 32-character account ID for the account that owns the configured D1 database.');
  return true;
}

export async function findConfiguredDatabase({ token, accountId, databaseId, databaseName, fetchImpl = fetch }) {
  const url = new URL(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database`);
  url.searchParams.set('name', databaseName);
  url.searchParams.set('per_page', '10000');
  let response;
  try {
    response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
  } catch {
    throw new Error('Could not reach the Cloudflare D1 database lookup API. Check network access and retry.');
  }
  if (response.status === 401) throw new Error('Cloudflare rejected CLOUDFLARE_D1_READ_TOKEN. Check that the token is active and valid.');
  if (response.status === 403) throw new Error('Cloudflare denied D1 database lookup. Check CLOUDFLARE_ACCOUNT_ID and grant the token D1 Read permission for that account.');
  if (response.status === 404) throw new Error('Cloudflare could not find the account or D1 database. Check CLOUDFLARE_ACCOUNT_ID and the configured database UUID.');
  if (!response.ok) throw new Error(`Cloudflare D1 database lookup failed with HTTP ${response.status}.`);
  let payload;
  try { payload = await response.json(); } catch { throw new Error('Cloudflare D1 database lookup returned malformed JSON.'); }
  if (payload?.success !== true || !Array.isArray(payload.result)) throw new Error('Cloudflare D1 database lookup returned an unrecognized response.');
  const matches = payload.result.filter(item => (item.uuid ?? item.id) === databaseId && item.name === databaseName);
  if (matches.length !== 1) throw new Error('The configured D1 UUID and database name were not found exactly once in the configured Cloudflare account. Check CLOUDFLARE_ACCOUNT_ID and database configuration.');
  return matches[0];
}

async function inspectRemote(db) {
  validateInspectionCredentials({ token: process.env.CLOUDFLARE_D1_READ_TOKEN, accountId: process.env.CLOUDFLARE_ACCOUNT_ID });
  await findConfiguredDatabase({
    token: process.env.CLOUDFLARE_D1_READ_TOKEN,
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    databaseId: db.database_id,
    databaseName: db.database_name,
  });
  const schemaObjects = parseSchemaObjects(parseWranglerJson(runWrangler(['d1', 'execute', db.database_id, '--remote', '--json', '--command', "SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"])));
  const ledgerExists = schemaObjects.some(object => object.type === 'table' && object.name === 'd1_migrations');
  if (!ledgerExists) return { ledgerExists: false, applied: [], schemaObjects };
  const rows = parseWranglerJson(runWrangler(['d1', 'execute', db.database_id, '--remote', '--json', '--command', 'SELECT id, name FROM d1_migrations ORDER BY id']));
  return { ledgerExists: true, applied: parseAppliedLedgerRows(rows), schemaObjects };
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
    `- Remote migration ledger: ${state.ledgerExists ? 'present' : 'absent'}`,
    `- Remote schema objects: ${state.schemaObjects.length ? state.schemaObjects.map(object => `\`${object.type} ${object.name}${object.name === '_cf_KV' ? ' (Cloudflare-reserved)' : ''}\``).join(', ') : '(none)'}`,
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

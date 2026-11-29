import { bool, cap, int, obj, str, ToolDef } from './types';
import { enc, fail, formatRows, ref, sb } from './supabase';

/**
 * Full Supabase coverage over the Management API. Reads use the read-only SQL role; schema changes,
 * secrets, auth settings, pausing and new projects ask first. Service-role keys are never shown.
 */
const q = async (ctx: any, projectRef: string, sql: string) =>
  sb(ctx, `/projects/${enc(projectRef)}/database/query`, { method: 'POST', body: JSON.stringify({ query: sql, read_only: true }) });
const ident = (s: unknown) => String(s ?? '').replace(/[^A-Za-z0-9_]/g, '');
const SAFE_AUTH_KEYS = [
  'site_url', 'uri_allow_list', 'disable_signup', 'external_email_enabled', 'external_phone_enabled', 'mailer_autoconfirm',
  'external_google_enabled', 'external_github_enabled', 'jwt_exp', 'password_min_length', 'smtp_host', 'smtp_sender_name', 'rate_limit_email_sent',
];

export const supabaseMoreTools: ToolDef[] = [
  {
    name: 'supabase_get_project',
    progress: () => 'Checking the Supabase project',
    provider: 'supabase',
    description: 'Project status (active / paused), region, Postgres version, API URL, and health of its services (db, auth, rest, storage, realtime).',
    parameters: obj(ref, ['project_ref']),
    async run(a, ctx) {
      const [p, h] = await Promise.all([
        sb(ctx, `/projects/${enc(a.project_ref)}`),
        sb(ctx, `/projects/${enc(a.project_ref)}/health?services=db&services=auth&services=rest&services=storage&services=realtime`),
      ]);
      if (!p.ok) return fail(p);
      const health = h.ok ? (h.body ?? []).map((s: any) => `${s.name}: ${s.status}`).join(' · ') : 'unknown';
      return {
        ok: true,
        summary: `${p.body.name}: ${p.body.status}`,
        content: `${p.body.name} (${p.body.id}) · ${p.body.status} · region ${p.body.region}\nPostgres ${p.body.database?.version ?? '-'}\nAPI URL: https://${p.body.id}.supabase.co\nHealth: ${health}`,
      };
    },
  },
  {
    name: 'supabase_list_tables',
    progress: () => 'Listing database tables',
    provider: 'supabase',
    description: 'Tables in a schema (default public) with estimated row counts, size, and whether Row Level Security is on.',
    parameters: obj({ ...ref, schema: str('Default public') }, ['project_ref']),
    async run(a, ctx) {
      const schema = ident(a.schema) || 'public';
      const r = await q(
        ctx,
        a.project_ref,
        `select c.relname as table, c.reltuples::bigint as est_rows, pg_size_pretty(pg_total_relation_size(c.oid)) as size, c.relrowsecurity as rls
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = '${schema}' and c.relkind = 'r' order by c.relname`,
      );
      if (!r.ok) return fail(r);
      const { n, text } = formatRows(r.body);
      return { ok: true, summary: `${n} tables in ${schema}`, content: cap(text) };
    },
  },
  {
    name: 'supabase_describe_table',
    progress: (a) => `Reading the ${a.table} table`,
    provider: 'supabase',
    description: 'A table\'s columns (type, nullable, default), primary/foreign keys, indexes and RLS policies.',
    parameters: obj({ ...ref, table: str('Table name'), schema: str('Default public') }, ['project_ref', 'table']),
    async run(a, ctx) {
      const schema = ident(a.schema) || 'public';
      const table = ident(a.table);
      const [cols, cons, idx, pol] = await Promise.all([
        q(ctx, a.project_ref, `select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='${schema}' and table_name='${table}' order by ordinal_position`),
        q(ctx, a.project_ref, `select conname, pg_get_constraintdef(c.oid) as def from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='${schema}' and t.relname='${table}'`),
        q(ctx, a.project_ref, `select indexname, indexdef from pg_indexes where schemaname='${schema}' and tablename='${table}'`),
        q(ctx, a.project_ref, `select policyname, cmd, roles::text, qual, with_check from pg_policies where schemaname='${schema}' and tablename='${table}'`),
      ]);
      if (!cols.ok) return fail(cols);
      const part = (title: string, r: any) => `${title}:\n${r.ok ? formatRows(r.body).text : 'unavailable'}`;
      return { ok: true, summary: `${schema}.${table}`, content: cap([part('Columns', cols), part('Constraints', cons), part('Indexes', idx), part('RLS policies', pol)].join('\n\n')) };
    },
  },
  {
    name: 'supabase_list_migrations',
    progress: () => 'Reading migration history',
    provider: 'supabase',
    description: 'Migrations already applied to the project (version and name).',
    parameters: obj(ref, ['project_ref']),
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/database/migrations`);
      if (!r.ok) return fail(r);
      const lines = (r.body ?? []).map((m: any) => `${m.version} ${m.name ?? ''}`);
      return { ok: true, summary: `${lines.length} migrations`, content: cap(lines.join('\n') || 'None') };
    },
  },
  {
    name: 'supabase_apply_migration',
    progress: (a) => `Applying migration ${a.name}`,
    provider: 'supabase',
    confirm: true,
    description: 'Apply a schema change as a named migration (recorded in migration history). Prefer this over supabase_execute_sql for DDL (create/alter tables, policies, functions).',
    parameters: obj({ ...ref, name: str('snake_case name, e.g. add_profiles_table'), sql: str('The migration SQL') }, ['project_ref', 'name', 'sql']),
    describe: (a) => `Apply migration "${a.name}" to ${a.project_ref}:\n${String(a.sql ?? '').slice(0, 1500)}`,
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/database/migrations`, { method: 'POST', body: JSON.stringify({ name: a.name, query: String(a.sql) }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Applied migration ${a.name}` };
    },
  },
  {
    name: 'supabase_generate_types',
    progress: () => 'Generating TypeScript types',
    provider: 'supabase',
    description: 'Generate TypeScript types for the database schema (for supabase-js).',
    parameters: obj({ ...ref, schemas: str('Comma-separated, default public') }, ['project_ref']),
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/types/typescript?included_schemas=${enc(a.schemas ?? 'public')}`);
      if (!r.ok) return fail(r);
      return { ok: true, summary: 'Generated database types', content: cap(String(r.body?.types ?? ''), 20_000) };
    },
  },
  {
    name: 'supabase_get_logs',
    progress: (a) => `Reading ${a.source ?? 'API'} logs`,
    provider: 'supabase',
    description: 'Recent logs for the API gateway, Postgres, Auth or Edge Functions (last hour by default), newest first. Optional text filter.',
    parameters: obj(
      { ...ref, source: { type: 'string', enum: ['api', 'postgres', 'auth', 'functions'], description: 'Default api' }, contains: str('Only lines containing this text'), minutes: int('Look-back window, 5-1440, default 60') },
      ['project_ref'],
    ),
    async run(a, ctx) {
      const table = ({ api: 'edge_logs', postgres: 'postgres_logs', auth: 'auth_logs', functions: 'function_logs' } as Record<string, string>)[String(a.source ?? 'api')] ?? 'edge_logs';
      const mins = Math.min(Math.max(Number(a.minutes) || 60, 5), 1440);
      const filter = a.contains ? ` where regexp_contains(event_message, '${String(a.contains).replace(/[^A-Za-z0-9 _./:-]/g, '')}')` : '';
      const sql = `select timestamp, event_message from ${table}${filter} order by timestamp desc limit 60`;
      const end = new Date();
      const start = new Date(end.getTime() - mins * 60_000);
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/analytics/endpoints/logs.all?${new URLSearchParams({ sql, iso_timestamp_start: start.toISOString(), iso_timestamp_end: end.toISOString() })}`);
      if (!r.ok) return fail(r);
      const rows = r.body?.result ?? [];
      const lines = rows.map((x: any) => `${new Date(Number(x.timestamp) / 1000).toISOString()} ${String(x.event_message ?? '').slice(0, 400)}`);
      return { ok: true, summary: `${lines.length} log lines (${a.source ?? 'api'})`, content: cap(lines.join('\n') || 'No logs in that window') };
    },
  },
  {
    name: 'supabase_get_api_keys',
    progress: () => 'Reading project API settings',
    provider: 'supabase',
    description: 'The project URL and its public anon/publishable key (safe for apps). Secret/service-role keys are never shown.',
    parameters: obj(ref, ['project_ref']),
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/api-keys`);
      if (!r.ok) return fail(r);
      const keys = (r.body ?? []) as any[];
      const pub = keys.filter((k) => /anon|publishable/i.test(`${k.name} ${k.type}`)).map((k) => `${k.name}: ${k.api_key}`);
      const hidden = keys.filter((k) => !/anon|publishable/i.test(`${k.name} ${k.type}`)).map((k) => k.name);
      return {
        ok: true,
        summary: 'Project URL and public key',
        content: `URL: https://${a.project_ref}.supabase.co\n${pub.join('\n') || 'No public key found'}${hidden.length ? `\n(Not shown: ${hidden.join(', ')}. Copy those from the dashboard yourself if needed.)` : ''}`,
      };
    },
  },
  {
    name: 'supabase_list_secrets',
    progress: () => 'Reading Edge Function secret names',
    provider: 'supabase',
    description: 'List the NAMES of Edge Function secrets (values are never shown).',
    parameters: obj(ref, ['project_ref']),
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/secrets`);
      if (!r.ok) return fail(r);
      return { ok: true, summary: `${(r.body ?? []).length} secrets`, content: (r.body ?? []).map((s: any) => s.name).join('\n') || 'None' };
    },
  },
  {
    name: 'supabase_set_secret',
    progress: (a) => `Setting the secret ${a.name}`,
    provider: 'supabase',
    confirm: true,
    description: 'Create or update an Edge Function secret. Only use values the user gave; never invent secrets.',
    parameters: obj({ ...ref, name: str('Secret name (UPPER_SNAKE)'), value: str('Value') }, ['project_ref', 'name', 'value']),
    describe: (a) => `Set Edge Function secret ${a.name} on ${a.project_ref}`,
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/secrets`, { method: 'POST', body: JSON.stringify([{ name: a.name, value: String(a.value) }]) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Set ${a.name}` };
    },
  },
  {
    name: 'supabase_delete_secret',
    progress: (a) => `Deleting the secret ${a.name}`,
    provider: 'supabase',
    confirm: true,
    description: 'Delete an Edge Function secret.',
    parameters: obj({ ...ref, name: str('Secret name') }, ['project_ref', 'name']),
    describe: (a) => `Delete Edge Function secret ${a.name} from ${a.project_ref}`,
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/secrets`, { method: 'DELETE', body: JSON.stringify([a.name]) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Deleted ${a.name}` };
    },
  },
  {
    name: 'supabase_get_function',
    progress: (a) => `Reading the ${a.slug} function`,
    provider: 'supabase',
    description: 'Edge Function details: status, version, JWT verification, last update.',
    parameters: obj({ ...ref, slug: str('Function slug') }, ['project_ref', 'slug']),
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/functions/${enc(a.slug)}`);
      if (!r.ok) return fail(r);
      const f = r.body;
      return { ok: true, summary: `${f.slug} v${f.version} (${f.status})`, content: `${f.name} · ${f.slug} · v${f.version} · ${f.status}\nverify_jwt: ${f.verify_jwt}\nUpdated: ${new Date(f.updated_at).toISOString()}` };
    },
  },
  {
    name: 'supabase_list_buckets',
    progress: () => 'Listing storage buckets',
    provider: 'supabase',
    description: 'Storage buckets (name, public or private).',
    parameters: obj(ref, ['project_ref']),
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/storage/buckets`);
      if (!r.ok) return fail(r);
      return { ok: true, summary: `${(r.body ?? []).length} buckets`, content: (r.body ?? []).map((b: any) => `${b.name} · ${b.public ? 'public' : 'private'}`).join('\n') || 'None' };
    },
  },
  {
    name: 'supabase_get_auth_config',
    progress: () => 'Reading Auth settings',
    provider: 'supabase',
    description: 'Key Auth settings: site URL, redirect allow list, sign-ups on/off, email confirm, Google/GitHub providers on/off, SMTP host, password length. Secrets are never shown.',
    parameters: obj(ref, ['project_ref']),
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/config/auth`);
      if (!r.ok) return fail(r);
      const lines = SAFE_AUTH_KEYS.filter((k) => r.body?.[k] !== undefined).map((k) => `${k}: ${r.body[k]}`);
      return { ok: true, summary: 'Auth settings', content: lines.join('\n') };
    },
  },
  {
    name: 'supabase_update_auth_config',
    progress: () => 'Updating Auth settings',
    provider: 'supabase',
    confirm: true,
    description: 'Change Auth settings: site_url, uri_allow_list (comma-separated redirect URLs), disable_signup, mailer_autoconfirm, password_min_length.',
    parameters: obj(
      { ...ref, site_url: str('Site URL'), uri_allow_list: str('Comma-separated redirect URLs'), disable_signup: bool('Block new sign-ups'), mailer_autoconfirm: bool('Skip email confirmation'), password_min_length: int('Minimum password length') },
      ['project_ref'],
    ),
    describe: (a) => `Change Auth settings on ${a.project_ref}`,
    async run(a, ctx) {
      const patch: Record<string, unknown> = {};
      for (const k of ['site_url', 'uri_allow_list', 'disable_signup', 'mailer_autoconfirm', 'password_min_length']) if (a[k] !== undefined) patch[k] = a[k];
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/config/auth`, { method: 'PATCH', body: JSON.stringify(patch) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Updated ${Object.keys(patch).join(', ')}` };
    },
  },
  {
    name: 'supabase_pause_project',
    progress: (a) => `${a.restore ? 'Restoring' : 'Pausing'} the Supabase project`,
    provider: 'supabase',
    confirm: true,
    description: 'Pause a project (its database and APIs stop) or restore a paused one.',
    parameters: obj({ ...ref, restore: bool('true to restore instead of pause') }, ['project_ref']),
    describe: (a) => `${a.restore ? 'Restore' : 'PAUSE'} Supabase project ${a.project_ref}`,
    async run(a, ctx) {
      const r = await sb(ctx, `/projects/${enc(a.project_ref)}/${a.restore ? 'restore' : 'pause'}`, { method: 'POST' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: a.restore ? 'Restoring (takes a few minutes)' : 'Pausing' };
    },
  },
  {
    name: 'supabase_create_project',
    progress: (a) => `Creating the Supabase project ${a.name}`,
    provider: 'supabase',
    confirm: true,
    description: 'Create a new Supabase project in an organization. Generates a strong database password and shows it once to the user. Free accounts have a project limit.',
    parameters: obj(
      { name: str('Project name'), organization_id: str('Organization id or slug (see supabase_list_projects)'), region: str('e.g. eu-central-1, us-east-1 (default eu-central-1)') },
      ['name', 'organization_id'],
    ),
    describe: (a) => `Create Supabase project ${a.name} in ${a.region ?? 'eu-central-1'}`,
    async run(a, ctx) {
      const { randomBytes } = await import('crypto');
      const db_pass = randomBytes(18).toString('base64url');
      const r = await sb(ctx, '/projects', { method: 'POST', body: JSON.stringify({ name: a.name, organization_id: a.organization_id, region: a.region ?? 'eu-central-1', db_pass }) });
      if (!r.ok) return fail(r);
      // The password goes straight into the visible reply, never into the model's context.
      return {
        ok: true,
        summary: `Creating ${r.body.name} (${r.body.id})`,
        content: `Project ref: ${r.body.id}\nURL: https://${r.body.id}.supabase.co\nThe database password was shown to the user directly; do not repeat or invent it.`,
        reply: `\n\n**Database password for ${r.body.name}** (save it now, it can't be shown again): \`${db_pass}\`\n\n`,
      };
    },
  },
];

import { cap, clamp, int, obj, str, ToolDef } from './types';
import { enc, fail, nf } from './netlify';

/** Full Netlify coverage. Rollbacks, env values and deletes ask first. */
const site = { site_id: str('Site id or name.netlify.app') };

export const netlifyMoreTools: ToolDef[] = [
  {
    name: 'netlify_get_site',
    progress: () => 'Looking at the Netlify site',
    provider: 'netlify',
    description: 'Site details: URL, custom domain, repo + branch, build command and publish dir, last deploy state.',
    parameters: obj(site, ['site_id']),
    async run(a, ctx) {
      const r = await nf(ctx, `/sites/${enc(a.site_id)}`);
      if (!r.ok) return fail(r);
      const s = r.body;
      const b = s.build_settings ?? {};
      return {
        ok: true,
        summary: `${s.name} (${s.published_deploy?.state ?? s.state})`,
        content: [
          `${s.name} · ${s.id}`,
          `URL: ${s.ssl_url ?? s.url}${s.custom_domain ? ` · custom ${s.custom_domain}` : ''}`,
          `Repo: ${b.repo_url ?? '-'} · branch ${b.repo_branch ?? '-'}`,
          `Build: ${b.cmd ?? '-'} · publish ${b.dir ?? '-'} · base ${b.base ?? '/'}`,
          `Last deploy: ${s.published_deploy?.state ?? '-'} ${s.published_deploy?.published_at ?? ''}`,
          `Account: ${s.account_slug ?? s.account_id}`,
        ].join('\n'),
      };
    },
  },
  {
    name: 'netlify_create_site',
    progress: (a) => `Creating the Netlify site ${a.name ?? ''}`,
    provider: 'netlify',
    description: 'Create a new (empty) Netlify site with a name. Link a repo afterwards in Netlify, or deploy to it.',
    parameters: obj({ name: str('Site name (becomes name.netlify.app)') }, ['name']),
    async run(a, ctx) {
      const r = await nf(ctx, '/sites', { method: 'POST', body: JSON.stringify({ name: a.name }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Created ${r.body.name}`, content: r.body.ssl_url ?? r.body.url };
    },
  },
  {
    name: 'netlify_update_site',
    progress: () => 'Updating Netlify site settings',
    provider: 'netlify',
    description: 'Change site name or build settings (build command, publish directory, base directory). Applies on the next deploy.',
    parameters: obj({ ...site, name: str('New site name'), build_command: str('Build command'), publish_dir: str('Publish directory'), base_dir: str('Base directory') }, ['site_id']),
    async run(a, ctx) {
      const body: Record<string, unknown> = {};
      if (a.name !== undefined) body.name = a.name;
      const bs: Record<string, unknown> = {};
      if (a.build_command !== undefined) bs.cmd = a.build_command;
      if (a.publish_dir !== undefined) bs.dir = a.publish_dir;
      if (a.base_dir !== undefined) bs.base = a.base_dir;
      if (Object.keys(bs).length) body.build_settings = bs;
      const r = await nf(ctx, `/sites/${enc(a.site_id)}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Updated ${r.body.name}` };
    },
  },
  {
    name: 'netlify_delete_site',
    progress: () => 'Deleting the Netlify site',
    provider: 'netlify',
    confirm: true,
    description: 'PERMANENTLY delete a Netlify site. Only when the user clearly asks.',
    parameters: obj(site, ['site_id']),
    describe: (a) => `PERMANENTLY DELETE the Netlify site ${a.site_id}`,
    async run(a, ctx) {
      const r = await nf(ctx, `/sites/${enc(a.site_id)}`, { method: 'DELETE' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Deleted ${a.site_id}` };
    },
  },
  {
    name: 'netlify_get_deploy',
    progress: () => 'Checking a Netlify deploy',
    provider: 'netlify',
    description: 'One deploy: state, branch, commit, URLs and the error message if the build failed.',
    parameters: obj({ deploy_id: str('Deploy id') }, ['deploy_id']),
    async run(a, ctx) {
      const r = await nf(ctx, `/deploys/${enc(a.deploy_id)}`);
      if (!r.ok) return fail(r);
      const d = r.body;
      return {
        ok: true,
        summary: `${d.state} (${d.branch ?? '-'})`,
        content: [
          `${d.id} · ${d.state} · ${d.context} · branch ${d.branch ?? '-'}`,
          `Commit: ${d.commit_ref?.slice?.(0, 7) ?? '-'} ${d.title ?? ''}`,
          `URL: ${d.deploy_ssl_url ?? d.deploy_url}`,
          d.error_message ? `Error: ${d.error_message}` : '',
          `Created ${d.created_at}${d.published_at ? ` · published ${d.published_at}` : ''}`,
        ]
          .filter(Boolean)
          .join('\n'),
      };
    },
  },
  {
    name: 'netlify_cancel_deploy',
    progress: () => 'Cancelling a Netlify deploy',
    provider: 'netlify',
    description: 'Cancel a deploy that is still building.',
    parameters: obj({ deploy_id: str('Deploy id') }, ['deploy_id']),
    async run(a, ctx) {
      const r = await nf(ctx, `/deploys/${enc(a.deploy_id)}/cancel`, { method: 'POST' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Cancelled ${a.deploy_id}` };
    },
  },
  {
    name: 'netlify_restore_deploy',
    progress: () => 'Rolling back the Netlify site',
    provider: 'netlify',
    confirm: true,
    description: 'Publish an earlier deploy again (roll back). Changes what visitors see.',
    parameters: obj({ ...site, deploy_id: str('The earlier deploy id to make live') }, ['site_id', 'deploy_id']),
    describe: (a) => `Make deploy ${a.deploy_id} LIVE again on ${a.site_id}`,
    async run(a, ctx) {
      const r = await nf(ctx, `/sites/${enc(a.site_id)}/deploys/${enc(a.deploy_id)}/restore`, { method: 'POST' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Restored ${a.deploy_id}` };
    },
  },
  {
    name: 'netlify_list_env_names',
    progress: () => 'Reading Netlify env var names',
    provider: 'netlify',
    description: 'List environment variable NAMES for a site (values are never shown).',
    parameters: obj(site, ['site_id']),
    async run(a, ctx) {
      const s = await nf(ctx, `/sites/${enc(a.site_id)}`);
      if (!s.ok) return fail(s);
      const r = await nf(ctx, `/accounts/${enc(s.body.account_id)}/env?site_id=${enc(s.body.id)}`);
      if (!r.ok) return fail(r);
      const names = (r.body ?? []).map((e: any) => `${e.key}${e.scopes ? ` (${e.scopes.join(', ')})` : ''}`);
      return { ok: true, summary: `${names.length} env vars`, content: names.join('\n') || 'None' };
    },
  },
  {
    name: 'netlify_set_env',
    progress: (a) => `Setting ${a.key} on Netlify`,
    provider: 'netlify',
    confirm: true,
    description: 'Create or update a site environment variable (all deploy contexts). Only use values the user gave; never invent secrets. Applies on the next deploy.',
    parameters: obj({ ...site, key: str('Variable name'), value: str('Value') }, ['site_id', 'key', 'value']),
    describe: (a) => `Set env var ${a.key} on Netlify site ${a.site_id}`,
    async run(a, ctx) {
      const s = await nf(ctx, `/sites/${enc(a.site_id)}`);
      if (!s.ok) return fail(s);
      const acc = enc(s.body.account_id);
      const sid = enc(s.body.id);
      const values = [{ value: String(a.value), context: 'all' }];
      const up = await nf(ctx, `/accounts/${acc}/env/${enc(a.key)}?site_id=${sid}`, { method: 'PUT', body: JSON.stringify({ key: a.key, values }) });
      if (up.ok) return { ok: true, summary: `Updated ${a.key}` };
      const cr = await nf(ctx, `/accounts/${acc}/env?site_id=${sid}`, { method: 'POST', body: JSON.stringify([{ key: a.key, values }]) });
      if (!cr.ok) return fail(cr);
      return { ok: true, summary: `Set ${a.key}` };
    },
  },
  {
    name: 'netlify_delete_env',
    progress: (a) => `Removing ${a.key} on Netlify`,
    provider: 'netlify',
    confirm: true,
    description: 'Delete a site environment variable.',
    parameters: obj({ ...site, key: str('Variable name') }, ['site_id', 'key']),
    describe: (a) => `Delete env var ${a.key} from Netlify site ${a.site_id}`,
    async run(a, ctx) {
      const s = await nf(ctx, `/sites/${enc(a.site_id)}`);
      if (!s.ok) return fail(s);
      const r = await nf(ctx, `/accounts/${enc(s.body.account_id)}/env/${enc(a.key)}?site_id=${enc(s.body.id)}`, { method: 'DELETE' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Deleted ${a.key}` };
    },
  },
  {
    name: 'netlify_list_forms',
    progress: () => 'Reading Netlify form submissions',
    provider: 'netlify',
    description: 'List a site\'s forms, or the latest submissions of one form (contact forms, sign-ups).',
    parameters: obj({ ...site, form_id: str('Form id to read submissions from (optional)'), per_page: int('1-50, default 20') }, ['site_id']),
    async run(a, ctx) {
      if (!a.form_id) {
        const r = await nf(ctx, `/sites/${enc(a.site_id)}/forms`);
        if (!r.ok) return fail(r);
        return { ok: true, summary: `${(r.body ?? []).length} forms`, content: (r.body ?? []).map((f: any) => `${f.id} · ${f.name} · ${f.submission_count} submissions`).join('\n') || 'No forms' };
      }
      const r = await nf(ctx, `/forms/${enc(a.form_id)}/submissions?per_page=${clamp(a.per_page, 20, 1, 50)}`);
      if (!r.ok) return fail(r);
      const lines = (r.body ?? []).map((x: any) => `${x.created_at} ${JSON.stringify(x.data ?? {}).slice(0, 400)}`);
      return { ok: true, summary: `${lines.length} submissions`, content: cap(lines.join('\n')) };
    },
  },
];

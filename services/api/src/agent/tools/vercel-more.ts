import { bool, cap, obj, str, ToolDef } from './types';
import { enc, fail, team, vc } from './vercel';

/** Full Vercel coverage. Production changes (promote, domains, env values, deletes) ask first. */
const arr = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
const proj = { project: str('Project id or name') };
const TARGETS = ['production', 'preview', 'development'];

export const vercelMoreTools: ToolDef[] = [
  {
    name: 'vercel_get_project',
    progress: (a) => `Looking at the Vercel project ${a.project}`,
    provider: 'vercel',
    description: 'Project details: framework, git repo + production branch, build/output/install commands, root directory, domains and the latest deployments.',
    parameters: obj({ ...proj, ...team }, ['project']),
    async run(a, ctx) {
      const r = await vc(ctx, `/v9/projects/${enc(a.project)}`, { teamId: a.teamId });
      if (!r.ok) return fail(r);
      const p = r.body;
      const dom = await vc(ctx, `/v9/projects/${enc(p.id)}/domains`, { teamId: a.teamId });
      const domains = dom.ok ? (dom.body.domains ?? []).map((d: any) => `${d.name}${d.verified ? '' : ' (unverified)'}`).join(', ') : '-';
      const latest = (p.latestDeployments ?? []).slice(0, 5).map((d: any) => `${d.id ?? d.uid} ${d.target ?? 'preview'} ${d.readyState} ${new Date(d.createdAt).toISOString().slice(0, 16)}`);
      return {
        ok: true,
        summary: `${p.name} (${p.framework ?? 'no framework'})`,
        content: cap(
          [
            `${p.name} · id ${p.id}`,
            `Framework: ${p.framework ?? '-'} · Node: ${p.nodeVersion ?? '-'}`,
            `Git: ${p.link ? `${p.link.type} ${p.link.org ?? p.link.projectNamespace ?? ''}/${p.link.repo ?? p.link.projectName ?? ''} · production branch ${p.link.productionBranch ?? '-'}` : 'not linked'}`,
            `Root: ${p.rootDirectory ?? '/'} · build: ${p.buildCommand ?? 'default'} · output: ${p.outputDirectory ?? 'default'} · install: ${p.installCommand ?? 'default'}`,
            `Domains: ${domains || '-'}`,
            `Latest deployments:\n${latest.join('\n') || '-'}`,
          ].join('\n'),
        ),
      };
    },
  },
  {
    name: 'vercel_create_project',
    progress: (a) => `Creating the Vercel project ${a.name}`,
    provider: 'vercel',
    description: 'Create a Vercel project, optionally linked to a GitHub repo (owner/name) so pushes deploy automatically. Vercel needs its GitHub app to have access to that repo.',
    parameters: obj(
      { name: str('Project name'), github_repo: str('owner/name to link (optional)'), framework: str('e.g. nextjs, vite, astro (optional, auto-detected otherwise)'), root_directory: str('Subfolder for monorepos, e.g. apps/web (optional)'), ...team },
      ['name'],
    ),
    async run(a, ctx) {
      const body: Record<string, unknown> = { name: a.name };
      if (a.github_repo) body.gitRepository = { type: 'github', repo: a.github_repo };
      if (a.framework) body.framework = a.framework;
      if (a.root_directory) body.rootDirectory = a.root_directory;
      const r = await vc(ctx, '/v11/projects', { method: 'POST', body: JSON.stringify(body), teamId: a.teamId });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Created project ${r.body.name}${a.github_repo ? ` linked to ${a.github_repo}` : ''}`, content: `id ${r.body.id}` };
    },
  },
  {
    name: 'vercel_update_project',
    progress: (a) => `Updating ${a.project} settings`,
    provider: 'vercel',
    description: 'Change project build settings: name, framework, build/output/install command, root directory, Node version. Takes effect on the next deployment.',
    parameters: obj(
      {
        ...proj,
        name: str('New name'),
        framework: str('Framework preset'),
        build_command: str('Build command'),
        output_directory: str('Output directory'),
        install_command: str('Install command'),
        root_directory: str('Root directory'),
        node_version: str('e.g. 22.x'),
        ...team,
      },
      ['project'],
    ),
    async run(a, ctx) {
      const map: Record<string, string> = { name: 'name', framework: 'framework', build_command: 'buildCommand', output_directory: 'outputDirectory', install_command: 'installCommand', root_directory: 'rootDirectory', node_version: 'nodeVersion' };
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(map)) if (a[k] !== undefined) patch[v] = a[k];
      const r = await vc(ctx, `/v9/projects/${enc(a.project)}`, { method: 'PATCH', body: JSON.stringify(patch), teamId: a.teamId });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Updated ${r.body.name}. Redeploy to apply.` };
    },
  },
  {
    name: 'vercel_delete_project',
    progress: (a) => `Deleting the Vercel project ${a.project}`,
    provider: 'vercel',
    confirm: true,
    description: 'PERMANENTLY delete a Vercel project and all its deployments. Only when the user clearly asks.',
    parameters: obj({ ...proj, ...team }, ['project']),
    describe: (a) => `PERMANENTLY DELETE the Vercel project ${a.project} and its deployments`,
    async run(a, ctx) {
      const r = await vc(ctx, `/v9/projects/${enc(a.project)}`, { method: 'DELETE', teamId: a.teamId });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Deleted ${a.project}` };
    },
  },
  {
    name: 'vercel_get_deployment',
    progress: () => 'Checking a Vercel deployment',
    provider: 'vercel',
    description: 'One deployment: state, target, URL, git commit, and the error message if it failed. Use vercel_get_deployment_logs for build output.',
    parameters: obj({ deployment: str('Deployment id (dpl_…) or URL'), ...team }, ['deployment']),
    async run(a, ctx) {
      const id = String(a.deployment).replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      const r = await vc(ctx, `/v13/deployments/${enc(id)}`, { teamId: a.teamId });
      if (!r.ok) return fail(r);
      const d = r.body;
      const git = d.gitSource ?? d.meta ?? {};
      return {
        ok: true,
        summary: `${d.name}: ${d.readyState} (${d.target ?? 'preview'})`,
        content: [
          `${d.id} · ${d.readyState} · ${d.target ?? 'preview'}`,
          `URL: https://${d.url}`,
          `Created: ${new Date(d.createdAt).toISOString()}`,
          `Commit: ${git.githubCommitSha?.slice?.(0, 7) ?? git.sha?.slice?.(0, 7) ?? '-'} ${git.githubCommitMessage ?? ''}`.trim(),
          d.errorMessage ? `Error: ${d.errorCode ?? ''} ${d.errorMessage}` : '',
          (d.alias ?? []).length ? `Aliases: ${d.alias.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    },
  },
  {
    name: 'vercel_cancel_deployment',
    progress: () => 'Cancelling a Vercel deployment',
    provider: 'vercel',
    description: 'Cancel a deployment that is still building.',
    parameters: obj({ deployment: str('Deployment id (dpl_…)'), ...team }, ['deployment']),
    async run(a, ctx) {
      const r = await vc(ctx, `/v12/deployments/${enc(a.deployment)}/cancel`, { method: 'PATCH', teamId: a.teamId });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Cancelled ${a.deployment}` };
    },
  },
  {
    name: 'vercel_promote_deployment',
    progress: () => 'Promoting a deployment to production',
    provider: 'vercel',
    confirm: true,
    description: 'Make an existing deployment the live production one (also how you roll back to an older deployment). Changes what visitors see.',
    parameters: obj({ ...proj, deployment: str('Deployment id (dpl_…) to make live'), ...team }, ['project', 'deployment']),
    describe: (a) => `Make deployment ${a.deployment} LIVE in production for ${a.project}`,
    async run(a, ctx) {
      const r = await vc(ctx, `/v10/projects/${enc(a.project)}/promote/${enc(a.deployment)}`, { method: 'POST', teamId: a.teamId });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Promoting ${a.deployment} to production` };
    },
  },
  {
    name: 'vercel_add_domain',
    progress: (a) => `Adding ${a.domain} to ${a.project}`,
    provider: 'vercel',
    confirm: true,
    description: 'Attach a domain to a project. Returns the DNS records the user must add if it is not verified yet.',
    parameters: obj({ ...proj, domain: str('e.g. app.example.com'), redirect: str('Redirect this domain to another one (optional)'), ...team }, ['project', 'domain']),
    describe: (a) => `Attach the domain ${a.domain} to ${a.project}`,
    async run(a, ctx) {
      const r = await vc(ctx, `/v10/projects/${enc(a.project)}/domains`, { method: 'POST', body: JSON.stringify({ name: a.domain, ...(a.redirect ? { redirect: a.redirect } : {}) }), teamId: a.teamId });
      if (!r.ok) return fail(r);
      const v = (r.body.verification ?? []).map((x: any) => `${x.type} ${x.domain} → ${x.value}`);
      return { ok: true, summary: `Added ${a.domain}${r.body.verified ? '' : ' (needs DNS)'}`, content: v.length ? `Add these DNS records:\n${v.join('\n')}` : 'Point the domain at Vercel (A 76.76.21.21 or CNAME cname.vercel-dns.com) if it is not already.' };
    },
  },
  {
    name: 'vercel_remove_domain',
    progress: (a) => `Removing ${a.domain} from ${a.project}`,
    provider: 'vercel',
    confirm: true,
    description: 'Detach a domain from a project (the site stops answering on it).',
    parameters: obj({ ...proj, domain: str('Domain to remove'), ...team }, ['project', 'domain']),
    describe: (a) => `Remove the domain ${a.domain} from ${a.project}`,
    async run(a, ctx) {
      const r = await vc(ctx, `/v9/projects/${enc(a.project)}/domains/${enc(a.domain)}`, { method: 'DELETE', teamId: a.teamId });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Removed ${a.domain}` };
    },
  },
  {
    name: 'vercel_set_env',
    progress: (a) => `Setting ${a.key} on ${a.project}`,
    provider: 'vercel',
    confirm: true,
    description:
      'Create or update an environment variable (encrypted) for production, preview and/or development. Only use values the user gave in this chat; never invent secrets. Takes effect on the next deployment.',
    parameters: obj({ ...proj, key: str('Variable name'), value: str('Value'), targets: arr('Any of production, preview, development (default all three)'), ...team }, ['project', 'key', 'value']),
    describe: (a) => `Set env var ${a.key} on ${a.project} (${(Array.isArray(a.targets) && a.targets.length ? a.targets : TARGETS).join(', ')})`,
    async run(a, ctx) {
      const target = (Array.isArray(a.targets) ? a.targets.filter((t: string) => TARGETS.includes(t)) : []).length ? a.targets.filter((t: string) => TARGETS.includes(t)) : TARGETS;
      const r = await vc(ctx, `/v10/projects/${enc(a.project)}/env?upsert=true`, { method: 'POST', body: JSON.stringify({ key: a.key, value: String(a.value), type: 'encrypted', target }), teamId: a.teamId });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Set ${a.key} for ${target.join(', ')}. Redeploy to apply.` };
    },
  },
  {
    name: 'vercel_delete_env',
    progress: (a) => `Removing ${a.key} from ${a.project}`,
    provider: 'vercel',
    confirm: true,
    description: 'Delete an environment variable from a project (all targets it is set for).',
    parameters: obj({ ...proj, key: str('Variable name'), ...team }, ['project', 'key']),
    describe: (a) => `Delete env var ${a.key} from ${a.project}`,
    async run(a, ctx) {
      const list = await vc(ctx, `/v10/projects/${enc(a.project)}/env`, { teamId: a.teamId });
      if (!list.ok) return fail(list);
      const ids = (list.body.envs ?? []).filter((e: any) => e.key === a.key).map((e: any) => e.id);
      if (!ids.length) return { ok: false, summary: `${a.key} is not set on ${a.project}` };
      for (const id of ids) {
        const r = await vc(ctx, `/v9/projects/${enc(a.project)}/env/${enc(id)}`, { method: 'DELETE', teamId: a.teamId });
        if (!r.ok) return fail(r);
      }
      return { ok: true, summary: `Deleted ${a.key}. Redeploy to apply.` };
    },
  },
  {
    name: 'vercel_list_teams',
    progress: () => 'Checking your Vercel teams',
    provider: 'vercel',
    description: 'The Vercel account and the teams it belongs to (ids and slugs for teamId).',
    parameters: obj({ refresh: bool('Ignored; always live') }),
    async run(_a, ctx) {
      const [u, t] = await Promise.all([vc(ctx, '/v2/user'), vc(ctx, '/v2/teams?limit=50')]);
      if (!u.ok) return fail(u);
      const teams = t.ok ? (t.body.teams ?? []).map((x: any) => `${x.slug} (${x.id})`) : [];
      return { ok: true, summary: `${u.body.user?.username} · ${teams.length} team(s)`, content: `Account: ${u.body.user?.username} (${u.body.user?.email ?? ''})\nTeams: ${teams.join(', ') || 'none'}` };
    },
  },
];

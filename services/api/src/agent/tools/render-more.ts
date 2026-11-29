import { bool, cap, clamp, int, obj, str, ToolDef } from './types';
import { enc, fail, rd, svc } from './render';

/** Full Render coverage. Anything that changes a running service (env, branch, suspend, rollback, domains) asks first. */
export const renderMoreTools: ToolDef[] = [
  {
    name: 'render_get_service',
    progress: () => 'Looking at a Render service',
    provider: 'render',
    description: 'Service details: type, plan, region, repo + branch, auto-deploy, build/start commands, URL, suspended state.',
    parameters: obj(svc, ['serviceId']),
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}`);
      if (!r.ok) return fail(r);
      const s = r.body;
      const d = s.serviceDetails ?? {};
      const env = d.envSpecificDetails ?? {};
      return {
        ok: true,
        summary: `${s.name} (${s.type}, ${s.suspended})`,
        content: [
          `${s.name} · ${s.id} · ${s.type} · ${s.suspended}`,
          `Repo: ${s.repo ?? '-'} · branch ${s.branch ?? '-'} · autoDeploy ${s.autoDeploy}`,
          `Plan: ${d.plan ?? '-'} · region ${d.region ?? '-'} · runtime ${d.runtime ?? d.env ?? '-'}`,
          `Build: ${env.buildCommand ?? d.buildCommand ?? '-'} · Start: ${env.startCommand ?? d.startCommand ?? '-'}`,
          `Root dir: ${s.rootDir || '/'} · Health check: ${d.healthCheckPath ?? '-'}`,
          `URL: ${d.url ?? '-'}`,
        ].join('\n'),
      };
    },
  },
  {
    name: 'render_list_events',
    progress: () => 'Reading Render service events',
    provider: 'render',
    description: 'Recent service events: deploys started/ended, builds, crashes, restarts, server failures. Good for "why did it go down".',
    parameters: obj({ ...svc, limit: int('1-50, default 20') }, ['serviceId']),
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/events?limit=${clamp(a.limit, 20, 1, 50)}`);
      if (!r.ok) return fail(r);
      const lines = (r.body ?? []).map(({ event: e }: any) => `${e.timestamp} ${e.type}${e.details ? ` ${JSON.stringify(e.details).slice(0, 200)}` : ''}`);
      return { ok: true, summary: `${lines.length} events`, content: cap(lines.join('\n')) };
    },
  },
  {
    name: 'render_cancel_deploy',
    progress: () => 'Cancelling a Render deploy',
    provider: 'render',
    description: 'Cancel an in-progress deploy.',
    parameters: obj({ ...svc, deployId: str('Deploy id (dep-…)') }, ['serviceId', 'deployId']),
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/deploys/${enc(a.deployId)}/cancel`, { method: 'POST' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Cancelled ${a.deployId}` };
    },
  },
  {
    name: 'render_rollback',
    progress: () => 'Rolling back the Render service',
    provider: 'render',
    confirm: true,
    description: 'Roll a service back to an earlier deploy (see render_list_deploys).',
    parameters: obj({ ...svc, deployId: str('The earlier deploy id (dep-…) to go back to') }, ['serviceId', 'deployId']),
    describe: (a) => `Roll service ${a.serviceId} back to deploy ${a.deployId}`,
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/rollback`, { method: 'POST', body: JSON.stringify({ deployId: a.deployId }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Rolling back to ${a.deployId}` };
    },
  },
  {
    name: 'render_update_service',
    progress: () => 'Updating Render service settings',
    provider: 'render',
    confirm: true,
    description: 'Change service settings: name, branch, auto-deploy, root dir, build/start command, health check path. Some changes redeploy the service.',
    parameters: obj(
      {
        ...svc,
        name: str('New name'),
        branch: str('Branch to deploy'),
        autoDeploy: bool('Deploy on every push'),
        rootDir: str('Root directory'),
        buildCommand: str('Build command'),
        startCommand: str('Start command'),
        healthCheckPath: str('e.g. /health'),
      },
      ['serviceId'],
    ),
    describe: (a) => `Update settings of Render service ${a.serviceId}`,
    async run(a, ctx) {
      const body: Record<string, unknown> = {};
      if (a.name !== undefined) body.name = a.name;
      if (a.branch !== undefined) body.branch = a.branch;
      if (a.autoDeploy !== undefined) body.autoDeploy = a.autoDeploy ? 'yes' : 'no';
      if (a.rootDir !== undefined) body.rootDir = a.rootDir;
      const details: Record<string, unknown> = {};
      if (a.healthCheckPath !== undefined) details.healthCheckPath = a.healthCheckPath;
      const envDetails: Record<string, unknown> = {};
      if (a.buildCommand !== undefined) envDetails.buildCommand = a.buildCommand;
      if (a.startCommand !== undefined) envDetails.startCommand = a.startCommand;
      if (Object.keys(envDetails).length) details.envSpecificDetails = envDetails;
      if (Object.keys(details).length) body.serviceDetails = details;
      const r = await rd(ctx, `/services/${enc(a.serviceId)}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Updated ${r.body?.name ?? a.serviceId}` };
    },
  },
  {
    name: 'render_suspend_service',
    progress: (a) => `${a.resume ? 'Resuming' : 'Suspending'} the Render service`,
    provider: 'render',
    confirm: true,
    description: 'Suspend a service (it stops serving) or resume a suspended one.',
    parameters: obj({ ...svc, resume: bool('true to resume instead of suspend') }, ['serviceId']),
    describe: (a) => `${a.resume ? 'Resume' : 'SUSPEND'} Render service ${a.serviceId}`,
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/${a.resume ? 'resume' : 'suspend'}`, { method: 'POST' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: a.resume ? 'Resuming' : 'Suspended' };
    },
  },
  {
    name: 'render_list_env_names',
    progress: () => 'Reading Render env var names',
    provider: 'render',
    description: 'List the environment variable NAMES on a service (values are never shown).',
    parameters: obj(svc, ['serviceId']),
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/env-vars?limit=100`);
      if (!r.ok) return fail(r);
      const names = (r.body ?? []).map((x: any) => x.envVar?.key ?? x.key).filter(Boolean);
      return { ok: true, summary: `${names.length} env vars`, content: names.join('\n') || 'None' };
    },
  },
  {
    name: 'render_set_env',
    progress: (a) => `Setting ${a.key} on Render`,
    provider: 'render',
    confirm: true,
    description: 'Add or update one environment variable on a service. Only use values the user gave; never invent secrets. Render redeploys to apply it.',
    parameters: obj({ ...svc, key: str('Variable name'), value: str('Value') }, ['serviceId', 'key', 'value']),
    describe: (a) => `Set env var ${a.key} on Render service ${a.serviceId} (redeploys)`,
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/env-vars/${enc(a.key)}`, { method: 'PUT', body: JSON.stringify({ value: String(a.value) }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Set ${a.key}` };
    },
  },
  {
    name: 'render_delete_env',
    progress: (a) => `Removing ${a.key} on Render`,
    provider: 'render',
    confirm: true,
    description: 'Delete one environment variable from a service.',
    parameters: obj({ ...svc, key: str('Variable name') }, ['serviceId', 'key']),
    describe: (a) => `Delete env var ${a.key} from Render service ${a.serviceId}`,
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/env-vars/${enc(a.key)}`, { method: 'DELETE' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Deleted ${a.key}` };
    },
  },
  {
    name: 'render_list_domains',
    progress: () => 'Reading Render custom domains',
    provider: 'render',
    description: 'List custom domains on a service and whether they are verified.',
    parameters: obj(svc, ['serviceId']),
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/custom-domains`);
      if (!r.ok) return fail(r);
      const lines = (r.body ?? []).map(({ customDomain: d }: any) => `${d.name} · ${d.verificationStatus} · ${d.domainType}`);
      return { ok: true, summary: `${lines.length} domains`, content: lines.join('\n') || 'None' };
    },
  },
  {
    name: 'render_add_domain',
    progress: (a) => `Adding ${a.domain} on Render`,
    provider: 'render',
    confirm: true,
    description: 'Attach a custom domain to a service; then the user points DNS at the service URL (CNAME).',
    parameters: obj({ ...svc, domain: str('e.g. api.example.com') }, ['serviceId', 'domain']),
    describe: (a) => `Attach ${a.domain} to Render service ${a.serviceId}`,
    async run(a, ctx) {
      const r = await rd(ctx, `/services/${enc(a.serviceId)}/custom-domains`, { method: 'POST', body: JSON.stringify({ name: a.domain }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Added ${a.domain}. Point a CNAME for it at the service's onrender.com URL.` };
    },
  },
  {
    name: 'render_list_postgres',
    progress: () => 'Checking Render databases',
    provider: 'render',
    description: 'List Render Postgres databases (name, plan, status, region, expiry for free ones).',
    parameters: obj({}),
    async run(_a, ctx) {
      const r = await rd(ctx, '/postgres?limit=50');
      if (!r.ok) return fail(r);
      const lines = (r.body ?? []).map(({ postgres: p }: any) => `${p.id} ${p.name} · ${p.plan} · ${p.status} · ${p.region}${p.expiresAt ? ` · expires ${p.expiresAt.slice(0, 10)}` : ''}`);
      return { ok: true, summary: `${lines.length} database(s)`, content: lines.join('\n') || 'None' };
    },
  },
];

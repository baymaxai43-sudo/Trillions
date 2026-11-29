import { enc, fail, gh, R, repo, target } from './github';
import { bool, cap, clamp, int, obj, str, strEnum, ToolDef } from './types';

/**
 * The rest of everyday GitHub work: repos, commits, issues and labels, PR reviews, releases and
 * tags, Actions control, search, collaborators and gists. Deletes, access grants, releases and
 * workflow runs ask first (they can break things, publish, or deploy); the rest is autopilot.
 */
const arr = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
const line = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const n = (v: unknown) => Number(v);

export const githubMoreTools: ToolDef[] = [
  // ---- Account & repos -----------------------------------------------------------
  {
    name: 'github_get_user',
    progress: () => 'Checking your GitHub account',
    provider: 'github',
    description: 'Who the connected GitHub account is (login, name, plan, public/private repo counts) and the orgs it belongs to.',
    parameters: obj({}),
    async run(_a, ctx) {
      const [u, o] = await Promise.all([gh(ctx, '/user'), gh(ctx, '/user/orgs?per_page=50')]);
      if (!u.ok) return fail(u);
      const orgs = o.ok ? o.body.map((x: any) => x.login).join(', ') : '';
      return {
        ok: true,
        summary: `GitHub account ${u.body.login}`,
        content: `Login: ${u.body.login}\nName: ${u.body.name ?? '-'}\nPublic repos: ${u.body.public_repos} · Private repos: ${u.body.total_private_repos ?? '?'}\nOrgs: ${orgs || 'none'}`,
      };
    },
  },
  {
    name: 'github_create_repo',
    progress: (a) => `Creating the repo ${a.name}`,
    provider: 'github',
    description: 'Create a new repository for the user (or in an org they can create repos in). Private by default; auto_init adds a README so it is ready to push to.',
    parameters: obj(
      {
        name: str('Repository name, e.g. my-app'),
        description: str('Short description (optional)'),
        private: bool('Default true'),
        org: str('Create inside this organization instead of the personal account (optional)'),
        auto_init: bool('Add a README so the repo has a first commit (default true)'),
        gitignore_template: str('e.g. Node, Python (optional)'),
        license_template: str('e.g. mit (optional)'),
      },
      ['name'],
    ),
    async run(a, ctx) {
      const body = {
        name: a.name,
        description: a.description ?? '',
        private: a.private !== false,
        auto_init: a.auto_init !== false,
        ...(a.gitignore_template ? { gitignore_template: a.gitignore_template } : {}),
        ...(a.license_template ? { license_template: a.license_template } : {}),
      };
      const r = await gh(ctx, a.org ? `/orgs/${enc(a.org)}/repos` : '/user/repos', { method: 'POST', body: JSON.stringify(body) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Created ${r.body.full_name} (${r.body.private ? 'private' : 'public'})`, content: r.body.html_url };
    },
  },
  {
    name: 'github_update_repo',
    progress: (a) => `Updating ${a.owner}/${a.repo} settings`,
    provider: 'github',
    description: 'Change repo settings: description, homepage, topics, default branch, visibility, archive. Visibility and archive changes ask the user first.',
    parameters: obj(
      {
        ...repo,
        description: str('New description'),
        homepage: str('Homepage URL'),
        topics: arr('Replace topics with this list'),
        default_branch: str('New default branch'),
        private: bool('true = private, false = PUBLIC'),
        archived: bool('true archives the repo (read-only)'),
      },
      ['owner', 'repo'],
    ),
    needsConfirm: (a) =>
      a.private === false ? 'This makes the repository PUBLIC.' : a.private === true ? 'This changes the repository visibility.' : a.archived ? 'This archives the repository (read-only).' : false,
    describe: (a) => `Update settings of ${target(a)}`,
    async run(a, ctx) {
      const patch: Record<string, unknown> = {};
      for (const k of ['description', 'homepage', 'default_branch', 'private', 'archived']) if (a[k] !== undefined) patch[k] = a[k];
      if (Object.keys(patch).length) {
        const r = await gh(ctx, R(a), { method: 'PATCH', body: JSON.stringify(patch) });
        if (!r.ok) return fail(r);
      }
      if (Array.isArray(a.topics)) {
        const t = await gh(ctx, `${R(a)}/topics`, { method: 'PUT', body: JSON.stringify({ names: a.topics.map((x: unknown) => String(x).toLowerCase()) }) });
        if (!t.ok) return fail(t);
      }
      return { ok: true, summary: `Updated ${target(a)}` };
    },
  },
  {
    name: 'github_delete_repo',
    progress: (a) => `Deleting ${a.owner}/${a.repo}`,
    provider: 'github',
    confirm: true,
    description: 'PERMANENTLY delete a repository. Only when the user clearly asks. Needs the delete_repo permission.',
    parameters: obj(repo, ['owner', 'repo']),
    describe: (a) => `PERMANENTLY DELETE the repository ${target(a)}`,
    async run(a, ctx) {
      const r = await gh(ctx, R(a), { method: 'DELETE' });
      if (!r.ok) return r.status === 403 ? { ok: false, summary: 'GitHub 403: this connection lacks the delete_repo permission. Reconnect GitHub, or delete it in GitHub settings.' } : fail(r);
      return { ok: true, summary: `Deleted ${target(a)}` };
    },
  },
  {
    name: 'github_fork_repo',
    progress: (a) => `Forking ${a.owner}/${a.repo}`,
    provider: 'github',
    description: 'Fork a repository into the user account (or an org).',
    parameters: obj({ ...repo, organization: str('Fork into this org (optional)'), name: str('New name (optional)') }, ['owner', 'repo']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/forks`, { method: 'POST', body: JSON.stringify({ ...(a.organization ? { organization: a.organization } : {}), ...(a.name ? { name: a.name } : {}) }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Forking to ${r.body.full_name} (GitHub finishes it in a few seconds)`, content: r.body.html_url };
    },
  },

  // ---- Branches & commits ----------------------------------------------------------
  {
    name: 'github_list_commits',
    progress: (a) => `Reading recent commits in ${a.repo}`,
    provider: 'github',
    description: 'List recent commits on a branch, optionally only those touching a path or by an author.',
    parameters: obj({ ...repo, branch: str('Branch or SHA (default: default branch)'), path: str('Only commits touching this path'), author: str('GitHub login or email'), per_page: int('1-100, default 20') }, ['owner', 'repo']),
    async run(a, ctx) {
      const q = new URLSearchParams({ per_page: String(clamp(a.per_page, 20, 1, 100)) });
      if (a.branch) q.set('sha', a.branch);
      if (a.path) q.set('path', a.path);
      if (a.author) q.set('author', a.author);
      const r = await gh(ctx, `${R(a)}/commits?${q}`);
      if (!r.ok) return fail(r);
      const lines = r.body.map((c: any) => `${c.sha.slice(0, 7)} ${c.commit.author?.date?.slice(0, 10)} ${c.author?.login ?? c.commit.author?.name}: ${line(c.commit.message).slice(0, 120)}`);
      return { ok: true, summary: `${lines.length} commits`, content: cap(lines.join('\n')) };
    },
  },
  {
    name: 'github_get_commit',
    progress: (a) => `Reading commit ${String(a.sha).slice(0, 7)}`,
    provider: 'github',
    description: 'One commit: message, author, stats and the changed files with their diffs (capped).',
    parameters: obj({ ...repo, sha: str('Commit SHA or ref') }, ['owner', 'repo', 'sha']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/commits/${enc(a.sha)}`);
      if (!r.ok) return fail(r);
      const c = r.body;
      const files = (c.files ?? []).map((f: any) => `--- ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})\n${(f.patch ?? '').slice(0, 2500)}`);
      return {
        ok: true,
        summary: `${c.sha.slice(0, 7)}: ${line(c.commit.message).slice(0, 80)}`,
        content: cap(`${c.sha}\nAuthor: ${c.commit.author?.name} ${c.commit.author?.date}\n\n${c.commit.message}\n\n+${c.stats?.additions} -${c.stats?.deletions}\n\n${files.join('\n\n')}`),
      };
    },
  },
  {
    name: 'github_compare',
    progress: (a) => `Comparing ${a.base}...${a.head}`,
    provider: 'github',
    description: 'Compare two branches, tags or SHAs: ahead/behind counts, commits and the changed files with diffs (capped).',
    parameters: obj({ ...repo, base: str('Base branch/tag/SHA'), head: str('Head branch/tag/SHA') }, ['owner', 'repo', 'base', 'head']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/compare/${enc(a.base)}...${enc(a.head)}`);
      if (!r.ok) return fail(r);
      const x = r.body;
      const commits = (x.commits ?? []).slice(-30).map((c: any) => `${c.sha.slice(0, 7)} ${line(c.commit.message).slice(0, 100)}`);
      const files = (x.files ?? []).slice(0, 40).map((f: any) => `--- ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})\n${(f.patch ?? '').slice(0, 1500)}`);
      return {
        ok: true,
        summary: `${a.head} is ${x.ahead_by} ahead, ${x.behind_by} behind ${a.base} (${(x.files ?? []).length} files)`,
        content: cap(`Status: ${x.status}\n\nCommits:\n${commits.join('\n')}\n\nFiles:\n${files.join('\n\n')}`),
      };
    },
  },
  {
    name: 'github_delete_branch',
    progress: (a) => `Deleting branch ${a.branch}`,
    provider: 'github',
    confirm: true,
    description: 'Delete a branch (e.g. after its PR was merged). Never the default branch.',
    parameters: obj({ ...repo, branch: str('Branch to delete') }, ['owner', 'repo', 'branch']),
    describe: (a) => `Delete branch ${a.branch} in ${target(a)}`,
    async run(a, ctx) {
      const info = await gh(ctx, R(a));
      if (info.ok && info.body.default_branch === a.branch) return { ok: false, summary: 'Refusing to delete the default branch' };
      const r = await gh(ctx, `${R(a)}/git/refs/heads/${String(a.branch).split('/').map(enc).join('/')}`, { method: 'DELETE' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Deleted branch ${a.branch}` };
    },
  },

  // ---- Issues, comments & labels ---------------------------------------------------------
  {
    name: 'github_update_issue',
    progress: (a) => `Updating #${a.number}`,
    provider: 'github',
    description: 'Edit an issue or PR: title, body, open/close (with reason), labels (replaces the set), assignees, milestone number.',
    parameters: obj(
      {
        ...repo,
        number: int('Issue or PR number'),
        title: str('New title'),
        body: str('New body (Markdown)'),
        state: strEnum(['open', 'closed']),
        state_reason: strEnum(['completed', 'not_planned', 'reopened'], 'Why it was closed/reopened'),
        labels: arr('Replace labels with this list'),
        assignees: arr('Replace assignees with these logins'),
        milestone: int('Milestone number (0 to clear)'),
      },
      ['owner', 'repo', 'number'],
    ),
    async run(a, ctx) {
      const patch: Record<string, unknown> = {};
      for (const k of ['title', 'body', 'state', 'state_reason', 'labels', 'assignees']) if (a[k] !== undefined) patch[k] = a[k];
      if (a.milestone !== undefined) patch.milestone = n(a.milestone) || null;
      const r = await gh(ctx, `${R(a)}/issues/${n(a.number)}`, { method: 'PATCH', body: JSON.stringify(patch) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Updated #${a.number} (${r.body.state})`, content: r.body.html_url };
    },
  },
  {
    name: 'github_list_comments',
    progress: (a) => `Reading comments on #${a.number}`,
    provider: 'github',
    description: 'Read the conversation on an issue or PR (top-level comments, oldest first).',
    parameters: obj({ ...repo, number: int('Issue or PR number'), per_page: int('1-100, default 50') }, ['owner', 'repo', 'number']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/issues/${n(a.number)}/comments?per_page=${clamp(a.per_page, 50, 1, 100)}`);
      if (!r.ok) return fail(r);
      const lines = r.body.map((c: any) => `@${c.user?.login} ${c.created_at?.slice(0, 10)}: ${String(c.body ?? '').slice(0, 1200)}`);
      return { ok: true, summary: `${lines.length} comments on #${a.number}`, content: cap(lines.join('\n\n')) };
    },
  },
  {
    name: 'github_list_labels',
    progress: (a) => `Reading labels in ${a.repo}`,
    provider: 'github',
    description: 'List the labels defined in a repo.',
    parameters: obj(repo, ['owner', 'repo']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/labels?per_page=100`);
      if (!r.ok) return fail(r);
      return { ok: true, summary: `${r.body.length} labels`, content: r.body.map((l: any) => `${l.name} (#${l.color})${l.description ? `: ${l.description}` : ''}`).join('\n') };
    },
  },
  {
    name: 'github_create_label',
    progress: (a) => `Creating label ${a.name}`,
    provider: 'github',
    description: 'Create a label in a repo.',
    parameters: obj({ ...repo, name: str('Label name'), color: str('Hex without #, e.g. d73a4a'), description: str('Optional') }, ['owner', 'repo', 'name']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/labels`, { method: 'POST', body: JSON.stringify({ name: a.name, color: String(a.color ?? 'ededed').replace('#', ''), description: a.description ?? '' }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Created label ${a.name}` };
    },
  },
  {
    name: 'github_add_labels',
    progress: (a) => `Labelling #${a.number}`,
    provider: 'github',
    description: 'Add labels to an issue or PR (keeps existing ones).',
    parameters: obj({ ...repo, number: int('Issue or PR number'), labels: arr('Labels to add') }, ['owner', 'repo', 'number', 'labels']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/issues/${n(a.number)}/labels`, { method: 'POST', body: JSON.stringify({ labels: a.labels }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `#${a.number} labels: ${r.body.map((l: any) => l.name).join(', ')}` };
    },
  },

  // ---- Pull request reviews --------------------------------------------------------
  {
    name: 'github_update_pull_request',
    progress: (a) => `Updating PR #${a.number}`,
    provider: 'github',
    description: 'Edit a pull request: title, body, base branch, or close/reopen it.',
    parameters: obj({ ...repo, number: int('PR number'), title: str('New title'), body: str('New description'), base: str('New base branch'), state: strEnum(['open', 'closed']) }, ['owner', 'repo', 'number']),
    async run(a, ctx) {
      const patch: Record<string, unknown> = {};
      for (const k of ['title', 'body', 'base', 'state']) if (a[k] !== undefined) patch[k] = a[k];
      const r = await gh(ctx, `${R(a)}/pulls/${n(a.number)}`, { method: 'PATCH', body: JSON.stringify(patch) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Updated PR #${a.number} (${r.body.state})`, content: r.body.html_url };
    },
  },
  {
    name: 'github_request_reviewers',
    progress: (a) => `Requesting reviews on PR #${a.number}`,
    provider: 'github',
    description: 'Ask people (logins) or teams (slugs) to review a pull request.',
    parameters: obj({ ...repo, number: int('PR number'), reviewers: arr('GitHub logins'), team_reviewers: arr('Team slugs (org repos)') }, ['owner', 'repo', 'number']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/pulls/${n(a.number)}/requested_reviewers`, { method: 'POST', body: JSON.stringify({ reviewers: a.reviewers ?? [], team_reviewers: a.team_reviewers ?? [] }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Review requested on #${a.number}` };
    },
  },
  {
    name: 'github_list_reviews',
    progress: (a) => `Reading reviews on PR #${a.number}`,
    provider: 'github',
    description: 'Read a PR\'s reviews (approved / changes requested) and its line-by-line review comments.',
    parameters: obj({ ...repo, number: int('PR number') }, ['owner', 'repo', 'number']),
    async run(a, ctx) {
      const [rv, cm] = await Promise.all([gh(ctx, `${R(a)}/pulls/${n(a.number)}/reviews?per_page=100`), gh(ctx, `${R(a)}/pulls/${n(a.number)}/comments?per_page=100`)]);
      if (!rv.ok) return fail(rv);
      const reviews = rv.body.map((x: any) => `@${x.user?.login} ${x.state}${x.body ? `: ${String(x.body).slice(0, 600)}` : ''}`);
      const comments = cm.ok ? cm.body.map((c: any) => `${c.path}:${c.line ?? c.original_line ?? '?'} @${c.user?.login}: ${String(c.body).slice(0, 600)}`) : [];
      return { ok: true, summary: `${reviews.length} reviews, ${comments.length} line comments`, content: cap(`Reviews:\n${reviews.join('\n') || '-'}\n\nLine comments:\n${comments.join('\n') || '-'}`) };
    },
  },
  {
    name: 'github_create_review',
    progress: (a) => `Reviewing PR #${a.number}`,
    provider: 'github',
    description:
      'Submit a PR review: APPROVE, REQUEST_CHANGES or COMMENT, with an overall body and optional line comments [{path, line, body}] on the new version of the file. Read the PR diff first.',
    parameters: obj(
      {
        ...repo,
        number: int('PR number'),
        event: strEnum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']),
        body: str('Overall review (Markdown)'),
        comments: {
          type: 'array',
          items: { type: 'object', properties: { path: { type: 'string' }, line: { type: 'integer' }, body: { type: 'string' } }, required: ['path', 'line', 'body'] },
          description: 'Optional line comments',
        },
      },
      ['owner', 'repo', 'number', 'event'],
    ),
    async run(a, ctx) {
      const comments = Array.isArray(a.comments) ? a.comments.slice(0, 50).map((c: any) => ({ path: c.path, line: n(c.line), side: 'RIGHT', body: c.body })) : undefined;
      const r = await gh(ctx, `${R(a)}/pulls/${n(a.number)}/reviews`, { method: 'POST', body: JSON.stringify({ event: a.event, body: a.body ?? '', ...(comments?.length ? { comments } : {}) }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Review submitted on #${a.number}: ${a.event}`, content: r.body.html_url };
    },
  },
  {
    name: 'github_update_pr_branch',
    progress: (a) => `Updating PR #${a.number} with its base`,
    provider: 'github',
    confirm: true,
    description: "Bring a PR branch up to date with its base (GitHub's 'Update branch'; adds a merge commit to the PR).",
    parameters: obj({ ...repo, number: int('PR number') }, ['owner', 'repo', 'number']),
    describe: (a) => `Push a merge commit from the base into PR #${a.number} in ${target(a)}`,
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/pulls/${n(a.number)}/update-branch`, { method: 'PUT', body: '{}' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Updating #${a.number} with its base branch` };
    },
  },

  // ---- Releases & tags --------------------------------------------------------------
  {
    name: 'github_list_releases',
    progress: (a) => `Reading releases in ${a.repo}`,
    provider: 'github',
    description: 'List releases (newest first) and tags.',
    parameters: obj({ ...repo, per_page: int('1-50, default 10') }, ['owner', 'repo']),
    async run(a, ctx) {
      const k = clamp(a.per_page, 10, 1, 50);
      const [rel, tags] = await Promise.all([gh(ctx, `${R(a)}/releases?per_page=${k}`), gh(ctx, `${R(a)}/tags?per_page=${k}`)]);
      if (!rel.ok) return fail(rel);
      const r = rel.body.map((x: any) => `${x.tag_name} ${x.name ? `"${x.name}" ` : ''}${x.draft ? '(draft) ' : ''}${x.prerelease ? '(pre) ' : ''}${x.published_at?.slice(0, 10) ?? ''} ${x.html_url}`);
      const t = tags.ok ? tags.body.map((x: any) => `${x.name} ${x.commit?.sha?.slice(0, 7)}`) : [];
      return { ok: true, summary: `${r.length} releases, ${t.length} tags`, content: cap(`Releases:\n${r.join('\n') || '-'}\n\nTags:\n${t.join('\n') || '-'}`) };
    },
  },
  {
    name: 'github_create_release',
    progress: (a) => `Publishing release ${a.tag}`,
    provider: 'github',
    confirm: true,
    description: 'Create a release (and its tag). Can auto-generate notes from merged PRs. Releases can trigger deploy workflows, so this asks first.',
    parameters: obj(
      {
        ...repo,
        tag: str('Tag, e.g. v1.2.0'),
        name: str('Release title (default: the tag)'),
        body: str('Release notes (Markdown)'),
        target: str('Branch or SHA to tag (default: default branch)'),
        draft: bool('Default false'),
        prerelease: bool('Default false'),
        generate_notes: bool('Let GitHub write notes from merged PRs (default true when no body)'),
      },
      ['owner', 'repo', 'tag'],
    ),
    describe: (a) => `Publish release ${a.tag} in ${target(a)}${a.draft ? ' (draft)' : ''}`,
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/releases`, {
        method: 'POST',
        body: JSON.stringify({
          tag_name: a.tag,
          name: a.name ?? a.tag,
          ...(a.body ? { body: a.body } : {}),
          ...(a.target ? { target_commitish: a.target } : {}),
          draft: !!a.draft,
          prerelease: !!a.prerelease,
          generate_release_notes: a.generate_notes ?? !a.body,
        }),
      });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Released ${a.tag}`, content: r.body.html_url };
    },
  },

  // ---- Actions control ----------------------------------------------------------------
  {
    name: 'github_list_workflows',
    progress: (a) => `Reading workflows in ${a.repo}`,
    provider: 'github',
    description: 'List the GitHub Actions workflows in a repo (id, name, file, state).',
    parameters: obj(repo, ['owner', 'repo']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/actions/workflows?per_page=100`);
      if (!r.ok) return fail(r);
      const lines = (r.body.workflows ?? []).map((w: any) => `${w.id} · ${w.name} · ${w.path} · ${w.state}`);
      return { ok: true, summary: `${lines.length} workflows`, content: lines.join('\n') || 'No workflows' };
    },
  },
  {
    name: 'github_run_workflow',
    progress: (a) => `Starting workflow ${a.workflow}`,
    provider: 'github',
    confirm: true,
    description: 'Start a workflow by hand (workflow_dispatch) on a branch, with optional inputs. The workflow must have a workflow_dispatch trigger. Can deploy, so it asks first.',
    parameters: obj(
      { ...repo, workflow: str('Workflow file name (e.g. deploy.yml) or id'), ref: str('Branch or tag (default: default branch)'), inputs: { type: 'object', description: 'Workflow inputs (strings)', additionalProperties: { type: 'string' } } },
      ['owner', 'repo', 'workflow'],
    ),
    describe: (a) => `Run workflow ${a.workflow} on ${a.ref ?? 'the default branch'} in ${target(a)}`,
    async run(a, ctx) {
      let ref = a.ref;
      if (!ref) {
        const info = await gh(ctx, R(a));
        if (!info.ok) return fail(info);
        ref = info.body.default_branch;
      }
      const r = await gh(ctx, `${R(a)}/actions/workflows/${enc(a.workflow)}/dispatches`, { method: 'POST', body: JSON.stringify({ ref, ...(a.inputs ? { inputs: a.inputs } : {}) }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Started ${a.workflow} on ${ref}. Check github_list_workflow_runs in a moment.` };
    },
  },
  {
    name: 'github_rerun_workflow',
    progress: (a) => `Re-running workflow run ${a.run_id}`,
    provider: 'github',
    confirm: true,
    description: 'Re-run a workflow run (all jobs, or only the failed ones).',
    parameters: obj({ ...repo, run_id: int('Workflow run id'), failed_only: bool('Only re-run failed jobs (default true)') }, ['owner', 'repo', 'run_id']),
    describe: (a) => `Re-run workflow run ${a.run_id} in ${target(a)}${a.failed_only === false ? '' : ' (failed jobs)'}`,
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/actions/runs/${n(a.run_id)}/${a.failed_only === false ? 'rerun' : 'rerun-failed-jobs'}`, { method: 'POST', body: '{}' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Re-running run ${a.run_id}` };
    },
  },
  {
    name: 'github_cancel_workflow_run',
    progress: (a) => `Cancelling workflow run ${a.run_id}`,
    provider: 'github',
    description: 'Cancel an in-progress workflow run.',
    parameters: obj({ ...repo, run_id: int('Workflow run id') }, ['owner', 'repo', 'run_id']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/actions/runs/${n(a.run_id)}/cancel`, { method: 'POST', body: '{}' });
      if (!r.ok) return fail(r);
      return { ok: true, summary: `Cancelling run ${a.run_id}` };
    },
  },

  // ---- Search ----------------------------------------------------------------------
  {
    name: 'github_search_repos',
    progress: (a) => `Searching GitHub for "${a.query}"`,
    provider: 'github',
    description: 'Search public (and accessible) repositories with GitHub qualifiers, e.g. "react state language:typescript stars:>1000".',
    parameters: obj({ query: str('Search query with optional qualifiers'), per_page: int('1-30, default 10') }, ['query']),
    async run(a, ctx) {
      const r = await gh(ctx, `/search/repositories?${new URLSearchParams({ q: a.query, per_page: String(clamp(a.per_page, 10, 1, 30)) })}`);
      if (!r.ok) return fail(r);
      const lines = r.body.items.map((x: any) => `${x.full_name} ★${x.stargazers_count} · ${x.language ?? '-'} · ${line(x.description).slice(0, 120)}`);
      return { ok: true, summary: `${r.body.total_count} repos (showing ${lines.length})`, content: cap(lines.join('\n')) };
    },
  },
  {
    name: 'github_search_issues',
    progress: (a) => `Searching issues for "${a.query}"`,
    provider: 'github',
    description: 'Search issues and PRs across GitHub with qualifiers, e.g. "repo:owner/name is:open label:bug", "is:pr author:@me is:open", "involves:@me".',
    parameters: obj({ query: str('Search query with qualifiers'), per_page: int('1-50, default 20') }, ['query']),
    async run(a, ctx) {
      const r = await gh(ctx, `/search/issues?${new URLSearchParams({ q: a.query, per_page: String(clamp(a.per_page, 20, 1, 50)) })}`);
      if (!r.ok) return fail(r);
      const lines = r.body.items.map((x: any) => `${x.pull_request ? 'PR' : 'Issue'} ${x.repository_url.split('/').slice(-2).join('/')}#${x.number} [${x.state}] ${line(x.title).slice(0, 120)}`);
      return { ok: true, summary: `${r.body.total_count} results (showing ${lines.length})`, content: cap(lines.join('\n')) };
    },
  },

  // ---- People & sharing --------------------------------------------------------------
  {
    name: 'github_list_collaborators',
    progress: (a) => `Reading who has access to ${a.repo}`,
    provider: 'github',
    description: 'List the people with access to a repo and their permission level.',
    parameters: obj(repo, ['owner', 'repo']),
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/collaborators?per_page=100`);
      if (!r.ok) return fail(r);
      const lines = r.body.map((c: any) => `${c.login} · ${c.role_name ?? Object.entries(c.permissions ?? {}).filter(([, v]) => v).map(([k]) => k).pop() ?? '?'}`);
      return { ok: true, summary: `${lines.length} collaborators`, content: lines.join('\n') };
    },
  },
  {
    name: 'github_add_collaborator',
    progress: (a) => `Inviting ${a.username} to ${a.repo}`,
    provider: 'github',
    confirm: true,
    description: 'Give someone access to a repo (sends them an invite). Permission: pull, triage, push, maintain or admin.',
    parameters: obj({ ...repo, username: str('Their GitHub login'), permission: strEnum(['pull', 'triage', 'push', 'maintain', 'admin'], 'Default push') }, ['owner', 'repo', 'username']),
    describe: (a) => `Give ${a.username} ${a.permission ?? 'push'} access to ${target(a)}`,
    async run(a, ctx) {
      const r = await gh(ctx, `${R(a)}/collaborators/${enc(a.username)}`, { method: 'PUT', body: JSON.stringify({ permission: a.permission ?? 'push' }) });
      if (!r.ok) return fail(r);
      return { ok: true, summary: r.status === 201 ? `Invited ${a.username}` : `${a.username} already has access (updated)` };
    },
  },
  {
    name: 'github_create_gist',
    progress: () => 'Creating a gist',
    provider: 'github',
    description: 'Share code or notes as a gist (secret by default: anyone with the link can see it).',
    parameters: obj(
      {
        description: str('What it is'),
        public: bool('Default false (secret gist)'),
        files: { type: 'array', items: { type: 'object', properties: { filename: { type: 'string' }, content: { type: 'string' } }, required: ['filename', 'content'] }, description: '1-10 files' },
      },
      ['files'],
    ),
    async run(a, ctx) {
      const files: Record<string, { content: string }> = {};
      for (const f of (Array.isArray(a.files) ? a.files : []).slice(0, 10)) files[String(f.filename)] = { content: String(f.content ?? '') };
      if (!Object.keys(files).length) return { ok: false, summary: 'No files' };
      const r = await gh(ctx, '/gists', { method: 'POST', body: JSON.stringify({ description: a.description ?? '', public: !!a.public, files }) });
      if (!r.ok) return r.status === 404 || r.status === 403 ? { ok: false, summary: 'GitHub refused: this connection lacks the gist permission. Reconnect GitHub.' } : fail(r);
      return { ok: true, summary: `Gist created (${a.public ? 'public' : 'secret'})`, content: r.body.html_url };
    },
  },
];

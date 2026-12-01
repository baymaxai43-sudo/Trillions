import type { ToolDef } from './types';

/**
 * Tool groups. Each model turn only carries the core tools plus the groups the request needs,
 * instead of every tool (fewer input tokens, faster first token, better tool choice).
 * The model can load more groups itself with find_tools.
 */
export type Toolset = 'core' | 'apps' | 'github' | 'github_more' | 'vercel' | 'render' | 'supabase' | 'netlify' | 'google' | 'web' | 'schedule' | 'files' | 'image';

export const TOOLSETS: Exclude<Toolset, 'core'>[] = ['apps', 'github', 'github_more', 'vercel', 'render', 'supabase', 'netlify', 'google', 'web', 'schedule', 'files', 'image'];

export const TOOLSET_INFO: Record<Exclude<Toolset, 'core'>, string> = {
  apps: 'Everyday and work apps via one gateway: Gmail, Google Calendar/Drive/Docs/Sheets, Outlook, Slack, Discord, Notion, Linear, Jira, Trello, Asana, Figma, Sentry, Stripe, X, LinkedIn, YouTube, Spotify, Dropbox, Zoom and 1,000+ more',
  github: 'GitHub: create/read repos, files, branches, commits, compare, pull requests and reviews, issues and comments, CI runs and logs',
  github_more: 'GitHub extras: repo settings/delete/fork, labels, releases and tags, run/re-run/cancel workflows, search GitHub, collaborators, gists, delete branches, update PR branch',
  vercel: 'Vercel: projects, deployments, build logs, redeploys',
  render: 'Render: services, deploys, logs, restarts',
  supabase: 'Supabase: projects, SQL, tables, edge functions',
  netlify: 'Netlify: sites, deploys, builds',
  google: 'Gmail',
  web: 'Web: search the internet, read web pages',
  schedule: 'Schedules: create, list or cancel scheduled tasks and reminders',
  files: 'Files: create downloadable files, publish a website, run code',
  image: 'Images: generate pictures, art, logos, posters and wallpapers from a description',
};

const CORE = new Set(['get_time', 'remember', 'recall', 'forget', 'show_summary', 'react_to_message', 'request_connection', 'spawn_subtask']);
const SCHEDULE = new Set(['schedule_task', 'list_scheduled_tasks', 'cancel_scheduled_task']);
const WEB = new Set(['web_search', 'web_extract', 'fetch_url']);
const FILES = new Set(['create_file', 'publish_website', 'run_code']);
/** Less common GitHub tools: their own group so everyday GitHub asks stay small. */
const GITHUB_MORE = new Set([
  'github_update_repo', 'github_delete_repo', 'github_fork_repo', 'github_delete_branch', 'github_list_labels', 'github_create_label',
  'github_add_labels', 'github_request_reviewers', 'github_update_pr_branch', 'github_list_releases', 'github_create_release',
  'github_list_workflows', 'github_run_workflow', 'github_rerun_workflow', 'github_cancel_workflow_run', 'github_search_repos',
  'github_search_issues', 'github_list_collaborators', 'github_add_collaborator', 'github_create_gist',
]);

export function toolsetOf(t: ToolDef): Toolset {
  if (t.name.startsWith('apps_')) return 'apps';
  if (GITHUB_MORE.has(t.name)) return 'github_more';
  if (t.provider) return t.provider as Toolset;
  if (CORE.has(t.name)) return 'core';
  if (SCHEDULE.has(t.name)) return 'schedule';
  if (WEB.has(t.name)) return 'web';
  if (FILES.has(t.name)) return 'files';
  if (t.name === 'generate_image') return 'image';
  return 'core';
}

const RULES: [Exclude<Toolset, 'core'>, RegExp][] = [
  ['github', /\b(github|git|repos?|repositor(y|ies)|pull requests?|prs?|branch(es)?|commits?|push(ed|ing)?|merge[ds]?|issues?|readme|codebase|source code|ci|workflows?|actions run)\b/i],
  ['github_more', /\b(releases?|tags?|changelog|fork|labels?|collaborators?|invite|access to|gists?|search github|trending|stars|run (the )?workflow|re-?run|cancel (the )?(run|build|workflow)|dispatch|delete (the |this |my )?(repo|branch)|archive|visibility|make (it|the repo) (public|private)|settings|topics|reviewers?|update branch)\b/i],
  ['vercel', /\b(vercel|deploy(s|ed|ing|ment|ments)?|redeploy|domains?|preview url|landing page)\b/i],
  ['render', /\b(render|onrender|restart|service logs?)\b/i],
  ['supabase', /\b(supabase|database|db|sql|tables?|migrations?|postgres|rls|edge functions?)\b/i],
  ['netlify', /\bnetlify\b/i],
  ['google', /\b(gmail|e-?mails?|inbox)\b/i],
  ['apps', /\b(gmail|e-?mails?|inbox|outlook|calendar|meetings?|events?|schedule a call|google (drive|docs?|sheets?|slides|meet)|drive|docs?|sheets?|spreadsheet|slack|discord|telegram|whatsapp|notion|linear|jira|trello|asana|clickup|monday|figma|sentry|stripe|paypal|hubspot|salesforce|twitter|tweet|x\.com|linkedin|youtube|spotify|dropbox|zoom|airtable|calendly|todoist|reddit|instagram|facebook|shopify|mailchimp|intercom|zendesk|apps?|connect(ed)? (my )?\w+)\b/i],
  ['web', /(https?:\/\/|www\.)|\b(search|google it|look (it )?up|latest|newest|news|today'?s?|current(ly)?|right now|this (week|month|year)|price|cost of|weather|docs? for|documentation|who is|who won|score)\b/i],
  ['schedule', /\b(remind( me)?|reminders?|schedul(e|ed|es|ing)|every (day|morning|night|week|hour|\d+)|daily|weekly|tomorrow at|cron|recurring)\b/i],
  ['image', /\b(images?|pictures?|pics?|draw(ing)?|sketch|illustrat(e|ion)|logos?|posters?|wallpapers?|artwork|art|paint(ing)?|render (a|an|me)|generate (a|an|me)|flyers?|thumbnails?|avatar|icon|banner|meme)\b/i],
  ['files', /\b(files?|documents?|pdf|csv|spreadsheet|html|web ?page|website|landing page|publish|run (this |the )?code|python script|js script)\b/i],
];

/** Groups a request needs, from its text (the newest message plus a little recent context). */
export function pickToolsets(text: string): Set<Toolset> {
  const out = new Set<Toolset>(['core']);
  for (const [set, re] of RULES) if (re.test(text)) out.add(set);
  return out;
}

/** Words that mean real multi-step work: worth more thinking and a visible plan. */
export const TASK_HINT =
  /\b(build|fix|implement|refactor|create|set ?up|migrate|debug|investigate|deploy|rewrite|write (a|the|some)|make (me )?(a|an|the)|add (a|an|the)|update (the|my)|upgrade|review (my|the)|audit|compare|research|plan)\b/i;

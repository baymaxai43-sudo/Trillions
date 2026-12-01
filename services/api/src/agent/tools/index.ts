import { ConnectorId } from '../../connect/providers';
import { cancelScheduledTask, createFile, forget, getTime, listScheduledTasks, reactToMessage, recall, remember, runCode, scheduleTask, showSummary, spawnSubtask } from './builtin';
import { requestConnection } from './connect';
import { composioTools } from './composio';
import { githubTools } from './github';
import { githubMoreTools } from './github-more';
import { netlifyMoreTools } from './netlify-more';
import { renderMoreTools } from './render-more';
import { supabaseMoreTools } from './supabase-more';
import { vercelMoreTools } from './vercel-more';
import { googleTools } from './google';
import { generateImage } from './image';
import { netlifyTools } from './netlify';
import { publishWebsite } from './publish';
import { renderTools } from './render';
import { supabaseTools } from './supabase';
import { ToolDef } from './types';
import { vercelTools } from './vercel';
import { fetchUrl, webExtract, webSearch } from './web';

export const ALL_TOOLS: ToolDef[] = [
  getTime, remember, recall, forget, fetchUrl, webSearch, webExtract, createFile, generateImage, publishWebsite, spawnSubtask,
  scheduleTask, listScheduledTasks, cancelScheduledTask, runCode, requestConnection, showSummary, reactToMessage,
  ...githubTools, ...githubMoreTools, ...composioTools, ...vercelTools, ...vercelMoreTools, ...renderTools, ...renderMoreTools, ...supabaseTools, ...supabaseMoreTools, ...netlifyTools, ...netlifyMoreTools, ...googleTools,
];

/** Tools available for this user right now (provider tools only when that provider is connected). */
export function toolsFor(connected: ConnectorId[], depth: number): ToolDef[] {
  return ALL_TOOLS.filter(
    (t) => (t.enabled ? t.enabled() : true) && (!t.provider || connected.includes(t.provider)) && !(depth > 0 && t.topLevelOnly),
  );
}

/** Whether a tool's output is the user's private data (taints the run for fetch_url and memory). */
export const isPrivateTool = (t: ToolDef) => t.private ?? !!t.provider;

export * from './types';
export * from './toolsets';

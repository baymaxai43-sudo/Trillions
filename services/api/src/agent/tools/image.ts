import { int, obj, str, strEnum, ToolDef } from './types';

/**
 * Image generation. Cloudflare Workers AI (FLUX.1 schnell, free daily quota) when
 * CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_TOKEN are set; otherwise, or if it fails,
 * Pollinations: keyed API with POLLINATIONS_API_KEY, else the keyless classic endpoint (about one image per 45 s per IP).
 * The image is saved to the user's private artifacts and shown inline in the chat.
 */
const SIZES: Record<string, [number, number]> = { square: [1024, 1024], portrait: [768, 1344], landscape: [1344, 768] };
const TIMEOUT_MS = 90_000;

type Gen = { bytes: Buffer; mime: string; provider: string };

function timeoutSignal(parent: AbortSignal, ms: number): AbortSignal {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  const stop = () => { clearTimeout(t); ac.abort(); };
  if (parent.aborted) stop(); else parent.addEventListener('abort', stop, { once: true });
  return ac.signal;
}

async function cloudflare(prompt: string, seed: number, signal: AbortSignal): Promise<Gen> {
  const acct = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_AI_TOKEN;
  if (!acct || !token) throw new Error('Cloudflare not configured');
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/run/@cf/black-forest-labs/flux-1-schnell`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: prompt.slice(0, 2048), steps: 6, seed }),
    signal: timeoutSignal(signal, TIMEOUT_MS),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body?.result?.image) {
    const msg = body?.errors?.[0]?.message ?? `HTTP ${res.status}`;
    throw new Error(`Cloudflare: ${String(msg).slice(0, 160)}`);
  }
  return { bytes: Buffer.from(body.result.image, 'base64'), mime: 'image/jpeg', provider: 'cloudflare' };
}

async function pollinations(prompt: string, w: number, h: number, seed: number, signal: AbortSignal): Promise<Gen> {
  // With POLLINATIONS_API_KEY (sk_…): the keyed API, no watermark and no per-IP wait. Without it: the keyless classic endpoint.
  const key = process.env.POLLINATIONS_API_KEY;
  const q = `width=${w}&height=${h}&seed=${seed}&nologo=true&model=flux`;
  const p = encodeURIComponent(prompt.slice(0, 1500));
  const url = key ? `https://gen.pollinations.ai/image/${p}?${q}` : `https://image.pollinations.ai/prompt/${p}?${q}`;
  const res = await fetch(url, { headers: key ? { Authorization: `Bearer ${key}` } : undefined, signal: timeoutSignal(signal, TIMEOUT_MS) });
  const mime = res.headers.get('content-type') ?? '';
  if (res.status === 402 || res.status === 429) throw new Error('The free image server is busy; try again in about a minute');
  if (!res.ok || !mime.startsWith('image/')) throw new Error(`Pollinations: HTTP ${res.status}`);
  return { bytes: Buffer.from(await res.arrayBuffer()), mime: mime.split(';')[0], provider: 'pollinations' };
}

export const generateImage: ToolDef = {
  name: 'generate_image',
  progress: () => 'Generating your image',
  description:
    'Generate an image from a text description (art, illustrations, logos, posters, wallpapers, product shots, memes). ' +
    'Never pass the user\'s words straight through: write the prompt yourself in English as a rich visual description (subject, setting, style, lighting, colours, composition, mood), adding the context their request leaves out. ' +
    'If the request is too vague to guess well (no clear subject, or a logo/flyer with no name, text or purpose), call ask_user with options first. ' +
    'The image is shown to the user inline in the chat, so do not paste its link. To change an image, call again with an edited prompt (same seed keeps it similar).',
  parameters: obj(
    {
      prompt: str('Detailed visual description, 20-80 words'),
      size: strEnum(['square', 'portrait', 'landscape'], 'Aspect: square (default, posts/logos), portrait (phone wallpaper, poster), landscape (banner, desktop)'),
      title: str('Short file-friendly name, e.g. lagos-sunset'),
      seed: int('Optional seed; reuse the previous seed to make a variation of the same image'),
    },
    ['prompt'],
  ),
  async run(args, ctx) {
    const prompt = String(args.prompt ?? '').trim();
    if (prompt.length < 3) return { ok: false, summary: 'The image prompt is empty' };
    const size = SIZES[args.size] ? args.size : 'square';
    const [w, h] = SIZES[size];
    const seed = Number.isInteger(args.seed) && args.seed >= 0 ? args.seed : Math.floor(Math.random() * 1_000_000_000);

    let gen: Gen | null = null;
    const errors: string[] = [];
    // FLUX schnell on Cloudflare is square only, so wide/tall go straight to Pollinations.
    const order = size === 'square' ? ['cloudflare', 'pollinations'] : ['pollinations', 'cloudflare'];
    for (const p of order) {
      if (ctx.signal.aborted) return { ok: false, summary: 'Stopped' };
      try {
        gen = p === 'cloudflare' ? await cloudflare(prompt, seed, ctx.signal) : await pollinations(prompt, w, h, seed, ctx.signal);
        break;
      } catch (e) {
        errors.push((e as Error).name === 'AbortError' ? `${p}: timed out` : (e as Error).message);
      }
    }
    if (!gen) return { ok: false, summary: 'Could not generate the image', content: `All image providers failed: ${errors.join(' | ')}` };

    const ext = gen.mime === 'image/png' ? 'png' : 'jpg';
    const base = String(args.title ?? 'image').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'image';
    const name = `${base}-${seed % 100000}.${ext}`;
    const path = `${ctx.userId}/${ctx.runId}/${name}`;
    const up = await ctx.db.storage.from('artifacts').upload(path, gen.bytes, { contentType: gen.mime, upsert: true });
    if (up.error) return { ok: false, summary: `Upload failed: ${up.error.message}` };
    const signed = await ctx.db.storage.from('artifacts').createSignedUrl(path, 7 * 24 * 3600);
    const url = signed.data?.signedUrl ?? '';
    const ev = { type: 'artifact' as const, name, url, mime: gen.mime, size: gen.bytes.length, path, prompt, seed, width: size === 'square' ? 1024 : w, height: size === 'square' ? 1024 : h };
    ctx.emit(ev);
    await ctx.persistEvent(ev, `Generated image ${name}`).catch(() => {});
    return {
      ok: true,
      summary: `Generated ${name}`,
      content: `Image generated (${size}, seed ${seed}, via ${gen.provider}) and shown to the user inline. Describe it in one short line; do not include the URL.`,
    };
  },
};

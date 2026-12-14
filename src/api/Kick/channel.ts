export interface KickChannelResponse {
  id: number;
  user_id: number;
  slug: string;
  playback_url?: string | null;
  livestream?: {
    session_title?: string;
  } | null;
  user?: {
    username?: string | null;
    profile_pic?: string | null;
  } | null;
}

export async function fetchKickChannel(
  slug: string,
  signal?: AbortSignal,
  cache?: RequestCache,
  request: typeof fetch = fetch,
): Promise<KickChannelResponse> {
  const init: RequestInit = { credentials: 'include' };
  if (signal !== undefined) init.signal = signal;
  if (cache !== undefined) init.cache = cache;

  const response = await request(
    `https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`,
    init,
  );
  if (!response.ok) {
    throw new Error(`Could not load the Kick channel (${response.status}).`);
  }

  const channel = (await response.json()) as Partial<KickChannelResponse> | null;
  if (
    !channel ||
    typeof channel !== 'object' ||
    typeof channel.id !== 'number' ||
    typeof channel.user_id !== 'number' ||
    typeof channel.slug !== 'string'
  ) {
    throw new Error('Kick returned an invalid channel response.');
  }

  return channel as KickChannelResponse;
}

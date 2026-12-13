export const GQL_URL = 'https://gql.twitch.tv/gql';
export const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const PAT_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';
const PAT_QUERY =
  'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature __typename } videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature __typename }}';

export type AccessToken = { token: string; signature: string };
export type GqlHeaders = Record<string, string>;

export type GqlTransport = (
  body: string,
  headers: GqlHeaders,
  signal?: AbortSignal | null,
) => Promise<{ status: number; body: string } | undefined>;

const CAPTURED_HEADERS = [
  'Client-Integrity',
  'X-Device-Id',
  'Authorization',
  'Client-Version',
  'Client-Session-Id',
] as const;

const HEADER_ALIASES: Record<string, string[]> = {
  'X-Device-Id': ['Device-ID'],
};

const DEVICE_ID_HEADERS = ['X-Device-Id', 'Device-ID'];
const VOD_PATH = /^\/(?:videos\/\d+|[^/]+\/v\/\d+)/i;

export function isEdgeAdsHost(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === 'edge.ads.twitch.tv' || lower.endsWith('.edge.ads.twitch.tv');
}

export function isCsaiOrVodAdUrl(raw: string, pathname = ''): boolean {
  if (!URL.canParse(raw, 'https://www.twitch.tv/')) return false;
  const host = new URL(raw, 'https://www.twitch.tv/').hostname.toLowerCase();
  if (isEdgeAdsHost(host)) return true;
  if (
    VOD_PATH.test(pathname) &&
    (host === 'amazon-adsystem.com' || host.endsWith('.amazon-adsystem.com'))
  ) {
    return true;
  }
  return false;
}

export function extractGqlHeaders(input: RequestInfo | URL, init?: RequestInit): GqlHeaders {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  }
  const found: GqlHeaders = {};
  for (const name of CAPTURED_HEADERS) {
    const candidates = [name, ...(HEADER_ALIASES[name] ?? [])];
    const value = candidates.map((alias) => headers.get(alias)).find((v) => v);
    if (value) found[name] = value;
  }
  return found;
}

// Rewrites the page's live PlaybackAccessToken GQL call to playerType="embed" without
// device-id headers (preserving Authorization when logged in). Proven in Dec 2026 testing
// to prevent pre-rolls on channel loads without breaking playback or chat.
export function rewritePageTokenRequest(
  body: string,
  isWhitelisted: (channel: string) => boolean,
): { body: string; stripDeviceId: boolean } | undefined {
  if (!body.includes('PlaybackAccessToken')) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return;
  }
  const ops = Array.isArray(parsed) ? parsed : [parsed];
  let changed = false;
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const entry = op as { operationName?: unknown; variables?: Record<string, unknown> };
    const name = String(entry.operationName ?? '');
    if (!name.startsWith('PlaybackAccessToken') || !entry.variables) continue;
    const vars = entry.variables;
    if (vars.isLive !== true || vars.isVod === true) continue;
    const login = typeof vars.login === 'string' ? vars.login.toLowerCase() : '';
    if (!login || isWhitelisted(login)) continue;
    const current = typeof vars.playerType === 'string' ? vars.playerType : '';
    if (!current || current === 'picture-by-picture') continue;
    if (current !== 'embed') {
      vars.playerType = 'embed';
      changed = true;
    } else {
      changed = true;
    }
  }
  if (!changed) return;
  return { body: JSON.stringify(parsed), stripDeviceId: true };
}

export function headersWithoutDeviceId(input: RequestInfo | URL, init?: RequestInit): Headers {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  }
  for (const name of DEVICE_ID_HEADERS) headers.delete(name);
  return headers;
}

export function buildUsherUrl(channel: string, access: AccessToken, original?: string): string {
  const replacements: Record<string, string> = {
    token: encodeURIComponent(access.token),
    sig: encodeURIComponent(access.signature),
    p: String(Math.floor(Math.random() * 1e7)),
    play_session_id: crypto.randomUUID().replaceAll('-', ''),
  };
  if (original && URL.canParse(original)) {
    const parsed = new URL(original);
    const path = parsed.pathname.startsWith('/api/v2/')
      ? '/api/v2/channel/hls/'
      : '/api/channel/hls/';
    const seen = new Set<string>();
    const params: string[] = [];
    for (const pair of parsed.search.slice(1).split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const key = decodeURIComponent(eq >= 0 ? pair.slice(0, eq) : pair);
      if (key === 'parent_domains') continue;
      if (key in replacements) {
        seen.add(key);
        params.push(`${key}=${replacements[key]}`);
      } else {
        params.push(pair);
      }
    }
    for (const key of Object.keys(replacements)) {
      if (!seen.has(key)) params.push(`${key}=${replacements[key]}`);
    }
    return `https://usher.ttvnw.net${path}${encodeURIComponent(channel)}.m3u8?${params.join('&')}`;
  }
  return (
    `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(channel)}.m3u8?` +
    `allow_source=true&fast_bread=true&p=${replacements.p}` +
    `&play_session_id=${replacements.play_session_id}` +
    `&player_backend=mediaplayer&playlist_include_framerate=true` +
    `&reassignments_supported=false&sig=${replacements.sig}` +
    `&supported_codecs=avc1&token=${replacements.token}`
  );
}

export function buildVodUsherUrl(vodId: string, access: AccessToken, original?: string): string {
  let codecs = 'avc1';
  if (original && URL.canParse(original)) {
    codecs = new URL(original).searchParams.get('supported_codecs') || codecs;
  }
  return (
    `https://usher.ttvnw.net/vod/${encodeURIComponent(vodId)}.m3u8?` +
    `allow_source=true&allow_audio_only=true&p=${Math.floor(Math.random() * 1e7)}` +
    `&platform=web&player_backend=mediaplayer&playlist_include_framerate=true` +
    `&supported_codecs=${encodeURIComponent(codecs)}` +
    `&sig=${encodeURIComponent(access.signature)}&token=${encodeURIComponent(access.token)}`
  );
}

async function postGql(
  request: typeof fetch,
  payload: object,
  captured: GqlHeaders,
  options: { anonymous?: boolean; transport?: GqlTransport; signal?: AbortSignal | null },
): Promise<unknown> {
  const headers: GqlHeaders = {
    'Client-ID': CLIENT_ID,
    'Content-Type': 'text/plain; charset=UTF-8',
  };
  for (const [k, v] of Object.entries(captured)) {
    if (!v) continue;
    if (
      options.anonymous &&
      (k.toLowerCase() === 'authorization' || k.toLowerCase().includes('device-id'))
    ) {
      continue;
    }
    headers[k] = v;
  }
  const body = JSON.stringify(payload);
  if (options.transport) {
    const relayed = await options.transport(body, headers, options.signal);
    if (!relayed || relayed.status !== 200) return;
    try {
      return JSON.parse(relayed.body);
    } catch {
      return;
    }
  }
  const response = await request(GQL_URL, {
    method: 'POST',
    headers,
    body,
    credentials: 'omit',
    cache: 'no-store',
    signal: options.signal ?? undefined,
  });
  if (!response.ok) return;
  return response.json().catch(() => undefined);
}

function readToken(answer: unknown): AccessToken | undefined {
  if (!answer || typeof answer !== 'object') return;
  const root = answer as Record<string, unknown>;
  const data = (root.data && typeof root.data === 'object' ? root.data : root) as Record<
    string,
    unknown
  >;
  const access = (data.streamPlaybackAccessToken ?? data.videoPlaybackAccessToken) as
    { value?: unknown; signature?: unknown } | undefined;
  if (typeof access?.value === 'string' && typeof access?.signature === 'string') {
    return { token: access.value, signature: access.signature };
  }
}

export async function fetchAccessToken(
  request: typeof fetch,
  channel: string,
  params: { playerType: string; platform: string; anonymous?: boolean },
  captured: GqlHeaders,
  options: { transport?: GqlTransport; signal?: AbortSignal | null } = {},
): Promise<AccessToken | undefined> {
  const variables = {
    isLive: true,
    login: channel,
    isVod: false,
    vodID: '',
    playerType: params.playerType,
    platform: params.platform,
  };
  const persisted = readToken(
    await postGql(
      request,
      {
        operationName: 'PlaybackAccessToken',
        variables,
        extensions: { persistedQuery: { version: 1, sha256Hash: PAT_HASH } },
      },
      captured,
      { anonymous: params.anonymous, transport: options.transport, signal: options.signal },
    ),
  );
  if (persisted) return persisted;
  return readToken(
    await postGql(
      request,
      {
        operationName: 'PlaybackAccessToken_Template',
        query: PAT_QUERY,
        variables,
      },
      captured,
      { anonymous: params.anonymous, transport: options.transport, signal: options.signal },
    ),
  );
}

export async function fetchLiveArchiveId(
  request: typeof fetch,
  channel: string,
  captured: GqlHeaders,
  options: { transport?: GqlTransport; signal?: AbortSignal | null } = {},
): Promise<string | undefined> {
  const query = `query { user(login: ${JSON.stringify(channel)}) { videos(first: 1, type: ARCHIVE, sort: TIME) { edges { node { id status } } } } }`;
  const answer = (await postGql(request, { query }, captured, {
    transport: options.transport,
    signal: options.signal,
  })) as {
    data?: { user?: { videos?: { edges?: Array<{ node?: { id?: string; status?: string } }> } } };
  };
  const node = answer?.data?.user?.videos?.edges?.[0]?.node;
  if (node?.status === 'RECORDING' && node.id) return String(node.id);
}

export async function fetchVodAccessToken(
  request: typeof fetch,
  vodId: string,
  captured: GqlHeaders,
  options: { transport?: GqlTransport; signal?: AbortSignal | null } = {},
): Promise<AccessToken | undefined> {
  const variables = {
    isLive: false,
    login: '',
    isVod: true,
    vodID: vodId,
    playerType: 'site',
    platform: 'web',
  };
  const persisted = readToken(
    await postGql(
      request,
      {
        operationName: 'PlaybackAccessToken',
        variables,
        extensions: { persistedQuery: { version: 1, sha256Hash: PAT_HASH } },
      },
      captured,
      options,
    ),
  );
  if (persisted) return persisted;
  return readToken(
    await postGql(
      request,
      {
        operationName: 'PlaybackAccessToken_Template',
        query: PAT_QUERY,
        variables,
      },
      captured,
      options,
    ),
  );
}

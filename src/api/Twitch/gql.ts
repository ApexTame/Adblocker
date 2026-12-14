import { isTrustedAvatarUrl } from '../../platforms/Twitch/channel.ts';

export const GQL_URL = 'https://gql.twitch.tv/gql';
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

const PAT_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';

const PAT_QUERY = `
  query PlaybackAccessToken_Template(
    $login: String!
    $isLive: Boolean!
    $vodID: ID!
    $isVod: Boolean!
    $playerType: String!
    $platform: String!
  ) {
    streamPlaybackAccessToken(
      channelName: $login
      params: { platform: $platform, playerBackend: "mediaplayer", playerType: $playerType }
    ) @include(if: $isLive) {
      value
      signature
      __typename
    }
    videoPlaybackAccessToken(
      id: $vodID
      params: { platform: $platform, playerBackend: "mediaplayer", playerType: $playerType }
    ) @include(if: $isVod) {
      value
      signature
      __typename
    }
  }
`
  .replace(/\s+/g, ' ')
  .trim();

export interface AccessToken {
  token: string;
  signature: string;
}

export type GqlHeaders = Record<string, string>;

export type GqlTransport = (
  body: string,
  headers: GqlHeaders,
  signal?: AbortSignal | null,
) => Promise<{ status: number; body: string } | undefined>;

interface GqlCallOptions {
  anonymous?: boolean | undefined;
  transport?: GqlTransport | undefined;
  signal?: AbortSignal | null | undefined;
}

const CAPTURED_HEADERS = [
  'Client-Integrity',
  'X-Device-Id',
  'Authorization',
  'Client-Version',
  'Client-Session-Id',
] as const;

const HEADER_ALIASES: Record<string, readonly string[]> = {
  'X-Device-Id': ['Device-ID'],
};

const DEVICE_ID_HEADERS = ['X-Device-Id', 'Device-ID', 'Client-Session-Id'] as const;
const VOD_PATH = /^\/(?:videos\/\d+|[^/]+\/v\/\d+)/i;

function mergeRequestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);

  if (init?.headers) {
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  }

  return headers;
}

function randomCacheBuster(): string {
  return String(Math.floor(Math.random() * 1e7));
}

function isEdgeAdsHost(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === 'edge.ads.twitch.tv' || lower.endsWith('.edge.ads.twitch.tv');
}

export function isCsaiOrVodAdUrl(raw: string, pathname = ''): boolean {
  if (!URL.canParse(raw, 'https://www.twitch.tv/')) return false;

  const host = new URL(raw, 'https://www.twitch.tv/').hostname.toLowerCase();
  if (isEdgeAdsHost(host)) return true;

  const isAmazonAdHost = host === 'amazon-adsystem.com' || host.endsWith('.amazon-adsystem.com');
  return VOD_PATH.test(pathname) && isAmazonAdHost;
}

export function extractGqlHeaders(input: RequestInfo | URL, init?: RequestInit): GqlHeaders {
  const headers = mergeRequestHeaders(input, init);
  const found: GqlHeaders = {};

  for (const name of CAPTURED_HEADERS) {
    const candidates = [name, ...(HEADER_ALIASES[name] ?? [])];
    const value = candidates.map((alias) => headers.get(alias)).find(Boolean);
    if (value) found[name] = value;
  }

  return found;
}

export function headersWithoutDeviceId(input: RequestInfo | URL, init?: RequestInit): Headers {
  const headers = mergeRequestHeaders(input, init);

  for (const name of DEVICE_ID_HEADERS) {
    headers.delete(name);
  }

  return headers;
}

function rewriteTokenOperation(
  op: unknown,
  isWhitelisted: (channel: string) => boolean,
): string | undefined {
  if (!op || typeof op !== 'object') return;

  const entry = op as { operationName?: unknown; variables?: Record<string, unknown> };
  const operationName = String(entry.operationName ?? '');
  const vars = entry.variables;

  if (!operationName.startsWith('PlaybackAccessToken') || !vars) return;
  if (vars.isLive !== true || vars.isVod === true) return;

  const login = typeof vars.login === 'string' ? vars.login.toLowerCase() : '';
  if (!login || isWhitelisted(login)) return;

  const playerType = typeof vars.playerType === 'string' ? vars.playerType : '';
  if (!playerType || playerType === 'picture-by-picture') return;

  if (playerType !== 'embed') {
    vars.playerType = 'embed';
  }

  return login;
}

// Rewrites the page's live PlaybackAccessToken GQL call to playerType="embed" without
// device-id headers (preserving Authorization when logged in) to prevent pre-rolls.
export function rewritePageTokenRequest(
  body: string,
  isWhitelisted: (channel: string) => boolean,
): { body: string; stripDeviceId: boolean; channels: string[] } | undefined {
  if (!body.includes('PlaybackAccessToken')) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return;
  }

  const operations = Array.isArray(parsed) ? parsed : [parsed];
  const channels: string[] = [];

  for (const op of operations) {
    const channel = rewriteTokenOperation(op, isWhitelisted);
    if (channel) channels.push(channel);
  }

  if (!channels.length) return;
  return { body: JSON.stringify(parsed), stripDeviceId: true, channels };
}

export function buildUsherUrl(channel: string, access: AccessToken, original?: string): string {
  const encodedChannel = encodeURIComponent(channel);
  const replacements: Record<string, string> = {
    token: encodeURIComponent(access.token),
    sig: encodeURIComponent(access.signature),
    p: randomCacheBuster(),
    play_session_id: crypto.randomUUID().replaceAll('-', ''),
  };

  if (original && URL.canParse(original)) {
    const parsed = new URL(original);
    const basePath = parsed.pathname.startsWith('/api/v2/')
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

    for (const [key, value] of Object.entries(replacements)) {
      if (!seen.has(key)) {
        params.push(`${key}=${value}`);
      }
    }

    return `https://usher.ttvnw.net${basePath}${encodedChannel}.m3u8?${params.join('&')}`;
  }

  const fallbackParams = [
    'allow_source=true',
    'fast_bread=true',
    `p=${replacements.p}`,
    `play_session_id=${replacements.play_session_id}`,
    'player_backend=mediaplayer',
    'playlist_include_framerate=true',
    'reassignments_supported=false',
    `sig=${replacements.sig}`,
    'supported_codecs=avc1',
    `token=${replacements.token}`,
  ];

  return `https://usher.ttvnw.net/api/channel/hls/${encodedChannel}.m3u8?${fallbackParams.join('&')}`;
}

export function buildVodUsherUrl(vodId: string, access: AccessToken, original?: string): string {
  let codecs = 'avc1';

  if (original && URL.canParse(original)) {
    codecs = new URL(original).searchParams.get('supported_codecs') || codecs;
  }

  const params = [
    'allow_source=true',
    'allow_audio_only=true',
    `p=${randomCacheBuster()}`,
    'platform=web',
    'player_backend=mediaplayer',
    'playlist_include_framerate=true',
    `supported_codecs=${encodeURIComponent(codecs)}`,
    `sig=${encodeURIComponent(access.signature)}`,
    `token=${encodeURIComponent(access.token)}`,
  ];

  return `https://usher.ttvnw.net/vod/${encodeURIComponent(vodId)}.m3u8?${params.join('&')}`;
}

function buildGqlHeaders(captured: GqlHeaders, anonymous?: boolean): GqlHeaders {
  const headers: GqlHeaders = {
    'Client-ID': CLIENT_ID,
    'Content-Type': 'text/plain; charset=UTF-8',
  };

  for (const [key, value] of Object.entries(captured)) {
    if (!value) continue;

    const lower = key.toLowerCase();
    if (
      anonymous &&
      (lower === 'authorization' || lower.includes('device-id') || lower === 'client-session-id')
    ) {
      continue;
    }

    headers[key] = value;
  }

  return headers;
}

async function postGql(
  request: typeof fetch,
  payload: object,
  captured: GqlHeaders,
  options: GqlCallOptions,
): Promise<unknown> {
  const headers = buildGqlHeaders(captured, options.anonymous);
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
    signal: options.signal ?? null,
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

async function fetchPlaybackToken(
  request: typeof fetch,
  variables: Record<string, string | boolean>,
  captured: GqlHeaders,
  options: GqlCallOptions,
): Promise<AccessToken | undefined> {
  const persistedPayload = {
    operationName: 'PlaybackAccessToken',
    variables,
    extensions: { persistedQuery: { version: 1, sha256Hash: PAT_HASH } },
  };

  const persisted = readToken(await postGql(request, persistedPayload, captured, options));
  if (persisted) return persisted;

  const templatePayload = {
    operationName: 'PlaybackAccessToken_Template',
    query: PAT_QUERY,
    variables,
  };

  return readToken(await postGql(request, templatePayload, captured, options));
}

export async function fetchAccessToken(
  request: typeof fetch,
  channel: string,
  params: { playerType: string; platform: string; anonymous?: boolean },
  captured: GqlHeaders,
  options: { transport?: GqlTransport | undefined; signal?: AbortSignal | null | undefined } = {},
): Promise<AccessToken | undefined> {
  return fetchPlaybackToken(
    request,
    {
      isLive: true,
      login: channel,
      isVod: false,
      vodID: '',
      playerType: params.playerType,
      platform: params.platform,
    },
    captured,
    { ...options, anonymous: params.anonymous },
  );
}

export async function fetchVodAccessToken(
  request: typeof fetch,
  vodId: string,
  captured: GqlHeaders,
  options: { transport?: GqlTransport | undefined; signal?: AbortSignal | null | undefined } = {},
): Promise<AccessToken | undefined> {
  return fetchPlaybackToken(
    request,
    {
      isLive: false,
      login: '',
      isVod: true,
      vodID: vodId,
      playerType: 'site',
      platform: 'web',
    },
    captured,
    options,
  );
}

interface ArchiveLookupResponse {
  data?: {
    user?: {
      stream?: {
        archiveVideo?: { id?: string; status?: string } | null;
      } | null;
      videos?: {
        edges?: Array<{ node?: { id?: string; status?: string } }>;
      };
    };
  };
}

export async function fetchLiveArchiveId(
  request: typeof fetch,
  channel: string,
  captured: GqlHeaders,
  options: { transport?: GqlTransport | undefined; signal?: AbortSignal | null | undefined } = {},
): Promise<string | undefined> {
  const query = `
    query {
      user(login: ${JSON.stringify(channel)}) {
        stream { archiveVideo { id status } }
        videos(first: 1, type: ARCHIVE, sort: TIME) {
          edges { node { id status } }
        }
      }
    }
  `
    .replace(/\s+/g, ' ')
    .trim();

  const answer = (await postGql(request, { query }, captured, options)) as ArchiveLookupResponse;
  const streamArchive = answer?.data?.user?.stream?.archiveVideo;
  if (streamArchive?.status === 'RECORDING' && streamArchive.id) {
    return String(streamArchive.id);
  }

  const node = answer?.data?.user?.videos?.edges?.[0]?.node;
  if (node?.status === 'RECORDING' && node.id) {
    return String(node.id);
  }
}

export interface TwitchChannelProfile {
  avatar?: string;
  displayName?: string;
}

interface ChannelProfileLookupResponse {
  data?: {
    user?: {
      displayName?: unknown;
      profileImageURL?: unknown;
    } | null;
  };
}

export async function fetchTwitchChannelProfile(
  request: typeof fetch,
  channel: string,
  signal?: AbortSignal,
): Promise<TwitchChannelProfile | undefined> {
  const login = channel.trim().toLowerCase();
  if (!CHANNEL_LOGIN.test(login)) return undefined;

  const query = `query { user(login: ${JSON.stringify(login)}) { displayName profileImageURL(width: 70) } }`;
  const answer = (await postGql(request, { query }, {}, { anonymous: true, signal })) as
    ChannelProfileLookupResponse | undefined;
  const user = answer?.data?.user;
  if (!user || typeof user !== 'object') return undefined;

  const avatar =
    typeof user.profileImageURL === 'string' && isTrustedAvatarUrl(user.profileImageURL)
      ? user.profileImageURL
      : undefined;
  const rawName = typeof user.displayName === 'string' ? user.displayName.trim() : '';
  const displayName = rawName.length > 0 && rawName.length <= 50 ? rawName : undefined;

  if (!avatar && !displayName) return undefined;
  return {
    ...(avatar ? { avatar } : {}),
    ...(displayName ? { displayName } : {}),
  };
}

export interface GqlChannelInfo {
  channel: string;
  avatar?: string;
  displayName?: string;
  subscribed?: boolean;
}

const CHANNEL_LOGIN = /^\w{1,25}$/;

function mergeChannelInfo(
  map: Map<string, GqlChannelInfo>,
  channel: string,
  patch: Partial<Omit<GqlChannelInfo, 'channel'>>,
): void {
  const existing = map.get(channel) ?? { channel };
  if (patch.avatar && !existing.avatar) existing.avatar = patch.avatar;
  if (patch.displayName && !existing.displayName) existing.displayName = patch.displayName;
  if (patch.subscribed === true) {
    existing.subscribed = true;
  } else if (patch.subscribed === false && existing.subscribed === undefined) {
    existing.subscribed = false;
  }
  map.set(channel, existing);
}

function inspectTokenPayload(raw: unknown, out: Map<string, GqlChannelInfo>): void {
  if (typeof raw !== 'string' || !raw) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== 'object') return;
  const token = parsed as { channel?: unknown; hide_ads?: unknown };
  if (typeof token.channel !== 'string' || !CHANNEL_LOGIN.test(token.channel)) return;
  if (typeof token.hide_ads === 'boolean') {
    mergeChannelInfo(out, token.channel.toLowerCase(), { subscribed: token.hide_ads });
  }
}

function walkGqlNode(node: unknown, out: Map<string, GqlChannelInfo>, depth: number): void {
  if (depth > 6 || !node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkGqlNode(item, out, depth + 1);
    return;
  }

  const record = node as Record<string, unknown>;

  if (record.streamPlaybackAccessToken && typeof record.streamPlaybackAccessToken === 'object') {
    const pat = record.streamPlaybackAccessToken as { value?: unknown };
    inspectTokenPayload(pat.value, out);
  }

  if (typeof record.login === 'string' && CHANNEL_LOGIN.test(record.login)) {
    const channel = record.login.toLowerCase();
    const patch: Partial<Omit<GqlChannelInfo, 'channel'>> = {};

    if (typeof record.profileImageURL === 'string' && isTrustedAvatarUrl(record.profileImageURL)) {
      patch.avatar = record.profileImageURL;
    }
    if (typeof record.displayName === 'string') {
      const trimmed = record.displayName.trim();
      if (trimmed.length > 0 && trimmed.length <= 50) {
        patch.displayName = trimmed;
      }
    }
    if (record.self && typeof record.self === 'object' && 'subscriptionBenefit' in record.self) {
      const benefit = (record.self as { subscriptionBenefit?: unknown }).subscriptionBenefit;
      patch.subscribed = Boolean(benefit && typeof benefit === 'object');
    }

    if (
      patch.avatar !== undefined ||
      patch.displayName !== undefined ||
      patch.subscribed !== undefined
    ) {
      mergeChannelInfo(out, channel, patch);
    }
  }

  for (const key of [
    'data',
    'user',
    'channel',
    'channelOwner',
    'broadcaster',
    'owner',
    'video',
    'stream',
  ]) {
    if (key in record) {
      walkGqlNode(record[key], out, depth + 1);
    }
  }
}

export function inspectGqlResponse(payload: unknown): GqlChannelInfo[] {
  const found = new Map<string, GqlChannelInfo>();
  walkGqlNode(payload, found, 0);
  return [...found.values()];
}

export type PlatformId = 'twitch' | 'kick' | 'peacock';

export interface PlatformInfo {
  id: PlatformId;
  name: string;
}

export const PLATFORMS: readonly PlatformInfo[] = [
  { id: 'twitch', name: 'Twitch' },
  { id: 'kick', name: 'Kick' },
  { id: 'peacock', name: 'Peacock' },
];

export function getPlatformInfo(id: PlatformId): PlatformInfo {
  return PLATFORMS.find((platform) => platform.id === id) ?? PLATFORMS[0]!;
}

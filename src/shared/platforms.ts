export type PlatformId = 'twitch' | 'kick' | 'peacock';

export interface PlatformInfo {
  id: PlatformId;
  name: string;
  supported: boolean;
}

export const PLATFORMS: readonly PlatformInfo[] = [
  { id: 'twitch', name: 'Twitch', supported: true },
  { id: 'kick', name: 'Kick', supported: true },
  { id: 'peacock', name: 'Peacock', supported: true },
];

export function getPlatformInfo(id: PlatformId): PlatformInfo {
  return PLATFORMS.find((platform) => platform.id === id) ?? PLATFORMS[0]!;
}

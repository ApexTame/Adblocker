export type PlatformId = 'twitch' | 'kick' | 'peacock';

export interface PlatformInfo {
  id: PlatformId;
  name: string;
  supported: boolean;
}

export const PLATFORMS: readonly PlatformInfo[] = [
  { id: 'twitch', name: 'Twitch', supported: true },
  { id: 'kick', name: 'Kick', supported: false },
  { id: 'peacock', name: 'Peacock', supported: false },
];

export function getPlatformInfo(id: PlatformId): PlatformInfo {
  return PLATFORMS.find((platform) => platform.id === id) ?? PLATFORMS[0]!;
}

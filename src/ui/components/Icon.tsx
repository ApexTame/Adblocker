import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Layers,
  Radio,
  RotateCw,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Tv,
  Volume2,
} from 'lucide-react';

const icons = {
  stream: Tv,
  display: Layers,
  preview: Eye,
  previewOff: EyeOff,
  allow: ShieldOff,
  protect: ShieldCheck,
  copy: Copy,
  check: Check,
  reload: RotateCw,
  shield: ShieldCheck,
  channel: Radio,
  spark: Sparkles,
  volume: Volume2,
} as const;

export type IconName = keyof typeof icons;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const Glyph = icons[name];
  return <Glyph aria-hidden="true" size={size} strokeWidth={1.85} />;
}

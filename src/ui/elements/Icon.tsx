import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleStop,
  Copy,
  Eye,
  EyeOff,
  Film,
  Layers,
  RotateCw,
  ShieldCheck,
  ShieldOff,
  Tv,
  Volume2,
} from 'lucide-react';

const icons = {
  stream: Tv,
  vod: Film,
  endStream: CircleStop,
  display: Layers,
  preview: Eye,
  previewOff: EyeOff,
  allow: ShieldOff,
  protect: ShieldCheck,
  copy: Copy,
  check: Check,
  reload: RotateCw,
  shield: ShieldCheck,
  volume: Volume2,
  back: ChevronLeft,
  chevronRight: ChevronRight,
} as const;

type IconName = keyof typeof icons;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const Glyph = icons[name];
  return <Glyph aria-hidden="true" size={size} strokeWidth={1.85} />;
}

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
  ScrollText,
  ShieldCheck,
  ShieldOff,
  Tv,
  Volume2,
} from 'lucide-react';

function GitHubMark({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.07.78 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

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
  changelog: ScrollText,
} as const;

type IconName = keyof typeof icons | 'github';

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  if (name === 'github') return <GitHubMark size={size} />;
  const Glyph = icons[name];
  return <Glyph aria-hidden="true" size={size} strokeWidth={1.85} />;
}

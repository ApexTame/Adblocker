interface BrandMarkProps {
  size?: 'sm' | 'lg';
}

export function BrandMark({ size = 'sm' }: BrandMarkProps) {
  const px = size === 'lg' ? 44 : 22;
  const src = size === 'lg' ? 'icons/96.png' : 'icons/48.png';
  return (
    <span className="ta-brand-mark" data-size={size}>
      <img src={src} alt="" width={px} height={px} />
    </span>
  );
}

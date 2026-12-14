interface DividerProps {
  label: string;
}

export function Divider({ label }: DividerProps) {
  return (
    <div className="ta-divider" role="separator" aria-label={label}>
      <span className="ta-divider-line" aria-hidden="true" />
      <span className="ta-divider-label">{label}</span>
      <span className="ta-divider-line" aria-hidden="true" />
    </div>
  );
}

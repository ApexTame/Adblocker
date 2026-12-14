interface SwitchProps {
  id: string;
  checked: boolean;
  disabled?: boolean | undefined;
  label?: string | undefined;
  onChange: (checked: boolean) => void;
}

export function Switch({ id, checked, disabled, label, onChange }: SwitchProps) {
  return (
    <input
      className="ta-switch"
      id={id}
      type="checkbox"
      role="switch"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.checked)}
    />
  );
}

import type { ReactNode } from 'react';

interface SettingRowProps {
  icon: ReactNode;
  title: string;
  description: string;
  children: ReactNode;
}

export function SettingRow({ icon, title, description, children }: SettingRowProps) {
  return (
    <label className="ta-row">
      <span className="ta-row-icon">{icon}</span>
      <span className="ta-row-copy">
        <span className="ta-row-title">{title}</span>
        <span className="ta-row-desc">{description}</span>
      </span>
      {children}
    </label>
  );
}

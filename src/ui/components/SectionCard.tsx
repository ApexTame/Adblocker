import type { ReactNode } from 'react';

interface SectionCardProps {
  label: string;
  heading?: string;
  children: ReactNode;
}

export function SectionCard({ label, heading, children }: SectionCardProps) {
  return (
    <section className="ta-section" aria-label={label}>
      {heading && <div className="ta-section-heading">{heading}</div>}
      <div className="ta-card">{children}</div>
    </section>
  );
}

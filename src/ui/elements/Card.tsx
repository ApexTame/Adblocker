import type { ReactNode } from 'react';

interface CardProps {
  label: string;
  heading?: string;
  children: ReactNode;
}

export function Card({ label, heading, children }: CardProps) {
  return (
    <section className="ta-section" aria-label={label}>
      {heading && <div className="ta-section-heading">{heading}</div>}
      <div className="ta-card">{children}</div>
    </section>
  );
}

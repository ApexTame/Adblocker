import type { ButtonHTMLAttributes } from 'react';

type ButtonVariant = 'row' | 'row-accent' | 'primary' | 'ghost' | 'icon';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
}

export function Button({ variant = 'row', className, type = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={className ? `ta-btn ${className}` : 'ta-btn'}
      data-variant={variant}
      {...props}
    />
  );
}

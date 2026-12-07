export interface BrainLogoProps {
  size?: number;
  variant?: 'mark' | 'lockup';
  className?: string;
}

export function BrainLogo({ size = 24, variant = 'mark', className }: BrainLogoProps) {
  const mark = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={
        variant === 'mark'
          ? className
            ? `brain-logo-svg ${className}`
            : 'brain-logo-svg'
          : 'brain-logo-svg'
      }
      aria-hidden={variant === 'lockup' ? true : undefined}
      role={variant === 'mark' ? 'img' : undefined}
      aria-label={variant === 'mark' ? 'Living Brain' : undefined}
    >
      {/* Architectural rounded-square frame */}
      <rect
        x="1.5"
        y="1.5"
        width="29"
        height="29"
        rx="7.5"
        fill="var(--surface)"
        stroke="var(--border-strong)"
        strokeWidth="1.5"
      />
      {/* Upper synaptic chords linking lateral nodes to crown node */}
      <path
        d="M10.1 14.9L14.1 10.7M21.9 14.9L17.9 10.7"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeOpacity="0.3"
      />
      {/* Central trunk, root anchor & symmetric knowledge branches */}
      <path
        d="M16 11.7V24.6M13 24.6H19M16 21.2C16 18.7 13.7 17.2 10.7 16.8M16 21.2C16 18.7 18.3 17.2 21.3 16.8"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Lateral knowledge nodes */}
      <circle
        cx="8.6"
        cy="16.6"
        r="2.1"
        fill="var(--surface)"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <circle
        cx="23.4"
        cy="16.6"
        r="2.1"
        fill="var(--surface)"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      {/* Luminous crown knowledge node */}
      <circle cx="16" cy="8.9" r="2.8" fill="var(--accent)" />
    </svg>
  );

  if (variant === 'mark') {
    return mark;
  }

  return (
    <span className={className ? `brain-logo-lockup ${className}` : 'brain-logo-lockup'}>
      {mark}
      <span className="brain-logo-wordmark">Living Brain</span>
    </span>
  );
}

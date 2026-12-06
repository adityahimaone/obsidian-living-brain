import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

const base = (size: number, className?: string): React.SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.65,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  className,
  'aria-hidden': true,
});

export const IconSearch = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

export const IconSidebar = ({ size = 16, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
  </svg>
);

export const IconSun = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
  </svg>
);

export const IconMoon = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  </svg>
);

export const IconChevronRight = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);

export const IconChevronDown = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);

export const IconTree = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <circle cx="5" cy="12" r="2.2" />
    <circle cx="18" cy="6" r="2.2" />
    <circle cx="18" cy="18" r="2.2" />
    <path d="M7.2 12H12V6h3.8M12 12v6h3.8" />
  </svg>
);

export const IconGraph = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <circle cx="6" cy="6" r="2.2" />
    <circle cx="18" cy="7" r="2.2" />
    <circle cx="12" cy="18" r="2.2" />
    <path d="M8.1 6.4 15.8 6.9M7.2 7.9 10.9 16.1M16.9 8.9 13.1 16.1" />
  </svg>
);

export const IconCanvas = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="3" y="4" width="7" height="6" rx="1" />
    <rect x="14" y="4" width="7" height="6" rx="1" />
    <rect x="8.5" y="14" width="7" height="6" rx="1" />
    <path d="M10 7h4M6.5 10v2.5h5.5V14M17.5 10v2.5H12" />
  </svg>
);

export const IconFile = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </svg>
);

export const IconEdit = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

export const IconSpark = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" />
  </svg>
);

export const IconLock = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

export const IconGlobe = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14.5 14.5 0 0 1 0 18M12 3a14.5 14.5 0 0 0 0 18" />
  </svg>
);

export const IconBot = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="4" y="8" width="16" height="11" rx="2" />
    <path d="M12 4v4M9 13h.01M15 13h.01M9 16h6" />
  </svg>
);

export const IconAlert = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M12 3 2.5 19.5h19L12 3z" />
    <path d="M12 9v4.5M12 16.8h.01" />
  </svg>
);

export const IconCheck = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);

export const IconX = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

export const IconGit = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <circle cx="6" cy="6" r="2.2" />
    <circle cx="18" cy="18" r="2.2" />
    <circle cx="6" cy="18" r="2.2" />
    <path d="M6 8.2v7.6M8.2 6H14a4 4 0 0 1 4 4v5.8" />
  </svg>
);

export const IconKey = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <circle cx="8" cy="15" r="4" />
    <path d="m10.85 12.15 8.65-8.65M17 6l2.5 2.5M14.5 8.5l2 2" />
  </svg>
);

export const IconPlus = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconHome = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1z" />
  </svg>
);

export const IconSave = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M5 3h11l3 3v15H5z" />
    <path d="M8 3v6h7V3M8 21v-7h8v7" />
  </svg>
);

export const IconMaximize = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </svg>
);

export const IconUndo = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </svg>
);

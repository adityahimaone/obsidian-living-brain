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

export const IconChevronUp = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="m6 15 6-6 6 6" />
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

export const IconFolder = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.17a1.5 1.5 0 0 1 1.06.44l1.33 1.33a1.5 1.5 0 0 0 1.06.44H19.5A1.5 1.5 0 0 1 21 8.71V17.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
  </svg>
);

export const IconFolderOpen = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M3 7a2 2 0 0 1 2-2h3.9a1.5 1.5 0 0 1 1.06.44l1.1 1.12a1.5 1.5 0 0 0 1.06.44H19a2 2 0 0 1 2 2v1H5.8a1.5 1.5 0 0 0-1.45 1.12L3 16.5z" />
    <path d="M4.35 11.12A1.5 1.5 0 0 1 5.8 10h14.45a1.2 1.2 0 0 1 1.16 1.52l-1.5 5.6A2 2 0 0 1 17.98 18.6H4.8a1.8 1.8 0 0 1-1.74-2.26z" />
  </svg>
);

export const IconInbox = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M4 13h4.5l1.5 2.5h4l1.5-2.5H20" />
    <path d="M5.45 5.11 3 13v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5l-2.45-7.89A2 2 0 0 0 16.64 4H7.36a2 2 0 0 0-1.91 1.11z" />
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

export const IconShield = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M12 3 5 6v5.5c0 4.5 3 8.1 7 9.5 4-1.4 7-5 7-9.5V6l-7-3Z" />
    <path d="m9.5 12 1.8 1.8 3.5-3.6" />
  </svg>
);

export const IconFingerprint = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4" />
    <path d="M14 13.12c0 2.38 0 6.38-1 8.88" />
    <path d="M17.29 21.02c.12-.6.43-2.3.5-3.02" />
    <path d="M2 12a10 10 0 0 1 18-6" />
    <path d="M2 16h.01" />
    <path d="M21.8 16c.2-2 .13-5.35 0-6" />
    <path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2" />
    <path d="M8.65 22c.21-.66.45-1.32.57-2" />
    <path d="M9 6.8a6 6 0 0 1 9 5.2v2" />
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

export const IconMinus = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M5 12h14" />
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

export const IconEye = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
    <circle cx="12" cy="12" r="2.6" />
  </svg>
);

export const IconEyeOff = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M9.9 4.24A10.1 10.1 0 0 1 12 4c6.5 0 10 8 10 8a17.7 17.7 0 0 1-3.1 4.2" />
    <path d="M6.6 6.6A17.7 17.7 0 0 0 2 12s3.5 8 10 8a9.8 9.8 0 0 0 5.4-1.6" />
    <path d="M3 3l18 18" />
  </svg>
);

export const IconLaptop = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="4" y="5" width="16" height="11" rx="1.5" />
    <path d="M2 19h20" />
  </svg>
);

export const IconMonitor = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="3" y="4" width="18" height="12" rx="1.5" />
    <path d="M8 20h8M12 16v4" />
  </svg>
);

export const IconSmartphone = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="6" y="2.5" width="12" height="19" rx="2.2" />
    <path d="M11 18h2" />
  </svg>
);

export const IconServer = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="3" y="4" width="18" height="6.5" rx="1.5" />
    <rect x="3" y="13.5" width="18" height="6.5" rx="1.5" />
    <path d="M7 7.25h.01M7 16.75h.01M11 7.25h6M11 16.75h6" />
  </svg>
);

export const IconRefresh = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M20 11a8 8 0 0 0-14.5-4.6L4 8" />
    <path d="M4 4v4h4" />
    <path d="M4 13a8 8 0 0 0 14.5 4.6L20 16" />
    <path d="M20 20v-4h-4" />
  </svg>
);

export const IconTrash = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M4 7h16" />
    <path d="M10 11v6M14 11v6" />
    <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
    <path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
  </svg>
);

export const IconLogOut = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <path d="M16 17l5-5-5-5M21 12H9" />
  </svg>
);

export const IconLoader = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className ? `spin ${className}` : 'spin')}>
    <path d="M12 3a9 9 0 1 0 9 9" />
  </svg>
);

export const IconStar = ({ size = 12, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="m12 3 2.7 5.5 6 .9-4.35 4.2 1 6-5.35-2.8-5.35 2.8 1-6L3.3 9.4l6-.9L12 3Z" />
  </svg>
);

export const IconDevices = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="2.5" y="5" width="12.5" height="9" rx="1.5" />
    <path d="M2 17h11" />
    <rect x="15.5" y="8.5" width="6" height="10.5" rx="1.2" />
    <path d="M18 16.5h1" />
  </svg>
);

export const IconColumns = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16M15 4v16" />
  </svg>
);

export const IconPanelChild = ({ size = 15, className }: IconProps) => (
  <svg {...base(size, className)}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M8.5 4v16M14 4v16" />
  </svg>
);

export const IconClock = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3.5 2" />
  </svg>
);

export const IconClean = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M12 3 5 6v5.5c0 4.5 3 8.1 7 9.5 4-1.4 7-5 7-9.5V6l-7-3Z" />
    <path d="M9 12.2 11 14l4.2-4.2" />
  </svg>
);

export const IconFolderMove = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.17a1.5 1.5 0 0 1 1.06.44l1.33 1.33a1.5 1.5 0 0 0 1.06.44H19.5A1.5 1.5 0 0 1 21 8.71V17.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    <path d="M9 13h6M12.5 10.5 15 13l-2.5 2.5" />
  </svg>
);

export const IconRename = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M4 20h16" />
    <path d="m14.5 4.5 3 3L8 17H5v-3L14.5 4.5Z" />
  </svg>
);

export const IconListChecks = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="m3.5 7 1.5 1.5 3-3" />
    <path d="M11 7h9.5" />
    <path d="m3.5 13 1.5 1.5 3-3" />
    <path d="M11 13h9.5" />
    <path d="M11 19h9.5" />
    <circle cx="5.5" cy="19" r="1.2" />
  </svg>
);

export const IconArrowLeft = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M19 12H5M11 6l-6 6 6 6" />
  </svg>
);

export const IconArrowRight = ({ size = 14, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

export const IconSort = ({ size = 13, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M4 6h16M4 12h11M4 18h6" />
  </svg>
);

export const IconExternal = ({ size = 13, className }: IconProps) => (
  <svg {...base(size, className)}>
    <path d="M14 4h6v6" />
    <path d="M10 14 20 4" />
    <path d="M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5" />
  </svg>
);

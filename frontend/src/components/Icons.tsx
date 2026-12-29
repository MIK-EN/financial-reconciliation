import type { ReactNode } from "react";

// Stroke icons drawn in the Phosphor style, inlined so the CSP stays 'self' only.
interface IconProps {
  size?: number;
  strokeWidth?: number;
}

function Svg({
  size = 20,
  strokeWidth = 1.75,
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const ArrowRight = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </Svg>
);

export const Check = (p: IconProps) => (
  <Svg strokeWidth={2} {...p}>
    <path d="M5 12l5 5 9-10" />
  </Svg>
);

export const WarningCircle = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v5M12 16h.01" />
  </Svg>
);

export const LockSimple = (p: IconProps) => (
  <Svg {...p}>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Svg>
);

export const PaperPlaneTilt = (p: IconProps) => (
  <Svg {...p}>
    <path d="M20.5 3.5 2.9 10.4a.6.6 0 0 0 0 1.1l7.1 2.5 2.5 7.1a.6.6 0 0 0 1.1 0L20.5 3.5Z" />
    <path d="M20.5 3.5 10 14" />
  </Svg>
);

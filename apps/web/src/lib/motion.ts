export const MOTION = {
  duration: {
    instant: 0.1,
    fast: 0.2,
    normal: 0.35,
    slow: 0.5,
    ceremonial: 0.8,
  },
  easing: {
    default: [0.25, 0.1, 0.25, 1],
    enter: [0.0, 0.0, 0.2, 1],
    exit: [0.4, 0.0, 1, 1],
    spring: [0.34, 1.56, 0.64, 1],
    gentle: [0.4, 0, 0.2, 1],
  },
  stagger: {
    fast: 0.04,
    normal: 0.06,
    slow: 0.1,
  },
  scale: {
    press: 0.97,
    hover: 1.01,
    appear: 0.96,
  },
  distance: {
    subtle: 6,
    normal: 12,
    far: 20,
  },
} as const;

export type MotionDuration = keyof typeof MOTION.duration;
export type MotionEasing = keyof typeof MOTION.easing;

export function getReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function motionDuration(key: MotionDuration): number {
  if (getReducedMotion()) return 0;
  return MOTION.duration[key];
}

export function motionEasing(key: MotionEasing): string {
  const vals = MOTION.easing[key];
  return `cubic-bezier(${vals.join(",")})`;
}

"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { MOTION, getReducedMotion } from "@/lib/motion";

interface FadeInProps {
  children: ReactNode;
  delay?: number;
  direction?: "up" | "down" | "left" | "right" | "none";
  distance?: number;
  duration?: number;
  className?: string;
  once?: boolean;
}

export function FadeIn({
  children,
  delay = 0,
  direction = "up",
  distance = MOTION.distance.normal,
  duration = MOTION.duration.normal,
  className = "",
  once = true,
}: FadeInProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const reduced = getReducedMotion();

  useEffect(() => {
    if (!ref.current) return;
    const el = ref.current;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          if (once) observer.unobserve(el);
        } else if (!once) {
          setVisible(false);
        }
      },
      { threshold: 0.1, rootMargin: "0px 0px -40px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [once]);

  const transforms: Record<string, string> = {
    up: `translateY(${distance}px)`,
    down: `translateY(-${distance}px)`,
    left: `translateX(${distance}px)`,
    right: `translateX(-${distance}px)`,
    none: "none",
  };

  if (reduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <div
      ref={ref}
      className={className}
      style={{
        opacity: visible ? 1 : 0,
        transform: visible ? "none" : transforms[direction],
        transition: `opacity ${duration}s ${MOTION.easing.gentle.join(",")} ${delay}s, transform ${duration}s ${MOTION.easing.gentle.join(",")} ${delay}s`,
      }}
    >
      {children}
    </div>
  );
}

interface CountUpProps {
  target: number;
  duration?: number;
  delay?: number;
  className?: string;
  suffix?: string;
}

export function CountUp({ target, duration = MOTION.duration.ceremonial, delay = 0, className = "", suffix = "" }: CountUpProps) {
  const [value, setValue] = useState(0);
  const ref = useRef<HTMLSpanElement>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!ref.current || started.current) return;
    const el = ref.current;
    let rafId: number | null = null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !started.current) {
          started.current = true;
          const reduced = getReducedMotion();
          if (reduced) {
            setValue(target);
            return;
          }
          const startTime = performance.now() + delay * 1000;
          const animate = (now: number) => {
            const elapsed = now - startTime;
            if (elapsed < 0) {
              requestAnimationFrame(animate);
              return;
            }
            const progress = Math.min(elapsed / (duration * 1000), 1);
            const eased = 1 - Math.pow(1 - progress, 3);
            setValue(Math.round(eased * target));
            if (progress < 1) rafId = requestAnimationFrame(animate);
          };
          rafId = requestAnimationFrame(animate);
          observer.unobserve(el);
        }
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [target, duration, delay]);

  return (
    <span ref={ref} className={className}>
      {value}{suffix}
    </span>
  );
}

interface StaggerProps {
  children: ReactNode;
  stagger?: number;
  className?: string;
}

export function Stagger({ children, stagger = MOTION.stagger.normal, className = "" }: StaggerProps) {
  return (
    <div className={className}>
      {Array.isArray(children)
        ? children.map((child, i) => (
            <FadeIn key={i} delay={i * stagger}>
              {child}
            </FadeIn>
          ))
        : children}
    </div>
  );
}

interface ScoreBarProps {
  value: number;
  max?: number;
  delay?: number;
  color?: string;
  className?: string;
}

export function ScoreBar({ value, max = 100, delay = 0, color, className = "" }: ScoreBarProps) {
  const [width, setWidth] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!ref.current || started.current) return;
    const el = ref.current;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !started.current) {
          started.current = true;
          const reduced = getReducedMotion();
          if (reduced) {
            setWidth((value / max) * 100);
            return;
          }
          timeoutId = setTimeout(() => setWidth((value / max) * 100), delay * 1000);
          observer.unobserve(el);
        }
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [value, max, delay]);

  return (
    <div ref={ref} className={`h-1.5 rounded-full bg-muted/30 overflow-hidden ${className}`}>
      <div
        className="h-full rounded-full transition-all ease-out"
        style={{
          width: `${width}%`,
          transitionDuration: `${MOTION.duration.slow}s`,
          transitionDelay: `${delay}s`,
          backgroundColor: color || "var(--primary)",
        }}
      />
    </div>
  );
}

interface GrowthLineProps {
  steps: { icon: ReactNode; label: string; active?: boolean }[];
  className?: string;
}

export function GrowthLine({ steps, className = "" }: GrowthLineProps) {
  const reduced = getReducedMotion();

  return (
    <div className={`flex items-center gap-0 ${className}`}>
      {steps.map((step, i) => (
        <div key={i} data-growth-step className="flex items-center">
          <div
            className={`flex flex-col items-center gap-1 transition-all ${MOTION.duration.normal}s ${MOTION.easing.gentle.join(",")}`}
            style={{
              opacity: step.active ? 1 : 0.35,
              transform: step.active ? "scale(1)" : "scale(0.9)",
            }}
          >
            <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs transition-all ${MOTION.duration.normal}s ${step.active ? "bg-primary/15 text-primary" : "bg-muted/30 text-muted-foreground"}`}>
              {step.icon}
            </div>
            <span className={`text-[10px] whitespace-nowrap ${step.active ? "text-primary font-medium" : "text-muted-foreground"}`}>
              {step.label}
            </span>
          </div>
          {i < steps.length - 1 && (
            <div className="relative h-px w-8 mx-1">
              <div className="absolute inset-0 bg-muted/30" />
              <div
                className="absolute inset-y-0 left-0 bg-primary/40 transition-all"
                style={{
                  width: step.active && steps[i + 1]?.active ? "100%" : step.active ? "50%" : "0%",
                  transitionDuration: reduced ? "0s" : `${MOTION.duration.slow}s`,
                }}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

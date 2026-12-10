"use client";

/**
 * Hover, press and loading feedback for the portal. The design system styles inline only (no
 * stylesheets, so no :hover), so these components track pointer state and swap inline styles,
 * with CSS transitions doing the animation. Motion is skipped for people who prefer reduced motion.
 *
 * <Button> is a drop-in for the one in @/ui/components, plus name/value (second submit buttons)
 * and `pending` (spinner).
 */
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { buttonStyle, type ButtonVariant } from "@/ui/components";
import { color, gradient, mix, radius, shadow } from "@/ui/theme";

const ease = "cubic-bezier(0.2, 0.7, 0.2, 1)";
const transition = [`transform 180ms ${ease}`, "box-shadow 200ms ease", "background-color 150ms ease", "background 150ms ease", "border-color 150ms ease", "color 150ms ease", "opacity 150ms ease", "filter 150ms ease"].join(", ");

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** Pointer state for one element. Touch gets press feedback but no sticky hover. */
function useInteract(disabled = false) {
  const [hover, setHover] = useState(false);
  const [press, setPress] = useState(false);
  useEffect(() => {
    if (disabled) {
      setHover(false);
      setPress(false);
    }
  }, [disabled]);
  const handlers = {
    onPointerEnter: (e: PointerEvent) => !disabled && e.pointerType === "mouse" && setHover(true),
    onPointerLeave: () => {
      setHover(false);
      setPress(false);
    },
    onPointerDown: () => !disabled && setPress(true),
    onPointerUp: () => setPress(false),
    onPointerCancel: () => setPress(false),
  };
  return { hover: hover && !disabled, press: press && !disabled, handlers };
}

/* ------------------------------ Button ------------------------------ */

/** Resting looks layered over the design system's button: the primary action wears the brand gradient. */
const restLook: Partial<Record<ButtonVariant, CSSProperties>> = {
  primary: { background: gradient.accent, borderColor: "transparent", boxShadow: `0 4px 14px ${mix(color.accent, 28)}, inset 0 1px 0 rgba(255, 255, 255, 0.18)` },
};

const hoverLook: Record<ButtonVariant, CSSProperties> = {
  primary: { background: gradient.accent, borderColor: "transparent", filter: "brightness(1.08) saturate(1.05)", boxShadow: `0 10px 24px ${mix(color.accent, 38)}, inset 0 1px 0 rgba(255, 255, 255, 0.22)` },
  secondary: { background: color.sunken, borderColor: color.ink },
  inverse: { background: color.subtle, borderColor: color.subtle, boxShadow: shadow.raised },
  ghost: { background: color.sunken },
  danger: { background: "#991b1b", borderColor: "#991b1b", boxShadow: `0 8px 20px ${mix(color.bad, 30)}` },
};

const lifts: Record<ButtonVariant, boolean> = { primary: true, secondary: true, inverse: true, ghost: false, danger: true };

export function Spinner({ size = 16 }: { size?: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    if (reduced || !ref.current) return;
    const a = ref.current.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], { duration: 750, iterations: Infinity });
    return () => a.cancel();
  }, [reduced]);
  return (
    <svg ref={ref} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flex: "none", display: "block" }}>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={3} />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" />
    </svg>
  );
}

type ButtonProps = {
  children: ReactNode;
  variant?: ButtonVariant;
  block?: boolean;
  style?: CSSProperties;
  /** Shows a spinner and disables the button. */
  pending?: boolean;
  "aria-label"?: string;
} & (
  | { href: string; /** Open in a new browser tab. */ newTab?: boolean; type?: never; disabled?: never; onClick?: never; name?: never; value?: never }
  | { href?: never; newTab?: never; type?: "button" | "submit"; disabled?: boolean; onClick?: () => void; name?: string; value?: string }
);

export function Button({ children, variant = "primary", block, style, pending, "aria-label": ariaLabel, ...rest }: ButtonProps) {
  const disabled = Boolean(rest.disabled || pending);
  const { hover, press, handlers } = useInteract(disabled);
  const reduced = useReducedMotion();
  const lift = lifts[variant] && !reduced;
  const css: CSSProperties = {
    ...buttonStyle(variant),
    ...restLook[variant],
    ...(block ? { display: "flex", width: "100%" } : null),
    transition,
    ...style,
    ...(hover ? hoverLook[variant] : null),
    transform: press && !reduced ? "scale(0.97)" : hover && lift ? "translateY(-1px)" : "none",
    ...(press ? { boxShadow: "none" } : null),
    ...(disabled ? { opacity: pending ? 0.85 : 0.55, cursor: pending ? "progress" : "not-allowed" } : null),
  };
  const content = (
    <>
      {pending ? <Spinner /> : null}
      {children}
    </>
  );
  if (rest.href !== undefined) {
    const external = !rest.href.startsWith("/");
    return external || rest.newTab ? (
      <a href={rest.href} aria-label={ariaLabel} style={css} {...handlers} {...(rest.newTab ? { target: "_blank", rel: "noopener" } : null)}>
        {content}
      </a>
    ) : (
      <Link href={rest.href} aria-label={ariaLabel} style={css} {...handlers}>
        {content}
      </Link>
    );
  }
  return (
    <button
      type={rest.type ?? "button"}
      name={rest.name}
      value={rest.value}
      disabled={disabled}
      aria-busy={pending || undefined}
      onClick={rest.onClick}
      aria-label={ariaLabel}
      style={css}
      {...handlers}
    >
      {content}
    </button>
  );
}

/* ------------------------------ Links, rows, tiles ------------------------------ */

/** A link that changes look on hover/press: table links, back links, pills. */
export function HoverLink({
  href,
  children,
  style,
  hoverStyle,
  scroll,
  "aria-current": ariaCurrent,
}: {
  href: string;
  children: ReactNode;
  style?: CSSProperties;
  hoverStyle?: CSSProperties;
  scroll?: boolean;
  "aria-current"?: "page";
}) {
  const { hover, press, handlers } = useInteract();
  const reduced = useReducedMotion();
  return (
    <Link
      href={href}
      scroll={scroll}
      aria-current={ariaCurrent}
      style={{ transition, ...style, ...(hover ? hoverStyle : null), ...(press && !reduced ? { transform: "scale(0.98)" } : null) }}
      {...handlers}
    >
      {children}
    </Link>
  );
}

/** Table-cell link: accent color and underline on hover. */
export function RowLink({ href, children, style, scroll }: { href: string; children: ReactNode; style?: CSSProperties; scroll?: boolean }) {
  return (
    <HoverLink
      href={href}
      scroll={scroll}
      style={{ color: color.ink, fontWeight: 650, textDecoration: "underline", textDecorationColor: "transparent", textUnderlineOffset: 3, ...style }}
      hoverStyle={{ color: color.accentStrong, textDecorationColor: mix(color.accentStrong, 60) }}
    >
      {children}
    </HoverLink>
  );
}

/** Table row with a hover tint, so the eye can follow a row across wide tables. */
export function HoverRow({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  const [hover, setHover] = useState(false);
  return (
    <tr
      onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
      onPointerLeave={() => setHover(false)}
      style={{ transition: "background-color 120ms ease", ...style, ...(hover ? { backgroundColor: mix(color.accentSoft, 70) } : null) }}
    >
      {children}
    </tr>
  );
}

/** Card that lifts on hover: dashboard stat tiles, settings overview cards. */
export function LiftCard({ href, children, style }: { href: string; children: ReactNode; style?: CSSProperties }) {
  const { hover, press, handlers } = useInteract();
  const reduced = useReducedMotion();
  return (
    <Link
      href={href}
      style={{
        display: "block",
        height: "100%",
        color: "inherit",
        textDecoration: "none",
        borderRadius: radius.lg,
        transition,
        boxShadow: hover ? shadow.raised : shadow.card,
        transform: reduced ? "none" : press ? "translateY(0) scale(0.99)" : hover ? "translateY(-3px)" : "none",
        ...style,
      }}
      {...handlers}
    >
      {children}
    </Link>
  );
}

/** Soft pulse behind a status dot, for things that need attention (devices that are down). */
export function PulseDot({ tint }: { tint: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    if (reduced || !ref.current) return;
    const a = ref.current.animate(
      [
        { transform: "scale(1)", opacity: 0.55 },
        { transform: "scale(2.6)", opacity: 0 },
      ],
      { duration: 1600, iterations: Infinity, easing: "ease-out" },
    );
    return () => a.cancel();
  }, [reduced]);
  return (
    <span aria-hidden="true" style={{ position: "relative", width: 8, height: 8, flex: "none" }}>
      <span ref={ref} style={{ position: "absolute", inset: 0, borderRadius: "50%", background: tint, opacity: 0 }} />
      <span style={{ position: "absolute", inset: 0, borderRadius: "50%", background: tint }} />
    </span>
  );
}

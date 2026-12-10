"use client";

/**
 * Overhead Zero design system · select (themed dropdown) · v1
 * Source of truth: overhead-zero/design-system/modules/select.tsx. Copy verbatim to src/ui/select.tsx.
 *
 * Native <select> popups are drawn by the OS and ignore the site's theme, so every visible dropdown
 * on an Overhead Zero site is this component (spec: design-system/specs/dropdowns.md):
 *  - Desktop/tablet: a themed listbox under (or above) the trigger.
 *  - Phones (≤ breakpoint.phone): a themed bottom sheet with large tap targets.
 *  - A visually hidden native <select> carries the value, so server actions get it in FormData,
 *    `required` works and form.reset() restores the default.
 *
 * Keyboard: Up/Down/Home/End move, Enter/Space pick, Esc closes, typing jumps to a match.
 *
 *   <Field label="Service" htmlFor="service" error={errors.service}>
 *     <Select id="service" name="service" label="Service" placeholder="Not sure yet" options={opts} invalid={!!errors.service} />
 *   </Field>
 */
import { type CSSProperties, type KeyboardEvent, type Ref, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { inputStyle } from "./form";
import { Icon } from "./icon";
import { Overlay } from "./overlay";
import { breakpoint, color, radius, s, shadow, tap, z } from "./theme";

export type SelectOption = { value: string; label: string; disabled?: boolean };

export type SelectProps = {
  name?: string;
  options: readonly SelectOption[];
  /** Adds a first, empty-valued choice with this label ("Not sure yet", "Any"). Shown muted. */
  placeholder?: string;
  defaultValue?: string;
  /** Controlled value; pair with onChange. */
  value?: string;
  onChange?: (value: string) => void;
  /** Submit the surrounding form as soon as a choice is made (filters, sort order). */
  submitOnChange?: boolean;
  required?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  /** Trigger id: pass the same value as the <Field htmlFor>. */
  id?: string;
  /** Title of the phone sheet; also the accessible name when there's no visible <label>. */
  label?: string;
  style?: CSSProperties;
};

type Item = SelectOption & { placeholder?: boolean };
type Placement = { top?: number; bottom?: number; left: number; minWidth: number; maxWidth: number; maxHeight: number };

const GAP = 6;
const MAX_HEIGHT = 320;

export function Select({
  name,
  options,
  placeholder,
  defaultValue,
  value,
  onChange,
  submitOnChange,
  required,
  disabled,
  invalid,
  id,
  label,
  style,
}: SelectProps) {
  const items: Item[] = placeholder !== undefined ? [{ value: "", label: placeholder, placeholder: true }, ...options] : [...options];
  // Same fallback as a native select: an unknown value shows the placeholder, else the first option.
  const resolve = (v: string | undefined) => (v !== undefined && items.some((i) => i.value === v) ? v : (items[0]?.value ?? ""));

  const [internal, setInternal] = useState(() => resolve(defaultValue));
  const current = value !== undefined ? resolve(value) : resolve(internal);
  const selectedIndex = Math.max(0, items.findIndex((i) => i.value === current));
  const selected = items[selectedIndex];

  const [mode, setMode] = useState<"closed" | "popover" | "sheet">("closed");
  const open = mode !== "closed";
  const [active, setActive] = useState(selectedIndex);
  const [place, setPlace] = useState<Placement | null>(null);

  const autoId = useId();
  const triggerId = id ?? `${autoId}-trigger`;
  const listId = `${autoId}-list`;
  const sheetTitleId = `${autoId}-title`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const sheetSelectedRef = useRef<HTMLDivElement>(null);
  const carrierRef = useRef<HTMLSelectElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const defaultRef = useRef(defaultValue);
  defaultRef.current = defaultValue;
  const currentRef = useRef(current);
  currentRef.current = current;

  // The browser's form reset (React 19 resets forms after every action) rewrites the carrier's DOM
  // value behind React's back. Keep the carrier equal to what the trigger shows, or the form would
  // submit a different value than the visitor sees.
  useLayoutEffect(() => {
    if (carrierRef.current && carrierRef.current.value !== current) carrierRef.current.value = current;
  });

  // form.reset() restores the default, like a native select.
  useEffect(() => {
    const form = carrierRef.current?.form;
    if (!form) return;
    const onReset = () => {
      setInternal(defaultRef.current ?? "");
      // The reset event fires BEFORE the browser resets the controls: re-sync once it's done.
      window.setTimeout(() => {
        if (carrierRef.current && carrierRef.current.value !== currentRef.current) carrierRef.current.value = currentRef.current;
      }, 0);
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  const measure = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const below = vh - r.bottom - GAP - 8;
    const above = r.top - GAP - 8;
    const up = below < Math.min(MAX_HEIGHT, 200) && above > below;
    const maxWidth = Math.max(r.width, Math.min(480, vw - 16));
    const left = Math.max(8, Math.min(r.left, vw - 8 - Math.min(maxWidth, Math.max(r.width, 160))));
    setPlace({
      ...(up ? { bottom: vh - r.top + GAP } : { top: r.bottom + GAP }),
      left,
      minWidth: r.width,
      maxWidth: Math.min(maxWidth, vw - left - 8),
      maxHeight: Math.max(140, Math.min(MAX_HEIGHT, up ? above : below)),
    });
  }, []);

  useLayoutEffect(() => {
    if (mode !== "popover") return;
    measure();
    const onScroll = (e: Event) => {
      if (listRef.current && e.target instanceof Node && listRef.current.contains(e.target)) return;
      measure();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || listRef.current?.contains(t)) return;
      setMode("closed");
    };
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [mode, measure]);

  // Keep the highlighted option in view while moving with the keyboard.
  useEffect(() => {
    if (mode !== "popover") return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [mode, active, place]);

  function show() {
    if (disabled) return;
    setActive(selectedIndex);
    const phone = window.matchMedia(`(max-width: ${breakpoint.phone}px)`).matches;
    setMode(phone ? "sheet" : "popover");
  }

  function close() {
    setMode("closed");
  }

  function pick(index: number) {
    const item = items[index];
    if (!item || item.disabled) return;
    setMode("closed");
    triggerRef.current?.focus({ preventScroll: true });
    if (item.value === current) return;
    if (value === undefined) setInternal(item.value);
    onChange?.(item.value);
    // Let native listeners (a form's onChange) see the change, and submit filters.
    queueMicrotask(() => {
      carrierRef.current?.dispatchEvent(new Event("change", { bubbles: true }));
      if (submitOnChange) carrierRef.current?.form?.requestSubmit();
    });
  }

  function step(from: number, dir: 1 | -1) {
    for (let i = from + dir; i >= 0 && i < items.length; i += dir) if (!items[i]?.disabled) return i;
    return from;
  }

  function typeahead(key: string) {
    const now = Date.now();
    typed.current = { text: now - typed.current.at > 600 ? key : typed.current.text + key, at: now };
    const q = typed.current.text.toLowerCase();
    const start = q.length === 1 ? active + 1 : active;
    for (let n = 0; n < items.length; n++) {
      const i = (start + n) % items.length;
      const it = items[i];
      if (it && !it.placeholder && !it.disabled && it.label.toLowerCase().startsWith(q)) return i;
    }
    return -1;
  }

  function onTriggerKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (mode === "sheet") return;
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (mode === "closed") {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      } else if (printable) {
        const i = typeahead(e.key);
        if (i >= 0) pick(i);
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActive((a) => step(a, 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActive((a) => step(a, -1));
        break;
      case "Home":
      case "PageUp":
        e.preventDefault();
        setActive(step(-1, 1));
        break;
      case "End":
      case "PageDown":
        e.preventDefault();
        setActive(step(items.length, -1));
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        pick(active);
        break;
      case "Escape":
        // preventDefault so a surrounding dialog doesn't close too.
        e.preventDefault();
        close();
        break;
      case "Tab":
        close();
        break;
      default:
        if (printable) {
          const i = typeahead(e.key);
          if (i >= 0) setActive(i);
        }
    }
  }

  function onSheetKey(e: KeyboardEvent<HTMLDivElement>) {
    const at = Number((document.activeElement as HTMLElement | null)?.dataset.index ?? selectedIndex);
    const focus = (i: number) => listRef.current?.querySelector<HTMLElement>(`[data-index="${i}"]`)?.focus();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focus(step(at, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focus(step(at, -1));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(at);
    }
  }

  const triggerStyle: CSSProperties = {
    ...inputStyle({ invalid, open, disabled }),
    display: "flex",
    alignItems: "center",
    gap: 8,
    textAlign: "left",
    paddingRight: 12,
    cursor: disabled ? "not-allowed" : "pointer",
    WebkitTapHighlightColor: "transparent",
    ...style,
  };

  return (
    <span style={{ position: "relative", display: "block", minWidth: 0, width: style?.width ?? "100%", maxWidth: style?.maxWidth }}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={mode === "popover" ? `${listId}-${active}` : undefined}
        aria-label={label}
        aria-required={required || undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={id ? `${id}-hint ${id}-error` : undefined}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={onTriggerKey}
        style={triggerStyle}
      >
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            color: selected?.placeholder ? color.faint : color.text,
          }}
        >
          {selected?.label ?? ""}
        </span>
        <Icon
          name="chevronDown"
          size={18}
          stroke={2.25}
          style={{ color: open ? color.accentStrong : color.muted, transform: open ? "rotate(180deg)" : "none", transition: "transform 150ms ease" }}
        />
      </button>

      {/* Carries the value for form submission, `required` validation and reset. Never visible. */}
      <select
        ref={carrierRef}
        name={name}
        required={required}
        disabled={disabled}
        value={current}
        onChange={() => {}}
        onInvalid={() => triggerRef.current?.focus()}
        tabIndex={-1}
        aria-hidden="true"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, pointerEvents: "none", border: 0, padding: 0, margin: 0 }}
      >
        {items.map((i) => (
          <option key={i.value} value={i.value} disabled={i.disabled}>
            {i.label}
          </option>
        ))}
      </select>

      {mode === "popover" && place
        ? createPortal(
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-labelledby={triggerId}
              // Keep focus on the trigger so the keyboard keeps working.
              onMouseDown={(e) => e.preventDefault()}
              style={{
                position: "fixed",
                zIndex: z.dropdown,
                top: place.top,
                bottom: place.bottom,
                left: place.left,
                minWidth: place.minWidth,
                maxWidth: place.maxWidth,
                maxHeight: place.maxHeight,
                overflowY: "auto",
                overscrollBehavior: "contain",
                boxSizing: "border-box",
                padding: 4,
                background: color.surface,
                border: `1px solid ${color.border}`,
                borderRadius: radius.md,
                boxShadow: shadow.raised,
                fontSize: "0.97rem",
              }}
            >
              {items.map((item, i) => (
                <OptionRow
                  key={item.value}
                  id={`${listId}-${i}`}
                  index={i}
                  item={item}
                  selected={i === selectedIndex}
                  active={i === active}
                  onHover={() => active !== i && setActive(i)}
                  onPick={() => pick(i)}
                />
              ))}
            </div>,
            document.body,
          )
        : null}

      {mode === "sheet" ? (
        <Overlay placement="bottom" onClose={close} labelledBy={sheetTitleId} initialFocus={sheetSelectedRef}>
          <div style={{ ...s.between(12), flexWrap: "nowrap", padding: "14px 16px 10px 20px", borderBottom: `1px solid ${color.border}` }}>
            <h2 id={sheetTitleId} style={{ ...s.h3, fontSize: "1.05rem", minWidth: 0, overflowWrap: "anywhere" }}>
              {label ?? "Choose an option"}
            </h2>
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              style={{ flex: "none", display: "grid", placeItems: "center", width: tap, height: tap, borderRadius: radius.pill, border: "none", background: color.sunken, color: color.muted, cursor: "pointer" }}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
          <div ref={listRef} id={listId} role="listbox" aria-labelledby={sheetTitleId} onKeyDown={onSheetKey} style={{ overflowY: "auto", overscrollBehavior: "contain", padding: "6px 8px 10px" }}>
            {items.map((item, i) => (
              <OptionRow
                key={item.value}
                ref={i === selectedIndex ? sheetSelectedRef : undefined}
                id={`${listId}-${i}`}
                index={i}
                item={item}
                selected={i === selectedIndex}
                active={false}
                large
                onPick={() => pick(i)}
              />
            ))}
          </div>
        </Overlay>
      ) : null}
    </span>
  );
}

function OptionRow({
  ref,
  id,
  index,
  item,
  selected,
  active,
  large = false,
  onHover,
  onPick,
}: {
  ref?: Ref<HTMLDivElement>;
  id: string;
  index: number;
  item: Item;
  selected: boolean;
  active: boolean;
  large?: boolean;
  onHover?: () => void;
  onPick: () => void;
}) {
  return (
    <div
      ref={ref}
      id={id}
      data-index={index}
      role="option"
      aria-selected={selected}
      aria-disabled={item.disabled || undefined}
      // Sheet rows are focusable (focus moves into the sheet); popover rows aren't (focus stays on the trigger).
      tabIndex={large ? (item.disabled ? -1 : 0) : undefined}
      onMouseMove={onHover}
      onClick={onPick}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        minHeight: large ? tap + 6 : 38,
        padding: large ? "10px 12px" : "8px 10px",
        boxSizing: "border-box",
        borderRadius: radius.sm,
        cursor: item.disabled ? "not-allowed" : "pointer",
        lineHeight: 1.35,
        fontSize: large ? "1.02rem" : undefined,
        overflowWrap: "anywhere",
        background: active || (large && selected) ? color.accentSoft : "transparent",
        color: item.disabled ? color.faint : item.placeholder ? color.muted : color.text,
        fontWeight: selected ? 650 : 400,
        outlineColor: color.accentStrong,
        WebkitTapHighlightColor: "transparent",
      }}
    >
      <span style={{ flex: 1, minWidth: 0 }}>{item.label}</span>
      <span style={{ width: 18, flexShrink: 0, color: color.accentStrong, display: "flex" }}>
        {selected ? <Icon name="check" size={18} stroke={2.5} /> : null}
      </span>
    </div>
  );
}

/**
 * Overhead Zero design system · form (fields, inputs, checkboxes) · v1
 * Source of truth: overhead-zero/design-system/modules/form.tsx. Copy verbatim to src/ui/form.tsx.
 *
 * Server-component safe (no hooks). For dropdowns use <Select> from ./select, never a visible
 * native <select>. Form-level messages (errors, success) come from ./notice.
 * Specs: design-system/specs/dropdowns.md, design-system/specs/messages.md.
 *
 *   <form action={action} noValidate>          ← always noValidate: the browser's validation bubbles can't be themed
 *     <FormGrid>
 *       <Field label="Email" htmlFor="email" error={errors.email}>
 *         <Input id="email" name="email" type="email" autoComplete="email" invalid={!!errors.email} />
 *       </Field>
 *     </FormGrid>
 *   </form>
 */
import type { CSSProperties, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { Icon } from "./icon";
import { color, mix, radius, ring, s, space, tap } from "./theme";

/** The look shared by Input, TextArea and the Select trigger. */
export function inputStyle(state: { invalid?: boolean; open?: boolean; disabled?: boolean } = {}): CSSProperties {
  return {
    width: "100%",
    boxSizing: "border-box",
    minHeight: tap + 4,
    padding: "10px 14px",
    // 16px minimum: anything smaller makes iOS Safari zoom the page when the field is focused.
    fontSize: "1rem",
    lineHeight: 1.4,
    fontFamily: "inherit",
    color: color.text,
    background: color.field,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: state.invalid ? color.bad : state.open ? color.accentStrong : color.borderStrong,
    borderRadius: radius.md,
    boxShadow: state.invalid ? ring(color.bad) : state.open ? ring() : "none",
    outlineColor: color.accentStrong,
    opacity: state.disabled ? 0.6 : 1,
    transition: "border-color 150ms ease, box-shadow 150ms ease",
  };
}

/** Label + control + hint + error. `htmlFor` must match the control's id (that wires up aria-describedby). */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  optional,
  onDark,
  children,
  style,
}: {
  label: ReactNode;
  htmlFor: string;
  hint?: ReactNode;
  error?: string;
  /** Adds a muted "(optional)" after the label. Mark optional fields, not required ones. */
  optional?: boolean;
  /** Field sits on a brand/photo band: light label text. The control itself stays on `field`. */
  onDark?: boolean;
  children: ReactNode;
  style?: CSSProperties;
}) {
  // Three rows (label, control, hint) on the parent's grid lines when it's a grid (FormGrid): a label
  // that wraps to two lines makes every label in that row as tall, so the boxes line up. Anywhere
  // else, subgrid has no parent grid to follow and the rows just stack.
  return (
    <div style={{ display: "grid", gridRow: "span 3", gridTemplateRows: "subgrid", gridTemplateColumns: "minmax(0, 1fr)", rowGap: 6, alignContent: "start", minWidth: 0, ...style }}>
      <label htmlFor={htmlFor} style={{ alignSelf: "end", fontSize: "0.92rem", fontWeight: 650, color: onDark ? color.onBrand : color.ink }}>
        {label}
        {optional ? <span style={{ fontWeight: 400, color: onDark ? color.onBrandMuted : color.muted }}> (optional)</span> : null}
      </label>
      <div style={{ ...s.stack(6), minWidth: 0 }}>{children}</div>
      {hint && !error ? (
        <span id={`${htmlFor}-hint`} style={{ ...s.small, color: onDark ? color.onBrandMuted : color.muted }}>
          {hint}
        </span>
      ) : null}
      {error ? <FieldError id={`${htmlFor}-error`} onDark={onDark}>{error}</FieldError> : null}
    </div>
  );
}

/** The red line under a field. On dark bands it sits on a badBg chip so it stays readable. */
export function FieldError({ id, onDark, children }: { id?: string; onDark?: boolean; children: ReactNode }) {
  return (
    <span
      id={id}
      style={{
        display: "inline-flex",
        alignItems: "flex-start",
        gap: 6,
        fontSize: "0.875rem",
        lineHeight: 1.4,
        fontWeight: 550,
        color: color.bad,
        ...(onDark ? { alignSelf: "flex-start", background: color.badBg, padding: "4px 8px", borderRadius: radius.sm } : null),
      }}
    >
      <Icon name="alert" size={15} style={{ marginTop: 1 }} />
      {children}
    </span>
  );
}

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "style"> & { invalid?: boolean; style?: CSSProperties };

export function Input({ invalid, style, id, ...rest }: InputProps) {
  return (
    <input
      id={id}
      aria-invalid={invalid || undefined}
      aria-describedby={id ? `${id}-hint ${id}-error` : undefined}
      {...rest}
      style={{ ...inputStyle({ invalid, disabled: rest.disabled }), ...style }}
    />
  );
}

type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "style"> & { invalid?: boolean; style?: CSSProperties };

export function TextArea({ invalid, style, id, rows = 5, ...rest }: TextAreaProps) {
  return (
    <textarea
      id={id}
      rows={rows}
      aria-invalid={invalid || undefined}
      aria-describedby={id ? `${id}-hint ${id}-error` : undefined}
      {...rest}
      style={{ ...inputStyle({ invalid, disabled: rest.disabled }), resize: "vertical", ...style }}
    />
  );
}

/**
 * Checkbox row with a full-height tap target. Native box tinted with accentColor (themes the
 * check on every OS). Consent boxes (SMS, email) are NEVER pre-checked.
 */
export function Checkbox({
  name,
  label,
  defaultChecked,
  value,
  onDark,
  style,
}: {
  name: string;
  label: ReactNode;
  defaultChecked?: boolean;
  value?: string;
  onDark?: boolean;
  style?: CSSProperties;
}) {
  return (
    <label
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        minHeight: tap,
        paddingTop: 10,
        boxSizing: "border-box",
        fontSize: "0.92rem",
        lineHeight: 1.45,
        color: onDark ? color.onBrandMuted : color.text,
        cursor: "pointer",
        ...style,
      }}
    >
      <input
        type="checkbox"
        name={name}
        value={value}
        defaultChecked={defaultChecked}
        style={{ flex: "none", width: 20, height: 20, margin: 0, marginTop: 1, accentColor: color.accentStrong, cursor: "pointer" }}
      />
      <span>{label}</span>
    </label>
  );
}

/** Fields side by side when there's room, one column on phones. */
export function FormGrid({ children, min = 220, style }: { children: ReactNode; min?: number; style?: CSSProperties }) {
  return <div style={{ ...s.grid(min, space.md), ...style }}>{children}</div>;
}

/** Bot trap: hidden from people and screen readers. The server action treats a filled one as spam. */
export function Honeypot({ name = "company_website" }: { name?: string }) {
  return (
    <div aria-hidden="true" style={{ position: "absolute", left: -10000, width: 1, height: 1, overflow: "hidden" }}>
      <label htmlFor={name}>Leave this empty</label>
      <input id={name} name={name} tabIndex={-1} autoComplete="off" />
    </div>
  );
}

/** Thin divider with optional label between groups of fields. */
export function FieldGroup({ legend, children }: { legend: ReactNode; children: ReactNode }) {
  return (
    <fieldset style={{ ...s.stack(space.sm), margin: 0, padding: 0, border: 0, minWidth: 0 }}>
      <legend style={{ padding: 0, marginBottom: space.xs, fontSize: "0.92rem", fontWeight: 650, color: color.ink }}>{legend}</legend>
      <div style={{ ...s.stack(space.xs), borderTop: `1px solid ${mix(color.borderStrong, 40)}`, paddingTop: space.xs }}>{children}</div>
    </fieldset>
  );
}

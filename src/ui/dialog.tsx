"use client";

/**
 * Overhead Zero design system · dialog (modal + confirm) · v1
 * Source of truth: overhead-zero/design-system/modules/dialog.tsx. Copy verbatim to src/ui/dialog.tsx.
 *
 * Replaces window.alert / window.confirm / window.prompt, which are drawn by the browser and can't
 * be themed. Never call those on an Overhead Zero site. Spec: design-system/specs/messages.md.
 *
 *   const [confirm, confirmDialog] = useConfirm();
 *   async function onClear() {
 *     if (await confirm({ title: "Clear your plate?", detail: "This removes all 6 items.", confirmLabel: "Clear", danger: true })) plate.clear();
 *   }
 *   return <>{confirmDialog}<button onClick={onClear}>Clear all</button></>;
 */
import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { buttonStyle } from "./components";
import { Icon } from "./icon";
import { Overlay } from "./overlay";
import { color, mix, radius, s, space, tap } from "./theme";

/** A titled dialog card: header with close button, scrollable body, optional footer. */
export function Modal({
  title,
  description,
  onClose,
  footer,
  width = 520,
  children,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  /** Buttons, right-aligned; they stack full-width on phones. */
  footer?: ReactNode;
  width?: number;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <Overlay onClose={onClose} labelledBy={titleId} width={width}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: space.md, padding: "18px 16px 14px 22px", borderBottom: `1px solid ${color.border}` }}>
        <div style={{ ...s.stack(4), minWidth: 0, paddingTop: 6 }}>
          <h2 id={titleId} style={{ ...s.h3, overflowWrap: "anywhere" }}>
            {title}
          </h2>
          {description ? <p style={s.small}>{description}</p> : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          style={{ flex: "none", display: "grid", placeItems: "center", width: tap, height: tap, borderRadius: radius.pill, border: "none", background: color.sunken, color: color.muted, cursor: "pointer" }}
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <div style={{ padding: 22, overflowY: "auto", overscrollBehavior: "contain", flex: 1, minHeight: 0 }}>{children}</div>
      {footer ? <DialogFooter>{footer}</DialogFooter> : null}
    </Overlay>
  );
}

/** Right-aligned actions; wraps to full-width stacked buttons when narrow. Primary action goes LAST. */
export function DialogFooter({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap-reverse", justifyContent: "flex-end", gap: space.sm, padding: "14px 22px 18px", borderTop: `1px solid ${color.border}` }}>
      {children}
    </div>
  );
}

export type ConfirmOptions = {
  title: string;
  detail?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive (delete, clear, cancel booking): red confirm button and icon. */
  danger?: boolean;
};

/** A yes/no question. Focus starts on Cancel, so Enter never confirms something destructive by accident. */
export function ConfirmDialog({
  title,
  detail,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmOptions & { pending?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const fg = danger ? color.bad : color.accentStrong;
  const bg = danger ? color.badBg : color.accentSoft;
  const grow = { flex: "1 1 140px" };
  return (
    <Overlay onClose={onCancel} role="alertdialog" labelledBy={titleId} width={440} dismissOnScrim={!pending} initialFocus={cancelRef}>
      <div style={{ ...s.stack(space.lg), padding: 22 }}>
        <div style={{ display: "flex", gap: space.md, alignItems: "flex-start" }}>
          <span style={{ flex: "none", display: "grid", placeItems: "center", width: 44, height: 44, borderRadius: radius.md, background: bg, color: fg, border: `1px solid ${mix(fg, 25)}` }}>
            <Icon name={danger ? "trash" : "info"} size={20} />
          </span>
          <div style={{ ...s.stack(6), minWidth: 0, paddingTop: 2 }}>
            <h2 id={titleId} style={{ ...s.h3, overflowWrap: "anywhere" }}>
              {title}
            </h2>
            {detail ? <div style={{ ...s.small, fontSize: "0.95rem" }}>{detail}</div> : null}
          </div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap-reverse", justifyContent: "flex-end", gap: space.sm }}>
          <button ref={cancelRef} type="button" onClick={onCancel} disabled={pending} style={buttonStyle("secondary", grow)}>
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} disabled={pending} style={buttonStyle(danger ? "danger" : "primary", { ...grow, opacity: pending ? 0.7 : 1 })}>
            {pending ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </Overlay>
  );
}

/** Promise-based confirm: `await confirm({...})` resolves true/false. Render the returned element once. */
export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const [request, setRequest] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => setRequest({ ...options, resolve })), []);
  const finish = (ok: boolean) => {
    request?.resolve(ok);
    setRequest(null);
  };
  const element = request ? <ConfirmDialog {...request} onConfirm={() => finish(true)} onCancel={() => finish(false)} /> : null;
  return [confirm, element];
}

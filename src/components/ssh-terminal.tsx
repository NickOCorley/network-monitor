"use client";

/**
 * Browser SSH terminal (xterm.js). The server holds the SSH connection; this component streams its
 * output over server-sent events and posts keystrokes back. xterm.js is loaded on demand.
 */
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { fullScreenStyle, useFullScreen } from "@/components/full-screen";
import { Button } from "@/components/interactive";
import { Checkbox, Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { color, font, mix, radius, s, space } from "@/ui/theme";

type Phase = { kind: "login" } | { kind: "connecting" } | { kind: "open" } | { kind: "closed"; reason: string; hostKeyChanged?: boolean };

// The terminal is dark in both themes, like most terminals.
const TERM_THEME = {
  background: "#0b0f1a",
  foreground: "#e5e7eb",
  cursor: "#f3f4f6",
  cursorAccent: "#0b0f1a",
  selectionBackground: "#4f46e580",
  black: "#1f2937",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#fbbf24",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#e5e7eb",
  brightBlack: "#6b7280",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
  brightYellow: "#fde68a",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#ffffff",
};

/** Copies text; falls back to execCommand where the async clipboard API isn't allowed (plain HTTP). */
async function copyText(text: string) {
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) return await navigator.clipboard.writeText(text);
  } catch {}
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  Object.assign(ta.style, { position: "fixed", left: "-9999px", top: "0", opacity: "0" });
  const active = document.activeElement as HTMLElement | null;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
  active?.focus({ preventScroll: true });
}

/**
 * xterm keeps a hidden textarea under the cursor (for IMEs). Windows' text cursor indicator then
 * draws its colored marker there, and doesn't follow when the page scrolls. Keep the textarea
 * off-screen and its caret invisible so there's nothing for the indicator to mark.
 */
function pinHelperTextarea(ta: HTMLTextAreaElement | undefined) {
  if (!ta) return;
  const pin = () => {
    if (ta.style.left !== "-9999em") ta.style.left = "-9999em";
    if (ta.style.top !== "0px") ta.style.top = "0px";
  };
  ta.style.caretColor = "transparent";
  pin();
  new MutationObserver(pin).observe(ta, { attributes: true, attributeFilter: ["style"] });
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function SshTerminal({ deviceId, label, hasLogin, username }: { deviceId: number; label: string; hasLogin: boolean; username: string }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<{ t: XTerm; fit: FitAddon } | null>(null);
  const session = useRef<{ id: string; es: EventSource } | null>(null);
  const pending = useRef("");
  const sending = useRef(false);
  const [phase, setPhase] = useState<Phase>(hasLogin ? { kind: "connecting" } : { kind: "login" });
  const [note, setNote] = useState<string | null>(null);
  const [full, setFull] = useFullScreen("nm-terminal-full");

  /** Keystrokes go out in order, batched while a request is in flight. */
  const flush = useCallback(async () => {
    if (sending.current || !pending.current || !session.current) return;
    sending.current = true;
    const data = pending.current;
    pending.current = "";
    try {
      await fetch(`/api/terminal/${session.current.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data }) });
    } finally {
      sending.current = false;
      if (pending.current) void flush();
    }
  }, []);

  const close = useCallback((keepalive = false) => {
    const cur = session.current;
    session.current = null;
    if (!cur) return;
    cur.es.close();
    void fetch(`/api/terminal/${cur.id}`, { method: "DELETE", keepalive }).catch(() => {});
  }, []);

  const ensureTerm = useCallback(async () => {
    if (term.current) return term.current;
    const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
    const t = new Terminal({ cursorBlink: true, cursorStyle: "bar", cursorWidth: 2, cursorInactiveStyle: "none", fontFamily: font.mono, fontSize: 14, lineHeight: 1.15, scrollback: 5000, theme: TERM_THEME, allowProposedApi: false });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.open(host.current!);
    fit.fit();
    const send = (d: string) => {
      pending.current += d;
      void flush();
    };
    t.onData(send);
    pinHelperTextarea(t.textarea);

    // Windows Terminal / PuTTY habits: Ctrl+C copies a selection, otherwise interrupts; Ctrl+V pastes.
    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown" || !e.ctrlKey || e.altKey || e.metaKey) return true;
      const k = e.key.toLowerCase();
      if (k === "c") {
        e.preventDefault();
        const sel = t.getSelection();
        if (sel) {
          void copyText(sel);
          t.clearSelection();
        } else if (!e.shiftKey) send("\x03");
        return false;
      }
      // Leave Ctrl+V / Ctrl+Shift+V to the browser: its paste event reaches xterm, which pastes.
      if (k === "v") return false;
      return true;
    });

    // Right-click: copy the selection, or paste when nothing is selected.
    host.current!.addEventListener("contextmenu", (e) => {
      const sel = t.getSelection();
      if (sel) {
        e.preventDefault();
        void copyText(sel);
        t.clearSelection();
        return;
      }
      // Reading the clipboard needs HTTPS (or localhost). Over plain HTTP, let the browser's own menu
      // open: its Paste works there.
      if (!window.isSecureContext || !navigator.clipboard?.readText) return;
      e.preventDefault();
      navigator.clipboard.readText().then(
        (text) => text && t.paste(text),
        () => setNote("The browser blocked reading the clipboard. Allow clipboard access for this site, or paste with Ctrl+V."),
      );
    });
    t.onResize(({ cols, rows }) => {
      const cur = session.current;
      if (cur) void fetch(`/api/terminal/${cur.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cols, rows }) }).catch(() => {});
    });
    term.current = { t, fit };
    return term.current;
  }, [flush]);

  const connect = useCallback(
    async (login?: { username: string; password: string; save: boolean }) => {
      close();
      setPhase({ kind: "connecting" });
      setNote(null);
      // xterm measures its font when it opens, so it opens once its box is on screen, not while the
      // login form hides it (a hidden box measures as nothing, and the rows come out wrong).
      if (!term.current) await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const { t, fit } = await ensureTerm();
      fit.fit();
      t.reset();
      t.write(`\x1b[90mConnecting to ${label}…\x1b[0m\r\n`);
      const res = await fetch("/api/terminal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId, cols: t.cols, rows: t.rows, ...login }),
      }).catch(() => null);
      const body = (await res?.json().catch(() => null)) as { id?: string; error?: string; hostKeyChanged?: boolean; hostKey?: string; newHostKey?: boolean } | null;
      if (!res || !body?.id) {
        if (body?.error === "needLogin") return setPhase({ kind: "login" });
        const reason = body?.error ?? "The monitor didn't answer.";
        t.write(`\x1b[31m${reason}\x1b[0m\r\n`);
        return setPhase({ kind: "closed", reason, hostKeyChanged: body?.hostKeyChanged });
      }
      if (body.newHostKey && body.hostKey) setNote(`First connection: saved the device's host key (${body.hostKey}). You'll be warned if it ever changes.`);
      const es = new EventSource(`/api/terminal/${body.id}`);
      session.current = { id: body.id, es };
      es.onmessage = (e) => t.write(fromBase64(e.data));
      es.addEventListener("end", (e) => {
        const reason = JSON.parse((e as MessageEvent).data) as string;
        es.close();
        if (session.current?.id === body.id) session.current = null;
        t.write(`\r\n\x1b[90m[${reason}]\x1b[0m\r\n`);
        setPhase({ kind: "closed", reason });
      });
      setPhase({ kind: "open" });
      t.focus();
    },
    [close, deviceId, ensureTerm, label],
  );

  // Connect straight away when a login is saved (otherwise the login form shows); disconnect when leaving the page.
  useEffect(() => {
    if (hasLogin) void connect();
    const leave = () => close(true);
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      close(true);
      term.current?.t.dispose();
      term.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fit the terminal to its box whenever the box changes: window resizes, full screen, a phone's keyboard.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (el.offsetHeight) term.current?.fit.fit();
      });
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    if (phase.kind === "open") term.current?.t.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keep typing after switching full screen
  }, [full]);

  const statusText = phase.kind === "open" ? "Connected" : phase.kind === "connecting" ? "Connecting…" : phase.kind === "login" ? "Not connected" : "Disconnected";
  const statusColor = phase.kind === "open" ? color.ok : phase.kind === "closed" ? color.muted : color.warn;

  return (
    <div style={full ? fullScreenStyle : s.stack(space.md)}>
      <div style={{ ...s.between(space.sm), flex: "none" }}>
        <span style={{ ...s.row(8), ...s.small, fontWeight: 600, minWidth: 0 }}>
          <span aria-hidden="true" style={{ flex: "none", width: 9, height: 9, borderRadius: "50%", background: statusColor, boxShadow: `0 0 0 3px ${mix(statusColor, 22)}` }} />
          {full ? <strong style={{ color: color.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</strong> : null}
          <span role="status">{statusText}</span>
        </span>
        <div style={s.row(space.sm)}>
          <Button variant="ghost" onClick={() => setFull(!full)} aria-pressed={full}>
            {full ? "Exit full screen" : "Full screen"}
          </Button>
          {phase.kind === "open" ? (
            <Button variant="secondary" onClick={() => close()}>
              Disconnect
            </Button>
          ) : phase.kind === "closed" ? (
            <>
              <Button variant="secondary" onClick={() => setPhase({ kind: "login" })}>
                Use another login
              </Button>
              {hasLogin || !phase.hostKeyChanged ? <Button onClick={() => void connect()}>Reconnect</Button> : null}
            </>
          ) : null}
        </div>
      </div>

      {note ? <Notice tone="info">{note}</Notice> : null}
      {phase.kind === "closed" && phase.hostKeyChanged ? <Notice tone="bad">{phase.reason}</Notice> : null}
      {phase.kind === "login" ? <LoginForm defaultUser={username} onSubmit={(l) => void connect(l)} /> : null}

      {phase.kind === "login" && full ? <div style={{ flex: 1 }} /> : null}
      <div
        style={{
          background: TERM_THEME.background,
          borderRadius: radius.lg,
          border: `1px solid ${color.border}`,
          padding: "10px 6px 6px 12px",
          boxShadow: full ? "none" : `0 12px 32px ${mix(color.ink, 12)}`,
          display: phase.kind === "login" ? "none" : "flex",
          flexDirection: "column",
          ...(full ? { flex: 1, minHeight: 0 } : null),
        }}
      >
        <div ref={host} style={full ? { flex: 1, minHeight: 0 } : { height: "min(70vh, 720px)", minHeight: 280 }} onClick={() => term.current?.t.focus()} />
      </div>
      {phase.kind !== "login" && !full ? (
        <p style={{ ...s.small, fontSize: "0.82rem" }}>
          Ctrl+C interrupts, or copies when text is selected. Ctrl+V or right-click pastes; right-click copies a selection.
        </p>
      ) : null}
    </div>
  );
}

function LoginForm({ defaultUser, onSubmit }: { defaultUser: string; onSubmit: (l: { username: string; password: string; save: boolean }) => void }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        onSubmit({ username: String(fd.get("username") ?? "").trim(), password: String(fd.get("password") ?? ""), save: fd.get("save") === "on" });
      }}
      style={{ ...s.stack(space.md), maxWidth: 560 }}
    >
      <FormGrid min={200}>
        <Field label="Username" htmlFor="ssh-user">
          <Input id="ssh-user" name="username" defaultValue={defaultUser} autoComplete="off" required autoFocus />
        </Field>
        <Field label="Password" htmlFor="ssh-pass">
          <Input id="ssh-pass" name="password" type="password" autoComplete="off" />
        </Field>
      </FormGrid>
      <Checkbox name="save" label="Save this login for this device (stored encrypted, also used for backups)" />
      <div>
        <Button type="submit">Connect</Button>
      </div>
    </form>
  );
}

"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/interactive";
import { tagChip } from "@/components/tag-list";
import type { DeviceSearch } from "@/lib/device-filters";
import { cleanTag, cleanTags, hasTag, MAX_TAG_LENGTH, MAX_TAGS } from "@/lib/tags";
import { Input } from "@/ui/form";
import { color, s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";
import { bulkTag, setDeviceTags } from "./tag-actions";

const small = { minHeight: 38, padding: "6px 14px", fontSize: "0.88rem" };

/** One device's tags: remove with ×, add by typing (suggesting tags already in use). Saves at once. */
export function TagEditor({ id, tags, suggestions }: { id: number; tags: string[]; suggestions: string[] }) {
  const [list, setList] = useState(tags);
  const [draft, setDraft] = useState("");
  const [pending, start] = useTransition();
  const toast = useToast();
  const uid = useId();

  const save = (next: string[]) => {
    const before = list;
    setList(next);
    start(async () => {
      const r = await setDeviceTags(id, next);
      if (r?.error) {
        setList(before);
        toast({ tone: "bad", message: r.error });
      }
    });
  };
  const add = () => {
    const t = cleanTag(draft);
    if (!t) return;
    setDraft("");
    if (hasTag(list, t)) return;
    // Use the spelling already in use elsewhere, so "critical" joins "Critical".
    const existing = suggestions.find((x) => x.toLowerCase() === t.toLowerCase());
    save(cleanTags([...list, existing ?? t]));
  };

  return (
    <div style={s.stack(space.sm)}>
      {list.length ? (
        <ul aria-label="Tags" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 6 }}>
          {list.map((t) => (
            <li key={t} style={{ ...tagChip, fontSize: "0.84rem", paddingRight: 2 }}>
              {t}
              <button
                type="button"
                onClick={() => save(list.filter((x) => x !== t))}
                aria-label={`Remove tag ${t}`}
                title={`Remove ${t}`}
                disabled={pending}
                style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, border: 0, borderRadius: 999, background: "transparent", color: color.muted, cursor: "pointer", fontSize: "1rem", lineHeight: 1 }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p style={{ ...s.small, margin: 0 }}>No tags yet. Tags like a building, an owner or &ldquo;Critical&rdquo; filter the device list and decide which devices a notification channel covers.</p>
      )}
      {list.length < MAX_TAGS ? (
        <div style={{ ...s.row(space.sm), alignItems: "center" }}>
          <label htmlFor={`${uid}-tag`} style={s.srOnly}>
            Add a tag
          </label>
          <Input
            id={`${uid}-tag`}
            value={draft}
            list={`${uid}-tags`}
            maxLength={MAX_TAG_LENGTH}
            placeholder="Add a tag"
            autoComplete="off"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            style={{ maxWidth: 240, minHeight: 38 }}
          />
          <datalist id={`${uid}-tags`}>
            {suggestions.filter((x) => !hasTag(list, x)).map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
          <Button variant="secondary" style={small} disabled={!cleanTag(draft)} pending={pending} onClick={add}>
            Add
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Adds a tag to, or removes it from, every device the filtered list shows. */
export function BulkTag({ search, count, filtered, suggestions }: { search: DeviceSearch; count: number; filtered: boolean; suggestions: string[] }) {
  const [tag, setTag] = useState("");
  const [running, setRunning] = useState<"add" | "remove" | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  const uid = useId();
  const run = (add: boolean) =>
    start(async () => {
      setRunning(add ? "add" : "remove");
      try {
        const r = await bulkTag(search, tag, add);
        if (r?.error) toast({ tone: "bad", message: r.error });
        else if (r?.ok) {
          toast({ tone: "ok", message: r.ok });
          setTag("");
        }
      } finally {
        setRunning(null);
      }
    });
  const ready = Boolean(cleanTag(tag)) && count > 0;
  return (
    <div style={s.stack(space.sm)}>
      <p style={{ ...s.small, margin: 0 }}>
        {filtered ? `Tag the ${count} device${count === 1 ? "" : "s"} the list shows now.` : "Filter the list first (search, type, subnet…), then tag every device it shows at once."}
      </p>
      <div style={{ ...s.row(space.sm), alignItems: "center" }}>
        <label htmlFor={`${uid}-bulk`} style={s.srOnly}>
          Tag
        </label>
        <Input id={`${uid}-bulk`} value={tag} list={`${uid}-bulk-tags`} maxLength={MAX_TAG_LENGTH} placeholder="Tag" autoComplete="off" onChange={(e) => setTag(e.target.value)} style={{ maxWidth: 220, minHeight: 38 }} />
        <datalist id={`${uid}-bulk-tags`}>
          {suggestions.map((x) => (
            <option key={x} value={x} />
          ))}
        </datalist>
        <Button variant="secondary" style={small} disabled={!ready || !filtered || pending} pending={running === "add"} onClick={() => run(true)}>
          Add to {count}
        </Button>
        <Button variant="ghost" style={small} disabled={!ready || pending} pending={running === "remove"} onClick={() => run(false)}>
          Remove from {count}
        </Button>
      </div>
    </div>
  );
}

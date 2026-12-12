"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/interactive";
import { color } from "@/ui/theme";
import type { FormState } from "../actions";
import { checkAddressFree } from "./ipam-actions";

/** "Check" next to a free address: pings it and says whether it's really free. */
export function CheckFree({ ip }: { ip: string }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<FormState>(null);
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <Button variant="ghost" style={{ minHeight: 32, padding: "4px 10px", fontSize: "0.82rem" }} pending={pending} aria-label={`Check whether ${ip} is free`} onClick={() => start(async () => setResult(await checkAddressFree(ip)))}>
        {pending ? "Checking…" : "Check"}
      </Button>
      {result ? (
        <span role="status" style={{ fontSize: "0.82rem", color: result.ok ? color.ok : color.bad }}>
          {result.ok ?? result.error}
        </span>
      ) : null}
    </span>
  );
}

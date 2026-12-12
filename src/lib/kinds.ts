/** Device types. Kept out of the DB schema module so client components can import it cheaply. */
export const DEVICE_KINDS = ["server", "vm", "hypervisor", "workstation", "firewall", "router", "switch", "ap", "storage", "ups", "printer", "phone", "iot", "unknown"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

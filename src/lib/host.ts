/**
 * How the portal refers to its server in help text. A Linux server is managed with
 * `sudo network-monitor …` (deploy/network-monitor); a Windows one with `network-monitor …` in
 * PowerShell run as administrator (deploy/windows/network-monitor.ps1).
 */
export const onWindows = process.platform === "win32";

/** The command to run on the server, e.g. hostCommand("setup-code"). */
export const hostCommand = (args: string) => (onWindows ? `network-monitor ${args}` : `sudo network-monitor ${args}`);

/** Where to run it: "on the server" or "in PowerShell as administrator on the server". */
export const hostWhere = onWindows ? "in PowerShell as administrator on the server" : "on the server";

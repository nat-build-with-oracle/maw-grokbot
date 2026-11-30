/**
 * maw grokbot desk — a native macOS window for Grok Bot: agents sidebar,
 * transcript with streaming replies, composer and send stages. Same CDP code
 * as `tui` (lib/dom.ts, lib/reply.ts), driven through lib/session.ts.
 *
 * A Bun server on 127.0.0.1 serves the UI (desk/web); a ~100-line AppKit shell
 * (desk/shell/GrokDesk.swift, built once with swiftc) is the window around it.
 * Loopback only — nothing is published or uploaded.
 */
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import type { CommandMeta, Log } from "../lib/command-types";
import { Session } from "../lib/session";
import { startDeskServer } from "../lib/desk-server";

export const meta: CommandMeta = {
  name: "desk",
  help: "desk [--port N] [--no-window] native macOS window: agents · transcript · composer",
  treeLines: [
    "desk [--port N] [--no-window]  native window over a local server (127.0.0.1:4777)",
    "                              --no-window serves only: open the printed URL yourself",
    "                              first run builds the window shell with swiftc (~10s)",
  ],
};

const ROOT = `${import.meta.dir}/..`;
const SHELL_SRC = `${ROOT}/desk/shell/GrokDesk.swift`;
const APP = `${ROOT}/desk/build/Grok Desk.app`;
const BIN = `${APP}/Contents/MacOS/GrokDesk`;
const ICON = `${ROOT}/desk/shell/AppIcon.icns`;

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Grok Desk</string>
  <key>CFBundleDisplayName</key><string>Grok Desk</string>
  <key>CFBundleIdentifier</key><string>dev.maw.grokdesk</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleExecutable</key><string>GrokDesk</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
`;

/** Build the .app once (and again when the Swift source is newer). */
function ensureShell(log: Log) {
  if (existsSync(BIN) && statSync(BIN).mtimeMs >= statSync(SHELL_SRC).mtimeMs) return;
  log("building the window shell (swiftc, first run only)…");
  mkdirSync(`${APP}/Contents/MacOS`, { recursive: true });
  mkdirSync(`${APP}/Contents/Resources`, { recursive: true });
  writeFileSync(`${APP}/Contents/Info.plist`, PLIST);
  copyFileSync(ICON, `${APP}/Contents/Resources/AppIcon.icns`);
  const out = Bun.spawnSync(["swiftc", "-O", "-o", BIN, SHELL_SRC], { stdout: "pipe", stderr: "pipe" });
  if (out.exitCode !== 0) throw new Error(`swiftc failed:\n${out.stderr.toString().slice(0, 1200)}`);
  Bun.spawnSync(["codesign", "--force", "--sign", "-", APP], { stdout: "ignore", stderr: "ignore" });
}

export async function run(log: Log, args: string[]): Promise<void | number> {
  const noWindow = args.includes("--no-window");
  const pi = args.indexOf("--port");
  const port = pi >= 0 ? Number(args[pi + 1]) : Number(process.env.GROKBOT_DESK_PORT ?? 4777);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port needs a port number");
  if (process.platform !== "darwin" && !noWindow) throw new Error("the native window is macOS only — use --no-window");
  if (!noWindow) ensureShell(log);

  const session = new Session();
  await session.start();
  const server = await startDeskServer(session, port);
  log(`desk server on ${server.url}`);

  const stop = Promise.withResolvers<void>();
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(sig, () => stop.resolve());
  let child: ReturnType<typeof Bun.spawn> | null = null;
  try {
    if (noWindow) {
      log("serving only (ctrl+c to stop)");
      await stop.promise;
    } else {
      child = Bun.spawn([BIN, server.url], { stdout: "ignore", stderr: "inherit" });
      await Promise.race([child.exited, stop.promise]);
    }
  } finally {
    child?.kill();
    session.stop();
    server.stop();
  }
}

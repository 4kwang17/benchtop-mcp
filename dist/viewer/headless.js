// Headless renderer for get_camera_view when no viewer tab is open: a hidden
// Chromium page (via playwright-core) loads the same viewer in render mode.
// No browser is downloaded here; we look for one that already exists.
import { existsSync, readdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
function playwrightCacheDirs() {
    const dirs = [];
    if (process.env.PLAYWRIGHT_BROWSERS_PATH)
        dirs.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
    const p = platform();
    if (p === "darwin")
        dirs.push(join(homedir(), "Library", "Caches", "ms-playwright"));
    else if (p === "win32")
        dirs.push(join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright"));
    else
        dirs.push(join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "ms-playwright"));
    return dirs;
}
/** Chromium builds installed by `npx playwright install chromium`, newest first. */
function playwrightChromiums() {
    const found = [];
    for (const dir of playwrightCacheDirs()) {
        if (!existsSync(dir))
            continue;
        const entries = readdirSync(dir)
            .filter((e) => /^chromium(_headless_shell)?-\d+$/.test(e))
            .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()));
        for (const e of entries) {
            const base = join(dir, e);
            const candidates = [
                join(base, "chrome-linux", "chrome"),
                join(base, "chrome-linux64", "chrome"),
                join(base, "chrome-headless-shell-linux64", "chrome-headless-shell"),
                join(base, "chrome-linux", "headless_shell"),
                join(base, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
                join(base, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
                join(base, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
                join(base, "chrome-headless-shell-mac-x64", "chrome-headless-shell"),
                join(base, "chrome-win", "chrome.exe"),
                join(base, "chrome-win64", "chrome.exe"),
                join(base, "chrome-headless-shell-win64", "chrome-headless-shell.exe"),
            ];
            for (const c of candidates)
                if (existsSync(c))
                    found.push(c);
        }
    }
    return found;
}
const SYSTEM_BROWSERS = {
    linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/bin/microsoft-edge"],
    darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    win32: [
        join(process.env["PROGRAMFILES"] ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
        join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
        join(process.env["LOCALAPPDATA"] ?? "", "Google", "Chrome", "Application", "chrome.exe"),
        join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
    ],
};
export function findBrowsers() {
    const out = [];
    const env = process.env.BENCHTOP_BROWSER;
    if (env)
        out.push({ executablePath: env, label: `BENCHTOP_BROWSER=${env}` });
    for (const p of playwrightChromiums())
        out.push({ executablePath: p, label: p });
    for (const p of SYSTEM_BROWSERS[platform()] ?? [])
        if (p && existsSync(p))
            out.push({ executablePath: p, label: p });
    return out;
}
export const NO_BROWSER_HELP = "No Chromium-based browser was found for headless rendering. Either open the live viewer (open_viewer tool) " +
    "so the tab renders camera images, install Google Chrome, or run `npx playwright install chromium` once " +
    "(or set BENCHTOP_BROWSER to a Chrome/Chromium executable).";
const GPU = ["--enable-gpu", "--ignore-gpu-blocklist"];
const GL_FLAGS = {
    default: GPU,
    egl: [...GPU, "--use-angle=gl-egl"],
    vulkan: [...GPU, "--use-angle=vulkan", "--enable-features=Vulkan"],
    swiftshader: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
};
/** GPU backends first (headless Linux needs ANGLE on EGL), software last. */
function glModes() {
    const want = process.env.BENCHTOP_GL;
    if (want === "swiftshader")
        return ["swiftshader"];
    const gpu = platform() === "linux" ? ["egl", "vulkan"] : ["default"];
    return want === "gpu" ? gpu : [...gpu, "swiftshader"];
}
export class HeadlessRenderer {
    browser = null;
    starting = null;
    info = "";
    /**
     * Opens `url` in a hidden page and resolves once `ready()` reports a WebGL
     * renderer connected. Tries the GPU first, then SwiftShader.
     */
    ensure(url, ready) {
        if (this.browser)
            return Promise.resolve();
        this.starting ??= this.launch(url, ready).finally(() => (this.starting = null));
        return this.starting;
    }
    async launch(url, ready) {
        const { chromium } = await import("playwright-core");
        const browsers = findBrowsers();
        if (browsers.length === 0)
            throw new Error(NO_BROWSER_HELP);
        const modes = glModes();
        const errors = [];
        for (const b of browsers.slice(0, 3)) {
            for (const mode of modes) {
                let browser = null;
                try {
                    browser = (await chromium.launch({
                        executablePath: b.executablePath,
                        headless: true,
                        args: [...GL_FLAGS[mode], "--hide-scrollbars", "--mute-audio"],
                    }));
                    const page = await browser.newPage();
                    await page.setViewportSize({ width: 320, height: 240 });
                    await page.goto(`${url}?render=1`, { waitUntil: "load", timeout: 15000 });
                    if (await ready(15000)) {
                        this.browser = browser;
                        this.info = `${b.label} (${mode})`;
                        process.stderr.write(`[benchtop] headless renderer: ${this.info}\n`);
                        return;
                    }
                    errors.push(`${b.label} (${mode}): WebGL unavailable`);
                }
                catch (e) {
                    errors.push(`${b.label} (${mode}): ${e.message.split("\n")[0]}`);
                }
                await browser?.close().catch(() => { });
            }
        }
        throw new Error(`could not start a headless renderer. ${errors.join("; ")}. ${NO_BROWSER_HELP}`);
    }
    async close() {
        const b = this.browser;
        this.browser = null;
        await b?.close().catch(() => { });
    }
}
/** Open a URL in the user's browser, preferring Chrome. Never writes to stdout. */
export async function openInBrowser(url) {
    const { spawn } = await import("node:child_process");
    const p = platform();
    const tries = [];
    if (p === "darwin")
        tries.push(["open", ["-a", "Google Chrome", url]], ["open", [url]]);
    else if (p === "win32")
        tries.push(["cmd", ["/c", "start", "", "chrome", url]], ["cmd", ["/c", "start", "", url]]);
    else {
        for (const c of ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"])
            if (existsSync(c))
                tries.push([c, [url]]);
        tries.push(["xdg-open", [url]]);
    }
    for (const [cmd, args] of tries) {
        const ok = await new Promise((resolve) => {
            try {
                const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
                child.once("error", () => resolve(false));
                child.once("spawn", () => {
                    child.unref();
                    resolve(true);
                });
            }
            catch {
                resolve(false);
            }
        });
        if (ok)
            return `${cmd} ${args.join(" ")}`;
    }
    throw new Error(`could not launch a browser; open ${url} manually`);
}

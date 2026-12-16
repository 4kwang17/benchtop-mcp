import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
/** True when the module at `url` is the script node was started with (also through a symlinked bin). */
export function isEntry(url) {
    const script = process.argv[1];
    if (!script)
        return false;
    try {
        return url === pathToFileURL(realpathSync(script)).href;
    }
    catch {
        return false;
    }
}

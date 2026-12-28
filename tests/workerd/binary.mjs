// workerd as the lock file pins it. `nub ci --ignore-scripts` puts the program for this machine beside the package, which
// may be a link; the package's own script would need Node, or download it unchecked.
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";

export const workerdPackage = join(import.meta.dirname, "node_modules/workerd");
const platform = { linux: "linux", darwin: "darwin", win32: "windows" }[process.platform];
const arch = process.arch === "x64" ? "64" : process.arch;
export const workerdBinary = join(existsSync(workerdPackage) ? realpathSync(workerdPackage) : workerdPackage, `../@cloudflare/workerd-${platform}-${arch}/bin/workerd`);

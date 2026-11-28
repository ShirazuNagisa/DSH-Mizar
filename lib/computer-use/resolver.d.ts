import type { ComputerUseSdk } from './types.js';
/** A resolved package file path. */
type RequireLike = {
    resolve(specifier: string): string;
};
type ModuleExports = Record<string, unknown>;
type ImportModule = (url: string) => Promise<ModuleExports>;
/** Injection points for anchor and import tests. */
export interface ResolverOptions {
    /** Defaults to `process.execPath`. */
    readonly execPath?: string;
    /** Defaults to `process.resourcesPath` when the host defines it. */
    readonly resourcesPath?: string | null;
    /** Defaults to `createRequire`. */
    readonly createRequire?: (anchor: string | URL) => RequireLike;
    /** Defaults to dynamic `import()`. */
    readonly importModule?: ImportModule;
    /** Defaults to `process.argv[1]`; use `null` to disable the npm host anchor. */
    readonly argv1?: string | null;
    /** Defaults to `realpathSync`. */
    readonly realpath?: (path: string) => string;
}
/** A clear failure that never includes a token, proof, or client id. */
export declare class ComputerUseSdkError extends Error {
    readonly name = "ComputerUseSdkError";
    constructor(message: string);
}
/**
 * Candidate Electron `package.json` anchors, most specific first.
 *
 * The candidates are returned whether or not this process can stat them: inside
 * `app.asar` only Electron's patched `fs` can see the file, while
 * `createRequire` can still resolve through it. Ordinary npm anchors are
 * resolved separately by {@link resolveComputerUseSdk}.
 */
export declare function sdkAnchorPaths(options?: ResolverOptions): string[];
/**
 * Resolve and load the three verified exports.
 *
 * @param options - anchor and import seams.
 * @returns the loaded SDK plus the anchor that supplied it.
 * @throws {@link ComputerUseSdkError} when no anchor exposes all three exports.
 */
export declare function resolveComputerUseSdk(options?: ResolverOptions): Promise<ComputerUseSdk>;
export {};

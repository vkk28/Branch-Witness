/* tslint:disable */
/* eslint-disable */

export class RxEvalSession {
    free(): void;
    [Symbol.dispose](): void;
    get_value(path: string): string;
    constructor(xform_xml: string, today?: string | null, now?: string | null);
    recompute_json(): string;
    set_value(path: string, value: string): void;
}

/**
 * Replay a sequence of edit steps in a fresh rxeval Session and return JSON outcomes
 * for the requested watched paths (or all relevant paths when watch_paths_json is empty).
 */
export function replay_sequence_json(xform_xml: string, steps_json: string, watch_paths_json: string): string;

export function rxeval_version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_rxevalsession_free: (a: number, b: number) => void;
    readonly replay_sequence_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly rxeval_version: () => [number, number];
    readonly rxevalsession_get_value: (a: number, b: number, c: number) => [number, number];
    readonly rxevalsession_new: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly rxevalsession_recompute_json: (a: number) => [number, number, number, number];
    readonly rxevalsession_set_value: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;

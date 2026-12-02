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

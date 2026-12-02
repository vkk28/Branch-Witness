/**
 * Share-URL codec for CryptLock rooms: `#room=<base64url(JSON)>`.
 *
 * The decoder runs on untrusted input (any link a visitor clicks), so it validates every
 * field and rejects anything outside the modeled room format instead of guessing.
 */
import { CHAR_MAP } from "./presets.js";
import type { DungeonRoomSpec, TileKind } from "./types.js";

export const SHARE_HASH_KEY = "room";
const MAX_SIDE = 24;
const MIN_SIDE = 3;
const MAX_TOKEN_LENGTH = 8192;
const MILESTONE_VARS = ["hasRelic", "hasIronKey", "hasBrassKey", "leverOn"] as const;

const KIND_TO_CHAR: Record<string, string> = Object.fromEntries(
  Object.entries(CHAR_MAP).map(([ch, kind]) => [kind, ch])
);

interface SharePayloadV1 {
  v: 1;
  id: string;
  name: string;
  rows: string[];
  req: { ironKey: boolean; brassKey: boolean; lever: boolean; relic: boolean };
  ms: Array<[string, string, (typeof MILESTONE_VARS)[number]]>;
  k: number;
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error("Share token is not base64url");
  const b64 = token.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (token.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Strips control characters and clamps length for user-visible strings from a link. */
function cleanText(value: unknown, max: number, field: string): string {
  if (typeof value !== "string") throw new Error(`Share field "${field}" must be a string`);
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (cleaned.length === 0) throw new Error(`Share field "${field}" is empty`);
  return cleaned.slice(0, max);
}

export function encodeRoomShare(room: DungeonRoomSpec): string {
  const rows: string[] = [];
  for (let y = 0; y < room.height; y++) {
    let row = "";
    for (let x = 0; x < room.width; x++) {
      const ch = KIND_TO_CHAR[room.tiles[y * room.width + x]];
      if (!ch) throw new Error(`Tile "${room.tiles[y * room.width + x]}" has no share encoding`);
      row += ch;
    }
    rows.push(row);
  }
  const payload: SharePayloadV1 = {
    v: 1,
    id: room.id,
    name: room.name,
    rows,
    req: {
      ironKey: room.exitGateRequires.ironKey,
      brassKey: Boolean(room.exitGateRequires.brassKey),
      lever: room.exitGateRequires.lever,
      relic: room.exitGateRequires.relic,
    },
    ms: room.requiredMilestones.map((m) => [m.id, m.label, m.varName]),
    k: room.horizon ?? 10,
  };
  return toBase64Url(JSON.stringify(payload));
}

/** Decodes and validates a share token. Throws a descriptive Error on any invalid input. */
export function decodeRoomShare(token: string): DungeonRoomSpec {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) throw new Error("Share token length out of range");
  let raw: unknown;
  try {
    raw = JSON.parse(fromBase64Url(token));
  } catch (err) {
    throw new Error(`Share token is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!raw || typeof raw !== "object") throw new Error("Share payload must be an object");
  const p = raw as Partial<SharePayloadV1>;
  if (p.v !== 1) throw new Error("Unsupported share payload version");

  if (!Array.isArray(p.rows) || p.rows.length < MIN_SIDE || p.rows.length > MAX_SIDE) {
    throw new Error(`Room height must be ${MIN_SIDE}..${MAX_SIDE}`);
  }
  const width = typeof p.rows[0] === "string" ? p.rows[0].length : 0;
  if (width < MIN_SIDE || width > MAX_SIDE) throw new Error(`Room width must be ${MIN_SIDE}..${MAX_SIDE}`);
  const tiles: TileKind[] = [];
  for (const row of p.rows) {
    if (typeof row !== "string" || row.length !== width) throw new Error("Every room row must have the same width");
    for (const ch of row) {
      const kind = CHAR_MAP[ch];
      if (!kind) throw new Error(`Unknown tile character "${ch}"`);
      tiles.push(kind);
    }
  }
  const count = (k: TileKind) => tiles.filter((t) => t === k).length;
  if (count("start") !== 1) throw new Error("A shared room needs exactly one Start tile");
  if (count("exit") !== 1) throw new Error("A shared room needs exactly one Exit tile");
  for (const k of ["iron_key", "brass_key", "relic", "lever"] as const) {
    if (count(k) > 1) throw new Error(`At most one ${k} tile is supported`);
  }

  const req = p.req;
  if (!req || typeof req !== "object") throw new Error("Missing Exit Gate requirements");
  for (const f of ["ironKey", "brassKey", "lever", "relic"] as const) {
    if (typeof req[f] !== "boolean") throw new Error(`Requirement "${f}" must be boolean`);
  }

  if (!Array.isArray(p.ms) || p.ms.length > 4) throw new Error("Milestones must be an array of at most 4 entries");
  const requiredMilestones = p.ms.map((entry, i) => {
    if (!Array.isArray(entry) || entry.length !== 3) throw new Error(`Milestone ${i} is malformed`);
    const varName = entry[2];
    if (!MILESTONE_VARS.includes(varName)) throw new Error(`Milestone ${i} has unsupported flag "${String(varName)}"`);
    return {
      id: cleanText(entry[0], 48, "milestone id").replace(/[^A-Za-z0-9_-]/g, "_"),
      label: cleanText(entry[1], 120, "milestone label"),
      varName,
    };
  });

  const k = p.k;
  if (typeof k !== "number" || !Number.isInteger(k) || k < 1 || k > 16) throw new Error("Horizon K must be an integer 1..16");

  const id = cleanText(p.id, 64, "id").replace(/[^A-Za-z0-9_-]/g, "_");
  return {
    id: id.startsWith("shared-") ? id : `shared-${id}`,
    name: cleanText(p.name, 80, "name"),
    subtitle: "Shared room (decoded from link; proofs recomputed locally)",
    description: "A room loaded from a share link. Z3 re-proves it in this browser; nothing is trusted from the link but the layout.",
    width,
    height: p.rows.length,
    tiles,
    exitGateRequires: { ironKey: req.ironKey, brassKey: req.brassKey, lever: req.lever, relic: req.relic },
    requiredMilestones,
    horizon: k,
  };
}

/** Builds `#room=<token>`. */
export function roomShareHash(room: DungeonRoomSpec): string {
  return `#${SHARE_HASH_KEY}=${encodeRoomShare(room)}`;
}

/** Reads a room from `location.hash`; returns null when absent, throws when present but invalid. */
export function roomFromHash(hash: string): DungeonRoomSpec | null {
  const body = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(body);
  const token = params.get(SHARE_HASH_KEY);
  if (!token) return null;
  return decodeRoomShare(token);
}

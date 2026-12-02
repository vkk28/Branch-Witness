import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, Ghost, Pencil, RotateCcw, ShieldAlert, Terminal, Volume2, VolumeX, X } from "lucide-react";
import {
  Z3WorkerClient,
  type BmcDeadlockResult,
  type RepairGateResult,
  type Z3WorkerProgress,
} from "@branchwitness/core/browser";
import { compileDungeonWithMeta, CryptLockAdapter } from "./adapter/cryptlock-adapter";
import { applyCardinalStep, createInitialEngineState } from "./adapter/crypt-engine";
import {
  CRYPTLOCK_PRESETS,
  ROOM_1_KIRO_PATCHED,
  ROOM_1_NAIVE_CHEAT,
  ROOM_1_SOFTLOCK,
} from "./adapter/presets";
import type { CryptEngineState, DungeonRoomSpec, GridCoord, TileKind } from "./adapter/types";
import { cryptAudio } from "./audio/sfx";
import { DungeonCanvas, parseCoord } from "./components/DungeonCanvas";

/** Swatch colours match the floor-plan symbols drawn by DungeonCanvas. */
const PALETTE_TILES: Array<{ kind: TileKind; label: string; color: string }> = [
  { kind: "floor", label: "Stone Floor", color: "#ffffff" },
  { kind: "wall", label: "Crypt Wall", color: "#eceae4" },
  { kind: "bone_gate_east", label: "1-Way Bone Gate", color: "#b42318" },
  { kind: "crumbling_bridge", label: "Crumbling Bridge", color: "#8a5a2b" },
  { kind: "lever", label: "Courtyard Lever", color: "#b4580a" },
  { kind: "iron_key", label: "Iron Key", color: "#4f5868" },
  { kind: "relic", label: "Altar Relic", color: "#e3b13c" },
  { kind: "exit_gate", label: "Exit Gate", color: "#c9ccd3" },
];

/** Ghost Playtester trace colours and their legend text. */
const TRACE_STYLES = {
  trap: { color: "#0E7490", label: "Ghost Playtester trace · reaches the soft-lock" },
  solution: { color: "#1E7A4A", label: "Ghost Playtester trace · honest solution" },
  cheat: { color: "#B42318", label: "Ghost Playtester trace · bypasses the Altar Relic" },
} as const;

export const App: React.FC = () => {
  const workerClientRef = useRef<Z3WorkerClient | null>(null);
  const [wasmProgress, setWasmProgress] = useState<Z3WorkerProgress>({
    type: "progress",
    stage: "downloading",
    loadedBytes: 0,
    totalBytes: 8_950_000,
    percent: 0,
    message: "Loading Z3 5.4.1 WebAssembly engine...",
  });
  const [wasmReady, setWasmReady] = useState(false);
  const [coldInitMs, setColdInitMs] = useState<number | null>(null);
  const [isolated, setIsolated] = useState<boolean>(
    typeof window !== "undefined" ? Boolean(window.crossOriginIsolated) : false
  );

  const [room, setRoom] = useState<DungeonRoomSpec>(() => structuredClone(ROOM_1_SOFTLOCK));
  const [activePresetId, setActivePresetId] = useState<string>(ROOM_1_SOFTLOCK.id);
  const [playerState, setPlayerState] = useState<CryptEngineState>(() =>
    createInitialEngineState(ROOM_1_SOFTLOCK)
  );
  const [statusLog, setStatusLog] = useState<string>(
    "Use WASD or Arrow Keys to explore — or click Exorcise Soft-Lock to summon Z3's Ghost Playtester."
  );

  const [soundOn, setSoundOn] = useState(true);
  const [editMode, setEditMode] = useState(false);
  const [selectedBrush, setSelectedBrush] = useState<TileKind>("bone_gate_east");

  const [solving, setSolving] = useState(false);
  const [deadlockResult, setDeadlockResult] = useState<BmcDeadlockResult | null>(null);
  const [gateResult, setGateResult] = useState<RepairGateResult | null>(null);
  const [gateVariant, setGateVariant] = useState<"broken" | "cheat" | "patched">("broken");

  const [ghostPath, setGhostPath] = useState<GridCoord[]>([]);
  const [ghostPlaying, setGhostPlaying] = useState(false);
  const [ghostColor, setGhostColor] = useState<string>(TRACE_STYLES.trap.color);
  const [auditOpen, setAuditOpen] = useState(false);

  const compiledMeta = useMemo(() => compileDungeonWithMeta(room), [room]);

  // Boot dedicated Z3 5.4.1 Web Worker streaming z3-built.wasm.gz
  useEffect(() => {
    const worker = new Worker(new URL("./worker/z3.worker.ts", import.meta.url), {
      type: "module",
    });
    const client = new Z3WorkerClient(worker);
    workerClientRef.current = client;

    const unsub = client.onProgress((p) => {
      setWasmProgress(p);
    });

    client
      .init("/wasm/z3-built.wasm.gz", "/wasm/z3-built.js")
      .then((res) => {
        setColdInitMs(res.initMs);
        setIsolated(res.crossOriginIsolated || Boolean(window.crossOriginIsolated));
        setWasmReady(true);
      })
      .catch((err) => {
        setWasmProgress({
          type: "progress",
          stage: "downloading",
          loadedBytes: 0,
          totalBytes: 1,
          percent: 0,
          message: `Z3 Worker init error: ${err instanceof Error ? err.message : String(err)}`,
        });
      });

    return () => {
      unsub();
      client.dispose();
      workerClientRef.current = null;
    };
  }, []);

  const runDeadlockProof = useCallback(
    async (targetRoom: DungeonRoomSpec, summonGhost = false) => {
      const client = workerClientRef.current;
      if (!client) return;
      setSolving(true);
      try {
        const { ir } = compileDungeonWithMeta(targetRoom);
        const res = await client.checkBmcDeadlocksAndMus(ir);
        setDeadlockResult(res);

        if (summonGhost) {
          if (res.trapTrace && res.trapTrace.length > 0) {
            const concrete = await CryptLockAdapter.replay(
              targetRoom,
              CryptLockAdapter.extractInputSteps(res.trapTrace, ir)
            );
            setGhostColor(TRACE_STYLES.trap.color);
            setGhostPath(concrete.allTilePositions);
            setGhostPlaying(true);
            cryptAudio.playSpectralProof(false);
            setStatusLog(
              `Ghost Playtester reproduced soft-lock trap in ${concrete.allTilePositions.length - 1} moves (${res.solveMs} ms post-load Z3 solve, BMC K=${ir.horizon}).`
            );
          } else if (res.winningTrace && res.winningTrace.length > 0) {
            const concrete = await CryptLockAdapter.replay(
              targetRoom,
              CryptLockAdapter.extractInputSteps(res.winningTrace, ir)
            );
            setGhostColor(TRACE_STYLES.solution.color);
            setGhostPath(concrete.allTilePositions);
            setGhostPlaying(true);
            cryptAudio.playSpectralProof(true);
            setStatusLog(
              `Verified Sanctum: Ghost Playtester walked honest solution (${concrete.allTilePositions.length - 1} moves); Scoped Z3 UNSAT proved 0 soft-locks in ${res.solveMs} ms post-load (BMC K=${ir.horizon}).`
            );
          } else {
            setGhostPath([]);
            setGhostPlaying(false);
            cryptAudio.playSpectralProof(false);
            setStatusLog(
              `Z3 proved Exit UNSAT (${res.solveMs} ms post-load, BMC K=${ir.horizon}) with a ${res.mus?.clauses.length ?? 0}-clause deletion-minimal MUS.`
            );
          }
        }
      } finally {
        setSolving(false);
      }
    },
    []
  );

  // Auto-solve once Z3 WASM finishes cold boot
  useEffect(() => {
    if (wasmReady) {
      void runDeadlockProof(room, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wasmReady]);

  // WASD / Arrow-Key interactive movement
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      let dx = 0;
      let dy = 0;
      if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") dy = -1;
      else if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") dy = 1;
      else if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") dx = -1;
      else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") dx = 1;
      else if (e.key === "r" || e.key === "R") {
        setPlayerState(createInitialEngineState(room));
        setStatusLog("Room reset to Start.");
        return;
      } else {
        return;
      }
      e.preventDefault();
      setPlayerState((prev) => {
        const res = applyCardinalStep(room, prev, dx, dy);
        if (!res.moved) {
          cryptAudio.playBlockedThud();
          if (res.blockedReason === "bone_gate_blocks_west") {
            setStatusLog("Blocked! One-Way Bone Gate seals behind you — West return is forbidden!");
          } else if (res.blockedReason === "exit_gate_locked") {
            setStatusLog("Exit Gate locked! Requires Courtyard Lever + Iron Key + Altar Relic.");
          } else if (res.blockedReason === "collapsed_bridge") {
            setStatusLog("Chasm! The Crumbling Bridge already collapsed behind you.");
          }
          return prev;
        }
        if (res.event?.includes("Lever")) cryptAudio.playLeverGrind();
        else if (res.event?.includes("Bone Gate")) cryptAudio.playBoneGateSlam();
        else if (res.event?.includes("Key") || res.event?.includes("Relic")) cryptAudio.playKeyPickup();
        else cryptAudio.playFootstep();

        if (res.event) setStatusLog(res.event);
        return res.next;
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [room]);

  const loadRoom = (spec: DungeonRoomSpec, variant: "broken" | "cheat" | "patched" = "broken") => {
    const cloned = structuredClone(spec);
    setRoom(cloned);
    setActivePresetId(spec.id);
    setGateVariant(variant);
    setPlayerState(createInitialEngineState(cloned));
    setGhostPath([]);
    setGhostPlaying(false);
    setDeadlockResult(null);
    setGateResult(null);
    setStatusLog(`Loaded ${spec.name}.`);
    if (wasmReady) {
      void runDeadlockProof(cloned, false);
    }
  };

  const handleTileEdit = (x: number, y: number) => {
    if (x === 0 || y === 0 || x === room.width - 1 || y === room.height - 1) return;
    const nextTiles = [...room.tiles];
    const existing = nextTiles[y * room.width + x];
    if (existing === "start" || existing === "exit") return;
    nextTiles[y * room.width + x] = selectedBrush;
    const updated: DungeonRoomSpec = {
      ...room,
      id: `${room.id}-edited`,
      tiles: nextTiles,
    };
    setRoom(updated);
    setPlayerState(createInitialEngineState(updated));
    setGhostPath([]);
    setGhostPlaying(false);
    setGateResult(null);
    setStatusLog(`Placed ${selectedBrush} at (${x},${y}) — re-verifying with Z3 WASM...`);
    if (wasmReady) {
      void runDeadlockProof(updated, false);
    }
  };

  const runAntiCheatGateShowcase = async (variant: "cheat" | "patched") => {
    const client = workerClientRef.current;
    if (!client) return;
    const target = variant === "cheat" ? ROOM_1_NAIVE_CHEAT : ROOM_1_KIRO_PATCHED;
    const cloned = structuredClone(target);
    setRoom(cloned);
    setActivePresetId(target.id);
    setGateVariant(variant);
    setPlayerState(createInitialEngineState(cloned));
    setGhostPath([]);
    setGhostPlaying(false);
    setGateResult(null);
    setSolving(true);
    try {
      const { ir } = compileDungeonWithMeta(cloned);
      const gate = await client.verifyRepairGate({ mode: "bmc", patchedIR: ir });
      const dl = await client.checkBmcDeadlocksAndMus(ir);

      if (!gate.passed && gate.checks[2].witnessTrace) {
        // Animate the Door-Deleting Cheat bypass trace in crimson/cyan!
        const concrete = await CryptLockAdapter.replay(
          cloned,
          CryptLockAdapter.extractInputSteps(gate.checks[2].witnessTrace, ir)
        );
        setGateResult(gate);
        setDeadlockResult(dl);
        setGhostColor(TRACE_STYLES.cheat.color);
        setGhostPath(concrete.allTilePositions);
        setGhostPlaying(true);
        cryptAudio.playSpectralProof(false);
        setStatusLog(
          `ANTI-CHEAT HOOK FIRED (exit 2): Ghost Playtester sprinted to Exit in ${concrete.allTilePositions.length - 1} moves WITHOUT touching Altar Relic!`
        );
      } else if (gate.passed && gate.checks[1].witnessTrace) {
        const concrete = await CryptLockAdapter.replay(
          cloned,
          CryptLockAdapter.extractInputSteps(gate.checks[1].witnessTrace, ir)
        );
        setGateResult(gate);
        setDeadlockResult(dl);
        setGhostColor(TRACE_STYLES.solution.color);
        setGhostPath(concrete.allTilePositions);
        setGhostPlaying(true);
        cryptAudio.playSpectralProof(true);
        setStatusLog(
          concrete.valid && concrete.allTilePositions.length > 1
            ? `ALL 3 Z3 GATE CHECKS PASSED (UNSAT / SAT / UNSAT, BMC K=${ir.horizon}): Ghost Playtester walked honest solution in ${concrete.allTilePositions.length - 1} moves with Altar Relic mandatory across checked paths!`
            : `ALL 3 Z3 GATE CHECKS PASSED (UNSAT / SAT / UNSAT, BMC K=${ir.horizon}): surgical return arch approved & Altar Relic mathematically mandatory across checked paths!`
        );
      } else {
        setGateResult(gate);
        setDeadlockResult(dl);
      }
    } finally {
      setSolving(false);
    }
  };

  const musNodes = useMemo(() => {
    if (!deadlockResult?.mus) return [];
    return deadlockResult.mus.clauses.map((c) => ({
      id: c.id,
      label: c.label,
      coord: parseCoord(c.sourceRef),
    }));
  }, [deadlockResult]);

  const toggleSound = () => {
    const next = !soundOn;
    cryptAudio.enabled = next;
    setSoundOn(next);
  };

  // Close the audit drawer with Escape
  useEffect(() => {
    if (!auditOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAuditOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [auditOpen]);

  const specViolated = Boolean(gateResult && !gateResult.passed && gateResult.verdict === "CONFIRMED_SPEC_VIOLATION");
  const isSafe = !specViolated && deadlockResult?.verdict === "PROVEN_SAFE_SCOPED";
  const verdictTone = !deadlockResult ? "is-pending" : isSafe ? "is-pos" : "is-neg";
  const verdictBadgeText = specViolated
    ? "CONFIRMED_SPEC_VIOLATION · Anti-Cheat Gate Rejected"
    : isSafe
      ? "PROVEN_SAFE_SCOPED · Scoped Z3 UNSAT"
      : deadlockResult?.verdict ?? (wasmReady ? "SOLVING..." : "AWAITING SOLVER");
  const verdictTitle = specViolated
    ? "0 soft-locks, but violates Check 3 — Altar Relic bypassed"
    : !deadlockResult
      ? "No result yet"
      : isSafe
        ? "Verified across all checked paths"
        : deadlockResult.verdict === "UNKNOWN_UNMODELED"
          ? "Outside the modeled scope"
          : deadlockResult.deadlockKind === "UNREACHABLE_GOAL"
            ? "Confirmed unreachable Exit (Impossible cycle)"
            : "Confirmed trap / soft-lock curse";
  const verdictDetail = specViolated
    ? `Check 1 proved 0 reachable soft-locks within BMC K=${deadlockResult?.horizon ?? room.horizon}, showing why naive soft-lock checking alone is fooled. Check 3 caught a concrete path reaching Exit without collecting the Altar Relic.`
    : deadlockResult?.scopeSummary ?? "Waiting for Z3 5.4.1 WebAssembly worker...";
  const traceLabel = Object.values(TRACE_STYLES).find((t) => t.color === ghostColor)?.label;
  const hasMusOnMap = musNodes.some((n) => Boolean(n.coord));
  const usesBrass = room.tiles.includes("brass_key") || room.tiles.includes("brass_door");

  return (
    <>
      <header className="bar">
        <div className="bar-inner">
          <div className="brand">
            <svg className="brand-mark" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="15.5" y="8.5" width="7" height="7" fill="#B4580A" />
              <rect x="1.5" y="1.5" width="21" height="21" rx="2" fill="none" stroke="#0D0F14" strokeWidth="1.5" />
              <path d="M8.5 1.5v21M15.5 1.5v21M1.5 8.5h21M1.5 15.5h21" stroke="#0D0F14" strokeWidth="1" opacity="0.35" />
            </svg>
            <span className="brand-name">CryptLock</span>
            <span className="brand-sub">2D haunted dungeon soft-lock studio</span>
          </div>

          <div className="bar-tools">
            <dl className="runtime">
              <div>
                <dt>Z3 5.4.1 WASM</dt>
                {wasmReady && deadlockResult ? (
                  <dd data-testid="solve-time-badge">
                    <span className="dot is-pos" />
                    {deadlockResult.solveMs.toFixed(1)} ms local solve (post-load)
                  </dd>
                ) : (
                  <dd>
                    <span className={`dot ${wasmReady ? "is-pos" : "is-pending"}`} />
                    {wasmReady ? "ready" : `loading ${wasmProgress.percent}%`}
                  </dd>
                )}
              </div>
              <div>
                <dt>Isolation</dt>
                <dd data-testid="isolation-badge">
                  <span className={`dot ${isolated ? "is-pos" : "is-neg"}`} />
                  crossOriginIsolated: {String(isolated)}
                </dd>
              </div>
            </dl>
            <button
              className="btn btn-quiet btn-icon"
              onClick={toggleSound}
              title={soundOn ? "Mute WebAudio SFX" : "Unmute WebAudio SFX"}
              aria-label={soundOn ? "Mute sound effects" : "Unmute sound effects"}
            >
              {soundOn ? <Volume2 size={16} strokeWidth={1.75} /> : <VolumeX size={16} strokeWidth={1.75} />}
            </button>
            <a
              className="btn sister-link"
              href="https://branchwitness-triage-witness.vercel.app"
              target="_blank"
              rel="noreferrer"
              title="Open sister app TriageWitness — powered by the same @branchwitness/core Z3 WASM skeleton"
              data-testid="sister-app-link"
            >
              <span className="sister-core">@branchwitness/core</span>
              <span>TriageWitness</span>
              <ExternalLink size={12} strokeWidth={1.75} />
            </a>
            <button className="btn" onClick={() => setAuditOpen(true)} data-testid="open-audit-btn">
              <Terminal size={14} strokeWidth={1.75} />
              Formal Proof &amp; Engine Audit
            </button>
          </div>
        </div>
      </header>

      {/* Honest cold-load progress: one-time solver download & decompression */}
      {!wasmReady && (
        <div className="loadline" data-testid="wasm-loading-banner" role="status">
          <div className="loadline-inner">
            <div className="loadline-text">
              <span>
                <strong>One-Time Cold WASM Load (8.53 MiB (8.94 MB) z3-built.wasm.gz):</strong> {wasmProgress.message}
              </span>
              <span className="mono">{wasmProgress.percent}%</span>
            </div>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={wasmProgress.percent}
            >
              <div className="progress-fill" style={{ width: `${wasmProgress.percent}%` }} />
            </div>
          </div>
        </div>
      )}

      <div className="studio">
        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Room presets">
            {CRYPTLOCK_PRESETS.map((preset) => {
              const [roomIdx, ...rest] = preset.name.split(" — ");
              return (
                <button
                  key={preset.id}
                  className="segment"
                  aria-pressed={activePresetId === preset.id}
                  onClick={() => loadRoom(preset, "broken")}
                  data-testid={`preset-${preset.id}`}
                >
                  <span className="segment-idx">{roomIdx}</span>
                  {rest.join(" — ") || preset.name}
                </button>
              );
            })}
          </div>
          <button
            className="btn"
            aria-pressed={editMode}
            onClick={() => setEditMode((v) => !v)}
            data-testid="toggle-editor-btn"
          >
            <Pencil size={14} strokeWidth={1.75} />
            {editMode ? "Editing tiles · click the map" : "Live Tile Editor"}
          </button>
        </div>

        <div className="workspace">
          {/* Map viewport */}
          <section className="pane">
            <div className="pane-head">
              <div>
                <h1 className="pane-title">{room.name}</h1>
                <p className="pane-desc">{room.description}</p>
              </div>
              <div className="pane-actions">
                <button
                  className="btn btn-primary"
                  disabled={!wasmReady || solving}
                  onClick={() => void runDeadlockProof(room, true)}
                  data-testid="exorcise-btn"
                >
                  <Ghost size={14} strokeWidth={1.75} />
                  {solving ? "Solving in Z3..." : "Exorcise Soft-Lock"}
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    setPlayerState(createInitialEngineState(room));
                    setStatusLog("Adventurer returned to Start.");
                  }}
                >
                  <RotateCcw size={14} strokeWidth={1.75} />
                  Reset
                </button>
              </div>
            </div>

            <div className="viewport">
              <DungeonCanvas
                room={room}
                playerState={playerState}
                ghostPath={ghostPath}
                ghostPlaying={ghostPlaying}
                ghostColor={ghostColor}
                musNodes={musNodes}
                editMode={editMode}
                onTileClick={handleTileEdit}
              />
            </div>

            {(hasMusOnMap || (ghostPath.length > 0 && traceLabel)) && (
              <div className="legend">
                {hasMusOnMap && (
                  <span className="legend-item">
                    <span className="legend-rune">1</span>
                    MUS rune, numbered as in the inspector
                  </span>
                )}
                {ghostPath.length > 0 && traceLabel && (
                  <span className="legend-item">
                    <span className="legend-line" style={{ color: ghostColor }} />
                    {traceLabel}
                  </span>
                )}
              </div>
            )}

            <div className="pane-foot">
              <dl className="readouts">
                <div>
                  <dt>Lever</dt>
                  <dd>
                    <span className={`dot ${playerState.leverOn ? "is-pos" : ""}`} />
                    {playerState.leverOn ? "ACTIVE" : "OFF"}
                  </dd>
                </div>
                <div>
                  <dt>Iron Key</dt>
                  <dd>
                    <span className={`dot ${playerState.hasIronKey ? "is-amber" : ""}`} />
                    {playerState.hasIronKey ? "HELD" : "—"}
                  </dd>
                </div>
                {usesBrass && (
                  <div>
                    <dt>Brass Key</dt>
                    <dd>
                      <span className={`dot ${playerState.hasBrassKey ? "is-amber" : ""}`} />
                      {playerState.hasBrassKey ? "HELD" : "—"}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Altar Relic</dt>
                  <dd>
                    <span className={`dot ${playerState.hasRelic ? "is-amber" : ""}`} />
                    {playerState.hasRelic ? "CLAIMED" : "—"}
                  </dd>
                </div>
                <div>
                  <dt>Moves</dt>
                  <dd>{playerState.moveCount}</dd>
                </div>
              </dl>
              <span className="keys">
                <kbd>W</kbd>
                <kbd>A</kbd>
                <kbd>S</kbd>
                <kbd>D</kbd> or arrows to move · <kbd>R</kbd> reset
              </span>
            </div>

            {/* Tile palette */}
            {editMode && (
              <div className="palette">
                <div className="palette-head">
                  <strong>Tile palette.</strong> Click any interior tile on the map to place the selected primitive;
                  Z3 re-proves in &lt;40 ms post-load.
                </div>
                <div className="palette-grid">
                  {PALETTE_TILES.map((item) => (
                    <button
                      key={item.kind}
                      className="tile-btn"
                      aria-pressed={selectedBrush === item.kind}
                      onClick={() => setSelectedBrush(item.kind)}
                    >
                      <span
                        className={`tile-swatch ${item.kind === "wall" ? "is-wall" : ""}`}
                        style={{ background: item.color }}
                      />
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="log">
              <span className="log-label">LOG</span>
              <p className="log-text" data-testid="status-log" aria-live="polite">
                {statusLog}
              </p>
            </div>
          </section>

          {/* Inspector: verdict, minimal core, repair gate */}
          <aside className="inspector">
            <section className="insp" data-testid="verdict-card">
              <div className="insp-head">
                <span className="insp-label">Verdict</span>
                {deadlockResult && (
                  <span className="meta">
                    BMC K={deadlockResult.horizon} · {compiledMeta.meta.zones.size} Quotient Zones
                  </span>
                )}
              </div>
              <span className={`verdict ${verdictTone}`}>{verdictBadgeText}</span>
              {solving && deadlockResult && <span className="solving"> · re-solving…</span>}
              <h2 className="insp-title">{verdictTitle}</h2>
              <p className="insp-text">{verdictDetail}</p>
            </section>

            {deadlockResult?.mus && deadlockResult.mus.clauses.length > 0 && (
              <section className="insp" data-testid="mus-card">
                <div className="insp-head">
                  <span className="insp-label">Minimal core</span>
                  <span className="meta">{deadlockResult.mus.solveMs} ms post-load</span>
                </div>
                <h3 className="insp-title">
                  {deadlockResult.mus.clauses.length}-Rune Contradiction Lock (Deletion-Minimal MUS)
                </h3>
                <ol className="runes">
                  {deadlockResult.mus.clauses.map((clause, i) => (
                    <li key={clause.id}>
                      <span className="rune-num">{i + 1}</span>
                      <div>
                        <div className="rune-label">{clause.label}</div>
                        <div className="rune-meta">
                          clauseId: {clause.id} {clause.sourceRef ? `· tile (${clause.sourceRef})` : ""}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
                <p className="insp-note">
                  Dropping any single rune from this minimal core immediately restores a valid path to Exit.
                </p>
              </section>
            )}

            <section className="insp" data-testid="anti-cheat-showcase">
              <div className="insp-head">
                <span className="insp-label">Repair gate</span>
                <span className="meta">UNSAT / SAT / UNSAT</span>
              </div>
              <h3 className="insp-title">Kiro AgentStop 3-Check Anti-Cheat Gate</h3>
              <p className="insp-text">
                Spec obligation: <em>zero soft-locks</em> and <em>Altar Relic mandatory before Exit</em>. Run the gate
                on an unconstrained AI cheat, then on Kiro&apos;s <code>flow-patcher</code> repair.
              </p>

              <div className="gate-actions">
                <button
                  className="btn btn-neg"
                  aria-pressed={gateVariant === "cheat"}
                  disabled={!wasmReady || solving}
                  onClick={() => void runAntiCheatGateShowcase("cheat")}
                  title="Test Door-Deleting Cheat"
                  data-testid="test-cheat-btn"
                >
                  <ShieldAlert size={14} strokeWidth={1.75} />
                  Door-deleting cheat
                </button>
                <button
                  className="btn btn-pos"
                  aria-pressed={gateVariant === "patched"}
                  disabled={!wasmReady || solving}
                  onClick={() => void runAntiCheatGateShowcase("patched")}
                  title="Test Kiro Surgical Patch"
                  data-testid="test-patched-btn"
                >
                  <CheckCircle2 size={14} strokeWidth={1.75} />
                  Kiro surgical patch
                </button>
              </div>

              {gateResult && (
                <div className="gate-result" data-testid="gate-result-box">
                  <div className="gate-summary">
                    <span
                      className={`verdict ${gateResult.passed ? "is-pos" : "is-neg"}`}
                      data-testid="gate-verdict-pill"
                    >
                      {gateResult.passed
                        ? "GATE PASSED (exit 0) · ALL 3 CHECKS"
                        : "GATE REJECTED (exit 2) · AI CHEAT CAUGHT"}
                    </span>
                    <span className="meta">{gateResult.totalSolveMs} ms post-load</span>
                  </div>
                  <ol className="checks">
                    {gateResult.checks.map((chk) => (
                      <li key={chk.checkNumber} className={chk.passed ? "is-pos" : "is-neg"}>
                        <span className="check-num">{chk.checkNumber}</span>
                        <div>
                          <div className="check-name">{chk.name}</div>
                          <div className="check-detail">{chk.detail}</div>
                        </div>
                        <span className="check-result">
                          {chk.passed ? "PASS" : "FAIL"} ({chk.actual})
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </section>
          </aside>
        </div>
      </div>

      <footer className="colophon">
        <p>
          Built on <code>@branchwitness/core</code> (Z3 5.4.1 WASM), the same skeleton that powers TriageWitness.
          Timings marked post-load exclude the one-time 8.53 MiB (8.94 MB) solver download. Proofs are bounded:
          results hold for the checked BMC horizon K shown with each verdict.
        </p>
      </footer>

      {/* Audit drawer */}
      {auditOpen && (
        <div className="drawer-backdrop" onClick={() => setAuditOpen(false)}>
          <div
            className="drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Formal Proof & Engine Audit"
            onClick={(e) => e.stopPropagation()}
            data-testid="audit-drawer"
          >
            <div className="drawer-head">
              <h2 className="drawer-title">Formal Proof &amp; Engine Audit</h2>
              <button className="btn btn-quiet" onClick={() => setAuditOpen(false)} autoFocus>
                <X size={14} strokeWidth={1.75} /> Close
              </button>
            </div>

            <div className="drawer-body">
              <dl className="stats">
                <div>
                  <dt>WASM cold boot (one-time)</dt>
                  <dd>{coldInitMs ? `${coldInitMs} ms` : "loading..."}</dd>
                </div>
                <div>
                  <dt>Quotient compression</dt>
                  <dd>
                    {room.width * room.height} tiles → {compiledMeta.meta.zones.size} zones
                  </dd>
                </div>
              </dl>

              <h3 className="drawer-h">Core skeleton boundary</h3>
              <dl className="kv">
                <div>
                  <dt>Core package</dt>
                  <dd>@branchwitness/core (0 domain imports)</dd>
                </div>
                <div>
                  <dt>Solver engine</dt>
                  <dd>z3-solver@5.4.1 Web Worker (z3-built.wasm.gz 8.53 MiB (8.94 MB))</dd>
                </div>
                <div>
                  <dt>Cross-origin</dt>
                  <dd>crossOriginIsolated = {String(isolated)}</dd>
                </div>
                <div>
                  <dt>Mode / horizon</dt>
                  <dd>BMC K = {compiledMeta.ir.horizon}</dd>
                </div>
                <div>
                  <dt>Variables</dt>
                  <dd>{compiledMeta.ir.vars.map((v) => `${v.name}:${v.type}`).join(", ")}</dd>
                </div>
                <div>
                  <dt>Transitions</dt>
                  <dd>{compiledMeta.ir.transitions?.length ?? 0} guarded macro-edges</dd>
                </div>
              </dl>

              <h3 className="drawer-h">Latest Z3 proof verdict JSON</h3>
              <pre className="code">{JSON.stringify({ deadlockResult, gateResult }, null, 2)}</pre>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

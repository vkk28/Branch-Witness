import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Flame,
  Ghost,
  Hammer,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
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

const PALETTE_TILES: Array<{ kind: TileKind; label: string; color: string }> = [
  { kind: "floor", label: "Stone Floor", color: "#334155" },
  { kind: "wall", label: "Crypt Wall", color: "#64748b" },
  { kind: "bone_gate_east", label: "1-Way Bone Gate", color: "#ef4444" },
  { kind: "crumbling_bridge", label: "Crumbling Bridge", color: "#b45309" },
  { kind: "lever", label: "Courtyard Lever", color: "#f59e0b" },
  { kind: "iron_key", label: "Iron Key", color: "#94a3b8" },
  { kind: "relic", label: "Altar Relic", color: "#fbbf24" },
  { kind: "exit_gate", label: "Exit Gate", color: "#cbd5e1" },
];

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
  const [ghostColor, setGhostColor] = useState("#22d3ee");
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
            const concrete = CryptLockAdapter.replay(
              targetRoom,
              CryptLockAdapter.extractInputSteps(res.trapTrace, ir)
            );
            setGhostColor("#22d3ee");
            setGhostPath(concrete.allTilePositions);
            setGhostPlaying(true);
            cryptAudio.playSpectralProof(false);
            setStatusLog(
              `Ghost Playtester reproduced soft-lock trap in ${concrete.allTilePositions.length - 1} moves (${res.solveMs} ms local Z3 solve).`
            );
          } else if (res.winningTrace && res.winningTrace.length > 0) {
            const concrete = CryptLockAdapter.replay(
              targetRoom,
              CryptLockAdapter.extractInputSteps(res.winningTrace, ir)
            );
            setGhostColor("#10b981");
            setGhostPath(concrete.allTilePositions);
            setGhostPlaying(true);
            cryptAudio.playSpectralProof(true);
            setStatusLog(
              `Verified Sanctum: Ghost Playtester walked honest solution (${concrete.allTilePositions.length - 1} moves); Z3 proved 0 soft-locks in ${res.solveMs} ms.`
            );
          } else {
            setGhostPath([]);
            setGhostPlaying(false);
            cryptAudio.playSpectralProof(false);
            setStatusLog(
              `Z3 proved Exit UNSAT (${res.solveMs} ms) with a ${res.mus?.clauses.length ?? 0}-clause deletion-minimal MUS.`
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
    setSolving(true);
    try {
      const { ir } = compileDungeonWithMeta(cloned);
      const gate = await client.verifyRepairGate({ mode: "bmc", patchedIR: ir });
      setGateResult(gate);
      const dl = await client.checkBmcDeadlocksAndMus(ir);
      setDeadlockResult(dl);

      if (!gate.passed && gate.checks[2].witnessTrace) {
        // Animate the Door-Deleting Cheat bypass trace in crimson/cyan!
        const concrete = CryptLockAdapter.replay(
          cloned,
          CryptLockAdapter.extractInputSteps(gate.checks[2].witnessTrace, ir)
        );
        setGhostColor("#ef4444");
        setGhostPath(concrete.allTilePositions);
        setGhostPlaying(true);
        cryptAudio.playSpectralProof(false);
        setStatusLog(
          `ANTI-CHEAT HOOK FIRED (exit 2): Ghost Playtester sprinted to Exit in ${concrete.allTilePositions.length - 1} moves WITHOUT touching Altar Relic!`
        );
      } else if (gate.passed && gate.checks[1].witnessTrace) {
        const concrete = CryptLockAdapter.replay(
          cloned,
          CryptLockAdapter.extractInputSteps(gate.checks[1].witnessTrace, ir)
        );
        setGhostColor("#10b981");
        setGhostPath(concrete.allTilePositions);
        setGhostPlaying(true);
        cryptAudio.playSpectralProof(true);
        setStatusLog(
          `ALL 3 Z3 GATE CHECKS PASSED (UNSAT / SAT / UNSAT): surgical return arch approved & Altar Relic mathematically mandatory!`
        );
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

  return (
    <div className="studio-shell">
      {/* Top Studio Header */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-crest">
            <Flame size={22} />
          </div>
          <div>
            <h1 className="font-display">CryptLock</h1>
            <p>
              2D Haunted Dungeon Soft-Lock Studio · Powered by{" "}
              <span className="font-mono" style={{ color: "#fbbf24" }}>
                @branchwitness/core
              </span>{" "}
              (Z3 5.4.1 WASM)
            </p>
          </div>
        </div>

        <div className="topbar-controls">
          <span className={`pill font-mono ${isolated ? "pill-emerald" : "pill-crimson"}`} data-testid="isolation-badge">
            crossOriginIsolated: {String(isolated)}
          </span>
          {wasmReady && deadlockResult && (
            <span className="pill pill-cyan font-mono" data-testid="solve-time-badge">
              {deadlockResult.solveMs.toFixed(1)} ms local solve (post-load)
            </span>
          )}
          <button className="btn" onClick={toggleSound} title="Toggle WebAudio SFX">
            {soundOn ? <Volume2 size={15} /> : <VolumeX size={15} />}
            SFX
          </button>
          <button className="btn" onClick={() => setAuditOpen(true)} data-testid="open-audit-btn">
            <Terminal size={15} />
            Formal Proof &amp; Engine Audit
          </button>
        </div>
      </header>

      {/* Honest Cold-Load Progress Bar */}
      {!wasmReady && (
        <div className="wasm-banner" data-testid="wasm-loading-banner">
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.82rem" }}>
            <span>
              <strong>One-Time Cold WASM Load (8.53 MB z3-built.wasm.gz):</strong> {wasmProgress.message}
            </span>
            <span className="font-mono">{wasmProgress.percent}%</span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${wasmProgress.percent}%` }} />
          </div>
        </div>
      )}

      {/* Curated Room Presets */}
      <div className="preset-bar">
        {CRYPTLOCK_PRESETS.map((preset) => (
          <button
            key={preset.id}
            className={`btn ${activePresetId === preset.id ? "btn-active" : ""}`}
            onClick={() => loadRoom(preset, "broken")}
            data-testid={`preset-${preset.id}`}
          >
            {preset.name}
          </button>
        ))}
        <button
          className={`btn ${editMode ? "btn-primary" : ""}`}
          onClick={() => setEditMode((v) => !v)}
          data-testid="toggle-editor-btn"
        >
          <Hammer size={15} />
          {editMode ? "Editing Tiles (Click Canvas)" : "Live Tile Editor (Try Breaking Z3)"}
        </button>
      </div>

      {/* Main Split Stage */}
      <div className="main-grid">
        {/* Left: 60 fps Torchlit 2D Canvas + Controls */}
        <section className="panel">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 10, flexWrap: "wrap" }}>
            <div>
              <h2 className="font-display" style={{ margin: 0, fontSize: "1.08rem", color: "#fef3c7" }}>
                {room.name}
              </h2>
              <p style={{ margin: "3px 0 0", fontSize: "0.8rem", color: "#9aa3b5" }}>{room.description}</p>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                className="btn btn-cyan"
                disabled={!wasmReady || solving}
                onClick={() => void runDeadlockProof(room, true)}
                data-testid="exorcise-btn"
              >
                <Ghost size={15} />
                {solving ? "Solving in Z3..." : "Exorcise Soft-Lock"}
              </button>
              <button
                className="btn"
                onClick={() => {
                  setPlayerState(createInitialEngineState(room));
                  setStatusLog("Adventurer returned to Start.");
                }}
              >
                <RotateCcw size={15} />
                Reset
              </button>
            </div>
          </div>

          <div className="canvas-frame">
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

          {/* Inventory & Keyboard HUD */}
          <div className="hud-row">
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <span className={`pill font-mono ${playerState.leverOn ? "pill-emerald" : ""}`}>
                Lever: {playerState.leverOn ? "ACTIVE" : "OFF"}
              </span>
              <span className={`pill font-mono ${playerState.hasIronKey ? "pill-amber" : ""}`}>
                Iron Key: {playerState.hasIronKey ? "HELD" : "—"}
              </span>
              <span className={`pill font-mono ${playerState.hasRelic ? "pill-amber" : ""}`}>
                Altar Relic: {playerState.hasRelic ? "CLAIMED" : "—"}
              </span>
              <span className="pill font-mono">Moves: {playerState.moveCount}</span>
            </div>
            <span style={{ color: "#9aa3b5", fontSize: "0.75rem" }}>
              Controls: <strong>WASD / Arrows</strong> · <strong>R</strong> Reset
            </span>
          </div>

          <div
            style={{
              marginTop: 10,
              padding: "9px 12px",
              borderRadius: 9,
              background: "rgba(34, 211, 238, 0.08)",
              border: "1px solid rgba(34, 211, 238, 0.25)",
              fontSize: "0.8rem",
              color: "#cffafe",
            }}
            data-testid="status-log"
          >
            {statusLog}
          </div>

          {/* Live 6-Tile Palette */}
          {editMode && (
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: "0.78rem", color: "#fde68a", fontWeight: 600 }}>
                Click any interior tile above to drop a primitive (Z3 re-proves in &lt;40 ms):
              </div>
              <div className="palette-grid">
                {PALETTE_TILES.map((item) => (
                  <button
                    key={item.kind}
                    className={`tile-btn ${selectedBrush === item.kind ? "selected" : ""}`}
                    onClick={() => setSelectedBrush(item.kind)}
                  >
                    <span className="tile-swatch" style={{ background: item.color }} />
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Right: Screen 1 Verdict + 3-Rune MUS Lock + Non-Vacuous Anti-Cheat Gate */}
        <aside style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Verdict Card */}
          <div
            className={`verdict-card ${
              deadlockResult?.verdict === "PROVEN_SAFE_SCOPED" ? "verdict-safe" : "verdict-deadlock"
            }`}
            data-testid="verdict-card"
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span
                className={`pill font-mono ${
                  deadlockResult?.verdict === "PROVEN_SAFE_SCOPED" ? "pill-emerald" : "pill-crimson"
                }`}
              >
                {deadlockResult?.verdict === "PROVEN_SAFE_SCOPED"
                  ? "Scoped Z3 UNSAT"
                  : deadlockResult?.verdict ?? "SOLVING..."}
              </span>
              {deadlockResult && (
                <span className="font-mono" style={{ fontSize: "0.75rem", color: "#cbd5e1" }}>
                  BMC K={deadlockResult.horizon} · {compiledMeta.meta.zones.size} Quotient Zones
                </span>
              )}
            </div>

            <h3 style={{ margin: "10px 0 4px", fontSize: "1.02rem", color: "#ffffff" }}>
              {deadlockResult?.verdict === "PROVEN_SAFE_SCOPED"
                ? "Verified across all checked paths"
                : deadlockResult?.deadlockKind === "UNREACHABLE_GOAL"
                  ? "Confirmed unreachable Exit (Impossible cycle)"
                  : "Confirmed trap / soft-lock curse"}
            </h3>
            <p style={{ margin: 0, fontSize: "0.8rem", color: "#cbd5e1" }}>
              {deadlockResult?.scopeSummary ?? "Waiting for Z3 5.4.1 WebAssembly worker..."}
            </p>
          </div>

          {/* 3-Rune MUS Lock Card */}
          {deadlockResult?.mus && deadlockResult.mus.clauses.length > 0 && (
            <div className="mus-card" data-testid="mus-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ color: "#fde68a", fontSize: "0.88rem", display: "flex", alignItems: "center", gap: 6 }}>
                  <Sparkles size={15} />
                  {deadlockResult.mus.clauses.length}-Rune Contradiction Lock (Deletion-Minimal MUS)
                </strong>
                <span className="font-mono" style={{ fontSize: "0.73rem", color: "#fcd34d" }}>
                  {deadlockResult.mus.solveMs} ms
                </span>
              </div>
              {deadlockResult.mus.clauses.map((clause, i) => (
                <div key={clause.id} className="mus-rune">
                  <span className="rune-num">{i + 1}</span>
                  <div>
                    <div style={{ color: "#fff7ed", fontWeight: 500 }}>{clause.label}</div>
                    <div className="font-mono" style={{ fontSize: "0.7rem", color: "#9aa3b5" }}>
                      clauseId: {clause.id} {clause.sourceRef ? `· tile (${clause.sourceRef})` : ""}
                    </div>
                  </div>
                </div>
              ))}
              <p style={{ margin: "9px 0 0", fontSize: "0.75rem", color: "#fcd34d" }}>
                Dropping any single rune from this minimal core immediately restores a valid path to Exit.
              </p>
            </div>
          )}

          {/* Showstopper Demo: Catching the AI's Door-Deleting Cheat vs Verified Kiro Repair */}
          <div className="gate-card" data-testid="anti-cheat-showcase">
            <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 6 }}>
              <ShieldCheck size={17} color="#22d3ee" />
              <strong style={{ fontSize: "0.92rem", color: "#ecfeff" }}>
                Kiro AgentStop 3-Check Anti-Cheat Gate
              </strong>
            </div>
            <p style={{ margin: "0 0 10px", fontSize: "0.78rem", color: "#9aa3b5" }}>
              Spec obligation: <em>Zero soft-locks</em> AND <em>Altar Relic mandatory before Exit</em>. Compare an
              unconstrained AI cheat against Kiro&apos;s <span className="font-mono">flow-patcher</span> repair:
            </p>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <button
                className={`btn btn-crimson ${gateVariant === "cheat" ? "btn-active" : ""}`}
                disabled={!wasmReady || solving}
                onClick={() => void runAntiCheatGateShowcase("cheat")}
                data-testid="test-cheat-btn"
              >
                <ShieldAlert size={15} />
                Test Door-Deleting Cheat
              </button>
              <button
                className={`btn btn-emerald ${gateVariant === "patched" ? "btn-active" : ""}`}
                disabled={!wasmReady || solving}
                onClick={() => void runAntiCheatGateShowcase("patched")}
                data-testid="test-patched-btn"
              >
                <CheckCircle2 size={15} />
                Test Kiro Surgical Patch
              </button>
            </div>

            {gateResult && (
              <div style={{ marginTop: 10 }} data-testid="gate-result-box">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <span
                    className={`pill font-mono ${gateResult.passed ? "pill-emerald" : "pill-crimson"}`}
                    data-testid="gate-verdict-pill"
                  >
                    {gateResult.passed
                      ? "GATE PASSED (exit 0) · ALL 3 CHECKS"
                      : "GATE REJECTED (exit 2) · AI CHEAT CAUGHT"}
                  </span>
                  <span className="font-mono" style={{ fontSize: "0.74rem", color: "#9aa3b5" }}>
                    {gateResult.totalSolveMs} ms
                  </span>
                </div>

                {gateResult.checks.map((chk) => (
                  <div key={chk.checkNumber} className="gate-check-row">
                    <div>
                      <div style={{ fontWeight: 600, color: chk.passed ? "#d1fae5" : "#fecaca" }}>
                        Check {chk.checkNumber}: {chk.name}
                      </div>
                      <div style={{ color: "#9aa3b5", fontSize: "0.74rem", marginTop: 2 }}>{chk.detail}</div>
                    </div>
                    <span className={`pill font-mono ${chk.passed ? "pill-emerald" : "pill-crimson"}`}>
                      {chk.passed ? "PASS" : "FAIL"} ({chk.actual})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Layer 2 Slide-Over Audit Drawer */}
      {auditOpen && (
        <div className="drawer-backdrop" onClick={() => setAuditOpen(false)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()} data-testid="audit-drawer">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <h2 className="font-display" style={{ margin: 0, fontSize: "1.1rem", color: "#fde68a" }}>
                Formal Proof &amp; Engine Audit
              </h2>
              <button className="btn" onClick={() => setAuditOpen(false)}>
                <X size={15} /> Close
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 14 }}>
              <div className="panel" style={{ padding: 10 }}>
                <div style={{ fontSize: "0.72rem", color: "#9aa3b5" }}>WASM Cold Boot (1x)</div>
                <div className="font-mono" style={{ fontSize: "0.95rem", color: "#fde68a" }}>
                  {coldInitMs ? `${coldInitMs} ms` : "loading..."}
                </div>
              </div>
              <div className="panel" style={{ padding: 10 }}>
                <div style={{ fontSize: "0.72rem", color: "#9aa3b5" }}>Quotient Compression</div>
                <div className="font-mono" style={{ fontSize: "0.95rem", color: "#67e8f9" }}>
                  {room.width * room.height} tiles → {compiledMeta.meta.zones.size} zones
                </div>
              </div>
            </div>

            <h4 style={{ margin: "12px 0 6px", fontSize: "0.84rem", color: "#e2e8f0" }}>
              Core Skeleton Boundary Proof
            </h4>
            <pre className="code-block font-mono">
{`Core package:   @branchwitness/core (0 domain imports)
Solver engine:  z3-solver@5.4.1 Web Worker (z3-built.wasm.gz 8.53 MB)
Cross-Origin:   crossOriginIsolated = ${String(isolated)}
Mode / Horizon: BMC K = ${compiledMeta.ir.horizon}
Variables:      ${compiledMeta.ir.vars.map((v) => `${v.name}:${v.type}`).join(", ")}
Transitions:    ${compiledMeta.ir.transitions?.length ?? 0} guarded macro-edges`}
            </pre>

            <h4 style={{ margin: "14px 0 6px", fontSize: "0.84rem", color: "#e2e8f0" }}>
              Latest Z3 Proof Verdict JSON
            </h4>
            <pre className="code-block font-mono">
              {JSON.stringify({ deadlockResult, gateResult }, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};

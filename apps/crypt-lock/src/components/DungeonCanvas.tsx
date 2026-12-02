import React, { useEffect, useRef } from "react";
import type { CryptEngineState, DungeonRoomSpec, GridCoord, TileKind } from "../adapter/types";
import { coordKey, tileAt } from "../adapter/crypt-engine";

interface MusArcNode {
  id: string;
  label: string;
  coord?: GridCoord;
}

interface DungeonCanvasProps {
  room: DungeonRoomSpec;
  playerState: CryptEngineState;
  ghostPath: GridCoord[];
  ghostPlaying: boolean;
  ghostColor?: string;
  musNodes: MusArcNode[];
  editMode: boolean;
  onTileClick: (x: number, y: number) => void;
}

const TILE_SIZE = 68;

function parseCoord(ref?: string): GridCoord | undefined {
  if (!ref) return undefined;
  const parts = ref.split(",").map(Number);
  if (parts.length === 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) {
    return { x: parts[0], y: parts[1] };
  }
  return undefined;
}

export const DungeonCanvas: React.FC<DungeonCanvasProps> = ({
  room,
  playerState,
  ghostPath,
  ghostPlaying,
  ghostColor = "#22d3ee",
  musNodes,
  editMode,
  onTileClick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ghostStepRef = useRef<number>(0);

  useEffect(() => {
    ghostStepRef.current = 0;
  }, [ghostPath, ghostPlaying]);

  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();

    const draw = (now: number) => {
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      if (ghostPlaying && ghostPath.length > 1) {
        ghostStepRef.current = Math.min(ghostPath.length - 1, ghostStepRef.current + dt * 3.1);
      }

      const canvas = canvasRef.current;
      if (!canvas) {
        rafId = requestAnimationFrame(draw);
        return;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const W = room.width * TILE_SIZE;
      const H = room.height * TILE_SIZE;
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }

      const pulse = 0.5 + 0.5 * Math.sin(now / 360);
      const torchFlicker = 0.92 + 0.08 * Math.sin(now / 130) * Math.cos(now / 210);

      // Background obsidian
      ctx.fillStyle = "#090b10";
      ctx.fillRect(0, 0, W, H);

      // 1. Render all dungeon tiles
      for (let y = 0; y < room.height; y++) {
        for (let x = 0; x < room.width; x++) {
          const kind: TileKind = tileAt(room, x, y);
          const px = x * TILE_SIZE;
          const py = y * TILE_SIZE;
          const collapsed = playerState.collapsedBridges.includes(coordKey(x, y));

          if (kind === "wall") {
            ctx.fillStyle = "#161b26";
            ctx.fillRect(px, py, TILE_SIZE, TILE_SIZE);
            ctx.fillStyle = "#1e2534";
            ctx.fillRect(px + 3, py + 3, TILE_SIZE - 6, TILE_SIZE - 10);
            ctx.strokeStyle = "#0a0d13";
            ctx.lineWidth = 2;
            ctx.strokeRect(px + 1, py + 1, TILE_SIZE - 2, TILE_SIZE - 2);
            // Stone masonry seam
            ctx.beginPath();
            ctx.moveTo(px + 3, py + TILE_SIZE * 0.5);
            ctx.lineTo(px + TILE_SIZE - 3, py + TILE_SIZE * 0.5);
            ctx.stroke();
            continue;
          }

          // Base flagstone floor
          ctx.fillStyle = (x + y) % 2 === 0 ? "#12161f" : "#10141c";
          ctx.fillRect(px, py, TILE_SIZE, TILE_SIZE);
          ctx.strokeStyle = "rgba(255,255,255,0.035)";
          ctx.lineWidth = 1;
          ctx.strokeRect(px + 0.5, py + 0.5, TILE_SIZE - 1, TILE_SIZE - 1);

          const cx = px + TILE_SIZE / 2;
          const cy = py + TILE_SIZE / 2;

          if (kind === "start") {
            ctx.fillStyle = "rgba(34, 211, 238, 0.14)";
            ctx.fillRect(px + 6, py + 6, TILE_SIZE - 12, TILE_SIZE - 12);
            ctx.strokeStyle = "rgba(34, 211, 238, 0.5)";
            ctx.strokeRect(px + 8, py + 8, TILE_SIZE - 16, TILE_SIZE - 16);
            ctx.fillStyle = "#67e8f9";
            ctx.font = "600 10px JetBrains Mono, monospace";
            ctx.textAlign = "center";
            ctx.fillText("START", cx, py + TILE_SIZE - 12);
          } else if (kind === "exit") {
            const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 28);
            grad.addColorStop(0, `rgba(16, 185, 129, ${0.85 * torchFlicker})`);
            grad.addColorStop(1, "rgba(16, 185, 129, 0.08)");
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(cx, cy, 26, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = "#34d399";
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.fillStyle = "#ecfdf5";
            ctx.font = "700 11px JetBrains Mono, monospace";
            ctx.textAlign = "center";
            ctx.fillText("EXIT", cx, cy + 4);
          } else if (kind === "iron_key" && !playerState.hasIronKey) {
            drawBadgeTile(ctx, cx, cy, "#94a3b8", "🔑", "IRON KEY");
          } else if (kind === "brass_key" && !playerState.hasBrassKey) {
            drawBadgeTile(ctx, cx, cy, "#f59e0b", "🗝️", "BRASS KEY");
          } else if (kind === "relic" && !playerState.hasRelic) {
            const rGrad = ctx.createRadialGradient(cx, cy, 3, cx, cy, 26);
            rGrad.addColorStop(0, `rgba(251, 191, 36, ${0.42 + 0.25 * pulse})`);
            rGrad.addColorStop(1, "rgba(251, 191, 36, 0)");
            ctx.fillStyle = rGrad;
            ctx.fillRect(px + 4, py + 4, TILE_SIZE - 8, TILE_SIZE - 8);
            drawBadgeTile(ctx, cx, cy, "#fbbf24", "✦", "RELIC");
          } else if (kind === "lever") {
            const leverColor = playerState.leverOn ? "#10b981" : "#f59e0b";
            ctx.fillStyle = playerState.leverOn ? "rgba(16,185,129,0.22)" : "rgba(245,158,11,0.16)";
            ctx.beginPath();
            ctx.roundRect(px + 10, py + 10, TILE_SIZE - 20, TILE_SIZE - 20, 8);
            ctx.fill();
            ctx.strokeStyle = leverColor;
            ctx.lineWidth = 2;
            ctx.stroke();
            // Lever handle
            ctx.beginPath();
            ctx.moveTo(cx, cy + 8);
            ctx.lineTo(playerState.leverOn ? cx + 12 : cx - 12, cy - 10);
            ctx.strokeStyle = "#fde68a";
            ctx.lineWidth = 3.5;
            ctx.stroke();
            ctx.fillStyle = leverColor;
            ctx.font = "700 9px JetBrains Mono, monospace";
            ctx.textAlign = "center";
            ctx.fillText(playerState.leverOn ? "LEVER ON" : "LEVER", cx, py + TILE_SIZE - 9);
          } else if (kind === "bone_gate_east" || kind === "bone_gate_south") {
            ctx.fillStyle = "rgba(239, 68, 68, 0.18)";
            ctx.fillRect(px + 4, py + 4, TILE_SIZE - 8, TILE_SIZE - 8);
            ctx.strokeStyle = "#f87171";
            ctx.lineWidth = 2;
            ctx.strokeRect(px + 5, py + 5, TILE_SIZE - 10, TILE_SIZE - 10);
            ctx.fillStyle = "#fecaca";
            ctx.font = "700 20px Inter, sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(kind === "bone_gate_east" ? "➜" : "⬇", cx, cy + 4);
            ctx.fillStyle = "#fca5a5";
            ctx.font = "700 8.5px JetBrains Mono, monospace";
            ctx.fillText("1-WAY BONE", cx, py + TILE_SIZE - 8);
          } else if (kind === "crumbling_bridge") {
            if (collapsed) {
              ctx.fillStyle = "#040508";
              ctx.fillRect(px + 3, py + 3, TILE_SIZE - 6, TILE_SIZE - 6);
              ctx.strokeStyle = "rgba(239, 68, 68, 0.55)";
              ctx.setLineDash([4, 4]);
              ctx.strokeRect(px + 6, py + 6, TILE_SIZE - 12, TILE_SIZE - 12);
              ctx.setLineDash([]);
              ctx.fillStyle = "#f87171";
              ctx.font = "700 9px JetBrains Mono, monospace";
              ctx.textAlign = "center";
              ctx.fillText("CHASM", cx, cy + 3);
            } else {
              ctx.fillStyle = "#5c3b1e";
              ctx.fillRect(px + 6, py + 12, TILE_SIZE - 12, TILE_SIZE - 24);
              ctx.strokeStyle = "#d97706";
              ctx.lineWidth = 1.5;
              for (let s = 14; s < TILE_SIZE - 10; s += 12) {
                ctx.beginPath();
                ctx.moveTo(px + s, py + 12);
                ctx.lineTo(px + s, py + TILE_SIZE - 12);
                ctx.stroke();
              }
              ctx.fillStyle = "#fde68a";
              ctx.font = "700 8.5px JetBrains Mono, monospace";
              ctx.textAlign = "center";
              ctx.fillText("CRUMBLE", cx, py + TILE_SIZE - 6);
            }
          } else if (kind === "exit_gate" || kind === "brass_door") {
            const isBrass = kind === "brass_door";
            const unlocked = isBrass
              ? playerState.hasBrassKey
              : (!room.exitGateRequires.ironKey || playerState.hasIronKey) &&
                (!room.exitGateRequires.lever || playerState.leverOn) &&
                (!room.exitGateRequires.relic || playerState.hasRelic);
            ctx.fillStyle = unlocked
              ? "rgba(16, 185, 129, 0.2)"
              : isBrass
                ? "rgba(245, 158, 11, 0.22)"
                : "rgba(148, 163, 184, 0.22)";
            ctx.fillRect(px + 5, py + 5, TILE_SIZE - 10, TILE_SIZE - 10);
            ctx.strokeStyle = unlocked ? "#34d399" : isBrass ? "#f59e0b" : "#cbd5e1";
            ctx.lineWidth = 2.5;
            ctx.strokeRect(px + 5, py + 5, TILE_SIZE - 10, TILE_SIZE - 10);
            // Iron bars
            if (!unlocked) {
              for (let b = 16; b < TILE_SIZE - 12; b += 12) {
                ctx.beginPath();
                ctx.moveTo(px + b, py + 6);
                ctx.lineTo(px + b, py + TILE_SIZE - 18);
                ctx.stroke();
              }
            }
            ctx.fillStyle = unlocked ? "#6ee7b7" : "#f8fafc";
            ctx.font = "700 8.5px JetBrains Mono, monospace";
            ctx.textAlign = "center";
            ctx.fillText(unlocked ? "OPEN" : isBrass ? "BRASS DOOR" : "EXIT GATE", cx, py + TILE_SIZE - 8);
          }
        }
      }

      // 2. Render Glowing Amber 3-Rune MUS Lock Overlay Arcs!
      const musCoords = musNodes
        .map((n, idx) => ({
          idx,
          label: n.label,
          coord: n.coord,
        }))
        .filter((n): n is { idx: number; label: string; coord: GridCoord } => Boolean(n.coord));

      if (musCoords.length >= 2) {
        ctx.save();
        ctx.strokeStyle = `rgba(245, 158, 11, ${0.65 + 0.3 * pulse})`;
        ctx.lineWidth = 3;
        ctx.shadowColor = "#f59e0b";
        ctx.shadowBlur = 14;
        ctx.setLineDash([8, 6]);
        ctx.lineDashOffset = -now / 45;

        for (let i = 0; i < musCoords.length; i++) {
          const a = musCoords[i].coord;
          const b = musCoords[(i + 1) % musCoords.length].coord;
          const ax = a.x * TILE_SIZE + TILE_SIZE / 2;
          const ay = a.y * TILE_SIZE + TILE_SIZE / 2;
          const bx = b.x * TILE_SIZE + TILE_SIZE / 2;
          const by = b.y * TILE_SIZE + TILE_SIZE / 2;
          const mx = (ax + bx) / 2;
          const my = (ay + by) / 2 - 22;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.quadraticCurveTo(mx, my, bx, by);
          ctx.stroke();
        }
        ctx.restore();

        // Numbered amber Rune medallions on MUS tiles
        musCoords.forEach((mc) => {
          const rx = mc.coord.x * TILE_SIZE + TILE_SIZE - 14;
          const ry = mc.coord.y * TILE_SIZE + 14;
          ctx.save();
          ctx.fillStyle = "#f59e0b";
          ctx.shadowColor = "#f59e0b";
          ctx.shadowBlur = 12;
          ctx.beginPath();
          ctx.arc(rx, ry, 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#0d0f14";
          ctx.font = "800 11px JetBrains Mono, monospace";
          ctx.textAlign = "center";
          ctx.fillText(String(mc.idx + 1), rx, ry + 4);
          ctx.restore();
        });
      }

      // 3. Render Spectral Cyan Ghost Playtester Trail & Animated Adventurer!
      if (ghostPath.length > 0) {
        const rawIdx = ghostPlaying ? ghostStepRef.current : ghostPath.length - 1;
        const curIdx = Math.max(0, Math.min(rawIdx, ghostPath.length - 1));
        const floorIdx = Math.min(Math.floor(curIdx), ghostPath.length - 1);
        const frac = curIdx - floorIdx;
        const fromTile = ghostPath[floorIdx];
        const toTile = ghostPath[Math.min(floorIdx + 1, ghostPath.length - 1)];

        // Spectral trail
        ctx.save();
        ctx.strokeStyle = ghostColor;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 4;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.shadowColor = ghostColor;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        for (let i = 0; i <= floorIdx && i < ghostPath.length; i++) {
          const gx = ghostPath[i].x * TILE_SIZE + TILE_SIZE / 2;
          const gy = ghostPath[i].y * TILE_SIZE + TILE_SIZE / 2;
          if (i === 0) ctx.moveTo(gx, gy);
          else ctx.lineTo(gx, gy);
        }
        const curGx = (fromTile.x + (toTile.x - fromTile.x) * frac) * TILE_SIZE + TILE_SIZE / 2;
        const curGy = (fromTile.y + (toTile.y - fromTile.y) * frac) * TILE_SIZE + TILE_SIZE / 2;
        ctx.lineTo(curGx, curGy);
        ctx.stroke();

        // Translucent spectral ghost playtester avatar
        ctx.globalAlpha = 0.88;
        const gGrad = ctx.createRadialGradient(curGx, curGy, 2, curGx, curGy, 20);
        gGrad.addColorStop(0, "#ffffff");
        gGrad.addColorStop(0.45, ghostColor);
        gGrad.addColorStop(1, "rgba(34, 211, 238, 0)");
        ctx.fillStyle = gGrad;
        ctx.beginPath();
        ctx.arc(curGx, curGy, 19, 0, Math.PI * 2);
        ctx.fill();

        // Ghost eyes
        ctx.fillStyle = "#0d0f14";
        ctx.beginPath();
        ctx.arc(curGx - 4, curGy - 2, 2.3, 0, Math.PI * 2);
        ctx.arc(curGx + 4, curGy - 2, 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 4. Render Interactive Torchlit Player Adventurer
      const ppx = playerState.pos.x * TILE_SIZE + TILE_SIZE / 2;
      const ppy = playerState.pos.y * TILE_SIZE + TILE_SIZE / 2;

      // Warm torchlight aura around player
      const aura = ctx.createRadialGradient(ppx, ppy, 8, ppx, ppy, TILE_SIZE * 2.2);
      aura.addColorStop(0, `rgba(245, 158, 11, ${0.2 * torchFlicker})`);
      aura.addColorStop(1, "rgba(245, 158, 11, 0)");
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      ctx.fillStyle = "#f59e0b";
      ctx.shadowColor = "#f59e0b";
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(ppx, ppy, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#fef3c7";
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = "#0d0f14";
      ctx.font = "800 12px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("YOU", ppx, ppy + 4);
      ctx.restore();

      // Edit-mode grid highlight border
      if (editMode) {
        ctx.strokeStyle = "rgba(245, 158, 11, 0.32)";
        ctx.lineWidth = 2;
        ctx.strokeRect(2, 2, W - 4, H - 4);
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [room, playerState, ghostPath, ghostPlaying, ghostColor, musNodes, editMode]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!editMode || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = canvasRef.current.width / rect.width;
    const scaleY = canvasRef.current.height / rect.height;
    const tx = Math.floor(((e.clientX - rect.left) * scaleX) / TILE_SIZE);
    const ty = Math.floor(((e.clientY - rect.top) * scaleY) / TILE_SIZE);
    if (tx >= 0 && tx < room.width && ty >= 0 && ty < room.height) {
      onTileClick(tx, ty);
    }
  };

  return (
    <canvas
      ref={canvasRef}
      onClick={handleClick}
      style={{
        maxWidth: "100%",
        height: "auto",
        cursor: editMode ? "crosshair" : "default",
        borderRadius: 8,
      }}
      data-testid="cryptlock-canvas"
    />
  );
};

function drawBadgeTile(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string,
  icon: string,
  label: string
) {
  ctx.save();
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.beginPath();
  ctx.arc(cx, cy - 4, 17, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = "700 18px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(icon, cx, cy + 2);
  ctx.font = "700 8.5px JetBrains Mono, monospace";
  ctx.fillText(label, cx, cy + 24);
  ctx.restore();
}

export { parseCoord };

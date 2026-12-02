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
  theme?: CanvasTheme;
}

/** CSS pixels per tile. */
const TILE = 68;
/** Margin around the map that carries the x / y axis labels used by MUS tile references. */
const GUTTER = 24;

export type CanvasTheme = "light" | "cyanotype";

/**
 * Floor-plan palettes.
 *  - light: Architectural Blueprint Light (default). Obsidian #0D0F14 is the drawing ink.
 *  - cyanotype: Prussian-blue Cyanotype Night blueprint, white/pale-cyan ink.
 */
const PALETTES = {
  light: {
    paper: "#FAFAF8",
    floor: "#FFFFFF",
    grid: "#EBEAE5",
    axis: "#8A8F9C",
    wallFill: "#ECEAE4",
    wallHatch: "#BDB9AF",
    ink: "#0D0F14",
    ink2: "#4B5160",
    onInk: "#FFFFFF",
    casing: "rgba(255, 255, 255, 0.9)",
    amber: "#B4580A",
    amberWash: "rgba(180, 88, 10, 0.08)",
    amberLink: "rgba(180, 88, 10, 0.75)",
    red: "#B42318",
    redWash: "rgba(180, 35, 24, 0.07)",
    redHatch: "rgba(180, 35, 24, 0.32)",
    redFill: "rgba(180, 35, 24, 0.14)",
    green: "#1E7A4A",
    greenWash: "rgba(30, 122, 74, 0.08)",
    steel: "#4F5868",
    steelWash: "rgba(79, 88, 104, 0.07)",
    brass: "#93650F",
    brassWash: "rgba(147, 101, 15, 0.08)",
    gold: "#B07A06",
    goldFill: "#F6E7C1",
    wood: "#8A5A2B",
    woodWash: "rgba(138, 90, 43, 0.09)",
  },
  cyanotype: {
    paper: "#0B2A4E",
    floor: "#0F3561",
    grid: "rgba(214, 232, 255, 0.14)",
    axis: "#9FBADB",
    wallFill: "#0A2442",
    wallHatch: "rgba(214, 232, 255, 0.30)",
    ink: "#EAF3FF",
    ink2: "#B8CDE8",
    onInk: "#0B2A4E",
    casing: "rgba(11, 42, 78, 0.85)",
    amber: "#F4B860",
    amberWash: "rgba(244, 184, 96, 0.14)",
    amberLink: "rgba(244, 184, 96, 0.8)",
    red: "#FF9A8F",
    redWash: "rgba(255, 154, 143, 0.12)",
    redHatch: "rgba(255, 154, 143, 0.38)",
    redFill: "rgba(255, 154, 143, 0.20)",
    green: "#8BE3B0",
    greenWash: "rgba(139, 227, 176, 0.12)",
    steel: "#CFDBEC",
    steelWash: "rgba(207, 219, 236, 0.10)",
    brass: "#EBCB82",
    brassWash: "rgba(235, 203, 130, 0.12)",
    gold: "#F6D47C",
    goldFill: "rgba(246, 212, 124, 0.22)",
    wood: "#E3B88E",
    woodWash: "rgba(227, 184, 142, 0.12)",
  },
} as const;

type Palette = (typeof PALETTES)[CanvasTheme];

const MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, monospace';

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
  ghostColor = "#0E7490",
  musNodes,
  editMode,
  onTileClick,
  theme = "light",
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ghostStepRef = useRef<number>(0);
  const hoverRef = useRef<GridCoord | null>(null);

  const cssW = room.width * TILE + GUTTER * 2;
  const cssH = room.height * TILE + GUTTER * 2;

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
      const C: Palette = PALETTES[theme];

      // Crisp rendering on high-density displays
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pxW = Math.round(cssW * dpr);
      const pxH = Math.round(cssH * dpr);
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const W = room.width * TILE;
      const H = room.height * TILE;
      const inBounds = (x: number, y: number) => x >= 0 && y >= 0 && x < room.width && y < room.height;
      const isWall = (x: number, y: number) => inBounds(x, y) && tileAt(room, x, y) === "wall";

      // Paper + axis labels (x along the top, y down the left)
      ctx.fillStyle = C.paper;
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.fillStyle = C.axis;
      ctx.font = `500 10px ${MONO}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let x = 0; x < room.width; x++) ctx.fillText(String(x), GUTTER + x * TILE + TILE / 2, GUTTER / 2);
      for (let y = 0; y < room.height; y++) ctx.fillText(String(y), GUTTER / 2, GUTTER + y * TILE + TILE / 2);

      ctx.save();
      ctx.translate(GUTTER, GUTTER);

      // 1. Floor and tile grid
      ctx.fillStyle = C.floor;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 1; x < room.width; x++) {
        ctx.moveTo(x * TILE + 0.5, 0);
        ctx.lineTo(x * TILE + 0.5, H);
      }
      for (let y = 1; y < room.height; y++) {
        ctx.moveTo(0, y * TILE + 0.5);
        ctx.lineTo(W, y * TILE + 0.5);
      }
      ctx.stroke();

      // 2. Walls: continuous section hatching, then a bold contour wherever wall meets floor or outside
      ctx.save();
      ctx.beginPath();
      for (let y = 0; y < room.height; y++) {
        for (let x = 0; x < room.width; x++) {
          if (isWall(x, y)) ctx.rect(x * TILE, y * TILE, TILE, TILE);
        }
      }
      ctx.fillStyle = C.wallFill;
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = C.wallHatch;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let d = -H; d < W; d += 8) {
        ctx.moveTo(d, H);
        ctx.lineTo(d + H, 0);
      }
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 2;
      ctx.lineCap = "square";
      ctx.beginPath();
      for (let y = 0; y < room.height; y++) {
        for (let x = 0; x < room.width; x++) {
          if (!isWall(x, y)) continue;
          const px = x * TILE;
          const py = y * TILE;
          if (!isWall(x, y - 1)) {
            ctx.moveTo(px, py);
            ctx.lineTo(px + TILE, py);
          }
          if (!isWall(x, y + 1)) {
            ctx.moveTo(px, py + TILE);
            ctx.lineTo(px + TILE, py + TILE);
          }
          if (!isWall(x - 1, y)) {
            ctx.moveTo(px, py);
            ctx.lineTo(px, py + TILE);
          }
          if (!isWall(x + 1, y)) {
            ctx.moveTo(px + TILE, py);
            ctx.lineTo(px + TILE, py + TILE);
          }
        }
      }
      ctx.stroke();
      ctx.lineCap = "butt";

      // 3. Tile symbols
      for (let y = 0; y < room.height; y++) {
        for (let x = 0; x < room.width; x++) {
          const kind: TileKind = tileAt(room, x, y);
          if (kind === "wall" || kind === "floor") continue;
          const px = x * TILE;
          const py = y * TILE;
          const cx = px + TILE / 2;
          const gy = py + TILE / 2 - 5; // glyph centre (label sits below)
          const labelY = py + TILE - 9;
          const collapsed = playerState.collapsedBridges.includes(coordKey(x, y));

          if (kind === "start") {
            ctx.strokeStyle = C.ink2;
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.strokeRect(px + 6.5, py + 6.5, TILE - 13, TILE - 13);
            ctx.setLineDash([]);
            tileLabel(ctx, "START", cx, py + TILE - 12, C.ink2);
          } else if (kind === "exit") {
            ctx.fillStyle = C.greenWash;
            ctx.fillRect(px + 6, py + 6, TILE - 12, TILE - 12);
            ctx.strokeStyle = C.green;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(px + 6.75, py + 6.75, TILE - 13.5, TILE - 13.5);
            ctx.lineWidth = 1;
            ctx.strokeRect(px + 10.5, py + 10.5, TILE - 21, TILE - 21);
            ctx.fillStyle = C.green;
            ctx.font = `600 11px ${MONO}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("EXIT", cx, py + TILE / 2);
          } else if (kind === "iron_key" && !playerState.hasIronKey) {
            drawKey(ctx, cx, gy, C.steel);
            tileLabel(ctx, "IRON KEY", cx, labelY, C.steel);
          } else if (kind === "brass_key" && !playerState.hasBrassKey) {
            drawKey(ctx, cx, gy, C.brass);
            tileLabel(ctx, "BRASS KEY", cx, labelY, C.brass);
          } else if (kind === "relic" && !playerState.hasRelic) {
            ctx.beginPath();
            ctx.moveTo(cx, gy - 12);
            ctx.lineTo(cx + 11, gy - 2);
            ctx.lineTo(cx, gy + 11);
            ctx.lineTo(cx - 11, gy - 2);
            ctx.closePath();
            ctx.fillStyle = C.goldFill;
            ctx.fill();
            ctx.strokeStyle = C.gold;
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(cx - 11, gy - 2);
            ctx.lineTo(cx + 11, gy - 2);
            ctx.moveTo(cx - 4, gy - 2);
            ctx.lineTo(cx, gy + 11);
            ctx.lineTo(cx + 4, gy - 2);
            ctx.lineWidth = 1;
            ctx.stroke();
            tileLabel(ctx, "RELIC", cx, labelY, C.gold);
          } else if (kind === "lever") {
            const on = playerState.leverOn;
            const col = on ? C.green : C.amber;
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.roundRect(px + 16, gy + 6, TILE - 32, 8, 3);
            ctx.stroke();
            ctx.beginPath();
            ctx.lineWidth = 2.5;
            ctx.lineCap = "round";
            ctx.moveTo(cx, gy + 10);
            ctx.lineTo(on ? cx + 12 : cx - 12, gy - 11);
            ctx.stroke();
            ctx.lineCap = "butt";
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(on ? cx + 12 : cx - 12, gy - 11, 3.5, 0, Math.PI * 2);
            ctx.fill();
            tileLabel(ctx, on ? "LEVER ON" : "LEVER", cx, labelY, col);
          } else if (kind === "bone_gate_east" || kind === "bone_gate_south") {
            ctx.fillStyle = C.redWash;
            ctx.fillRect(px + 3, py + 3, TILE - 6, TILE - 6);
            drawOneWay(ctx, cx, gy, kind === "bone_gate_south" ? Math.PI / 2 : 0, C);
            tileLabel(ctx, "1-WAY BONE", cx, labelY, C.red);
          } else if (kind === "crumbling_bridge") {
            if (collapsed) {
              ctx.save();
              ctx.beginPath();
              ctx.rect(px + 4, py + 4, TILE - 8, TILE - 8);
              ctx.fillStyle = C.redWash;
              ctx.fill();
              ctx.clip();
              ctx.strokeStyle = C.redHatch;
              ctx.lineWidth = 1;
              ctx.beginPath();
              for (let d = -TILE; d < TILE * 2; d += 6) {
                ctx.moveTo(px + d, py + TILE);
                ctx.lineTo(px + d + TILE, py);
                ctx.moveTo(px + d, py);
                ctx.lineTo(px + d + TILE, py + TILE);
              }
              ctx.stroke();
              ctx.restore();
              ctx.strokeStyle = C.red;
              ctx.lineWidth = 1.5;
              ctx.setLineDash([4, 3]);
              ctx.strokeRect(px + 4.75, py + 4.75, TILE - 9.5, TILE - 9.5);
              ctx.setLineDash([]);
              ctx.fillStyle = C.floor;
              ctx.fillRect(cx - 20, py + TILE / 2 - 8, 40, 16);
              ctx.fillStyle = C.red;
              ctx.font = `600 9px ${MONO}`;
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText("CHASM", cx, py + TILE / 2);
            } else {
              ctx.fillStyle = C.woodWash;
              ctx.fillRect(px + 8, py + 8, TILE - 16, TILE - 22);
              ctx.strokeStyle = C.wood;
              ctx.lineWidth = 1.2;
              for (let i = 0; i < 4; i++) {
                ctx.strokeRect(px + 10.5, py + 10.5 + i * 10, TILE - 21, 7);
              }
              // hairline crack across the planks
              ctx.beginPath();
              ctx.moveTo(px + 22, py + 10);
              ctx.lineTo(px + 28, py + 26);
              ctx.lineTo(px + 24, py + 36);
              ctx.lineTo(px + 31, py + 50);
              ctx.lineWidth = 1;
              ctx.stroke();
              tileLabel(ctx, "CRUMBLING", cx, labelY + 2, C.wood);
            }
          } else if (kind === "exit_gate" || kind === "brass_door") {
            const isBrass = kind === "brass_door";
            const unlocked = isBrass
              ? playerState.hasBrassKey
              : (!room.exitGateRequires.ironKey || playerState.hasIronKey) &&
                (!room.exitGateRequires.lever || playerState.leverOn) &&
                (!room.exitGateRequires.relic || playerState.hasRelic);
            const col = unlocked ? C.green : isBrass ? C.brass : C.steel;
            const gx0 = px + 9;
            const gy0 = py + 8;
            const gw = TILE - 18;
            const gh = TILE - 24;
            ctx.strokeStyle = col;
            if (unlocked) {
              ctx.lineWidth = 1.5;
              ctx.setLineDash([4, 3]);
              ctx.strokeRect(gx0 + 0.75, gy0 + 0.75, gw - 1.5, gh - 1.5);
              ctx.setLineDash([]);
            } else {
              ctx.fillStyle = isBrass ? C.brassWash : C.steelWash;
              ctx.fillRect(gx0, gy0, gw, gh);
              ctx.lineWidth = 1.5;
              ctx.strokeRect(gx0 + 0.75, gy0 + 0.75, gw - 1.5, gh - 1.5);
              ctx.beginPath();
              for (let b = gx0 + 9; b < gx0 + gw - 4; b += 8) {
                ctx.moveTo(b, gy0 + 1);
                ctx.lineTo(b, gy0 + gh - 1);
              }
              ctx.moveTo(gx0 + 1, gy0 + gh / 2);
              ctx.lineTo(gx0 + gw - 1, gy0 + gh / 2);
              ctx.lineWidth = 1.2;
              ctx.stroke();
            }
            tileLabel(ctx, unlocked ? "OPEN" : isBrass ? "BRASS DOOR" : "EXIT GATE", cx, labelY + 2, col);
          }
        }
      }

      // 4. MUS rune annotations: amber tile outlines, dashed links, numbered callouts
      const musCoords = musNodes
        .map((n, idx) => ({ idx, coord: n.coord }))
        .filter((n): n is { idx: number; coord: GridCoord } => Boolean(n.coord));

      if (musCoords.length > 0) {
        ctx.strokeStyle = C.amber;
        ctx.lineWidth = 1.5;
        for (const mc of musCoords) {
          ctx.strokeRect(mc.coord.x * TILE + 2.75, mc.coord.y * TILE + 2.75, TILE - 5.5, TILE - 5.5);
        }

        if (musCoords.length >= 2) {
          ctx.save();
          ctx.strokeStyle = C.amberLink;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
          const links = musCoords.length === 2 ? 1 : musCoords.length;
          for (let i = 0; i < links; i++) {
            const a = musCoords[i].coord;
            const b = musCoords[(i + 1) % musCoords.length].coord;
            const ax = a.x * TILE + TILE / 2;
            const ay = a.y * TILE + TILE / 2;
            const bx = b.x * TILE + TILE / 2;
            const by = b.y * TILE + TILE / 2;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.quadraticCurveTo((ax + bx) / 2, (ay + by) / 2 - 22, bx, by);
            ctx.stroke();
          }
          ctx.restore();
        }

        for (const mc of musCoords) {
          const rx = mc.coord.x * TILE + TILE - 12;
          const ry = mc.coord.y * TILE + 12;
          ctx.beginPath();
          ctx.arc(rx, ry, 9, 0, Math.PI * 2);
          ctx.fillStyle = C.amber;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = C.onInk;
          ctx.stroke();
          ctx.fillStyle = theme === "light" ? "#FFFFFF" : C.onInk;
          ctx.font = `600 10.5px ${MONO}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(mc.idx + 1), rx, ry + 0.5);
        }
      }

      // 5. Ghost Playtester trace (solver witness replayed in the real engine)
      if (ghostPath.length > 0) {
        const rawIdx = ghostPlaying ? ghostStepRef.current : ghostPath.length - 1;
        const curIdx = Math.max(0, Math.min(rawIdx, ghostPath.length - 1));
        const floorIdx = Math.min(Math.floor(curIdx), ghostPath.length - 1);
        const frac = curIdx - floorIdx;
        const fromTile = ghostPath[floorIdx];
        const toTile = ghostPath[Math.min(floorIdx + 1, ghostPath.length - 1)];
        const center = (c: number) => c * TILE + TILE / 2;
        const curGx = center(fromTile.x + (toTile.x - fromTile.x) * frac);
        const curGy = center(fromTile.y + (toTile.y - fromTile.y) * frac);

        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        for (let i = 0; i <= floorIdx; i++) {
          const gx = center(ghostPath[i].x);
          const gy = center(ghostPath[i].y);
          if (i === 0) ctx.moveTo(gx, gy);
          else ctx.lineTo(gx, gy);
        }
        ctx.lineTo(curGx, curGy);
        // White casing keeps the trace legible where it crosses tile symbols and labels
        ctx.strokeStyle = C.casing;
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.strokeStyle = ghostColor;
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // Step markers
        ctx.fillStyle = ghostColor;
        for (let i = 0; i <= floorIdx; i++) {
          ctx.beginPath();
          ctx.arc(center(ghostPath[i].x), center(ghostPath[i].y), i === 0 ? 4 : 3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        drawGhost(ctx, curGx, curGy, ghostColor, C.casing, C.onInk);
      }

      // 6. Player
      const ppx = playerState.pos.x * TILE + TILE / 2;
      const ppy = playerState.pos.y * TILE + TILE / 2;
      ctx.beginPath();
      ctx.arc(ppx, ppy, 13, 0, Math.PI * 2);
      ctx.fillStyle = C.ink;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = C.onInk;
      ctx.stroke();
      ctx.fillStyle = C.onInk;
      ctx.font = `600 9px ${MONO}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("YOU", ppx, ppy + 0.5);

      // 7. Edit mode: frame the editable map and highlight the hovered interior tile
      if (editMode) {
        ctx.strokeStyle = C.amber;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(-3.5, -3.5, W + 7, H + 7);
        ctx.setLineDash([]);

        const hv = hoverRef.current;
        if (hv && hv.x > 0 && hv.y > 0 && hv.x < room.width - 1 && hv.y < room.height - 1) {
          const hk = tileAt(room, hv.x, hv.y);
          if (hk !== "start" && hk !== "exit") {
            ctx.fillStyle = C.amberWash;
            ctx.fillRect(hv.x * TILE, hv.y * TILE, TILE, TILE);
            ctx.strokeStyle = C.amber;
            ctx.lineWidth = 2;
            ctx.strokeRect(hv.x * TILE + 1, hv.y * TILE + 1, TILE - 2, TILE - 2);
          }
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [room, playerState, ghostPath, ghostPlaying, ghostColor, musNodes, editMode, cssW, cssH, theme]);

  const tileFromEvent = (e: React.MouseEvent<HTMLCanvasElement>): GridCoord | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const scale = cssW / rect.width;
    const lx = (e.clientX - rect.left) * scale - GUTTER;
    const ly = (e.clientY - rect.top) * scale - GUTTER;
    if (lx < 0 || ly < 0) return null;
    const tx = Math.floor(lx / TILE);
    const ty = Math.floor(ly / TILE);
    if (tx >= room.width || ty >= room.height) return null;
    return { x: tx, y: ty };
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!editMode) return;
    const t = tileFromEvent(e);
    if (t) onTileClick(t.x, t.y);
  };

  return (
    <canvas
      ref={canvasRef}
      onClick={handleClick}
      onMouseMove={(e) => {
        hoverRef.current = editMode ? tileFromEvent(e) : null;
      }}
      onMouseLeave={() => {
        hoverRef.current = null;
      }}
      role="img"
      aria-label={`${room.name}: ${room.width} by ${room.height} tile floor plan`}
      style={{
        width: cssW,
        maxWidth: "100%",
        height: "auto",
        cursor: editMode ? "crosshair" : "default",
      }}
      data-testid="cryptlock-canvas"
      data-ghost-tiles={ghostPath.length}
    />
  );
};

function tileLabel(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number, color: string) {
  ctx.fillStyle = color;
  ctx.font = `600 8.5px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(text, cx, y);
}

/** Key glyph: bow ring, shaft, two teeth. */
function drawKey(ctx: CanvasRenderingContext2D, cx: number, cy: number, color: string) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx - 8, cy, 5.5, 0, Math.PI * 2);
  ctx.moveTo(cx - 2.5, cy);
  ctx.lineTo(cx + 12, cy);
  ctx.moveTo(cx + 7, cy);
  ctx.lineTo(cx + 7, cy + 4.5);
  ctx.moveTo(cx + 11.5, cy);
  ctx.lineTo(cx + 11.5, cy + 5.5);
  ctx.stroke();
  ctx.restore();
}

/** One-way passage drawn as a diode symbol (triangle + bar) pointing in the permitted direction. */
function drawOneWay(ctx: CanvasRenderingContext2D, cx: number, cy: number, rotation: number, C: Palette) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.strokeStyle = C.red;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(-26, 0);
  ctx.lineTo(-9, 0);
  ctx.moveTo(9, 0);
  ctx.lineTo(26, 0);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-9, -10);
  ctx.lineTo(7, 0);
  ctx.lineTo(-9, 10);
  ctx.closePath();
  ctx.fillStyle = C.redFill;
  ctx.fill();
  ctx.stroke();
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(9, -10);
  ctx.lineTo(9, 10);
  ctx.stroke();
  ctx.restore();
}

/** Ghost Playtester head: flat silhouette with a halo (paper-coloured) so it reads over the trace. */
function drawGhost(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  halo = "#FFFFFF",
  eyes = "#FFFFFF"
) {
  const r = 10;
  const top = y - 2;
  const bottom = y + 10;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x - r, bottom);
  ctx.lineTo(x - r, top);
  ctx.arc(x, top, r, Math.PI, 0);
  ctx.lineTo(x + r, bottom);
  const w = (2 * r) / 3;
  for (let i = 0; i < 3; i++) {
    const x0 = x + r - i * w;
    ctx.quadraticCurveTo(x0 - w / 2, bottom - 5, x0 - w, bottom);
  }
  ctx.closePath();
  ctx.lineWidth = 3;
  ctx.strokeStyle = halo;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = eyes;
  ctx.beginPath();
  ctx.arc(x - 3.5, top + 1, 2, 0, Math.PI * 2);
  ctx.moveTo(x + 5.5, top + 1);
  ctx.arc(x + 3.5, top + 1, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export { parseCoord };

import { SCORE_LABEL, SCORE_MAX, type Scores } from "./page.ts";

const AXES = Object.keys(SCORE_LABEL) as (keyof Scores)[];
const CENTER = { x: 130, y: 96 };
const RADIUS = 64;

function point(axis: number, distance: number): { x: number; y: number } {
  const angle = (axis / AXES.length) * 2 * Math.PI - Math.PI / 2;
  return {
    x: Math.round((CENTER.x + Math.cos(angle) * distance) * 10) / 10,
    y: Math.round((CENTER.y + Math.sin(angle) * distance) * 10) / 10,
  };
}

function polygon(distanceOf: (axis: number) => number): string {
  return AXES.map((_, i) => point(i, distanceOf(i)))
    .map(({ x, y }) => `${x},${y}`)
    .join(" ");
}

// Every corner carries its name and value, so the shape is never the only cue.
export function renderRadar(scores: Scores): string {
  const summary = AXES.map((a) => `${SCORE_LABEL[a]} ${scores[a]}`).join("、");
  const rings = [0.25, 0.5, 0.75, 1]
    .map((part) => `<polygon class="ring" points="${polygon(() => part * RADIUS)}"/>`)
    .join("");
  const corners = AXES.map((axis, i) => {
    const end = point(i, RADIUS);
    const dot = point(i, (scores[axis] / SCORE_MAX) * RADIUS);
    const label = point(i, RADIUS + 13);
    const side = Math.abs(end.x - CENTER.x) < 1 ? "middle" : end.x > CENTER.x ? "start" : "end";
    return `<line class="ring" x1="${CENTER.x}" y1="${CENTER.y}" x2="${end.x}" y2="${end.y}"/><circle cx="${dot.x}" cy="${dot.y}" r="4"/><text x="${label.x}" y="${label.y + 4}" text-anchor="${side}">${SCORE_LABEL[axis]} <tspan>${scores[axis]}</tspan></text>`;
  });
  return `<svg class="radar" viewBox="0 0 260 178" role="img" aria-label="${summary}">${rings}<polygon class="area" points="${polygon((i) => (scores[AXES[i]!] / SCORE_MAX) * RADIUS)}"/>${corners.join("")}</svg>`;
}

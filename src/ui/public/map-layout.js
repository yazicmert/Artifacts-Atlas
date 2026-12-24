/**
 * Where the map's marks go, so that no label lies on another mark or label. Labels keep one
 * size on screen at any zoom, so the marks are placed in screen pixels, for the window as it
 * is: spread along an ellipse in their order, then moved apart until their boxes (mark, share
 * bar and label) no longer touch. Where a ring has no room they stand in rows. The largest zoom
 * that works is used. Pure numbers, no DOM.
 */

const GAP = 8;
const ZOOMS = [1.1, 1, 0.9, 0.8, 0.7, 0.6, 0.5];

/** The box of a mark and its label around its center, in screen pixels at this zoom. */
export function markBox(mark, zoom) {
  const r = Math.max(mark.radius * zoom, mark.minRadius || 0);
  return {
    half: Math.max(r, (mark.labelWidth || 0) / 2) + GAP / 2,
    top: r + GAP / 2,
    bottom: r + (mark.labelHeight || 0) + GAP / 2
  };
}

/** How far two boxes reach into each other, or null when they do not touch. */
function overlap(a, b) {
  const x = a.box.half + b.box.half - Math.abs(a.x - b.x);
  const y = Math.min(a.y + a.box.bottom, b.y + b.box.bottom) - Math.max(a.y - a.box.top, b.y - b.box.top);
  return x > 0.01 && y > 0.01 ? { x, y } : null;
}

function countOverlaps(placed) {
  let n = 0;
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) if (overlap(placed[i], placed[j])) n += 1;
  return n;
}

/** Rows of equal cells around the marks that stay put, or false when there are too few cells. */
function placeInRows(placed, width, height) {
  const around = placed.filter((p) => !p.pinned);
  const fixed = placed.filter((p) => p.pinned);
  const cellWidth = 2 * Math.max(...around.map((p) => p.box.half));
  const top = Math.max(...around.map((p) => p.box.top));
  const cellHeight = top + Math.max(...around.map((p) => p.box.bottom));
  const rows = Math.floor(height / cellHeight);
  const columns = Math.floor(width / cellWidth);
  const cells = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const cell = {
        x: ((column + 0.5) / columns - 0.5) * width,
        y: ((row + 0.5) / rows - 0.5) * height - cellHeight / 2 + top,
        box: { half: cellWidth / 2, top, bottom: cellHeight - top }
      };
      if (!fixed.some((f) => overlap(cell, f))) cells.push(cell);
    }
  }
  if (cells.length < around.length) return false;
  // Spread over the cells there are, so no row is left empty
  around.forEach((p, i) => {
    const cell = cells[Math.floor((i * cells.length) / around.length)];
    p.x = cell.x;
    p.y = cell.y;
  });
  return true;
}

/**
 * Where the first of a few marks stands: near the top, turned so that none is straight above or
 * below the middle, where its line would run through the labels under the marks.
 */
export function firstAngle(count) {
  const top = -Math.PI / 2;
  if (count > 8) return top;
  const step = (Math.PI * 2) / count;
  const nearestUpright = (from) => Math.min(...Array.from({ length: count }, (_, i) => Math.abs(Math.cos(from + i * step))));
  let best = top;
  for (let i = 1; i <= 12; i++) {
    const from = top - (i * step) / 12;
    if (nearestUpright(from) > nearestUpright(best) + 1e-9) best = from;
  }
  return best;
}

/**
 * @param {Array<{id:string, radius:number, minRadius?:number, labelWidth?:number, labelHeight?:number, pinned?:boolean}>} marks
 * @param {{width:number, height:number}} area the free part of the window, its middle at 0,0
 * @returns {{zoom:number, positions:Map<string,{x:number,y:number}>, overlaps:number}|null} positions
 *   in the map's own units (screen pixels divided by the zoom)
 */
export function placeMarks(marks, { width, height }) {
  if (!marks.length || !(width > 0) || !(height > 0)) return null;
  let best = null;
  for (const zoom of ZOOMS) {
    const placed = marks.map((m) => ({ id: m.id, pinned: Boolean(m.pinned), box: markBox(m, zoom), x: 0, y: 0 }));
    const around = placed.filter((p) => !p.pinned);
    const reach = (p) => ({
      x: Math.max(0, width / 2 - p.box.half),
      top: Math.min(0, p.box.top - height / 2),
      bottom: Math.max(0, height / 2 - p.box.bottom)
    });
    const from = firstAngle(around.length);
    around.forEach((p, i) => {
      const angle = (i / around.length) * Math.PI * 2 + from;
      // Many marks start on two rings
      const ring = around.length > 14 && i % 2 ? 0.55 : 0.92;
      const r = reach(p);
      p.x = Math.cos(angle) * Math.min(r.x, r.bottom * 1.7) * ring;
      p.y = Math.sin(angle) * (Math.sin(angle) < 0 ? -r.top : r.bottom) * ring;
    });
    for (let step = 0; step < 400; step++) {
      let moved = false;
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          const a = placed[i];
          const b = placed[j];
          const o = overlap(a, b);
          if (!o || (a.pinned && b.pinned)) continue;
          moved = true;
          // Apart along the shorter way, shared between the two unless one stays put
          const axis = o.x < o.y ? 'x' : 'y';
          const middle = (p) => (axis === 'x' ? p.x : p.y + (p.box.bottom - p.box.top) / 2);
          const sign = middle(a) < middle(b) || (middle(a) === middle(b) && i < j) ? -1 : 1;
          const push = (o[axis] + 0.5) * sign;
          if (a.pinned) b[axis] -= push;
          else if (b.pinned) a[axis] += push;
          else {
            a[axis] += push / 2;
            b[axis] -= push / 2;
          }
        }
      }
      for (const p of around) {
        const r = reach(p);
        p.x = Math.max(-r.x, Math.min(r.x, p.x));
        p.y = Math.max(r.top, Math.min(r.bottom, p.y));
      }
      if (!moved) break;
    }
    let overlaps = countOverlaps(placed);
    if (overlaps > 0 && placeInRows(placed, width, height)) overlaps = countOverlaps(placed);
    if (!best || overlaps < best.overlaps) {
      best = { zoom, overlaps, positions: new Map(placed.map((p) => [p.id, { x: p.x / zoom, y: p.y / zoom }])) };
    }
    if (overlaps === 0) break;
  }
  return best;
}

/** A label short enough for the map; a file keeps its ending. The full name is in its details. */
export function shortLabel(text, max = 34) {
  const chars = Array.from(String(text ?? ''));
  if (chars.length <= max) return chars.join('');
  const tail = Math.floor((max - 1) / 3);
  return `${chars.slice(0, max - 1 - tail).join('')}…${chars.slice(-tail).join('')}`;
}

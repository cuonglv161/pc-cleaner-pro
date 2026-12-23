'use strict';

/**
 * Bruls-Huizing-van Wijk Squarified Treemap Layout Engine.
 * Produces clean, aspect-ratio-optimized rectangles matching the reference Disk Analysis view.
 */
window.SquarifiedTreemap = (function () {
  const PALETTE = [
    '#5B92F5', // Blue
    '#34A86B', // Emerald
    '#E0A43E', // Amber
    '#CC4E46', // Crimson
    '#8E7CE6', // Violet
    '#299FA3', // Teal
    '#DB619A', // Rose
    '#798D32', // Olive
    '#7EB0F7', // Sky
    '#3EB57B', // Mint
    '#E6AC4E', // Gold
    '#6B7280'  // Slate
  ];

  function worstAspect(row, sideLength) {
    if (!row.length || sideLength <= 0) return Infinity;
    let sum = 0;
    let maxA = 0;
    let minA = Infinity;
    for (const r of row) {
      sum += r.area;
      if (r.area > maxA) maxA = r.area;
      if (r.area < minA) minA = r.area;
    }
    if (minA <= 0) return Infinity;
    const s2 = sideLength * sideLength;
    const sum2 = sum * sum;
    return Math.max((s2 * maxA) / sum2, sum2 / (s2 * minA));
  }

  function layoutRow(row, rect, out) {
    const rowArea = row.reduce((acc, r) => acc + r.area, 0);
    if (rect.w >= rect.h) {
      const colW = rect.h > 0 ? rowArea / rect.h : 0;
      let y = rect.y;
      for (const item of row) {
        const h = colW > 0 ? item.area / colW : 0;
        out.push({ ...item, x: rect.x, y, w: colW, h });
        y += h;
      }
      rect.x += colW;
      rect.w = Math.max(0, rect.w - colW);
    } else {
      const rowH = rect.w > 0 ? rowArea / rect.w : 0;
      let x = rect.x;
      for (const item of row) {
        const w = rowH > 0 ? item.area / rowH : 0;
        out.push({ ...item, x, y: rect.y, w, h: rowH });
        x += w;
      }
      rect.y += rowH;
      rect.h = Math.max(0, rect.h - rowH);
    }
  }

  function computeLayout(items, width, height) {
    const positive = items.filter((i) => i.size > 0);
    if (!positive.length || width <= 0 || height <= 0) return [];

    // Group tiny tail items into "Khác / Others" if > 24 items
    let displayItems = positive;
    if (positive.length > 24) {
      const head = positive.slice(0, 23);
      const tailSize = positive.slice(23).reduce((a, b) => a + b.size, 0);
      displayItems = [...head, { name: 'Khác...', path: null, isDir: false, size: tailSize, isOther: true }];
    }

    const totalSize = displayItems.reduce((acc, i) => acc + i.size, 0);
    const totalArea = width * height;
    const scaled = displayItems.map((item, idx) => ({
      ...item,
      area: (item.size / totalSize) * totalArea,
      color: PALETTE[idx % PALETTE.length]
    }));

    const out = [];
    const rect = { x: 0, y: 0, w: width, h: height };
    let row = [];

    for (const item of scaled) {
      const shortSide = Math.min(rect.w, rect.h);
      if (row.length === 0) {
        row.push(item);
      } else {
        const currentWorst = worstAspect(row, shortSide);
        const nextWorst = worstAspect([...row, item], shortSide);
        if (nextWorst <= currentWorst) {
          row.push(item);
        } else {
          layoutRow(row, rect, out);
          row = [item];
        }
      }
    }
    if (row.length > 0) {
      layoutRow(row, rect, out);
    }
    return out;
  }

  function render(container, items, formatBytesFn, onSelectFolder) {
    container.innerHTML = '';
    const width = container.clientWidth || 760;
    const height = container.clientHeight || 300;
    const rects = computeLayout(items, width, height);

    if (!rects.length) {
      const empty = document.createElement('div');
      empty.className = 'treemap-empty';
      empty.textContent = '0 B';
      container.appendChild(empty);
      return;
    }

    const gap = 4;
    for (const r of rects) {
      if (r.w < 4 || r.h < 4) continue;
      const tile = document.createElement('div');
      tile.className = 'treemap-tile' + (r.isDir ? ' clickable' : '');
      tile.style.left = `${r.x + gap / 2}px`;
      tile.style.top = `${r.y + gap / 2}px`;
      tile.style.width = `${Math.max(2, r.w - gap)}px`;
      tile.style.height = `${Math.max(2, r.h - gap)}px`;
      tile.style.backgroundColor = r.color;
      tile.title = `${r.name} (${formatBytesFn(r.size)})`;

      if (r.w >= 72 && r.h >= 42) {
        const nameEl = document.createElement('div');
        nameEl.className = 'treemap-name';
        nameEl.textContent = r.name;
        const sizeEl = document.createElement('div');
        sizeEl.className = 'treemap-size';
        sizeEl.textContent = formatBytesFn(r.size);
        tile.appendChild(nameEl);
        tile.appendChild(sizeEl);
      }

      if (r.isDir && r.path && typeof onSelectFolder === 'function') {
        tile.addEventListener('click', () => onSelectFolder(r.path));
      }
      container.appendChild(tile);
    }
  }

  return { render };
})();

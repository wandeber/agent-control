const widths = [0.5, 1, 1.5, 2] as const;
export type WidgetWidth = typeof widths[number];
export type WidgetEdge = "left" | "right";

// Placements from the original three-bay dashboard use six half-bay coordinates.
export const facadeWidths = [3, 4, 5, 6];
export const widgetColumns = facadeWidths[0] * 2;

export type WidgetPlacement = { row: number; column: number; width: WidgetWidth; columns?: number };
export type WidgetPositions = Record<string, WidgetPlacement>;
export type WidgetSpec = { id: string; defaultWidth?: WidgetWidth; minWidth?: WidgetWidth };
export type GridItem = { row: number; column: number; span: number };

export function readWidgetPositions(raw: string | null, widgets: WidgetSpec[] = []): WidgetPositions {
  try {
    const parsed: unknown = JSON.parse(raw ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const positions: WidgetPositions = Object.fromEntries(Object.entries(parsed).filter(([, value]) => {
      if (!value || typeof value !== "object") return false;
      const { row, column, width, columns = widgetColumns } = value as Partial<WidgetPlacement>;
      return typeof row === "number" && Number.isSafeInteger(row) && row >= 0 && row < 512
        && typeof column === "number" && Number.isInteger(column) && column >= 0
        && typeof columns === "number" && facadeWidths.includes(columns / 2)
        && width !== undefined && widths.includes(width) && column + width * 2 <= columns;
    }));
    // Older layouts could put an agenda in half a bay. Keep its anchor when widening it.
    for (const { id, minWidth } of widgets) {
      const saved = positions[id];
      if (minWidth && saved?.width < minWidth) {
        positions[id] = savedWidgetPlacement({ ...saved, span: saved.width * 2 }, saved.columns ?? widgetColumns, minWidth);
      }
    }
    return positions;
  } catch {
    return {};
  }
}

export function widgetFits(row: number, column: number, span: number, occupied: GridItem[]) {
  return column >= 0 && !occupied.some(item => item.row === row
    && column < item.column + item.span && item.column < column + span);
}

export function availableSlot(row: number, fromColumn: number, span: number, columns: number, occupied: GridItem[]): GridItem {
  const candidates = Array.from({ length: columns - span + 1 }, (_, index) => index)
    .filter(column => span % 2 === 1 || column % 2 === 0 || column === fromColumn)
    .sort((left, right) => Math.abs(left - fromColumn) - Math.abs(right - fromColumn));
  for (let nextRow = row; ; nextRow++) {
    const column = candidates.find(nextColumn => widgetFits(nextRow, nextColumn, span, occupied));
    if (column !== undefined) return { row: nextRow, column, span };
  }
}

function horizontalAnchor(saved: WidgetPlacement) {
  return saved.column / ((saved.columns ?? widgetColumns) - saved.width * 2);
}

// Either edge can end on a half bay, including the left edge of a full-width card.
function columnAt(fraction: number, columns: number, span: number) {
  return Math.round(fraction * (columns - span));
}

export function projectWidget(saved: WidgetPlacement, columns: number): GridItem {
  const span = Math.min(columns, saved.width * 2);
  const column = (saved.columns ?? widgetColumns) === columns
    ? saved.column : columnAt(horizontalAnchor(saved), columns, span);
  return { row: saved.row, column, span };
}

export function savedWidgetPlacement({ row, column, span }: GridItem, columns: number, width: WidgetWidth, previous?: WidgetPlacement): WidgetPlacement {
  // A vertical move on a narrower screen must not clear the original anchor.
  if (previous && width === previous.width && column === projectWidget(previous, columns).column) {
    return { ...previous, row: Math.min(row, 511) };
  }
  const fraction = columns > span ? column / (columns - span) : previous ? horizontalAnchor(previous) : 0;
  const basis = Math.max(widgetColumns, columns);
  return { row: Math.min(row, 511), column: columnAt(fraction, basis, width * 2), width,
    ...(basis === widgetColumns ? {} : { columns: basis }) };
}

export function resizeLimits(widget: WidgetSpec, area: GridItem, columns: number, edge: WidgetEdge) {
  const space = edge === "left" ? area.column + area.span : columns - area.column;
  return { min: widget.minWidth ?? widths[0], max: Math.min(widths[widths.length - 1], space / 2) };
}

// The delta is measured in half bays from the start of the drag, never from a reflowed tile.
export function resizeWidget(positions: WidgetPositions, widget: WidgetSpec, area: GridItem, columns: number,
  edge: WidgetEdge, delta: number): WidgetPositions {
  const { min, max } = resizeLimits(widget, area, columns, edge);
  const span = Math.max(min * 2, Math.min(max * 2, area.span + (edge === "left" ? -delta : delta)));
  if (span === area.span) return positions;
  const column = edge === "left" ? area.column + area.span - span : area.column;
  const saved = savedWidgetPlacement({ ...area, column, span }, columns, widths[span - 1], positions[widget.id]);
  // Reserve the resized card first. A displaced pin can reclaim its original spot when space returns.
  const others = { ...positions };
  delete others[widget.id];
  return { [widget.id]: saved, ...others };
}

export function packOfficeTiles(tiles: { area: GridItem; height: number; automatic?: boolean }[], columns: number, gap: number) {
  const ends = Array<number>(columns).fill(0);
  const rows = Array<number>(columns).fill(0);
  const packed = tiles.map(({ area, height, automatic }) => {
    let { column, row } = area;
    const { span } = area;
    const start = (at: number) => Math.max(...ends.slice(at, at + span));
    // Once all anchors are in place, let the next tile use the shortest available bay.
    if (automatic) {
      for (let at = 0; at + span <= columns; at += span % 2 ? 1 : 2) {
        if (start(at) < start(column)) column = at;
      }
      row = Math.max(...rows.slice(column, column + span));
    }
    const top = start(column);
    ends.fill(top + height + gap, column, column + span);
    rows.fill(row + 1, column, column + span);
    return { top, area: { row, column, span } };
  });
  return { tiles: packed, height: Math.max(0, Math.max(...ends) - gap) };
}

// Inside the building, use the whole row when no widget needs the space.
// A widget can divide a row into two independent runs of rooms.
function expandRoomRows(rooms: GridItem[], widgets: GridItem[], columns: number) {
  const rows = new Map<number, GridItem[]>();
  for (const room of rooms) {
    const sameRow = rows.get(room.row);
    if (sameRow) sameRow.push(room);
    else rows.set(room.row, [room]);
  }
  for (const [row, rowRooms] of rows) {
    const boundaries = widgets.filter(item => item.row === row).sort((a, b) => a.column - b.column);
    boundaries.push({ row, column: columns, span: 0 });
    let start = 0;
    for (const boundary of boundaries) {
      const section = rowRooms.filter(room => room.column >= start && room.column < boundary.column);
      section.forEach((room, index) => {
        const width = (boundary.column - start) / section.length;
        room.column = start + Math.floor(index * width);
        room.span = start + Math.floor((index + 1) * width) - room.column;
      });
      start = boundary.column + boundary.span;
    }
  }
}

export function placeOfficeGrid(widgets: WidgetSpec[], positions: WidgetPositions, roomCount: number, columns: number, expandRooms = false) {
  const layout = new Map<string, GridItem>();
  const occupied: GridItem[] = [];
  const rooms: GridItem[] = [];
  const addRoom = () => {
    const placement = availableSlot(rooms.at(-1)?.row ?? 0, 0, 2, columns, occupied);
    occupied.push(placement);
    rooms.push(placement);
  };
  const pins = new Map(Object.keys(positions).map((id, index) => [id, index]));
  const ordered = [...widgets].sort((a, b) => (pins.get(a.id) ?? pins.size) - (pins.get(b.id) ?? pins.size));
  for (const widget of ordered) {
    const saved = Object.hasOwn(positions, widget.id) ? positions[widget.id] : undefined;
    // Keep an office in view before placing the automatic widgets, even in a single bay.
    if (!saved && roomCount && !rooms.length) addRoom();
    const defaultSpan = Math.min(columns, (widget.defaultWidth ?? 1) * 2);
    const target = saved ? projectWidget(saved, columns) : { row: 0, column: columns - defaultSpan, span: defaultSpan };
    const placement = availableSlot(target.row, target.column, target.span, columns, occupied);
    layout.set(widget.id, placement);
    occupied.push(placement);
  }
  while (rooms.length < roomCount) addRoom();
  if (expandRooms) expandRoomRows(rooms, Array.from(layout.values()), columns);
  return { widgets: layout, rooms };
}

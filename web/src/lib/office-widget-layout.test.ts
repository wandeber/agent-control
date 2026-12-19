import { describe, expect, it } from "vitest";
import { packOfficeTiles, placeOfficeGrid, readWidgetPositions, resizeWidget, savedWidgetPlacement } from "./office-widget-layout";

const widgets = [{ id: "calendar" }, { id: "teams" }];

describe("office widget layout", () => {
  it("packs tiles below the shorter neighbour without crossing a taller tile", () => {
    const layout = packOfficeTiles([
      { area: { row: 0, column: 0, span: 2 }, height: 300 },
      { area: { row: 0, column: 2, span: 2 }, height: 90 },
      { area: { row: 1, column: 2, span: 2 }, height: 80 },
      { area: { row: 2, column: 0, span: 4 }, height: 100 },
    ], 4, 13);
    expect(layout.tiles.map(tile => tile.top)).toEqual([0, 0, 103, 313]);
    expect(layout.height).toBe(413);
  });

  it("fills the bay below short widgets first when more offices arrive", () => {
    const layout = packOfficeTiles([
      { area: { row: 0, column: 0, span: 2 }, height: 390 },
      { area: { row: 0, column: 2, span: 2 }, height: 80 },
      { area: { row: 1, column: 0, span: 2 }, height: 390, automatic: true },
      { area: { row: 1, column: 2, span: 2 }, height: 390, automatic: true },
    ], 4, 13);
    expect(layout.tiles.slice(2)).toEqual([
      { top: 93, area: { row: 1, column: 2, span: 2 } },
      { top: 403, area: { row: 1, column: 0, span: 2 } },
    ]);
  });

  it("keeps the first office in view on a narrow screen unless the user pinned a widget there", () => {
    expect(placeOfficeGrid(widgets, {}, 1, 2).rooms[0].row).toBe(0);
    const pinned = { teams: { row: 0, column: 4, width: 1 } } as const;
    expect(placeOfficeGrid(widgets, pinned, 1, 2).rooms[0].row).toBe(1);
  });

  it("keeps a placed widget at the top right as offices appear and disappear", () => {
    const positions = { calendar: { row: 0, column: 4, width: 1 } } as const;
    for (const count of [1, 3, 10]) {
      const layout = placeOfficeGrid([...widgets].reverse(), positions, count, 6);
      expect(layout.widgets.get("calendar")).toEqual({ row: 0, column: 4, span: 2 });
      expect(layout.widgets.get("teams")).toEqual({ row: 0, column: 2, span: 2 });
      expect(layout.rooms[0]).toEqual({ row: 0, column: 0, span: 2 });
      expect(new Set(layout.rooms.map(({ row, column }) => `${row}:${column}`)).size).toBe(count);
    }
  });

  it("fits half and double-width widgets and restores the preferred widths after widening", () => {
    const positions = { calendar: { row: 0, column: 2, width: 2 }, teams: { row: 0, column: 1, width: 0.5 } } as const;
    const compact = placeOfficeGrid(widgets, positions, 1, 2);
    expect(compact.widgets.get("calendar")).toEqual({ row: 0, column: 0, span: 2 });
    expect(compact.widgets.get("teams")).toEqual({ row: 1, column: 0, span: 1 });
    expect(compact.rooms).toEqual([{ row: 2, column: 0, span: 2 }]);
    const wide = placeOfficeGrid(widgets, positions, 1, 6);
    expect(wide.widgets.get("calendar")).toEqual({ row: 0, column: 2, span: 4 });
    expect(wide.widgets.get("teams")).toEqual({ row: 0, column: 1, span: 1 });
    expect(wide.rooms).toEqual([{ row: 1, column: 0, span: 2 }]);
  });

  it("keeps a single interior room full-size when its widget is on another row", () => {
    const positions = { calendar: { row: 1, column: 4, width: 1 } } as const;
    const layout = placeOfficeGrid([widgets[0]], positions, 1, 4, true);
    expect(layout.rooms).toEqual([{ row: 0, column: 0, span: 4 }]);
    expect(layout.widgets.get("calendar")).toEqual({ row: 1, column: 2, span: 2 });
  });

  it("preserves the right edge after moving down in a single bay and reopening on a wide screen", () => {
    const pinned = { row: 0, column: 4, width: 1 } as const;
    const calendar = savedWidgetPlacement({ row: 2, column: 0, span: 2 }, 2, 1, pinned);
    expect(placeOfficeGrid(widgets, { calendar }, 5, 6).widgets.get("calendar")).toEqual({ row: 2, column: 4, span: 2 });
  });

  it("widens a saved half-bay calendar against the right edge without resizing other widgets", () => {
    const saved = '{"calendar":{"row":2,"column":5,"width":0.5},"teams":{"row":1,"column":0,"width":0.5}}';
    expect(readWidgetPositions(saved, [{ id: "calendar", minWidth: 1 }, { id: "teams" }])).toEqual({
      calendar: { row: 2, column: 4, width: 1 },
      teams: { row: 1, column: 0, width: 0.5 }
    });
  });

  it("keeps the right edge fixed when expanding over a pin and restores the neighbour after shrinking", () => {
    const calendar = { id: "calendar", minWidth: 1 } as const;
    const saved = { teams: { row: 0, column: 2, width: 1 }, calendar: { row: 0, column: 4, width: 1 } } as const;
    const resized = resizeWidget(saved, calendar, { row: 0, column: 4, span: 2 }, 6, "left", -1);
    const reopened = readWidgetPositions(JSON.stringify(resized), [calendar]);
    const layout = placeOfficeGrid([widgets[1], calendar], reopened, 1, 6);
    const area = layout.widgets.get("calendar")!;
    expect(area).toEqual({ row: 0, column: 3, span: 3 });
    expect(layout.widgets.get("teams")).toEqual({ row: 0, column: 0, span: 2 });
    const smaller = resizeWidget(reopened, calendar, area, 6, "left", 3);
    expect(smaller).toEqual(saved);
    expect(placeOfficeGrid(widgets, smaller, 1, 6).widgets.get("teams")).toEqual({ row: 0, column: 2, span: 2 });
  });

  it("keeps a half-bay offset when dragging the right edge up to the boundary", () => {
    const resized = resizeWidget({}, widgets[1], { row: 1, column: 1, span: 1 }, 4, "right", 8);
    expect(placeOfficeGrid(widgets, resized, 2, 4).widgets.get("teams")).toEqual({ row: 1, column: 1, span: 3 });
  });

  it("restores a pin in the sixth bay after editing a narrow layout", () => {
    const wide = savedWidgetPlacement({ row: 0, column: 10, span: 2 }, 12, 1);
    const saved = readWidgetPositions(JSON.stringify({ calendar: wide }));
    const compact = placeOfficeGrid(widgets, saved, 4, 6).widgets.get("calendar")!;
    expect(compact).toEqual({ row: 0, column: 4, span: 2 });
    const calendar = savedWidgetPlacement({ ...compact, row: 1 }, 6, 1, saved.calendar);
    expect(placeOfficeGrid(widgets, { calendar }, 4, 12).widgets.get("calendar"))
      .toEqual({ row: 1, column: 10, span: 2 });
  });

  it("restores valid saved preferences when a different widget has invalid saved data", () => {
    expect(readWidgetPositions('{"calendar":{"row":2,"column":4,"width":1},"teams":{"row":0,"column":4,"width":2},"mail":{"row":1e9,"column":0,"width":1}}'))
      .toEqual({ calendar: { row: 2, column: 4, width: 1 } });
  });
});

import { expect, it } from "vitest";
import type { ActivityItem } from "./activity";
import { commonOffice, departmentSignal, projectDirectory, projectFolderName } from "./office";

it("keeps the absolute project path for chat and displays only its last folder", () => {
  for (const path of ["C:\\Work\\My Game\\", "D:/Work/My Game", "\\\\studio\\art\\My Game", "/work/My Game"]) {
    expect(projectDirectory(path)).toBe(path);
    expect(projectFolderName(path)).toBe("My Game");
  }
  expect(projectDirectory("C:relative")).toBe("");
  expect(projectDirectory("work/game")).toBe("");
});

const session: ActivityItem = {
  id: "art", name: "Painter", project: "Game", source: "codex", state: "working", updatedAt: 1,
};

it("shows standalone sessions and their children without duplicating department work", () => {
  const floor = commonOffice([
    { ...session, inOffice: true, definitionId: "artist" },
    { ...session, id: "assigned-child", parentId: "art", source: "pi" },
    { ...session, id: "standalone", definitionId: "artist", projectId: "game-folder", source: "codex-cli" },
    { ...session, id: "child", parentId: "standalone", project: "", source: "openchamber" },
  ], 2);
  expect(floor.sessions.map(s => s.id)).toEqual(["standalone", "child"]);
  expect(floor.projects).toEqual([{ id: "game-folder", name: "Game", states: ["working", "working"] }]);
  expect(floor.present.find(m => m.item.id === "child")?.parent).toBe("Painter");
});

it("keeps live sessions on the floor while earlier conversations move to history", () => {
  const floor = commonOffice([
    session,
    { ...session, id: "waiting", state: "waiting" },
    { ...session, id: "break", state: "completed", updatedAt: 895_000 },
    { ...session, id: "past", state: "completed" },
  ], 905_000);
  expect(floor.present.map(member => member.state).sort()).toEqual(["idle", "waiting", "working"]);
  expect(floor.sessions).toHaveLength(4);
});

it("keeps the light on while a teammate needs input", () => {
  expect(departmentSignal(["working", "waiting", "idle"])).toMatchObject({ working: 1, waiting: true });
});

it("counts work that continues after the department assignment finishes", () => {
  expect(departmentSignal(["completed", "working"], "completed")).toMatchObject({ status: "working", working: 1 });
});

it("distinguishes queued work from a lit window", () => {
  expect(departmentSignal(["queued", "completed"], "running")).toMatchObject({ status: "queued", working: 0 });
});

it("drops stale light and input indicators when the office disconnects", () => {
  expect(departmentSignal(["working", "waiting"], "running", true)).toMatchObject({
    status: "unknown", working: 0, waiting: false,
  });
});

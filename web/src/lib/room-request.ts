import { controlApiBase } from "./api";

type Room = "teams" | "calendar" | "mail" | "telegram" | "relay" | "system";

async function requestRoom(room: Room, path: string, method: string, body?: unknown, signal?: AbortSignal) {
  const base = new URL(controlApiBase());
  if (base.protocol !== "http:" || base.hostname !== "localhost" || base.username || base.password) throw new Error("This room requires the local desktop service.");
  const result = await fetch(new URL(`/api/control/rooms/${room}${path}`, base), { method, signal, cache: "no-store", redirect: "error",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!result.ok) {
    const response = await result.json().catch(() => undefined);
    throw new Error(typeof response?.error === "string" ? response.error : "The room is unavailable.");
  }
  return result;
}

export async function roomRequest<T>(room: Room, path = "", method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return (await requestRoom(room, path, method, body, signal)).json() as Promise<T>;
}

export async function roomAudio(room: "teams" | "telegram", id: string, signal: AbortSignal, compatible = false) {
  const result = await requestRoom(room, `/audio/${encodeURIComponent(id)}${compatible ? "?format=wav" : ""}`, "GET", undefined, signal);
  if (!result.headers.get("content-type")?.startsWith("audio/")) throw new Error("This message has no playable audio.");
  return result.blob();
}

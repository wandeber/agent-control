import { questionTables } from "./storage/question-schema.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SqliteStore } from "./storage/sqlite-store.js";

/** Only called through the local console origin guard. WebKit probes media with byte ranges. */
export function serveQuestionMedia(store: SqliteStore, request: IncomingMessage, response: ServerResponse, questionId: string, id: string) {
  const { media } = questionTables(questionId);
  const match = store.db.prepare(`select mime,length(body) as size from ${media} where question_id=? and id=?`)
    .get(questionId, id) as { mime: string; size: number } | undefined;
  if (!match) { response.writeHead(404).end(); return; }
  const { size, mime } = match;
  const range = request.headers.range;
  const bytes = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = bytes && bytes[1] ? Number(bytes[1]) : bytes && bytes[2] ? Math.max(0, size - Number(bytes[2])) : 0;
  const end = bytes && bytes[1] && bytes[2] ? Math.min(Number(bytes[2]), size - 1) : size - 1;
  if (range && (!bytes || (!bytes[1] && !bytes[2]) || start > end)) {
    response.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
    return;
  }
  const data = store.db.prepare(`select substr(body,?,?) from ${media} where question_id=? and id=?`)
    .pluck().get(start + 1, end - start + 1, questionId, id) as Buffer | undefined;
  if (!data) { response.writeHead(404).end(); return; }
  response.writeHead(range ? 206 : 200, {
    "Content-Type": mime, "Content-Length": data.length, "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    ...(mime === "application/octet-stream" ? { "Content-Disposition": "attachment" } : {}),
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {})
  });
  response.end(data);
}

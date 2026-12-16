import { questionTables } from "../storage/question-schema.js";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import { ControllerError } from "./errors.js";
import { newId } from "./ids.js";
export const reviewFilesSchema = z.array(z.string().min(1).max(1024)).min(1).max(3);
const maximum = 32 * 1024 * 1024;
function mediaType(name, data) {
    const starts = (value, offset = 0) => data.toString("latin1", offset, offset + value.length) === value;
    switch (extname(name).toLowerCase()) {
        case ".png":
            if (starts("\x89PNG\r\n\x1a\n"))
                return "image/png";
            break;
        case ".jpeg":
        case ".jpg":
            if (starts("\xff\xd8\xff"))
                return "image/jpeg";
            break;
        case ".gif":
            if (starts("GIF87a") || starts("GIF89a"))
                return "image/gif";
            break;
        case ".webp":
            if (starts("RIFF") && starts("WEBP", 8))
                return "image/webp";
            break;
        case ".mp4":
            if (starts("ftyp", 4))
                return "video/mp4";
            break;
        case ".mov":
            if (starts("ftyp", 4))
                return "video/quicktime";
            break;
        case ".m4a":
            if (starts("ftyp", 4))
                return "audio/mp4";
            break;
        case ".webm":
            if (starts("\x1a\x45\xdf\xa3"))
                return "video/webm";
            break;
        case ".wav":
            if (starts("RIFF") && starts("WAVE", 8))
                return "audio/wav";
            break;
        case ".ogg":
        case ".opus":
            if (starts("OggS"))
                return "audio/ogg";
            break;
        case ".mp3":
            if (starts("ID3") || (data[0] === 255 && (data[1] & 0xe0) === 0xe0))
                return "audio/mpeg";
            break;
    }
}
// Never turn a question into a general filesystem reader. Bind the bytes once,
// under the authenticated worker's project, in the question's transaction.
export function attachReviews(store, question, directory, files, delivery = false) {
    if (!directory || !isAbsolute(directory))
        throw new ControllerError("File review requires a registered project directory.", "tool_error");
    let remaining = maximum;
    const save = store.db.prepare(`insert into ${questionTables(question).media} (question_id,id,source,mime,body) values (?,?,?,?,?)`);
    return files.map(source => {
        const invalid = new ControllerError(`Attach a ${delivery ? "regular" : "supported media"} file inside the agent project using a relative path, without symlinks or hidden files.`, "tool_error");
        const parts = source.split(/[\\/]/);
        if (parts.some(part => !part || part.startsWith(".") || /[:\x00-\x1f]/.test(part)))
            throw invalid;
        try {
            const root = realpathSync(directory);
            let path = root;
            for (const part of parts) {
                path = join(path, part);
                if (lstatSync(path).isSymbolicLink())
                    throw invalid;
            }
            const local = relative(root, realpathSync(path));
            if (!local || isAbsolute(local) || local.startsWith("..") || !lstatSync(path).isFile())
                throw invalid;
            const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                const stat = fstatSync(fd);
                if (!stat.isFile() || stat.nlink !== 1 || !stat.size)
                    throw invalid;
                if (stat.size > remaining)
                    throw new ControllerError("Review attachments cannot exceed 32 MiB combined.", "tool_error");
                const body = Buffer.alloc(stat.size);
                let cursor = 0;
                while (cursor < body.length) {
                    const count = readSync(fd, body, cursor, body.length - cursor, cursor);
                    if (!count)
                        throw invalid;
                    cursor += count;
                }
                const mime = mediaType(path, body) ?? (delivery ? "application/octet-stream" : undefined);
                if (!mime)
                    throw invalid;
                remaining -= body.length;
                const id = newId("review");
                save.run(question, id, source, mime, body);
                return { id, name: basename(path), mime, size: body.length };
            }
            finally {
                closeSync(fd);
            }
        }
        catch (error) {
            if (error instanceof ControllerError)
                throw error;
            throw invalid;
        }
    });
}

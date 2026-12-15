// The transcript and the publisher must agree about where a channel line
// ends and ordinary prose or a fenced example begins.
export function* channelCommands(lines, settled = true) {
    // A streaming adapter can return the tail repeatedly while it is still changing.
    const length = settled ? lines.length : lines.length - 1;
    let fence;
    let htmlEnd;
    for (let index = 0; index < length; index++) {
        const line = lines[index];
        if (htmlEnd) {
            if (htmlEnd.test(line))
                htmlEnd = undefined;
            continue;
        }
        const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
        if (marker) {
            if (!fence)
                fence = marker[1];
            else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim())
                fence = undefined;
            continue;
        }
        if (fence)
            continue;
        const htmlStart = /^\s*<(!--|pre\b|code\b|script\b|style\b|textarea\b)/iu.exec(line);
        if (htmlStart) {
            const end = htmlStart[1] === "!--" ? /-->/u : new RegExp(`</${htmlStart[1]}\\s*>`, "iu");
            if (!end.test(line.slice(htmlStart[0].length)))
                htmlEnd = end;
            continue;
        }
        const command = /^@(?:(team|company)|(call|dm)\[([^\[\]]+)\])[ \t]+(.+)$/u.exec(line);
        if (!command)
            continue;
        yield { index, scope: command[1] ?? command[2], target: command[3], text: command[4].trim() };
    }
}

export function roomTextLink(value) {
    try {
        const url = new URL(value);
        if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password)
            return url.href;
    }
    catch { /* An unsupported destination stays plain text. */ }
}

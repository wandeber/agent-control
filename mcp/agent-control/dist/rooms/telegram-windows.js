import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { link, lstat, open, readdir, unlink } from "node:fs/promises";
import { join, win32 } from "node:path";
// Use Windows PowerShell 5.1 and .NET Framework, which ship with supported
// Windows versions. Registration and key material travel only through pipes.
const storageScript = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadLine())
if ($request.operation) {
    Add-Type -AssemblyName System.Security
    $data = [Convert]::FromBase64String($request.data)
    $entropy = [Text.Encoding]::ASCII.GetBytes($request.purpose)
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    if ($request.operation -eq 'Protect') {
        $result = [Security.Cryptography.ProtectedData]::Protect($data, $entropy, $scope)
    } else {
        $result = [Security.Cryptography.ProtectedData]::Unprotect($data, $entropy, $scope)
    }
    [Console]::Write([Convert]::ToBase64String($result))
    exit
}

$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$sidType = [Security.Principal.SecurityIdentifier]
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
$fullControl = [Security.AccessControl.FileSystemRights]::FullControl

function Assert-RealDirectory([IO.DirectoryInfo]$item) {
    if (-not $item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Telegram storage requires local directories without reparse points.'
    }
}

function Open-PrivateDirectory([string]$path) {
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $sid, $fullControl, $inherit, 'None', 'Allow'))
    $item = [IO.Directory]::CreateDirectory($path, $acl)
    Assert-RealDirectory $item
    $actual = $item.GetAccessControl()
    $rules = @($actual.GetAccessRules($true, $true, $sidType))
    if (-not $actual.AreAccessRulesProtected -or $actual.GetOwner($sidType).Value -ne $sid.Value -or
        $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or
        $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne $fullControl -or
        $rules[0].InheritanceFlags -ne $inherit -or $rules[0].PropagationFlags -ne 'None') {
        throw 'Telegram storage is not private to this Windows user.'
    }
}

# Verify the existing LocalAppData path before creating anything below it.
$parent = [IO.Directory]::GetParent($request.directory)
while ($parent) {
    Assert-RealDirectory $parent
    $parent = $parent.Parent
}
Open-PrivateDirectory $request.directory
Open-PrivateDirectory $request.sessionDirectory
`;
function runWindowsStorage(request) {
    const systemRoot = process.env.SystemRoot;
    if (!systemRoot || !win32.isAbsolute(systemRoot))
        throw new Error("Windows Telegram storage is unavailable.");
    const shell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0");
    return new Promise((resolve, reject) => {
        const child = execFile(join(shell, "powershell.exe"), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", storageScript], {
            env: { ...process.env, windir: systemRoot, PSModulePath: process.env.PSModulePath || join(shell, "Modules") },
            cwd: systemRoot, windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024
        }, (error, stdout) => {
            if (error)
                reject(new Error("Windows could not access private Telegram storage."));
            else
                resolve(stdout.trim());
        });
        child.stdin?.on("error", () => { });
        child.stdin?.end(JSON.stringify(request) + "\n");
    });
}
async function fileInfo(path) {
    const info = await lstat(path).catch((error) => {
        if (error.code !== "ENOENT")
            throw error;
    });
    if (info && !info.isFile())
        throw new Error("Unsafe Telegram storage file.");
    return info;
}
async function readBlob(path) {
    const info = await fileInfo(path);
    if (!info)
        return;
    if (!info.size || info.size > 4096)
        throw new Error("Invalid protected Telegram data.");
    const file = await open(path, "r");
    try {
        const data = await file.readFile();
        if (data.length !== info.size)
            throw new Error("Invalid protected Telegram data.");
        return data;
    }
    finally {
        await file.close();
    }
}
// Flush the complete ciphertext before publishing it. A hard link on the same
// NTFS volume publishes atomically and cannot overwrite a concurrent writer.
async function writeNewBlob(path, data) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    const file = await open(temporary, "wx");
    try {
        try {
            await file.writeFile(data);
            await file.sync();
        }
        finally {
            await file.close();
        }
        await link(temporary, path);
    }
    finally {
        // A failed cleanup must not hide a successful publish or the original error.
        await unlink(temporary).catch(() => undefined);
    }
}
async function removeFile(path) {
    if (await fileInfo(path)) {
        await unlink(path).catch((error) => { if (error.code !== "ENOENT")
            throw error; });
    }
}
export function createWindowsTelegramStorage(scope) {
    const localAppData = process.env.LOCALAPPDATA;
    if (process.platform !== "win32" || !localAppData || !/^[a-z]:[\\/]/i.test(localAppData))
        return;
    if (!/^[a-f0-9]{64}$/.test(scope))
        throw new Error("Invalid Telegram storage scope.");
    const directory = join(localAppData, `AgentControl-Telegram-${scope}`);
    const sessionDirectory = join(directory, "telegram");
    const registrationFile = join(directory, "registration.dpapi");
    const keyFile = join(directory, "session-key.dpapi");
    const marker = join(sessionDirectory, "connected");
    let prepared;
    const prepare = () => prepared ??= runWindowsStorage({ directory, sessionDirectory }).catch(error => {
        prepared = undefined;
        throw error;
    });
    async function transform(operation, data, kind) {
        const result = await runWindowsStorage({ operation, data: data.toString("base64"), purpose: `agent-control:telegram:${scope}:${kind}` });
        const bytes = Buffer.from(result, "base64");
        if (!bytes.length || bytes.toString("base64") !== result)
            throw new Error("Invalid Windows Telegram storage response.");
        return bytes;
    }
    return {
        registration: {
            async read() {
                await prepare();
                const blob = await readBlob(registrationFile);
                if (blob)
                    return JSON.parse((await transform("Unprotect", blob, "registration")).toString("utf8"));
            },
            async write(project) {
                await prepare();
                const blob = await transform("Protect", Buffer.from(JSON.stringify(project)), "registration");
                await writeNewBlob(registrationFile, blob);
            },
            async remove() {
                await prepare();
                await removeFile(registrationFile);
            }
        },
        state: {
            directory: sessionDirectory,
            async wasConnected() {
                await prepare();
                return !!await fileInfo(marker);
            },
            async connected() {
                await prepare();
                await open(marker, "wx").then(file => file.close()).catch(async (error) => {
                    if (error.code !== "EEXIST" || !await fileInfo(marker))
                        throw error;
                });
            },
            async disconnected() {
                await prepare();
                await removeFile(marker);
            },
            async encryptionKey() {
                await prepare();
                let blob = await readBlob(keyFile);
                if (!blob) {
                    // A lost key must never be replaced while its database still exists.
                    if ((await readdir(sessionDirectory)).length) {
                        blob = await readBlob(keyFile);
                        if (!blob)
                            throw new Error("The existing Telegram session key is missing.");
                    }
                    else {
                        const key = randomBytes(32);
                        const protectedKey = await transform("Protect", key, "session");
                        try {
                            await writeNewBlob(keyFile, protectedKey);
                            return key.toString("base64");
                        }
                        catch (error) {
                            if (error.code !== "EEXIST")
                                throw error;
                            blob = await readBlob(keyFile);
                            if (!blob)
                                throw error;
                        }
                    }
                }
                const key = await transform("Unprotect", blob, "session");
                if (key.length !== 32)
                    throw new Error("Invalid Telegram storage key.");
                return key.toString("base64");
            }
        }
    };
}

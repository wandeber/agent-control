import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
/** No model prompt is sent: RPC discovery only, with executable resources off. */
export async function readPiModels(runtime, cwd, signal) {
    signal?.throwIfAborted();
    if (!runtime.compatible)
        return [];
    return new Promise(resolve => {
        const child = spawn(runtime.executable, ["--mode", "rpc", "--no-session", "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-approve", "--no-context-files", "--offline"], { cwd, env: { ...process.env, PI_OFFLINE: "1", PI_TELEMETRY: "0" }, stdio: ["pipe", "pipe", "pipe"] });
        let result = [], buffer = "", finished = false;
        const decoder = new StringDecoder("utf8");
        const cancel = () => child.kill("SIGKILL");
        signal?.addEventListener("abort", cancel, { once: true });
        const timeout = setTimeout(() => { child.kill("SIGKILL"); }, 15_000);
        const close = () => { if (!finished) {
            finished = true;
            clearTimeout(timeout);
            signal?.removeEventListener("abort", cancel);
            resolve(result);
        } };
        child.once("error", close);
        child.once("close", close);
        child.stdin.on("error", () => { });
        child.stderr.resume();
        child.stdout.on("data", chunk => {
            buffer += decoder.write(chunk);
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) {
                let response;
                try {
                    response = JSON.parse(line);
                }
                catch {
                    continue;
                }
                if (response.id !== "agent-control-models" || response.type !== "response")
                    continue;
                if (response.success && Array.isArray(response.data?.models)) {
                    result = response.data.models.flatMap((model) => {
                        if (typeof model.id !== "string" || typeof model.provider !== "string")
                            return [];
                        const mapping = model.thinkingLevelMap && typeof model.thinkingLevelMap === "object" ? model.thinkingLevelMap : {};
                        const efforts = model.reasoning === true ? ["off", "minimal", "low", "medium", "high", ...["xhigh", "max"].filter(level => mapping[level] !== undefined && mapping[level] !== null)] : ["off"];
                        return [{ id: model.id, display_name: typeof model.name === "string" ? model.name : model.id, model_provider: model.provider,
                                supported_reasoning_efforts: efforts.filter(level => mapping[level] !== null), available: true, catalog_available: true, run_validation_required: false }];
                    });
                }
                child.stdin.end();
            }
        });
        child.stdin.write(JSON.stringify({ id: "agent-control-models", type: "get_available_models" }) + "\n");
    });
}

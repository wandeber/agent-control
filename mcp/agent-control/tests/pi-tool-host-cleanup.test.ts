import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ControllerError } from "../src/core/errors.js";
import { enqueuePiJob, piConfigHash, readPiState, requestPiStop, supervisePi, type PiJob } from "../src/adapters/pi-rpc-runner.js";

const fixture = vi.hoisted(() => ({ duringPreparation: false, closeFailure: true, catalogHash: "pinned-catalog", tools: [] as string[], directTools: [] as string[], deferred: false, resources: false }));
vi.mock("../src/adapters/pi-configured-runtime.js", async original => ({
  ...await original<typeof import("../src/adapters/pi-configured-runtime.js")>(),
  preparePiConfiguredRuntime: async () => {
    const error = () => new ControllerError("Tool host exit is unconfirmed.", "backend_unavailable", { writer_exit_unconfirmed: true });
    if (fixture.duringPreparation) throw error();
    return { instructions: "fixture", skills: [], tools: fixture.tools, direct_tools: fixture.directTools, deferred: fixture.deferred, resources: fixture.resources, catalog_hash: fixture.catalogHash, close: async () => { if (fixture.closeFailure) throw error(); } };
  }
}));
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it.each([{ duringPreparation: false, exitConfirmed: false, catalog: "none" }, { duringPreparation: true, exitConfirmed: false, catalog: "none" }, { duringPreparation: false, exitConfirmed: true, catalog: "none" }, { duringPreparation: false, exitConfirmed: true, catalog: "direct" }, { duringPreparation: false, exitConfirmed: true, catalog: "deferred" }, { duringPreparation: false, exitConfirmed: true, catalog: "restore" }, { duringPreparation: false, exitConfirmed: true, catalog: "unsafe-history" }])("retains tool-host ownership and catalog identity: %j", async ({ duringPreparation, exitConfirmed, catalog }) => {
  if (process.platform !== "darwin") return;
  fixture.duringPreparation = duringPreparation; fixture.closeFailure = !exitConfirmed; fixture.catalogHash = "pinned-catalog";
  fixture.tools = catalog === "none" ? [] : ["mcp__agent_control_bridge__agent_control__backend_list", "mcp__agent_control_bridge__selected__very_long_provider_f5b1422f", "mcp__agent_control_bridge__selected__not_activated"];
  fixture.deferred = ["deferred", "restore", "unsafe-history"].includes(catalog); fixture.resources = catalog !== "none";
  fixture.directTools = fixture.deferred ? fixture.tools.slice(0, 1) : fixture.tools;
  const root = mkdtempSync(join(tmpdir(), "pi-host-cleanup-")); roots.push(root);
  const dir = join(root, "runtime"), config = join(dir, "pi-config");
  mkdirSync(join(dir, "pi", "sessions"), { recursive: true }); mkdirSync(join(dir, "pi", "tmp")); mkdirSync(config);
  for (const name of ["models.json", "auth.json", "settings.json", "provider-environment.json"]) writeFileSync(join(config, name), "{}");
  writeFileSync(join(dir, "credential"), "own-fixture-token");
  const binary = join(root, "pi-fixture");
  writeFileSync(binary, `#!/usr/bin/env node
const fs=require('fs'),path=require('path'),crypto=require('crypto'),args=process.argv.slice(2),get=name=>args[args.indexOf(name)+1];
const allowed=new Set(get('--tools').split(',')),native=['read','bash','edit','write','grep','find','ls'],resources=${JSON.stringify(fixture.resources ? ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"] : [])},selected=${JSON.stringify(fixture.tools)},direct=${JSON.stringify(fixture.directTools)};
const file=args.includes('--session')?get('--session'):path.join(get('--session-dir'),get('--session-id')+'.jsonl');
const entries=fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\\n').map(line=>JSON.parse(line)):[],id=entries[0]?.id??get('--session-id');
if(!entries.length)fs.writeFileSync(file,JSON.stringify({type:'session',id,cwd:process.cwd()})+'\\n');
const history=entries.filter(entry=>entry.type==='message'&&entry.message.role==='system').flatMap(entry=>entry.message.toolsAdded.map(tool=>tool.name)),invalid=history.filter(name=>!allowed.has(name)),restored=history.filter(name=>selected.includes(name)&&!direct.includes(name));
const registered=[...native,...selected,...resources,...(allowed.has('tool_search')?['tool_search']:[])],active=[...native.filter(name=>allowed.has(name)),...direct.filter(name=>allowed.has(name)),...${fixture.deferred ? "[]" : "resources.filter(name=>allowed.has(name))"},...(allowed.has('tool_search')?['tool_search']:[]),...restored];
const emit=value=>process.stdout.write(JSON.stringify(value)+'\\n');let buffer='';process.stdin.on('data',chunk=>{buffer+=chunk;const lines=buffer.split('\\n');buffer=lines.pop();for(const line of lines){const command=JSON.parse(line),reply=data=>emit({id:command.id,type:'response',success:true,data});
if(command.type==='get_state')reply({sessionId:id,sessionFile:file,thinkingLevel:'off',model:{provider:'fixture',id:'model',api:'fixture',baseUrl:'https://fixture.invalid'}});
if(command.type==='get_available_models')reply({models:[{provider:'fixture',id:'model'}]});
if(command.type==='prompt'&&command.message.startsWith('/agent-control-verify')){emit({type:'extension_ui_request',method:'notify',message:JSON.stringify({kind:'agent-control-resource-attestation',append_hash:crypto.createHash('sha256').update('fixture').digest('hex'),catalog_hash:'pinned-catalog',session_id:id,session_file:file,restored_tools:restored,invalid_history_tools:invalid,restoration_applied:invalid.length===0,restore_source:'pi_transcript',skills:[],context_paths:[],tools:active,all_tools:registered})});reply({disposition:'handled'});}
else if(command.type==='prompt'){fs.writeFileSync(path.join(process.env.TMPDIR,'allowed-tools.json'),JSON.stringify([...allowed]));if(!entries.length&&${JSON.stringify(["restore", "unsafe-history"].includes(catalog))})fs.appendFileSync(file,JSON.stringify({type:'message',message:{role:'system',toolsAdded:[{name:${JSON.stringify(catalog === "unsafe-history" ? "bash" : fixture.tools[1])}}]}})+'\\n');reply({disposition:'started'});emit({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'done'}],stopReason:'stop'}});emit({type:'agent_settled',aborted:false});}
}});process.stdin.on('end',()=>process.exit(0));
`, { mode: 0o700 });
  const job: PiJob = { executable: binary, executable_hash: createHash("sha256").update(readFileSync(binary)).digest("hex"), cwd: realpathSync(root), model: "fixture/model", provider: "fixture", model_id: "model", thinking: "off", sandbox: "read_only", config_hash: piConfigHash(dir), prompt: "work", agent_id: "worker", run_id: "run", db_path: "fixture", snapshot_path: "fixture", snapshot_hash: "fixture" };
  enqueuePiJob(dir, job, true); await supervisePi(dir);
  if (exitConfirmed) {
    const previous = readPiState(dir); expect(previous.status).toBe("completed"); expect(previous.tool_catalog_hash).toBe("pinned-catalog");
    const allowed = JSON.parse(readFileSync(join(dir, "pi", "tmp", "allowed-tools.json"), "utf8"));
    expect(allowed).toEqual(expect.arrayContaining(fixture.tools));
    expect(allowed.includes("tool_search")).toBe(fixture.deferred);
    expect(readFileSync(join(dir, "stderr.log"), "utf8")).toContain("Pi tool attestation verified");
    if (["restore", "unsafe-history"].includes(catalog)) {
      const source = "01903d7c-ddcf-7296-a957-fd177a6d727c";
      const message = enqueuePiJob(dir, { ...job, prompt: "reuse the remembered tool", source_thread_id: source }, false);
      expect(readPiState(dir).deliveries).toBeUndefined();
      await supervisePi(dir);
      const continued = readPiState(dir);
      expect(continued.session_id).toBe(previous.session_id); expect(continued.session_file).toBe(previous.session_file);
      const prompts = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(line => line && JSON.parse(line).type === "agent_control.prompt");
      if (catalog === "unsafe-history") {
        expect(continued.status).toBe("failed"); expect(continued.error?.message).toContain("historical tool loadout"); expect(prompts).toHaveLength(1);
        expect(continued.deliveries).toBeUndefined();
      } else {
        expect(continued.status).toBe("completed"); expect(prompts).toHaveLength(2);
        expect(continued.deliveries).toEqual([{ message_id: message, source_thread_id: source, delivered_at: expect.any(Number) }]);
        const checks = readFileSync(join(dir, "stderr.log"), "utf8").trim().split("\n").filter(line => line.startsWith("Pi tool attestation verified:")).map(line => JSON.parse(line.slice(line.indexOf(":") + 1)));
        expect(checks[1].restored_tools).toEqual([fixture.tools[1]]);
        expect(checks[1].observed_active).toContain(fixture.tools[1]); expect(checks[1].observed_active).not.toContain(fixture.tools[2]);
      }
      return;
    }
    fixture.catalogHash = "changed-catalog";
    enqueuePiJob(dir, { ...job, prompt: "must not dispatch" }, false); await supervisePi(dir);
    expect(readPiState(dir)).toMatchObject({ status: "failed", session_id: previous.session_id, tool_catalog_hash: "pinned-catalog" });
    expect(readPiState(dir).error?.message).toContain("catalog");
    const prompts = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(line => line && JSON.parse(line).type === "agent_control.prompt");
    expect(prompts).toHaveLength(1); return;
  }
  expect(readPiState(dir).status).toBe("blocked");
  expect(JSON.parse(readFileSync(join(dir, "queue", readdirSync(join(dir, "queue"))[0]!), "utf8")).status).toBe("dispatched");
  expect(() => enqueuePiJob(dir, { ...job, prompt: "another" }, false)).toThrow(/unconfirmed/);
  requestPiStop(dir, "kill"); expect(readPiState(dir).status).toBe("blocked");
  expect(() => enqueuePiJob(dir, { ...job, prompt: "another" }, false)).toThrow(/cancelled/);
});

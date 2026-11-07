# Agent Control Flow Patterns

This guide describes the recommended semantics for declarative Agent Control
flows. Keep workflow state in flow instances, step reports, artifacts, and
events. Use visual links to explain what happened, not to decide what happens.

## Source Of Truth

- Flow config: roles, steps, artifacts, report schemas, and transition rules.
- Flow instance: active step, completed steps, selected transitions, blockers,
  and terminal status.
- Artifacts: real documents with named current aliases and immutable revisions.
- Evidence: provider-issued receipts for exact plans/results, semantic reviews,
  controlled validation, and closure.
- Decisions and state: revisioned acceptance, content-bound human approval,
  owner continuity, and declared historical milestones.
- Events: compact runtime facts such as `flow.step_started`,
  `flow.step_reported`, `flow.transition_selected`, `flow.notification`, and
  `flow.step_blocked`.

Agent links are a visual/explanatory layer. They can show parent-child,
handoff-like, subscription-like, and blocking relationships, but they are not
the state machine.

## Shared Agent Definitions

A role can reference a shared bundled agent key or a personal agent definition
UUID. Referenced roles use their selected harness (Pi by default) and inherit the definition's instructions,
model, provider, reasoning effort, and capability configuration:

```yaml
roles:
  planner:
    agent_ref: development-planner
    agent_lifecycle: reuse
  writer:
    backend: codex-cli
    model: my-model
    model_provider: my-provider
    reasoning_effort: high
    prompt: Write the requested documentation.
```

`agent_ref` cannot be combined with role `prompt`, `prompt_ref`, or `prompt_path`,
an incompatible backend, or a pre-existing step `agent_id`. Steps may still supply
their own phase instructions. Inline roles remain supported; `model_provider`
is supported by Pi and Codex harness roles; the selected provider/model must be available for that executor.

Explicit role settings override the shared definition. Project settings in
`.agents/models.toml` override those role settings for `model`, `model_provider`,
and `reasoning_effort`. Model settings cannot use environment interpolation.

At start, Agent Control resolves each reference and persists the effective
definition, catalog revision, and digest internally. Public configuration must
never include `resolved_agent`. Later phases and explicit owner recovery use the
persisted definition even if the catalog changes or the agent is removed. A
repeated start of the same active instance retains that original selection.

Each new worker compiles that definition against the inventory in its actual
repository or package worktree. A reused owner retains its existing execution
snapshot. `fresh_per_step`, explicit owner recovery, and new package attempts
create new execution snapshots from the same pinned definition. Package workers
support both `codex-cli` and inline `codex-thread` roles.

Read-only phases support registered process-sandboxed harnesses, including Pi on macOS and Codex. CLI continuation receives
the current flow and step identities and the requested sandbox; writable phases
also receive the flow runtime directory for handoff artifacts.

Catalog previews resolve the current definitions into separate `resolved_roles`
and prompt previews. Their public `config` stays editable, and viewing a preview
does not modify any running instance.

## Transitions

Use `on.reported` when a worker has written its required artifacts and reported
a structured result. This is the normal step-to-step path.

Prefer deterministic `to: "<step-id>"` transitions when the config can express
the routing safely from reported fields. For example, a classifier can report
`{"size":"s"}` and the config can route small tasks to a lightweight worker.

Use `notify: "orchestrator"` when a human or high-intelligence coordinator must
decide what happens next. This is appropriate for ambiguous blockers, final user
confirmation, or decisions that need information outside the flow config.

Use `finish: true` only when the flow is complete after the current report.

Do not encode workflow state with `waits_for`. A step is ready because a
transition activated it and required input artifacts exist, not because a visual
wait edge exists.

## Reports

Report schemas should include only the fields needed for routing or diagnosis.
Do not bake one workflow's domain labels into Agent Control itself; keep those
labels inside the flow config.

Workers report through the generated tool contract. Use CLI only when that
contract permits it; strict workers return its blocked handback on a missing
tool, approval denial, or authentication failure instead of changing transport.
If a worker cannot produce valid structured data, Agent
Control should mark the step blocked and notify the configured owner instead of
guessing.

Use `status: "completed"` for valid step work with its required artifacts and
evidence, including a structured conclusion that routes to correction. A
required-tool capability failure is not semantic completion. Use `blocked`,
`failed`, or `cancelled` only when the worker cannot write the required artifact
or cannot produce a valid report.

## Artifacts

Model every handoff file as a named artifact. Steps declare `inputs` and
`outputs`; runtime contracts pass the resolved paths to workers. Explicitly
report optional outputs only when produced in the current attempt; their
configured paths alone do not claim a new delivery.

Do not ask coordinators to create or rewrite step artifacts. If a worker
terminates without a required artifact, the step should block or the same worker
should be asked to write the missing artifact from its own work.

## Subscriptions And Notifications

Subscriptions deliver events to active observers; delivery alone does not prove
that an ended Codex turn resumed. They are useful for:

- notifying an orchestrator about `flow.notification` and `flow.step_blocked`;
- notifying a directly responsible owner after a worker terminal event;
- delivering goal confirmation prompts after descendants are terminal.

Subscriptions are not a substitute for transition rules. If the next action is
fully described by the flow config, let `flow_continue` dispatch it without
waking the orchestrator.

## Orchestrator-Driven Pattern

Use this when model quality, user confirmation, or ambiguity matters more than
full automation:

```yaml
steps:
  review:
    role: reviewer
    outputs:
      review:
        artifact: review
        required: true
    "on":
      reported:
        notify: orchestrator
```

The orchestrator receives a compact notification and then chooses a configured
step with `flow_step_start` or stops for user feedback.

When `flow_step_start` returns work to a worker, put the complete correction,
newly clarified user answer, or approval context in `reason`. Agent Control
records that reason and the source report as the causal handoff. Persist a
material clarified objective with `flow_context_update` before resuming; its
durable acceptance revision survives automatic transitions. Do not use an
opaque routing label when the worker needs a concrete correction.

## Automatic Routing Pattern

Use this when a worker can reliably report a small structured routing value and
the flow config knows all possible routes:

```yaml
steps:
  classify:
    role: classifier
    report:
      schema:
        type: object
        required: [size]
        properties:
          size:
            enum: [s, m, l, xl]
    "on":
      reported:
        transitions:
          - when:
              equals:
                var: result.size
                value: s
            to: small_worker
          - when:
              equals:
                var: result.size
                value: m
            to: medium_worker
          - when:
              equals:
                var: result.size
                value: l
            to: large_worker
          - when:
              equals:
                var: result.size
                value: xl
            notify: orchestrator
```

If the worker reports a value that does not match the schema or no transition
matches, block and notify the configured owner.

## Review/Correction Loop Pattern

Use loops only when the report value names the needed correction route:

```yaml
steps:
  validate:
    role: validator
    report:
      schema:
        conclusion:
          enum: [approved, needs_correction, blocked]
    "on":
      reported:
        transitions:
          - when:
              equals:
                var: result.conclusion
                value: approved
            to: final_answer
          - when:
              equals:
                var: result.conclusion
                value: needs_correction
            to: implement
          - when:
              equals:
                var: result.conclusion
                value: blocked
            notify: orchestrator
```

The loop is explicit in the config. The coordinator does not infer it from chat
history or visual edges.

## Strict Evidence And Human Gates

A strict flow separates routing claims from evidence. `policy: { strict: true }`
enables its declared revision, owner, and receipt checks. Use `requires` on an
activation and `requires_evidence` on the target or transition. A receipt guard
names its reference, expected kind, currentness, and approval requirement:

```yaml
requires_evidence:
  - receipt: evidence.validation
    kind: validation
    require_current: true
    require_approved: true
    validation_mode: complete_gate
    owner_role: validator
```

The evidence registry is populated by verified `flow_evidence` operations.
`result.evidence_receipt_id` can reference the reporting worker's receipt when
selecting a transition; it does not make the receipt valid. The provider checks
its exact snapshot, actor/gate, provenance, and required evidence. Do not trust
nested `approved` or `evidence_valid` values supplied by the worker.

Use `execution: coordinator` and `decision: { key: plan_approval,
authority: user, owner: requester, artifact_key: plan }` for an explicit plan decision. No worker is dispatched. A coordinator-only intention check
uses `authority: coordinator` with the appropriate original `owner: requester`
so it does not ask the user for a redundant
decision. `flow_decision` records the authorized value and current revision, then routes
its generated `result.decision`. Current decisions are filtered by acceptance
and bound artifact revision; a changed plan cannot inherit its old approval.
Neither a timeout nor `flow_step_start` is an approval.

Transition `set` records configured milestones only after report validation.
For example, `planner_approved: true` can preserve a first conformance approval
so expert corrections bypass an unnecessary planner pass. That history is not
proof that later code remains identical. Current validation and expert receipts
still govern closure.

Reviewers submit direct semantic decisions, dependencies, and prior finding
dispositions. The evidence provider composes complete ledgers with eligible
unchanged coverage, returning compact receipts. First review is full; changed
or dependent scope reopens. Context loss or unbounded impact requires full
review by the same owner. A changed finding ID does not hide a recurring issue.

Keep mechanical modes distinct: focused checks diagnose a correction bundle;
a complete gate covers all affected packages, transitive consumers, mandatory
checks, and material risks. Resolve reuse candidates in a batch, run only misses,
and join all required outcomes before advancing. Reuse requires intact GREEN,
non-volatile execution evidence with exact declared identity. Parallel commands
must have disjoint mutable resources. A focused pass never replaces the final
complete gate.

Only real documents need artifact files. Use structured runtime records for
control reports, ledgers, decisions, check outcomes, and closure; generate a
human-readable view only when useful. The bundled development flow's
[phase contract](../flows/development-flow-v1/README.md) documents ownership,
omission, and correction policy without adding a worker for every phase.

## Parallel Implementation With A Verified Join

Opt in with `policy.work_packages`, selecting the existing exact-plan decision,
manifest-producing phase, execution phase, and integration phase. The registered
manifest binds required packages, owned paths, dependencies, roles, worktrees,
and deliverables to the same current acceptance and plan content. Approving the
plan includes its manifest digest; delegation does not add another human gate.
Use an empty manifest when one inline owner is sufficient.

`flow_packages` launches the ready set in a batch and gives each child a scoped
delivery contract. Package roles support `codex-cli` (including shared `agent_ref` definitions)
and inline `codex-thread` agents.
The consolidated checkout and Codex-managed worktrees must be clean when a
nonempty manifest is registered. Worktrees must already exist, share the
repository/base, and have disjoint declared paths. Delivery capture rejects
changes outside those paths. Preserve each worker's
owner and attempt generation. The original conversational requester stays
attached to the run. Launch, accept, and retry also bind the invoking owner
to its own `coordinator_observer` and return a `wait_contract`; launching itself
does not wait for completion.
Use that `flow_packages` wait, explicitly apply the batch's returned
`ack_contract` after processing, and resume the one-hour wait. The launcher
keeps its turn open and reattaches after updates while package work is pending;
notification delivery cannot reliably wake an ended turn.

The owner inspects immutable deliveries and accepts a batch. No implementation
exit is valid while a required package is missing an accepted current delivery
or a launched branch remains active. Retries and cancellations record concrete
dispositions and invalidate obsolete deliveries. A failed or finished child
cannot stand in for a successful joined group.

The engine exposes `packages.integration_required`; the worker cannot opt out
with a report boolean. Consolidate every accepted external delivery, including
a single external worktree, then record `integrate` against a current result
checkpoint covering every delivery path against `runtime.packages.base_commit`.
Its binding proves which group was consolidated into that result; merely having
the files on disk does not prove the checkpoint included them.
Semantic integration quality is still checked by validation and review.

This is a durable package group within a declared phase. It does not introduce
arbitrary parallel flow graphs or transfer root-only native bridge authority
to package children. Use generated runtime actions for required host operations.

## Role Agent Lifecycle

Roles reuse one persistent Agent Control agent by default. Use that `reuse`
lifecycle for an independent review gate that can loop through corrections:
the backend worker is created with clean context when the role is first
dispatched, and every later review iteration resumes that exact reviewer.

```yaml
roles:
  final_reviewer:
    backend: codex-thread
    agent_lifecycle: reuse
```

Declare `agent_lifecycle: fresh_per_step` only when every new step instance
intentionally requires a different agent and backend context. Do not use it for
an iterative independent-review gate, because that would replace the reviewer
after each correction instead of preserving review ownership.

Fresh-per-step roles are not pre-registered. Dispatch creates one deterministically
titled agent for the concrete step instance, without copying a backend handle;
for `codex-thread`, that means a new `thread/start`. Redispatching that same
step instance reuses its durable agent assignment (and any open native action),
while a transition to a new instance of the same step creates a different
agent. Do not combine `fresh_per_step` with a step-level `agent_id`, because a
persistent explicit agent would contradict the lifecycle.

## Native Codex Subagent Bridge Pattern

Use `backend: codex-subagent` only when a visible root Codex coordinator owns
the run and can execute native collaboration tools. A native-only role can set:

```yaml
roles:
  implementation_worker:
    backend: codex-subagent
    model: ""
    backend_options:
      codex_subagent:
        fork_turns: none
```

`model: ""` means inherit the root model; nonempty model overrides are not
supported. `fork_turns` accepts `none`, `all`, or a positive integer string and
defaults to `none`. Do not attach dormant `backend_options` to a role whose
resolved backend is not `codex-subagent`; validation rejects that mismatch so
the declared config cannot silently differ from the native operation.

The root coordinator is the only bridge executor. For each claimed action it
maps `spawn_agent`, `send_message`, `followup_task`, or `interrupt_agent` to
exactly one tool call with the same name and then acknowledges the result.
Workers implement their assigned step and report; they never coordinate
sibling agents.

If a spawn outcome is uncertain, recover before retrying: use `list_agents`
with the expected task path, reuse an exact match, and call
`agent_external_sync`. On the CLI path, `flow launch` persists the scoped
credential privately and returns only `bridge_grant.bridge_grant_id`. Pass that
reference through `--bridge-grant` to continue, dispatch, claim, and
external-sync commands. `action claim` likewise persists its one-time action
token, and `action ack --action <id> --status <status>` resolves it locally.
Raw token flags are advanced-only and normal CLI output never prints their
values.

Tokens and grant/claim references are root control state; never include them in
prompts, chat, logs, UI, artifacts, events, reports, summaries, or worker
messages. Keep the private claim envelope off those public surfaces and pass
only its declared arguments to the exact native tool. The worker receives its
intended task message, never bridge/action control data. A missing, revoked,
expired, unsafe, or ambiguous credential blocks the flow instead of triggering
a new login or broader fallback. After dispatch, the conversational thread
consumes `run_wait` and keeps the turn open while work remains. A separate
executing root that still supervises work follows the same policy; notification
delivery does not reliably reactivate an ended Codex turn.
`wait_agent` remains reserved for explicit native diagnostics; it is not the
Agent Control run event stream.

## Initiating Thread Observation

When execution and the original conversation are in different Codex threads,
launch also registers and returns `coordinator_observer` for the executing
thread. `observer` remains the original user's observation. The executor uses
`coordinator_observer.wait_contract` when present; the original conversation
uses `observer.wait_contract`. Each keeps its own processed cursor. Do not use
a passive requester's event stream for the coordinator's native actions, or
replace one thread's cursor with the other's. Same-thread launches reuse one
observation and return `coordinator_observer: null`. Lower-level/manual starts
can attach the additional coordinator explicitly with `run_observe` under its
existing authorization; one-shot launches do not need that extra call.


Identify the conversational requester in the run before dispatching either
free workers or a declared flow. The coordinator registers its own thread;
the launch operation attaches the requester separately when those identities differ.
One thread serving both purposes reuses its existing agent record. Observation
does not grant native bridge ownership and does not make the conversation a
worker that run shutdown should interrupt.

`agentctl flow launch` and `agentctl worker launch` accept
`--requester-thread-id`, repeated `--requester-event`, and
`--requester-delivery wait|notify`. They attach observation before dispatch and
return its control record. Forward the original requester identity through
nested delegation instead of replacing it with the executor's current thread.
The MCP `worker_launch` and `flow_launch` tools do the same in one call,
including local authorization and detached supervision. Lower-level
`agent_start` and `flow_start` also ensure observation before execution.
`run_observe` remains useful for an additional observer or explicit filter
changes; it is not a launch prerequisite.

The original requester is persisted in the run and inherited from parent runs
or the authenticated caller's run before consulting the executor environment.
An explicit requester overrides automatic resolution. Otherwise
`AGENT_CONTROL_REQUESTER_THREAD_ID` precedes `CODEX_THREAD_ID` as the final
fallback. Hosts without a conversation must supply a real requester identity;
headless operations never fabricate one. Reusing a run preserves its observer
filters and does not replace the original requester with a nested executor.

The default MCP `wait` mode uses `run_wait` with `timeout_ms: 3600000` (one
hour) on initial entry and every reentry (`--timeout 1h` in the CLI). A shorter
timeout requires an explicit user request or discretion to choose it. Do not
lengthen the normal one-hour timeout without a user instruction or a concrete
reason within granted discretion. The bundled Codex MCP
configuration sets `tool_timeout_sec: 3700`; verify the effective client
deadline on other hosts. Omitting an internal timeout cannot override a client
cap. Indefinite waiting is supported only through the CLI/internal runtime or
a host whose unlimited wait support has been explicitly verified.
One hour is the minimum configured timeout absent that user exception, not a
minimum elapsed wait: matching actionable events, failures, blockers and
completion return early. Inspect errors and outcomes, take the authorized next
action, and ask the user if their intervention is needed. Consume and ACK the
complete batch, retain its processed cursor, and resume with the accepted timeout policy. Timeout is
not completion. Preserve the last processed cursor when reusing a launch.
When the user asks something else, answer in commentary and resume event waiting
in the same open turn. Do not cancel or forget the original work. Retain each
active run, observer, completion condition, and its own cursor. Where supported,
wait on active runs concurrently; closure of one observation does not close the
others. End only after all supervised work is resolved or the user explicitly
pauses or cancels supervision. Do not relay routine activity or create monitoring
automations. The model stays in a pending tool call between actionable events.

`observer.wait_contract` on launch and `wait_contract` on open event/timeout
responses provide `run_wait` arguments with the normal one-hour timeout. Reapply
any explicit user timeout policy on each reentry. If the host cannot sustain
one hour, report the limitation rather than quietly shortening the wait without
user authorization. Outer async yields and UI responsiveness do not change the
inner timeout: resume the existing pending wrapper cell instead of starting
another `run_wait`. Only an actual interruption or returned result ends that
pending call; a wrapper yield alone does not. Reusable
wait contracts omit the cursor so the next call uses the durable processed
position; the event batch provides a cursor and explicit ACK contract.
Acknowledge only after processing that batch. After
interruption, resume from the last processed cursor. A closed observation returns
`wait_contract: null`; check the remaining active runs before ending the turn.
By default every supported event type remains subscribed for observability.
`run_wait` defaults to `wake_on: "control"`: decisions owned by this conversation,
intervention and aggregate completion; the executing coordinator also receives
routing events. A requester-owned decision can have `authority: coordinator`:
it still needs the original conversation, but not necessarily a user question.
`wake_on: "all"` (`--wake-on all`) returns each subscribed event when explicitly
requested. ACK contracts preserve the selected wake policy. Parent waits also receive
authorized descendant streams attached to the same conversation, with each
event carrying its source `run_id`. Their native action references retain
the source observation's authorization.

The waiter filters before its effective batch limit, retains skipped events in
history, and never acknowledges on timeout or cancellation. A new observer can
recover a still-active decision gate created before it attached. Cancelling the
wait leaves workers running; status I/O is shared in controller background tasks
so a slow backend does not hold the conversation's cancellation or deadline.

`completion` is null until all registered work in the run and descendants has
settled, including flows, pending native actions and goals. When present it
reports an `outcome` of `completed`, `failed` or `cancelled` and run/worker/flow
counts. Empty runs are not completed. Unused planned roles of finished flows do
not keep a run pending. A single `flow.completed`, a stopped observation, or an
expired timeout does not establish successful completion. `has_more` indicates
a remaining subscribed backlog; completion is withheld until it has been
drained, including when `all` uses a small batch limit.

Explicit `notify` delivers a compact informational injection to the requester.
It never falls back to starting a competing turn. Acceptance means context was
appended, not that an idle thread resumed. Use waiting for reliable event
wakeups. Delivery failure preserves the event for cursor-based consumption. Native action notifications do not
instruct the observer to claim the executor's bridge. Same-thread observation
must not create a second copy of the owner's delivery.

## Visual Relationships

Render relationships from actual records:

- `parent_child`: who launched or owns a worker;
- `handoff`: configured step-to-step or role-to-role flow relationship;
- `subscribed_to`: who receives which event from whom;
- `blocks`: current blocker explanation.

Avoid `waits_for` for workflow meaning. If a future UI wants a dependency view,
derive it from active step inputs, selected transitions, and subscriptions
rather than storing it as control state.

The agents view defaults to the selected agent's incoming and outgoing
relationships, or the active phase worker when no agent is selected. Other
agents retain main declared phase connections (or real structural links for
free workers). One connection per unordered pair combines all visible relation
types and conditions. Each endpoint has an arrowhead only when at least one
relation points toward it. Connections meeting the same side of a card share
one centered junction and one arrowhead when any branch points into the card.
Incoming and outgoing branches can share that junction; its popover retains
all their directed relationships. Hovering or focusing a line reveals the directed
relationships; clicking or pressing Enter keeps the popover open. Connection
styles do not encode combinations of relationship types.

Workers appear inside a Team frame; orchestrators and observers stay outside,
including after cards move. A relationship type that connects an outside role
to every current member uses the Team header as its endpoint. Its detail keeps
each original member, direction, and condition; this does not imply coverage
of future members. Explicit subscriptions with no source-agent filter target
the Team directly and do cover future members. Members can subscribe through
the inside of the shared header. Particular relationships remain attached to
individual cards. The dashboard includes applicable subscriptions with no run
filter and preserves each enabled event filter rather than inferring scope
from an observer's union of event types.

Cards show state, current or last phase, and a public activity line; technical metrics remain in the inspector. Activity is the latest public
output or tool use, including a completed tool. Running/completed labels come
from observed item state, never inferred private reasoning. Native workers
publish an explicit `public_activity` through external sync; private
`latest_message` content stays out of the card.

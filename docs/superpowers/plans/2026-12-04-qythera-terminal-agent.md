# Qythera Terminal Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `qythera` in a terminal (Windows, macOS, Linux) opens an AI coding agent that reads, edits and creates files in the current folder and runs commands with permission, using the user's own key for one of 7 providers.

**Architecture:** One ESM core in `cli/src/` (agent loop, provider adapters behind one `Provider` interface, tools locked to a project root, local config), a readline terminal UI on top, compiled with `bun build --compile` into one executable per OS/arch. The existing installers fetch that executable and install it as `qythera`; `qythera wallet` opens the existing `Qythera.html`.

**Tech Stack:** Node 24 for development and tests (`node:test`, no test framework dependency), plain JavaScript ESM with JSDoc (like `agent/*.mjs`), `@anthropic-ai/sdk`, `@google/genai`, `openai`, Bun (as a dev dependency) for compiling.

**Spec:** `docs/superpowers/specs/2026-12-04-qythera-agent-design.md` (approved 2026-12-04; Phase 1 only).

**No git:** the `qvault` folder is not a git repository, so tasks have no commit step. Each task ends with its tests passing.

## Global Constraints

- Providers and base URLs (verbatim from the spec):
  - Anthropic: `@anthropic-ai/sdk`, key `ANTHROPIC_API_KEY`, default `claude-opus-5-5`
  - Gemini: `@google/genai`, key `GEMINI_API_KEY`
  - NVIDIA: `https://integrate.api.nvidia.com/v1`, key `NVIDIA_API_KEY`
  - OpenAI: `https://api.openai.com/v1`, key `OPENAI_API_KEY`
  - OpenRouter: `https://openrouter.ai/api/v1`, key `OPENROUTER_API_KEY`
  - Ollama: `http://localhost:11434/v1`, no key
  - Custom: user-given URL, key optional
- No fake data:
  - No prices, no benchmark or startup-time numbers.
  - Model lists come from each provider's list-models endpoint.
  - Defaults that aren't Anthropic's are looked up in official docs at build time, with the source URL in a code comment.
- Anthropic uses the official SDK only (no OpenAI-compatible shim for it). Settings:
  - adaptive thinking
  - explicit `output_config.effort: "high"`
  - streaming
  - `eager_input_streaming: true` on tools, with tool input validated before running
  - `tool_choice` auto only
  - check `stop_reason` (including `refusal`)
  - beta `server-side-fallback-2026-07-01` with `fallbacks: "default"`
  - assistant content replayed unchanged
- File tools never touch paths outside the project root, symlinks included. `write_file`/`edit_file` ask first unless `/auto on`. `run_command` always asks.
- Keys:
  - Config lives in `~/.qythera/config.json` (Windows: `%LOCALAPPDATA%\Qythera\config.json`), file mode 0600 where the OS supports it.
  - Env var beats the file.
  - Keys never go to logs, session files, or any provider other than their own.
- Releases:
  - `SHA256SUMS` lines are `<hex>  <name>` (two spaces, no `*`).
  - The old `.dmg`/`.zip`/`.tar.gz` stay unchanged.
  - Agent binaries are separate files named `qythera-agent-<os>-<arch>[.exe]`.
- macOS is labelled "not yet tested on a Mac" everywhere it's offered.
- Don't touch other sites on the VPS. Linux tests run in a `/tmp` folder that is deleted afterwards.
- Real provider calls cost the user money. Only the user runs them, with their own key in their own terminal. The builder never handles the user's keys.

## Review Focus

1. **A tool call whose JSON input is truncated or invalid** (eager streaming, `max_tokens`): the agent returns an error tool result to the model and runs nothing. → Task 3 and Task 5 tests.
2. **Paths that escape the root** must all be refused:
   - `..`
   - an absolute path
   - a symlink or junction inside the root that points outside
   - on Windows, another drive letter or a different case of the root
   → Task 1 tests.
3. **Ctrl+C** while a model is streaming or a command is running cancels that turn and returns to the prompt with history kept. Ctrl+C at an empty prompt exits. → Task 7 (agent abort test) and Task 8 (manual check).
4. **Missing or wrong key, or Ollama not running**: a one-line error says what to do (`/key`, start Ollama). No stack trace, and the prompt stays. → Task 4 test and Task 8 manual check.
5. **A huge file or huge command output** is cut to a fixed limit with a note saying it was cut, instead of filling the model's context. → Task 3 tests.

---

### Task 1: Package scaffold and project-root lock

**Files:**
- Create: `cli/package.json` (`"type": "module"`, `"bin": {"qythera": "src/main.mjs"}`, scripts `test: node --test test/`, deps `@anthropic-ai/sdk`, `@google/genai`, `openai`, devDep `bun`)
- Create: `cli/src/paths.mjs`
- Test: `cli/test/paths.test.mjs`

**Interfaces:**
- Produces: `resolveInRoot(root: string, p: string): Promise<string>`. Returns the absolute real path (or, for a file that doesn't exist yet, its real parent + name). Throws `Error('outside the project folder: <p>')` otherwise.

- [ ] **Step 1: `npm install` in `cli/`** → succeeds; `node_modules/@anthropic-ai/sdk` exists.
- [ ] **Step 2: Write failing tests** in a fresh `fs.mkdtemp` root:

```js
test('relative inside', async () => assert.equal(await resolveInRoot(root, 'a/b.txt'), path.join(realRoot, 'a', 'b.txt')));
test('dotdot', async () => assert.rejects(resolveInRoot(root, '../x'), /outside the project folder/));
test('absolute outside', async () => assert.rejects(resolveInRoot(root, os.tmpdir()), /outside/));
test('symlink out', async () => { await fs.symlink(os.tmpdir(), path.join(root, 'ln'), 'junction'); await assert.rejects(resolveInRoot(root, 'ln/x'), /outside/); });
test('new file in new dir', async () => assert.equal(await resolveInRoot(root, 'n/m/f.js'), path.join(realRoot, 'n', 'm', 'f.js')));
test('windows other drive / case', { skip: process.platform !== 'win32' }, async () => { await assert.rejects(resolveInRoot(root, 'Z:\\x'), /outside/); assert.equal(await resolveInRoot(root.toUpperCase(), 'a'), path.join(realRoot, 'a')); });
```

- [ ] **Step 3: Run** `npm test` → fails (`resolveInRoot` not defined).
- [ ] **Step 4: Implement `resolveInRoot`.**
  - `fs.realpath` the root, and the deepest existing ancestor of the target.
  - Compare with `path.relative`: it must not start with `..` and must not be absolute.
  - On win32, compare case-insensitively.
- [ ] **Step 5: Run** `npm test` → all pass.

### Task 2: Local config and keys

**Files:**
- Create: `cli/src/config.mjs`
- Test: `cli/test/config.test.mjs`

**Interfaces:**
- Produces:
  - `configDir(env = process.env, platform = process.platform): string`. On win32: `env.LOCALAPPDATA\Qythera`. Otherwise: `env.HOME/.qythera`.
  - `loadConfig(dir): Promise<Config>`. Returns `{}` if the file is missing.
  - `saveConfig(dir, cfg): Promise<void>`. Writes `config.json` with mode `0o600`.
  - `getKey(providerId, cfg, env = process.env): string | undefined`. The provider's env var wins over `cfg.keys[providerId]`.
  - `Config = { provider?: string, model?: string, fallback?: {provider, model}, auto?: boolean, keys?: Record<string,string>, custom?: {baseURL, key?} }`

- [ ] **Step 1: Write failing tests.**

```js
test('dir per OS', () => { assert.equal(configDir({ LOCALAPPDATA: 'C:\\L' }, 'win32'), 'C:\\L\\Qythera'); assert.equal(configDir({ HOME: '/h' }, 'linux'), '/h/.qythera'); });
test('env beats file', () => assert.equal(getKey('anthropic', { keys: { anthropic: 'file' } }, { ANTHROPIC_API_KEY: 'env' }), 'env'));
test('roundtrip + mode', async () => { await saveConfig(dir, { keys: { openai: 'k' } }); assert.deepEqual(await loadConfig(dir), { keys: { openai: 'k' } }); if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(dir, 'config.json'))).mode & 0o777, 0o600); });
test('missing file', async () => assert.deepEqual(await loadConfig(path.join(dir, 'none')), {}));
```

- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement.** The env var names come from the `PROVIDERS` registry (Task 4). Until then, use a local map `{anthropic:'ANTHROPIC_API_KEY', gemini:'GEMINI_API_KEY', nvidia:'NVIDIA_API_KEY', openai:'OPENAI_API_KEY', openrouter:'OPENROUTER_API_KEY'}`, which Task 4 replaces with an import.
- [ ] **Step 4: Run** → pass.

### Task 3: Tools

**Files:**
- Create: `cli/src/tools.mjs`
- Test: `cli/test/tools.test.mjs`

**Interfaces:**
- Consumes: `resolveInRoot` (Task 1).
- Produces:
  - `TOOLS: Array<{name, description, schema}>` (JSON Schema, `additionalProperties:false`). The names:
    - `list_files{path?}`
    - `read_file{path}`
    - `search{pattern, path?}`
    - `write_file{path, content}`
    - `edit_file{path, old, new}`
    - `run_command{command}`
  - `runTool(name, input, ctx): Promise<{output: string, isError: boolean}>`. It never throws.
  - `ctx = { root, auto: boolean, approve(kind: 'write'|'command', detail: string): Promise<boolean>, signal: AbortSignal }`
  - `validateInput(name, input): string | null`. Returns an error message, or null.
  - `MAX_OUTPUT = 30_000` characters.

- [ ] **Step 1: Write failing tests** (temp root, fake `approve` that records calls and returns a set value):

```js
test('read inside', async () => { await fs.writeFile(path.join(root,'a.txt'),'hi'); assert.deepEqual(await runTool('read_file',{path:'a.txt'},ctx), {output:'hi', isError:false}); });
test('read outside is error, not throw', async () => assert.equal((await runTool('read_file',{path:'../x'},ctx)).isError, true));
test('invalid input runs nothing', async () => { const r = await runTool('write_file',{path:'a.txt'},ctx); assert.equal(r.isError,true); assert.match(r.output,/content/); assert.equal(approveCalls.length,0); });
test('write asks, denied → unchanged', async () => { approveAnswer=false; const r=await runTool('write_file',{path:'b.txt',content:'x'},ctx); assert.equal(r.isError,true); await assert.rejects(fs.stat(path.join(root,'b.txt'))); assert.equal(approveCalls[0].kind,'write'); });
test('auto skips write approval', async () => { await runTool('write_file',{path:'c.txt',content:'x'},{...ctx,auto:true}); assert.equal(approveCalls.length,0); });
test('command always asks even with auto', async () => { await runTool('run_command',{command:'echo hi'},{...ctx,auto:true}); assert.equal(approveCalls[0].kind,'command'); });
test('edit exact once', async () => { await fs.writeFile(f,'a\r\nb\r\n'); await runTool('edit_file',{path:'f',old:'a\nb',new:'z'},{...ctx,auto:true}); /* CRLF file: match after normalising \r\n, write back with \r\n */ assert.equal(await fs.readFile(f,'utf8'),'z\r\n'); });
test('edit ambiguous', async () => { await fs.writeFile(f,'x x'); assert.match((await runTool('edit_file',{path:'f',old:'x',new:'y'},{...ctx,auto:true})).output,/2 matches/); });
test('big output cut', async () => { await fs.writeFile(f,'a'.repeat(50_000)); const r=await runTool('read_file',{path:'f'},ctx); assert.ok(r.output.length < 31_000); assert.match(r.output,/cut at 30000 characters/); });
test('command runs in root, exit code shown', async () => { approveAnswer=true; const r=await runTool('run_command',{command: process.platform==='win32'?'cd':'pwd'},ctx); assert.match(r.output, new RegExp(path.basename(root))); });
```

- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement.**
  - `run_command`: `child_process.spawn` with `shell: true` and `cwd: root` (cmd on Windows, `sh` elsewhere).
    - The spec's "PowerShell on Windows" becomes `powershell -NoProfile -Command <command>` on win32.
    - Timeout 120 s, killed on `ctx.signal`.
    - stdout+stderr joined, then `exit code N` appended.
  - `search`: walks the folder in Node, skips `node_modules` and `.git`, and returns `file:line: text` for up to 200 hits.
  - `list_files`: depth 2, same skips.
  - `write_file`/`edit_file` pass a unified-style diff as the `detail` for `approve`.
- [ ] **Step 4: Run** → pass.

### Task 4: Provider registry, message format and the OpenAI-compatible adapter

**Files:**
- Create: `cli/src/providers/index.mjs`
- Create: `cli/src/providers/openai.mjs`
- Create: `cli/test/fakeserver.mjs` (a tiny `node:http` server that replays a given list of SSE chunks or JSON bodies and records requests)
- Test: `cli/test/openai.test.mjs`
- Modify: `cli/src/config.mjs` (import the env var names from `PROVIDERS`)

**Interfaces:**
- Produces:
  - `PROVIDERS: Record<id, {id, label, kind: 'anthropic'|'gemini'|'openai', baseURL?, keyEnv?, needsKey: boolean, defaultModel?: string}>`. The ids are `anthropic`, `gemini`, `nvidia`, `openai`, `openrouter`, `ollama`, `custom` (values from Global Constraints). The default models for NVIDIA, OpenAI and Gemini are looked up in their official docs, with the URL in a comment. OpenRouter, Ollama and Custom have none: the user picks from the live list.
  - `createProvider(id, cfg, env?): Provider`. Throws `MissingKeyError` (with `.provider`) when `needsKey` is set and `getKey` returns nothing.
  - `Provider = { id, stream({model, system, messages, tools, signal}): AsyncIterable<Event>, listModels(): Promise<string[]> }`
  - `Event`:
    - `{type:'text', text}`
    - `{type:'tool_call', id, name, input}`. `input` is already parsed; on bad JSON it is `{__invalid: '<raw>'}`.
    - `{type:'done', stop: 'end'|'tool'|'length'|'refusal', raw?}`. `raw` is the provider's own assistant content, for replay.
  - Neutral `Message`:
    - `{role:'user', content: Part[]}`
    - `{role:'assistant', content: Part[], raw?: {provider, model, data}}`
    - `Part = {type:'text', text} | {type:'tool_call', id, name, input} | {type:'tool_result', id, output, isError}`
  - `classifyError(err): 'auth'|'overloaded'|'rate'|'credit'|'connection'|'no_tools'|'other'`
    - 401/403 → auth
    - 529/503 → overloaded
    - 429 → rate
    - 402, or `insufficient_quota` in the body → credit
    - `ECONNREFUSED`/`fetch failed` → connection
    - 400/404 whose message mentions tools/function calling not being supported → no_tools

- [ ] **Step 1: Write failing tests** against `fakeserver` (OpenAI chat-completions SSE format: `data: {...}\n\n`, ending with `data: [DONE]`):

```js
test('text stream', async () => { srv.reply(sse([{choices:[{delta:{content:'He'}}]},{choices:[{delta:{content:'llo'},finish_reason:'stop'}]}])); const ev=await collect(p.stream({model:'m',system:'s',messages:[user('hi')],tools:TOOLS})); assert.equal(text(ev),'Hello'); assert.equal(ev.at(-1).stop,'end'); assert.equal(srv.last.body.messages[0].role,'system'); assert.equal(srv.last.headers.authorization,'Bearer k'); });
test('tool call args split across chunks', async () => { /* two deltas: arguments '{"pa' then 'th":"a.txt"}' */ assert.deepEqual(toolCalls(ev)[0], {type:'tool_call',id:'c1',name:'read_file',input:{path:'a.txt'}}); assert.equal(ev.at(-1).stop,'tool'); });
test('bad json → __invalid', async () => { assert.equal(typeof toolCalls(ev)[0].input.__invalid,'string'); });
test('history with tool_result maps to role tool', async () => { /* messages: user, assistant tool_call, user tool_result */ assert.equal(srv.last.body.messages.at(-1).role,'tool'); assert.equal(srv.last.body.messages.at(-1).tool_call_id,'c1'); });
test('listModels', async () => { srv.reply({data:[{id:'a'},{id:'b'}]}); assert.deepEqual(await p.listModels(),['a','b']); });
test('missing key', () => assert.throws(() => createProvider('openai',{},{}), MissingKeyError));
test('ollama needs no key', () => assert.ok(createProvider('ollama',{},{})));
test('classify', () => { assert.equal(classifyError({status:429}),'rate'); assert.equal(classifyError({status:401}),'auth'); assert.equal(classifyError({cause:{code:'ECONNREFUSED'}}),'connection'); });
```

- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement.**
  - `openai.mjs` uses the `openai` package (`new OpenAI({ apiKey, baseURL })`, `chat.completions.create({stream:true, tools, messages})`).
  - It turns neutral messages into chat messages:
    - system → `system`
    - `tool_call` → `assistant.tool_calls`
    - `tool_result` → `role:'tool'`
  - It collects `tool_calls[i].function.arguments` by index.
  - `listModels` → `models.list()`.
  - Custom uses `cfg.custom.baseURL`.
  - `raw` isn't needed here (`done.raw` stays undefined).
- [ ] **Step 4: Run** → pass. Re-run Task 2's tests → still pass.

### Task 5: Anthropic adapter

**Files:**
- Create: `cli/src/providers/anthropic.mjs`
- Test: `cli/test/anthropic.test.mjs`

**Interfaces:**
- Consumes: `Provider`, `Event`, `Message` (Task 4).
- Produces: the `anthropic` entry of `createProvider`.

- [ ] **Step 0: Read** the claude-api skill files `typescript/claude-api/README.md`, `typescript/claude-api/streaming.md` and `typescript/claude-api/tool-use.md`, plus `shared/tool-use-concepts.md` → Eager input streaming. Use only bindings documented there, for streaming, the beta fallbacks parameter, `stop_reason` and refusal.
- [ ] **Step 1: Write failing tests** with `fakeserver` replaying Messages-API SSE events (`message_start`, `content_block_start`, `content_block_delta` with `text_delta`/`input_json_delta`/`thinking_delta`, `content_block_stop`, `message_delta` with `stop_reason`, `message_stop`). The SDK is pointed at it with `baseURL`.

```js
test('request shape', async () => { await collect(p.stream({...})); const b=srv.last.body; assert.equal(b.model,'claude-opus-5-5'); assert.deepEqual(b.thinking,{type:'adaptive'}); assert.equal(b.output_config.effort,'high'); assert.equal(b.fallbacks,'default'); assert.match(srv.last.headers['anthropic-beta'],/server-side-fallback-2026-07-01/); assert.ok(b.tools.every(t=>t.eager_input_streaming===true)); assert.equal(b.tool_choice?.type ?? 'auto','auto'); });
test('text + tool_use events', async () => { assert.equal(text(ev),'ok'); assert.deepEqual(toolCalls(ev)[0].input,{path:'a.txt'}); assert.equal(ev.at(-1).stop,'tool'); });
test('raw content replayed unchanged when same provider', async () => { /* 2nd call with an assistant message whose raw.provider==='anthropic' */ assert.deepEqual(srv.last.body.messages[1].content, rawBlocksFromFirstCall); });
test('raw from another provider is ignored, neutral parts used', async () => { assert.equal(srv.last.body.messages[1].content[0].type,'tool_use'); });
test('refusal', async () => { assert.equal(ev.at(-1).stop,'refusal'); });
test('truncated tool input → __invalid', async () => { /* stop_reason max_tokens mid input_json */ assert.ok(toolCalls(ev)[0].input.__invalid !== undefined); });
```

- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement.** Thinking blocks stay inside `raw` and are never shown or edited. `tool_result` parts become one user message with all `tool_result` blocks (`is_error` set).
- [ ] **Step 4: Run** → pass.

### Task 6: Gemini adapter

**Files:**
- Create: `cli/src/providers/gemini.mjs`
- Test: `cli/test/gemini.test.mjs`

**Interfaces:** same as Task 5, for the `gemini` id.

- [ ] **Step 0: Read** the official `@google/genai` docs (README on npm/GitHub, and the function-calling and thought-signature guide on ai.google.dev). Pick the current default model that supports function calling, and put the URL in a comment in `PROVIDERS`.
- [ ] **Step 1: Write failing tests** with `fakeserver` replaying `streamGenerateContent?alt=sse` chunks (`candidates[0].content.parts` with `text` / `functionCall`). The SDK is pointed at it via `httpOptions.baseUrl`.
  - Text stream → `'Hello'`.
  - A `functionCall` part → a `tool_call` with `input = args`.
  - The id is generated as `g<n>` when the API gives none.
  - Same-provider replay sends the original `parts` unchanged, including any `thoughtSignature`.
  - `tool_result` → a `functionResponse` part with `{name, response:{output}}`.
  - `listModels` returns names that support `generateContent`.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement.** Neutral tools become `functionDeclarations` (JSON schema passed as `parametersJsonSchema`, or whatever the docs name the field).
- [ ] **Step 4: Run** → pass.

### Task 7: Agent loop, fallback model and session log

**Files:**
- Create: `cli/src/agent.mjs`
- Create: `cli/src/session.mjs`
- Test: `cli/test/agent.test.mjs`

**Interfaces:**
- Consumes: `Provider`, `Event`, `Message`, `classifyError` (Task 4), `runTool`, `TOOLS`, `validateInput` (Task 3).
- Produces:
  - `runTurn({ getProvider: (sel) => Provider, sel: {provider, model}, fallback?: {provider, model}, system, messages, toolCtx, ui, signal }): Promise<{ messages, usedFallback: boolean }>`
    - Appends to `messages` only, never edits earlier entries.
    - Loops until a `done` whose `stop !== 'tool'`.
  - `ui = { text(chunk), toolStart(name, input), toolEnd(name, result), notice(msg) }`
  - `SYSTEM_PROMPT: string`
  - `openSession(dir): {append(entry): Promise<void>, file: string}`. One JSONL file per session in `<configDir>/sessions/`. Entries never contain keys.

- [ ] **Step 1: Write failing tests** with a fake `Provider` that yields scripted events:

```js
test('tool loop', async () => { /* turn1: tool_call read_file → turn2: text 'done', stop end */ const r=await runTurn({...}); assert.deepEqual(r.messages.map(m=>m.role),['user','assistant','user','assistant']); assert.equal(r.messages[2].content[0].type,'tool_result'); });
test('invalid tool input returns error result, runs nothing', async () => { assert.equal(r.messages[2].content[0].isError,true); assert.equal(toolRuns,0); });
test('fallback on overloaded', async () => { /* primary throws {status:529} before any event */ assert.equal(r.usedFallback,true); assert.match(notices[0],/fallback/i); });
test('model without tools: retried once without tools, noticed', async () => { /* first call throws {status:400,message:'does not support tools'} */ assert.equal(calls[1].tools.length,0); assert.match(notices[0],/can.t use tools/); });
test('no fallback on auth error', async () => { await assert.rejects(runTurn({...primaryThrows401}), e=>classifyError(e)==='auth'); });
test('abort mid-stream keeps history valid', async () => { /* abort after first text event */ assert.equal(r.messages.at(-1).role,'assistant'); });
test('append-only', async () => { const before=structuredClone(msgs); await runTurn({messages:msgs,...}); assert.deepEqual(msgs.slice(0,before.length), before); });
test('session has no key', async () => { const s=openSession(dir); await s.append({config:{keys:{a:'SECRET'}}}); assert.doesNotMatch(await fs.readFile(s.file,'utf8'),/SECRET/); });
```

- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement.**
  - A fallback happens only for `overloaded`/`rate`/`credit`, and only before the first event of that request.
  - `session.append` deletes `keys` from any object before writing.
  - `SYSTEM_PROMPT`: the agent works in the project folder, uses the tools, asks before risky actions, and keeps answers short.
- [ ] **Step 4: Run** → pass.

### Task 8: Terminal UI and entry point

**Files:**
- Create: `cli/src/ui.mjs`
- Create: `cli/src/commands.mjs`
- Create: `cli/src/main.mjs`
- Test: `cli/test/commands.test.mjs`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `parseArgs(argv): {mode: 'chat'|'once'|'wallet'|'version'|'help', prompt?: string}`
    - `[]` → chat
    - `['wallet']` → wallet
    - `['--version']` → version
    - `['-h']` → help
    - anything else → once, with the args joined into one prompt
  - `handleSlash(line, state): Promise<{handled: boolean, exit?: boolean}>` for `/model`, `/providers`, `/fallback`, `/key`, `/auto on|off`, `/clear`, `/help`, `/exit`
  - `walletPath(platform, env): string`
    - win32 → `%LOCALAPPDATA%\Qythera\Qythera.html`
    - otherwise → `$HOME/Qythera/Qythera.html`
  - `VERSION` read from `cli/package.json`

- [ ] **Step 1: Write failing tests** for `parseArgs` (each case above), for `walletPath` on both platforms, and for `handleSlash`:
  - `/auto on` sets `state.cfg.auto=true` and saves.
  - `/key openai sk-x` saves the key and the screen output doesn't contain `sk-x`.
  - `/fallback anthropic:claude-sonnet-5-5` sets `cfg.fallback`.
  - An unknown `/foo` prints the help hint.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement.**
  - `ui.mjs` is `node:readline` plus ANSI colours (no colours when `NO_COLOR` is set or stdout isn't a TTY).
  - The approval prompt shows the diff or command and reads `y`/`n`/`a` (a = yes and turn `/auto on`, for writes only).
  - Ctrl+C during a turn aborts that turn via `AbortController`. At an empty prompt it exits.
  - Errors are one line, by `classifyError`:
    - `auth` → "Key for <provider> was refused. Set it with /key <provider> <key>."
    - `connection` on ollama → "Ollama isn't running at http://localhost:11434. Start it with: ollama serve".
  - First run with no usable provider: list the providers and how to set a key. Don't crash.
  - `wallet` mode opens `walletPath` with the OS opener (`start`/`open`/`xdg-open`), or says the wallet isn't installed and gives the install command.
- [ ] **Step 4: Run** `npm test` → all pass.
- [ ] **Step 5: Manual check** with no key set (no money spent): `node src/main.mjs` in a temp folder.
  - It shows the first-run provider list.
  - `/providers` lists 7.
  - `/model` on Ollama gives the one-line "isn't running" message.
  - Ctrl+C exits.

### Task 9: Executables per OS

**Files:**
- Create: `cli/build.mjs`

**Interfaces:**
- Produces, in `release/`:
  - `qythera-agent-windows-x64.exe`
  - `qythera-agent-linux-x64`
  - `qythera-agent-linux-arm64`
  - `qythera-agent-macos-arm64`
  - `qythera-agent-macos-x64`

  Built with `bun build src/main.mjs --compile --target=bun-<os>-<arch> --outfile ...` via `npx bun`.

- [ ] **Step 1: Run** `node build.mjs` → the 5 files exist.
- [ ] **Step 2: Check that the macOS files carry a code signature.** A small Node script reads the Mach-O load commands and looks for `LC_CODE_SIGNATURE` (0x1d).
  - Expected: present in both mac files.
  - If missing, stop and ask the owner before downloading any signing tool.
- [ ] **Step 3: Windows run.** `release\qythera-agent-windows-x64.exe --version` prints the version. In a temp folder, `... -h` prints help. This runs without Node on PATH (call it with an env where PATH has no node).
- [ ] **Step 4: Linux run on the VPS.**
  - `scp` the linux-x64 file to `/tmp/qagent/` and run `--version` and `-h` there.
  - Also run the no-key first-run screen (`printf '/providers\n/exit\n' | ./q`), which shows 7 providers.
  - Then `rm -rf /tmp/qagent` and confirm it's gone.

### Task 10: Release, server and installers

**Files:**
- Modify: `web/serve.mjs`. Release files with no extension get `application/octet-stream` and `content-disposition: attachment`; today extensionless files get `text/plain` and no attachment.
- Modify: `deploy/bundle.sh` (add the 5 agent files)
- Modify: `web/install.sh`, `web/install.ps1`
- Modify: `release/SHA256SUMS`
- Test: the simulated-OS installer run used on 2026-12-04 (fake `uname` on the VPS in `/tmp`), plus the Windows installer run locally against a local server with `QYTHERA_DIR` pointing at a temp folder.

**Interfaces:**
- Consumes: the 5 file names from Task 9.

- [ ] **Step 1: `serve.mjs`.** Change and run it locally. `curl -sI http://127.0.0.1:8417/release/qythera-agent-linux-x64` → `content-type: application/octet-stream` and `content-disposition: attachment`.
- [ ] **Step 2: `install.sh`.**
  - Keep installing `Qythera.html`.
  - Also download `qythera-agent-<mac|linux>-<arm64|x64>` (map `uname -m`: `arm64`/`aarch64` → arm64, `x86_64` → x64) and check its sum.
  - Install it as `~/.local/bin/qythera` (replacing the old shell script).
  - Keep the PATH line.
  - On a Mac, don't open the wallet. Print "Type: qythera".
  - Update the Linux `.desktop` `Exec` to `qythera wallet`.
- [ ] **Step 3: `install.ps1`.**
  - Also download `qythera-agent-windows-x64.exe` as `%LOCALAPPDATA%\Qythera\bin\qythera.exe` and check its sum.
  - Add that `bin` folder to the user PATH (`[Environment]::SetEnvironmentVariable('Path', ..., 'User')`) if it's missing.
  - Keep the Start-menu shortcut to the wallet.
  - Print "Open a new terminal and type: qythera".
- [ ] **Step 4: Regenerate `SHA256SUMS`** with all 8 files, using two spaces, and check it with `sha256sum -c`.
- [ ] **Step 5: Installer tests.**
  - VPS simulated macOS (`uname` → Darwin and `uname -m` → arm64): it fetches the macos-arm64 file and checks the sum.
  - Real Linux: `qythera --version` works from a new shell.
  - Windows: in a temp `QYTHERA_DIR`, `qythera.exe --version` works.
  - Afterwards, delete the temp folders and remove any PATH entry the test added.

### Task 11: Website, docs, deploy

**Files:**
- Modify: `web/index.html`
  - Download section: an "Agent" row with the 5 binaries, sizes and hashes.
  - Install text: `qythera` now opens the agent.
  - A new "Agent" section, listing the 7 providers and permission prompts. It has no performance numbers. Its example is a transcript copied from a real run (Task 8's no-key run, or the owner's own run).
  - FAQ: "Which models can I use?" and "Do I need an account?" ("No, your own key").
  - macOS marked "not yet tested on a Mac".
- Modify: `web/docs.html` (a new "Agent" group: install, providers and keys, commands, permissions, where data lives), `README.md`, `web/privacy.html` (prompts and files go to the provider the user picks, with the user's own key)
- Regenerate: `web/artifact.html` via `toartifact.py`

- [ ] **Step 1: Edit the pages.** Check desktop and mobile in the local preview (no horizontal overflow; `scrollWidth == innerWidth` at 375 px). Check the links with the same curl loop used before (0 bad).
- [ ] **Step 2: Deploy** with the usual bundle → scp → restart. Live checks:
  - `curl` 200 on `/`, `/docs`, and each `/release/qythera-agent-*`.
  - `sha256sum -c` on a fresh download of all 8 files.
  - The other 6 sites still return 200.
- [ ] **Step 3: Republish the artifact.**

### Task 12: Real-provider check (the owner runs it)

- [ ] **Step 1:** Send the owner exact commands for their own terminal:
  - install with the one-liner
  - `mkdir qtest && cd qtest && qythera`
  - `/key <provider> <their key>`
  - the prompt "create hello.html that says hello"

  Expected: an approval card, then `hello.html` exists.
- [ ] **Step 2:** For each provider the owner tests, record pass/fail. Anything untested is listed as untested in the final report.

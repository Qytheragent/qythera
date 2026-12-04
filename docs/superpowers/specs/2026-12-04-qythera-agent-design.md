# Qythera Agent: design

Date: 2026-12-04. Status: draft, awaiting approval. Work plan: Phase 1 only.

## Purpose and rationale

Today Qythera is a post-quantum wallet (an ML-DSA-65 vault on Robinhood Chain Testnet). The only download is a single file, `Qythera.html`, which opens in a browser. The owner wants Qythera to be something you download and then use for **prompting and vibe coding without a browser**, like vythea.com: an AI agent that works on a project on the user's computer (reads/writes files, runs commands). The models come from **Anthropic, Google Gemini, and NVIDIA**. In addition, at the owner's request, the providers that Vythea supports (checked at vythea.com/docs/gateways, 2026-12-04): **OpenAI, OpenRouter, Ollama (local/offline), and other OpenAI-compatible servers** (LM Studio, llama.cpp, vLLM).

The difference from Vythea: the agent's wallet is **Qythera's own post-quantum vault**. The agent pays for paid APIs (x402) from a daily allowance that the vault limits on-chain (the "agent allowance" feature, `QVault.setSession` + `spend`, which already exists in `agent/payingFetch.mjs`).

The order, per the owner's decision: **Terminal first, desktop app later.**

## Goals

- Phase 1 (Terminal): type `qythera` in a Terminal (macOS, Windows, Linux), and start prompting right away. The agent can:
  - chat and stream its answers
  - read, search, create, and edit files in the project folder
  - run shell commands
  - show what it is doing
  - ask for permission before writing files or running commands
- Choice of models from 7 providers: Anthropic, Gemini, NVIDIA, OpenAI, OpenRouter, Ollama, and Custom (the address of your own OpenAI-compatible server). Users bring their own API key (BYOK), or use no key for local Ollama/Custom. Users can switch models mid-session, and can set a **fallback model** that is used automatically when the main model is overloaded, hits a rate limit, or runs out of credits.
- Distributed as a single program file per OS, with no Node install needed. Installed through the existing `curl | sh` / `irm | iex` installers, and as a file download on the landing page.
- Phase 2 (wallet in the agent): the agent can pay x402 endpoints from the vault allowance (testnet). **Owner's decision: later.** Phase 2 will get its own design before it is built, including a demo paid endpoint + facilitator on the VPS and a source of ETH gas for the agent key. The current work plan covers Phase 1 only.
- Phase 3 (desktop app): a chat window that runs on the same engine as Phase 1, plus the wallet in its own tab.

## Non-goals (for now)

- Cloud tasks, Telegram/Discord/Slack bots, mobile apps, MCP/plugins, multi-agent, memory across sessions (all of Vythea's other features).
- Hosted models paid for by Qythera, credits, or price markup (Vythea's "Vythea account" gateway). Everything uses the user's key, so there is no model price table.
- Login with a Claude subscription (which Vythea has): not built. Anthropic API key only.
- A local "OpenAI-compatible" server that serves the user's models to other apps.
- Mainnet. The wallet stays on testnet until it is audited.
- Login or accounts.

## Anti-goals (failure even if it technically works)

- Fake data: benchmark numbers, startup times, or model/price lists that were not measured or not taken from the provider. Model lists come straight from the provider's API, or from a small default list checked against the docs at build time.
- An agent that writes files outside the project folder, or runs commands without permission in default mode. (Builder/Claude decision: in Phase 1 **per-command permission is the safeguard**; commands the user has approved run with normal user rights. OS-level sandboxing, like Vythea has, is not part of Phase 1, because from here it can only be tested on Windows and Ubuntu.)
- API keys or the wallet seed leaking into logs, to other providers, or into the repo.
- A Vythea clone: we use our own name, look, and text.
- Claiming "works on Mac" before someone has tested it on a real Mac. Until it is tested, it is labeled "not tested on Mac".

## Constraints

- The build machine is Windows 10 with no Mac, no WSL, and no Docker. GitHub Actions is disabled on the owner's account. Linux can be tested on the VPS (Ubuntu 20.04, glibc 2.31) in a temporary folder; do not change the VPS system.
- The macOS binary must be ad-hoc signed so that it runs on Apple Silicon. Installing through `curl` does not trigger Gatekeeper quarantine, so the Terminal path is the main path for Mac.
- Existing code: JavaScript ESM (Node 24), `viem`, `@x402/*`, `@noble/post-quantum`. The agent engine is written in TypeScript/JS so it can reuse `payingFetch`.
- For Anthropic, the official SDK `@anthropic-ai/sdk` is required (not an OpenAI-compatible shim).
- Hosting: the same VPS (`/release/<file>`, `install.sh`, `install.ps1`). Do not touch the other sites on the VPS.

## Approaches considered

1. **Terminal first, desktop later (chosen by the owner).** One agent "core" in TypeScript. Phase 1 is an interactive CLI compiled into one executable per OS. The Phase 3 desktop app uses the same core.
   - Pros: can be tested on Windows and Linux from here, small size, quick to finish.
   - Cons: terminal UI first, chat window later.
2. **Desktop app right away (Electron).** A chat window from the start.
   - Cons: about 100 MB, a `.dmg` can only be built on a Mac, hard to test from here.
3. **Use Anthropic's Managed Agents as the agent's brain.** Rejected: the agent must edit files on the user's computer, and must also work with Gemini and NVIDIA. We host the loop ourselves on the user's computer, through the Messages API + tool use. For the other providers, we use each provider's own API.

## Already decided by the owner

- Phases and order: Terminal, then desktop app.
- Providers: Anthropic, Gemini, NVIDIA, plus the ones Vythea supports (OpenAI, OpenRouter, Ollama, OpenAI-compatible Custom).
- Product style: like Vythea (download, prompt, vibe coding).
- The wallet vault as the differentiator: still planned, but in Phase 2, after the Terminal agent is done.

## Design

### Shape

```
qythera/                    (new folder in the repo: cli/)
  core/      agent loop, providers, tools, permissions, sessions  (used by CLI & desktop)
  cli/       terminal UI: prompt input, streaming, permission box, /commands
  desktop/   (Phase 3) chat window on top of core
```

### Commands

- `qythera`: opens the agent prompt in the current folder (this folder becomes the "project root").
- `qythera "build a landing page"`: runs right away with that prompt.
- `qythera wallet`: opens the `Qythera.html` wallet in the browser (the current behavior of `qythera` moves here).
- Inside the prompt:
  - `/model`: choose a provider and model
  - `/providers`: view, add, or remove providers (including Custom/Ollama addresses)
  - `/fallback`: set the fallback model
  - `/key`: save an API key
  - `/auto on|off`: auto-approve file edits
  - `/clear`
  - `/help`
  - `/exit`

### Providers and models

One `Provider` interface (streams messages + tool calls → uniform events). Three adapters: Anthropic, Gemini, and one "OpenAI-compatible" adapter (the `openai` package with `baseURL`) that five providers use:

| Provider | Adapter / address | Key | Default model |
|---|---|---|---|
| Anthropic | `@anthropic-ai/sdk`, Messages API, streaming | `ANTHROPIC_API_KEY` | `claude-opus-5-5`, adaptive thinking |
| Gemini | `@google/genai` (Google's official SDK) | `GEMINI_API_KEY` | checked against Google's docs at build time |
| NVIDIA | OpenAI-compatible, `https://integrate.api.nvidia.com/v1` | `NVIDIA_API_KEY` | checked against NVIDIA's catalog at build time, must support tool calling |
| OpenAI | OpenAI-compatible, `https://api.openai.com/v1` | `OPENAI_API_KEY` | checked against OpenAI's docs at build time |
| OpenRouter | OpenAI-compatible, `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | user picks from the live list |
| Ollama | OpenAI-compatible, `http://localhost:11434/v1` | no key | models the user has already pulled, from the live list |
| Custom | address the user enters (LM Studio, llama.cpp, vLLM, etc.) | optional | from that server's live list |

- Models that do not support tool calling can still be used for chat, but are marked "cannot use tools". The agent does not pretend it can edit files.
- Fallback model: set with `/fallback <provider:model>`. Used when the main model returns overloaded (529/503), rate limited (429), or out of credits/quota (402/quota). The switch is announced on screen. This is separate from Anthropic's server-side fallback below.

- The model list in `/model` is fetched live from each provider's "list models" endpoint when there is one. If there is none, the defaults checked at build time are used. No prices are shown.
- Anthropic notes (from the SDK docs):
  - Use adaptive thinking, and set `effort` explicitly, because the Opus 5.5 default is `medium`.
  - Streaming, with `eager_input_streaming` on tools + tool input validation.
  - `tool_choice` is `auto` only.
  - Check `stop_reason` (including `refusal`). Server-side fallback is on: beta `server-side-fallback-2026-07-01` + `fallbacks: "default"`. Check the live docs before using it.
  - Tool results are sent back in a single message.
  - Prompt caching for the system prompt + tool list.

### Agent tools (Phase 1)

| Tool | Needs permission? |
|---|---|
| `list_files`, `read_file`, `search` (grep) | No |
| `write_file`, `edit_file` (exact text replacement) | Yes, unless `/auto on`. Show the diff first. |
| `run_command` (OS shell: PowerShell on Windows, sh on macOS/Linux) | Always yes, show the command |

- All paths are resolved and **locked inside the project root**. Paths outside it are rejected, including through symlinks and `..`.
- Command output is limited in length, has a timeout, and can be stopped with Ctrl+C.
- Phase 2 adds `pay_fetch(url)`: GET/POST to an x402 endpoint through `payingFetch`. Always asks for permission and shows the price before paying.

### Local storage

- Config and keys: in `~/.qythera/` (Windows: `%LOCALAPPDATA%\Qythera\`), file `config.json` with file permissions 0600. Env vars take precedence over the file.
  - Shortcut: a plain file, not the OS keychain. Upgrade to the keychain when there is a module that works in a single binary.
- Session history: one JSONL file per session in the same folder. Plain text, can be deleted.
- The install folder `~/Qythera/Qythera.html` and `~/.local/bin` stay the same.

### Wallet (Phase 2, outline, to be redesigned before it is built)

- The agent's session key (a "pocket wallet" EOA) is created locally and stored encrypted with a password in `~/.qythera/`.
- Its address is shown so the owner can grant an allowance through the wallet (`setSession`, signed with ML-DSA in the existing wallet).
- Configuration: vault address, USDG asset, `maxPerPayment`, optional recipient allow-list. Testnet 46630 only.

### Distribution

- Build one executable per OS:
  - Windows x64
  - Linux x64 (glibc 2.31+)
  - macOS arm64 (and x64 if it is easy)

  The build tool is up to the builder (Bun `--compile` cross-target or Node SEA), as long as the macOS binary is ad-hoc signed and runs without Node installed.
- Release:
  - `release/qythera-<os>-<arch>` (+ `.exe`) goes into `SHA256SUMS`.
  - The `SHA256SUMS` format stays the same: two spaces, no `*`.
- `install.sh` / `install.ps1`:
  - Install the binary to `~/.local/bin/qythera` (Windows: `%LOCALAPPDATA%\Qythera\qythera.exe` + user PATH).
  - Still install `Qythera.html` for `qythera wallet`.
  - Verify the checksum.
  - Set up PATH the same way as now.
- Landing page, Guide, README: the Download/Install and FAQ sections are updated. A new "Agent" section with real screenshots from the terminal.
- The existing `.dmg`, `.zip`, `.tar.gz` are **not changed**: they stay wallet-only packages. (Claude's decision: a `.dmg` downloaded through a browser gets Gatekeeper quarantine, so the ad-hoc binary inside it will not open. A real `.dmg` also cannot be built without a Mac, and the package would grow by tens of MB.) The agent binary is a separate download per OS. On the landing page, the recommended Mac path is installing through the Terminal, because `curl` does not trigger quarantine.

### Testing

- Core unit tests: path locking, tool call parser, provider adapters with recorded responses.
- The OpenAI-compatible adapter is tested against a fake local server (recorded responses), plus real Ollama if the owner wants Ollama installed on this laptop.
- Real tests (need keys, cost tokens, ask the owner's permission first):
  - one small prompt per provider that creates a file in a temporary folder
  - run on Windows (this laptop) and Linux (VPS, `/tmp` folder, deleted afterwards)
- macOS: built and signed. Labeled "not tested on Mac" until the owner or someone else tests it.

### Phase 3: desktop app (outline, to be redesigned before it is built)

- A chat window using the same core. Electron is the strongest candidate, because all the code is JS. Tauri will be reconsidered at that time.
- Wallet tab = the existing `Qythera.html` UI.
- The same Mac constraint: a real `.dmg` needs a Mac.

## Left to the builder

- The binary build tool (Bun vs Node SEA) and the terminal input library, as long as they meet the constraints above.
- The file structure inside `cli/`, the internal event format, and the agent's system prompt text.
- Gemini and NVIDIA default models: checked against the official docs at build time, with the source recorded.
- Command output limit, default timeout, and diff display format.

![Housecall on three phones: the chat list, a permission request, and the PC's screen](docs/housecall.png)

# Housecall

Your Windows PC on your phone. Chat with Claude Code, models on your own PC or a service you have a key for, look after the sessions already running in your terminals, open your files, and see and control the screen. It runs on your own PC and opens in the browser, with no Housecall account and no server in between.

**[Download for Windows](https://github.com/Motzumoto/housecall/releases/latest)** · [Install](#install) · [Away from home](#away-from-home) · [Safety](#safety)

> [!WARNING]
> Whoever has your Housecall password can do anything on your PC. Use a long one, and never forward its ports on your router.

## What it does

The house is the chat list. Each window is a chat: **lit** while Claude works, **bright blue** when it needs you.

| Chats | Files | Settings |
|---|---|---|
| ![A finished chat with a table and a link to a file](docs/chat.png) | ![Browsing a folder on the PC](docs/files.png) | ![Choosing Claude Code, models on this PC, an API key or no AI](docs/setup.png) |

**Pick what answers your chats**
- The first time you sign in, choose Claude Code, models on your own PC, a service with an API key, or no AI at all. Pick more than one if you like, and change it later in Settings.
- Models on your PC work through [Ollama](https://ollama.com), LM Studio or any server that speaks the OpenAI chat format. So do OpenAI, OpenRouter and other services.
- These models can list, read, write and edit files and run PowerShell commands. They ask you first for every change, every command and anything outside the chat's folder, unless you loosen that.
- Give these models more tools with [MCP](https://modelcontextprotocol.io) servers: paste the JSON from a server's instructions under **Settings > MCP servers**. Each use asks you first, until you allow a tool for good. Servers that need a browser sign-in don't work yet.
- With no AI, Housecall is just your screen and files.

**Claude Code chats**
- Chats run on the PC, so they keep going when you close the page, and also when Housecall itself is updated or restarted. Shutting down or signing out of Windows does end them. **Carry on** picks one up again.
- Approve or refuse steps, answer questions and review plans from the phone. File changes show line by line what goes and what comes, and a step that looked at a picture shows that picture.
- Send another message while Claude works. It reads it at its next step.
- Pick the model, effort, permission mode and folder for each chat.
- Attach photos and files up to 2 GB. Tap a path in a reply to read that file.
- A picture file named in a reply or in your message shows right there. Tap any picture to see it full screen, zoom in, and share it or save it to your photos. Sharing needs [https](#https-and-notifications), otherwise it downloads.
- Hold a message, or right-click it, to copy it, reply to one part of it or select its words.
- Chats name themselves after what they are working on, and the list says where each one is. Type a name to keep your own, or turn it off in Settings.
- Search everything said in your chats. Each chat keeps its own unsent draft.

**Swarms**
- Give one job to several Claude helpers at once. A lead splits it up, starts them and checks their work.
- On Auto, the lead sizes the team to the job and matches the model to each part: easy ones go to Haiku, everyday ones to Sonnet, hard ones to Opus. Or pick the number, from 2 to 8, and one model yourself. Housecall holds the lead to the number.
- Each helper is a small window above the chat, lit while it works and blue when it needs you. Open one to follow its steps, send it a message or stop it.
- One button stops the lead and every helper. What they already changed stays.
- Every helper uses your Claude usage like a chat of its own.

**Files**
- Browse the PC's folders, read text, code and pictures, and download anything.
- Add photos and files from the phone to any folder. Nothing is written over.

**Sessions in your terminals**
- See the Claude Code sessions open in terminals on the PC and follow them live.
- Send one a message, or open its terminal and press the keys yourself.

**The screen**
- Up to three monitors with sound, at up to 60 fps, encoded by your graphics card.
- Use the phone as a trackpad, tap things directly, or type.
- Works on admin prompts and the Windows sign-in screen.
- Game mode puts a controller, or mouse and keys, on the glass.
- Open apps, switch windows, share the clipboard, lock, sleep or restart.

**The rest**
- Edit Claude Code's settings, CLAUDE.md, plugins and MCP servers.
- Get a notification when a chat needs you or finishes. This needs [an https address](#https-and-notifications).
- There is a cat.
- The app icon shows how many chats need you or finished since you last opened them. This needs notifications turned on.
- On an iPhone, the Home Screen app opens on the house instead of a dark screen.

![Typing into the PC's calculator from the phone](docs/typing.png)

<sub>The chats, files and names in these pictures are examples.</sub>

## Install

You need 64-bit Windows 10 (1809) or newer. There is no Mac or Linux version. The screen needs a graphics card that can encode H.264.

For chats, have one of these ready. You can also skip them and add one later:
- [Claude Code](https://claude.com/claude-code), installed and signed in.
- [Ollama](https://ollama.com/download), running, with a model that can use tools. For example, run `ollama pull qwen3:8b`. LM Studio works too, with its local server turned on.
- An API key from OpenAI, OpenRouter or another service.

1. Download `housecall-…-win-x64.zip` from the [latest release](https://github.com/Motzumoto/housecall/releases/latest) and extract all of it.
2. Double-click `install.cmd` and say yes to the administrator prompt. The release isn't code-signed, so Windows may warn you first: choose **More info**, then **Run anyway**.
3. Your browser opens `http://localhost:8470`. Choose a password there. It can only be set on the PC itself.
4. Pick what answers your chats. For Ollama, choose **Models on this PC**, then **Connect**, then a model.
5. On your phone, on the same network, open the address the installer printed, like `http://192.168.1.20:8470`. Add it to your Home Screen to use it like an app.

**Update:** download the new zip and run `install.cmd` again. Your password and chats stay.

**Remove:** run `uninstall.cmd`.

## Away from home

Use a VPN into your home network, such as the WireGuard server many routers have built in. Then open the same address as at home.

**Tailscale** works too, once you allow it: install it on the PC and the phone, then turn on **Settings > Housecall > Allow Tailscale**. Open the address shown there. It is off by default, because everyone on your tailnet can then reach the sign-in page.

Everything else is refused. Housecall only answers private home addresses (`10.x`, `172.16.x` to `172.31.x`, `192.168.x`), and Tailscale while it is on.

## https and notifications

Phones only allow notifications from an https address. If you have a domain at Cloudflare, Housecall can set one up:

1. At Cloudflare, make an API token with **Zone > DNS > Edit** for that one domain.
2. On the PC, open `http://localhost:8470`, then **Settings > Housecall > Secure address**. Enter a name like `home.example.com` and the token.
3. On the phone, open `https://home.example.com`. On iPhone, add it to the Home Screen and open it from there. Then turn on notifications in **Settings > Housecall**.

The name points at your PC's home address, so it still only opens at home or over a VPN into your home. It doesn't open over Tailscale, unless you set up a subnet router. The certificate comes from Let's Encrypt and renews itself. Give the PC a fixed address in your router, or change the DNS record when it moves. If the name doesn't open, your router may block names that point to home addresses ("DNS rebinding protection"): allow yours there.

## Safety

- **The password is the whole lock.** Someone who gets in can run commands and answer admin prompts. Five wrong tries mean a five-minute wait, and each further five doubles it, up to an hour.
- **Lost a phone?** On another device, use **Settings > Housecall > Other devices** to sign the rest out, then change the password as described below.
- **Never forward ports 443, 8470 or 8480 to 8499.** Without https the page is plain http, so it relies on your network or VPN being private. The screen link is always encrypted.
- **On a laptop**, a café's Wi-Fi also uses private addresses, so people there could reach the sign-in page. Run `Stop-Service HousecallWeb` as administrator before you go, or keep Housecall on a PC that stays home.
- The part that faces the network runs as its own Windows account with no special rights. Only that account can talk to the part that controls the screen, and only an administrator can change the program files.
- Nothing is sent to the author. Claude Code talks to Anthropic as usual. If you add an API key, that service gets those chats and whatever the model reads for them. The key is kept in `%LOCALAPPDATA%\Housecall\ai.json`, readable by your Windows account. Models on your PC send nothing out. Also, notifications pass through your phone maker's or browser's push service encrypted for your phone, and https setup talks to Cloudflare and Let's Encrypt.

## When something is wrong

| | |
|---|---|
| Forgot the password | As administrator, delete `C:\ProgramData\Housecall\private\auth.json` and run `Restart-Service HousecallWeb`. Then open `http://localhost:8470` on the PC and choose a new one. |
| The phone can't connect | Check it is on the same network or VPN. Guest Wi-Fi often keeps devices apart. |
| "Chats and files start once someone signs in to Windows" | They run as you, so they wait until you are signed in. You can sign in from **Screen**. |
| A terminal session can be read but not typed into | It runs as administrator. |
| "Nothing answered" when connecting a model | Start Ollama, or the local server in LM Studio, on the PC and connect again. |
| A model on your PC forgets the start of a chat | Ollama may give it little memory. Set the Windows variable `OLLAMA_CONTEXT_LENGTH` to `16384` or more, if your graphics card can handle it, then restart Ollama. |
| A message to a helper wasn't passed on | Only the lead can speak to its helpers, so Housecall asks it to and tells you when it didn't. Send it again. |
| No picture | Check the graphics driver. Windows N editions also need Microsoft's Media Feature Pack. |
| Game mode has no controller | Install the [ViGEmBus driver](https://github.com/nefarius/ViGEmBus/releases). |
| Logs | `C:\ProgramData\Housecall\logs` and `%LOCALAPPDATA%\Housecall\chats.log` |

The screen has been tested on an AMD RX 5700 XT. It uses Windows' own encoder interface, so NVIDIA and Intel should work, but nobody has checked yet. Please [say how it went](https://github.com/Motzumoto/housecall/issues).

## How it is built

| Part | Runs as | Does |
|---|---|---|
| `front.js`, `rtc.js`, `cert.js` | service `HousecallWeb`, its own account with no special rights | Password, page, https, video and sound to the phone |
| `host/` (Rust) | service `HousecallScreen`, the system account | Captures and encodes the monitors, takes input |
| `server.js` | scheduled task `Housecall chats`, as you | Chats, files, Claude Code settings. `ai.js` runs the chats that don't use Claude Code, `mcp.js` their MCP servers |
| `keeper.js` | one small process per Claude Code chat, as you | Keeps that chat's Claude running while `server.js` is away, from its own copy in `%LOCALAPPDATA%\Housecall\keeper` |
| `public/` | your phone | The page, in plain JavaScript with no build step |

To build it yourself, with Node 24 and Rust:

```powershell
npm ci
npm test
cargo build --release --manifest-path host/Cargo.toml --config host/.cargo/config.toml
.\install.cmd
```

`package.ps1` makes the release zip. GitHub Actions builds each release from its tag, after installing, using and removing it on a clean Windows.

`HOUSECALL_PORT`, `HOUSECALL_BACK`, `HOUSECALL_DATA`, `HOUSECALL_FRONT_DATA`, `HOUSECALL_LINK`, `HOUSECALL_MEDIA` and `HOUSECALL_PIPE` let a test copy run next to the real one. Testing input sends real clicks.

## License

[MIT](LICENSE). The font is Instrument Sans ([OFL](public/fonts/OFL.txt)). `claude-settings-schema.json` comes from [SchemaStore](https://www.schemastore.org) (Apache 2.0). Housecall is not made by or affiliated with Anthropic.

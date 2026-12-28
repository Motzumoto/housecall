**Claude Code is optional now.** The first time you sign in, choose what answers your chats:

- **Claude Code**, as before
- **Models on this PC**, through Ollama, LM Studio or any server that speaks the OpenAI chat format
- **A service with an API key**, like OpenAI or OpenRouter
- **No AI**, for just your screen and files

Updating keeps you on Claude Code. Change it under **Settings > Housecall > AI**.

Models on your PC and API models can list, read, write and edit files and run PowerShell commands. They ask you first for every change, every command and anything outside the chat's folder, unless you loosen that. With Ollama, set `OLLAMA_CONTEXT_LENGTH` to 16384 or more if your PC can handle it, or long chats lose their beginning.

**Easier on a phone**
- The menu button lights up when another chat needs you, and that chat moves to the top.
- Finished steps fold into one line.
- Each permission mode says what it does, and you can tap any folder in a path to jump to it.

**Safer sign-in:** every five wrong passwords lock it for twice as long as the last time, up to an hour.

**To install or update:** download the zip below, extract all of it, and double-click `install.cmd`. Your password and chats stay.

Whoever has the password controls the PC, so never forward its ports. Read [Safety](https://github.com/Motzumoto/housecall#safety) first.

**Not checked yet:** paid API services and LM Studio (Ollama was tested), the screen on NVIDIA and Intel graphics, and first-time https setup against the real Cloudflare. These models can't look at attached pictures or use MCP servers yet.

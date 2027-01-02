# Setting up Levix

Levix is a WhatsApp bot you run yourself. It links to your own WhatsApp account
by scanning a QR code, exactly like WhatsApp Web, and everything after that is
configured from a control panel in your browser.

There is no configuration file to edit. There are no keys to generate. If a
guide anywhere tells you to create a `.env` file, it is out of date.

---

## What you need

- A computer or a small server that stays on. A Raspberry Pi is enough.
- **Node.js 24** — [nodejs.org](https://nodejs.org), pick the Node 24 LTS
  build. A newer Node also starts, with a warning that only Node 24 is
  supported. (Or skip Node entirely and use Docker, below.)
- A phone with WhatsApp, to scan the QR once.

Levix stores everything in one file using SQLite, which Node 24 includes.
Nothing is compiled, nothing else is installed, no database server is needed.

---

## The quickest way

```bash
npm install -g levix-bot
levix
```

`levix-bot` is the npm package name. The command you run after installing it is
still just `levix`.

The terminal prints something like:

```
  Levix is running

  Panel: http://localhost:3001/setup
  Data:  ~/.levix

  First run — that link asks you to pick a password.
  Opening it from another machine also needs this code:

  [Setup] Setup code: 43CB5162

  Opening Levix in your browser...

  Not linked to WhatsApp yet? Open the panel, go to Connection and
  press Start session.

  Press Ctrl+C to stop.
```

1. On a desktop the browser opens by itself. Otherwise open that address.
2. Choose a password. (Opening the page from a *different* machine also asks
   for the setup code above — that's what stops a stranger from claiming your
   bot before you do.)
3. You land on the control panel. Go to **Connection**, press **Start session**,
   and scan the QR with WhatsApp → Settings → Linked devices → Link a device.
   A brand-new install does not begin pairing until you press Start.
4. Send `!ping` in any chat. The bot answers.

After that first successful pairing, the saved WhatsApp session resumes
automatically after a Levix, Docker or systemd restart. You only need the
Connection screen again if you deliberately stop/unlink the session or WhatsApp
requires a new link.

Levix only opens a browser when there is one to open: over SSH, under systemd,
in Docker or in CI it just prints the address and says why. `--no-open` turns
it off anywhere.

That's the whole setup. Keep the terminal open, or see *Keeping it running*.

If the panel files are missing, the basic English setup and login forms still work.
Run `npm run build:frontend` from a source checkout or reinstall Levix to restore
the full panel and QR screen.

---

## With Docker instead

No Node install, nothing on your system but the container:

```bash
git clone https://github.com/Abdodiab2005/levix
cd levix
docker compose up -d
```

Then open <http://localhost:3001>. The setup code is in the logs:

```bash
docker compose logs levix | grep -F '[Setup] Setup code:' | tail -1
```

Everything the bot owns lives in the `levix-data` volume. Once WhatsApp has
been paired, restarting the container reuses that saved session automatically.

---

## Running it without the web panel

On a server you may not want a panel at all:

```bash
levix headless
```

That starts the bot and nothing else — no web interface, no port opened. If the
bot has never been paired it prints the QR straight into the terminal:

```
  Levix — headless

  No WhatsApp session found.

  Scan this QR from:
  WhatsApp -> Linked devices -> Link a device

  [ the QR ]

  ✓ WhatsApp connected
  ✓ Levix is ready

  [command count] commands loaded
```

You can switch modes freely: the data directory is the same either way.

---

## Putting it on a domain

```bash
sudo levix domain bot.example.com
```

Levix looks at what the server already runs and fits in with it:

| What it finds | What it does |
| --- | --- |
| nginx (+ certbot) | adds one nginx site, runs `nginx -t`, reloads, offers HTTPS |
| Caddy | adds one site file to the existing Caddy |
| Apache | prints the reverse-proxy settings; changes nothing |
| a hosting panel (Plesk, cPanel, CloudPanel, …) | prints the settings and where to enter them; changes nothing |
| nothing at all | offers to install Caddy, which handles HTTPS by itself |
| something unrecognised on :80/:443 | stops and tells you what is there |

It never edits another site, never overwrites `nginx.conf`, and never reloads a
configuration that failed validation. Running it twice does not create a second
copy of anything.

The bot itself never needs root — only this command does, and only when it is
actually going to write to `/etc`.

---

## Turning on the parts that need a key

The bot works out of the box. Two features need a free key, and both are set in
**Settings** in the panel — never in a file:

| Feature | Where to get the key |
| --- | --- |
| AI replies (`!gemini`, `!ai`) | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| Weather (`!weather`) | [openweathermap.org/api](https://openweathermap.org/api) |

Paste the key, press Save. It applies to the next message — no restart.

---

## Keeping it running

Closing the terminal stops the bot. Pick one:

**Docker** — already handled; the container restarts by itself.

**A Linux server** — the installer sets up a service that starts on boot:

```bash
curl -fsSL https://levix.leviro.net/install.sh | bash
```

Opening the panel from your laptop counts as another machine, so it asks for
the setup code. Print it with:

```bash
journalctl -u levix --no-pager | grep -F '[Setup] Setup code:' | tail -1
```

Read the script first if you like — it is short, and it explains each step.

That always installs the newest stable Levix. To stay on this release — the
same script, pinned — use its own URL:

```bash
curl -fsSL https://levix.leviro.net/install/v4.9.0.sh | bash
```

**Behind a proxy** — if this server reaches the internet through a proxy, the
panel has a **WhatsApp proxy** section under Settings: protocol (HTTP, HTTPS or
SOCKS5), host, port, and a username and password if yours needs them. It applies
to the WhatsApp connection only — the panel itself and the AI keep connecting
directly. Saving it never interrupts a working session; the Connection screen
offers **Reconnect to apply** when a change is waiting.

**Your own machine** — `pm2` works well:

```bash
npm install -g pm2
pm2 start levix --name levix
pm2 save && pm2 startup
```

---

## Where your data is

One directory holds all of it: the database, the WhatsApp session, the bot's
long-term memory, the logs.

```bash
levix where
```

- installed with npm: `~/.levix`
- running from a git clone: `./data` inside the clone
- Docker: the `levix-data` volume

A copy of this directory, taken while Levix is stopped, is a full copy: it holds
the WhatsApp pairing and the encryption key, so keep it private. On another
device WhatsApp may still ask you to pair again. For an encrypted backup without
the pairing, use **Settings → Backup** (below).

## Back up and restore

Open **Settings → Backup**. Create a backup with a password of at least 12
characters and save the `.levixbak` file. Keep the password safe: Levix cannot
recover it. To restore, upload the file, enter its backup password, review the
preview, then confirm with your panel password.

The preview lists what the restore changes: settings and API keys that are
added, replaced or unchanged, the ones the backup does not hold (they stay as
they are), the AI persona, and the WhatsApp account data. When the restore would
replace or remove something this install already has, tick the confirmation
before **Confirm restore** is enabled. Restore writes only what the backup
holds: a setting, an API key or a persona missing from the backup keeps its
current value. It keeps this install's panel password, recovery email, session
key, device settings and encryption key. WhatsApp pairing is never in the backup;
pair the account again by hand. Conversations, AI memory, stickers, schedules,
roles and group data activate only when the same WhatsApp account connects.
If a different account connects, the Backup screen shows **waiting account
data**. You can later pair the matching account or choose **Discard** to remove
the waiting data.

## Going back to 4.9.x

Starting 4.9.x on the same data after 5.0.0 has run is not supported.
4.9.x does not refuse that database. It runs and ignores the newer data.
Writes from 4.9.x can leave that data inconsistent. A later 5.0.0 start
does not repair it.

Stop Levix. Keep a copy of the whole data directory first. Copy
`backups/pre-migration/levix-v10-<time>.db` (first 5.0.0 start, from
4.9.2) over `levix.db`. Keep your own copy of that file, because later
upgrades remove older copies. Delete `levix.db-wal` and `levix.db-shm`.
Start 4.9.x.

The setup page asks for a new panel password. From another machine it
also asks for the setup code printed in the terminal. Enter your API
keys again. If you use a WhatsApp proxy with a password, enter the proxy
password again in **Settings** before you press **Start** on **Connection**.
Pair the same WhatsApp account on the **Connection** screen.
Anything written after the upgrade is not in that copy.

A **Settings → Backup** `.levixbak` file is a 5.0.0 backup. 4.9.x cannot
restore it. Google Play cannot downgrade an installed app. A GitHub APK
can go back only after you uninstall, which deletes the app data. Do not
start a 4.9.x Docker image on a volume 5.0.0 has used. Pin the image tag.

---

## When something goes wrong

**"Port 3001 is already taken"** — Levix is already running, or something else
holds that port. Open <http://localhost:3001> and see. To move it: Settings →
Server → Control panel port, then restart.

**Forgot the panel password**

Two ways to get a one-time reset code without touching the terminal:

- **WhatsApp code** — on the login screen, choose **WhatsApp**; the code arrives
  in your own chat with the bot. Needs the WhatsApp session up.
- **Recovery email** — if you added and verified an address under **Settings**,
  the same screen offers **Email**, and the code goes to that address. It is
  delivered by a Levix mail relay, which emails the code and keeps neither the
  address nor the code in readable form. Adding the address in Settings asks
  for the panel password. Ten wrong codes in a day pause reset for a day.
  If email recovery needs verification again, sign in using WhatsApp recovery or
  the CLI alternative below, then verify the address in Settings. Older saved
  addresses also need this one-time verification after upgrading. Verifying an
  address again disables email recovery on other installations using that address.
  Authorization expires after 365 days without an accepted email-reset request;
  network and mail-service outages do not remove your saved recovery settings.

If the session is down and neither can arrive, `levix reset-password` still
works from the terminal:

```bash
levix reset-password
```

Then start it again and pick a new one. The WhatsApp link is untouched.

**The bot stopped answering** — WhatsApp dropped the link, usually because the
phone was offline for a long time. Open the panel; if it asks for a QR, scan it
again.

**"levix-bot needs Node 24"** — your Node is older. Install the Node 24 LTS
build from [nodejs.org](https://nodejs.org) and try again.

**"Warning: Node 26… is newer than Node 24"** — Levix still runs. Only Node 24
is built and tested, so help with problems on a newer Node is best effort.
Install Node 24 LTS for a supported setup.

**Start over completely** — stop the bot, delete the data directory
(`levix where` prints it), start it again. That wipes everything: settings,
memory, the WhatsApp link.

---

## Two things worth knowing

**Whoever scans the QR owns the bot.** That account is the owner and can run
every command, including admin commands in groups without being a group admin
(the linked account still needs group admin where WhatsApp requires it, such as
removing members or posting in admins-only groups). You can add more owners and
admins from **Roles** in the panel.

**The panel has no HTTPS of its own.** On your own machine that's fine. On a
server reachable from the internet, run `sudo levix domain bot.example.com` —
it puts a reverse proxy with a certificate in front, sets the proxy-hop count
for you, and stops the panel listening publicly on its raw port.

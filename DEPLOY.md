# KRYNEX Discord-Bots — 24/7 Hosting & Einrichtung

Drei eigenständige Bots, ein gemeinsamer Prozess auf dem Hoster:

| Bot | Rolle | Client-ID |
| --- | --- | --- |
| **Krynex** (Setup-Bot) | Server-Setup, Moderation, Tickets, Verify, Giveaways, Anti-Raid / Anti-Nuke / Anti-Spam | `1585800101685891235` |
| **Krynex Updates** | nur Executor-/Release-Updates (`manifest.json`) | `1585799321570250865` |
| **Roblox Updates** | nur offizielle Roblox-Updates | `1585799807191093422` |

Tokens stehen **nur** in `discord-bots/.env` (lokal, per `.gitignore` ausgeschlossen) und in den **Secrets / Environment Variables** des Hosters — niemals im Code oder Git.

---

## 0. Dauerhaft 24/7 ohne eigenen PC — GitHub Actions (bereits eingerichtet)

- Workflow: `.github/workflows/krynex-bots.yml`, Repository `Prime-bit1/krynex-discord-bots` (öffentlich, damit die kostenlosen Actions-Minuten unbegrenzt sind — im Code stehen keine Tokens).
- Tokens liegen als Actions-Secrets: `DISCORD_SETUP_BOT_TOKEN`, `DISCORD_UPDATE_BOT_TOKEN`, `DISCORD_ROBLOX_BOT_TOKEN`.
- Ablauf: alle 5 h startet ein Lauf `node scripts/all-in-one.mjs` für ~5 h 45 min (`timeout --signal=TERM 20700s`). Der Job-Timeout liegt bei 350 min. Ein neuer Lauf wartet in der Queue (`concurrency: krynex-bots`), sobald der laufende endet, startet er in Sekunden — die Gateway-Verbindungen laufen also durch.
- State (`data/`: `setup-result.json`, Ticket-/Giveaway-Stores, angekündigte Versionen) wird am Job-Ende in den Actions-Cache gelegt und beim nächsten Lauf wiederhergestellt. Fehlt der Cache (erster Lauf), greifen die Seeds aus `config/seed-data/`.
- Keepalive: Der Workflow schreibt einmal im Monat `.github/keepalive.txt`, damit GitHub geplante Workflows nach 60 Tagen Inaktivität nicht abschaltet.
- Manuell starten: **GitHub → Actions → krynex-bots → Run workflow** (Branch `main`).
- Achtung: Nie gleichzeitig den lokalen Windows-Task `KRYNEX-DiscordBots` laufen lassen — zwei Instanzen mit denselben Tokens beantworten Slash-Commands doppelt.

---

## 1. Bots in deinen Discord-Server einladen

1. **Krynex (Hauptbot) zuerst** — er braucht Administrator, damit `/setup` Rollen, Channels und Rechte setzen kann:

   https://discord.com/api/oauth2/authorize?client_id=1585800101685891235&permissions=8&scope=bot%20applications.commands&guild_id=1585799036168835245&disable_guild_select=true

2. Im Server `/setup` ausführen (nur Founder/Admin). Der Bot baut alles auf: Rollen, Kategorien, Channels, AutoMod, Verify-/Ticket-Panels, `#ticket-logs`, Rechte (nur Founder/Admin schreiben in `#announcements`), legt einen permanenten Server-Invite an und postet danach **Invite-Buttons** für die zwei Update-Bots.

3. Alternativ die zwei Update-Bots direkt einladen (Rechte: Nachrichten senden, Links einbetten, Reaktionen):

   - Krynex Updates: https://discord.com/api/oauth2/authorize?client_id=1585799321570250865&permissions=85056&scope=bot%20applications.commands&guild_id=1585799036168835245&disable_guild_select=true
   - Roblox Updates: https://discord.com/api/oauth2/authorize?client_id=1585799807191093422&permissions=85056&scope=bot%20applications.commands&guild_id=1585799036168835245&disable_guild_select=true

Aktiver Server: **Krynex** (`1585799036168835245`) · permanenter Invite: **https://discord.gg/7pch99UDcP** (auf `#verify`) · Website: **https://prime-bit1.github.io/krynex/**

Hinweis: Falls ein Bot-Link „Invalid“ zeigt oder der Autorisieren-Button grau bleibt, fehlt in der App unter **Developer Portal → Installation → Default Install Settings → Guild Install** der Scope `bot`. Die drei Apps sind bereits auf `bot` + `applications.commands` gesetzt.

Nach dem Einladen verbinden sich die Bots mit den Channels aus `data/setup-result.json` (bei Cloud-Hosting nach `/setup` einmal neu starten, damit die State-Datei frisch geladen wird).

---

## 2. Privileged Intents (für vollen Schutz)

Im Discord Developer Portal → jeweilige Application → **Bot**:

- **Message Content Intent** → ON
- **Server Members Intent** → ON

Danach beim Hoster setzen:

```
KRYNEX_ENABLE_GUILD_MEMBERS=true
KRYNEX_ENABLE_MESSAGE_CONTENT=true
```

Ohne diese Intents laufen Slash-Commands, Tickets, Verify-Button, Panels, AutoMod-Regeln und Audit-Log-Schutz trotzdem. Mit ihnen kommen Join-Rate-Anti-Raid, Auto-Rolling und Gateway-Spamfilter (Inhaltsprüfung) dazu.

---

## 3. Hoster: DigitalyCloud Bot Free (empfohlen, dauerhaft kostenlos)

- **0 €**, keine Karte, **1 Bot / 256 MB RAM / 0.25 vCPU**, Region Lyon/Paris, **sleeped nicht**, **keine Renewals**.
- Getestet: unserer läuft als **ein** Node-Prozess mit allen drei Bots bei **~89 MB Working Set** → passt locker in 256 MB.

Schritte:

1. https://digitalycloud.com/signup → Konto anlegen.
2. **Create Service → Discord Bot → Bot Free**.
3. Source: **GitHub** → Repository `Prime-bit1/krynex-discord-bots` verbinden (Branch `main`).
4. Runtime: **Node.js 22** (>= 18.17), Start Command: `npm start` (führt `node scripts/all-in-one.mjs` aus).
5. **Environment Variables** (Werte aus deiner lokalen `.env`):

```
DISCORD_SETUP_BOT_TOKEN=...
DISCORD_SETUP_CLIENT_ID=1585800101685891235
DISCORD_UPDATE_BOT_TOKEN=...
DISCORD_UPDATE_CLIENT_ID=1585799321570250865
UPDATE_BOT_CLIENT_ID=1585799321570250865
DISCORD_ROBLOX_BOT_TOKEN=...
DISCORD_ROBLOX_CLIENT_ID=1585799807191093422
ROBLOX_BOT_CLIENT_ID=1585799807191093422
KRYNEX_SITE_URL=https://prime-bit1.github.io/krynex/
UPDATE_POLL_INTERVAL_SECONDS=120
ROBLOX_POLL_INTERVAL_SECONDS=120
KRYNEX_ANNOUNCE_ON_START=1
ROBLOX_ANNOUNCE_ON_START=1
KRYNEX_ENABLE_GUILD_MEMBERS=true
KRYNEX_ENABLE_MESSAGE_CONTENT=true
```

6. **Deploy** → Logs prüfen: `all-in-one`, `logged in as Krynex#5487`, `Krynex Updates#0057`, `Roblox Updates#0915`.

Nach `/setup` zusätzlich diese IDs aus dem Server setzen (Rechtsklick → „ID kopieren“ mit aktiviertem Entwicklermodus), damit die Feeds und Logs auch nach einem Cloud-Redeploy mit leerem `data/`-Ordner weiter funktionieren:

```
DISCORD_GUILD_ID=<Server-ID>
DISCORD_UPDATE_CHANNEL_ID=<#krynex-updates>
DISCORD_UPDATES_ROLE_ID=<Rolle Updates>
DISCORD_ROBLOX_CHANNEL_ID=<#roblox-updates>
DISCORD_ROBLOX_ROLE_ID=<Rolle Roblox>
```

Hinweis: Auf Hostern mit flüchtigem `data/` legt der Start automatisch die Version aus `config/seed-data/` an (Setup-Ergebnis mit Guild-/Channel-/Rollen-IDs, Update-Feed- und Roblox-Baseline, offene Tickets), sodass Feeds nicht doppelt posten und Panels/Tickets sofort funktionieren. Bestehende Dateien werden nie überschrieben. Giveaway-/Ticket-Fortschritt und Transcript-Dateien auf einem flüchtigen Host gehen bei einem Redeploy verloren — Discord-Channels und Nachrichten bleiben. Ein kleines persistentes Volume oder der eigene PC (`scripts/install-persistent.ps1`) erhält den State dauerhaft.

Jeder Push auf `main` deployt automatisch neu. Die Bots laufen rund um die Uhr, unabhängig von deinem PC.

### Alternative: Bot-Hosting.net Free

- 0 €, 256 MB / 25 % CPU, 1 Deployment, **manuell alle 4 Tage erneuern** (sonst Suspendierung).
- Runtime Node.js 22, **Startup File** `scripts/all-in-one.mjs`, gleiche Environment Variables wie oben.
- GitHub-Import (public oder private) oder ZIP-Upload (ohne `node_modules`, ohne `.env`).

### Alternative: eigener PC (nur wenn PC läuft)

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-persistent.ps1
```

Registriert die Windows-Aufgabe `KRYNEX-DiscordBots` (Autostart, Watchdog, Restart).

---

## 4. Schutz- und Moderationsumfang (Hauptbot)

- **Slash-Commands:** `/setup`, `/setup-status`, `/ban`, `/ipban`, `/unban`, `/banlist`, `/ipban-list`, `/kick`, `/timeout`, `/untimeout`, `/warn`, `/warnings`, `/delwarn`, `/purge`, `/slowmode`, `/lock`, `/unlock`, `/hide`, `/unhide`, `/nick`, `/role`, `/userinfo`, `/serverinfo`, `/help`
- **Tickets:** `/ticket-panel`, `/verify-panel`, `/ticket-help`, `/close` sowie Buttons „Claim“ und „Close ticket“. Beim Schließen wird der vollständige HTML-Transcript **per DM an den Ticket-Ersteller** geschickt und in **`#ticket-logs`** (Kategorie TICKETS) gepostet; Fallback `#mod-logs`.
- **Giveaways:** `/giveaway start|end|reroll|list` (nur Founder/Admin).
- **Security:** `/security status|report|lockdown|unlock|raid|quarantine|repair` (nur Founder/Admin). Anti-Raid, Anti-Nuke, Anti-Bot, Webhook-/Rollen-/Channel-Schutz, AutoMod, automatische Reparatur.
- **Founder/Admin-only:** `/setup`, `/setup-status`, `/security`, `/ticket-panel`, `/verify-panel`, `/giveaway`, außerdem das Schreiben in `#announcements`. Moderatoren/Support behalten die normalen Moderationsbefehle.
- **Verify:** Button im `#verify`-Channel vergibt `Member`, entfernt `Unverified`; unverifizierte sehen nur `#verify`.

---

## 5. Tests

```bash
npm test
```

22+ Tests: Setup-Plan, Rollen/Rechte-Overwrites, AutoMod, Giveaway-Helper, Protection, Release-Feed, Roblox-Watcher, Signaturprüfung, Staff-Gate.

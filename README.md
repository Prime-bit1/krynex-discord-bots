# KRYNEX Discord-Bots

Drei unabhängige Bots für den KRYNEX-Discord. Der Setup-Bot bringt die komplette
Community-, Moderations-, Giveaway- und Sicherheits-Suite direkt mit — kein
zusätzlicher Bot-Token, kein zweiter Server-Bot nötig.

| Bot | Ordner | Aufgabe |
| --- | --- | --- |
| **KRYNEX Setup** | `setup-bot/` | `/setup` baut und repariert den Server: Rollen, Kategorien, Channels, explizite Rechte, AutoMod, Panels, Verification, Tickets, Giveaways, Moderation und Security. |
| **KRYNEX Update Feed** | `update-bot/` | Prüft das signierte `manifest.json` und postet jedes neue Release mit Changelog und einem Link zur Website in `#krynex-updates` (kein direkter Download-Link). |
| **KRYNEX Roblox Watch** | `roblox-bot/` | Prüft die öffentliche Roblox-Version (`WindowsPlayer`) und postet jede neue Version in `#roblox-updates`. |

Alle drei laufen mit eigenem Token als eigener Prozess. Verbunden sind sie über
`data/setup-result.json` (vom Setup-Bot geschrieben) und die `.env`.

---

## 1. Discord-Anwendungen & Tokens

1. Developer Portal → **New Application** für jeden der drei Bots.
2. **Bot** → Token kopieren → in `.env` eintragen. Tokens niemals teilen/committen.
3. **Installation / OAuth2** → `bot` + `applications.commands`; der Setup-Bot braucht
   **Administrator** (oberste verwaltete Rolle `KRYNEX Setup`).
4. Keine privilegierten Intents nötig für den Normalbetrieb:
   `Guilds`, `GuildMessages`, `GuildModeration`, `GuildWebhooks`, `GuildInvites`,
   `GuildMessageReactions`, `AutoModerationConfiguration`, `AutoModerationExecution`.
5. Optional (nur wenn du die erweiterten Gateway-Funktionen willst):
   - **Server Members Intent** im Developer Portal aktivieren + `KRYNEX_ENABLE_GUILD_MEMBERS=true`
     → Join-Rate-Raid-Erkennung, Auto-Rolle `Unverified` bei Join, Join-Begrüßung.
   - **Message Content Intent** aktivieren + `KRYNEX_ENABLE_MESSAGE_CONTENT=true`
     → Gateway-Anti-Spam erkennt auch Mention-Floods und Textwiederholungen im Inhalt.
   Ohne diese Intents bleiben AutoMod (inkl. Mention-Spam-Regel mit Timeout),
   Audit-Log-Wächter, Verify-Altersprüfung und alle Slash-Commands voll aktiv.
6. Einladungslinks für Update- und Roblox-Bot kann `/setup` direkt in der Antwort ausgeben.

---

## 2. Einrichtung

```powershell
cd discord-bots
Copy-Item .env.example .env
notepad .env
npm install
npm test
npm run apply-setup   # optional: Setup direkt per CLI anwenden
node scripts/start-all.mjs
```

Danach im Discord `/setup` ausführen (oder `npm run apply-setup` nutzen).
`/setup` wendet das komplette Plan-Schema sofort und idempotent an:

- **9 Rollen**: 👑 Founder, 🛡️ Admin, 🔨 Moderator, 🎫 Support, 🤖 Bots, 📡 Updates, 🎮 Roblox, ✅ Member, ⏳ Unverified (plus @everyone).
- **6 Kategorien**: 📌 | INFO, 💬 | COMMUNITY, 📡 | UPDATES, 🎫 | TICKETS, 🔊 | VOICE, 🛡️ | STAFF.
- **19 Channels** in fester Reihenfolge:
  - INFO: 👋｜welcome, 📖｜rules, 📢｜announcements, ✅｜verify
  - COMMUNITY: 💬｜general, 🎬｜media, 💡｜suggestions, 🤖｜bot-commands, 🎉｜giveaways
  - UPDATES: 🚀｜krynex-updates, 🎮｜roblox-updates
  - TICKETS: 🎫｜tickets, 📋｜ticket-control
  - VOICE: 🎧 | General, 🌙 | Chill, 🔒 | Staff Lounge
  - STAFF: 💼｜staff-chat, 📜｜mod-logs, 🍯｜honeypot
- Textchannels nutzen `emoji｜name`, Kategorien/Voices/Rollen `emoji | Name` (Discord entfernt ASCII `|` in Textchannel-Namen).
- **Jede** Kategorie und jeder Channel hat explizite Allow/Deny-Rechte für alle 10 Rollen (kein neutrales „—“ in der UI).
- Bestehende Namen werden über `plainName`/`matchKey` wiederverwendet; alte Klartext- oder kaputte Namen werden umbenannt. Der Befehl löscht **nie** Channels oder Rollen.
- Rollen-, Kategorie- und Channel-Positionen werden exakt in Plan-Reihenfolge ausgerichtet.

### Rechtestruktur (Kurzfassung)

- **Verify ist der einzige Channel, den unverifizierte Nutzer sehen** (`@everyone` + `Unverified` sehen/dürfen nicht reagieren/schreiben; Member sehen alles andere).
- **Alle anderen Channels sind für `Unverified` und `@everyone` versteckt.** Verification vergibt `Member` und entfernt `Unverified`.
- **📢｜announcements**: Schreiben nur **👑 Founder** und **🛡️ Admin**. Member, Updates, Roblox, Bots, Support, Moderator, Admin? — nein: Admin/Founder ja, alle anderen lesen nur (Reaktionen erlaubt).
- **Community-Channels**: Member, Updates und Roblox chatten; Staff moderiert.
- **UPDATES**: Member lesen; `Updates`-Rolle schreibt in `krynex-updates`, `Roblox`-Rolle in `roblox-updates` (Bots posten über `Bots`-Rolle).
- **TICKETS**: Ticket-Channels werden dynamisch für den Ersteller und Staff erstellt; Transcripts landen in `#mod-logs`.
- **STAFF**: nur Founder/Admin/Moderator/Support (und Bots für Logs).
- `/setup preview:true` zeigt den Plan nur an, ohne etwas zu ändern.

### Panels

`/setup` legt folgende Panels an oder aktualisiert sie (keine Duplikate):

| Panel | Channel | Buttons |
| --- | --- | --- |
| ✅ Verify | `verify` | **Verify** (der einzige Verification-Punkt) |
| 🎫 Tickets | `tickets` | General Support · Bug Reports · Giveaway Won |
| 📖 Rules | `rules` | – (Reaktionen für Member) |
| 👋 Welcome | `welcome` | Website-Link (kein zweiter Verify-Button) |
| 📢 Announcements | `announcements` | – (nur Founder/Admin schreiben) |
| 🎉 Giveaways | `giveaways` | – (Hinweis-Panel) |
| 🤖 Bot Commands | `bot-commands` | – (Befehlsübersicht) |

Ticket-Themen: **General Support** (Fragen/KRYNEX/Loader), **Bug Reports** (Fehler
mit Schritten/Screenshots) und **Giveaway Won** (Preis + Gewinn-Nachricht).
`Report a User` und `Appeal` wurden ersetzt.

---

## 3. Eingebaute Bot-Suite (Setup-Bot)

Alle 28 Slash-Commands werden bei jedem Start sofort in der Guild und global
registriert.

### Setup & Panels
`/setup [preview:true]` · `/setup-status` · `/verify-panel` · `/ticket-panel` · `/ticket-help`

### 🎉 Giveaways
`/giveaway start prize:<text> duration:<10m|2h|1d> winners:<n> [description:<text>]`
· `/giveaway end id:<id>` · `/giveaway reroll id:<id>` · `/giveaway list`

- Echte Community-Giveaways; keine Fake-Accounts, keine Fake-Mitglieder.
- Beitritt per **🎉 Enter Giveaway**-Button; nur verifizierte **Member** (ohne
  `Unverified`), einmal pro User/Giveaway, kein Mindestalter nötig.
- Automatischer Ablauf per Timer (15 s Tick, überlebt Neustarts via
  `data/giveaway-store.json`), Gewinner-Ping und Reroll.
- Dauer: 5 Sekunden bis 30 Tage.

### 🔨 Moderation (21 Befehle)
`/ban` · `/ipban` · `/unban` · `/banlist` · `/ipban-list` · `/kick` · `/timeout`
· `/warn` · `/warnings` · `/delwarn` · `/purge` · `/slowmode` · `/lock` · `/unlock`
· `/hide` · `/unhide` · `/nick` · `/role` · `/userinfo` · `/serverinfo` · `/help`

- Jede Aktion: Permission-Check, Hierarchie-Check, Log in `#mod-logs`,
  Persistenz in `data/moderation-store.json` bzw. `data/ip-bans.json`.
- `/ipban` ist ehrlich ein **Account-Ban + interner Alt-Watch-Eintrag** in
  `/ipban-list`. Discord-Bots können keine echten IP-Adressen sehen.
- `/purge` löscht bis zu 100 Nachrichten, optional nur von einem User, maximal
  6 Seiten à 100 werden durchsucht; Nachrichten älter als 14 Tage werden
  übersprungen (Discord-Limit).
- `/lock`/`/unlock` setzen `SendMessages` für die Member-Rolle; `/hide`/`/unhide`
  setzen `ViewChannel` für Member. Andere Rollen/Overwrites bleiben unberührt.

### 🛡️ Security (KRYNEX Security — `setup-bot/security.js`)
`/security status` · `/security report` · `/security lockdown [reason]`
· `/security unlock` · `/security raid enabled:<true|false> [reason]`
· `/security quarantine user:<member> [reason]` · `/security repair`

**Was automatisch läuft:**

- **Anti-Raid / Anti-Bot / Join-Schutz**
  - Server-Hardening bei jedem Setup: Verification Level **High**, Expliziter
    Inhaltsfilter **All Members**.
  - Verify-Altersprüfung: Konten müssen mindestens 24 h alt sein
    (`KRYNEX_VERIFY_MIN_AGE_HOURS`, Minimum 15 min); Staff/Owner ausgenommen,
    blockierte Versuche landen in `#mod-logs`.
  - Lockdown blockiert Verification und klappt Member-Channels zu.
  - Optional mit `GuildMembers`-Intent: Join-Flood-Erkennung (Standard 8 Joins
    in 15 s → automatischer Raid-Modus), Auto-Rolle `Unverified` bei Join,
    Kick neuer Konten während Lockdown/Raid.
  - Owner sollte in den Server-Einstellungen zusätzlich **„2FA für Moderation
    erforderlich“** aktivieren (`mfa_level` ist per API nicht setzbar).
- **Anti-Nuke (Audit-Log-Wächter, ohne privilegierte Intents)**
  - Überwacht `GuildAuditLogEntryCreate` auf: Channel-/Role-Löschungen (Massen),
    Massen-Channel-Edits/-Erstellungen, Overwrite-Tampering, Rollen-Eskalation
    (neue gefährliche Rechte/Administrator), Massen-Bans/-Kicks/-Prunes,
    Webhook-Erstellung/-Änderung, unautorisierte Bot-Einladungen, AutoMod-Regel-
    Änderungen, Emoji-Massenlöschung und herabgesetzte Server-Härtung.
  - Founder, Owner und der Bot selbst sind vertrauenswürdig; **Admin- und
    Member-Aktionen werden überwacht** (Konfiguration über eigene Rolle/Schutz
    erweiterbar).
  - Reaktion: Alle Rollen entziehen + 24 h Timeout (bei Bots: Kick), Alert mit
    Details in `#mod-logs` (Fallback: DM an Owner), Threat-Eintrag in
    `data/security-store.json`.
  - **Automatische Reparatur**: Nach kritischen Aktionen (gelöschter Channel/
    Rolle, Overwrites/AutoMod/Guild-Settings manipuliert) läuft `/setup`
    automatisch nach 3 s erneut und stellt Channels, Rollen, Rechte und Panels
    wieder her.
  - **Auto-Lockdown**: Bei den konfigurierten Schwellwerten (Channel-/Role-
    Löschung, Overwrites, AutoMod, Guild-Update) wird der Server sofort in den
    Raid-/Lockdown-Modus versetzt; Alert mit **🔓 Lift Lockdown**-Button.
- **Anti-Spam**
  - AutoMod-Regeln: Slurs & explicit content, Scam keywords, Mention spam (mit
    Timeout), Spam — Alerts in `#mod-logs`.
  - AutoMod-Ausführungen werden gezählt: Ab 3 Auslösern innerhalb 60 s für
    denselben Nutzer → Rollen-Entzug + Timeout + Alert.
  - Gateway-Spamfilter: ≥ 8 Nachrichten in 10 s, ≥ 6 Mentions oder 30×
    wiederholtes Zeichen → Nachricht löschen + 10 min Timeout + Alert
    (Inhaltsregeln brauchen `MessageContent`).
- **Suspicious Activity**
  - Alle Vorfälle (bis 50) in `/security report`, Zähler in `/security status`,
    Alerts mit Button **🛡️ Security Status** / **🔓 Lift Lockdown**.

**Lockdown / Raid-Modus:** versteckt alle sichtbaren Member-Channels vor
`@everyone`, `Unverified` und `Member`, hebt Verification auf Very High (Raid)
und stellt beim Unlock die Overwrites exakt wieder her.

### ✅ Verification & 🎫 Tickets
- Ein einziger Verify-Punkt: Button im `verify`-Channel (Welcome-Panel enthält
  keinen zweiten Verify-Button mehr).
- Verify vergibt `Member`, entfernt `Unverified`, postet die Begrüßung (im
  `welcome`-Channel oder als Fallback in `general`) und loggt in `#mod-logs`
  (Fallback `#ticket-logs`).
- Ticket-Panel mit 3 Themen; Ticket-Channels sind privat für den Opener + Staff;
  Claim/Close-Buttons, Transcript per DM an den Opener + als HTML in `#ticket-logs`.
- 🔕 Ping-Rollen: Buttons im `bot-commands`-Panel togglen die Rollen `Updates`
  und `Roblox` für Mitglieder (kein manuelles Rollen-Suchen).
- 🚫 Download-Guard: Anhänge mit ausführbaren/Archiv-Endungen oder KRYNEX-/Loader-Namen
  werden in diesem Server gelöscht; der Vorfall landet in `#ticket-logs`/`#mod-logs`.
  Downloads laufen ausschließlich über die Website.
- 🍯 Honeypot: Der Bot postet im Trap-Channel einen Köder („FREE KRYNEX ACCESS KEYS“). Jede Nachricht dort wird gelöscht und der Autor **softbanned** (Ban löscht die letzten 24 h Nachrichten, sofortiger Unban — kein permanenter Ban, Rejoin per Invite möglich); Vorfall landet in `#mod-logs`/`#ticket-logs`. Kanal ist für Unverified unsichtbar.

---

## 4. AutoMod

Beim Setup werden 4 Regeln angelegt/aktualisiert (Namen mit Emoji):
`🚫 | Slurs & explicit content`, `🎣 | Scam keywords`, `📣 | Mention spam`, `🌀 | Spam`.
Alerts gehen an `#mod-logs`. Discord lehnt Timeout-Aktionen bei KeywordPreset-
und Spam-Trigger-Regeln ab; dort werden Nachrichten blockiert + Alert gesendet,
Mention-Spam enthält zusätzlich Timeout.

---

## 5. Dauerhaft online (24/7)

> **GitHub Actions (standardmäßig aktiv, PC darf aus sein, 0 €):**
> `.github/workflows/krynex-bots.yml` startet `scripts/all-in-one.mjs` alle 5 h
> für ~5 h 45 min (Schedule + manueller Run, State über Actions-Cache), sodass
> die drei Bots durchgehend verbunden bleiben. Voraussetzung: öffentliches Repo
> (unbegrenzte kostenlose Minuten; keine Tokens im Code, Tokens liegen als
> Actions-Secrets). Manuell startbar unter Actions → **krynex-bots** → Run
> workflow. Repo wieder privat? Dann braucht es einen Host mit 24/7-Support —
> siehe [DEPLOY.md](DEPLOY.md) (DigitalyCloud Bot Free / Bot-Hosting.net).
>
> **Eigener PC als Fallback:** `scripts/install-persistent.ps1` registriert die
> geplante Aufgabe `KRYNEX-DiscordBots`. Vorher die laufende Actions-Ausführung
> abbrechen, sonst antworten zwei Instanzen auf dieselben Slash-Commands.

Der Runner `scripts/start-all.mjs` startet alle drei Bots, schreibt Logs nach
`data/logs/bots.log` (Rotation bei 5 MB) und startet abgestürzte Bots nach 3 s
erneut (Backoff bis 60 s, Reset nach 60 s stabiler Laufzeit).

Für dauerhaften Betrieb inklusive Neustart nach Reboot/Absturz:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-persistent.ps1
```

Das registriert die geplante Aufgabe **KRYNEX-DiscordBots** (aktueller Nutzer,
kein Admin nötig):

- Start bei Anmeldung (AtLogOn)
- Watchdog-Trigger alle 5 Minuten (`MultipleInstances=IgnoreNew`, keine Doppel-
  starts)
- Restart bei Fehler: bis zu 999× im Abstand von 1 Minute
- ExecutionTimeLimit = unbegrenzt, versteckt, Akku erlaubt, `StartWhenAvailable`
- Falls der Runner manuell beendet wird, startet die Aufgabe ihn innerhalb von
  5 Minuten neu.

Aufgabe entfernen:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-persistent.ps1 -Remove
```

Status prüfen:

```powershell
Get-ScheduledTask -TaskName KRYNEX-DiscordBots | Select-Object TaskName,State
Get-Content data\logs\bots.log -Tail 30
```

Hinweis: Loki bleibt online, solange der Windows-Benutzer angemeldet ist bzw.
die Aufgabe läuft. Für echten Server-Betrieb ohne Anmeldung: Windows-Dienst via
`pm2`/`nssm` oder Linux-VPS mit `systemd`/`pm2` nutzen (die Bots sind reine
Node-Prozesse).

---

## 6. Dateien & Daten

- `data/setup-result.json` – zuletzt angewendete Guild-, Channel-, Rollen- und Panel-IDs
- `data/giveaway-store.json` · `data/moderation-store.json` · `data/ip-bans.json` · `data/protector-state.json` · `data/security-store.json`
- `data/logs/bots.log` – Runner-/Bot-Logs (Rotation)
- Tests: `npm test` (22 Tests: Plan/Apply, Giveaway-Helfer, Moderation-Commands, Security-Helfer, Manifest-Signatur, Update-Feed, Roblox-Watch).

## 7. Sicherheit & Signatur

- Der Update-Bot akzeptiert nur Manifeste, deren RSA-3072-Signatur mit dem
  eingebetteten KRYNEX-Public-Key gültig ist; KRYNEX/Loader prüfen zusätzlich
  SHA-256.
- Slash-Commands mit Verwaltungsfunktion sind auf die jeweiligen Discord-
  Berechtigungen beschränkt; Setup-Antworten sind ephemer.
- Keine Tokens im Code, keine Tokens in `data/` oder Logs.
- Alle HTTP-Aufrufe haben Timeouts; Fehler werden geloggt und mit Backoff erneut
  versucht.

## 8. Bekannte Grenzen

- Discord-Bots können **keine echten IP-Adressen** sehen — `/ipban` ist ein
  Account-Ban + interner Alt-Watch-Eintrag.
- Ohne `GuildMembers`-Intent keine Join-/Leave-Events (Auto-Rolle/Begrüßung/
  Join-Flood). Ohne `MessageContent` keine Inhaltsprüfung im Gateway-Spamfilter.
- `mfa_level` (2FA für Moderation) kann nur der Owner in den Server-Einstellungen
  aktivieren.
- Discord-Rate-Limits (429) können Bulk-Änderungen kurz verzögern; der Plan ist
  idempotent und kann jederzeit erneut angewendet werden.
- Cloudflare/custom-domain Deployment der Website wartet auf eine echte Domain/
  DNS-Konfiguration.

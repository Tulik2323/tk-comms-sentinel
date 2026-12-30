# Changelog

All notable changes to TK Comms Sentinel are documented here.

## [1.18.14] — 2026-12-30

### Fixed
- **The "install update" button works on systems installed with Setup.** It did not: the update feed pointed
  at the Setup EXE, which the app tried to unzip, and the updater was started in a way that exited without running
  it. Each release now carries a small signed update package (the new version only), and the updater starts
  outside the web service, so stopping the service does not stop the update. Its output goes to
  `data\logs\update.log`.
- **A new version that does not start is rolled back.** A crash on start made `update.ps1` stop with an error
  before its rollback, which left both services down. It now returns to the previous version and starts them.
  Tested with two temporary Windows services: a good update, a release that crashes on start, and one whose
  poller crashes.
- Running Setup over an existing install restarts the two services if they are running, so they load the new
  version.
- **Installations of 1.18.13 and older cannot update from the button.** Run the new Setup once on top of them.

## [1.18.13] — 2026-12-29

### Changed
- **The installer now carries only its own version.** It used to include every past release found on the build
  machine (61 of them for 1.18.12). On the same files, Setup went from 229 MB to 31 MB and the compile from 322 s
  to 25 s (the 1.18.11 compile took 1168 s).
- Installing over an existing copy leaves the version folders already there in place, so rolling back works as
  before. A fresh install now has only the current version.
- Compiling `TKCommsSentinel.iss` by hand now requires `/DMyAppVersion`; there is no default version any more.

## [1.18.12] — 2026-12-29

### Added
- **Full screen on the network map.** A new button shows the map over the whole screen, without the side menu and
  the page title. Esc or the same button returns. Opening a switch leaves full screen.

### Changed
- The map page now uses the whole height of the window, so the picture is larger without full screen too.

## [1.18.11] — 2026-12-28

### Added
- **Alert when a line between two switches goes down, and when it comes back**, by email and Telegram and in the
  alert log. It is sent after the next poll of the switch, usually within 7 minutes. A line of several cables reports
  how many of them are down. A switch that stops answering raises only its own alert, not one per line, and a port
  shut by an administrator is not reported. More than 3 lines in one check are sent as a single summary.
- Two new alert types in the settings, for email and Telegram separately. On upgrade they are ticked for whoever
  already receives the switch down and switch back alerts.

## [1.18.10] — 2026-12-27

### Fixed
- **A disconnected link is no longer drawn green.** When a cable between two switches went down, its line stayed
  green with 0% load for up to a day and then vanished. It is now a red dashed line marked as down, on the network
  map and in the topology. When only some of the cables of a bundle are down, the line is orange and dashed, with
  the count. A line with no current report is grey.
- The traffic figures in the map tooltip were read once when the page opened and were never refreshed.

### Added
- **Load button on the map**: writes on each line its current traffic and share of the line speed.

## [1.18.9] — 2026-12-27

### Fixed
- **Link colours now show the load of the link itself**, on the network map and the topology screen. Until now the
  colour came from the traffic of the whole switch at one end (all its ports, both directions) against its fastest
  port, and anything over 500 Mbps was orange, so a nearly idle link could show orange or red. Load is now the
  traffic on the ports of that link, in the busier direction, divided by their speed: orange over 60%, red over 80%.
  In the topology a switch takes the colour of its busiest link.
- The load legend of the topology screen showed its comparison signs reversed in Hebrew.

### Added
- **Line speeds on the map**, with a button next to the names button. Parallel cables show as one line (2×10G).
- **Highlight by room** for a switch shown as two points: only what connects to that point stays bright, and a ring
  marks switches that connect to that room only. Each point can be given a room name.
- Hovering a link shows its speed, traffic in each direction and load. Hovering one of the two points of a split
  switch highlights only the links of that point.

## [1.18.8] — 2026-12-25

### Added
- **A switch with several units can show as two points on the map**, for a stack or IRF split between two rooms.
  Each link goes to the point of the unit it is connected to, read from the port name.
- **Dashed lines through switches that are not on the map.** A placed switch with no direct link to another placed
  switch now shows how it reaches one, and the hover text names the switches on the way.
- **Search on the topology screen** by name or IP address. The found switch is selected and centred, and stays
  selected across the automatic refresh.
- **IP address on every switch in the topology graph.**

### Changed
- Switches on the map are dots. Name, IP address and traffic show on hover, which also highlights the switch's links.
  A button shows names under all dots.
- A selected switch and its links on the topology screen keep their status and load colours.

### Fixed
- Removing a switch from the map had no effect because the server rejected the request.

## [1.18.7] — 2026-12-25

### Added
- **Zoom and pan on the network map.** Mouse wheel and buttons zoom around the pointer, dragging the background moves
  the plan, and two buttons fit the whole plan or focus on the placed switches. The last view is remembered in the browser.
- **Keyboard moves in edit mode.** Arrow keys move the selected switch (Shift for bigger steps).

### Changed
- Switches are small tags with a status dot that keep their size at any zoom. The IP address shows from 200% zoom,
  traffic moved to the hover card, and link lines have a dark outline and a colour legend.
- A new switch is placed in the middle of the area on screen.

### Fixed
- Switch positions are now measured against the floor plan, not against the screen area, so they stay on the same
  spot when the window size changes. Switches placed before this version may need to be dragged once.
- The floor plan is now loaded with the signed-in user's permission instead of relying on the browser cache.

## [1.18.6] — 2026-12-25

### Added
- **The network map draws the links between switches.** When two switches are on the map and LLDP shows a link
  between them, a line joins them. Its colour and thickness follow the load, as on the topology screen. A link is
  drawn only when both ends are on the map.

## [1.18.5] — 2026-12-25

### Fixed
- **The network map repeated the floor plan.** After the image was uploaded, the map drew it at its natural size and
  tiled it across the area, so the plan appeared two or more times. The plan now fits the map area once.

## [1.18.4] — 2026-12-15

### Fixed
- **Deleting old port samples stalled the monitoring process.** Every 10 minutes the process deleted the samples older
  than 48 hours, 100 rows at a time. With a busy disk each batch took several seconds, and the process could do nothing
  else meanwhile. The batch size now adjusts to about 200 milliseconds per batch, and a run is skipped while the
  previous one is still going.

## [1.18.3] — 2026-12-14

### Fixed
- **The monitoring process froze for minutes at night.** The IP address sync and the device name refresh each read the
  whole MAC table (about a million rows) on the main thread. While that read waited for the disk, the process could do
  nothing else, so its heartbeat stopped and the watchdog restarted it. Both reads now run in a separate thread, so the
  heartbeat, the fast ping and the device polling keep running. A read that takes more than 3 seconds is logged with
  its duration.

## [1.18.2] — 2026-12-13

### Fixed
- **The port window lost devices that moved to another port.** Each device has one row, and its port changed on every
  move, so a device that moved disappeared from the old port's list. A move now keeps the last time the device was seen
  on the old port. The port window lists those devices for 21 days, with the date and time of the last sighting.
  History starts with this release, so earlier moves are not known.
- **Device names could be stale.** The name refresh walked the addresses in IP order, so some addresses kept a name
  for months. The refresh now takes the active addresses oldest first, 150 per 5-minute run, and it resolves an
  address again as soon as its MAC changes. A name is not shown for a MAC other than the one it was resolved with.
- **The device search results stayed open over the table.** The list is now limited in height and scrolls. It closes
  on a click outside the box, on Escape, or on the ✕ button in its header.

### Changed
- The port window lists up to 50 devices (it used to list 30).

## [1.18.1] — 2026-12-08

### Fixed
- **The neighbors screen flagged links that had no VLAN data.** When one port had no VLAN data at all, every VLAN of
  the other side was shown as missing, and the link counted as a mismatch. A link is now compared only when both
  ports have VLAN data; otherwise it shows "no comparison". On a copy of the live data, the flagged links went from
  40 to 17.

## [1.18.0] — 2026-12-08

### Added
- **Neighbors screen** (menu: Neighbors). Each link between two monitored switches, found from LLDP, is shown with
  the port on each side and the VLANs that cross the link. A VLAN that appears on one side only is shown in orange,
  so a VLAN missing from one switch can be found without logging in to each switch. Searching for a VLAN number
  lists the links that carry it. Links not seen for 24 hours are hidden. A link is compared only when both switches
  have VLAN data; until then it shows "no comparison".
- **VLANs per port** (`port_vlans`). Every second poll of a switch, the poller reads which VLANs each port carries
  (Q-BRIDGE MIB: egress and untagged sets) and stores them. Rows not seen in the latest read are removed.

## [1.17.1] — 2026-12-08

### Fixed
- **A new subnet showed live addresses as free until someone pressed Scan now.** Before the first scan the map
  knows only addresses from the switches' ARP data, and some hosts never appear there (11 in the first real /24,
  one of them the address the screen offered as "first free"). A subnet is now scanned right after it is saved, and
  while a subnet has never been scanned the screen shows a warning and does not offer a "first free" address.
- The address details panel did not load the switch and port when an address changed from free to in use after a
  scan while it was selected.

## [1.17.0] — 2026-12-08

### Added
- **IP addresses screen** (menu: IP addresses), to replace a separate IPAM tool. An admin defines subnets
  (from /22 to /30, no overlaps) with a name, VLAN and description. Each subnet is shown as a color map of its
  addresses: free (never seen), in use (seen in the last 7 days), was in use (seen before that), and monitored
  devices. Clicking an address shows its MAC, hostname, first and last seen, the source (switch ARP table or ping
  scan), and the switch and port where it was seen. The first free address is shown with one-click copy.
- **Address history that is kept for good** (`ip_history`). Every 10 minutes the poller copies each IP from the
  switches' ARP data (`mac_entries`, which only keeps 30 days) with its first and last time seen and last MAC, so an
  address that looks free can still show that it was used months ago. On the first run it is filled from the
  30 days already collected.
- **Ping scan** of a subnet: daily at 10:30 for subnets marked for it (on by default), and on demand with
  **Scan now** (admins). 32 pings in parallel, so a /24 takes a few seconds. Addresses that answer are recorded in
  the history; hostnames are looked up for them like for ARP addresses.
- Subnet add, change, delete and scan are written to the Audit log.

## [1.16.1] — 2026-12-08

### Fixed
- **The watchdog closed a poller that had just woken up.** On 2026-12-07 at 03:07 and on 2026-12-08 at 10:11 the
  watchdog closed the poller after its heartbeat was 6-9 minutes old. In both cases the hardening project's detection
  engine, a separate process, stopped in the same minutes, so most likely the whole server (a VMware VM) froze rather
  than the poller. On 2026-12-08 the poller woke up and wrote a log line at 10:11:30, and the watchdog, waking up at
  the same moment, closed it at 10:11:31. Before closing a running poller the watchdog now waits up to 45 seconds for
  a fresh heartbeat (FastPing writes one every 20 seconds); if one comes, the poller keeps running and no "stopped"
  alert is sent.
- **The nightly MAC cleanup stopped the poller for about 2.5 minutes.** At 00:41 one `DELETE` scanned the whole
  `mac_entries` table (about 1M rows, no index on `last_seen`). It now walks the table by primary key, 2,000 rows at
  a time, and yields between chunks. On a copy of the database: 5,878 old rows deleted in 6 seconds, with no single
  block longer than about 1 second. No new index was added, because it would cost an extra write for each of the
  thousands of MAC rows updated in every MAC round.

### Added
- **A log line every time the poller stops for 15 seconds or more,** with how long it stopped, how much CPU it used,
  and the likely reason: busy computing, waiting (disk, locked database, or the whole server stopped), or a jump of
  the system clock, which points to a frozen VM (`[LoopWatch]` in `poller.log`).
- **A log line for every database statement that takes 3 seconds or more,** with the start of its SQL
  (`[DB] פקודה איטית`), in the poller and in the web process. Together these show next time whether a freeze came
  from the server or from the code.

## [1.16.0] — 2026-11-18

### Added
- **Reset for recurring alerts.** The "Needs review: recurring alerts" panel at the top of the Alerts screen now has
  a **Reset** button on each row and a **Reset all** button (admins only, with a confirmation). After a reset the
  panel counts only alerts raised from that moment on, so the row comes back only if the same device or port raises
  alerts again on 3 different days. No alert is deleted: the events stay in the log, and the reset time is kept in
  a new `alert_recurring_resets` table. Every reset is written to the Audit log.

## [1.15.8] — 2026-11-15

### Fixed
- **The poller choked on its own database writes, stopped writing its heartbeat, and the watchdog closed it.** On
  2026-11-15 the watchdog closed the poller at 02:50 and again at 03:05, the second time during the first round after
  the restart. The process was not frozen: its event loop was blocked by synchronous SQLite work. Every switch sees
  almost every MAC address on the network (about 1M rows in `mac_entries`), and each MAC poll wrote 3,500-4,800 rows
  one commit at a time, up to about 8 seconds per switch on a copy of the database, longer on the busy server disk. While the
  loop was blocked, node-cron silently dropped the fast ping rounds, so no heartbeat was written and short outages were
  not seen. The first round after every start MAC-polled all devices together. Now:
  - MAC and ARP rows are written in chunks of 100 per transaction, and the process yields between chunks. Port rows,
    port changes and port samples of one device are written in one transaction.
  - On the first round after a start only about a fifth of the devices read their MAC table, spread by device id.
  - Old rows are no longer deleted in every poll of every device (a full scan of the table each time). Port samples
    are deleted every 10 minutes in small chunks, using a new index on `port_samples(ts)`; port changes and MAC
    entries once a day at 00:41.
  - A fast ping round that was missed because the process was busy now runs as soon as it is free.
  - The SQLite page cache is 32MB instead of 2MB.

  The first start after the update builds the new index, which can take from a few seconds to about half a minute.

## [1.15.7] — 2026-11-12

### Fixed
- **A frozen poller was left running, so monitoring stayed down until someone closed it by hand.** On 2026-11-12 the
  poller process froze (alive, no activity). The watchdog looks for it with a PowerShell process query, which took more
  than 60 seconds when it ran as SYSTEM. The watchdog read the timeout as "no poller process", did not close the frozen
  one, and the scheduled task could not start a new copy while it was still running. Now the poller saves its process id
  next to its heartbeat, and when the query fails the watchdog checks that id with `tasklist`: a `node.exe` running as
  SYSTEM is closed so the task restarts it. The site process (which runs as the application pool) is never touched. A
  failed query is now written to `watchdog.log` with the reason and how long it took.

## [1.15.6] — 2026-11-10

### Fixed
- **Telegram messages were lost when Telegram could not be reached for a moment.** After a failed send the poller
  paused Telegram for 5 minutes and dropped every message in that time. On 2026-11-10 two switches went down and came
  back: the "back up" message of both and the reboot of one were never delivered. Messages that cannot be sent now
  wait in a queue (`telegram_outbox`) and are sent every minute, in order, once Telegram answers again, marked
  "sent late" with the time of the event. A message still unsent after 12 hours is dropped.
- **The recovery and reboot messages were unclear.** The "back up" message now gives the time the switch came back,
  and when the switch also rebooted, says so in the same message. The fast ping reads the switch's uptime the moment
  it answers again, so in most cases the reboot is known by then. A reboot found only later says it happened during
  the outage and when the switch came back; a reboot with no outage says so and that the switch is running. Reboot
  messages now follow the "back up" choice (`device_up`) for Telegram and email, instead of the "down" choice.

## [1.15.5] — 2026-11-05

### Fixed
- **`tools/harden-server.ps1` took write access away from the switch photos folder.** The list of folders the application
  pool may write to was missing `backend\switch-images`, so after hardening, uploading or deleting a photo in the Layout
  tab would fail while the site itself still looked healthy. The folder is now on the list.

## [1.15.4] — 2026-11-04

### Fixed
- **`tools/harden-server.ps1` could leave the server half-changed and lock files away from administrators.** On the
  first live run it stopped in the middle of the file-permission step. Files the application pool had created (the
  database `-wal`/`-shm` and the iisnode logs) were left reachable only by the pool, so SYSTEM (which runs the
  poller) and administrators could no longer open them, and `-Restore` stopped at the first such file. The script now:
  - gives SYSTEM and Administrators their own entries before it cuts inheritance, so they never lose access;
  - checks afterwards that every item in the site folder can still be opened, and treats anything else as a failure;
  - puts the saved permissions back by itself on any failure (before, it only printed the restore command);
  - restores every target even when some items fail, checks the result instead of trusting icacls (whose `/restore`
    exits 0 when it skips a file), and writes `restore-as-system.cmd` into the backup folder with the commands to
    finish the job as SYSTEM (on servers where no administrator can take ownership of a file);
  - writes the IIS anonymous identity into `applicationHost.config` for the site, because IIS locks that section for
    the site's own `web.config`. If it still cannot be set, or with `-NoIisChanges`, IUSR keeps read-only access
    instead of losing it;
  - no longer aborts on the first icacls warning (PowerShell 5.1 turned icacls error output into a fatal error).

## [1.15.3] — 2026-10-23

### Added
- **Search by port description and port name.** The global search box (top of the menu) now also finds ports by
  their description (`if_alias`, for example "ESX-DR") and by their port name or switch description. Results show the
  port, its switch and IP; clicking one opens the switch page with the port highlighted. Ports whose description
  matches come first, and at most 10 port results are shown.

## [1.15.2] — 2026-10-22

### Fixed
- **False "monitoring stopped" alert right after a server restart.** The watchdog ran as soon as the server came
  up, read the heartbeat from before the restart, and killed the poller that had just started (about 15 seconds
  after it started), then sent "monitoring stopped". The watchdog now waits 10 minutes after a server boot, reads
  the heartbeat again before acting, and never stops a poller that is younger than 5 minutes.
- The "monitoring stopped" message is now sent only when the poller is really missing or stuck.

## [1.15.1] — 2026-10-22

### Fixed
- **The outage history showed nothing for the night of 21–22/10.** It listed only outages caught while monitoring
  was running, so switch reboots and the hours when monitoring itself was down did not appear at all. It now also
  shows reboots (switches that rebooted within 5 minutes of each other are one row, "N switches rebooted") and
  the periods when monitoring was not running ("Monitoring not running", recorded each time the poller starts
  after a gap).
- **The version number was hard to find.** It sat at the very bottom of the menu and was cut off on lower screens;
  it is now shown next to the logo.

## [1.15.0] — 2026-10-22

Incident, 21–22/10: the server's C: drive filled up (54GB of temporary OCR images left in C:WindowsTemp
by another application). The poller died without an error at 19:10, and every restart failed instantly
for the next 11.5 hours. 26 switches rebooted together at 01:52 and nothing was reported; the screens kept
showing the last values, green, as if they were current (for example 49 days of uptime on a switch that had
been up for 5 hours). In the morning a poller that hung while holding a database lock also stopped the web
site from starting (HTTP 500.1002). This release makes the system report on itself.

### Added
- **"Monitoring is not running" banner and alert.** The poller writes a heartbeat every 20 seconds. When it is
  older than 3 minutes, every screen shows a red banner (the data on screen is not current and no alerts are
  sent); after 5 minutes a Telegram message and an e-mail go out, and another one when monitoring resumes.
  When the poller starts after a gap it reports how long monitoring was down. These system alerts are sent
  whatever alert types were chosen (e-mail still respects quiet hours).
- **External watchdog** (`backend/poller-watchdog.js`, scheduled task "NetMonitor Watchdog" every 5 minutes,
  registered once with `tools/register-poller-watchdog.ps1` as Administrator). It does not depend on the
  poller or the web site: it alerts when the heartbeat is old, closes a poller that is running but stuck so the
  poller task can start a new one, and warns about low disk space.
- **Low disk space alert** (under 10GB or 5% free on the database drive), repeated every 6 hours while low, and
  an orange banner on every screen.
- **Switch reboot alert.** A reboot (uptime reset) is now reported by Telegram and e-mail on the same channel as
  DOWN alerts and logged in the alert log, also when the outage itself was missed.
- **"Not checked since" marker** next to a device whose SNMP data is older than 3 poll intervals (at least
  15 minutes), in the device list and on the device page.
- Timestamps on every line of the poller log.

### Fixed
- **Reboots missed after a long monitoring gap.** A reboot was detected only when the new uptime was lower
  than the last reading; after a long gap a rebooted switch could report more than that (last reading 2 hours,
  monitoring down 10 hours, reboot 5 hours ago). The new uptime is now compared with the expected uptime
  (last reading plus the time that passed since it was taken).
- **Web site did not start while the database was locked** (500.1002). Start-up now retries for about 20 seconds;
  the poller retries for up to 2 minutes.
- **The database log file (WAL) never shrank** (1.1GB). It is now limited and checkpointed every hour, so the first
  open after a crash no longer has to scan a huge file.

## [1.14.0] — 2026-10-21

### Added
- **Help page in the menu ("עזרה").** A short user guide inside the system, for every signed-in user
  (viewers included): what the system does, how to sign in, what each screen in the menu is for, common
  tasks step by step, common problems and what to do, and safety rules. The page has a table of contents
  and shows the guide file `backend/help/guide.md` as is, so the guide is updated together with every
  change in how the system is operated. It also opens when the license or trial has ended, since it
  explains how to activate a license.

## [1.13.2] — 2026-10-18

### Fixed
- **A single SNMP timeout still sent a "device DOWN" alert**, followed seconds later by "back up" from the
  fast ping (CR_137, 17/10 06:43). The polling round alerted on every failed device, including those that
  had failed only once, although the design is to alert after 3 failures in a row: the poller log shows 117
  single SNMP failures and only 10 that reached three in a row. A DOWN alert from the SNMP poll now needs 3
  failures in a row, and it is not sent at all when the device still answers the fast ping (the device is
  on the network, only its SNMP agent is not answering). Devices that answer ping are still covered within
  about 40 seconds by the fast ping.

## [1.13.1] — 2026-10-17

### Fixed
- **False "device DOWN" alerts, each followed seconds later by "back up".** The fast ping (every 20 seconds)
  sent a single ping with a 0.8-second timeout and declared a device down after two misses in a row. A
  10-minute measurement showed that the Aruba 2930M switches drop pings in short bursts (about 1%) and
  sometimes answer only after 1–2 seconds; every outage recorded since 14/10 (38 of 39) lasted exactly the
  ~40-second minimum, the signature of lost pings rather than real outages. Each check now waits up to
  2 seconds and tries up to 3 times, a reply counts only if it really came from the device, and before an
  outage is declared the switch is asked over SNMP: if it answers, no outage is declared and no alert is sent.
  A real outage is still caught in about 40 seconds.
- **An outage could stay open forever, with no "back up" message.** The SNMP poll reads the device list at
  the start of its round, which can take several minutes; when the fast ping marked a switch down in the
  meantime, the poll then set it back to up from its stale copy without closing the outage or the alert
  (10.221.0.90 on 17/10). The poll now reads the current status, and an outage or DOWN alert left open on a
  device that is up is closed automatically at its first successful poll.

## [1.13.0] — 2026-10-16

### Added
- **Port changes now record cable connect/disconnect.** The port-changes log (and the port-changes table
  on a device page) kept only speed, admin status, VLAN and description changes, so unplugging a cable
  left no trace at all. A port going from connected to disconnected or back is now logged as
  "Link up/down", shown as Connected (green) / Disconnected (red), and can be filtered. It is recorded at
  the regular poll (every 5 minutes); for second-by-second watching use the Port Watchdog.

### Fixed
- **Switches shown only by IP address.** Almost every device has no manual name, only the name the switch
  reports itself (sysName), but the Port Watchdog, dashboard lists, map, alert settings, search results and
  the alert e-mails/Telegram messages fell back straight to the IP. They now show the switch name, and the
  Watchdog list is sorted by name and can be searched by it.
- **Port Watchdog could silently miss a change.** When reading a switch failed even once (a large stack can
  take 3–4 seconds to answer), the watchdog discarded what it knew about that switch's ports, so a cable
  pulled during that moment was never reported. A failed read now keeps the previous state, the switch is
  marked with ⚠️ and a "cannot read" note appears until reads succeed again.

## [1.12.2] — 2026-10-16

### Fixed
- **Addresses shown scrambled in the Hebrew interface.** In the search results a MAC address could appear
  with its parts reordered (for example `aa:bb:01:10:65:30` instead of `10:65:30:aa:bb:01`) and host names
  were broken across lines; the CSV-import example and its input box showed the IP at the end of the line.
  MAC addresses, IPs and host names are now always shown left to right, each kept on one line.
- **Outage start time was ~20 seconds late** when the fast ping caught it: it was the moment the outage was
  confirmed (second missed ping). It is now the first missed ping, as the outage history says.
- The outage-history note on the Dashboard now explains that the fast ping (every 20 seconds, two missed
  pings) records outages, not only 3 failed SNMP polls.

### Security
- **Removed real network data from the product.** A sample device list with live addresses and an SNMP
  community string, and the same community string in the CSV-import example, were part of the source and
  the installer. They are gone, and every example in the interface (base URL, scan range, CSV, diagnostic
  tools) now uses generic addresses.

## [1.12.1] — 2026-10-16

### Fixed
- **Release process: the web server could be left stopped after an update.** Deploying 1.12.0 restarted
  the IIS application pool with a fixed 2-second pause; the pool was still stopping, the start was
  refused, and the site answered "503 Service Unavailable" for several minutes while the deploy reported
  success (the poller and the alerts kept running). The deploy now waits until the pool has stopped,
  retries the start, and checks that the live site answers with the new version before anything is
  published. The application itself is unchanged in this release.

## [1.12.0] — 2026-10-16

### Removed
- **The "Open in IMC" link** (added in 1.9.0) is gone from the Alerts page (busy-port alerts and the
  recurring-alerts panel) and from the port-details panel in the Switch Layout tab, together with its
  fixed IMC address. Nothing else changes: the system never read or stored IMC data.

## [1.11.2] — 2026-10-16

### Fixed
- **Settings changes could be lost without anyone noticing.** The "Save settings" button sat at the very
  bottom of a long Admin page, so a ticked box (for example "Send alerts to Telegram") was easy to leave
  unsaved, and the alerts silently stayed off. The save button now stays pinned to the bottom of the
  screen, shows "You have unsaved changes" with an amber line as soon as something changes, and asks
  before leaving the page (another menu item, refresh or closing the tab) while changes are unsaved.

## [1.11.1] — 2026-10-14

### Fixed
- **The Telegram test said "sent" even when Telegram alerts were switched off.** The test message goes
  out regardless of the "Send alerts to Telegram" switch, so a successful test looked like everything was
  set up while real alerts were never sent. When the switch is off, the test now still sends the message
  but shows a red warning that real alerts will not be sent until the box is ticked and saved.

## [1.11.0] — 2026-10-14

### Added
- **Choose which alerts are sent by email.** Admin > Settings > Email has a new "Which alerts are sent by
  email" list with the same alert types as Telegram: device down, device back up, path outage and
  recovery, total traffic load, CPU, memory, and single-port load. Until now every alert went to email,
  including every busy port; now you can, for example, keep email for outages only. Anything not ticked
  is still recorded in the alerts log. Email and Telegram are chosen independently. Installations that
  never change it keep exactly what email received before (device down, traffic, CPU, memory, port load).
- Email can now also be sent for **device back up** and for **path outage and its recovery** (before
  this release those went to Telegram only). They are off by default and can be ticked in the list.

### Changed
- Quiet hours now apply to every alert email, not only to device-down emails. Telegram is still not
  subject to quiet hours.

## [1.10.0] — 2026-10-14

### Fixed
- **Short outages (under ~5 minutes) could go completely undetected.** The SNMP poller only checks each
  device every `poll_interval_sec` (5 minutes by default), so an outage that starts and ends between two
  polls was invisible — not just un-alerted, but never recorded anywhere. This is what happened on
  2026-10-14: a switch dropped for about a minute and came back before the next scheduled poll, so no
  alert, no outage-history row, nothing. A new, independent fast-ping check now pings every device every
  20 seconds; after 2 consecutive missed pings (about 40 seconds) it marks the device down and fires the
  same alert pipeline (email, Telegram, outage history) used by the full SNMP poller, and the normal
  5-minute poller still runs unchanged for metrics and recovery confirmation. A device that never answers
  ping at all (for example a firewall with ICMP blocked by policy) is never flagged down by this check —
  only a device that has answered ping at least once can be.

## [1.9.0] — 2026-10-09

### Added
- **"Open in IMC" link for busy ports.** A port-bandwidth alert (in the Alerts page's events list and in
  the recurring-alerts panel) and the port-details panel in the Switch Layout tab now have an "Open in
  IMC" link. It opens the organization's HPE IMC (NTA / traffic analysis) in a new tab, so a port that
  triggered an alert can be checked for "who is generating the load" without leaving the switch's own
  sFlow collector. The link only opens IMC's traffic-analysis screen — it does not change, read, or
  collect any data from IMC itself. *(Removed in 1.12.0.)*

## [1.8.0] — 2026-10-08

### Added
- **Switch Layout tab.** Every switch device page now has a "Switch Layout" tab next to the overview:
  the front panel of the switch with every port coloured, one panel per member of a stack (up to 10),
  and below each one the rear panel with the power supplies and fans and their state. Read-only.
  - Colour modes you can switch between: **Status** (up / no link / admin down), **Speed**, **VLAN**,
    **Load** (traffic against the port speed) and **Errors**. Ports that connect to another switch
    (an LLDP neighbour, or many MAC addresses) have a blue ring.
  - Click a port to see its state, speed, VLAN with the name you gave it, description, traffic, errors,
    the LLDP neighbour, and the devices seen on it: MAC, IP, device name and the **Inventory class**
    (the same classification as the Inventory page). A button opens the existing full port history.
  - Front photos for the Aruba 6300M, 8360, 2930M (24 and 48 ports), 2930F and HPE 5130 (24 and 48
    ports); other models, and the HP 10508 chassis (its line cards are drawn per slot), get a clean
    drawing from the real port list. The vendor photos are not part of the installer or the repository
    (they are the vendors' pictures): they are kept in the server's `switch-images` folder, and an
    administrator can add, replace or remove one from the tab itself (PNG or JPG, up to 4MB, the front
    of the same model family).
  - Rear panel: Aruba CX shows each power supply and fan from the switch's own tables (with watts and
    RPM), HPE Comware shows PSU and FAN per stack member, and the 10508 shows its six power supplies per
    chassis. Aruba 2930 reports only that a power supply is installed, not its health, and the panel says so.

### Fixed
- **HPE 5130 / Comware power supplies were read wrongly.** The old logic listed temperature sensors as
  power supplies and showed an empty second power-supply slot as "failed" on most 5130 switches. The
  PSUs and fans are now read by name and per stack member; an empty slot is shown as empty.
- **Aruba CX power supplies always looked healthy.** They are now read from the switch's own power
  supply table, so a real fault shows: the sweep of this installation found two power supplies with an
  output fault and one missing.

## [1.7.0] — 2026-10-08

### Added
- **Session length per user.** Admin > Users has a new "Session length" column with a choice per user:
  8 hours (the default, as before), 24 hours, 7 days, 30 days, or 1 year. A user who keeps the dashboard
  open on a control-room screen can now stay signed in instead of being logged out after 8 hours. The
  choice applies from that user's next sign-in; signed-in sessions are not cut off or extended, and
  changing it is written to the audit log. A longer session is a bigger risk if the computer is stolen,
  so set it only for the accounts that need it. Logging out, a password or role change and a 2FA reset
  still end the session at once, whatever its length.

### Fixed
- **The sidebar showed a simplified redrawing of the logo instead of the real logo.** It now uses the
  real logo image (as the sign-in page does), with the corners of its dark background softened so it
  does not show as a square on the light theme.

## [1.6.1] — 2026-09-28

### Fixed
- **The Telegram test buttons ("Send test message" and "Find Chat ID") ran on the settings saved in the
  server, not on what was typed on the screen.** With a token typed but not yet saved, the test failed
  with a bare "Error running test". The buttons now save the settings on the screen first and then run.
- **The reason for a failed test never reached the screen.** IIS replaces the body of a 400 reply with
  "Bad Request", so "no token" or "no Chat ID" showed as a generic error. These answers now come back as
  200 with the message, like the other results of the test.

## [1.6.0] — 2026-09-28

Alerts to Telegram, and temperature colours that follow the switch's own limits.

### Added
- **Telegram alerts, next to email.** Admin > Settings has a new "Telegram alerts" section: the Bot Token
  of your own bot, the Chat ID (a person, a group or a channel; several allowed), a "Find Chat ID" button
  that lists the chats that wrote to the bot, and a "Send test message" button. Email keeps receiving
  everything exactly as before; Telegram receives only the kinds you tick: device down, device back up,
  path outage (and its recovery), total traffic load on a device, high CPU, high memory, and a single
  overloaded port. **A port alert goes to Telegram only if the overload lasts for the delay you set
  (15 minutes by default, 0 = immediately)**, so a port that fills up for a moment and clears never
  reaches your phone; email still gets it. There is now a "device back up" message, in Telegram only (email
  never had one), and it is sent only for a device whose down alert was actually raised. Quiet hours do not
  apply to Telegram. The token is stored encrypted and is never sent back to the browser.
  The server must be able to reach api.telegram.org on port 443.

### Fixed
- **Temperature was coloured orange or red by fixed numbers (orange above 45, red above 60), whatever the
  switch.** A chip inside a line card of the HP 10508 reads 54 while the switch's own warning limit is 88,
  so healthy switches looked hot. HPE Comware switches report the warning and critical limits of each
  sensor over SNMP; they are now read (only sensors that have limits are used), stored, and used for the
  colour on the Devices page, the device page and the Hottest widget. Switches that report no limits keep
  45 and 60. The "Hot" filter on the Devices page now means above the switch's warning limit.

## [1.5.0] — 2026-09-26

Three new windows on the Dashboard, and temperature readings for most of the switches that had none.

### Added
- **Outage history.** A Dashboard widget that lists every time a switch went down: which switch, when it
  went down, when it came back (or "still down") and for how long. The range is 24 hours, 7 days or
  30 days. An outage is recorded after 3 consecutive failed polls, like the alert, but its start time is
  the first failed poll. When every device fails in the same round (a routing or firewall problem, not
  the switches) it is shown as one marked "path outage" event instead of dozens of rows. History is kept
  for 180 days and **starts at this release**: the old alert events cannot be used, because they are
  closed by hand or automatically and their durations are not real outage times.
- **Uptime log for every device.** A wide Dashboard widget with one row per device: how long it has been
  running, when it booted, availability for 7 and 30 days, and the number of outages and reboots in the
  last 30 days. Every column sorts, and there is a search box. Clicking a row opens that device's log of
  reboots and outages. A reboot is detected when the device's uptime goes down between two polls.
  Availability is measured from the day this release was installed, and path outages are not counted
  against a device.
- **Hottest switches.** A Dashboard widget with the 10 hottest switches by their hottest sensor, coloured
  by the thresholds the device page already uses (orange above 45, red above 60), with the number of
  devices that still have no temperature reading (hover to see which).

### Fixed
- **Temperature was missing for most Aruba CX and HPE 5130 switches.** Aruba CX (6300M, 8360) reports
  the temperature in thousandths of a degree, and the code threw the reading away as "above 200".
  The scale and precision of the sensor are now applied, and on the 8360, which has no such sensor, the
  inlet-air sensor of the vendor MIB is used. On HPE Comware the code read a column that is empty on
  many 5130 models (and on the 10500 series holds values of 4 to 8 degrees, which are not temperatures);
  it now reads the documented temperature column. Together, 91 of the 99 monitored devices now report
  a temperature (it was 37); all 33 of the 5130 switches and all 25 Aruba CX switches are covered. **The five 5130 switches that
  did report a temperature will show a slightly different number** (for example 27 instead of 23),
  because they now come from the right column.
  The temperature list of a device is now sorted from the hottest sensor down, so the Devices page column
  and the new widget both show the maximum.
- The HP 10508 core switch was not recognised as a Comware switch, so it had no hardware
  status at all. The vendor is now detected from its description.
- **Dialogs opened in English were laid out right to left.** The dialog frame is now always in the
  direction of the page.

### Not fixed
- The 6 Aruba 2930F switches (WC.16 firmware) report a temperature sensor whose value is always 0, so
  they still have no temperature. This is what the switch itself reports over SNMP.

## [1.4.4] — 2026-09-20

Security hardening, second part: sign-in, sessions, the audit trail and the dependencies (the first
part, 1.4.3, closed the exposed source code, the SNMP secrets and the update installer).

### Fixed
- **A login was valid for 8 hours whatever happened to the account.** The server trusted the token
  alone, so a deleted user, an administrator who was demoted, a changed password or a reset 2FA kept
  working until the token expired, and the role came from the token rather than the database. Every
  request now checks that the user still exists and reads the role from the database. Tokens are
  revoked when the password or the role changes, when 2FA is reset or replaced, and when the user is
  deleted. **Logout now really logs out**: it revokes that token on the server (a second session of the
  same user, for example a screen in the control room, keeps working). Sessions that are already open
  when this version is installed are not cut off.
- **Brute-force protection could be reset by the attacker, and it did not know who was calling.**
  Every attempt was counted and a successful login cleared the counter, so anyone holding one valid
  account could wipe the count between guesses at another one; and behind IIS every client looked like
  the same address, so the limit was shared by everybody and the audit log had no address at all. Now
  only failures are counted, per user name and per address (10 wrong passwords in 15 minutes), 2FA codes
  have their own limit (5 wrong codes per user, 20 per address), a successful login clears only that
  user's counter, and a 2FA code that was already used is refused for 90 seconds. The real client
  address is taken from IIS (`enableXFF`, set in 1.4.3) and is written to the audit log for logins,
  failed logins, lockouts, logouts and every administrator action. Rows written before this version
  have no address.
- **Anyone with a valid session could replace an account's 2FA without knowing the current code.**
  `setup-2fa` overwrote the stored secret straight away. A user who already has 2FA must now enter the
  current code to start a replacement, the new secret waits in a separate field until its first code is
  confirmed, and confirming it signs out every other session of that account.
- **Active Directory group membership was matched by "contains".** A member of a group named
  `NetMonitor_Admins_Old`, or of any group with the configured name inside its own, became an
  administrator. The group name must now equal the group's name exactly (or its full DN). **After
  updating, check that the group names in Admin > Settings are the exact AD group names**; an account
  whose group does not match is refused with a message that names the groups it needs.
- **The sign-in reply revealed which accounts exist.** A wrong password and an unknown name took
  different times and, on a system without Active Directory, gave different messages. Both now answer
  and take alike, and the "authentication service unavailable" reply no longer carries server names or
  distinguished names (they are in the audit log for administrators).
- **Weak passwords were accepted everywhere.** The installer took 4 characters, and the Users page any
  length. Local passwords now need at least 12 characters (a mix of lower case, upper case, digits and
  symbols unless they are 16 or longer), at most 72 bytes, and cannot be a common password or contain
  the user name. The installer, `seed-admin.js`, `set-local-password.js` and the Users page all enforce
  the same rule. User names are limited to English letters, digits and `. _ @ -`, and the role must be
  `admin` or `viewer`.
- **User management had no safety rails.** An administrator could delete their own account, demote
  themselves, or create `Admin` next to `admin`; ids and roles were not checked at all. The server now
  refuses those, and the Users page shows the reason instead of doing nothing.
- **The mail server's TLS certificate was never verified**, so the SMTP password and every alert could
  be read by anyone on the path. There is a new setting, **Mail server TLS certificate check**:
  *Automatic* (the default) verifies the certificate whenever a user name and password are configured,
  *Always* and *Do not verify* (for an internal server with a self-signed certificate). A server
  that needs no user name (the usual internal relay) behaves exactly as before.
- **The Uptime report has never worked.** It asked the database for a column that does not exist
  (`opened_at`), so the report and any schedule based on it failed with a server error. It now reports
  the real downtime.
- **Report requests were not validated.** The number of days and the port count go straight into the
  calculation, and a schedule accepted any text as a name, recipient list or parameter. Values are now
  checked (days 1-365, ports 1-1,000), recipients must be up to ten valid addresses, and a schedule that
  does not exist answers 404.
- **Dependencies.** Backend: `nodemailer` 6.10.1 to 10.0.10 (twelve advisories, the worst rated high:
  address parsing, header and SMTP command injection), `multer` 1.4 to 2.4 (the 1.x line is deprecated because of
  vulnerabilities fixed in 2.x), `express` and its `qs` / `body-parser`, and `uuid` inside `node-cron`.
  `npm audit` reports nothing left. Frontend: `react-router-dom` 6 to 7.18 (open redirect), `nanoid` and
  `postcss`. The only advisories that remain are the `vite` / `esbuild` development server, which is not
  part of what is installed.
- Two small display bugs: the "Audit log purged" entry was shown in English in the Hebrew interface,
  and the Users page drew a stray "0" beside the Delete button of every user without 2FA.

### Added
- **The audit log now records the state-changing actions that were missing**, each with the user and the
  client address: creating, changing and deleting users, resetting 2FA, adding, changing and deleting
  devices, saving, disabling and deleting alert thresholds (global, device and port), report schedules,
  the floor map image, license activation, temporary sign-in blocks, rejected 2FA codes and logouts.
  Device changes list the names of the fields that changed and never their values, so SNMP secrets do
  not reach the log. Saving the settings lists only the fields that really changed.

### Notes
- Not changed on purpose: the SNMP credentials and the 2FA secrets are still stored as they were.
  Encrypting them needs two releases (one that can read both forms, then one that writes the new form)
  so that going back to an older version never leaves the system unable to poll or to sign anyone in.

## [1.4.3] — 2026-09-20

Security hardening, from an OWASP Top 10 (2021) review of the code, the dependencies, the install
scripts and the live server. Authentication and session hardening follows in 1.4.4.

### Fixed
- **The server's source code could be downloaded by anyone, without logging in.** The site root is
  `backend\`, and IIS serves every existing file there that is not explicitly hidden, so
  `/routes/auth.js`, `/services/*.js`, `/middleware/auth.js`, `/lib/license.js`,
  `/poller-service.js`, `/package.json` and `/package-lock.json` all answered 200. They are now
  hidden in `web.config`, together with `.env.example`. The `Server` response header is removed and
  crashes no longer send a stack trace to the browser (`devErrorsEnabled=false`).
- **SNMP community strings and SNMPv3 credentials were returned to every logged-in user, viewers
  included** (device list, device details, and the CSV export). The API no longer returns them to
  anyone: it returns `has_community`, `has_v3_auth` and `has_v3_priv` flags instead, and the SNMPv3
  user name only to administrators. The edit form now shows the Community field empty ("leave empty to
  keep existing") and only sends a new value when one is typed, so saving a device no longer touches
  the stored community. The CSV export no longer has a community column (the import format is
  unchanged), and a community used for a scan is no longer written to the audit log.
- **The update installer took the package address and checksum from the request.** Anyone holding an
  administrator token could make the server download and run a package of their choosing. It now
  ignores the request body, reads the configured update feed itself, and installs only when the feed
  is signed by the vendor (Ed25519, the license key, with its own `tkcs-update-v1` message prefix so a
  license signature can never pass as an update), carries a sha256 the package must match, is served
  over HTTPS, is under 500 MB and downloads within ten minutes. Only one installation runs at a time,
  and every refusal is written to the audit log. `deploy-local.ps1` signs `latest.json`
  (`tools/keygen/sign-update.js`); an unsigned feed only blocks auto-update on installer-based systems.
- **The JWT secret written by the installer was guessable.** `write-env.ps1` built it with
  `Get-Random`, which has about 32 bits of real entropy, so it could be brute-forced from any one
  token. It now uses the operating system's cryptographic generator. Existing installations keep
  their secret until `tools/harden-server.ps1 -RotateJwtSecret` is run.
- **CSV files could carry Excel formulas.** Device names, port descriptions and notes come from the
  devices over SNMP, so a crafted port description could run a formula on whoever opened an exported
  report. Cells that start with `=`, `+`, `-` or `@` now get a leading quote (plain numbers are left
  alone). Applies to the device export and every report, including the scheduled e-mail reports.
- **A scan of a large range could take the server down.** The range was expanded to a list before the
  1,024-address limit was checked, so `10.0.0.0/8` tried to build 16 million entries. The size is now
  checked first, IP addresses and SNMP versions are validated, and CSV import rejects bad rows with a
  reason and stops at 5,000 lines.
- **Floor map upload.** The file type came only from the label the browser sent. The content must now
  match it (PNG, JPEG, GIF or SVG), and the image is served with a sandboxing policy so an SVG can
  never run a script, even if its address is opened directly.
- **The audit log could be read by every user and erased without a trace.** `GET /api/audit` and the
  Audit page are now for administrators only. Purging refuses anything under 7 days (a limit of `-1`
  used to mean "everything" too), and the purge itself is written to the log.

### Added
- **Security headers on every response:** Content-Security-Policy, HSTS, X-Content-Type-Options,
  X-Frame-Options, Referrer-Policy, Permissions-Policy and Cross-Origin-Opener-Policy; `X-Powered-By`
  is removed.
- **A failing route no longer stops the whole service.** An error inside an async route used to become
  an unhandled rejection that ended the process for every user; it now becomes a normal error reply.
  Unhandled errors are logged, request bodies are limited to 1 MB (10 MB for CSV import), and the
  server refuses to start without a `JWT_SECRET`.
- **`tools/harden-server.ps1`**, for the person who administers the server. Today `Users` and
  `IIS_IUSRS` can read the JWT secret, the database and the encryption key, and every IIS application
  on the machine can overwrite code that the poller runs as SYSTEM. The script saves the current
  permissions, applies least-privilege ones, checks that the site still answers and puts everything
  back by itself if it does not; `-Restore` undoes it later. Optional switches turn off TLS 1.0/1.1
  and rotate the JWT secret.
- `GET /api/health` returns only `status`, `version` and `timestamp`.

## [1.4.2] — 2026-09-20

### Added
- **Closing alerts.** Until now there was no way to close an open alert. In the Event Log an
  administrator can now tick the alerts to close and press **Close selected**. **Shift+click**
  selects a whole range of rows, the checkbox in the table header selects every open alert on
  the page, and **Close all open** closes them all. A confirmation is asked first, nothing is
  deleted (an alert is only marked as resolved), and each action is written to the audit log
  with the number of alerts closed. A new **Open only** filter lists just the open alerts.
- **Alerts now close themselves when the problem is over.** A traffic, CPU or memory alert,
  for a device or for a single port, is closed automatically when the value is back under its
  threshold, when its threshold was removed or disabled, or when the port is no longer up. It
  stays open for as long as the value stays above the threshold (also while no new e-mail is
  sent because of the one-hour pause) and when a poll returns no reading. Before this, none of
  these alerts had ever been closed: 2,004 of the 2,778 alerts on the live system were open.
  DOWN and path alerts keep closing the way they did.
- **Alerts of a deleted device close after 14 days.** They used to stay open for ever, because
  no device was left to recover. The database does not record when a device was deleted, so
  the first hourly check that finds such an alert stamps the time (`alert_events.orphaned_at`)
  and the alert is closed 14 days after that. It stays visible for two weeks first.
- **A "Needs review" panel for alerts that keep coming back.** A device or port that raised
  alerts on at least 3 different days in the last 7 is listed at the top of the Event Log, with
  the number of days and events and a link to the device (to the port, for a port alert).
  Closed alerts count as well, so automatic closing does not hide a repeating problem. If the
  behaviour turns out to be normal for that switch or port, raise its threshold in Threshold
  Settings or in the port window on the device page. The Dashboard's Open Alerts card shows how
  many need review.

### Fixed
- **The Dashboard's "Open Alerts" number counted only the 10 latest alerts**, so it could show
  0 while thousands were open. It now shows the real total (the Admin page already did).

## [1.4.1] — 2026-09-19

### Added
- **A duration for every alert threshold** — until now an alert was sent after two polls in a
  row above the threshold, a fixed ~5 minutes that could not be changed. Every threshold
  (global, per device, or per port) now has its own **"Must stay above the threshold for
  (minutes)"** value, set in the Add / Edit Threshold window (0 to 1,440). The default is 5,
  which is the previous behaviour, so every existing threshold acts exactly as it did. Use
  it, for example, for a switch that should only be reported after it has stayed at a high
  load for 10 minutes: give that switch its own row with 10. The time is measured on the
  clock between polls rather than counted in polls, so it holds for any polling interval.
  A dip below the threshold restarts the count, and so does a gap of more than two and a
  half polling intervals with no reading. Values are checked at every poll, so an alert
  arrives at the first poll after the time has passed; 0 alerts at the first poll above the
  threshold. The alert e-mail now states how long the value stayed above the threshold.
- **Edit button on the Threshold Settings table** — opens the same window pre-filled.
  Choosing a device and metric that already have a threshold now loads that threshold's
  values, so changing one no longer means re-adding it blind. The table also gained a
  **Duration** column and lists per-port thresholds as "device · port".

### Fixed
- **A threshold for a single port could not be saved.** In a port's detail window, "Alert
  threshold for this port" failed silently on Save (the server rejected it with `ON CONFLICT
  clause does not match any PRIMARY KEY or UNIQUE constraint`), so no per-port threshold had
  ever been stored. Per-port thresholds now live in a new table, `alert_port_thresholds`:
  the old table carries a table-level `UNIQUE(device_id, metric)` that would also have
  blocked a port threshold next to a device one, and a second port on the same device, and
  SQLite cannot drop it without rebuilding the table. The old table is left as it was apart
  from the new `duration_min` column, so nothing is rewritten and a downgrade stays safe.
  Save now shows the server's error instead of failing silently, Reset refreshes the shown
  "Current" value at once (it used to keep showing the removed override), and a port
  threshold's duration is optional: left empty it inherits the device or global one.
- A port threshold now also takes effect on a device that has no bandwidth threshold of its
  own and no global one.

### Changed
- The Add Threshold window now lists only the four metrics the alert engine evaluates:
  Total Inbound Traffic, Total Outbound Traffic, CPU and Memory. "Inbound Traffic",
  "Outbound Traffic", "Status (DOWN)" and "Path Down" were offered as well, but a threshold
  saved with any of them never did anything. The server now rejects them, and any such row
  already in the table stays visible so it can be deleted. The server also validates the
  rest of the input: a threshold between 1 and 100, a duration that is a whole number from
  0 to 1,440, and a device that exists.

## [1.4.0] — 2026-09-19

### Added
- **Physical switch count on the Dashboard** — a new **Physical Switches** card next to
  "Total Devices". The 99 in "Total Devices" is the number of monitored IP addresses, but a
  single address is often a whole stack of 2–10 switches, so it understated the real
  equipment. The card now shows the number of physical switches (213 on the live system,
  behind 99 addresses), with a note under it — "across 99 IP addresses", or "N addresses
  without data" when some cannot be measured. The count comes from the device itself: in the
  ENTITY-MIB every member of a stack appears as its own `chassis` entry
  (`entPhysicalClass = 3`), so the poller counts those and stores the result in the new
  `devices.stack_members` column. It is re-measured once an hour (the first reading is taken
  in the first poll after an update, so the card fills in within minutes) and a failed or
  empty reading never overwrites a known value. Verified on HPE Comware (IRF), Aruba
  ProCurve 2930F/2930M and Aruba CX 6300M. Two gateway addresses that return no ENTITY-MIB
  data are left out of the total and shown as "without data" rather than guessed as switches.

### Fixed
- **HPE switches were classified as Computers in Inventory** — HPE registers its switches
  and its servers/PCs under the same `Hewlett Packard Enterprise` vendor name, so the vendor
  lookup put every HPE switch address in Computers. An endpoint whose IP address belongs to
  a device this system monitors is now Network infrastructure. On the live data 190 rows
  moved from Computers to Network (Network 58 → 247). A VLAN's "Incl. identified" override
  still takes precedence.

## [1.3.12] — 2026-09-18

### Added
- **Custom Inventory categories** — besides the built-in ones (Computers, Printers,
  Cameras, ...), an administrator can now create categories of their own, for example
  "Radiology & Cardiology" for VLANs 441/442. Open a VLAN's category dropdown on the VLANs
  tab and choose **➕ New category...**: type a name and pick an icon from a list (the
  colour is assigned automatically). The new category is selected on that VLAN straight
  away, gets its own summary card at the top of the page, and works in the filter and the
  table like any built-in one. A "Your categories" strip on the VLANs tab lets an admin
  rename a category, change its icon, or delete it. Deleting releases every VLAN that used
  it, and those devices return to their own automatic classification. The name is a single
  text shown the same way in Hebrew and English. Categories are validated server-side
  (unique name, up to 32 characters, up to 30 categories, icon from the list), changing
  them is admin-only, and every create / rename / delete is written to the audit log.
- **Per-VLAN "Incl. identified" checkbox** — until now a VLAN's category applied only to
  devices still classed as Unknown, which left the already-identified devices out of a
  medical-equipment VLAN (VLAN 441 holds 13 devices the vendor lookup calls "Computers").
  Ticking the box makes the VLAN's category apply to every device on it. It is off by
  default, so a general VLAN such as 60 keeps its cameras and printers in their own
  categories.

### Changed
- The summary cards now come from the server's category list, so user-defined categories
  appear in it; the order is built-in categories, then custom ones, then Unknown last.

## [1.3.11] — 2026-09-18

### Added
- **`backend/scripts/check-schema.js`** — a fixed, read-only tool for inspecting the
  database structure: `node check-schema.js` lists the tables, and
  `node check-schema.js <table>` shows a table's columns and row count. It finds the
  database the same way the server does (`.env` from `TKCS_DATA_DIR` or `backend\`, then
  `DB_PATH`), so it works on both installed and IIS deployments. The table name is
  checked against the real table list before any SQL runs.

### Fixed
- **The schema tool kept disappearing from the live server** — it had been created
  directly in the IIS folder rather than in the repo, and `deploy-local.ps1` mirrors
  `backend\` with `robocopy /MIR`, which deletes every file that is not in the repo. The
  1.3.9 deploy deleted it hours after it was created. It is now tracked, so every deploy
  puts it back.

## [1.3.10] — 2026-09-18

### Added
- **VLAN names in Inventory** — a new **VLANs** tab lists every VLAN the system sees on
  the network, with its device count, how many of those devices are still Unknown, and
  how many switch ports and switches carry it. An administrator can give each VLAN a
  name (e.g. 220 = Cameras, 443 = IT workstations) and optionally a category. VLANs
  are read straight from the equipment over SNMP, with no manual list: first the L3
  interface a device's ARP entry was learned on (`VLAN300`, `Vlan-interface1`,
  `DEFAULT_VLAN`, `bond100.60`), falling back to the access VLAN (PVID) of its switch
  port. The ARP VLAN wins because an IP phone sits on the voice VLAN while its port's
  PVID is the data VLAN behind it. On the live dataset 9,800 of 9,844 endpoints (99.6%)
  get a VLAN, across 82 VLANs.
- **A VLAN's category classifies its unknown devices** — when a VLAN has a category,
  endpoints on it that OUI/hostname classification left as Unknown take that category.
  Devices that were already identified keep their own category. Those rows show the
  category badge with a dashed border and a "Classified by VLAN name" tooltip.
- **VLAN column and filter on the device table** — each row shows `220 · Cameras`;
  clicking it (or "Show devices" on the VLANs tab) filters the table to that VLAN, and
  the search box also matches VLAN names. Viewers see the names read-only; only admins
  can edit them (`PUT /api/inventory/vlans/:id`), and every change is written to the
  audit log.

### Fixed
- **Diagnostics report on IIS installs said the poller was missing** —
  `collect-diagnostics.ps1` checked only Windows services, but an IIS deployment runs the
  poller as the `NetMonitor Poller` Scheduled Task. The report now has a Scheduled Tasks
  section with its state, last run and last result.
- **CHANGELOG v1.3.0 deployment note** said `sc query TKCSPoller`. In PowerShell `sc` is
  an alias for `Set-Content`, so the command silently wrote a file named `query` instead
  of checking anything, and `TKCSPoller` was never the service name. It now reads
  `Get-Service TKCommsSentinelPoller`.

## [1.3.9] — 2026-09-17

### Fixed
- **Inventory showed "Error" and no rows at all** — the summary and table queries joined
  `hostname_cache` on `hc.ip_address`, but that table's column is `ip`, so every request
  failed with `no such column` and returned a 500. The page surfaced that only as a red
  "Error" label, which is why nothing loaded.
- **Inventory query timed out on a real dataset** — uplink detection ran a correlated
  `COUNT(DISTINCT mac_address)` subquery once per row, i.e. once per each of 970K
  `mac_entries` rows. Replaced with a single pre-aggregated `uplink_ports` CTE.
- **Most of the network was missing from Inventory, and searching a subnet found nothing**
  — the query required `phys_if_index IS NOT NULL`, which silently dropped every
  ARP-learned entry: 5,266 rows, including *all* of the wireless subnets. Those rows come
  from a router's ARP table rather than a switch MAC table, so they have no switch port
  and the uplink test cannot apply to them — they are edge devices by definition. Entering
  an AP subnet in the search box returned "No data" purely because of this.
- **Most rows showed no IP address** — a switch MAC table yields a MAC and a port but no
  IP, leaving about a third of rows blank. The same MAC generally also appears in a
  router's ARP table carrying its address, so the two are now cross-referenced by MAC
  (most recent observation wins, which is correct under DHCP). IP coverage went from 64%
  to 94% and hostname coverage from 24% to 42%. The addresses still missing have no PTR
  record at all, so neither DNS nor `ping -a` can name them.
- **Aruba access points were counted as computers** — HPE registers Aruba APs and
  ProLiant servers under the same `Hewlett Packard Enterprise` OUI name, so the vendor
  string alone cannot tell them apart and every AP fell through to the Computers rule.
  APs here are named `<Location>_<last 2 MAC bytes>` (`ec:1b:5f:c2:31:41` resolves to
  `TZ_Flr0_Cardio_Eco_31:41`), which servers and iLO interfaces never are; that split is
  exact across all 239 resolvable HPE devices. Where an AP has no PTR record the verdict
  is taken from its /24, since AP subnets resolve unanimously to APs while server subnets
  score zero. Access Points went from 0 to 571, with the ESXi, iLO and `SRV-*` subnets
  verified to stay out of the category.

### Added
- **Reverse-DNS backfill for endpoint names** — addresses the poller has not resolved yet
  are looked up and written into `hostname_cache`, so names fill in as the page is used.
  Each address is attempted once per process, since roughly half have no PTR record and
  retrying them on every request would be pure waste.
- **Inventory search now also matches switch port descriptions** (`if_alias`/`if_name`),
  alongside MAC, IP, hostname, vendor and switch name.

## [1.3.8] — 2026-09-17

### Added
- **Endpoint Inventory page** — classifies every active endpoint on the network by MAC OUI
  (manufacturer prefix) into Computers, Printers, Access Points, Cameras, Medical Devices,
  Network Infrastructure, VMs and Unknown. Ships a bundled 40,161-entry IEEE OUI database
  (`backend/data/oui.json`), summary cards per category, and a searchable, filterable,
  paginated table. Uplink ports are excluded so the list reflects real endpoints rather
  than traffic transiting a trunk. Hebrew and English UI.

## [1.3.7] — 2026-09-17

### Added
- **"Collect Diagnostics" tool** — new Start Menu shortcut (and standalone script,
  `installer/scripts/collect-diagnostics.ps1`) that gathers a single, safe-to-share
  report for remote troubleshooting: installed version, which build the `current`
  junction actually points at, both services' status, the last 200 lines of each
  service's stdout/stderr log, which frontend bundle files are on disk vs which one
  `index.html` references (catches stale-build/stale-cache mismatches at a glance),
  database schema shape and **row counts only** (never row data — no device inventory,
  SNMP community strings, or credentials leave the machine), `.env` key names only
  (never values), and basic OS/Node/disk info. Entirely read-only: never stops a
  service, never writes to the database, doesn't require Administrator.

### Fixed
- **`package\installer\scripts\` was never synced from the canonical `installer\scripts\`**
  — the folder the installer `.exe` actually bundles is a separate copy that nothing in
  `deploy-local.ps1` kept up to date, so an edit made only under `installer\scripts\`
  (the git-tracked source) could silently never reach a built installer. Same class of
  bug as the `backend\db\` exclusion fixed in v1.3.6. `deploy-local.ps1` now syncs
  `installer\scripts\` -> `package\installer\scripts\` on every deploy, before compiling.

## [1.3.6] — 2026-09-16

### Fixed
- **Deploy pipeline silently dropped every code change under `backend/db/`** — root cause
  of both "Audit page still in Hebrew" and "main search finds nothing" reported today.
  `deploy-local.ps1` excluded the entire `backend\db\` directory from the IIS/package
  robocopy (`/XD ... db ...`) to protect the live `netmonitor.db` file, but that also
  silently blocked `database.js` and `audit.js` code changes from ever reaching
  production — so the v1.3.4 audit-log migration (`msg_key`/`msg_params` columns) and the
  v1.3.5 `hostname_cache` table were never actually created on the live server. Every
  `logAudit()` call was failing silently (audit rows stopped being written at all since
  the v1.3.4 deploy), and every hostname lookup was throwing `no such table: hostname_cache`
  inside `/api/search` and `/api/devices/endpoint-search`, which the frontend's search box
  swallows silently — explaining the empty dropdown. Fixed to exclude only the actual data
  files (`netmonitor.db*`) instead of the whole directory, so `backend/db/*.js` and
  `schema.sql` deploy normally from now on.
- **Endpoint IP/hostname blank in "Connected endpoints"** — `/api/devices/:id/port-endpoints/:ifIndex`
  returned the raw bridge-table row, which carries a MAC but never an IP of its own (IP
  comes from a separate ARP-learned row for the same MAC, usually on a different, L3
  device). Now cross-references other `mac_entries` rows for the same MAC to fill in the
  IP before hostname lookup, matching the logic already used by endpoint search.
- **False "FAN failed" hardware alarms on HPE 5130 (JH326A)** — the OID used for
  `hh3cFanStatus` returns ~200 rows on this switch (indices up to 955), not the handful a
  physical fan table would have; it is almost certainly a per-interface status table
  misidentified as fan status, and ports that happened to read a status of `1` showed up
  as failed fans. Now discards the reading entirely when the table returns more rows than
  are physically plausible for a fan bank, instead of showing spurious hardware failures.
- Added a **VLAN column** (from the already-collected `pvid`) to the ports table and port
  detail panel on the device page — the data was being collected by the poller but never
  shown.

## [1.3.5] — 2026-09-16

### Added
- **Hostname resolution (reverse DNS) for endpoints** — every IP address shown for an
  endpoint (port "connected endpoints" table, endpoint search, global header search) now
  also shows the computer name, when one is available via reverse DNS (PTR record). Relies
  on the DHCP server registering dynamic DNS updates (the common default in AD-integrated
  environments) — no new credentials or external service required.
  - New `hostname_cache` table (`backend/db/database.js`) caches PTR lookups for 6 hours.
  - New `backend/services/hostnames.js`: `refreshStaleHostnames()` runs every 5 minutes from
    the poller process (`backend/services/poller.js`), resolving IPs seen in `mac_entries`
    that aren't cached or are stale; `attachHostnames()` is a synchronous cache-only lookup
    used by the API routes, so pages never wait on live DNS.
  - Wired into `/api/devices/endpoint-search`, `/api/devices/:id/port-endpoints/:ifIndex`,
    and `/api/search`.
  - If your DHCP does not update DNS, this will show nothing — ask if you want direct
    DHCP-lease-based resolution instead (option B from the earlier discussion).

## [1.3.4] — 2026-09-16

### Fixed
- **Audit page still showing Hebrew in English mode** — audit log messages (`logAudit()`
  calls across auth/admin/devices/tools/updates/poller) were generated and stored as raw
  Hebrew sentences in `audit_log.message`. Added `msg_key`/`msg_params` columns; every
  `logAudit()` call site now passes a translation key + structured params, and the frontend
  (`frontend/src/lib/auditFormat.js`) rebuilds the message in the active language. Also
  translated the path-outage alert (`metric = 'path'`) the same way in `alertFormat.js`.
- **Broken "latest" download link** — `docs/index.html`, `docs/index.en.html`, and
  `docs/latest.json` all pointed at
  `releases/latest/download/TKCommsSentinel-Setup-latest.exe`, but only an asset named
  `TKCommsSentinel-Setup-<version>.exe` was ever uploaded, so the link 404'd. `deploy-local.ps1`
  now also uploads a second copy of the installer named exactly `TKCommsSentinel-Setup-latest.exe`
  on every release, so the evergreen link always resolves.

## [1.3.3] — 2026-09-16

### Fixed
- **Full English translation coverage** — the v1.3.1/1.3.2 language switch only translated
  the sidebar; every page's body content (Dashboard widgets, Alerts, Devices, Device Detail,
  Port Changes, Watchdog, Trends, Audit, Topology, Map, Tools, Reports, Admin, License, Login)
  was still hardcoded Hebrew. Added ~250 translation keys and wired every page through `t()`.
- **Alert messages stored in Hebrew** — alert event messages were generated and saved in
  Hebrew in the database, so they showed in Hebrew even in English mode. The frontend now
  rebuilds the alert text client-side in the active language from the underlying metric/value/
  threshold/port fields (`frontend/src/lib/alertFormat.js`); the `/alerts/events` API now also
  returns `port_label` so port-specific alerts can be reworded.
- **Remaining hardcoded `direction`/`textAlign: 'right'`/`he-IL` locale calls** — replaced with
  logical CSS properties and locale-less `toLocaleString()` calls in Port Changes, Trends,
  Topology, and Device Detail pages so dates and layout follow the selected language.

## [1.3.2] — 2026-09-15

### Fixed
- **RTL/LTR layout switch** — removed hardcoded `direction: rtl` from CSS body; the
  `dir` attribute on `<html>` now controls layout direction. Switching to English moves
  the sidebar to the left and the whole app to LTR.
- **Sidebar border** — changed `border-left` to `border-inline-end` so the border always
  appears between the sidebar and the main content, regardless of layout direction.
- **Version chip position** — chip now uses `inset-inline-end` so it sits in the main
  content area (never over the sidebar) in both RTL and LTR modes.

## [1.3.1] — 2026-09-15

### Fixed
- **Language switch — full UI coverage** — all hardcoded Hebrew strings in Layout now go through `t()`:
  subtitle under logo, search placeholder, "no results" message, theme tooltip, role badge (Admin/Viewer),
  and all 4 license banners (trial, trial-expired, grace, expired)
- **Poller not running** — Scheduled Task "NetMonitor Poller" had no Repetition Interval (one-shot trigger).
  Fixed trigger to repeat every 1 minute; poller restarted. Traffic/bandwidth charts and alerts will
  resume populating within minutes of deploying this version.
- **deploy-local.ps1** — script now restarts the poller scheduled task after each IIS deploy, so
  the poller is always live after an upgrade.

## [1.3.0] — 2026-09-15

### Added
- **Port Watchdog page** — moved from a modal inside the Devices page to a standalone main-menu item (`/watchdog`)
  - Left panel: search + checkbox device list (select any number of switches) + Start/Stop button
  - Main area: only changed ports appear, in chronological detection order (newest first)
  - Each row: timestamp / device name / port name / direction (🔴 ירד / 🟢 עלה)
  - Browser desktop notification + Web Audio API beep on each change (down = low double tone, up = high single tone)
  - Session-only — no persistence, no storage; clears when you navigate away
  - Available to all authenticated users (not admin-only)

### Fixed
- **Language switch (Hebrew ↔ English)** — most nav items were hardcoded Hebrew strings not going through `t()`.
  All sidebar nav items now use the translation system, so switching language updates the entire menu.
  Added missing translation keys to both `he` and `en` sections in `i18n.js`:
  `port_changes`, `trends`, `audit`, `diagnostics`, `reports`, `license`, `watchdog`

### Deployment notes (PROD — run in second conversation)
1. `git pull` in `C:\dev\tkcs-installer`
2. `npm run build` in `frontend\`
3. Restart IIS app pool: `Stop-WebAppPool TKCommsSentinel; Start-WebAppPool TKCommsSentinel`
4. Verify poller is running: `Get-Service TKCommsSentinelPoller` — if Stopped, run `Start-Service TKCommsSentinelPoller`
   (on an IIS deployment the poller is the Scheduled Task instead: `Get-ScheduledTask "NetMonitor Poller"`)
   (metrics data may be missing if poller stopped during v1.2.0 upgrade)

## [1.2.0] — 2026-09-14

### Added
- **7-day trial period** — fresh installations get a 7-day grace period without a license
  - Days 0–6: blue info banner shows remaining trial days
  - Day 7+: hard block — all API calls return 402, only the License page is accessible
  - Admins see a direct "Activate License" link; other users see "Contact your administrator"
- **License enforcement middleware** — backend now returns HTTP 402 for expired, trial-expired,
  and invalid license states on all authenticated API routes (auth, license, and health excluded)

## [1.1.0] — 2026-09-13

### Added
- **License management system** — ED25519 offline licensing (no internet required)
  - "רישוי" tab in Admin navigation shows the machine fingerprint code
  - Admin pastes a license key received from TK to activate
  - `tools/keygen/issue-license.js` — TK-side tool to generate signed license keys
- **License enforcement** — grace period (30 days default) after expiry, then UI block
  - Warning banner shown during grace period with days remaining
  - Hard UI block (redirect to /license) after grace period ends
  - Monitoring poller and alerts continue running regardless of license state
- **Version display fix** — corner chip now shows the real app version (`1.1.0`) instead of a raw build timestamp; build timestamp shown smaller alongside
- Machine fingerprint uses Windows `MachineGuid` (stable hardware ID) + hostname

### Changed
- `server.js` — added `/api/license` route
- `Layout.jsx` — license banner + nav item + version chip fix
- `api.js` — 402 interceptor redirects to /license page

## [1.0.0] — 2026-09-11

### Initial standalone release
- SNMP network monitoring (HPE Comware switches, ~30 devices)
- React frontend + Express backend as Windows Services (NSSM)
- HTTPS via self-signed PFX certificate
- AD/LDAP authentication + local admin + TOTP 2FA
- Versioned layout (`current` junction → `versions\x.y.z\`)
- Automated update + rollback (`update.ps1`)
- Inno Setup EXE installer with wizard UI and full branding

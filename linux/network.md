# Local access, network details and clock

On the personalized Bridge-MT V1.1 image, open **Network** to see the Ethernet and Wi-Fi connection states and IPv4 addresses. Expand **Network details** under either connection for its MAC address, IPv6 addresses and [IPv4 settings](README.md#ipv4-settings). Ethernet also shows the DNS server. Wi-Fi shows the negotiated security mode. A dash means no value is available. The HTTPS listeners and local name use IPv4. The restricted setup network does not advertise a local name or expose the other link details.

## Local name

Try [soliobridge.local](https://soliobridge.local/) on the same LAN. If the name doesn't resolve, find the bridge on your router and open `https://<bridge-ip>/`. With [Read IP address](README.md#light-button-and-speaker) enabled and the speaker unmuted, tap the bridge button once to hear the address. A flashing blue light means a browser is waiting for approval. Only tap then if you started setup.

Sign in with the same host name on ports 443 and 8080 to share a session. An IP address and a local name have separate sessions.

Under **General → Local name and clock**, enter a **Host name** such as `kitchen`, without `.local`. Select **Save**. The bridge checks the name on each connected interface and adds a number on conflict, for example `kitchen-2.local`. Reconnect by IP and check **Local address** for the effective name. The configured label persists on p8. The conflict suffix can change after reboot. DHCP reports the new name the next time it starts.

**Compare the certificate SHA-256 fingerprint with the private installation archive before entering a password.** New certificates include `soliobridge.local`. An earlier certificate or a different name can trigger a name warning. Renaming leaves the original key, certificate and fingerprint intact. Stop if the fingerprint differs.

After startup the sign-in page may show **One moment** while the password service starts. Leave the tab open. It retries automatically. During a temporary service interruption, the dashboard blocks protected operations and keeps polling without clearing unsaved edits. A reboot or expired session requires a fresh sign-in.

## Wi-Fi

Under **Network → Wi-Fi**, select **Scan** to refresh the list. A mixed WPA2/WPA3 network offers both options. Choose **WPA3** to require SAE with protected management frames. After connecting, expand **Network details** and check **Wi-Fi security**. A mixed network demonstrates SAE when this field shows WPA3. Testing a router configured exclusively for WPA3 remains a separate check. For static IPv4 and the setup network see the [network settings guide](README.md#ipv4-settings).

During a scan the bridge keeps an existing Wi-Fi address through up to two consecutive scanning or missing status replies while the link stays up. Losing the link or receiving a disconnect clears the connection immediately. Scanning never extends the 90-second IPv4 confirmation window.

## Clock

The bridge starts in UTC and automatically syncs with [`time.cloudflare.com`](https://developers.cloudflare.com/time-services/ntp/) once Ethernet or Wi-Fi has an address. The BusyBox NTP client needs working DNS for host names and outbound UDP port 123. It uses unauthenticated NTP and does not serve time to other devices.

Under **General → Local name and clock**, choose a **Time zone**. To change the time source, expand **Advanced** and enter an NTP server name or IPv4 address in **Time server (optional)**. Clear the field to disable synchronization. Select **Save**. Saved settings, including a blank server, survive reboots and upgrades.

**Synchronized** requires a live client and a recent stratum 1–15 report from that instance. Until then the wall clock can be wrong, especially after an offline boot. The displayed clock shows the current UTC offset. New activity times follow the configured zone and its daylight-saving rules. Previously recorded log lines retain their original times.

## Verification

On Bridge-MT V1.1 over Ethernet, saving `time.cloudflare.com` corrected the clock from 1970 and the dashboard reported **Synchronized**. The operator also confirmed that clock synchronization and Wi-Fi worked on the physical bridge.

On the [installed v1.2.1 development build](../docs/usb-flash.md#live-dashboard-checks-on-v121), a direct mDNS query for `soliobridge.local` returned the Ethernet DHCP address. Both HTTPS ports presented the archived certificate. The dashboard showed both factory MACs, Ethernet connected and Wi-Fi disconnected. The Ethernet IPv4, global IPv6 and link-local IPv6 addresses all resolved to the archived Ethernet MAC. Both IPv6 addresses responded to echo requests. The synchronized clock matched the test PC to the displayed second.

Run the following offline from the repository root with Node.js, Python Playwright, Chromium and OpenSSL. The proxy test uses loopback and the [lab dependency cache](README.md#zigbee2mqtt-gateway).

```sh
node --test tests/test_network.cjs tests/test_ipv4.cjs tests/test_radio.cjs
python -B tests/test_network_identity.py
python -B tests/test_network_dashboard.py
node tests/test_ethernet_proxy.cjs
node tests/test_enrollment.cjs
```

The tests simulate startup, password service interruptions, static conflicts, DHCP recovery, delayed scan replies, mDNS peers, time synchronization and DST transitions. Run the proxy and enrollment tests sequentially because they share loopback ports. In an ARM64 QEMU user-mode check, Alpine `wpa_supplicant` 2.11-r3 parsed the generated SAE profile with `sae_pwe=2` and required management frame protection before rejecting the unavailable dummy driver. No radio association took place.

On hardware, compare both interfaces with the router, check the certificate at each address and verify Zigbee2MQTT after each change. Exercise both static profiles through a cold start, a duplicate-address trial, a router restart and an Ethernet disconnect. Verify automatic Wi-Fi reconnection after reboot with Ethernet unplugged. Use a second bridge for name collisions. After an offline boot restore the uplink, wait for NTP and compare service timestamps with a trusted clock.

### Opt-in physical checks

On a paired test bridge with the built-in coordinator, local broker and joining closed, substitute the actual IPs and the private access directory. Use the same IPs before and after the interruption. The program prompts privately for the dashboard password. It signs in, navigates both web apps, allows Wi-Fi scans, tests local MQTT and signs out. It never saves settings or sends reboot commands.

```sh
python -B tests/test_network_hardware.py --access NEW/access --ethernet ETH_IP --wifi WIFI_IP --security WPA3 --static --watch router
python -B tests/test_network_hardware.py --access NEW/access --wifi WIFI_IP --wifi-only --security WPA3 --watch reboot
```

Omit `--static` for DHCP or `--watch` for a single pass. Select `WPA2` when testing a WPA2 station. For the second example unplug Ethernet before starting. Only interrupt the specified **test** router or reboot the bridge when prompted. The harness requires two failed reachability samples per tested address and two successful rounds on ports 443 and 8080. It compares pinned certificates, both factory MACs, the build, coordinator and paired device list. The estimated boot time must change on a bridge reboot and stay stable during a router interruption. The default window is 300 seconds. A timeout is inconclusive, including when a router restart leaves both links reachable or DHCP changes an address.

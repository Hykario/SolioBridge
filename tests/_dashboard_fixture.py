"""Synthetic dashboard state and HTTP routes shared by browser scenarios."""

import base64
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1] / "linux"
ASSETS = json.loads((ROOT / "dashboard.json").read_bytes())

# Synthetic Matter payload MT:Y.K90AFN00KA0648G00, paired with manual code 34970112332.
PAIRING_QR = bin(int("1fc57f82520dd5576e94bb7495d82720ff55fc02c01df5c444ed2a3a"
                     "b217161b8751a005c2ff75b60b00b751ccba65b5d65360b8dffd525", 16))[2:]


def installed_state():
    links = {
        "eth0": dict(up=True, mac="00:00:5e:00:53:55", ipv4=["192.0.2.10"], ipv6=[]),
        "wlan0": dict(up=True, mac="00:00:5e:00:53:56", ipv4=["192.0.2.11"],
                      ipv6=["2001:db8:0:1:1111:2222:3333:4444", "fe80::a"]),
    }
    settings = dict(name="soliobridge", hostname="soliobridge", links=links, zone="UTC",
                    clock="2025-11-07 17:00:00 GMT", ntp="time.cloudflare.com", mdns=True, synced=False)
    networks = [dict(ssid="Lab", signal=-65, security=kind) for kind in ("WPA3", "WPA2")]
    wifi = dict(connected=True, available=True, enabled=True, security="WPA3", networks=networks,
                ssid="Lab", saved="Lab", ip="192.0.2.11", scanning=False)
    ipv4 = {dev: dict(mode="dhcp", address=info["ipv4"][0], prefix=24, dns="", gateway="")
            for dev, info in links.items()}
    ssh = dict(enabled=False, root=False, password=False, keys=[], revision="r0", listening=False)
    cpu = dict(mode="performance", running=True, current=1500, rates=[200, 400, 600, 900, 1000, 1200, 1500],
               ranges=dict(performance=[200, 1500], balanced=[600, 1500], saving=[200, 1000]))
    sensor = dict(address="00:00:5E:00:53:55", encrypted=True)
    nearby = [sensor, dict(address="00:00:5E:00:53:56", encrypted=False)]
    bluetooth = dict(devices=[], available=True, enabled=True, bthome=dict(nearby=nearby, saved=[]))
    matter = dict(id="z-0000000000000001-switch", type="switch", name="Test", source="Zigbee2MQTT")
    return dict(
        config=dict(mode="standalone", local=True, port="/dev/ttyS8", topic="zigbee2mqtt",
                    server="mqtt://127.0.0.1:1883", network="dhcp", ha=True, user="",
                    address="10.0.2.15", dns="10.0.2.3"),
        radio=dict(lan=True, ssh=ssh, wifi=wifi, ipv4=ipv4, network=settings, bluetooth=bluetooth, cpu=cpu),
        sensors=dict(available=True, installed=True, mqtt=True, online=True, selected=[], options=[matter]),
        uptime=350, board=True, phase="Running", storage=256, free=120, build="test", release="v1.2.0", persistent=True,
        hasPassword=True, apiTokens=[],
        zigbeeMqtt="Connected",
        bridgeMqtt=dict(enabled=False, discovery=False, control=False, maintenance=False, connected=False,
                        topic="soliobridge_123456abcdef"),
        cpu=2, total=512, available=260, temp=34, logs=["08:30:01  Starting"], manager=32, z2m=126, restarts=0,
        address="192.0.2.10", version="2.14.4", broker="Online", network="dhcp",
        panel=dict(light=True, feedback=True, key=True, presses=2, led=True, speaker=True, voice=True,
                   volume=100, color="green", reset="idle"),
    )


class Updates:
    """Respond to checks and transfers with one synthetic package."""

    def __init__(self):
        self.response = dict(state="checked", releases=[])
        self.checks = []
        self.transfers = []
        self.parts = [b'{"index.html":"test"}', b"base", b"archive", b"system", b"runtime", b"modules"]
        header = dict(format="soliobridge-sbu-2", tag="v1.2.3", z2m="2.15.0", herdsman="11.4.3",
                      sections=[[len(part), hashlib.sha256(part).hexdigest()] for part in self.parts])
        signature = "A" * 86 + "=="
        self.package = dict(**header, signature=signature)
        self.binary = json.dumps(header).encode() + b"\n" + signature.encode() + b"\n" + b"".join(self.parts)

    def handle(self, route, state):
        assert route.request.method == "POST"
        data = route.request.post_data_json
        action = data["action"]
        if action == "schedule":
            assert state["persistent"] and not state.get("updateTrial")
            timer = state["updateSchedule"][data["scope"]]
            timer.update(enabled=data["enabled"], time=data["time"])
            return route.fulfill(json=timer)
        if action == "check":
            assert data["scope"] in ("system", "z2m")
            self.checks.append(data["scope"])
            return route.fulfill(status=429 if "retryAfter" in self.response else 200, json=self.response)
        self.transfers.append(action)
        package = self.package
        if action in ("inspect-package", "begin-package"):
            if data["package"] != package:
                return route.fulfill(status=400, json="Invalid update package.")
            if action == "begin-package":
                assert data["scope"] == "z2m"
                return route.fulfill(json=dict(id="transfer"))
            versions = ((state["release"], package["tag"]) if data["scope"] == "system"
                        else (state["version"], package["z2m"]))
            return route.fulfill(json=dict(current=versions[0], tag=versions[1], z2m=package["z2m"],
                                           currentHerdsman="11.3.0", herdsman=package["herdsman"]))
        if action == "download-package":
            assert data["signature"] == package["signature"] and data["scope"] == "system"
            return route.fulfill(json=dict(id="transfer"))
        assert data["id"] == "transfer"
        if action == "download-status":
            return route.fulfill(json=dict(running=False))
        if action == "package-chunk":
            assert data["offset"] == 0 and base64.b64decode(data["bytes"]) == self.parts[5]
            return route.fulfill(json=dict(offset=len(self.parts[5])))
        assert action == "install-package"
        return route.fulfill(json="Rebooting")


class Dashboard:
    """Share bridge state across fresh, fully intercepted browser sessions."""

    def __init__(self):
        self.state = installed_state()
        self.lab = {k: v for k, v in self.state.items() if k not in ("panel", "sensors", "radio")}
        self.lab.update(board=False, fixture=True, slot="A", address="10.0.2.15", phase="Setup ready",
                        config=dict(self.state["config"], mode="setup", local=False, port="/tmp/test-radio"))
        self.state["updateSchedule"] = {scope: dict(enabled=False, time="03:00", running=False)
                                        for scope in ("system", "z2m")}
        wifi = dict(self.state["radio"]["wifi"], setup=True, connected=False, ip="",
                    ssid="", saved="", apName="Solio-Setup")
        self.setup = dict(radio=dict(lan=False, wifi=wifi))
        self.exports = {"backup": {"format": "soliobridge-2", "encrypted": "synthetic"},
                        "diagnostics": {"format": "soliobridge-diagnostics-1"}}
        self.expired = False
        self.network_saves = []
        self.sensor_requests = []
        self.gateway_requests = []
        self.restored = []
        self.updates = Updates()

    @contextmanager
    def page(self, browser):
        errors = []
        page = browser.new_page(service_workers="block")
        page.set_default_timeout(7000)
        page.route("**/*", self.intercept)
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        try:
            yield page
        finally:
            page.close()
        assert not errors, errors

    def intercept(self, route):
        state = self.state
        url = urlsplit(route.request.url)
        path = url.path
        assert url.netloc in ("soliobridge.local", "127.0.0.1:28081", "192.168.4.1")
        is_lab, is_setup = url.hostname == "127.0.0.1", url.hostname == "192.168.4.1"
        if is_setup and route.request.method == "POST":
            assert path == "/radio" and route.request.post_data_json["action"] in ("scan", "connect")
        assert path != "/reboot", "Unexpected restart outside the focused fixture"
        if path == "/":
            if self.expired:
                return route.fulfill(content_type="text/html", body="<h1>Sign in</h1>")
            return route.fulfill(path=ROOT / "index.html", content_type="text/html")
        if path == "/status":
            if self.expired:
                return route.fulfill(status=401)
            if is_setup or is_lab:
                return route.fulfill(json=self.setup if is_setup else self.lab)
            return route.fulfill(json=state, headers={"X-Bridge-Interface": "wlan0"})
        if path == "/cpu-live":
            assert not is_lab and not is_setup and state["persistent"]
            cpu = state["radio"].get("cpu")
            if not cpu:
                return route.fulfill(status=503)
            return route.fulfill(json=dict(current=cpu["current"], temp=state.get("temp"),
                                           samples=[[1000, 8, 200], [0, state["cpu"], cpu["current"]]]))
        if path == "/soliobridge.png":
            return route.fulfill(path=ROOT.parent / "docs/assets/icon.png", content_type="image/png")
        if path == "/updates":
            return self.updates.handle(route, state)
        if path in ["/diagnostics", "/backup"]:
            assert route.request.method == "POST"
            return route.fulfill(json=self.exports[path[1:]])
        if path == "/restore":
            self.restored.append(route.request.post_data_json)
            return route.fulfill(json="Backup restored. Gateway restarting.")
        if path in ("/apply", "/test"):
            data = route.request.post_data_json
            self.gateway_requests.append((path, data))
            if path == "/test":
                return route.fulfill(json="Broker accepted the connection.")
            state["config"] = {k: v for k, v in data.items() if k != "password"}
            return route.fulfill(json="Settings saved.")
        if path == "/panel":
            data = route.request.post_data_json
            state["panel"][data["action"]] = data.get("volume", data.get("enabled"))
            return route.fulfill(json="Panel preference saved.")
        if path == "/radio":
            return self._radio(route)
        name = path.removeprefix("/")
        if name == "inter.woff2" or any(name in group for group in ASSETS.values()):
            if (is_lab and name in ASSETS["network"]) or ((is_setup or is_lab) and name in ASSETS["managed"]):
                return route.fulfill(content_type="text/javascript", body="")
            return route.fulfill(path=ROOT / name)
        return route.abort()

    def _radio(self, route):
        radio = self.state["radio"]
        data = route.request.post_data_json
        action = data["action"]
        if action == "ssh":
            return route.fulfill(json=self._ssh(data))
        if action == "cpu":
            cpu = radio["cpu"]
            cpu.pop("mhz", None)
            cpu.update(mode=data["mode"])
            if data["mode"] == "manual":
                assert data["mhz"] in cpu["rates"]
                cpu.update(mhz=data["mhz"], current=data["mhz"])
            else:
                assert "mhz" not in data
                cpu.update(current=cpu["ranges"][data["mode"]][1])
            return route.fulfill(json="CPU settings saved.")
        if action == "network":
            self.network_saves.append(data)
            settings = radio["network"]
            settings.update({key: data[key] for key in ("hostname", "zone", "ntp")})
            settings.update(name=data["hostname"])
        elif action == "bthome-save":
            self.sensor_requests.append(data)
            bthome = radio["bluetooth"]["bthome"]
            sensor = next(item for item in bthome["nearby"] if item["address"] == data["address"])
            readings = dict(temperature=dict(value=-0.75, unit="°C"))
            bthome.update(nearby=[], saved=[dict(**sensor, at=1, readings=readings)])
        elif action.startswith("matter-"):
            self.sensor_requests.append(data)
            self._matter(data)
        return route.fulfill(json="OK")

    def _ssh(self, data):
        ssh = self.state["radio"]["ssh"]
        assert data["revision"] == ssh["revision"]
        op = data["operation"]
        if op == "password":
            assert data["password"] == "synthetic input only"
            ssh.update(password=True)
        elif op == "add":
            ssh.update(keys=[dict(name=data["name"], fingerprint="SHA256:public")])
        elif op == "enable":
            ssh.update(enabled=True, listening=True, fingerprint="SHA256:host")
        elif op == "disable":
            ssh.update(enabled=False, listening=False)
        elif op == "root":
            assert isinstance(data["enabled"], bool)
            ssh.update(root=data["enabled"])
        else:
            raise AssertionError(op)
        ssh.update(revision=ssh["revision"] + "x")
        if op == "root":
            return "Root login enabled." if ssh["root"] else "Root login disabled."
        return "OK"

    def _matter(self, data):
        integration = self.state["sensors"]
        action = data["action"]
        if action in ("matter-add", "matter-remove"):
            source, target = integration["options"], integration["selected"]
            if action == "matter-remove":
                source, target = target, source
            chosen = next(item for item in source if item["id"] == data["id"])
            source.remove(chosen)
            target.append(chosen)
            integration["ready"] = False
        elif action == "matter-retry":
            integration.update(ready=True, failed=False)
        elif action == "matter-pair":
            integration.update(remaining=299, code="34970112332", qr=PAIRING_QR)
        elif action == "matter-cancel":
            integration.update(remaining=0, code="", qr="")
        else:
            raise AssertionError(action)

// Bundle with linux/matter/build.mjs --test. Isolated matter.js IP networks.
import {bridge} from "./bridge.mjs";
import {pairingMatrix} from "./qr.mjs";
import {Network, NetworkSimulator, ServerNode} from "@matter/main";
import {ManualPairingCodeCodec, QrPairingCodeCodec} from "@matter/main/types";
import {AdministratorCommissioning} from "@matter/main/clusters/administrator-commissioning";
import {DeviceCommissioner} from "@matter/main/protocol";
import {NodeJsEnvironment} from "@matter/nodejs";
import {OnOffClient} from "@matter/main/behaviors/on-off";
import {LevelControlClient} from "@matter/main/behaviors/level-control";
import {ColorControlClient} from "@matter/main/behaviors/color-control";
import {BooleanStateClient} from "@matter/main/behaviors/boolean-state";
import {OccupancySensingClient} from "@matter/main/behaviors/occupancy-sensing";
import {IlluminanceMeasurementClient} from "@matter/main/behaviors/illuminance-measurement";
import {SwitchClient} from "@matter/main/behaviors/switch";
import {TemperatureMeasurementClient} from "@matter/main/behaviors/temperature-measurement";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";

const simulator = new NetworkSimulator();
function host(id) {
  const env = NodeJsEnvironment();
  env.set(Network, simulator.addHost(id));
  return env;
}
const devices = [
  {id:"z-0000000000000001-switch", type:"switch", label:"Virtual switch"},
  {id:"b-000000000002-temperature", type:"temperature", label:"Virtual temperature"},
  {id:"b-000000000002-humidity", type:"humidity", label:"Virtual humidity"},
  {id:"z-0000000000000003-button", type:"button", label:"Virtual button"},
  {id:"z-0000000000000004-light", type:"light", label:"Porch"},
  {id:"z-0000000000000005-dimmable", type:"dimmable", label:"Dimmer"},
  {id:"z-0000000000000006-color", type:"color", label:"Desk", colorTempMin:153, colorTempMax:500},
  {id:"z-0000000000000007-color", type:"color", label:"XY only"},
  {id:"z-0000000000000008-contact", type:"contact", label:"Window"},
  {id:"z-0000000000000009-occupancy", type:"occupancy", label:"Motion"},
  {id:"z-0000000000000009-illuminance", type:"illuminance", label:"Daylight"},
];
// Exercise all behaviors beyond the former 16-endpoint limit.
const selection = [
  ...Array.from({length:64 - devices.length}, (_, i) => ({
    id:"z-" + (i + 10).toString(16).padStart(16, "0") + "-switch", type:"switch", label:"Lamp " + (i + 1),
  })),
  ...devices,
];
let status;
const commands = [];
const options = {devices:selection, serial:"SolioBridge-test", commission:true, environment:host(1),
  send:event => { if (event.ready) status = event; else commands.push(event); }};
const {BasicWindowOpen, WindowNotOpen} = AdministratorCommissioning.CommissioningWindowStatus;
const first = await bridge({...options, devices});
const commissioner = first.node.env.get(DeviceCommissioner);
assert.equal(commissioner.windowStatus, BasicWindowOpen);
// Independently decoded reference matrix also used by the dashboard fixture.
assert.equal(BigInt("0b" + pairingMatrix("MT:Y.K90AFN00KA0648G00")).toString(16),
  "1fc57f82520dd5576e94bb7495d82720ff55fc02c01df5c444ed2a3ab217161b8751a005c2ff75b60b00b751ccba65b5d65360b8dffd525");
const {qrPairingCode} = first.node.state.commissioning.pairingCodes;
assert.equal(status.qr, pairingMatrix(qrPairingCode));
const [{passcode, discriminator, vendorId, productId}] = QrPairingCodeCodec.decode(qrPairingCode);
const manual = ManualPairingCodeCodec.decode(status.code);
assert.equal(manual.passcode, passcode);
assert.equal(manual.shortDiscriminator, discriminator >> 8);
const scanner = await ServerNode.create({id:"scanner", environment:host(3), commissioning:{enabled:false}});
await scanner.start();
assert.ok(await scanner.peers.commission({id:"scan", passcode, discriminator, vendorId, productId, timeout:8000}));
assert.equal(status.paired, true);
assert.equal(status.code, "");
assert.equal(status.qr, "");
await scanner.close();
// The SDK also performs this reset after a controller removes the last fabric.
await first.node.erase();
assert.equal(first.node.env.get(DeviceCommissioner).windowStatus, WindowNotOpen);
await first.node.close();
const instance = await bridge(options);
assert.match(status.code, /^\d{11}$/);
assert.match(status.qr, /^[01]{441}$/);
assert.equal(status.paired, false);
const values = [false, -5.21, 54.32, true, {on:false}, {on:false, brightness:0},
  {on:true, brightness:100, color:{x:0.25, y:0.375}}, {on:true}, true, true, 100];
for (const [i, value] of values.entries()) await instance.report(devices[i].id, value);
const [relay, temp, humidity, button, light, dimmer, color, rgb, door, motion, lux] =
  devices.map(({id}) => instance.endpoints.get(id).endpoint);
assert.equal(relay.state.onOff.onOff, false);
assert.equal(temp.state.temperatureMeasurement.measuredValue, -521);
assert.equal(humidity.state.relativeHumidityMeasurement.measuredValue, 5432);
assert.equal(dimmer.state.levelControl.currentLevel, 1);
assert.equal(color.state.colorControl.currentX, 16384);
assert.equal(color.state.colorControl.currentY, 24576);
await instance.report(devices[6].id, {hs:{hue:120, saturation:100}});
assert.equal(color.state.colorControl.colorMode, 0);
assert.equal(color.state.colorControl.currentHue, 85);
assert.equal(color.state.colorControl.currentSaturation, 254);
await instance.report(devices[6].id, {colorTemp:300});
assert.equal(color.state.colorControl.colorMode, 2);
assert.equal(color.state.levelControl.currentLevel, 100);
assert.deepEqual(commands, []);
const controlOptions = {id:"controller", environment:host(2), commissioning:{enabled:false}};
const controller = await ServerNode.create(controlOptions);
await controller.start();
const peer = await controller.peers.commission({id:"bridge", pairingCode:status.code, timeout:8000});
assert.ok(peer);
assert.equal(status.paired, true);
assert.equal(status.code, "");
assert.equal(status.qr, "");
await peer.start();
const remote = (peer, number) => [...peer.endpoints].find(e => e.number === number);
const numbers = new Map(selection.map(({id}) => [id, instance.endpoints.get(id).endpoint.number]));
const discovered = new Set([...peer.endpoints].map(e => e.number));
for (const [id, number] of numbers) assert.ok(discovered.has(number), id);
await remote(peer, relay.number).commandsOf(OnOffClient).on();
assert.deepEqual(commands.splice(0), [{id:devices[0].id, value:true}]);
assert.equal(remote(peer, temp.number).stateOf(TemperatureMeasurementClient).measuredValue, -521);
const immediate = {transitionTime:0, optionsMask:{}, optionsOverride:{}};
await remote(peer, light.number).commandsOf(OnOffClient).on();
const levels = remote(peer, dimmer.number).commandsOf(LevelControlClient);
await levels.moveToLevelWithOnOff({...immediate, level:128});
await levels.moveToLevelWithOnOff({...immediate, level:1});
const colors = remote(peer, color.number).commandsOf(ColorControlClient);
await colors.moveToColor({...immediate, colorX:32768, colorY:16384});
await colors.moveToColorTemperature({...immediate, colorTemperatureMireds:300});
assert.deepEqual(commands.splice(0), [
  {id:devices[4].id, value:{on:true}},
  {id:devices[5].id, value:{on:true, brightness:128}},
  {id:devices[5].id, value:{on:false, brightness:1}},
  {id:devices[6].id, value:{color:{x:0.5, y:0.25}}},
  {id:devices[6].id, value:{colorTemp:300}},
]);
await colors.moveToHueAndSaturation({...immediate, hue:0, saturation:254});
await remote(peer, rgb.number).commandsOf(ColorControlClient).moveToColorTemperature(
  {...immediate, colorTemperatureMireds:250});
assert.equal(commands.length, 2);
const [red, white] = commands.splice(0);
assert.equal(red.id, devices[6].id);
assert.ok(red.value.color.x > 0.6 && red.value.color.y < 0.4);
assert.equal(white.id, devices[7].id);
assert.ok(white.value.color.x > 0.3 && white.value.color.x < 0.4);
const closed = () => remote(peer, door.number).stateOf(BooleanStateClient).stateValue;
const occupied = () => remote(peer, motion.number).stateOf(OccupancySensingClient).occupancy.occupied;
const lightLevel = () => remote(peer, lux.number).stateOf(IlluminanceMeasurementClient).measuredValue;
assert.deepEqual([closed(), occupied(), lightLevel()], [true, true, 20001]);
await instance.report(devices[8].id, false);
await instance.report(devices[9].id, false);
for (const [value, expected] of [[4e6, 65534], [0.1, 0], [1, 1]]) {
  await instance.report(devices[10].id, value);
  assert.equal(lux.state.illuminanceMeasurement.measuredValue, expected);
}
const remoteButton = remote(peer, button.number);
assert.equal(remoteButton.stateOf(SwitchClient).multiPressMax, 2);
const events = remoteButton.eventsOf(SwitchClient), presses = [];
events.initialPress.on(event => presses.push(["initial", event.newPosition]));
events.multiPressComplete.on(event => presses.push(["complete", event.totalNumberOfPressesCounted]));
events.longPress.on(event => presses.push(["long", event.newPosition]));
events.longRelease.on(event => presses.push(["release", event.previousPosition]));
for (const value of [null, true, true, "single", "single", "double", "hold"]) {
  await instance.report(devices[3].id, value);
}
for (let i = 0; i < 100 && (presses.length < 9 || closed() || occupied() || lightLevel() !== 1); i++) await delay(50);
assert.deepEqual(presses, [
  ["initial", 1], ["complete", 1], ["initial", 1], ["complete", 1],
  ["initial", 1], ["complete", 2], ["initial", 1], ["long", 1], ["release", 1],
]);
assert.equal(remoteButton.stateOf(SwitchClient).currentPosition, 0);
assert.deepEqual([closed(), occupied(), lightLevel()], [false, false, 1]);
await controller.close();
await instance.node.close();
const restarted = await bridge({...options, devices:selection.toReversed(), commission:false});
assert.equal(status.paired, true);
assert.equal(status.code, "");
assert.equal(status.qr, "");
assert.equal(restarted.node.env.get(DeviceCommissioner).windowStatus, WindowNotOpen);
for (const [id, number] of numbers) {
  assert.equal(restarted.endpoints.get(id).endpoint.number, number, id);
}
await restarted.report(devices[0].id, true);
await restarted.report(devices[1].id, 19.04);
await restarted.report(devices[3].id, true);
const second = await ServerNode.create(controlOptions);
await second.start();
const known = second.peers.get("bridge");
await known.start();
const afterRestart = [];
remote(known, button.number).eventsOf(SwitchClient).multiPressComplete.on(event =>
  afterRestart.push(event.totalNumberOfPressesCounted));
await remote(known, relay.number).commandsOf(OnOffClient).off();
assert.deepEqual(commands, [{id:devices[0].id, value:false}]);
await restarted.report(devices[1].id, 19.05);
await restarted.report(devices[3].id, "double");
const read = () => remote(known, temp.number).stateOf(TemperatureMeasurementClient).measuredValue;
for (let i = 0; (read() !== 1905 || !afterRestart.length) && i < 100; i++) await delay(50);
assert.equal(read(), 1905);
assert.deepEqual(afterRestart, [2]);
await second.close();
await restarted.node.close();
console.log(`Virtual Matter with ${selection.length} endpoints passed commissioning, control, reports, events and restart.`);

// Bundle with linux/matter/build.mjs --test. Isolated matter.js IP networks.
import {bridge} from "./bridge.mjs";
import {Network, NetworkSimulator, ServerNode} from "@matter/main";
import {AdministratorCommissioning} from "@matter/main/clusters/administrator-commissioning";
import {DeviceCommissioner} from "@matter/main/protocol";
import {NodeJsEnvironment} from "@matter/nodejs";
import {OnOffClient} from "@matter/main/behaviors/on-off";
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
];
let status;
const commands = [];
const options = {devices, serial:"SolioBridge-test", commission:true, environment:host(1),
  send:event => { if (event.ready) status = event; else commands.push(event); }};
const {BasicWindowOpen, WindowNotOpen} = AdministratorCommissioning.CommissioningWindowStatus;
const first = await bridge(options);
const commissioner = first.node.env.get(DeviceCommissioner);
assert.equal(commissioner.windowStatus, BasicWindowOpen);
await commissioner.endCommissioning();
assert.equal(status.code, "");
// The SDK also performs this reset after a controller removes the last fabric.
await first.node.erase();
assert.equal(first.node.env.get(DeviceCommissioner).windowStatus, WindowNotOpen);
await first.node.close();
const instance = await bridge(options);
assert.match(status.code, /^\d{11}$/);
assert.equal(status.paired, false);
for (const [i, value] of [false, -5.21, 54.32, true].entries()) await instance.report(devices[i].id, value);
const [relay, temp, humidity, button] = devices.map(({id}) => instance.endpoints.get(id).endpoint);
assert.equal(relay.state.onOff.onOff, false);
assert.equal(temp.state.temperatureMeasurement.measuredValue, -521);
assert.equal(humidity.state.relativeHumidityMeasurement.measuredValue, 5432);
assert.deepEqual(commands, []);
const controlOptions = {id:"controller", environment:host(2), commissioning:{enabled:false}};
const controller = await ServerNode.create(controlOptions);
await controller.start();
const peer = await controller.peers.commission({id:"bridge", pairingCode:status.code, timeout:8000});
assert.ok(peer);
assert.equal(status.paired, true);
assert.equal(status.code, "");
await peer.start();
const remote = (peer, number) => [...peer.endpoints].find(e => e.number === number);
await remote(peer, relay.number).commandsOf(OnOffClient).on();
assert.deepEqual(commands, [{id:devices[0].id, value:true}]);
assert.equal(remote(peer, temp.number).stateOf(TemperatureMeasurementClient).measuredValue, -521);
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
for (let i = 0; presses.length < 9 && i < 100; i++) await delay(50);
assert.deepEqual(presses, [
  ["initial", 1], ["complete", 1], ["initial", 1], ["complete", 1],
  ["initial", 1], ["complete", 2], ["initial", 1], ["long", 1], ["release", 1],
]);
assert.equal(remoteButton.stateOf(SwitchClient).currentPosition, 0);
await controller.close();
await instance.node.close();
const restarted = await bridge({...options, devices:devices.toReversed(), commission:false});
assert.equal(status.paired, true);
assert.equal(status.code, "");
assert.equal(restarted.node.env.get(DeviceCommissioner).windowStatus, WindowNotOpen);
assert.equal(restarted.endpoints.get(devices[0].id).endpoint.number, relay.number);
assert.equal(restarted.endpoints.get(devices[1].id).endpoint.number, temp.number);
assert.equal(restarted.endpoints.get(devices[3].id).endpoint.number, button.number);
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
assert.deepEqual(commands[1], {id:devices[0].id, value:false});
await restarted.report(devices[1].id, 19.05);
await restarted.report(devices[3].id, "double");
const read = () => remote(known, temp.number).stateOf(TemperatureMeasurementClient).measuredValue;
for (let i = 0; (read() !== 1905 || !afterRestart.length) && i < 100; i++) await delay(50);
assert.equal(read(), 1905);
assert.deepEqual(afterRestart, [2]);
await second.close();
await restarted.node.close();
console.log("Virtual Matter IP commissioning, button events, sensor reports and persistent pairing passed.");

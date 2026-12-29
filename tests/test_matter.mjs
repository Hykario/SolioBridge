// Bundle with linux/matter/build.mjs --test. Isolated matter.js IP networks.
import {bridge} from "./bridge.mjs";
import {Network, NetworkSimulator, ServerNode} from "@matter/main";
import {NodeJsEnvironment} from "@matter/nodejs";
import {OnOffClient} from "@matter/main/behaviors/on-off";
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
];
let status;
const commands = [];
const options = {devices, serial:"SolioBridge-test", commission:true, environment:host(1),
  send:event => { if (event.ready) status = event; else commands.push(event); }};
const instance = await bridge(options);
assert.match(status.code, /^\d{11}$/);
assert.equal(status.paired, false);
for (const [i, value] of [false, -5.21, 54.32].entries()) await instance.report(devices[i].id, value);
const [relay, temp, humidity] = devices.map(({id}) => instance.endpoints.get(id).endpoint);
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
await controller.close();
await instance.node.close();
const restarted = await bridge({...options, commission:false});
assert.equal(status.paired, true);
assert.equal(status.code, "");
await restarted.report(devices[0].id, true);
await restarted.report(devices[1].id, 19.04);
const second = await ServerNode.create(controlOptions);
await second.start();
const known = second.peers.get("bridge");
await known.start();
await remote(known, relay.number).commandsOf(OnOffClient).off();
assert.deepEqual(commands[1], {id:devices[0].id, value:false});
await restarted.report(devices[1].id, 19.05);
const read = () => remote(known, temp.number).stateOf(TemperatureMeasurementClient).measuredValue;
for (let i = 0; read() !== 1905 && i < 100; i++) await delay(50);
assert.equal(read(), 1905);
await second.close();
await restarted.node.close();
console.log("Virtual Matter IP commissioning, sensor reports and persistent pairing passed.");

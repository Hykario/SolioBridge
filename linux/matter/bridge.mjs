// A local IP bridge using matter.js. Only the manager talks to MQTT.
import "./config.mjs";
import {Endpoint, Logger, Minutes, ServerNode, VendorId} from "@matter/main";
import {DeviceCommissioner} from "@matter/main/protocol";
import {AggregatorEndpoint} from "@matter/main/endpoints/aggregator";
import {BridgedDeviceBasicInformationServer} from "@matter/main/behaviors/bridged-device-basic-information";
import {SwitchBehavior} from "@matter/main/behaviors/switch";
import {GenericSwitchDevice} from "@matter/main/devices/generic-switch";
import {OnOffPlugInUnitDevice} from "@matter/main/devices/on-off-plug-in-unit";
import {TemperatureSensorDevice} from "@matter/main/devices/temperature-sensor";
import {HumiditySensorDevice} from "@matter/main/devices/humidity-sensor";
import {createHash} from "node:crypto";

Logger.level = "error";
// Zigbee2MQTT sends complete gestures, not raw position changes. ActionSwitch
// reports each gesture once without waiting for another long/multi-press timer.
const Button = SwitchBehavior.with("MomentarySwitch", "MomentarySwitchMultiPress",
  "MomentarySwitchLongPress", "ActionSwitch");
const types = {button:GenericSwitchDevice.with(Button), switch:OnOffPlugInUnitDevice,
  temperature:TemperatureSensorDevice, humidity:HumiditySensorDevice};
const clusters = {temperature:"temperatureMeasurement", humidity:"relativeHumidityMeasurement"};

function gesture(endpoint, action) {
  return endpoint.act(agent => {
    const {events, context} = agent.get(Button);
    events.initialPress.emit({newPosition:1}, context);
    if (action === "hold") {
      events.longPress.emit({newPosition:1}, context);
      events.longRelease.emit({previousPosition:1}, context);
    } else {
      events.multiPressComplete.emit({previousPosition:1, totalNumberOfPressesCounted:action === "double" ? 2 : 1}, context);
    }
  });
}

export async function bridge({devices, serial, commission, send, environment}) {
  const node = await ServerNode.create({
    id:"soliobridge", environment,
    network:{ble:false, port:5540},
    // Removing the last fabric resets and restarts the node. Never let a reset
    // implicitly reopen commissioning with the SDK's extended timeout.
    commissioning:{enabled:false},
    productDescription:{name:"SolioBridge", deviceType:AggregatorEndpoint.deviceType},
    basicInformation:{
      vendorName:"SolioBridge", vendorId:VendorId(0xfff1), productId:0x8000,
      productName:"SolioBridge", serialNumber:serial,
    },
  });
  const aggregator = await node.add(AggregatorEndpoint, {id:"devices"});
  const endpoints = new Map();
  for (const {id, label, type} of devices) {
    // Keep endpoint identity independent of presentation order, MAC and friendly-name changes.
    const uid = createHash("sha256").update(serial + "/" + id).digest("hex").slice(0, 24);
    const descriptor = types[type].with(BridgedDeviceBasicInformationServer);
    const endpoint = await aggregator.add(new Endpoint(descriptor, {
      id:"device-" + uid,
      bridgedDeviceBasicInformation:{nodeLabel:label, serialNumber:uid, uniqueId:uid, reachable:false},
      ...(type === "button" ? {switch:{numberOfPositions:2, currentPosition:0, multiPressMax:2}} :
        clusters[type] ? {[clusters[type]]:{measuredValue:null}} : {}),
    }));
    endpoints.set(id, {type, endpoint});
    if (type === "switch") {
      endpoint.events.onOff.onOff$Changed.on((value, _previous, context) => {
        if (context?.session?.fabric) send({id, value});
      });
    }
  }
  const status = (paired, code = "") => send({ready:true, paired, code});
  node.events.commissioning.commissioned.on(() => status(true));
  node.events.commissioning.decommissioned.on(() => status(false));
  await node.start();
  if (commission && !node.lifecycle.isCommissioned) {
    await node.env.get(DeviceCommissioner).allowBasicCommissioning({
      timeout:Minutes(5), onClose:() => status(node.lifecycle.isCommissioned),
    });
    status(false, node.state.commissioning.pairingCodes.manualPairingCode);
  } else status(node.lifecycle.isCommissioned);
  async function report(id, value) {
    const selected = endpoints.get(id);
    if (!selected) return;
    const {type, endpoint} = selected;
    const reachable = value !== null;
    const data = !reachable || type === "button" ? {} : type === "switch" ? {onOff:{onOff:value}} :
      {[clusters[type]]:{measuredValue:Math.round(100 * value)}};
    await endpoint.set({...data, bridgedDeviceBasicInformation:{reachable}});
    if (type === "button" && ["single", "double", "hold"].includes(value)) await gesture(endpoint, value);
  }
  return {node, report, endpoints};
}

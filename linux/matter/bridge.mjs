// A local IP bridge using matter.js. Only the manager talks to MQTT.
import "./config.mjs";
import {Endpoint, Logger, ServerNode, VendorId} from "@matter/main";
import {AggregatorEndpoint} from "@matter/main/endpoints/aggregator";
import {BridgedDeviceBasicInformationServer} from "@matter/main/behaviors/bridged-device-basic-information";
import {OnOffPlugInUnitDevice} from "@matter/main/devices/on-off-plug-in-unit";
import {TemperatureSensorDevice} from "@matter/main/devices/temperature-sensor";
import {HumiditySensorDevice} from "@matter/main/devices/humidity-sensor";
import {createHash} from "node:crypto";

Logger.level = "error";
const types = {switch:OnOffPlugInUnitDevice, temperature:TemperatureSensorDevice, humidity:HumiditySensorDevice};
const clusters = {temperature:"temperatureMeasurement", humidity:"relativeHumidityMeasurement"};

export async function bridge({devices, serial, commission, send, environment}) {
  const node = await ServerNode.create({
    id:"soliobridge", environment,
    network:{ble:false, port:5540},
    commissioning:{enabled:commission},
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
      ...(type === "switch" ? {} : {[clusters[type]]:{measuredValue:null}}),
    }));
    endpoints.set(id, {type, endpoint});
    if (type === "switch") {
      endpoint.events.onOff.onOff$Changed.on((value, _previous, context) => {
        if (context?.session?.fabric) send({id, value});
      });
    }
  }
  const status = () => send({ready:true, paired:node.lifecycle.isCommissioned,
    code:commission && !node.lifecycle.isCommissioned ? node.state.commissioning.pairingCodes.manualPairingCode : ""});
  node.events.commissioning.commissioned.on(() => send({ready:true, paired:true, code:""}));
  node.events.commissioning.decommissioned.on(() => send({ready:true, paired:false, code:""}));
  await node.start();
  status();
  async function report(id, value) {
    const selected = endpoints.get(id);
    if (!selected) return;
    const {type, endpoint} = selected;
    const reachable = value !== null;
    const data = !reachable ? {} : type === "switch" ? {onOff:{onOff:value}} :
      {[clusters[type]]:{measuredValue:Math.round(100 * value)}};
    await endpoint.set({...data, bridgedDeviceBasicInformation:{reachable}});
  }
  return {node, report, endpoints};
}

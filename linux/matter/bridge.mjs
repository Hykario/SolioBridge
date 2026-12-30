// A local IP bridge using matter.js. Only the manager talks to MQTT.
import "./config.mjs";
import {pairingMatrix} from "./qr.mjs";
import {Endpoint, Logger, Minutes, ServerNode, VendorId} from "@matter/main";
import {DeviceCommissioner} from "@matter/main/protocol";
import {AggregatorEndpoint} from "@matter/main/endpoints/aggregator";
import {BridgedDeviceBasicInformationServer} from "@matter/main/behaviors/bridged-device-basic-information";
import {SwitchBehavior} from "@matter/main/behaviors/switch";
import {OccupancySensingServer} from "@matter/main/behaviors/occupancy-sensing";
import {hsvToXy, miredsToXy} from "@matter/main/behaviors/color-control";
import {ColorControl} from "@matter/main/clusters/color-control";
import {GenericSwitchDevice} from "@matter/main/devices/generic-switch";
import {OnOffPlugInUnitDevice} from "@matter/main/devices/on-off-plug-in-unit";
import {OnOffLightDevice} from "@matter/main/devices/on-off-light";
import {DimmableLightDevice} from "@matter/main/devices/dimmable-light";
import {ExtendedColorLightDevice, ExtendedColorLightRequirements} from "@matter/main/devices/extended-color-light";
import {ContactSensorDevice} from "@matter/main/devices/contact-sensor";
import {OccupancySensorDevice} from "@matter/main/devices/occupancy-sensor";
import {LightSensorDevice} from "@matter/main/devices/light-sensor";
import {TemperatureSensorDevice} from "@matter/main/devices/temperature-sensor";
import {HumiditySensorDevice} from "@matter/main/devices/humidity-sensor";
import {createHash} from "node:crypto";

Logger.level = "error";
// Zigbee2MQTT sends complete gestures, not raw position changes. ActionSwitch
// reports each gesture once without waiting for another long/multi-press timer.
const Button = SwitchBehavior.with("MomentarySwitch", "MomentarySwitchMultiPress",
  "MomentarySwitchLongPress", "ActionSwitch");
const types = {button:GenericSwitchDevice.with(Button), switch:OnOffPlugInUnitDevice,
  light:OnOffLightDevice, dimmable:DimmableLightDevice,
  color:ExtendedColorLightDevice.with(
    ExtendedColorLightRequirements.ColorControlServer.with("Xy", "ColorTemperature", "HueSaturation")),
  contact:ContactSensorDevice, illuminance:LightSensorDevice,
  occupancy:OccupancySensorDevice.with(OccupancySensingServer.with("Other", "OccupancyEvent")),
  temperature:TemperatureSensorDevice, humidity:HumiditySensorDevice};
const clusters = {temperature:"temperatureMeasurement", humidity:"relativeHumidityMeasurement",
  illuminance:"illuminanceMeasurement"};
const {CurrentXAndCurrentY:xy, ColorTemperatureMireds:ct, CurrentHueAndCurrentSaturation:hs} = ColorControl.ColorMode;

function initialState({type, colorTempMin:min = 50, colorTempMax:max = 1000}) {
  if (type === "button") return {switch:{numberOfPositions:2, currentPosition:0, multiPressMax:2}};
  if (clusters[type]) return {[clusters[type]]:{measuredValue:null}};
  if (type === "contact") return {booleanState:{stateValue:false}};
  // The legacy sensor type has no "Other" value. Use its PIR default for unclassified sensors.
  if (type === "occupancy") return {occupancySensing:{occupancy:{occupied:false},
    occupancySensorType:0, occupancySensorTypeBitmap:{pir:true}}};
  if (type !== "dimmable" && type !== "color") return {};
  const levelControl = {currentLevel:254, onLevel:null};
  if (type === "dimmable") return {levelControl};
  // An XY-only lamp can render white via the SDK's 1000–20000 K lookup.
  return {levelControl, colorControl:{colorMode:xy, enhancedColorMode:xy,
    colorTempPhysicalMinMireds:min, colorTempPhysicalMaxMireds:max, coupleColorTempToLevelMinMireds:min,
    colorTemperatureMireds:Math.min(max, Math.max(min, 250))}};
}

function colorCommand(state, nativeTemp) {
  const {colorMode, colorTemperatureMireds, currentX, currentY, currentHue, currentSaturation} = state;
  if (colorMode === ct && nativeTemp) return {colorTemp:colorTemperatureMireds};
  const [x, y] = colorMode === xy ? [currentX / 65536, currentY / 65536] :
    colorMode === ct ? miredsToXy(colorTemperatureMireds) : hsvToXy(currentHue * 360 / 254, currentSaturation / 254);
  return {color:{x, y}};
}

function forwardCommands(endpoint, {id, type, colorTempMin}, send) {
  if (!endpoint.events.onOff) return;
  // One controller command may change power and level or several color attributes.
  // Wait for the complete transaction and ignore local Zigbee reports.
  const pending = new WeakMap();
  function watch(event, field) {
    event.on((value, _previous, context) => {
      if (!context?.session?.fabric) return;
      if (type === "switch") return send({id, value});
      const {transaction} = context;
      let update = pending.get(transaction);
      if (!update) {
        update = {};
        pending.set(transaction, update);
        transaction.onClose(() => send({id, value:update}));
      }
      if (field) update[field] = value;
      else Object.assign(update, colorCommand(endpoint.state.colorControl, colorTempMin !== undefined));
    });
  }
  watch(endpoint.events.onOff.onOff$Changed, "on");
  if (endpoint.events.levelControl) watch(endpoint.events.levelControl.currentLevel$Changed, "brightness");
  if (type === "color") {
    for (const key of ["colorMode", "currentX", "currentY", "currentHue", "currentSaturation", "colorTemperatureMireds"]) {
      watch(endpoint.events.colorControl[key + "$Changed"]);
    }
  }
}

const coordinate = value => Math.min(0xfeff, Math.round(65536 * value));
function reportState(type, value) {
  if (value === null || type === "button") return {};
  if (type === "switch") return {onOff:{onOff:value}};
  if (type === "contact") return {booleanState:{stateValue:value}};
  if (type === "occupancy") return {occupancySensing:{occupancy:{occupied:value}}};
  if (clusters[type]) {
    // Matter reserves zero for below range and encodes lux logarithmically.
    const measuredValue = type === "illuminance" ?
      (value < 1 ? 0 : Math.min(0xfffe, 1 + Math.round(10000 * Math.log10(value)))) : Math.round(100 * value);
    return {[clusters[type]]:{measuredValue}};
  }
  const {on, brightness, color, colorTemp} = value;
  const data = {};
  if (on !== undefined) data.onOff = {onOff:on};
  if (brightness !== undefined) data.levelControl = {currentLevel:Math.max(1, brightness)};
  if (color) data.colorControl = {colorMode:xy, enhancedColorMode:xy,
    currentX:coordinate(color.x), currentY:coordinate(color.y)};
  else if (value.hs) data.colorControl = {colorMode:hs, enhancedColorMode:hs,
    currentHue:Math.round(value.hs.hue * 254 / 360), currentSaturation:Math.round(value.hs.saturation * 254 / 100)};
  else if (colorTemp !== undefined) data.colorControl = {colorMode:ct, enhancedColorMode:ct,
    colorTemperatureMireds:colorTemp};
  return data;
}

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
  for (const device of devices) {
    const {id, label, type} = device;
    // Keep endpoint identity independent of presentation order, MAC and friendly-name changes.
    const uid = createHash("sha256").update(serial + "/" + id).digest("hex").slice(0, 24);
    const descriptor = types[type].with(BridgedDeviceBasicInformationServer);
    const endpoint = await aggregator.add(new Endpoint(descriptor, {
      id:"device-" + uid,
      bridgedDeviceBasicInformation:{nodeLabel:label, serialNumber:uid, uniqueId:uid, reachable:false},
      ...initialState(device),
    }));
    endpoints.set(id, {type, endpoint});
    forwardCommands(endpoint, device, send);
  }
  const status = (paired, code = "", qr = "") => send({ready:true, paired, code, qr});
  node.events.commissioning.commissioned.on(() => status(true));
  node.events.commissioning.decommissioned.on(() => status(false));
  await node.start();
  if (commission && !node.lifecycle.isCommissioned) {
    await node.env.get(DeviceCommissioner).allowBasicCommissioning({
      timeout:Minutes(5), onClose:() => status(node.lifecycle.isCommissioned),
    });
    const {manualPairingCode, qrPairingCode} = node.state.commissioning.pairingCodes;
    status(false, manualPairingCode, pairingMatrix(qrPairingCode));
  } else status(node.lifecycle.isCommissioned);
  async function report(id, value) {
    const selected = endpoints.get(id);
    if (!selected) return;
    const {type, endpoint} = selected;
    const reachable = value !== null;
    const data = reportState(type, value);
    await endpoint.set({...data, bridgedDeviceBasicInformation:{reachable}});
    if (type === "button" && ["single", "double", "hold"].includes(value)) await gesture(endpoint, value);
  }
  return {node, report, endpoints};
}

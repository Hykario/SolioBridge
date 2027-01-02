"use strict";

window.createCpuPower = ({ $, put, send }) => {
  const mode = $("cpuMode"), rate = $("cpuRate");
  let saved;
  function preview() {
    const manual = mode.value === "manual";
    $("cpuRateField").hidden = !manual;
    $("cpuRange").hidden = manual;
    if (manual) return;
    const [min, max] = saved.ranges[mode.value];
    const text = mode.value === "performance" ? tr("Fixed") + " · " + max :
      tr("Automatic scaling") + " · " + min + "–" + max;
    put("cpuRange", text + " MHz");
  }
  mode.onchange = preview;
  $("saveCpu").onclick = async () => {
    const data = { action: "cpu", mode: mode.value };
    if (data.mode === "manual") data.mhz = Number(rate.value);
    if (!await send(data) && saved) {
      mode.value = saved.mode;
      rate.value = String(saved.mhz ?? saved.rates.at(-1));
      preview();
    }
  };
  return cpu => {
    $("cpuPower").hidden = !cpu;
    if (!cpu) { saved = undefined; return; }
    $("cpuError").hidden = !cpu.failed;
    $("cpuStartup").hidden = cpu.running || cpu.failed || cpu.mode === "performance";
    // Routine status refreshes must preserve an unsaved selection.
    const changed = !saved || saved.rates.join() !== cpu.rates.join();
    if (changed) rate.replaceChildren(...cpu.rates.map(mhz => new Option(mhz + " MHz", mhz)));
    if (changed || saved.mode !== cpu.mode || saved.mhz !== cpu.mhz) {
      mode.value = cpu.mode;
      rate.value = String(cpu.mhz ?? cpu.rates.at(-1));
    }
    saved = cpu;
    preview();
  };
};

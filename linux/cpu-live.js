"use strict";

window.createCpuLive = ({ $, put, session, cpuReadings }) => {
  const chart = $("cpuChart");
  const percent = new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 });
  let controller, timer;

  function plot(samples, column, max, stroke, fill) {
    let path = "", area = "", segment = "", start, end;
    function finish() {
      if (!segment) return;
      path += segment;
      if (fill) area += segment + "L" + end + " 120H" + start + "Z";
      segment = "";
    }
    for (const sample of samples) {
      const age = sample[0], value = sample[column];
      if (!Number.isFinite(value) || value < 0 || value > max || !Number.isFinite(age) || age < 0 || age > 60000) {
        finish();
        continue;
      }
      end = (600 - age / 100).toFixed(2);
      if (!segment) start = end;
      segment += (segment ? "L" : "M") + end + " " + (120 - 120 * value / max).toFixed(2);
    }
    finish();
    stroke.setAttribute("d", path);
    fill?.setAttribute("d", area);
  }

  function draw({ current, samples = [], temp } = {}) {
    const [, load, avg] = samples.at(-1) ?? [];
    const frequency = value => Number.isFinite(value) ? value + " MHz" : "—";
    const busy = Number.isFinite(load) ? percent.format(load) : null;
    put("cpuAverage", frequency(avg));
    put("cpuCurrent", frequency(current));
    put("cpuLoad", busy === null ? "—" : busy + "%");
    plot(samples, 2, 1500, $("clockLine"), $("clockArea"));
    plot(samples, 1, 100, $("loadLine"));
    cpuReadings(load ?? null, temp, busy);
  }

  async function poll(signal) {
    const start = performance.now();
    try {
      const response = await fetch("/cpu-live", { signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]) });
      if (response.status === 401 && !signal.aborted) return location.reload();
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!signal.aborted) draw(data);
    } catch {
      if (!signal.aborted) draw();
    }
    if (!signal.aborted) timer = setTimeout(() => poll(signal), Math.max(250, 1000 - (performance.now() - start)));
  }

  function sync() {
    const host = session.tab === "general" ? $("powerChart") : session.tab === "diagnostics" && $("resourceChart");
    if (!host || !session.online || session.setupOnly || document.hidden || $("cpuPower").hidden) {
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
      chart.hidden = true;
      return;
    }
    if (chart.parentNode !== host) host.append(chart);
    if (controller) return;
    controller = new AbortController();
    chart.hidden = false;
    draw();
    poll(controller.signal);
  }
  document.addEventListener("visibilitychange", sync);
  return { sync, active: () => !!controller };
};

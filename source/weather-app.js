"use strict";
/* =========================================================================
   ATMOS° — data, UI, interaction. Renderer lives in weather-scene.js.
   Open-Meteo forecast + geocoding, no API key.
   ========================================================================= */
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const pad2 = n => String(n).padStart(2, "0");
  const D2R = Math.PI / 180;
  const API = "https://api.open-meteo.com/v1/forecast";
  const GEO = "https://geocoding-api.open-meteo.com/v1/search";
  const REVERSE = "https://api.bigdatacloud.net/data/reverse-geocode-client";
  const REFRESH_MS = 10 * 60 * 1000;
  const FETCH_TIMEOUT = 14000;
  const STORE_PLACE = "atmos.place.v1";

  const DEFAULT_PLACE = {
    name: "上海",
    admin1: "上海市",
    country: "中国",
    latitude: 31.2304,
    longitude: 121.4737,
    timezone: "Asia/Shanghai"
  };

  const params = new URLSearchParams(location.search);
  const forcedDemo = params.get("demo");
  const debugOnce = params.has("once");
  const forcedHour = params.has("hour") ? clamp(parseInt(params.get("hour"), 10) || 0, 0, 23) : null;

  const state = {
    place: loadPlace(),
    env: null,
    chart: null,
    hourly: null,
    daily: null,
    currentTime: null,
    demo: false,
    demoReason: "",
    live: false,
    loading: true,
    tab: "rain",
    labels: true,
    autoOrbit: !params.has("still"),
    view: 0,
    fetchedAt: 0,
    nextRefresh: 0,
    refreshing: false,
    demoMode: !!forcedDemo,
    demoKind: forcedDemo || "rain",
    demoHour: forcedHour,
    formatters: null,
    lastClock: 0,
    lastEnvUI: 0
  };

  let scene = null;
  let dropLayer = null;
  let markerEls = {};
  let toastTimer = 0;
  let searchTimer = 0;
  let searchSeq = 0;
  let lastFrame = 0;
  const perf = { ema: 16.7, frames: 0, lastAdjust: 0, scale: 1, fps: 60, sampleStart: performance.now() };

  /* ------------------------------------------------------------------ */
  /* helpers                                                             */
  /* ------------------------------------------------------------------ */
  function loadPlace() {
    try {
      const raw = localStorage.getItem(STORE_PLACE);
      if (!raw) return { ...DEFAULT_PLACE };
      const p = JSON.parse(raw);
      if (!Number.isFinite(+p.latitude) || !Number.isFinite(+p.longitude)) return { ...DEFAULT_PLACE };
      return {
        name: String(p.name || "上海"),
        admin1: String(p.admin1 || ""),
        country: String(p.country || ""),
        latitude: +p.latitude,
        longitude: +p.longitude,
        timezone: String(p.timezone || "Asia/Shanghai")
      };
    } catch (e) {
      return { ...DEFAULT_PLACE };
    }
  }

  function savePlace() {
    try { localStorage.setItem(STORE_PLACE, JSON.stringify(state.place)); } catch (e) {}
  }

  function getNow() {
    const d = new Date();
    if (state.demoHour != null) d.setHours(state.demoHour, 0, 0, 0);
    return d;
  }

  function isoLocal(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:00`;
  }

  function makeFormatters(tz) {
    try {
      return {
        clock: new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }),
        hm: new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
        date: new Intl.DateTimeFormat("zh-CN", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" })
      };
    } catch (e) {
      return {
        clock: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }),
        hm: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
        date: new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" })
      };
    }
  }

  function ensureFormatters() {
    const tz = state.place.timezone || "Asia/Shanghai";
    if (!state.formatters || state.formatters.tz !== tz) {
      const f = makeFormatters(tz);
      f.tz = tz;
      state.formatters = f;
    }
    return state.formatters;
  }

  function parts(fmt, d) {
    const out = {};
    try {
      for (const p of fmt.formatToParts(d)) out[p.type] = p.value;
    } catch (e) {}
    return out;
  }

  function formatClock(d) {
    const p = parts(ensureFormatters().clock, d);
    return { hm: `${p.hour || "--"}:${p.minute || "--"}`, ss: p.second || "--" };
  }

  function formatDate(d) {
    const p = parts(ensureFormatters().date, d);
    return {
      date: `${p.year || "----"}.${p.month || "--"}.${p.day || "--"}`,
      weekday: p.weekday || ""
    };
  }

  function formatHM(d) {
    const p = parts(ensureFormatters().hm, d);
    return `${p.hour || "--"}:${p.minute || "--"}`;
  }

  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function setHTML(id, html) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  }

  function showToast(msg, ms = 3200) {
    if (debugOnce) return;
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("on"), ms);
  }

  function fatal(msg) {
    const el = $("#err");
    if (el) {
      el.style.display = "grid";
      el.textContent = msg;
    }
    const ld = $("#loading");
    if (ld) ld.classList.add("gone");
  }

  async function getJSON(url, timeout = FETCH_TIMEOUT) {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctrl.signal, mode: "cors", headers: { Accept: "application/json" }, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(tid);
    }
  }

  /* ------------------------------------------------------------------ */
  /* weather codes                                                       */
  /* ------------------------------------------------------------------ */
  const WX = {
    0: ["晴", "CLEAR", "clear"],
    1: ["大致晴朗", "MOSTLY CLEAR", "clear"],
    2: ["多云", "PARTLY CLOUDY", "cloud"],
    3: ["阴", "OVERCAST", "cloud"],
    45: ["雾", "FOG", "fog"],
    48: ["冻雾", "RIME FOG", "fog"],
    51: ["小毛毛雨", "LIGHT DRIZZLE", "rain"],
    53: ["毛毛雨", "DRIZZLE", "rain"],
    55: ["强毛毛雨", "DENSE DRIZZLE", "rain"],
    56: ["冻毛毛雨", "FREEZING DRIZZLE", "rain"],
    57: ["强冻毛毛雨", "DENSE FREEZING DRIZZLE", "rain"],
    61: ["小雨", "LIGHT RAIN", "rain"],
    63: ["中雨", "RAIN", "rain"],
    65: ["大雨", "HEAVY RAIN", "rain"],
    66: ["冻雨", "FREEZING RAIN", "rain"],
    67: ["强冻雨", "HEAVY FREEZING RAIN", "rain"],
    71: ["小雪", "LIGHT SNOW", "snow"],
    73: ["中雪", "SNOW", "snow"],
    75: ["大雪", "HEAVY SNOW", "snow"],
    77: ["米雪", "SNOW GRAINS", "snow"],
    80: ["小阵雨", "LIGHT SHOWERS", "rain"],
    81: ["阵雨", "SHOWERS", "rain"],
    82: ["强阵雨", "VIOLENT SHOWERS", "rain"],
    85: ["小阵雪", "SNOW SHOWERS", "snow"],
    86: ["强阵雪", "HEAVY SNOW SHOWERS", "snow"],
    95: ["雷暴", "THUNDERSTORM", "storm"],
    96: ["雷暴伴冰雹", "THUNDERSTORM + HAIL", "storm"],
    99: ["强雷暴冰雹", "SEVERE THUNDERSTORM", "storm"]
  };

  function weatherInfo(code) {
    const c = Number(code);
    const row = WX[c] || ["未知天气", "UNKNOWN", "cloud"];
    return { code: c, zh: row[0], en: row[1], group: row[2] };
  }

  function uvInfo(uv) {
    const v = num(uv);
    if (v < 0.5) return { label: "无", cls: "" };
    if (v < 3) return { label: "低", cls: "" };
    if (v < 6) return { label: "中等", cls: "mid" };
    if (v < 8) return { label: "高", cls: "high" };
    if (v < 11) return { label: "很高", cls: "high" };
    return { label: "极高", cls: "extreme" };
  }

  function windName(deg) {
    const dirs = ["北", "东北偏北", "东北", "东北偏东", "东", "东南偏东", "东南", "东南偏南", "南", "西南偏南", "西南", "西南偏西", "西", "西北偏西", "西北", "西北偏北"];
    return dirs[Math.round(((num(deg) % 360) + 360) % 360 / 22.5) % 16];
  }

  /* ------------------------------------------------------------------ */
  /* Open-Meteo                                                          */
  /* ------------------------------------------------------------------ */
  function forecastUrl(place) {
    const q = new URLSearchParams({
      latitude: String(place.latitude),
      longitude: String(place.longitude),
      current: "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,showers,snowfall,weather_code,cloud_cover,pressure_msl,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m",
      hourly: "temperature_2m,relative_humidity_2m,precipitation,precipitation_probability,rain,showers,snowfall,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,uv_index,shortwave_radiation,direct_radiation,diffuse_radiation,weather_code,is_day,visibility",
      daily: "sunrise,sunset,uv_index_max,precipitation_sum,daylight_duration",
      timezone: "auto",
      forecast_days: "2",
      temperature_unit: "celsius",
      wind_speed_unit: "ms",
      precipitation_unit: "mm"
    });
    return `${API}?${q.toString()}`;
  }

  function findHourIndex(times, iso) {
    if (!Array.isArray(times) || !times.length) return 0;
    const hour = iso ? String(iso).slice(0, 13) : "";
    if (hour) {
      const i = times.findIndex(t => t.slice(0, 13) === hour);
      if (i >= 0) return i;
      const j = times.findIndex(t => t >= hour);
      if (j >= 0) return j;
    }
    return 0;
  }

  function normalizeForecast(j) {
    const cur = j.current || {};
    const hourly = j.hourly || {};
    const daily = j.daily || {};
    const times = Array.isArray(hourly.time) ? hourly.time : [];
    const idx = findHourIndex(times, cur.time);
    const at = (arr, i) => (Array.isArray(arr) ? num(arr[i], 0) : 0);
    const code = cur.weather_code ?? hourly.weather_code?.[idx] ?? 0;
    const info = weatherInfo(code);
    const temp = num(cur.temperature_2m, at(hourly.temperature_2m, idx));
    const precipNow = num(cur.precipitation, 0);
    const hourlyRain = at(hourly.precipitation, idx);
    const rainRate = Math.max(precipNow * 4, hourlyRain);
    const cloud = clamp(num(cur.cloud_cover, at(hourly.cloud_cover, idx)), 0, 100);
    const cloudLow = clamp(at(hourly.cloud_cover_low, idx), 0, 100);
    const cloudMid = clamp(at(hourly.cloud_cover_mid, idx), 0, 100);
    const cloudHigh = clamp(at(hourly.cloud_cover_high, idx), 0, 100);
    const uv = Math.max(0, at(hourly.uv_index, idx));
    const shortwave = Math.max(0, at(hourly.shortwave_radiation, idx));
    const isDay = Number(cur.is_day) === 1;
    const snow = info.group === "snow" || (temp <= 1.2 && rainRate > 0.02);
    const storm = info.group === "storm";
    const rainNext = at(hourly.precipitation, idx + 1);
    const rainTotal = Array.isArray(hourly.precipitation)
      ? hourly.precipitation.slice(idx + 1, idx + 25).reduce((s, v) => s + num(v), 0)
      : 0;
    const take = arr => (Array.isArray(arr) ? arr.slice(idx, idx + 24).map(v => num(v, 0)) : new Array(24).fill(0));
    const chart = {
      labels: times.slice(idx, idx + 24).map(t => String(t).slice(11, 16)),
      rain: take(hourly.precipitation),
      cloud: take(hourly.cloud_cover),
      cloudLow: take(hourly.cloud_cover_low),
      cloudMid: take(hourly.cloud_cover_mid),
      cloudHigh: take(hourly.cloud_cover_high),
      uv: take(hourly.uv_index),
      light: take(hourly.shortwave_radiation),
      temp: take(hourly.temperature_2m),
      rainChance: take(hourly.precipitation_probability)
    };
    while (chart.labels.length < 24) {
      const n = chart.labels.length;
      chart.labels.push(`${pad2((idx + n) % 24)}:00`);
    }
    const dailyRain = Array.isArray(daily.precipitation_sum) ? num(daily.precipitation_sum[0], 0) : 0;
    const uvMax = Array.isArray(daily.uv_index_max) ? num(daily.uv_index_max[0], 0) : 0;
    const env = {
      temp,
      apparent: num(cur.apparent_temperature, temp),
      humidity: clamp(num(cur.relative_humidity_2m, 0), 0, 100),
      precipitation: precipNow,
      rainRate,
      rainNext,
      rainTotal24: rainTotal,
      dailyRain,
      cloud,
      cloudLow,
      cloudMid,
      cloudHigh,
      uv,
      uvMax,
      shortwave,
      isDay,
      code,
      condition: info.zh,
      conditionEn: info.en,
      group: info.group,
      storm,
      snow,
      windSpeed: num(cur.wind_speed_10m, 0),
      windDir: num(cur.wind_direction_10m, 0),
      windGust: num(cur.wind_gusts_10m, 0),
      pressure: num(cur.pressure_msl, 0),
      visibility: Math.max(0, at(hourly.visibility, idx)),
      sunrise: Array.isArray(daily.sunrise) ? daily.sunrise[0] : "",
      sunset: Array.isArray(daily.sunset) ? daily.sunset[0] : ""
    };
    const place = {
      ...state.place,
      latitude: num(j.latitude, state.place.latitude),
      longitude: num(j.longitude, state.place.longitude),
      timezone: j.timezone || state.place.timezone || "Asia/Shanghai"
    };
    return {
      place,
      env,
      chart,
      hourly: {
        time: times,
        precipitation: hourly.precipitation || [],
        temperature_2m: hourly.temperature_2m || [],
        uv_index: hourly.uv_index || [],
        shortwave_radiation: hourly.shortwave_radiation || []
      },
      daily,
      currentTime: cur.time || "",
      fetchedAt: Date.now(),
      demo: false
    };
  }

  /* ------------------------------------------------------------------ */
  /* demo / fallback                                                     */
  /* ------------------------------------------------------------------ */
  function buildDemo(kind = "rain") {
    const base = getNow();
    base.setMinutes(0, 0, 0);
    const times = [];
    for (let i = 0; i < 48; i++) {
      const t = new Date(base.getTime() + i * 3600 * 1000);
      times.push(isoLocal(t));
    }
    const k = ["snow", "day", "night", "fog", "storm"].includes(kind) ? kind : "rain";
    const rainCurve = [5.8, 6.4, 5.1, 3.6, 2.1, 1.2, 0.6, 0.3, 0.2, 0.1, 0.1, 0, 0, 0, 0, 0, 0, 0, 0.2, 0.5, 0.9, 1.4, 1.1, 0.7, 0.4, 0.2, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const tempCurve = [18.4, 18.1, 17.8, 17.5, 17.2, 17.0, 16.9, 17.2, 18.0, 19.1, 20.2, 21.2, 22.1, 22.8, 23.2, 23.4, 23.1, 22.5, 21.8, 21.0, 20.2, 19.5, 19.0, 18.6, 18.2, 17.9, 17.6, 17.3, 17.0, 16.8, 16.6, 16.5, 16.8, 17.4, 18.2, 19.0, 19.8, 20.5, 21.0, 21.4, 21.6, 21.4, 20.9, 20.2, 19.5, 18.9, 18.4, 18.0];
    const isNight = k === "night";
    const snowy = k === "snow";
    const rain = times.map((t, i) => (k === "rain" || k === "storm" || snowy ? rainCurve[i] * (snowy ? 0.52 : k === "storm" ? 1.65 : 1) : 0));
    const cloudBase = k === "rain" || k === "storm" || k === "fog" || snowy ? 94 : k === "night" ? 14 : 38;
    const cloud = times.map((t, i) => clamp(cloudBase + Math.sin(i * 0.42) * (k === "rain" || snowy ? 5 : 12) + (i < 7 && (k === "rain" || snowy) ? 4 : 0), 0, 100));
    const cloudLow = cloud.map(v => clamp(v * (k === "rain" ? 0.82 : 0.34), 0, 100));
    const cloudMid = cloud.map((v, i) => clamp(v * 0.55 + Math.sin(i * 0.7) * 7, 0, 100));
    const cloudHigh = cloud.map((v, i) => clamp(v * 0.32 + Math.cos(i * 0.55) * 9, 0, 100));
    const daylight = h => {
      const x = (h - 6.1) / 12.2;
      return Math.sin(clamp(x, 0, 1) * Math.PI);
    };
    const uv = times.map((t, i) => {
      const h = (base.getHours() + i) % 24;
      if (isNight) return 0;
      return Math.max(0, daylight(h) * (k === "day" ? 8.2 : k === "snow" ? 0.55 : 2.2) - (k === "rain" ? 0.5 : 0));
    });
    const light = times.map((t, i) => {
      const h = (base.getHours() + i) % 24;
      if (isNight) return 0;
      return Math.max(0, daylight(h) * (k === "day" ? 880 : k === "snow" ? 170 : 310) * (1 - cloud[i] / 190));
    });
    const idx = 0;
    const code = k === "rain" ? 63 : k === "storm" ? 95 : k === "fog" ? 45 : k === "snow" ? 73 : k === "day" ? 2 : 0;
    const info = weatherInfo(code);
    const rainRate = k === "rain" || k === "storm" || snowy ? rain[idx] : 0;
    const env = {
      temp: k === "rain" ? 18.4 : k === "snow" ? -3.4 : k === "night" ? 16.1 : 22.6,
      apparent: k === "rain" ? 17.6 : k === "snow" ? -7.1 : k === "night" ? 15.2 : 22.1,
      humidity: k === "rain" ? 89 : k === "snow" ? 84 : k === "night" ? 61 : 54,
      precipitation: rainRate / 4,
      rainRate,
      rainNext: rain[1],
      rainTotal24: rain.slice(1, 25).reduce((s, v) => s + v, 0),
      dailyRain: rr(k === "rain" ? 28.6 : k === "snow" ? 9.8 : 0),
      cloud: cloud[idx],
      cloudLow: cloudLow[idx],
      cloudMid: cloudMid[idx],
      cloudHigh: cloudHigh[idx],
      uv: uv[idx],
      uvMax: k === "rain" ? 2.2 : k === "snow" ? 0.6 : k === "night" ? 0 : 7.6,
      shortwave: light[idx],
      isDay: k === "night" ? false : k === "day" ? true : daylight(base.getHours()) > 0.02,
      code,
      condition: info.zh,
      conditionEn: info.en,
      group: info.group,
      storm: k === "storm",
      snow: snowy,
      windSpeed: k === "storm" ? 8.5 : k === "rain" ? 3.4 : k === "snow" ? 4.1 : k === "fog" ? 0.8 : 1.8,
      windDir: 135,
      windGust: k === "rain" ? 5.2 : k === "snow" ? 6.4 : 3.1,
      pressure: 1008,
      visibility: k === "fog" ? 650 : k === "storm" ? 3200 : k === "rain" ? 4200 : k === "snow" ? 2600 : 18000,
      sunrise: times[0].slice(0, 11) + "06:11",
      sunset: times[0].slice(0, 11) + "17:42"
    };
    const chart = {
      labels: times.slice(0, 24).map(t => t.slice(11, 16)),
      rain: rain.slice(0, 24),
      cloud: cloud.slice(0, 24),
      cloudLow: cloudLow.slice(0, 24),
      cloudMid: cloudMid.slice(0, 24),
      cloudHigh: cloudHigh.slice(0, 24),
      uv: uv.slice(0, 24),
      light: light.slice(0, 24),
      temp: tempCurve.slice(0, 24),
      rainChance: rain.slice(0, 24).map(v => Math.min(100, v * 14))
    };
    return {
      place: { ...state.place },
      env,
      chart,
      hourly: { time: times, precipitation: rain, temperature_2m: tempCurve, uv_index: uv, shortwave_radiation: light },
      daily: { precipitation_sum: [env.dailyRain], uv_index_max: [env.uvMax] },
      currentTime: times[0],
      fetchedAt: Date.now(),
      demo: true,
      demoReason: state.demoMode ? "预览数据" : "网络不可用"
    };
  }

  function rr(v) {
    return Math.round(v * 10) / 10;
  }

  /* ------------------------------------------------------------------ */
  /* data apply                                                          */
  /* ------------------------------------------------------------------ */
  function applyData(d) {
    const wasDemo = state.demo;
    state.place = {
      ...state.place,
      ...d.place,
      name: d.place.name || state.place.name,
      admin1: d.place.admin1 || state.place.admin1 || "",
      country: d.place.country || state.place.country || ""
    };
    state.env = d.env;
    state.chart = d.chart;
    state.hourly = d.hourly;
    state.daily = d.daily;
    state.currentTime = d.currentTime;
    state.demo = !!d.demo;
    state.demoReason = d.demoReason || "";
    state.fetchedAt = d.fetchedAt || Date.now();
    state.live = !state.demo;
    state.loading = false;
    savePlace();
    ensureFormatters();
    if (scene) {
      scene.setPlace(state.place);
      scene.setEnvironment(state.env);
      if (state.demoMode && scene.snapEnvironment) scene.snapEnvironment();
    }
    renderWeatherUI();
    setLiveStatus();
    if (state.demo && !wasDemo) showToast(`已载入示例数据 · ${state.demoReason}`, 4200);
    if (state.demo) state.demoReason = d.demoReason || state.demoReason;
  }

  async function refreshWeather(initial = false) {
    if (state.refreshing) return;
    state.refreshing = true;
    if (!initial) setLiveStatus("loading");
    try {
      if (state.demoMode) {
        const d = buildDemo(state.demoKind);
        applyData(d);
      } else {
        const json = await getJSON(forecastUrl(state.place));
        if (!json || !json.current) throw new Error("无效的天气响应");
        const d = normalizeForecast(json);
        d.place.name = state.place.name;
        d.place.admin1 = state.place.admin1 || d.place.admin1;
        d.place.country = state.place.country || d.place.country;
        applyData(d);
        if (!initial && state.env) showToast(`天气已更新 · ${formatHM(new Date())}`);
      }
    } catch (err) {
      const d = buildDemo("rain");
      d.place = { ...state.place };
      d.demoReason = "网络不可用";
      applyData(d);
      if (!initial) showToast("刷新失败，已切换到示例数据", 3600);
    } finally {
      state.refreshing = false;
      state.nextRefresh = Date.now() + REFRESH_MS;
      setLiveStatus();
    }
  }

  function setLiveStatus(force) {
    const pill = $("#livePill");
    const text = $("#liveText");
    if (!pill || !text) return;
    pill.classList.remove("loading", "demo", "bad");
    if (force === "loading" || (state.refreshing && !state.env)) {
      pill.classList.add("loading");
      text.textContent = "连接中";
      pill.title = "正在请求 Open-Meteo 实时数据";
    } else if (state.demo) {
      pill.classList.add("demo");
      text.textContent = "示例数据";
      pill.title = state.demoReason || "示例数据";
    } else if (state.env) {
      text.textContent = "实时数据";
      pill.title = "Open-Meteo · 10 分钟自动刷新";
    } else {
      pill.classList.add("bad");
      text.textContent = "等待数据";
    }
  }

  /* ------------------------------------------------------------------ */
  /* UI render                                                           */
  /* ------------------------------------------------------------------ */
  function renderWeatherUI() {
    const e = state.env;
    if (!e) return;
    state.lastEnvUI = performance.now();
    const rainPct = clamp(e.rainRate / 20 * 100, 0, 100);
    const cloudPct = clamp(e.cloud, 0, 100);
    const uvPct = clamp(e.uv / 12 * 100, 0, 100);
    const lightPct = clamp(e.shortwave / 1000 * 100, 0, 100);

    setText("rainVal", Number(e.rainRate || 0).toFixed(1));
    setText("rainDay", Number(e.dailyRain || 0).toFixed(1));
    setText("rainNext", Number(e.rainNext || 0).toFixed(1));
    setText("cloudVal", Math.round(e.cloud));
    setText("cloudLow", `${Math.round(e.cloudLow)}%`);
    setText("cloudMid", `${Math.round(e.cloudMid)}%`);
    setText("cloudHigh", `${Math.round(e.cloudHigh)}%`);
    setText("uvVal", Number(e.uv || 0).toFixed(1));
    setText("uvMax", Number(e.uvMax || 0).toFixed(1));
    const ui = uvInfo(e.uv);
    const uvEl = $("#uvLevel");
    if (uvEl) {
      uvEl.textContent = ui.label;
      uvEl.className = `uv-level ${ui.cls}`;
    }
    setText("lightVal", Math.round(e.shortwave || 0));
    setText("luxVal", Math.round((e.shortwave || 0) * 0.12));
    setText("dayState", e.isDay ? (e.shortwave < 70 ? "低照度" : "白天") : "夜间");

    const meter = (id, pct) => {
      const el = document.getElementById(id);
      if (el) el.style.width = `${pct.toFixed(1)}%`;
    };
    meter("rainMeter", rainPct);
    meter("cloudMeter", cloudPct);
    meter("uvMeter", uvPct);
    meter("lightMeter", lightPct);

    const seg = (id, value) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.style.flexGrow = String(1 + value / 18);
      el.style.opacity = String(0.28 + value / 155);
    };
    seg("segLow", e.cloudLow);
    seg("segMid", e.cloudMid);
    seg("segHigh", e.cloudHigh);

    setText("condition", e.condition || "—");
    setText("temp", String(Math.round(e.temp)));
    setText("localMeta", `体感 ${Math.round(e.apparent)}° · 湿度 ${Math.round(e.humidity)}% · ${windName(e.windDir)}风 ${Number(e.windSpeed).toFixed(1)} m/s`);
    setText("mRain", Number(e.rainRate || 0).toFixed(1));
    setText("mCloud", String(Math.round(e.cloud)));
    setText("mUV", Number(e.uv || 0).toFixed(1));
    setText("mLight", String(Math.round(e.shortwave || 0)));
    setText("placeBtn", state.place.name);
    setText("trendZone", `${state.place.name} · 24H`);
    if (state.demo) {
      setText("dataTime", "示例数据");
    } else {
      setText("dataTime", formatHM(new Date(state.fetchedAt)));
    }
    updateMarkerText();
    drawChart();
    updateRefreshLabel();
    document.title = `${Math.round(e.temp)}° ${e.condition} · ${state.place.name} — ATMOS° 实时天气`;
  }

  function updateRefreshLabel() {
    if (!state.nextRefresh) {
      setText("refreshIn", "--:--");
      return;
    }
    const left = Math.max(0, state.nextRefresh - Date.now());
    const m = Math.floor(left / 60000);
    const s = Math.floor(left % 60000 / 1000);
    setText("refreshIn", `${pad2(m)}:${pad2(s)}`);
  }

  /* ------------------------------------------------------------------ */
  /* chart                                                               */
  /* ------------------------------------------------------------------ */
  const CHART_META = {
    rain: { color: "#6fd3ff", unit: "mm/h", key: "rain", fill: ["rgba(111,211,255,.30)", "rgba(111,211,255,0)"] },
    cloud: { color: "#c7d8e4", unit: "%", key: "cloud", fill: ["rgba(199,216,228,.22)", "rgba(199,216,228,0)"] },
    uv: { color: "#b995ff", unit: "UVI", key: "uv", fill: ["rgba(185,149,255,.28)", "rgba(185,149,255,0)"] }
  };

  function chartData() {
    return state.chart || { labels: [], rain: [], cloud: [], uv: [] };
  }

  function drawChart() {
    const cv = $("#chart");
    if (!cv) return;
    const box = cv.getBoundingClientRect();
    if (box.width < 20 || box.height < 20) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(box.width * dpr);
    const H = Math.round(box.height * dpr);
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
    }
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, box.width, box.height);
    const w = box.width;
    const h = box.height;
    const meta = CHART_META[state.tab];
    const data = chartData();
    const vals = (data[meta.key] || []).slice(0, 24).map(v => num(v));
    while (vals.length < 24) vals.push(0);
    const labels = (data.labels || []).slice(0, 24);
    const padL = 3;
    const padR = 5;
    const padT = 12;
    const padB = 17;
    const iw = w - padL - padR;
    const ih = h - padT - padB;
    const maxRaw = Math.max(...vals, state.tab === "rain" ? 1 : state.tab === "cloud" ? 40 : 2);
    const max = state.tab === "rain" ? Math.max(2, Math.ceil(maxRaw / 2) * 2) : state.tab === "cloud" ? 100 : Math.max(2, Math.ceil(maxRaw + 0.5));
    const x = i => padL + i / 23 * iw;
    const y = v => padT + ih - clamp(v / max, 0, 1) * ih;

    g.lineWidth = 1;
    g.strokeStyle = "rgba(154,190,216,.115)";
    g.font = "7px 'Cascadia Mono',Consolas,monospace";
    g.fillStyle = "rgba(126,151,169,.78)";
    g.textAlign = "left";
    for (let k = 0; k <= 2; k++) {
      const yy = padT + k / 2 * ih;
      g.beginPath();
      g.moveTo(padL, yy + .5);
      g.lineTo(w - padR, yy + .5);
      g.stroke();
    }
    g.fillStyle = "rgba(126,151,169,.72)";
    g.textAlign = "right";
    g.fillText(state.tab === "cloud" ? "100" : state.tab === "uv" ? String(max) : String(max), w - 2, padT + 3);
    g.fillText("0", w - 2, padT + ih + 2);

    const grad = g.createLinearGradient(0, padT, 0, padT + ih);
    grad.addColorStop(0, meta.fill[0]);
    grad.addColorStop(1, meta.fill[1]);
    g.beginPath();
    g.moveTo(x(0), padT + ih);
    for (let i = 0; i < 24; i++) g.lineTo(x(i), y(vals[i]));
    g.lineTo(x(23), padT + ih);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    g.beginPath();
    for (let i = 0; i < 24; i++) {
      const px = x(i);
      const py = y(vals[i]);
      if (i === 0) g.moveTo(px, py);
      else {
        const prevX = x(i - 1);
        const prevY = y(vals[i - 1]);
        const cx = (prevX + px) / 2;
        g.bezierCurveTo(cx, prevY, cx, py, px, py);
      }
    }
    g.strokeStyle = meta.color;
    g.lineWidth = 1.6;
    g.shadowColor = meta.color;
    g.shadowBlur = 7;
    g.stroke();
    g.shadowBlur = 0;

    const peak = vals.indexOf(Math.max(...vals));
    if (peak >= 0 && vals[peak] > 0) {
      g.beginPath();
      g.arc(x(peak), y(vals[peak]), 2.1, 0, Math.PI * 2);
      g.fillStyle = meta.color;
      g.fill();
    }
    if (state.tab !== "rain") {
      g.beginPath();
      g.moveTo(x(0), padT);
      g.lineTo(x(0), padT + ih);
      g.strokeStyle = "rgba(234,247,253,.35)";
      g.lineWidth = 1;
      g.setLineDash([2, 3]);
      g.stroke();
      g.setLineDash([]);
    }

    g.font = "7px 'Cascadia Mono',Consolas,monospace";
    g.fillStyle = "rgba(126,151,169,.72)";
    g.textAlign = "center";
    for (let i = 0; i < 24; i += 4) {
      const t = labels[i] || "--:--";
      g.fillText(t, x(i), h - 3);
    }

    const sum = vals.slice(1).reduce((s, v) => s + v, 0);
    if (state.tab === "rain") {
      const peakLabel = labels[peak] || "--:--";
      setText("peakText", `峰值 ${vals[peak].toFixed(1)} ${meta.unit} · ${peakLabel}`);
      setText("sumText", `未来24h 累计 ${sum.toFixed(1)} mm`);
    } else if (state.tab === "cloud") {
      const avg = vals.reduce((s, v) => s + v, 0) / 24;
      setText("peakText", `平均 ${avg.toFixed(0)}% · 峰值 ${Math.max(...vals).toFixed(0)}%`);
      setText("sumText", `当前 ${Math.round((state.env?.cloud || 0))}%`);
    } else {
      const peakLabel = labels[peak] || "--:--";
      setText("peakText", `峰值 ${vals[peak].toFixed(1)} UVI · ${peakLabel}`);
      setText("sumText", `当前 ${Number(state.env?.uv || 0).toFixed(1)} UVI`);
    }
  }

  /* ------------------------------------------------------------------ */
  /* markers                                                             */
  /* ------------------------------------------------------------------ */
  const MARKERS = [
    { id: "rain", cls: "k-rain", label: "降水", unit: "mm/h", get: e => Number(e.rainRate || 0).toFixed(1), map: "雨丝密度、下落速度与地面湿润度" },
    { id: "cloud", cls: "k-cloud", label: "云量", unit: "%", get: e => Math.round(e.cloud), map: "云团数量、云层高度与太阳遮蔽" },
    { id: "uv", cls: "k-uv", label: "紫外线", unit: "UVI", get: e => Number(e.uv || 0).toFixed(1), map: "日晕强度与紫色光环" },
    { id: "light", cls: "k-light", label: "光照", unit: "W/m²", get: e => Math.round(e.shortwave || 0), map: "主光强度、曝光与阴影清晰度" }
  ];

  function buildMarkers() {
    const root = $("#markers");
    if (!root) return;
    root.innerHTML = "";
    markerEls = {};
    for (const m of MARKERS) {
      const el = document.createElement("div");
      el.className = `marker ${m.cls}`;
      el.dataset.marker = m.id;
      el.innerHTML = `<span class="mdot"></span><span class="mline"></span><span class="mtag"><em>${m.label}</em><b>—</b><em>${m.unit}</em></span>`;
      el.addEventListener("click", ev => {
        ev.stopPropagation();
        showToast(`${m.label} → ${m.map}`, 3000);
      });
      root.appendChild(el);
      markerEls[m.id] = el;
    }
  }

  function updateMarkerText() {
    const e = state.env;
    if (!e) return;
    for (const m of MARKERS) {
      const el = markerEls[m.id];
      if (!el) continue;
      const b = el.querySelector(".mtag b");
      if (b) b.textContent = m.get(e);
    }
  }

  const MARKER_ANCHORS = {
    rain: [3.05, 2.45, 1.35],
    cloud: [-3.6, 7.1, -2.0],
    uv: [1.62, 4.7, -0.55],
    light: [-2.25, 5.7, -1.45]
  };

  function updateMarkers() {
    if (!scene || !state.labels) return;
    const root = $("#markers");
    if (!root) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    for (const m of MARKERS) {
      const el = markerEls[m.id];
      if (!el) continue;
      const anchor = (scene.anchors && scene.anchors[m.id]) || MARKER_ANCHORS[m.id];
      const p = scene.projectPoint(anchor);
      if (!p || !p.visible || p.x < -80 || p.x > W + 80 || p.y < -40 || p.y > H + 40) {
        el.classList.remove("on");
        continue;
      }
      el.classList.add("on");
      el.classList.toggle("flip", p.x > W - 255);
      el.style.left = `${p.x.toFixed(1)}px`;
      el.style.top = `${p.y.toFixed(1)}px`;
    }
  }

  /* ------------------------------------------------------------------ */
  /* clock                                                               */
  /* ------------------------------------------------------------------ */
  function updateClock() {
    state.lastClock = performance.now();
    const now = getNow();
    const c = formatClock(now);
    const clock = $("#clock");
    if (clock) clock.innerHTML = `${c.hm}<span class="sec">${c.ss}</span>`;
    const d = formatDate(now);
    setText("date", `${d.date} / ${d.weekday}`);
    updateRefreshLabel();
    if (state.env) {
      const inDay = state.env.isDay;
      const day = $("#dayState");
      if (day) {
        if (!inDay) day.textContent = "夜间";
        else day.textContent = (state.env.shortwave || 0) < 70 ? "低照度" : "白天";
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* search / geolocation                                                */
  /* ------------------------------------------------------------------ */
  function hideSearch() {
    const box = $("#searchResults");
    if (box) box.classList.remove("on");
    document.body.classList.remove("search-open");
  }

  function renderSearchResults(list, query) {
    const box = $("#searchResults");
    if (!box) return;
    box.innerHTML = "";
    document.body.classList.add("search-open");
    if (!list.length) {
      box.innerHTML = `<div class="sr-empty">未找到「${query.replace(/[<>&]/g, "")}」</div>`;
      box.classList.add("on");
      return;
    }
    const head = document.createElement("div");
    head.className = "sr-h";
    head.textContent = "选择观测点 / LOCATION";
    box.appendChild(head);
    for (const p of list) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sr-item";
      const left = document.createElement("span");
      left.textContent = p.name;
      const right = document.createElement("small");
      right.textContent = [p.admin1, p.country].filter(Boolean).join(" · ");
      b.append(left, right);
      b.addEventListener("mousedown", ev => ev.preventDefault());
      b.addEventListener("click", () => {
        selectPlace(p);
        hideSearch();
      });
      box.appendChild(b);
    }
    box.classList.add("on");
  }

  async function searchPlaces(q) {
    const query = String(q || "").trim();
    if (query.length < 2) {
      hideSearch();
      return;
    }
    const seq = ++searchSeq;
    const box = $("#searchResults");
    document.body.classList.add("search-open");
    if (box) {
      box.innerHTML = `<div class="sr-empty">搜索中…</div>`;
      box.classList.add("on");
    }
    try {
      const url = `${GEO}?name=${encodeURIComponent(query)}&count=6&language=zh&format=json`;
      const j = await getJSON(url, 9000);
      if (seq !== searchSeq) return;
      const list = (j.results || []).filter(p => Number.isFinite(+p.latitude)).map(p => ({
        name: p.name || query,
        admin1: p.admin1 || "",
        country: p.country || "",
        latitude: +p.latitude,
        longitude: +p.longitude,
        timezone: p.timezone || ""
      }));
      renderSearchResults(list, query);
    } catch (e) {
      if (seq !== searchSeq) return;
      const box2 = $("#searchResults");
      if (box2) {
        box2.innerHTML = `<div class="sr-empty">搜索失败，请检查网络</div>`;
        box2.classList.add("on");
      }
    }
  }

  function selectPlace(p) {
    state.place = {
      name: p.name || "当前位置",
      admin1: p.admin1 || "",
      country: p.country || "",
      latitude: num(p.latitude, state.place.latitude),
      longitude: num(p.longitude, state.place.longitude),
      timezone: p.timezone || state.place.timezone || "Asia/Shanghai"
    };
    state.formatters = null;
    savePlace();
    if (scene) scene.setPlace(state.place);
    setText("placeBtn", state.place.name);
    setText("trendZone", `${state.place.name} · 24H`);
    state.nextRefresh = 0;
    refreshWeather();
    showToast(`观测点已切换 · ${state.place.name}`);
  }

  async function reverseName(lat, lon) {
    try {
      const j = await getJSON(`${REVERSE}?latitude=${lat}&longitude=${lon}&localityLanguage=zh`, 7000);
      return {
        name: j.city || j.locality || j.principalSubdivision || "当前位置",
        admin1: j.principalSubdivision || "",
        country: j.countryName || ""
      };
    } catch (e) {
      return { name: "当前位置", admin1: "", country: "" };
    }
  }

  function locate() {
    if (!navigator.geolocation) {
      showToast("当前浏览器不支持定位，请使用搜索");
      return;
    }
    showToast("正在获取设备位置…", 2200);
    navigator.geolocation.getCurrentPosition(async pos => {
      const lat = pos.coords.latitude;
      const lon = pos.coords.longitude;
      const nm = await reverseName(lat, lon);
      selectPlace({ ...nm, latitude: lat, longitude: lon, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai" });
    }, err => {
      let msg = "定位失败，请使用城市搜索";
      if (err && err.code === 1) msg = "定位权限被拒绝，请使用城市搜索";
      if (err && err.code === 3) msg = "定位超时，请使用城市搜索";
      showToast(msg, 4000);
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 120000 });
  }

  /* ------------------------------------------------------------------ */
  /* view / controls                                                     */
  /* ------------------------------------------------------------------ */
  function setView(n, silent) {
    state.view = clamp(n, 0, 2);
    $$(".view-btn").forEach(b => b.classList.toggle("on", +b.dataset.view === state.view));
    if (scene) scene.setView(state.view);
    if (!silent) {
      const names = ["全景视角", "云层视角", "地表视角"];
      showToast(`切换至 ${names[state.view]}`, 1200);
    }
  }

  function toggleOrbit() {
    state.autoOrbit = !state.autoOrbit;
    const b = $("#orbitBtn");
    if (b) b.classList.toggle("on", state.autoOrbit);
    if (scene) scene.setAutoOrbit(state.autoOrbit);
  }

  function toggleLabels() {
    state.labels = !state.labels;
    const b = $("#labelsBtn");
    if (b) b.classList.toggle("on", state.labels);
    const root = $("#markers");
    if (root) root.classList.toggle("off", !state.labels);
    if (state.labels) updateMarkers();
  }

  function setImmersive(on) {
    document.body.classList.toggle("immersive", !!on);
    const hud = $("#hud");
    if (hud) { hud.classList.toggle("hidden", !!on); hud.setAttribute("aria-hidden", on ? "true" : "false"); }
    const btn = $("#immersiveBtn");
    if (btn) btn.classList.toggle("on", !!on);
  }
  function bindUI() {
    buildMarkers();
    const immersiveBtn = $("#immersiveBtn");
    if (immersiveBtn) immersiveBtn.addEventListener("click", () => setImmersive(true));
    const exitImmersive = $("#exitImmersive");
    if (exitImmersive) exitImmersive.addEventListener("click", () => setImmersive(false));
    const input = $("#cityInput");
    if (input) {
      const searchWrap = input.closest(".search-wrap");
      if (searchWrap) {
        searchWrap.addEventListener("focusin", () => document.body.classList.add("search-open"));
        searchWrap.addEventListener("focusout", () => {
          setTimeout(() => {
            if (!searchWrap.contains(document.activeElement)) {
              hideSearch();
              document.body.classList.remove("search-open");
            }
          }, 160);
        });
      }
      input.addEventListener("input", () => {
        clearTimeout(searchTimer);
        const v = input.value.trim();
        if (v.length < 2) {
          hideSearch();
          return;
        }
        searchTimer = setTimeout(() => searchPlaces(v), 420);
      });
      input.addEventListener("keydown", ev => {
        if (ev.key === "Enter") {
          clearTimeout(searchTimer);
          searchPlaces(input.value);
        } else if (ev.key === "Escape") {
          hideSearch();
          input.blur();
        }
      });
    }
    const searchBtn = $("#searchBtn");
    if (searchBtn) searchBtn.addEventListener("click", () => {
      if (input) {
        if (input.value.trim().length < 2) input.focus();
        else searchPlaces(input.value);
      }
    });
    const placeBtn = $("#placeBtn");
    if (placeBtn) placeBtn.addEventListener("click", () => {
      if (input) {
        input.focus();
        input.select();
      }
    });
    const locateBtn = $("#locateBtn");
    if (locateBtn) locateBtn.addEventListener("click", locate);
    const orbitBtn = $("#orbitBtn");
    if (orbitBtn) orbitBtn.addEventListener("click", toggleOrbit);
    const labelsBtn = $("#labelsBtn");
    if (labelsBtn) labelsBtn.addEventListener("click", toggleLabels);
    const refreshBtn = $("#refreshBtn");
    if (refreshBtn) refreshBtn.addEventListener("click", () => {
      if (state.refreshing) return;
      state.nextRefresh = 0;
      refreshWeather();
    });
    $$(".view-btn").forEach(b => b.addEventListener("click", () => setView(+b.dataset.view)));
    $$(".tabs button").forEach(b => b.addEventListener("click", () => {
      state.tab = b.dataset.tab;
      $$(".tabs button").forEach(x => x.classList.toggle("on", x === b));
      drawChart();
    }));
    document.addEventListener("pointerdown", ev => {
      if (!ev.target.closest(".search-wrap")) hideSearch();
    });
    window.addEventListener("resize", () => {
      setTimeout(() => {
        drawChart();
        updateMarkers();
      }, 100);
    });
    window.addEventListener("keydown", ev => {
      if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
      if (ev.key === " " && !ev.metaKey && !ev.ctrlKey) {
        ev.preventDefault();
        toggleOrbit();
      } else if (ev.key === "l" || ev.key === "L") {
        toggleLabels();
      } else if (ev.key === "r" || ev.key === "R") {
        setView(0);
      } else if (ev.key === "h" || ev.key === "H") {
        setImmersive(!document.body.classList.contains("immersive"));
      }
    });
    setTimeout(() => {
      const hint = $("#hint");
      if (hint) hint.classList.add("gone");
    }, 9000);
  }


  /* ------------------------------------------------------------------ */
  /* fullscreen rain droplets on glass                                   */
  /* ------------------------------------------------------------------ */
  class DropletLayer {
    constructor(host) {
      this.cv = host;
      this.ctx = host.getContext("2d");
      this.drops = [];
      this.rings = [];
      this.on = false;
      this.rain = 0;
      this.scale = 1;
      this.w = 1; this.h = 1;
      this.resize();
      addEventListener("resize", () => this.resize());
    }
    resize() {
      const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
      const dpr = Math.min(1.6, window.devicePixelRatio || 1);
      this.w = w; this.h = h; this.dpr = dpr;
      this.cv.width = Math.floor(w * dpr);
      this.cv.height = Math.floor(h * dpr);
      this.cv.style.width = w + "px";
      this.cv.style.height = h + "px";
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.scale = Math.min(1.25, Math.max(0.8, w / 1280));
    }
    make(initial) {
      let base = 2.8 + Math.random() * 4.4 + this.rain * 1.4;
      if (Math.random() < 0.12) base *= 1.7;
      const r = base * this.scale;
      const lanes = window.innerWidth < 620 ? 4 : 7;
      const lane = Math.floor(Math.random() * lanes);
      const x = (lane + 0.5 + (Math.random() - 0.5) * 0.82) * (this.w / lanes);
      return { x, y: initial ? Math.random() * this.h : -r * 2.5, r, kind: Math.floor(Math.random() * 2),
        v: (1.1 + r * r * 0.115) * (0.78 + Math.random() * 0.44), lane, wobble: 0, age: Math.random() * 9 };
    }
    reset(d) { const n = this.make(false); Object.assign(d, n); }
    clear() { this.ctx.clearRect(0, 0, this.w, this.h); }
    drawDrop(ctx, d) {
      const r = Math.max(2.5, d.r);
      if (d.v > 11 && r > 5.2) {
        const trail = ctx.createLinearGradient(d.x, d.y - r * 2.8, d.x, d.y);
        trail.addColorStop(0, "rgba(170,210,232,0)");
        trail.addColorStop(1, "rgba(170,210,232,0.055)");
        ctx.strokeStyle = trail;
        ctx.lineWidth = Math.max(0.45, r * 0.16);
        ctx.beginPath(); ctx.moveTo(d.x, d.y - r * 2.8); ctx.lineTo(d.x, d.y - r * 0.45); ctx.stroke();
      }
      ctx.save();
      ctx.translate(d.x, d.y);
      const wob = (d.wobble || 0) * Math.sin(d.age * 18);
      ctx.scale(1 + wob * 0.10, 1 - wob * 0.08);
      ctx.translate(-d.x, -d.y);
      const g = ctx.createRadialGradient(d.x - r * .26, d.y - r * .30, r * .04, d.x, d.y, r * 1.02);
      g.addColorStop(0.00, "rgba(235,248,255,0.025)");
      g.addColorStop(0.55, "rgba(140,190,220,0.018)");
      g.addColorStop(0.80, "rgba(8,20,32,0.14)");
      g.addColorStop(0.93, "rgba(1,6,12,0.26)");
      g.addColorStop(1.00, "rgba(1,4,9,0.0)");
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(d.x, d.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "rgba(220,242,255,0.38)";
      ctx.lineWidth = Math.max(0.6, r * .045);
      ctx.beginPath(); ctx.arc(d.x, d.y, r * .92, 0.15, 1.15); ctx.stroke();
      ctx.strokeStyle = "rgba(2,9,16,0.20)";
      ctx.beginPath(); ctx.arc(d.x, d.y, r * .95, 2.05, 3.05); ctx.stroke();
      ctx.save();
      ctx.translate(d.x - r * .28, d.y - r * .34);
      ctx.rotate(-0.5); ctx.scale(1, .55);
      const hg = ctx.createRadialGradient(0, 0, 0, 0, 0, r * .20);
      hg.addColorStop(0, "rgba(255,255,255,0.70)");
      hg.addColorStop(1, "rgba(245,252,255,0)");
      ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(0, 0, r * .20, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.restore();
    }
    update(dt, env) {
      const rain = Number((env && env.rainRate) || 0);
      const snow = !!(env && env.snow);
      const show = rain > 0.03 && !snow;
      this.rain = Math.min(1.6, rain / 6);
      if (!show) { if (this.on) { this.on=false; this.cv.classList.remove("on"); this.clear(); } this.drops.length=0; return; }
      if (!this.on) { this.on=true; this.cv.classList.add("on"); this.acc = 0; }
      this.acc = (this.acc || 0) + dt;
      const mobileFrame = window.innerWidth < 620;
      if (this.acc < (mobileFrame ? 1 / 24 : 1 / 30)) return;
      dt = Math.min(0.08, this.acc);
      this.acc = 0;
      const mobile = window.innerWidth < 620;
      const target = Math.round((mobile ? 8 : 13) + (mobile ? 5 : 7) * this.rain);
      this.scale = Math.min(1.0, Math.max(0.65, window.innerWidth / 1600));
      while (this.drops.length < target) this.drops.push(this.make(true));
      if (this.drops.length > target) this.drops.length = target;
      for (const d of this.drops) {
        d.age += dt;
        d.wobble = Math.max(0, (d.wobble || 0) - dt * 2.8);
        d.y += d.v * dt * (0.62 + this.rain * 0.58);
        d.x += Math.sin(d.y * 0.012 + d.r) * 0.09;
        if (d.y - d.r > this.h + 8) this.reset(d);
      }
      for (let i=0;i<this.drops.length;i++) for (let j=i+1;j<this.drops.length;j++) {
        const a=this.drops[i], b=this.drops[j], dx=a.x-b.x, dy=a.y-b.y, reach=(a.r+b.r)*0.56;
        if (dx*dx+dy*dy < reach*reach) {
          const nr=Math.min(17*this.scale, Math.sqrt(a.r*a.r+b.r*b.r));
          a.r=nr; a.x=(a.x+b.x)*.5; a.y=Math.max(a.y,b.y);
          a.v=1.6+nr*nr*0.13; a.wobble=1;
          this.rings.push({x:a.x,y:a.y,r:nr,t:0});
          this.drops.splice(j,1); j--;
        }
      }
      while (this.drops.length < target) this.drops.push(this.make(false));
      for (const r of this.rings) r.t += dt;
      this.rings = this.rings.filter(r => r.t < 0.8);
      this.clear();
      const ctx=this.ctx;
      for (const d of this.drops) this.drawDrop(ctx,d);
      for (const r of this.rings) {
        const a=1-r.t/.8;
        ctx.globalAlpha=a*.65;
        ctx.strokeStyle="rgba(206,232,246,0.9)";
        ctx.lineWidth=1;
        ctx.beginPath(); ctx.arc(r.x,r.y,r.r*(1+r.t*1.6),0,Math.PI*2); ctx.stroke();
      }
      ctx.globalAlpha=1;
    }
  }
  function frame(ts) {
    const rawDt = lastFrame ? (ts - lastFrame) / 1000 : 1 / 60;
    const dt = Math.min(0.06, rawDt);
    lastFrame = ts;
    if (!debugOnce && rawDt > 0 && rawDt < 0.25) {
      perf.frames++;
      perf.ema += (rawDt * 1000 - perf.ema) * 0.045;
      perf.fps = Math.round(perf.frames * 1000 / Math.max(1, ts - perf.sampleStart));
      if (perf.frames > 180 && perf.frames - perf.lastAdjust >= 120 && scene) {
        let next = perf.scale;
        if (perf.ema > 27) next = Math.max(0.62, perf.scale - 0.12);
        else if (perf.ema < 17.4) next = Math.min(1, perf.scale + 0.06);
        if (Math.abs(next - perf.scale) > 0.001) {
          perf.scale = next;
          scene.quality.pixelScale = next;
          scene.quality.reflectionInterval = next < 0.78 ? 4 : (next < 0.96 ? 3 : 2);
        }
        perf.lastAdjust = perf.frames;
      }
    }
    const now = getNow();
    if (scene) {
      try {
        scene.render(ts / 1000, dt, now);
        if (debugOnce) document.body.dataset.render = "ok";
      } catch (e) {
        console.error(e);
        if (debugOnce) document.body.dataset.render = "error";
        if (!frame._errShown) {
          frame._errShown = true;
          fatal(`渲染出错：${e.message}\n\n${e.stack || ""}`);
        }
      }
    }
    if (dropLayer) dropLayer.update(dt, state.env);
    if (ts - state.lastClock > 220) updateClock();
    updateMarkers();
    if (state.nextRefresh && Date.now() >= state.nextRefresh && !state.refreshing) {
      state.nextRefresh = 0;
      refreshWeather();
    }
    if (!debugOnce) requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------ */
  /* boot                                                                */
  /* ------------------------------------------------------------------ */
  function init() {
    ensureFormatters();
    if (!window.WeatherScene) {
      fatal("渲染模块未加载：weather-scene.js 缺失。");
      return;
    }
    try {
      scene = new window.WeatherScene($("#gl"), state.place);
      scene.setEnvironment(null);
      scene.setView(0);
      scene.setAutoOrbit(state.autoOrbit);
      if (params.has("metrics")) window.__atmosPerf = perf;
    } catch (e) {
      console.error(e);
      fatal(`无法初始化 WebGL2 场景：${e.message}\n\n请使用支持 WebGL2 的 Chrome / Edge / Firefox 打开。\n\n${e.stack || ""}`);
      return;
    }
    bindUI();
    dropLayer = new DropletLayer($("#drops"));
    const orbitButton = $("#orbitBtn");
    if (orbitButton) orbitButton.classList.toggle("on", state.autoOrbit);
    if (debugOnce) {
      const ld = $("#loading");
      if (ld) ld.style.display = "none";
    }
    setView(0, true);
    setLiveStatus("loading");
    updateClock();
    if (!debugOnce) {
      requestAnimationFrame(frame);
      refreshWeather(true);
    } else {
      refreshWeather(true);
      setTimeout(() => {
        if (scene && scene.snapEnvironment) scene.snapEnvironment();
        updateMarkers();
        requestAnimationFrame(frame);
      }, 80);
    }
    setTimeout(() => {
      const ld = $("#loading");
      if (ld) ld.classList.add("gone");
    }, 1500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();

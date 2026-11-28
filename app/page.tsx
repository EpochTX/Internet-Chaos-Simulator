"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";

type ChaosConfig = {
  latencyMs: number;
  packetLoss: number;
  bandwidthKbps: number;
  dnsDown: boolean;
  failureRate: number;
};

type TestResult = {
  id: string;
  at: Date;
  duration: number;
  sizeKb: number;
  ok: boolean;
  status: string;
  throughput: number | null;
};

const SPEEDS = [
  { value: 100_000, label: "光纤" },
  { value: 50_000, label: "5G" },
  { value: 10_000, label: "4G" },
  { value: 1_500, label: "3G" },
  { value: 384, label: "EDGE" },
  { value: 128, label: "2G" },
  { value: 56, label: "拨号" },
];

const PRESETS: Array<{
  name: string;
  note: string;
  config: ChaosConfig;
}> = [
  {
    name: "风平浪静",
    note: "今天网很好",
    config: {
      latencyMs: 0,
      packetLoss: 0,
      bandwidthKbps: 100_000,
      dnsDown: false,
      failureRate: 0,
    },
  },
  {
    name: "机场 Wi-Fi",
    note: "连得上，打不开",
    config: {
      latencyMs: 320,
      packetLoss: 8,
      bandwidthKbps: 1_500,
      dnsDown: false,
      failureRate: 5,
    },
  },
  {
    name: "地铁钻隧道",
    note: "消息卡在发送中",
    config: {
      latencyMs: 500,
      packetLoss: 30,
      bandwidthKbps: 128,
      dnsDown: false,
      failureRate: 12,
    },
  },
  {
    name: "DNS 末日",
    note: "全世界都不存在",
    config: {
      latencyMs: 80,
      packetLoss: 0,
      bandwidthKbps: 100_000,
      dnsDown: true,
      failureRate: 0,
    },
  },
];

const DEFAULT_CONFIG = PRESETS[2].config;

function severityOf(config: ChaosConfig) {
  const latency = Math.min(config.latencyMs / 1_200, 1) * 25;
  const loss = Math.min(config.packetLoss / 40, 1) * 24;
  const bandwidth =
    config.bandwidthKbps <= 64
      ? 21
      : config.bandwidthKbps <= 128
        ? 18
        : config.bandwidthKbps <= 384
          ? 13
          : config.bandwidthKbps <= 1_500
            ? 7
            : config.bandwidthKbps <= 10_000
              ? 3
              : 0;
  const dns = config.dnsDown ? 30 : 0;
  const failures = Math.min(config.failureRate / 30, 1) * 20;
  return Math.min(100, Math.round(latency + loss + bandwidth + dns + failures));
}

function miseryLabel(score: number) {
  if (score === 0) return { title: "毫发无伤", detail: "网络今天决定好好上班" };
  if (score < 25) return { title: "轻微折磨", detail: "用户皱了下眉，但还能忍" };
  if (score < 50) return { title: "明显难受", detail: "加载动画开始拥有存在感" };
  if (score < 75) return { title: "赛博酷刑", detail: "每次点击都像一场赌博" };
  return { title: "基本失联", detail: "你的错误边界最好已经醒了" };
}

function formatSpeed(kbps: number) {
  if (kbps >= 1_000) {
    const mbps = kbps / 1_000;
    return `${Number.isInteger(mbps) ? mbps : mbps.toFixed(1)} Mbps`;
  }
  return `${kbps} kbps`;
}

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function timeLabel(date: Date) {
  return TIME_FORMATTER.format(date);
}

function isSameConfig(left: ChaosConfig, right: ChaosConfig) {
  return (
    left.latencyMs === right.latencyMs &&
    left.packetLoss === right.packetLoss &&
    left.bandwidthKbps === right.bandwidthKbps &&
    left.dnsDown === right.dnsDown &&
    left.failureRate === right.failureRate
  );
}

function RangeControl({
  eyebrow,
  title,
  value,
  valueLabel,
  min,
  max,
  step,
  hint,
  onChange,
}: {
  eyebrow: string;
  title: string;
  value: number;
  valueLabel: string;
  min: number;
  max: number;
  step: number;
  hint: string;
  onChange: (value: number) => void;
}) {
  const progress = ((value - min) / (max - min)) * 100;

  return (
    <label className="control-card">
      <span className="control-topline">
        <span>
          <span className="eyebrow">{eyebrow}</span>
          <strong>{title}</strong>
        </span>
        <span className="control-value">{valueLabel}</span>
      </span>
      <input
        aria-label={title}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ "--progress": `${progress}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="control-hint">{hint}</span>
    </label>
  );
}

export default function Home() {
  const [config, setConfig] = useState<ChaosConfig>(DEFAULT_CONFIG);
  const [engineReady, setEngineReady] = useState(false);
  const [engineError, setEngineError] = useState(false);
  const [engineBypassed, setEngineBypassed] = useState(false);
  const [payloadKb, setPayloadKb] = useState(32);
  const [results, setResults] = useState<TestResult[]>([]);
  const [running, setRunning] = useState(false);
  const [autoMode, setAutoMode] = useState(false);
  const failureReasons = useRef(new Map<string, string>());
  const pendingRequestIds = useRef(new Set<string>());
  const activeAbortRef = useRef<AbortController | null>(null);
  const configRef = useRef<ChaosConfig>(config);
  const runningRef = useRef(false);
  const unmountedRef = useRef(false);

  const score = useMemo(() => severityOf(config), [config]);
  const misery = miseryLabel(score);
  const speedIndex = SPEEDS.findIndex(
    (speed) => speed.value === config.bandwidthKbps,
  );
  const activeSpeedIndex = speedIndex < 0 ? 0 : speedIndex;

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    unmountedRef.current = false;
    const pendingIds = pendingRequestIds.current;
    const reasons = failureReasons.current;
    return () => {
      unmountedRef.current = true;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      pendingIds.clear();
      reasons.clear();
    };
  }, []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) {
      window.queueMicrotask(() => setEngineError(true));
      return;
    }

    let claimTimer: number | null = null;

    const onMessage = (event: MessageEvent) => {
      if (event.origin && event.origin !== window.location.origin) return;
      const data = event.data as { type?: unknown; requestId?: unknown; reason?: unknown } | null;
      if (
        data?.type === "CHAOS_FAILURE" &&
        typeof data.requestId === "string" &&
        pendingRequestIds.current.has(data.requestId) &&
        (data.reason === "dns-down" || data.reason === "packet-loss")
      ) {
        failureReasons.current.set(data.requestId, data.reason);
      }
    };
    const onControllerChange = () => {
      if (claimTimer !== null) {
        window.clearTimeout(claimTimer);
        claimTimer = null;
      }
      setEngineBypassed(false);
      setEngineReady(true);
    };

    navigator.serviceWorker.addEventListener("message", onMessage);
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    navigator.serviceWorker
      .register("/chaos-sw.js", { scope: "/" })
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => {
        if (unmountedRef.current) return;
        if (navigator.serviceWorker.controller) {
          setEngineReady(true);
          return;
        }
        registration.active?.postMessage({ type: "CHAOS_CLAIM" });
        claimTimer = window.setTimeout(() => {
          if (!unmountedRef.current && !navigator.serviceWorker.controller) {
            setEngineBypassed(true);
          }
        }, 1_500);
      })
      .catch(() => {
        if (!unmountedRef.current) setEngineError(true);
      });

    return () => {
      if (claimTimer !== null) window.clearTimeout(claimTimer);
      navigator.serviceWorker.removeEventListener("message", onMessage);
      navigator.serviceWorker.removeEventListener(
        "controllerchange",
        onControllerChange,
      );
    };
  }, []);

  useEffect(() => {
    if (!engineReady) return;
    const message = { type: "CHAOS_CONFIG", config };
    const controller = navigator.serviceWorker.controller;
    if (controller) {
      controller.postMessage(message);
      return;
    }
    navigator.serviceWorker.ready.then((registration) => {
      registration.active?.postMessage(message);
    });
  }, [config, engineReady]);

  const sendTest = useCallback(async () => {
    if (!engineReady || runningRef.current || unmountedRef.current) return;

    runningRef.current = true;
    setRunning(true);
    const id = crypto.randomUUID();
    pendingRequestIds.current.add(id);
    const started = performance.now();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 45_000);

    navigator.serviceWorker.controller?.postMessage({
      type: "CHAOS_CONFIG",
      config: configRef.current,
    });

    try {
      const response = await fetch(
        `/api/chaos?kb=${payloadKb}&id=${id}&nonce=${Date.now()}`,
        { cache: "no-store", signal: controller.signal },
      );
      const body = await response.arrayBuffer();
      if (unmountedRef.current) return;

      const duration = Math.max(1, performance.now() - started);
      const failure = response.headers.get("x-chaos-failure");
      const ok = response.ok;
      const throughput = ok
        ? Math.round((body.byteLength * 8) / duration)
        : null;

      setResults((current) => [
        {
          id,
          at: new Date(),
          duration,
          sizeKb: payloadKb,
          ok,
          status: ok
            ? `${response.status} 安全抵达`
            : failure === "random-failure"
              ? "503 随机翻车"
              : `${response.status} 请求失败`,
          throughput,
        },
        ...current,
      ].slice(0, 24));
    } catch (error) {
      if (unmountedRef.current) return;
      await new Promise((resolve) => window.setTimeout(resolve, 30));
      if (unmountedRef.current) return;

      const reason = failureReasons.current.get(id);
      const duration = Math.max(1, performance.now() - started);
      const aborted = error instanceof DOMException && error.name === "AbortError";
      setResults((current) => [
        {
          id,
          at: new Date(),
          duration,
          sizeKb: payloadKb,
          ok: false,
          status: aborted
            ? "请求超时"
            : reason === "dns-down"
              ? "DNS：查无此网"
              : reason === "packet-loss"
                ? "数据包半路失踪"
                : "网络错误",
          throughput: null,
        },
        ...current,
      ].slice(0, 24));
    } finally {
      window.clearTimeout(timer);
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
      pendingRequestIds.current.delete(id);
      failureReasons.current.delete(id);
      runningRef.current = false;
      if (!unmountedRef.current) {
        setRunning(false);
      }
    }
  }, [engineReady, payloadKb]);

  useEffect(() => {
    if (!autoMode) return;
    const initial = window.setTimeout(() => void sendTest(), 0);
    const interval = window.setInterval(() => void sendTest(), 2_500);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [autoMode, sendTest]);

  const successful = results.filter((result) => result.ok);
  const successRate = results.length
    ? Math.round((successful.length / results.length) * 100)
    : null;
  const averageWait = successful.length
    ? Math.round(
        successful.reduce((total, result) => total + result.duration, 0) /
          successful.length,
      )
    : null;
  const averageThroughput = successful.length
    ? Math.round(
        successful.reduce(
          (total, result) => total + (result.throughput ?? 0),
          0,
        ) / successful.length,
      )
    : null;
  const maxDuration = Math.max(...results.map((result) => result.duration), 1_000);

  return (
    <main>
      <div className="noise" aria-hidden="true" />
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Internet Chaos Simulator 首页">
          <span className="brand-mark">IC</span>
          <span>Internet Chaos Simulator</span>
        </a>
        <div className={`engine-status ${engineReady ? "is-ready" : ""}`} role="status">
          <span className="status-dot" />
          {engineError
            ? "此浏览器不支持折磨引擎"
            : engineReady
              ? "折磨引擎已就绪"
              : engineBypassed
                ? "强制刷新跳过了拦截，请普通刷新页面"
                : "正在接通刑具…"}
        </div>
      </header>

      <section className="hero" id="top">
        <div className="hero-copy">
          <p className="kicker">REAL NETWORKS ARE MESSY. YOUR UI SHOULD SURVIVE.</p>
          <h1>
            把网络调烂，
            <span>看看网页先坏在哪。</span>
          </h1>
          <p className="hero-lede">
            在浏览器里制造高延迟、丢包、断网、2G 限速和随机失败。
            不伤系统网络，只折磨这个实验室里的测试请求。
          </p>
          <div className="active-conditions" aria-label="当前网络条件">
            <span>+{config.latencyMs}ms</span>
            <span>{config.packetLoss}% 丢包</span>
            <span>{formatSpeed(config.bandwidthKbps)}</span>
            <span>{config.dnsDown ? "DNS OFFLINE" : "DNS ONLINE"}</span>
            <span>{config.failureRate}% 随机失败</span>
          </div>
        </div>

        <div className="misery-panel">
          <div
            className="misery-gauge"
            style={{ "--score-angle": `${score * 3.6}deg` } as CSSProperties}
            aria-label={`网络受苦指数 ${score} 分`}
          >
            <div className="gauge-core">
              <strong>{score}</strong>
              <span>/ 100</span>
            </div>
          </div>
          <div>
            <p className="eyebrow">网络受苦指数</p>
            <h2>{misery.title}</h2>
            <p>{misery.detail}</p>
          </div>
        </div>
      </section>

      <section className="preset-section" aria-labelledby="preset-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">01 / 快速开虐</p>
            <h2 id="preset-heading">选择一种经典烂网</h2>
          </div>
          <p>所有条件只作用于下方实验请求，可随时恢复。</p>
        </div>
        <div className="preset-grid">
          {PRESETS.map((preset) => {
            const active = isSameConfig(config, preset.config);
            return (
              <button
                className={`preset-card ${active ? "is-active" : ""}`}
                key={preset.name}
                type="button"
                aria-pressed={active}
                onClick={() => setConfig(preset.config)}
              >
                <span className="preset-radio" />
                <strong>{preset.name}</strong>
                <span>{preset.note}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="controls-section" aria-labelledby="controls-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">02 / 精准施压</p>
            <h2 id="controls-heading">亲手拧紧每一颗螺丝</h2>
          </div>
          <button
            className="text-button"
            type="button"
            onClick={() => setConfig(PRESETS[0].config)}
          >
            全部归零 ↗
          </button>
        </div>
        <div className="controls-grid">
          <RangeControl
            eyebrow="LATENCY"
            title="基础延迟"
            value={config.latencyMs}
            valueLabel={`${config.latencyMs} ms`}
            min={0}
            max={2_000}
            step={50}
            hint={`每个请求额外等待约 ${config.latencyMs}ms，并附带少量抖动`}
            onChange={(latencyMs) => setConfig((current) => ({ ...current, latencyMs }))}
          />
          <RangeControl
            eyebrow="PACKET LOSS"
            title="丢包率"
            value={config.packetLoss}
            valueLabel={`${config.packetLoss}%`}
            min={0}
            max={80}
            step={1}
            hint="命中时直接模拟底层网络错误"
            onChange={(packetLoss) => setConfig((current) => ({ ...current, packetLoss }))}
          />
          <RangeControl
            eyebrow="RANDOM FAILURE"
            title="请求随机失败"
            value={config.failureRate}
            valueLabel={`${config.failureRate}%`}
            min={0}
            max={60}
            step={1}
            hint="命中时返回真实可处理的 HTTP 503"
            onChange={(failureRate) => setConfig((current) => ({ ...current, failureRate }))}
          />
          <label className="control-card">
            <span className="control-topline">
              <span>
                <span className="eyebrow">BANDWIDTH</span>
                <strong>下载速度</strong>
              </span>
              <span className="control-value">
                {formatSpeed(config.bandwidthKbps)}
              </span>
            </span>
            <input
              aria-label="下载速度"
              aria-valuetext={`${SPEEDS[activeSpeedIndex].label} (${formatSpeed(config.bandwidthKbps)})`}
              type="range"
              min={0}
              max={SPEEDS.length - 1}
              step={1}
              value={activeSpeedIndex}
              style={{
                "--progress": `${(activeSpeedIndex / (SPEEDS.length - 1)) * 100}%`,
              } as CSSProperties}
              onChange={(event) => {
                const speed = SPEEDS[Number(event.target.value)];
                if (!speed) return;
                setConfig((current) => ({
                  ...current,
                  bandwidthKbps: speed.value,
                }));
              }}
            />
            <span className="control-hint">
              当前档位：{SPEEDS[activeSpeedIndex].label}
            </span>
          </label>
          <label className={`control-card dns-card ${config.dnsDown ? "is-on" : ""}`}>
            <span className="control-topline">
              <span>
                <span className="eyebrow">DNS RESOLVER</span>
                <strong>DNS 生死开关</strong>
              </span>
              <input
                className="sr-only"
                type="checkbox"
                checked={config.dnsDown}
                onChange={(event) =>
                  setConfig((current) => ({
                    ...current,
                    dnsDown: event.target.checked,
                  }))
                }
              />
              <span className="switch" aria-hidden="true">
                <span />
              </span>
            </span>
            <span className="dns-state">
              <span className="dns-pulse" />
              {config.dnsDown ? "查无此网 · OFFLINE" : "解析正常 · ONLINE"}
            </span>
          </label>
        </div>
      </section>

      <section className="lab-section" aria-labelledby="lab-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">03 / 撞击测试</p>
            <h2 id="lab-heading">把请求扔进去</h2>
          </div>
          <p>结果来自真实 Fetch 请求，不是随机刷出来的数字。</p>
        </div>

        <div className="lab-grid">
          <div className="launcher-card">
            <div className="payload-picker" role="group" aria-label="测试包大小">
              {[4, 32, 128].map((size) => (
                <button
                  key={size}
                  type="button"
                  className={payloadKb === size ? "is-active" : ""}
                  aria-pressed={payloadKb === size}
                  onClick={() => setPayloadKb(size)}
                >
                  {size} KB
                </button>
              ))}
            </div>
            <button
              className="launch-button"
              type="button"
              disabled={!engineReady || running}
              onClick={() => void sendTest()}
            >
              <span className="launch-icon">↗</span>
              <span>
                <strong>{running ? "请求正在受刑…" : "发送测试请求"}</strong>
                <small>GET /api/chaos · {payloadKb} KB</small>
              </span>
            </button>
            <button
              className={`auto-button ${autoMode ? "is-active" : ""}`}
              type="button"
              disabled={!engineReady}
              aria-pressed={autoMode}
              onClick={() => setAutoMode((current) => !current)}
            >
              <span className="status-dot" />
              {autoMode ? "停止持续发包" : "每 2.5 秒持续发包"}
            </button>
            <p className="scope-note">
              安全范围：折磨引擎仅拦截本站 <code>/api/chaos</code>，不会修改你的系统网络。
            </p>
          </div>

          <div className="telemetry-card">
            <div className="telemetry-head">
              <div>
                <span className="eyebrow">LIVE TELEMETRY</span>
                <strong>最近的体感等待</strong>
              </div>
              <span>{results.length ? `${results.length} 次采样` : "等待首个请求"}</span>
            </div>
            <div className="bar-chart" aria-label="最近请求耗时图">
              {(results.length
                ? [...results].reverse().slice(-16)
                : Array.from<TestResult | undefined>({ length: 16 })
              ).map((result, index) => {
                const height = result
                  ? Math.max(8, Math.round((result.duration / maxDuration) * 100))
                  : 8 + ((index * 13) % 34);
                return (
                  <span
                    key={result ? result.id : index}
                    className={result ? (result.ok ? "is-ok" : "is-fail") : "is-idle"}
                    style={{ height: `${height}%` }}
                    title={result ? `${Math.round(result.duration)} ms · ${result.status}` : undefined}
                  />
                );
              })}
            </div>
            <div className="metric-grid">
              <div>
                <span>成功率</span>
                <strong>{successRate === null ? "—" : `${successRate}%`}</strong>
              </div>
              <div>
                <span>平均等待</span>
                <strong>{averageWait === null ? "—" : `${averageWait}ms`}</strong>
              </div>
              <div>
                <span>实测吞吐</span>
                <strong>
                  {averageThroughput === null ? "—" : `${averageThroughput} kbps`}
                </strong>
              </div>
            </div>
          </div>
        </div>

        <div className="event-log">
          <div className="log-head">
            <span>请求记录</span>
            <button type="button" onClick={() => setResults([])} disabled={!results.length}>
              清空
            </button>
          </div>
          <div className="log-rows" aria-live="polite">
            {results.length === 0 ? (
              <div className="empty-log">
                <span>_</span>
                还没有受害者。发送一个测试请求看看。
              </div>
            ) : (
              results.map((result) => (
                <div className="log-row" key={result.id}>
                  <span className={`result-indicator ${result.ok ? "is-ok" : "is-fail"}`} />
                  <time>{timeLabel(result.at)}</time>
                  <strong>{result.status}</strong>
                  <span>{result.sizeKb} KB</span>
                  <span>{Math.round(result.duration)} ms</span>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      <footer>
        <span>Internet Chaos Simulator</span>
        <p>让失败在实验室发生，而不是在用户手机上。</p>
        <a href="#top">回到顶部 ↑</a>
      </footer>
    </main>
  );
}

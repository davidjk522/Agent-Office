import { resolveBehavior } from "@agent-office/core";
import type { PreloadApi } from "../../../electron/ipc/channels";
import type { QuietState } from "../../../electron/ipc/ambient";
import { simulation } from "../game/simulation";
import { useOfficeStore } from "../store/officeStore";
import { ambienceFor, cueFor, typingMix } from "./model";

export function startSoundscape(api: PreloadApi, autoMute: boolean, report: (state: QuietState) => void) {
  const audio = new AudioContext();
  const master = audio.createGain();
  master.gain.value = 0;
  master.connect(audio.destination);
  const resume = () => {
    if (audio.state === "suspended") void audio.resume();
  };
  document.addEventListener("pointerdown", resume);
  resume();

  let muted = autoMute;
  const quiet = (state: QuietState) => {
    muted = state === "quiet" || state === "checking";
    master.gain.setTargetAtTime(muted ? 0 : 0.45, audio.currentTime, 0.09);
    report(state);
  };
  quiet(autoMute ? "checking" : "clear");
  const unsubscribe = autoMute ? api.ambient.onQuiet(quiet) : undefined;
  if (autoMute) api.ambient.monitor(true);

  const noise = audio.createBuffer(1, audio.sampleRate * 3, audio.sampleRate);
  const samples = noise.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  const bed = audio.createBufferSource();
  bed.buffer = noise;
  bed.loop = true;
  const filter = audio.createBiquadFilter();
  const level = audio.createGain();
  level.gain.value = 0;
  bed.connect(filter).connect(level).connect(master);
  bed.start();

  function burst(source: AudioScheduledSourceNode, at: number, volume: number, duration: number) {
    const envelope = audio.createGain();
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(volume, at + 0.003);
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    source.connect(envelope).connect(master);
    source.start(at);
    source.stop(at + duration);
  }
  function note(hz: number, at: number, volume: number, duration: number) {
    const tone = audio.createOscillator();
    tone.frequency.value = hz;
    burst(tone, at, volume, duration);
  }

  // The canvas clock may stop when minimized. Bound background typing by actual event lifetimes.
  const backgroundTyping = new Map<string, number>();
  const lastCue = new Map<string, number>();
  const offEvents = api.onEvents((events) => {
    const now = audio.currentTime;
    for (const event of events) {
      if (event.agentId) {
        const typing = resolveBehavior(event).find((action) => action.action === "typing");
        if (typing) backgroundTyping.set(event.agentId, now + typing.maxMs / 1000);
        else if (event.type !== "resource.updated") backgroundTyping.delete(event.agentId);
      }
      const cue = cueFor(event);
      if (!cue || muted || now - (lastCue.get(cue) ?? -1) < 0.35) continue;
      lastCue.set(cue, now);
      if (cue === "approval") {
        note(660, now, 0.32, 0.3);
        note(880, now + 0.15, 0.32, 0.4);
      } else if (cue === "done") {
        note(523, now, 0.23, 0.75);
        note(1046, now, 0.08, 0.25);
      } else {
        note(126, now, 0.45, 0.38);
        note(83, now + 0.02, 0.28, 0.28);
      }
    }
  });

  let cricketAt = 0;
  let cutoff = 0;
  const nextKey: number[] = [];
  function tick() {
    const { environment, signals, replay, capsule } = useOfficeStore.getState();
    const now = audio.currentTime;
    const ambience = ambienceFor(
      environment?.weatherEnabled ? environment.weather.condition : "unknown",
      environment?.lighting.phase === "night",
    );
    if (cutoff !== ambience.cutoff) {
      cutoff = ambience.cutoff;
      filter.frequency.setTargetAtTime(ambience.cutoff, now, 0.3);
      level.gain.setTargetAtTime(ambience.gain, now, 0.3);
    }
    for (const [id, end] of backgroundTyping) if (end <= now) backgroundTyping.delete(id);
    if (muted || audio.state !== "running") return;
    if (ambience.crickets && cricketAt <= now) {
      for (let i = 0; i < 4; i++) note(3850, now + i * 0.075, 0.018, 0.06);
      cricketAt = now + 3 + Math.random() * 6;
    }
    const typing = document.hidden || replay || capsule
      ? [...backgroundTyping.keys()]
      : simulation.views().filter((view) => view.action === "typing" && !view.away).map((view) => view.agentId);
    const mix = typingMix(typing.filter((id) => !signals[id]?.paused && !signals[id]?.approval).length);
    for (let i = 0; i < mix.tracks; i++) {
      if ((nextKey[i] ?? 0) > now) continue;
      const at = now + i * 0.025;
      const click = audio.createBufferSource();
      click.buffer = noise;
      click.playbackRate.value = 0.4 * mix.pitch + i * 0.1;
      burst(click, at, 0.1, 0.027);
      note((270 + i * 50) * mix.pitch, at, 0.09, 0.055);
      nextKey[i] = at + mix.interval * (0.7 + Math.random() * 0.7);
    }
  }
  tick();
  const timer = setInterval(tick, 75);
  return () => {
    clearInterval(timer);
    offEvents();
    unsubscribe?.();
    if (autoMute) api.ambient.monitor(false);
    document.removeEventListener("pointerdown", resume);
    void audio.close();
  };
}

let audio: AudioContext | undefined;

/** Plays a short note. The first one must follow a press of the player. */
export function play(
  pitch: number,
  { after = 0, length = 0.12, type = "triangle" as OscillatorType } = {},
) {
  audio ??= new AudioContext();
  const start = audio.currentTime + after;
  const voice = audio.createOscillator();
  const volume = audio.createGain();
  voice.type = type;
  voice.frequency.value = pitch;
  volume.gain.setValueAtTime(0.12, start);
  volume.gain.exponentialRampToValueAtTime(0.001, start + length);
  voice.connect(volume).connect(audio.destination);
  voice.start(start);
  voice.stop(start + length);
}

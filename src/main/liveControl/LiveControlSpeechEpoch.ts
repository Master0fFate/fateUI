import type { Stream, StreamText, StreamUpdate } from 'transcribe-cpp';
import { MAX_SPEECH_STREAM_FEED_SAMPLES, SPEECH_SAMPLE_RATE } from '../../shared/speech';
import { defaultSpeechGateConfig, frameHasSpeech, SPEECH_GATE_FRAME_SAMPLES } from '../../shared/speechGate';
import { LiveControlIntentReader } from './liveControlIntent';

const SEEK_BOUNDARY_SAMPLES = 10 * SPEECH_SAMPLE_RATE;
const MAX_EPOCH_SAMPLES = 30 * SPEECH_SAMPLE_RATE;
const QUIET_TAIL_SAMPLES = defaultSpeechGateConfig.hangoverFrames * SPEECH_GATE_FRAME_SAMPLES;

export class LiveControlSpeechEpoch {
  readonly reader = new LiveControlIntentReader();
  private samples = 0;
  private signalEnd = 0;
  private speechEnd = 0;
  private previousBoundary = 0;
  private unsettledText = false;

  get silent(): boolean { return this.signalEnd === 0; }
  get hasVoiceEnergy(): boolean { return this.speechEnd > 0; }

  record(pcm: Float32Array): void {
    const offset = this.samples;
    this.samples += pcm.length;
    let last = pcm.length;
    while (last && pcm[last - 1] === 0) last--;
    if (!last) return;
    this.signalEnd = offset + last;
    for (let end = pcm.length; end > 0; end -= SPEECH_GATE_FRAME_SAMPLES) {
      const frame = pcm.subarray(Math.max(0, end - SPEECH_GATE_FRAME_SAMPLES), end);
      if (!frameHasSpeech(frame)) continue;
      this.speechEnd = offset + end;
      this.previousBoundary = this.reader.utteranceEnd;
      break;
    }
  }

  get atLimit(): boolean {
    return this.samples + MAX_SPEECH_STREAM_FEED_SAMPLES > MAX_EPOCH_SAMPLES;
  }

  canRotate(update: StreamUpdate, stream: Pick<Stream, 'text'>): boolean {
    if (update.committedChanged || update.tentativeChanged || update.resultChanged) this.unsettledText = false;
    if (this.samples < SEEK_BOUNDARY_SAMPLES || this.samples - this.speechEnd < QUIET_TAIL_SAMPLES
      || update.isFinal || update.committedChanged || update.tentativeChanged || this.unsettledText || !this.coversInput(update)) return false;
    if (!this.silent && (!this.hasVoiceEnergy || this.reader.utteranceEnd <= this.previousBoundary)) return false;
    this.unsettledText = !this.stableText(stream.text);
    return !this.unsettledText;
  }

  flushed(update: StreamUpdate, text: StreamText): boolean {
    return update.isFinal && update.bufferedMs === 0 && this.coversInput(update) && this.stableText(text);
  }

  private stableText(text: StreamText): boolean {
    if (text.tentative !== '' || text.full !== text.committed) return false;
    return this.silent ? text.committed === '' : this.reader.matches(text.committed);
  }

  private coversInput(update: StreamUpdate): boolean {
    const requiredMs = Math.ceil(Math.max(this.speechEnd, this.signalEnd) * 1000 / SPEECH_SAMPLE_RATE);
    return Math.abs(update.inputReceivedMs - this.samples * 1000 / SPEECH_SAMPLE_RATE) < 1
      && update.audioCommittedMs >= requiredMs && update.audioCommittedMs <= update.inputReceivedMs
      && update.bufferedMs >= 0 && update.bufferedMs <= update.inputReceivedMs - requiredMs;
  }
}
